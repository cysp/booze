// oxlint-disable import/max-dependencies -- Cross-check the same receipts through HTTP, D1, delivery totals and MCP.
import { createD1Client } from "@chikachow/booze-db";
import { getInventorySummary } from "./mcp/inventory-summary.ts";
import { listWineVintages } from "./mcp/wines.ts";
import { stockKey } from "./api/stock-key.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Hono } from "hono";
import { receiptPage, correctionResult, counts, type ReceiptReview } from "../shared/receiving.ts";
import { userIdForClerkUser } from "./api/ids.ts";
import { problemResponseForError } from "./api/http.ts";
import type { Bindings } from "./api/types.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { bottleRoutes } from "./routes/bottles.ts";
import { stockRoutes } from "./routes/stock.ts";
import { deliveryRoutes } from "./routes/deliveries.ts";

const app = new Hono<{ Bindings: Bindings }>()
  .route("/", stockRoutes)
  .route("/", bottleRoutes)
  .route("/", deliveryRoutes)
  .onError(problemResponseForError);
async function setup() {
  const db = migratedDatabase();
  const user = userIdForClerkUser("dev:tester");
  db.prepare("insert into users(id,clerk_user_id) values(?,'dev:tester')").run(user);
  db.exec(`insert into sites(id,name) values('s','Cellar');
 insert into wine_vintages(id,site_id,base_name,display_name,vintage_label) values ('wine','s','Reserve','Reserve','2024');
 insert into storage_locations(id,site_id,name) values ('rack','s','Rack')`);
  db.prepare("insert into site_memberships(site_id,user_id,role) values ('s',?,'editor')").run(
    user,
  );
  const d1 = asD1(db);
  const request = async (path: string, input?: unknown) =>
    app.request(
      "http://localhost/" + path,
      {
        method: input === undefined ? "GET" : "POST",
        headers: { "x-dev-user": "tester", "content-type": "application/json" },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      },
      { DB: d1 },
    );
  const deliveryId = crypto.randomUUID();
  const addition = {
    siteId: "s",
    operationId: crypto.randomUUID(),
    wineVintageId: "wine",
    quantity: 12,
    allocation: {
      supplier: "Merchant",
      deliveryId,
      splits: [{ quantity: 12, storageLocationId: "rack" }],
    },
    bottle: { notes: "first" },
  };
  const original = await request("bottles", addition);
  assert.equal(original.status, 201, await original.clone().text());
  const review = async (bottleId?: string) => {
    const response = await request("receipts", { bottleId });
    assert.equal(response.status, 200, await response.clone().text());
    const [row] = receiptPage.parse(await response.json()).data;
    assert.ok(row);
    return row;
  };
  function interleave(statement: string) {
    const batch = d1.batch.bind(d1);
    d1.batch = async (statements) => {
      d1.batch = batch;
      db.exec(statement);
      return batch(statements);
    };
  }
  return {
    db,
    request,
    review,
    deliveryId,
    addition,
    interleave,
    database: createD1Client(d1),
    userId: user,
    correct: async (input: unknown) => request("receipts/correct", input),
  };
}
function correction(row: ReceiptReview, received: number, ids: string[]) {
  return {
    operationId: crypto.randomUUID(),
    siteId: "s",
    receiptId: row.id,
    revision: row.revision,
    received,
    reason: "count",
    change: { kind: received < counts(row).received ? "void" : "restore", ids },
  };
}
await it("corrects received separately from remaining, preserves evidence, replays and restores exact IDs", async () => {
  const { db, request, review, correct, deliveryId, addition, database, userId } = await setup();
  const first = await review();
  const ids = first.members.map((b) => b.id);
  const extra = ids.slice(6);
  await request("bottles", { ...addition, operationId: crypto.randomUUID() });
  db.prepare("update bottles set status='consumed' where id=?").run(first.id);
  const row = await review(first.id);
  assert.equal((await correct(correction(row, 11, [first.id]))).status, 409);
  const command = correction(row, 6, extra);
  assert.equal((await correct({ ...command, reason: "mistake" })).status, 400);
  assert.equal((await correct({ ...command, reason: "duplicate" })).status, 400);
  const response = await correct(command);
  assert.equal(response.status, 200, await response.clone().text());
  const result = correctionResult.parse((await response.json<{ data: unknown }>()).data);
  assert.equal(result.inStock, 5);
  assert.deepEqual(await (await correct(command)).json(), { data: result });
  assert.equal(
    (await correct({ ...command, change: { ...command.change, ids: extra.toReversed() } })).status,
    409,
  );
  const replay = await request("bottles", addition);
  assert.equal(replay.status, 201);
  assert.deepEqual((await replay.json<{ data: { bottleIds: string[] } }>()).data.bottleIds, ids);
  const changed = await review(row.id);
  assert.deepEqual(counts(changed), { received: 6, inStock: 5 });
  assert.equal(changed.original, 12);
  assert.equal(changed.members[0]?.notes, "first");
  assert.deepEqual(changed.corrections[0]?.ids, extra);
  assert.equal((await request("bottles?status=any")).status, 200);
  const all = await (
    await request("bottles?status=any")
  ).json<{ totalCount: number; data: { wineBottleCount: number }[] }>();
  assert.equal(all.totalCount, 18);
  const summary = await getInventorySummary({ database, userId });
  assert.equal(summary.sites[0]?.bottleCount, 18);
  assert.deepEqual(
    summary.bottleStatusCounts.map((r) => [r.bottleStatus, r.count]),
    [
      ["consumed", 1],
      ["in_stock", 17],
    ],
  );
  const wines = await listWineVintages({ database, userId, input: { limit: 10 } });
  assert.equal(wines.items[0]?.bottleCount, 18);
  assert.equal(all.data[0]?.wineBottleCount, 18);
  assert.equal((await request("bottles/" + extra[0])).status, 404);
  assert.deepEqual(await (await request("deliveries/" + deliveryId)).json(), {
    deliveryId,
    added: 18,
    pending: 0,
    putAway: 0,
  });
  assert.equal((await correct(correction(changed, 12, extra))).status, 200);
  assert.equal((await correct(command)).status, 200);
  const restored = await review(row.id);
  assert.deepEqual(
    restored.members.map((b) => b.id),
    ids,
  );
  assert.equal(restored.members[11]?.stockRevision, 2);
  assert.equal(counts(restored).inStock, 11);
  db.exec("update site_memberships set role='viewer'");
  assert.equal((await correct(command)).status, 403);
});
await it("retains zero receipts and appends a supplement without transferring markings", async () => {
  const { request, review, correct, deliveryId } = await setup();
  const row = await review();
  const ids = row.members.map((b) => b.id);
  assert.equal((await correct(correction(row, 0, ids))).status, 200);
  const empty = await review();
  assert.equal(counts(empty).received, 0);
  assert.equal((await correct(correction(empty, 12, ids))).status, 200);
  const command = {
    ...correction(await review(), 14, []),
    change: { kind: "add", volumeMl: 375, storageLocationId: "rack" },
  };
  assert.equal((await correct(command)).status, 200);
  assert.equal((await correct(command)).status, 200);
  const result = await review();
  const supplemental = result.members.at(-1);
  assert.ok(supplemental);
  assert.equal(supplemental.notes, null);
  assert.equal(supplemental.volumeMl, 375);
  const history = await request("bottles/history", { siteId: "s", bottleId: supplemental.id });
  assert.deepEqual(
    (await history.json<{ acquisition: { initial: unknown } }>()).acquisition.initial,
    {
      storageLocationId: "rack",
      quantity: 2,
      groupSize: 2,
      split: false,
      positionHint: null,
      needsPutAway: false,
      reservedFor: null,
    },
  );
  assert.equal((await review(supplemental.id)).id, row.id);
  assert.equal(counts(result).received, 14);
  assert.deepEqual(await (await request("deliveries/" + deliveryId)).json(), {
    deliveryId,
    added: 14,
    pending: 0,
    putAway: 0,
  });
});
await it("rejects substituted IDs, conflicting membership and races without leaving an acknowledgement", async () => {
  const { db, correct, review, interleave, request } = await setup();
  const row = await review();
  assert.equal((await correct(correction(row, 11, ["elsewhere"]))).status, 409);
  assert.equal((await correct(correction(row, 10, [row.id, row.id]))).status, 409);
  interleave("update bottles set stock_revision=1, reserved_for='Guest'");
  assert.equal((await correct(correction(row, 11, [row.id]))).status, 409);
  const next = await review();
  interleave("update site_memberships set role='viewer'");
  assert.equal((await correct(correction(next, 11, [next.id]))).status, 403);
  assert.equal((await review()).corrections.length, 0);
  db.exec(
    "update site_memberships set role='editor';insert into addition_receipts select user_id,kind,'other',site_id,fingerprint,result_json,created_at from addition_receipts",
  );
  assert.equal(receiptPage.parse(await (await request("receipts", {})).json()).totalCount, 0);
});

await it("protects observed bottles and rejects changes elsewhere in a paused rack", async () => {
  const { correct, review, interleave, db, request, addition } = await setup();
  const row = await review();
  await request("bottles", { ...addition, operationId: crypto.randomUUID() });
  const rack = {
    siteId: "s",
    rackId: "rack",
    stockKey: await stockKey(
      db
        .prepare("select id from bottles")
        .all()
        .map((b) => ({ id: String(b["id"]), stockRevision: 0 })),
    ),
    seen: [row.id],
  };
  assert.equal((await correct({ ...correction(row, 11, [row.id]), rack })).status, 409);
  const other = row.members[1];
  assert.ok(other);
  const command = { ...correction(row, 11, [other.id]), rack };
  const sibling = db
    .prepare("select id from bottles where id not in (select value from json_each(?))")
    .get(JSON.stringify(row.members.map((b) => b.id)));
  assert.ok(sibling);
  interleave("update bottles set stock_revision=1 where id='" + String(sibling["id"]) + "'");
  assert.equal((await correct(command)).status, 409);
  assert.equal((await review(row.id)).corrections.length, 0);
  db.prepare("update bottles set stock_revision=0 where id=?").run(sibling["id"] ?? null);
  assert.equal((await correct(command)).status, 200);
});

await it("rejects a truncated manual receipt even when the listed IDs still exist", async () => {
  const { db, request } = await setup();
  db.exec("update addition_receipts set result_json=json_remove(result_json,'$.bottleIds[1]')");
  const response = await request("receipts", {});
  assert.equal(receiptPage.parse(await response.json()).totalCount, 0);
});
