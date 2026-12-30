// oxlint-disable import/max-dependencies -- Compose authenticated browser and MCP routes.
import { maximumLinkedBottles } from "../../shared/bottle-link.ts";
import { HTTPException } from "hono/http-exception";
import { registerPhotoImport } from "../mcp/cellar-import.ts";
import { mediaRequest, registerPhotoView, type MediaBindings } from "../cellar-media-api.ts";
import { cellarWrite } from "../../shared/cellar-change.ts";

import { ChangeError, limitError } from "../cellar-effects.ts";
import { cellarCommand } from "../../shared/cellar-command.ts";
import { z } from "zod";
import { executeCommand, replayChange, readReceipt } from "../cellar-writer.ts";
import { requireMutationJson, readRequestJson } from "../api/request-body.ts";
import { createD1Client } from "@chikachow/booze-db";
import { type ClerkConfig, requirePersonalCellar, verifiedClerkUserId } from "../api/auth.ts";
import { problemResponseForError } from "../api/http.ts";
import {
  browserWorkspace,
  browserPhotoLinks,
  readBottleHistory,
  cellarReader,
  ProgramLimit,
} from "../cellar-reader.ts";
import { cellarServer, type RunProgram } from "../mcp/cellar-read.ts";
import { createMcpRoutes } from "../mcp/http.ts";

type Env = MediaBindings &
  ClerkConfig & {
    DB: D1Database;
    PROGRAMS?: RateLimit;
    CELLAR_OWNER_SUBJECT?: string;
    CELLAR_SITE_ID?: string;
  };

function defer(context: { executionCtx: { waitUntil: (task: Promise<void>) => void } }) {
  return (task: Promise<void>) => {
    try {
      context.executionCtx.waitUntil(task);
      return true;
    } catch {
      return false;
    }
  };
}

async function open(env: Env, subject: string) {
  const db = createD1Client(env.DB.withSession("first-primary"));
  return { db, scope: await requirePersonalCellar(db, subject, env) };
}

async function submit(request: Request, writer: Awaited<ReturnType<typeof open>>) {
  requireMutationJson(request);
  let body: unknown;
  try {
    body = await readRequestJson(request);
  } catch (cause) {
    if (cause instanceof HTTPException && cause.status === 413) throw limitError("requestBytes");
    throw cause;
  }

  const input = cellarCommand.safeParse(body);
  if (input.success) return executeCommand(writer, input.data);
  const pending = cellarWrite.safeParse(body);
  if (!pending.success) throw new ChangeError("invalid");
  return replayChange(writer, pending.data);
}

export function cellarRoutes(
  run: RunProgram,
  mode: "open" | "verify" = "open",
): ReturnType<typeof createMcpRoutes<Env>> {
  const routes = createMcpRoutes<Env>(async (context, subject, url) => {
    const env = context.env;
    const writer = { ...(await open(env, subject)), run, origin: url.origin };
    const media = env.IMAGE_BUCKET && {
      ...writer,
      bucket: env.IMAGE_BUCKET,
      images: env.IMAGES,
      workflow: env.CELLAR_READING_WORKFLOW,
      defer: defer(context),
    };
    const server = cellarServer(writer, mode, media);
    if (media) {
      registerPhotoView(server, media);
      if (mode === "open") registerPhotoImport(server, media, env.PROGRAMS);
    }
    return server;
  });
  const access = mode === "verify" ? { readOnly: true } : {};
  routes
    .on(["GET", "POST"], ["/api/cellar", "/api/cellar/media"], async (context) => {
      const request = context.req.raw;
      const subject = await verifiedClerkUserId(request, context.env);
      const { db, scope } = await open(context.env, subject);
      const cacheControl = "private, no-store";
      if (context.req.path === "/api/cellar/media") {
        if (!context.env.IMAGE_BUCKET) throw new ChangeError("unavailable");
        const response = await mediaRequest(
          {
            db,
            scope,
            bucket: context.env.IMAGE_BUCKET,
            workflow: context.env.CELLAR_READING_WORKFLOW,
            defer: defer(context),
            images: context.env.IMAGES,
          },
          request,
          mode === "verify",
        );
        // Native responses don't inherit headers prepared for context.json().
        response.headers.set("cache-control", cacheControl);
        return response;
      }
      context.header("cache-control", cacheControl);
      if (request.method === "POST") {
        return context.json(await submit(request, { db, scope }));
      }
      const receipt = context.req.query("receipt");
      if (receipt !== undefined) {
        if (!z.uuid().safeParse(receipt).success) throw new ChangeError("invalid");
        return context.json(await readReceipt({ db, scope }, receipt));
      }
      if (context.req.query("workspace") === "1") {
        const bottle = context.req.query("photoBottle");
        if (bottle !== undefined) {
          if (bottle === "") throw new ChangeError("invalid");
          const links = await browserPhotoLinks(
            db,
            scope,
            bottle,
            context.req.query("group") === "1",
          );
          return context.json({ ...links, ...access });
        }
        const availability = context.req.query("availability") ?? "current";
        const exactIds = context.req.queries("exactId");
        if (
          (availability !== "current" && availability !== "past" && availability !== "all") ||
          (exactIds && (exactIds.includes("") || exactIds.length > maximumLinkedBottles))
        )
          throw new ChangeError("invalid");
        const workspace = await browserWorkspace(
          db,
          scope,
          exactIds === undefined ? availability : { exactIds },
          context.req.query("photos") === "1",
        );
        return context.json({ ...workspace, ...access });
      }
      const bottleId = context.req.query("bottleId");
      if (bottleId !== undefined) {
        const history = await readBottleHistory(db, scope, bottleId);
        if (!history) throw new HTTPException(404);
        return context.json(history);
      }
      return context.json(await cellarReader(db, scope)(["bottles", "locations", "beverages"]));
    })
    .all("/api/*", () =>
      Response.json(
        {
          error: "retired",
          message: "Reload the cellar before retrying. Check previous changes first.",
        },
        { status: 410, headers: { "cache-control": "no-store" } },
      ),
    )
    .onError((cause) => {
      if (cause instanceof ChangeError) {
        // Existing tabs retain the original submission on an uncertain 5xx.
        if (cause.message === "unsettled")
          return Response.json(
            { error: cause.message },
            { status: 503, headers: { "cache-control": "no-store" } },
          );
        const status =
          cause.message === "limit"
            ? 413
            : ["stale", "retryConflict", "reviewChanged", "captureClaimed"].includes(cause.message)
              ? 409
              : 400;
        return Response.json(
          {
            error: cause.message,
            index: cause.index,
            member: cause.member,
            limit: cause.limit,
            winner: cause.winner,
          },
          { status },
        );
      }
      if (cause instanceof ProgramLimit)
        return Response.json({ error: "limit", limit: cause.message }, { status: 413 });
      return problemResponseForError(cause);
    });
  return routes;
}
