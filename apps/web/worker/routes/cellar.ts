// oxlint-disable import/max-dependencies -- Compose authenticated browser, MCP and delegated transfer routes.
import { transferApproved } from "../cellar-upload.ts";
import { isLoopback } from "../api/auth.ts";
import { mediaRequest, registerPhotoView, type MediaBindings } from "../cellar-media-api.ts";
import { browserRequest } from "../../shared/cellar-change.ts";

import { ChangeError, previewChange, writeChange } from "../cellar-writer.ts";
import { requireMutationJson, readRequestJson } from "../api/request-body.ts";
import { createD1Client } from "@chikachow/booze-db";
import { type ClerkConfig, requirePersonalCellar, verifiedClerkUserId } from "../api/auth.ts";
import { problemResponseForError } from "../api/http.ts";
import { browserWorkspace, browserHistory, cellarReader, ProgramLimit } from "../cellar-reader.ts";
import { cellarServer, type RunProgram } from "../mcp/cellar-read.ts";
import { createMcpRoutes } from "../mcp/http.ts";

type Env = MediaBindings &
  ClerkConfig & {
    DB: D1Database;
    CELLAR_DIRECT_UPLOAD?: string;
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

function clients(env: Env, url: URL) {
  if (env.CELLAR_DIRECT_UPLOAD !== "enabled") return [];
  if (isLoopback(url))
    return (env.CLERK_SECRET_KEY ?? "") === "" ? ["dev"] : (env.CLERK_OAUTH_CLIENT_IDS ?? []);
  return url.origin === "https://booze.chikachow.org" && env.PROGRAMS
    ? (env.CLERK_OAUTH_CLIENT_IDS ?? [])
    : [];
}

export function cellarRoutes(
  run: RunProgram,
  mode: "open" | "verify" = "open",
): ReturnType<typeof createMcpRoutes<Env>> {
  const routes = createMcpRoutes<Env>(async (context, subject, url, client) => {
    const env = context.env;
    const writer = { ...(await open(env, subject)), run };
    const server = cellarServer(
      writer,
      mode,
      env.IMAGE_BUCKET
        ? {
            ...writer,
            bucket: env.IMAGE_BUCKET,
            images: env.IMAGES,
            workflow: env.CELLAR_READING_WORKFLOW,
            defer: defer(context),
            client,
            origin: url.origin,
            directUpload: clients(env, url).includes(client),
          }
        : undefined,
    );
    if (env.IMAGE_BUCKET)
      registerPhotoView(server, {
        ...writer,
        bucket: env.IMAGE_BUCKET,
        images: env.IMAGES,
      });
    return server;
  });
  routes
    .post("/api/cellar/transfer", async (context) => {
      const env = context.env;
      const request = context.req.raw;
      const allowed = clients(env, new URL(request.url));
      if (
        mode !== "open" ||
        !env.IMAGE_BUCKET ||
        env.CELLAR_OWNER_SUBJECT === undefined ||
        allowed.length === 0
      )
        return context.notFound();
      if (env.PROGRAMS && !(await env.PROGRAMS.limit({ key: "cellar-transfer" })).success)
        return context.body(null, 429);
      const ctx = await open(env, env.CELLAR_OWNER_SUBJECT);
      context.header("cache-control", "private, no-store");
      return context.json(
        await transferApproved(
          {
            ...ctx,
            bucket: env.IMAGE_BUCKET,
            workflow: env.CELLAR_READING_WORKFLOW,
            defer: defer(context),
          },
          request,
          allowed,
        ),
      );
    })
    .on(["GET", "POST"], ["/api/cellar", "/api/cellar/media"], async (context) => {
      const request = context.req.raw;
      const subject = await verifiedClerkUserId(request, context.env);
      const { db, scope } = await open(context.env, subject);
      context.header("cache-control", "private, no-store");
      if (context.req.path === "/api/cellar/media") {
        if (!context.env.IMAGE_BUCKET) throw new ChangeError("unavailable");
        return mediaRequest(
          {
            db,
            scope,
            bucket: context.env.IMAGE_BUCKET,
            workflow: context.env.CELLAR_READING_WORKFLOW,
            defer: defer(context),
            images: context.env.IMAGES,
          },
          request,
        );
      }
      if (request.method === "POST") {
        requireMutationJson(request);
        const input = browserRequest.safeParse(await readRequestJson(request));
        if (!input.success) throw new ChangeError("invalid");
        const writer = { db, scope, run, client: "http" as const };
        if ("preview" in input.data)
          return context.json(await previewChange(writer, input.data.preview));
        return context.json(await writeChange(writer, input.data));
      }
      const read = cellarReader(db, scope, undefined, "browser");
      if (context.req.query("workspace") === "1") {
        const workspace = await browserWorkspace(read, scope);
        return context.json(mode === "verify" ? { ...workspace, readOnly: true } : workspace);
      }
      const bottleId = context.req.query("bottleId");
      if (bottleId !== undefined) return context.json(await browserHistory(read, bottleId));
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
        const status =
          cause.message === "limit"
            ? 413
            : ["stale", "retryConflict", "reviewChanged", "captureClaimed"].includes(cause.message)
              ? 409
              : 400;
        return Response.json(
          { error: cause.message, index: cause.index, winner: cause.winner },
          { status },
        );
      }
      if (cause instanceof ProgramLimit)
        return Response.json({ error: "limit", limit: cause.message }, { status: 413 });
      return problemResponseForError(cause);
    });
  return routes;
}
