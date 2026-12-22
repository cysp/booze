// oxlint-disable import/max-dependencies -- Authorised wine reads and edits share the route adapter.
import { windowUpdateSchema } from "../../shared/drinking-window.ts";
import { setDrinkingWindow } from "../wine-operations.ts";
import { readDetailId, readRequestJson } from "../api/request-body.ts";
import { createD1Client } from "@chikachow/booze-db";
import { Hono, type Context } from "hono";
import { requireAuthenticatedUser } from "../api/auth.ts";
import { wineMatchesQuerySchema } from "../../shared/wine-matches.ts";
import { findWineMatches } from "../api/wine-matches.ts";
import { getWine, listWineOptions } from "../api/wine-options.ts";
import { wineOptionsQuerySchema } from "../api/read-query-inputs.ts";
import type { Bindings } from "../api/types.ts";

export const wineRoutes = new Hono<{ Bindings: Bindings }>()
  .on("GET", "/wines", readWines)
  .on("POST", "/wines/query", readWines)
  .on("POST", "/wines/matches", readMatches)
  .on("GET", "/wines/:wineId", readWine)
  .on("POST", "/wines/detail", readWine)
  .post("/wines/drinking-window", async (context) => {
    const authenticated = await wineContext(context);
    const { expected, window } = windowUpdateSchema.parse(await readRequestJson(context.req.raw));
    const result = await setDrinkingWindow({
      context: { ...authenticated, source: "http" },
      wineVintageId: expected.wineVintageId,
      expected,
      ...window,
    });
    return context.json({ data: result });
  });

async function wineContext(context: Context<{ Bindings: Bindings }>) {
  const database = createD1Client(context.env.DB);
  const { userId } = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  return { database, userId };
}

async function readMatches(context: Context<{ Bindings: Bindings }>) {
  const authenticated = await wineContext(context);
  const input = wineMatchesQuerySchema.parse(await readRequestJson(context.req.raw));
  return context.json({ data: await findWineMatches({ ...authenticated, input }) });
}

async function readWines(context: Context<{ Bindings: Bindings }>) {
  const authenticated = await wineContext(context);
  return context.json(
    await listWineOptions({
      ...authenticated,
      input: wineOptionsQuerySchema.parse(
        context.req.method === "POST"
          ? await readRequestJson(context.req.raw)
          : context.req.query(),
      ),
    }),
  );
}

async function readWine(context: Context<{ Bindings: Bindings }>) {
  const authenticated = await wineContext(context);
  return context.json({
    data: await getWine({
      ...authenticated,
      wineId: await readDetailId(context.req.raw, context.req.param("wineId")),
    }),
  });
}
