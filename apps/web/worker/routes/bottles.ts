// oxlint-disable import/max-dependencies -- The bottle routes share authentication across bounded reads and mutations.
import { createD1Client } from "@chikachow/booze-db";
import { Hono, type Context } from "hono";
import { requireAuthenticatedUser } from "../api/auth.ts";
import { created, locationHeader, noContent } from "../api/http.ts";
import { getBottle, getCatalogueSummary, queryInventory } from "../api/inventory.ts";
import { queryWineChanges, wineChangesQuerySchema } from "../api/wine-changes.ts";
import { queryWineInventory } from "../api/wine-inventory.ts";
import { inventoryQuerySchema, wineInventoryQuerySchema } from "../api/read-query-inputs.ts";
import {
  readDetailId,
  readMutation,
  readEntityPatch,
  readRequestJson,
} from "../api/request-body.ts";
import type { Bindings } from "../api/types.ts";
import {
  addBottles,
  createBottleSchema,
  deleteBottle,
  editBottle,
  patchBottleSchema,
} from "../catalogue-operations.ts";

export const bottleRoutes = new Hono<{ Bindings: Bindings }>()
  .on("GET", "/wine-inventory", readInventory("wine"))
  .on("POST", "/wine-inventory/query", readInventory("wine"))
  .on("GET", "/bottles", readInventory("bottle"))
  .on("POST", "/bottles/query", readInventory("bottle"))
  .on("GET", "/bottles/:bottleId", async (c) => readBottle(c, false))
  .on("POST", "/bottles/detail", async (c) => readBottle(c, false))
  .post("/bottles/edit-review", async (c) => readBottle(c, true))
  .post("/bottles/wine-changes", async (context) => {
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const input = wineChangesQuerySchema.parse(await readRequestJson(context.req.raw));
    return context.json(await queryWineChanges(database, userId, input));
  })
  .get("/catalogue-summary", async (context) => {
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    return context.json({ data: await getCatalogueSummary({ database, userId }) });
  })
  .on("POST", ["/bottles", "/additions/bottles"], async (context) => {
    const payload = createBottleSchema.parse(await readRequestJson(context.req.raw));
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const result = await addBottles({ database, userId, source: "http" }, payload);
    return created(
      result,
      locationHeader(`/api/bottles/${encodeURIComponent(result.bottleIds[0] ?? "")}`),
    );
  })
  .on("PATCH", ["/bottles/:bottleId", "/bottles"], async (context) => {
    const { id, patch } = await readEntityPatch(context.req.raw, context.req.param("bottleId"));
    const payload = patchBottleSchema.parse(patch);
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    await editBottle({ database, userId, source: "http" }, id, payload);
    return context.json({ data: { id } });
  })
  .on("DELETE", "/bottles/:bottleId", deleteBottleRoute)
  .on("POST", "/bottles/delete", deleteBottleRoute);

async function deleteBottleRoute(context: Context<{ Bindings: Bindings }>) {
  const database = createD1Client(context.env.DB);
  const { userId } = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  const request = context.req.raw;
  const pathId = context.req.param("bottleId");
  const { id, patch } =
    pathId === undefined
      ? await readMutation(request)
      : { id: pathId, patch: await readRequestJson(request, { allowEmpty: true }) };
  const { expected } = patchBottleSchema.pick({ expected: true }).parse(patch);
  await deleteBottle({ database, userId, source: "http" }, id, expected);
  return noContent();
}

function readInventory(kind: "bottle" | "wine") {
  return async (context: Context<{ Bindings: Bindings }>) => {
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const values =
      context.req.method === "POST" ? await readRequestJson(context.req.raw) : context.req.query();
    if (kind === "wine")
      return context.json(
        await queryWineInventory({
          database,
          userId,
          input: wineInventoryQuerySchema.parse(values),
        }),
      );
    return context.json(
      await queryInventory({ database, userId, input: inventoryQuerySchema.parse(values) }),
    );
  };
}

async function readBottle(context: Context<{ Bindings: Bindings }>, forEdit: boolean) {
  const database = createD1Client(context.env.DB);
  const { userId } = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  return context.json({
    data: await getBottle({
      forEdit,
      database,
      userId,
      bottleId: await readDetailId(context.req.raw, context.req.param("bottleId")),
    }),
  });
}
