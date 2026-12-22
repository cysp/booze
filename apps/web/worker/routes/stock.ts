// oxlint-disable import/max-dependencies -- HTTP adapter for stock, rack checks, receipt corrections and bottle history.
import { createD1Client } from "@chikachow/booze-db";
import { Hono } from "hono";

import { rackSourceSchema, stockCommandSchema } from "../../shared/stock-actions.ts";
import { queryBottleHistory, bottleHistoryQuerySchema } from "../api/bottle-history.ts";
import { readRack } from "../api/rack-check.ts";
import { rackCheckInput } from "../../shared/rack-check.ts";
import { requireAuthenticatedUser, verifiedClerkUserId } from "../api/auth.ts";
import { requireMutationJson, readRequestJson } from "../api/request-body.ts";
import type { Bindings } from "../api/types.ts";
import { correctionSchema } from "../../shared/receiving.ts";
import { correctReceipt } from "../receiving.ts";
import { listReceipts, receiptQuery } from "../api/receipts.ts";
import { applyStock, previewRack } from "../stock-operations.ts";

async function stockContext(request: Request, env: Bindings) {
  requireMutationJson(request);
  const database = createD1Client(env.DB);
  const { userId } = await requireAuthenticatedUser({
    database,
    request,
    headers: request.headers,
    secretKey: env.CLERK_SECRET_KEY,
  });
  return { database, userId, source: "http" as const };
}

export const stockRoutes = new Hono<{ Bindings: Bindings }>()
  .post("/receipts", async (context) => {
    const actor = await stockContext(context.req.raw, context.env);
    return context.json(
      await listReceipts(actor, receiptQuery.parse(await readRequestJson(context.req.raw))),
    );
  })
  .post("/receipts/correct", async (context) => {
    const actor = await stockContext(context.req.raw, context.env);
    return context.json({
      data: await correctReceipt(
        actor,
        correctionSchema.parse(await readRequestJson(context.req.raw)),
      ),
    });
  })
  .post("/bottles/history", async (context) => {
    const { database, userId } = await stockContext(context.req.raw, context.env);
    const input = bottleHistoryQuerySchema.parse(await readRequestJson(context.req.raw));
    return context.json(await queryBottleHistory(database, userId, input));
  })
  .post("/stock", async (context) => {
    const actor = await stockContext(context.req.raw, context.env);
    const command = stockCommandSchema.parse(await readRequestJson(context.req.raw));
    return context.json({ data: await applyStock(actor, command) });
  })
  .post("/stock/rack-check", async (context) => {
    const clerkUserId = await verifiedClerkUserId({
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const input = rackCheckInput.parse(await readRequestJson(context.req.raw));
    return context.json(await readRack(createD1Client(context.env.DB), clerkUserId, input));
  })
  .post("/stock/rack", async (context) => {
    const actor = await stockContext(context.req.raw, context.env);
    const { siteId, rackId } = rackSourceSchema.parse(await readRequestJson(context.req.raw));
    return context.json({ data: await previewRack(actor, siteId, rackId) });
  });
