// oxlint-disable import/max-dependencies -- Tests exercise the authenticated HTTP adapter and injected D1 interleavings.
import { bottleHistoryPageSchema } from "../shared/bottle-history.ts";
import { rackCheckSchema } from "../shared/rack-check.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Hono } from "hono";
import { userIdForClerkUser } from "./api/ids.ts";
import { problemResponseForError } from "./api/http.ts";
import { stockKey } from "./api/stock-key.ts";
import type { Bindings } from "./api/types.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { bottleRoutes } from "./routes/bottles.ts";
import { wineInventoryPageSchema } from "../shared/inventory-queries.ts";
import { stockRoutes } from "./routes/stock.ts";
import { rackPreviewSchema, type StockLine, type StockAction } from "../shared/stock-actions.ts";

const app = new Hono<{ Bindings: Bindings }>()
  .route("/api", stockRoutes)
  .route("/api", bottleRoutes)
  .onError(problemResponseForError);
function setup() {
  const db = migratedDatabase();
  const userId = userIdForClerkUser("dev:tester");
  db.prepare("insert into users (id, clerk_user_id) values (?, 'dev:tester')").run(userId);
  db.exec(`insert into sites(id,name) values ('site','Cellar'),('other','Other');
    insert into storage_locations(id,site_id,name) values ('rack','site','Rack'),('other-rack','other','Other');
    insert into wine_vintages(id,site_id,base_name,display_name,vintage_label) values ('wine','site','Reserve','Reserve','Unknown');
    insert into bottles(id,site_id,wine_vintage_id,acquired_at) values
      ('new','site','wine','2026-12-01'), ('old','site','wine','2020-01-01'), ('unknown','site','wine',null);
    update bottles set barcode='eligible' where id='old';`);
  db.prepare("insert into site_memberships(site_id,user_id,role) values ('site',?,'editor')").run(
    userId,
  );
  const d1 = asD1(db);
  const post = async (input: unknown, type = "application/json") =>
    app.request(
      "http://localhost/api/stock",
      {
        method: "POST",
        headers: { "x-dev-user": "tester", "content-type": type },
        body: JSON.stringify(input),
      },
      { DB: d1 },
    );
  function interleave(statement: string) {
    const batch = d1.batch.bind(d1);
    d1.batch = async (statements) => {
      d1.batch = batch;
      db.exec(statement);
      return batch(statements);
    };
  }
  return { db, post, interleave, d1 };
}
function command(action: StockAction, ...lines: StockLine[]) {
  return { siteId: "site", operationId: crypto.randomUUID(), filters: {}, action, lines };
}
function undo(original: { operationId: string }) {
  return { siteId: "site", operationId: crypto.randomUUID(), undoOf: original.operationId };
}
async function group(
  ids: string[] = ["old", "new", "unknown"],
  quantity = 1,
  pick: "ordinary" | "all" | "reserved" = "ordinary",
) {
  return {
    stockKey: await stockKey(ids.map((id) => ({ id, stockRevision: 0 }))),
    wineVintageId: "wine",
    volumeMl: 750,
    storageLocationId: null,
    quantity,
    pick,
  };
}

await describe("stock commands", async () => {
  await it("keeps a nested rack exact and rejects stock moved outside the reviewed location before commit", async () => {
    const { db, post, interleave, d1 } = setup();
    db.exec(`insert into storage_locations(id,site_id,name) values ('parent','site','Parent'),('target','site','Target');
      update storage_locations set parent_id='parent' where id='rack';
      insert into bottle_locations(bottle_id,site_id,storage_location_id) values ('old','site','rack'),('new','site','parent')`);
    const filters = { storageLocationId: "parent", includeNested: "true" };
    const drink = {
      ...command({ kind: "drink" }, { ...(await group(["old"])), storageLocationId: "rack" }),
      filters,
    };
    interleave("update storage_locations set parent_id=null where id='rack'");
    assert.equal((await post(drink)).status, 409);
    assert.equal(
      db.prepare("select status from bottles where id='old'").get()?.["status"],
      "in_stock",
    );
    db.exec("update storage_locations set parent_id='parent' where id='rack'");
    assert.equal((await post(drink)).status, 200);
    assert.equal((await post(undo(drink))).status, 200);
    const response = await rackPreview(d1);
    const preview = rackPreviewSchema.parse((await response.json<{ data: unknown }>()).data);
    const move = {
      ...command({ kind: "move", storageLocationId: "target" }, preview.line),
      filters,
    };
    interleave("update storage_locations set parent_id=null where id='rack'");
    assert.equal((await post(move)).status, 409);
    db.exec("update storage_locations set parent_id='parent' where id='rack'");
    assert.equal((await post(move)).status, 200);
    assert.equal(
      db.prepare("select storage_location_id from bottle_locations where bottle_id='new'").get()?.[
        "storage_location_id"
      ],
      "parent",
    );
    assert.equal(
      db.prepare("select storage_location_id from bottle_locations where bottle_id='old'").get()?.[
        "storage_location_id"
      ],
      "target",
    );
  });

  await it("takes the oldest eligible bottle and undoes exactly that ID", async () => {
    const { post, db } = setup();
    const drink = command({ kind: "drink" }, await group());
    const response = await post(drink);
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), {
      data: { siteId: "site", operationId: drink.operationId, quantity: 1 },
    });
    assert.equal(db.prepare("select id from bottles where status='consumed'").get()?.["id"], "old");
    db.exec("update bottles set stock_revision=1,notes='later' where id='new'");
    const restore = undo(drink);
    assert.equal((await post(restore)).status, 200);
    assert.equal((await post(restore)).status, 200);
    assert.equal((await post(undo(drink))).status, 409);
    assert.equal((await post(drink)).status, 200);
    assert.equal(
      db.prepare("select count(*) n from bottles where status='in_stock'").get()?.["n"],
      3,
    );
    assert.equal(
      db.prepare("select stock_revision from bottles where id='old'").get()?.["stock_revision"],
      2,
    );
    assert.equal(db.prepare("select count(*) n from mcp_tool_audit_events").get()?.["n"], 2);
  });
  await it("never fills an ordinary pick from protected bottles or a partial whole-group pick", async () => {
    const { db, post } = setup();
    db.exec(`update bottles set bottle_number = '001' where id='old';
      update bottles set notes = 'Special' where id='new';
      update bottles set reserved_for = 'Dinner' where id='unknown'`);
    assert.equal((await post(command({ kind: "drink" }, await group()))).status, 409);
    assert.equal(
      (await post(command({ kind: "drink" }, await group(undefined, 3, "all")))).status,
      409,
    );
    assert.equal(
      (
        await post(
          command({ kind: "move", storageLocationId: "rack" }, await group(undefined, 2, "all")),
        )
      ).status,
      409,
    );
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    const exact = command(
      { kind: "remove", reason: "given_away" },
      { id: "unknown", stockRevision: 0 },
    );
    assert.equal((await post(exact)).status, 200);
    assert.equal(
      db.prepare("select status from bottles where id='unknown'").get()?.["status"],
      "given_away",
    );
    assert.equal(
      db.prepare("select reserved_for from bottles where id='unknown'").get()?.["reserved_for"],
      null,
    );
    assert.equal((await post(undo(exact))).status, 200);
    assert.equal(
      db.prepare("select reserved_for from bottles where id='unknown'").get()?.["reserved_for"],
      "Dinner",
    );
    assert.equal((await post({ ...exact, operationId: crypto.randomUUID() })).status, 409);
  });
  await it("checks every line, preserves positions on Undo, and refuses missing or cross-site destinations", async () => {
    const { db, post } = setup();
    db.exec(`insert into bottle_locations(bottle_id,site_id,storage_location_id,position_hint) values ('old','site','rack','A1');
      insert into storage_locations(id,site_id,name) values ('new-rack','site','New rack')`);
    const placed = { ...(await group(["old"])), storageLocationId: "rack" };
    const loose = await group(["new", "unknown"]);
    const move = { kind: "move", storageLocationId: "new-rack" } as const;
    assert.equal((await post(command(move, placed, loose))).status, 409);
    assert.equal((await post(command(move, loose, loose))).status, 400);
    assert.equal(
      (await post(command({ ...move, storageLocationId: "other-rack" }, loose))).status,
      409,
    );
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    const relocate = command(move, { ...placed, pick: "all" }, loose);
    assert.equal((await post(relocate)).status, 200);
    assert.equal(
      db
        .prepare(
          "select count(*) n from bottle_locations where storage_location_id='new-rack' and position_hint is null",
        )
        .get()?.["n"],
      2,
    );
    db.exec("delete from storage_locations where id='rack'");
    const restore = undo(relocate);
    assert.equal((await post(restore)).status, 409);
    assert.equal(
      db
        .prepare("select count(*) n from bottle_locations where storage_location_id='new-rack'")
        .get()?.["n"],
      2,
    );
    db.exec("insert into storage_locations(id,site_id,name) values ('rack','site','Rack')");
    assert.equal((await post(restore)).status, 200);
    assert.equal(
      db.prepare("select position_hint from bottle_locations where bottle_id='old'").get()?.[
        "position_hint"
      ],
      "A1",
    );
    assert.equal(db.prepare("select count(*) n from bottle_locations").get()?.["n"], 1);
  });
  await it("rechecks filtered membership including unselected bottles after selection", async () => {
    const { db, post, interleave } = setup();
    const drink = {
      ...command({ kind: "drink" }, await group(["old"])),
      filters: { query: "eligible" },
    };
    assert.equal((await post({ ...drink, filters: {} })).status, 409);
    assert.equal((await post({ ...drink, filters: { query: "outside" } })).status, 409);
    assert.equal((await post({ ...drink, filters: { unknown: "ignored?" } })).status, 400);
    interleave("update wine_vintages set notes='eligible' where id='wine'");
    assert.equal((await post(drink)).status, 409);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    assert.equal(db.prepare("select count(*) n from mcp_tool_audit_events").get()?.["n"], 0);
    db.exec("update wine_vintages set notes=null where id='wine'");
    assert.equal((await post(drink)).status, 200);
    assert.equal(db.prepare("select id from bottles where status='consumed'").get()?.["id"], "old");
  });
  await it("rejects the entire Undo after a legacy ID edit or loss of write access", async () => {
    const { db, post, d1 } = setup();
    const move = command({ kind: "move", storageLocationId: "rack" }, await group(undefined, 2));
    assert.equal((await post(move)).status, 200);
    const restore = undo(move);
    db.exec("update site_memberships set role='viewer'");
    assert.equal((await post(restore)).status, 403);
    db.exec("update site_memberships set role='editor'");
    const edit = await app.request(
      "http://localhost/api/bottles",
      {
        method: "PATCH",
        headers: { "x-dev-user": "tester", "content-type": "application/json" },
        body: JSON.stringify({ id: "old", positionHint: "A2" }),
      },
      { DB: d1 },
    );
    assert.equal(edit.status, 200, await edit.text());
    assert.equal((await post(restore)).status, 409);
    assert.equal(
      db
        .prepare("select count(*) n from bottle_locations where storage_location_id='rack'")
        .get()?.["n"],
      2,
    );
    assert.equal(
      db.prepare("select position_hint from bottle_locations where bottle_id='old'").get()?.[
        "position_hint"
      ],
      "A2",
    );
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 1);
  });
  await it("aborts on changed revisions, revoked write access, and late audit failure", async () => {
    const { db, post, interleave } = setup();
    const drink = command({ kind: "drink" }, await group());
    interleave("update bottles set stock_revision=1 where id='unknown'");
    assert.equal((await post(drink)).status, 409);
    const exact = command({ kind: "drink" }, { id: "old", stockRevision: 0 });
    interleave("update site_memberships set role='viewer'");
    assert.equal((await post(exact)).status, 403);
    db.exec(`update site_memberships set role='editor';
      create trigger reject_audit before update on mcp_tool_audit_events begin select raise(abort,'audit failed'); end`);
    assert.equal((await post(exact)).status, 500);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    assert.equal(db.prepare("select count(*) n from mcp_tool_audit_events").get()?.["n"], 0);
    assert.equal(
      db.prepare("select count(*) n from bottles where status='in_stock'").get()?.["n"],
      3,
    );
  });
  await it("reserves ordinary units, releases only the full reserved set and rejects stale Undo", async () => {
    const { db, post } = setup();
    const reserve = command({ kind: "reserve", reservedFor: "Dinner" }, await group(undefined, 2));
    assert.equal((await post(reserve)).status, 200);
    assert.equal(
      db.prepare("select id from bottles where reserved_for is null").get()?.["id"],
      "unknown",
    );
    const line = {
      ...(await group(undefined, 1, "reserved")),
      stockKey: await stockKey([
        { id: "new", stockRevision: 1 },
        { id: "old", stockRevision: 1 },
        { id: "unknown", stockRevision: 0 },
      ]),
    };
    assert.equal((await post(command({ kind: "release" }, line))).status, 409);
    const release = command({ kind: "release" }, { ...line, quantity: 2 });
    assert.equal((await post(release)).status, 200);
    assert.equal(
      db.prepare("select count(*) n from bottles where reserved_for is not null").get()?.["n"],
      0,
    );
    assert.equal((await post(undo(release))).status, 200);
    assert.equal((await post(undo(reserve))).status, 409);
    assert.equal(
      db.prepare("select count(*) n from bottles where reserved_for='Dinner'").get()?.["n"],
      2,
    );
  });
  await it("rejects an empty move without creating a misleading receipt", async () => {
    const { db, post } = setup();
    const same = command({ kind: "move", storageLocationId: null }, await group());
    assert.equal((await post(same)).status, 422);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
  });
  await it("records and retracts a discrepancy without changing any bottle", async () => {
    const { db, post } = setup();
    const count = command(
      { kind: "count", observed: 0, note: "Shelf empty" },
      await group(undefined, 3, "all"),
    );
    const before = db.prepare("select * from bottles order by id").all();
    assert.equal((await post(count)).status, 200);
    assert.equal(
      db
        .prepare("select json_extract(request_json,'$.action.observed') n from stock_operations")
        .get()?.["n"],
      0,
    );
    assert.equal(
      db.prepare("select affected_record_count n from mcp_tool_audit_events").get()?.["n"],
      0,
    );
    assert.equal((await post(undo(count))).status, 200);
    assert.equal((await post(undo(count))).status, 409);
    assert.equal(
      db
        .prepare(
          "select count(*) n from mcp_tool_audit_events where before_json!='[]' or after_json!='[]'",
        )
        .get()?.["n"],
      0,
    );
    assert.deepEqual(db.prepare("select * from bottles order by id").all(), before);
  });
  await it("recovers a lost acknowledgement, checks identical replay, and refuses simple form writes", async () => {
    const { db, d1, post } = setup();
    const drink = command({ kind: "drink" }, await group());
    assert.equal((await post(drink, "text/plain")).status, 415);
    const batch = d1.batch.bind(d1);
    d1.batch = async (statements) => {
      d1.batch = batch;
      await batch(statements);
      throw new Error("acknowledgement lost");
    };
    const [first, retry] = await Promise.all([post(drink), post(drink)]);
    assert.equal(first.status, 200);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), await first.json());
    assert.equal(
      (await post({ ...drink, action: { kind: "remove", reason: "sold" } })).status,
      409,
    );
    assert.equal(
      db.prepare("select count(*) n from bottles where status='consumed'").get()?.["n"],
      1,
    );
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 1);
    db.exec("update site_memberships set role='viewer'");
    assert.equal((await post(drink)).status, 403);
  });
  await it("uses the exact group returned by the put-away inventory and preserves individual facts", async () => {
    const { db, post, d1 } = setup();
    db.exec("update bottles set needs_put_away=1,lot_code='Lot 4' where id='new'");
    const response = await app.request(
      "http://localhost/api/wine-inventory?stock=put-away",
      {
        headers: { "x-dev-user": "tester" },
      },
      { DB: d1 },
    );
    assert.equal(response.status, 200, await response.clone().text());
    const page = wineInventoryPageSchema.parse(await response.json());
    const wine = page.data[0];
    const groupRead = wine?.stock[0];
    assert.ok(wine !== undefined && groupRead?.stockKey !== undefined);
    assert.equal(groupRead.bottleCount, 1);
    const move = command(
      { kind: "move", storageLocationId: "rack" },
      {
        stockKey: groupRead.stockKey,
        storageLocationId: groupRead.storageLocationId,
        wineVintageId: wine.wineVintageId,
        volumeMl: groupRead.volumeMl,
        quantity: 1,
        pick: "ordinary",
      },
    );
    assert.equal((await post({ ...move, filters: { stock: "put-away" } })).status, 200);
    assert.equal(db.prepare("select bottle_id from bottle_locations").get()?.["bottle_id"], "new");
    assert.equal(
      db.prepare("select needs_put_away from bottles where id='new'").get()?.["needs_put_away"],
      0,
    );
    assert.equal((await post(undo(move))).status, 200);
    assert.equal(
      db
        .prepare("select count(*) n from bottles where needs_put_away=1 and lot_code='Lot 4'")
        .get()?.["n"],
      1,
    );
  });
  await it("moves and undoes an entire rack beyond a page, retaining reserved stock but excluding children and history", async () => {
    const { db, post, d1 } = setup();
    // The local SQLite adapter accepts more parameters than D1.
    let maximumBindings = 0;
    const prepare = d1.prepare.bind(d1);
    d1.prepare = (query) => {
      const statement = prepare(query);
      const bind = statement.bind.bind(statement);
      statement.bind = (...parameters) => {
        maximumBindings = Math.max(maximumBindings, parameters.length);
        return bind(...parameters);
      };
      return statement;
    };
    db.exec(`insert into storage_locations(id,site_id,name,parent_id) values ('shelf','site','Shelf','rack'),('destination','site','Destination',null);
      insert into wine_vintages(id,site_id,base_name,display_name,vintage_label) values ('wine-two','site','White','White','NV');
      with recursive n(i) as (values (1) union all select i+1 from n where i<520)
      insert into bottles(id,site_id,wine_vintage_id) select 'extra'||i,'site','wine-two' from n;
      update bottles set volume_ml=1500,reserved_for='Dinner' where id='old';
      update bottles set status='consumed' where id='unknown';
      insert into bottle_locations(bottle_id,site_id,storage_location_id,position_hint)
        select id,site_id,case when id='new' then 'shelf' else 'rack' end,case when id='old' then 'A1' end from bottles;`);
    const response = await rackPreview(d1);
    assert.equal(response.status, 200);
    const preview = rackPreviewSchema.parse((await response.json<{ data: unknown }>()).data);
    assert.deepEqual(preview.sizes, [
      { volumeMl: 750, quantity: 520 },
      { volumeMl: 1500, quantity: 1 },
    ]);
    assert.equal(preview.wineCount, 2);
    assert.equal(preview.marked, 1);
    assert.equal(preview.reserved, 1);
    assert.equal(preview.positioned, 1);
    assert.equal(preview.line.quantity, 521);
    const move = {
      ...command({ kind: "move", storageLocationId: "destination" }, preview.line),
      filters: { status: "in_stock", siteId: "site", storageLocationId: "rack" },
    };
    const result = await post(move);
    assert.equal(result.status, 200, await result.text());
    assert.equal(
      db
        .prepare("select count(*) n from bottle_locations where storage_location_id='destination'")
        .get()?.["n"],
      521,
    );
    assert.equal(
      db
        .prepare("select storage_location_id from bottle_locations where bottle_id='unknown'")
        .get()?.["storage_location_id"],
      "rack",
    );
    assert.equal(
      db.prepare("select storage_location_id from bottle_locations where bottle_id='new'").get()?.[
        "storage_location_id"
      ],
      "shelf",
    );
    assert.equal(
      db.prepare("select position_hint from bottle_locations where bottle_id='old'").get()?.[
        "position_hint"
      ],
      null,
    );
    assert.equal(
      db.prepare("select reserved_for from bottles where id='old'").get()?.["reserved_for"],
      "Dinner",
    );
    assert.equal((await post(undo(move))).status, 200);
    assert.equal(
      db.prepare("select position_hint from bottle_locations where bottle_id='old'").get()?.[
        "position_hint"
      ],
      "A1",
    );
    assert.equal(
      db
        .prepare("select count(*) n from bottle_locations where storage_location_id='rack'")
        .get()?.["n"],
      522,
    );
    assert.ok(maximumBindings > 0 && maximumBindings <= 100, String(maximumBindings));
  });
  await it("rejects filtered, partial, mixed, unchanged and stale racks and hides previews from readers", async () => {
    const { db, post, interleave, d1 } = setup();
    db.exec(`insert into storage_locations(id,site_id,name) values ('target','site','Target');
      insert into bottle_locations(bottle_id,site_id,storage_location_id) select id,site_id,'rack' from bottles`);
    const response = await rackPreview(d1);
    const { line } = rackPreviewSchema.parse((await response.json<{ data: unknown }>()).data);
    const action = { kind: "move", storageLocationId: "target" } as const;
    const move = command(action, line);
    assert.equal((await post({ ...move, filters: { query: "eligible" } })).status, 400);
    assert.equal((await post(command(action, { ...line, quantity: 1 }))).status, 409);
    assert.equal((await post(command(action, line, await group()))).status, 400);
    assert.equal((await post(command({ kind: "drink" }, line))).status, 400);
    assert.equal((await post(command({ ...action, storageLocationId: "rack" }, line))).status, 400);
    interleave("update bottles set stock_revision=stock_revision+1 where id='old'");
    assert.equal((await post(move)).status, 409);
    assert.equal((await post(move)).status, 409);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    db.exec("update site_memberships set role='viewer'");
    assert.equal((await rackPreview(d1)).status, 403);
  });

  await it("rejects an oversized UTF-8 snapshot without offering a truncated selection", async () => {
    const { db, post, d1 } = setup();
    db.exec(`insert into storage_locations(id,site_id,name) values ('target','site','Target');
      insert into bottle_locations(bottle_id,site_id,storage_location_id) select id,site_id,'rack' from bottles`);
    db.prepare("update bottles set reserved_for = ? where id = 'old'").run("é".repeat(510_000));
    assert.equal((await rackPreview(d1)).status, 422);
    const move = command(
      { kind: "move", storageLocationId: "target" },
      {
        rackId: "rack",
        pick: "rack",
        quantity: 3,
        stockKey: (await group()).stockKey,
      },
    );
    assert.equal((await post(move)).status, 422);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    assert.equal(
      db
        .prepare("select count(*) n from bottle_locations where storage_location_id='rack'")
        .get()?.["n"],
      3,
    );
  });
});

async function rackPreview(d1: D1Database) {
  return app.request(
    "http://localhost/api/stock/rack",
    {
      method: "POST",
      headers: { "x-dev-user": "tester", "content-type": "application/json" },
      body: JSON.stringify({ siteId: "site", rackId: "rack" }),
    },
    { DB: d1 },
  );
}

async function checkRack(
  d1: D1Database,
  rackId = "rack",
  tracked: string[] = [],
  actor = "tester",
) {
  return app.request(
    "http://localhost/api/stock/rack-check",
    {
      method: "POST",
      headers: { "x-dev-user": actor, "content-type": "application/json" },
      body: JSON.stringify({ siteId: "site", rackId, tracked }),
    },
    { DB: d1 },
  );
}
await describe("rack checks", async () => {
  await it("reads an empty rack and all direct stock without writing, even for a viewer", async () => {
    const { db, d1 } = setup();
    db.exec("update site_memberships set role='viewer'");
    assert.equal((await checkRack(d1, "rack", [], "TESTER")).status, 404);
    const empty = await checkRack(d1);
    assert.equal(empty.status, 200);
    assert.deepEqual(rackCheckSchema.parse(await empty.json()).bottles, []);
    db.exec(`insert into storage_locations(id,site_id,name,parent_id) values ('child','site','Inside','rack');
      insert into wine_vintages(id,site_id,base_name,display_name,vintage_label) values ('hidden','other','Hidden','Hidden','Unknown');
      insert into bottles(id,site_id,wine_vintage_id) values ('foreign','other','hidden');
      update bottles set notes='Gift',bottle_number='17',reserved_for='Event' where id='new';
      update bottles set status='consumed' where id='old';
      insert into bottle_locations(bottle_id,site_id,storage_location_id) values ('unknown','site','child'),('old','site','rack'),('new','site','rack');
      with recursive seq(n) as (values (1) union all select n+1 from seq where n<103)
        insert into bottles(id,site_id,wine_vintage_id) select 'bulk'||n,'site','wine' from seq;
      insert into bottle_locations(bottle_id,site_id,storage_location_id) select id,site_id,'rack' from bottles where id like 'bulk%';`);
    const changes = () => db.prepare("select total_changes() n").get()?.["n"];
    const before = changes();
    const rack = rackCheckSchema.parse(await (await checkRack(d1, "rack", ["foreign"])).json());
    assert.equal(rack.canEdit, false);
    assert.equal(rack.bottles.length, 104);
    assert.equal(rack.bottles.find((b) => b.id === "new")?.bottleNotes, "Gift");
    assert.equal(
      rack.bottles.every((b) => b.storageLocationId === "rack"),
      true,
    );
    const extra = rackCheckSchema.parse(await (await checkRack(d1, "rack", ["unknown"])).json());
    assert.equal(extra.stockKey, rack.stockKey);
    assert.equal(extra.bottles.find((b) => b.id === "unknown")?.storageLocationId, "child");
    assert.equal((await checkRack(d1, "other-rack")).status, 404);
    assert.equal(changes(), before);
    db.exec("delete from site_memberships");
    assert.equal((await checkRack(d1)).status, 404);
    db.close();
  });

  await it("rejects count-preserving swaps, changed access and actions outside individual reconciliation", async () => {
    const { db, d1, post, interleave } = setup();
    db.exec(
      "insert into bottle_locations(bottle_id,site_id,storage_location_id) values ('old','site','rack'),('new','site','rack')",
    );
    const rack = rackCheckSchema.parse(await (await checkRack(d1)).json());
    const missing = {
      ...command({ kind: "remove", reason: "missing" }, { id: "old", stockRevision: 0 }),
      expectedRack: { rackId: "rack", stockKey: rack.stockKey },
    };
    assert.equal((await post({ ...missing, action: { kind: "drink" } })).status, 400);
    assert.equal((await post({ ...missing, filters: { query: "eligible" } })).status, 400);
    assert.equal(
      (await post({ ...missing, lines: [{ id: "unknown", stockRevision: 0 }] })).status,
      409,
    );
    interleave("update site_memberships set role='viewer'");
    assert.equal((await post(missing)).status, 403);
    db.exec("update site_memberships set role='editor'");
    interleave(
      "delete from bottle_locations where bottle_id='new';insert into bottle_locations(bottle_id,site_id,storage_location_id) values ('unknown','site','rack')",
    );
    assert.equal((await post(missing)).status, 409);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    assert.equal(
      db.prepare("select count(*) n from bottles where status='in_stock'").get()?.["n"],
      3,
    );
    db.close();
  });
  await it("rechecks the reviewed rack when an unrelated bottle moves, including at commit, and replays exactly once", async () => {
    const { db, d1, post, interleave } = setup();
    const rack = rackCheckSchema.parse(await (await checkRack(d1)).json());
    const move = {
      ...command({ kind: "move", storageLocationId: "rack" }, { id: "new", stockRevision: 0 }),
      expectedRack: { rackId: "rack", stockKey: rack.stockKey },
    };
    interleave(
      "insert into bottle_locations(bottle_id,site_id,storage_location_id) values ('old','site','rack')",
    );
    assert.equal((await post(move)).status, 409);
    assert.equal((await post(move)).status, 409);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 0);
    const current = rackCheckSchema.parse(await (await checkRack(d1)).json());
    const retry = {
      ...move,
      operationId: crypto.randomUUID(),
      expectedRack: { rackId: "rack", stockKey: current.stockKey },
    };
    assert.equal((await post(retry)).status, 200);
    assert.equal((await post(retry)).status, 200);
    assert.equal(db.prepare("select count(*) n from stock_operations").get()?.["n"], 1);
    assert.equal(db.prepare("select count(*) n from bottle_locations").get()?.["n"], 2);
    const updated = rackCheckSchema.parse(await (await checkRack(d1)).json());
    const missing = {
      ...command({ kind: "remove", reason: "missing" }, { id: "old", stockRevision: 0 }),
      expectedRack: { rackId: "rack", stockKey: updated.stockKey },
    };
    db.exec("update bottles set stock_revision=stock_revision+1 where id='new'");
    assert.equal((await post(missing)).status, 409);
    assert.equal(
      db.prepare("select status from bottles where id='old'").get()?.["status"],
      "in_stock",
    );
    db.close();
  });
});

async function history(
  d1: ReturnType<typeof asD1>,
  bottleId: string,
  pageToken?: string,
  actor = "tester",
) {
  return app.request(
    "http://localhost/api/bottles/history",
    {
      method: "POST",
      headers: { "x-dev-user": actor, "content-type": "application/json" },
      body: JSON.stringify({ siteId: "site", bottleId, limit: 2, pageToken }),
    },
    { DB: d1 },
  );
}
async function pageOfHistory(response: Response) {
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return bottleHistoryPageSchema.parse(JSON.parse(body));
}
await it("shows changed physical facts across editors, with dated consumption and a separate reversal", async () => {
  const { db, post, d1 } = setup();
  const viewer = userIdForClerkUser("dev:reader");
  db.prepare("insert into users(id,clerk_user_id) values(?, 'dev:reader')").run(viewer);
  db.prepare("insert into site_memberships(site_id,user_id,role) values ('site',?,'viewer')").run(
    viewer,
  );
  const line = { id: "old", stockRevision: 0 };
  const reserve = command({ kind: "reserve", reservedFor: "Dinner" }, line);
  const drink = command({ kind: "drink", occurredOn: "2025-01-20" }, { ...line, stockRevision: 1 });
  for (const action of [reserve, drink, drink, undo(drink)]) {
    const response = await post(action);
    assert.equal(response.status, 200, await response.text());
  }
  const response = await history(d1, "old", undefined, "reader");
  const raw = await response.clone().text();
  for (const secret of [
    drink.operationId,
    reserve.operationId,
    userIdForClerkUser("dev:tester"),
    "cellar.",
    "stockRevision",
    "eligible",
  ])
    assert.ok(!raw.includes(secret), secret);
  const first = await pageOfHistory(response);
  assert.equal(first.acquisition.acquiredAt, "2020-01-01");
  assert.equal(first.acquisition.initial, null);
  assert.equal(first.totalCount, 3);
  assert.deepEqual(
    first.data.map((e) => [
      e.reversal,
      e.occurredOn,
      e.before.status,
      e.after.status,
      e.after.reservedFor,
    ]),
    [
      [true, null, "consumed", "in_stock", "Dinner"],
      [false, "2025-01-20", "in_stock", "consumed", null],
    ],
  );
  assert.ok(first.nextPageToken !== null);
  const second = await pageOfHistory(await history(d1, "old", first.nextPageToken, "reader"));
  assert.deepEqual(
    second.data.map((e) => e.after.reservedFor),
    ["Dinner"],
  );
  assert.equal(second.nextPageToken, null);
  assert.equal((await history(d1, "unknown", first.nextPageToken, "reader")).status, 400);
  const other = await pageOfHistory(await history(d1, "unknown"));
  assert.equal(other.acquisition.acquiredAt, null);
  assert.equal(other.totalCount, 0);
  db.prepare("delete from site_memberships where user_id=?").run(viewer);
  const denied = await history(d1, "old", first.nextPageToken, "reader");
  assert.equal(denied.status, 404);
  assert.deepEqual(await denied.json(), await (await history(d1, "missing")).json());
  db.close();
});

await it("distinguishes explicitly unassigned storage from missing and contradictory acquisition facts", async (context) => {
  const { db, d1 } = setup();
  context.after(() => {
    db.close();
  });
  const user = userIdForClerkUser("dev:tester");
  db.prepare(
    "insert into mcp_tool_audit_events(id,user_id,site_id,tool_name,target_kind,target_mcp_id,target_persisted_id,input_json,before_json,after_json,affected_record_count) values('add',?,'site','cellar.add_bottles','bottle','old','old','{}','{}','{}',1)",
  ).run(user);
  async function origin(facts: object) {
    db.prepare("update mcp_tool_audit_events set after_json=? where id='add'").run(
      JSON.stringify({ siteId: "site", bottleIds: ["old"], ...facts }),
    );
    return (await pageOfHistory(await history(d1, "old"))).acquisition.initial;
  }
  assert.equal((await origin({ storageLocationId: null }))?.storageLocationId, null);
  for (const facts of [
    {},
    { allocation: { splits: [{ quantity: 1, storageLocationId: "rack", needsPutAway: true }] } },
    { allocation: { splits: [{ quantity: 1, storageLocationId: null, positionHint: "A" }] } },
  ])
    assert.equal(await origin(facts), null, JSON.stringify(facts));
});

await it("recognises the original MCP move and consumption snapshots only with matching input and target", async (context) => {
  const { db, d1 } = setup();
  context.after(() => {
    db.close();
  });
  const user = userIdForClerkUser("dev:tester");
  const insert = db.prepare(
    "insert into mcp_tool_audit_events(id,user_id,site_id,tool_name,target_kind,target_mcp_id,target_persisted_id,input_json,before_json,after_json,affected_record_count) values(?,?,'site',?,'bottle','old','old',?,?,?,1)",
  );
  insert.run(
    "move",
    user,
    "cellar.set_bottle_location",
    '{"bottleId":"old","position":"Top","storageLocationId":"location_1jxt4fnao5tnt"}',
    '{"position":null,"storageLocationId":null}',
    '{"position":"Top","storageLocationId":"location_1jxt4fnao5tnt"}',
  );
  for (const bottleId of ["old", "unknown"])
    insert.run(
      bottleId,
      user,
      "cellar.mark_bottle_consumed",
      JSON.stringify({ bottleId }),
      '{"status":"in_stock"}',
      '{"status":"consumed"}',
    );
  const page = await pageOfHistory(await history(d1, "old"));
  assert.equal(page.totalCount, 2);
  assert.equal(page.data[0]?.after.status, "consumed");
  assert.equal(page.data[1]?.after.positionHint, "Top");
  assert.equal(page.data[1]?.after.storageLocationId, undefined);
  assert.equal(page.data[1]?.before.storageLocationId, null);
  assert.doesNotMatch(JSON.stringify(page), /location_1jxt4fnao5tnt/u);
  assert.equal((await pageOfHistory(await history(d1, "unknown"))).totalCount, 0);
});

await it("retains the initial position when the original single-destination addition is moved later", async (context) => {
  const { db, d1, post } = setup();
  context.after(() => {
    db.close();
  });
  const response = await app.request(
    "http://localhost/api/additions/bottles",
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-dev-user": "tester" },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        siteId: "site",
        wineVintageId: "wine",
        storageLocationId: "rack",
        positionHint: "Top",
        quantity: 1,
      }),
    },
    { DB: d1 },
  );
  assert.equal(response.status, 201, await response.clone().text());
  const id = db.prepare("select bottle_id from bottle_locations where position_hint='Top'").get()?.[
    "bottle_id"
  ];
  assert.ok(typeof id === "string");
  assert.equal(
    (await post(command({ kind: "move", storageLocationId: null }, { id, stockRevision: 0 })))
      .status,
    200,
  );
  const page = await pageOfHistory(await history(d1, id));
  assert.equal(page.acquisition.initial?.positionHint, "Top");
  assert.equal(page.acquisition.initial?.storageLocationId, "rack");
  assert.equal(page.data[0]?.after.storageLocationId, null);
});
