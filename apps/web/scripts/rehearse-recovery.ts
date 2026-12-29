// oxlint-disable import/max-dependencies, node/no-top-level-await -- This local rehearsal is invoked directly with Node.
import { checkMarker, inventoryBucket, restoreBucketCopy } from "./recovery-bucket.ts";
import { insertRow, quoteIdentifier, saveDatabaseCopy } from "./recovery-database.ts";
import { stagePhotos, loadPhoto, expireUploads, finishRemoval } from "../worker/cellar-media.ts";
import { lookupId } from "../shared/cellar-capture.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import { publishReading } from "../worker/cellar-reading.ts";
import { exportOwner } from "./cellar-transfer/export.ts";
import { readExport } from "./cellar-transfer/format.ts";
import { cellarWrite } from "../shared/cellar-change.ts";
import { cellarCommand } from "../shared/cellar-command.ts";
import { executeCommand, readReceipt, replayChange, writeChange } from "../worker/cellar-writer.ts";
import { requirePersonalCellar } from "../worker/api/auth.ts";
import { maintenanceKey, maintenanceMode } from "../worker/maintenance.ts";
import { cellarReader } from "../worker/cellar-reader.ts";
import { z } from "zod";
import { createD1Client } from "@chikachow/booze-db";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { localWorker } from "../test/local-worker.ts";
import { migrateLocal } from "../test/local-d1.ts";
import { DatabaseSync } from "node:sqlite";

type DrillBindings = { DB: D1Database; IMAGE_BUCKET: R2Bucket };
type SchemaRow = { type: string; name: string; tbl_name: string; sql: string };
process.umask(0o077);
for (const key of Object.keys(process.env)) {
  if (!["PATH", "TMPDIR", "TMP", "TEMP"].includes(key)) Reflect.deleteProperty(process.env, key);
}
const work = mkdtempSync(path.join(tmpdir(), "booze-synthetic-recovery-"));
const target = path.join(work, "target");
const owner = "user_dev-drill";
const siteName = "first\nsecond\\nthird\r\nfourth\\r";
const site = "site-drill";
const scope = { siteId: site, userId: owner, subject: "user_original" };
function imageBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (character) => character.codePointAt(0) ?? 0);
}
const photo = imageBytes(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4JmEHAALEAR1doRiYAAAAAElFTkSuQmCC",
);
async function rows<Row = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  ...params: string[]
) {
  return (
    await db
      .prepare(sql)
      .bind(...params)
      .all<Row>()
  ).results;
}
const objects = path.join(work, "objects");
const archiveKey = "history/labels/thumbnail";
const archived = new Uint8Array([0, 128, 255]);
const archiveOptions = {
  httpMetadata: { contentType: "application/octet-stream", cacheControl: "private" },
  customMetadata: { source: "legacy" },
};

function open(dir: string) {
  const worker = localWorker(dir, {
    name: "booze-drill",
    manifest: {
      mainModule: "drill.js",
      modules: {
        "drill.js": {
          type: "esm",
          contents: "export default {fetch(){return new Response(null,{status:404})}}",
        },
      },
    },
  });
  return {
    bindings: async () => worker.getBindings<DrillBindings>(),
    [Symbol.asyncDispose]: async () => worker.dispose(),
  };
}

const schemaQuery =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' ORDER BY type,name";
async function snapshot(db: D1Database, mapping?: { from: string; to: string }) {
  const schema = await rows<SchemaRow>(db, schemaQuery);
  const tables: Record<string, string[]> = {};
  for (const table of [
    ...schema.filter((row) => row.type === "table").map((row) => row.name),
    "sqlite_sequence",
  ]) {
    const contents = await rows(db, "SELECT * FROM " + quoteIdentifier(table));
    // Normalise only the expected subject on the existing internal row.
    if (table === "users" && mapping) {
      const user = contents.find((row) => row["id"] === owner);
      assert.ok(user);
      assert.equal(user["clerk_user_id"], mapping.to);
      user["clerk_user_id"] = mapping.from;
    }
    tables[table] = contents.map((row) => JSON.stringify(row)).toSorted();
  }
  assert.deepEqual(await rows(db, "PRAGMA foreign_key_check"), []);
  return { schema, tables };
}
function restoreOrder(db: DatabaseSync, tables: string[]) {
  const pending = new Set(tables);
  const parents = db.prepare(`select distinct [table] parent from pragma_foreign_key_list(?)
    where not (? = 'storage_locations' and [table] = 'storage_locations')`);
  const ordered: string[] = [];
  while (pending.size > 0) {
    const before = pending.size;
    for (const name of pending) {
      if (parents.all(name, name).some((row) => pending.has(String(row["parent"])))) continue;
      ordered.push(name);
      pending.delete(name);
    }
    assert.ok(pending.size < before, "Unresolved table dependencies");
  }
  return [...ordered, "sqlite_sequence"];
}

async function restore(db: D1Database, input: { sql: string } | { file: string }) {
  const staging =
    "sql" in input
      ? new DatabaseSync(":memory:", { enableForeignKeyConstraints: false })
      : new DatabaseSync(input.file, { readOnly: true });
  try {
    if ("sql" in input) staging.exec(input.sql);
    assert.deepEqual(staging.prepare("PRAGMA foreign_key_check").all(), []);
    const schema = z
      .array(z.object({ type: z.string(), name: z.string(), sql: z.string() }))
      .parse(staging.prepare(schemaQuery).all());
    const tables = schema.filter((r) => r.type === "table");
    const ordered = [...tables, ...schema.filter((r) => r.type === "index")];
    assert.equal(ordered.length, schema.length, "fixture has only tables and indexes");
    for (const row of ordered) await db.prepare(row.sql).run();
    const writes: D1PreparedStatement[] = [];
    for (const name of restoreOrder(
      staging,
      tables.map((t) => t.name),
    )) {
      if (name === "sqlite_sequence") writes.push(db.prepare("DELETE FROM sqlite_sequence"));
      const query =
        name === "storage_locations"
          ? `with recursive tree(id, depth) as (
            select id, 0 from storage_locations where parent_id is null
            union all
            select l.id, tree.depth+1 from storage_locations l join tree on l.parent_id=tree.id
          ) select l.* from storage_locations l join tree using(id) order by tree.depth,l.id`
          : "SELECT * FROM " + quoteIdentifier(name);
      const records = staging.prepare(query).all();
      if (name === "storage_locations") {
        assert.equal(
          records.length,
          staging.prepare("select count(*) n from storage_locations").get()?.["n"],
          "Unresolved legacy location hierarchy",
        );
      }
      for (const rec of records) {
        writes.push(db.prepare(insertRow(name, Object.keys(rec))).bind(...Object.values(rec)));
      }
    }
    await db.batch(writes);
  } finally {
    staging.close();
  }
}

function writer({ DB, IMAGE_BUCKET: bucket }: DrillBindings, identity = scope) {
  return {
    db: createD1Client(DB),
    scope: identity,
    bucket,
  };
}
const readLabel = { mode: "read", append: false, version: null } as const;
const label = () => new File([photo], "new.png", { type: "image/png" });
async function addBottle(env: DrillBindings, identity = scope) {
  const ctx = writer(env, identity);
  const uploadId = crypto.randomUUID();
  const { captureId, evidenceIds, selection } = await stagePhotos(
    ctx,
    uploadId,
    [label()],
    null,
    "retain",
    readLabel,
  );
  const { readingId } = selection;
  assert.ok(readingId !== null);
  assert.ok(
    await publishReading(ctx, readingId, async () => ({
      model: "fixture",
      extractorId: "fixture",
      result: labelExtractionFixture(),
    })),
  );
  const { revision } = await cellarReader(ctx.db, identity)(["bottles"]);
  const request = cellarCommand.parse({
    command: "register_bottles",
    arguments: {
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      entries: [
        {
          beverage: { id: "reserve" },
          action: { add: { quantity: 1, locationId: "garage", reservedFor: "PRIVATE dinner" } },
          evidence: { captureId, selectionVersion: selection.version, readingId },
        },
      ],
    },
  });
  const receipt = await executeCommand(ctx, request);
  const bottle = receipt.results[0]?.bottleIds?.[0];
  const original = evidenceIds[0];
  assert.ok(bottle !== undefined && original !== undefined);
  return { request, receipt, bottle, original, uploadId, readingId };
}

// A pre-cutover temporary lookup leaves a durable claim and a shared note. Neither
// expiry nor voiding the bottle may erase its links or reopen the addition.
async function expiredClaim(env: DrillBindings, first: Awaited<ReturnType<typeof addBottle>>) {
  const ctx = writer(env);
  const { captureId } = await stagePhotos(ctx, lookupId(), [label()], null, "find", {
    mode: "skip",
    append: false,
    version: null,
  });
  const request = cellarWrite.parse({
    captureId,
    requestId: crypto.randomUUID(),
    expectedRevision: first.receipt.revision,
    actions: [
      {
        kind: "create",
        type: "bottle",
        fields: {
          beverageId: "reserve",
          bottleNumber: "017",
          purchase: { seller: "PRIVATE cellar" },
          removal: { outcome: "gift", occurredOn: "2026-01-01" },
        },
      },
      {
        kind: "create",
        type: "note",
        fields: {
          text: "PRIVATE pair",
          subjects: [
            { type: "bottle", id: { created: 0 } },
            { type: "bottle", id: first.bottle },
          ],
        },
      },
    ],
  });
  const receipt = await writeChange(ctx, request);
  const result = receipt.results[0];
  assert.ok(result && "created" in result);
  const [hidden] = result.created;
  assert.ok(hidden !== undefined);
  const edit = (fields: object) =>
    cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: receipt.revision,
      actions: [{ kind: "update", type: "bottle", ids: [hidden], fields }],
    });
  const noop = edit({ bottleNumber: "017" });
  const settled = { revision: receipt.revision, results: [{ updated: [] }] };
  assert.deepEqual(await writeChange(ctx, noop), settled);
  const voided = await writeChange(
    ctx,
    edit({ void: { corrects: receipt.revision, reason: "PRIVATE duplicate" } }),
  );
  await expireUploads(ctx, "2999-01-01");
  await finishRemoval(ctx);
  return { request, receipt, hidden, noop, settled, voided };
}

// A permanent backup must not silently retain a temporary lookup or
// include a removal in progress. Workflow and multipart inventories also
// need independent checks by the operator.
async function frozenState({ DB, IMAGE_BUCKET }: DrillBindings) {
  await checkMarker(IMAGE_BUCKET, "closed");
  const unsettled = await rows(
    DB,
    `SELECT 1 FROM cellar_evidence WHERE
    source='lookup' OR upload_id IS NOT NULL OR
    (source='photo' AND ((ready_at IS NULL AND withdrawn_at IS NULL)
      OR json_extract(details_json,'$.removal')='pending'))
    OR (source='reading' AND json_extract(details_json,'$.temporary')=1)
    OR (source='reading' AND ready_at IS NULL AND withdrawn_at IS NULL
      AND json_extract(details_json,'$.failed') IS NULL) LIMIT 1`,
  );
  assert.equal(unsettled.length, 0, "Unsettled media");
  return { database: await snapshot(DB), inventory: await inventoryBucket(IMAGE_BUCKET) };
}

async function compareFrozen(
  env: DrillBindings,
  baseline: Awaited<ReturnType<typeof frozenState>>,
  from: string,
  to: string,
) {
  assert.deepEqual(await snapshot(env.DB, { from, to }), baseline.database);
  assert.deepEqual(await inventoryBucket(env.IMAGE_BUCKET), baseline.inventory);
}

// Exercise the operator's statement against restored local D1. Reversing
// identity must preserve any work admitted after the first reopening.
async function rehearseSwitch(
  env: DrillBindings,
  first: Awaited<ReturnType<typeof addBottle>>,
  expired: Awaited<ReturnType<typeof expiredClaim>>,
) {
  const { DB, IMAGE_BUCKET: bucket } = env;
  const db = createD1Client(DB);
  const sql = readFileSync(new URL("./switch-clerk-owner.sql", import.meta.url), "utf8");
  const change = async (next: string, current: string, user = owner, siteId = site) =>
    rows(DB, sql, next, user, current, siteId);
  const resolve = async (subject: string) =>
    requirePersonalCellar(db, subject, {
      CELLAR_OWNER_SUBJECT: subject,
      CELLAR_SITE_ID: site,
    });
  const next = "user_production";
  const old = scope.subject;
  const baseline = await frozenState(env);
  for (const invalid of [
    "",
    " ",
    "user_",
    "user_bad id",
    "user_bad\n",
    "sess_wrong",
    old,
    "user_taken",
  ]) {
    assert.deepEqual(await change(invalid, old), [], "Invalid or occupied subject");
  }
  assert.deepEqual(await change(next, "stale"), []);
  assert.deepEqual(await change(next, old, "other"), []);
  assert.deepEqual(await change(next, old, owner, "other"), []);
  // A legacy subject that could not be restored must stop the forward switch.
  await DB.prepare("UPDATE users SET clerk_user_id='legacy' WHERE id=?").bind(owner).run();
  assert.deepEqual(await change(next, "legacy"), []);
  await DB.prepare("UPDATE users SET clerk_user_id=? WHERE id=?").bind(old, owner).run();
  await DB.prepare("INSERT INTO site_memberships(site_id,user_id,role) VALUES(?,'other','viewer')")
    .bind(site)
    .run();
  assert.deepEqual(await change(next, old), []);
  await DB.prepare("DELETE FROM site_memberships WHERE user_id='other'").run();
  await DB.prepare("INSERT INTO sites(id,name) VALUES('elsewhere','Elsewhere')").run();
  await DB.prepare(
    "INSERT INTO site_memberships(site_id,user_id,role) VALUES('elsewhere',?,'viewer')",
  )
    .bind(owner)
    .run();
  assert.deepEqual(await change(next, old), [], "Owner belongs to a second site");
  await DB.prepare("DELETE FROM site_memberships WHERE site_id='elsewhere'").run();
  await DB.prepare("DELETE FROM sites WHERE id='elsewhere'").run();
  await DB.prepare("UPDATE site_memberships SET role='editor' WHERE site_id=?").bind(site).run();
  assert.deepEqual(await change(next, old), []);
  await DB.prepare("UPDATE site_memberships SET role='owner' WHERE site_id=?").bind(site).run();
  assert.deepEqual(await frozenState(env), baseline);

  async function switchOwner(from: string, to: string) {
    await checkMarker(bucket, "closed");
    assert.deepEqual(await change(to, from), [{ id: owner }]);
    assert.deepEqual(await change(to, from), []);
    await assert.rejects(resolve(from), { status: 403 });
    const identity = await resolve(to);
    assert.deepEqual(identity, { ...scope, subject: to });
  }

  async function verify(frozen: typeof baseline, original: string, expectedBottles: string[]) {
    await checkMarker(bucket, "closed");
    await compareFrozen(env, frozen, original, next);
    const identity = await resolve(next);
    await bucket.put(maintenanceKey, new ArrayBuffer(0), { customMetadata: { mode: "verify" } });
    await checkMarker(bucket, "verify");
    assert.equal(await maintenanceMode(bucket), "verify");
    const ctx = writer(env, identity);
    const { data } = await cellarReader(ctx.db, identity)(["bottles"]);
    assert.deepEqual(data.bottles?.map((b) => b.id).toSorted(), expectedBottles.toSorted());
    assert.deepEqual(new Uint8Array((await loadPhoto(ctx, first.original)).bytes), photo);
    await compareFrozen(env, frozen, original, next);
    await checkMarker(bucket, "verify");
    return ctx;
  }

  await switchOwner(old, next);
  await DB.prepare("UPDATE sites SET name='Unexpected' WHERE id=?").bind(site).run();
  await assert.rejects(compareFrozen(env, baseline, old, next), { code: "ERR_ASSERTION" });
  await DB.prepare("UPDATE sites SET name=? WHERE id=?").bind(siteName, site).run();
  await verify(baseline, old, [first.bottle]);
  // Abort verification and retry without reopening the old identity or
  // requesting a browser read that would be unavailable under closure.
  await bucket.put(maintenanceKey, new ArrayBuffer(0));
  await switchOwner(next, old);
  assert.deepEqual(await frozenState(env), baseline);
  await switchOwner(old, next);
  const migrated = await verify(baseline, old, [first.bottle]);
  await bucket.delete(maintenanceKey);
  assert.equal(await maintenanceMode(bucket), "open");
  assert.deepEqual(await executeCommand(migrated, first.request), first.receipt);
  assert.deepEqual(await replayChange(migrated, expired.request), expired.receipt);
  assert.deepEqual(await replayChange(migrated, expired.noop), expired.settled);
  await assert.rejects(
    writeChange(migrated, { ...expired.noop, expectedRevision: expired.voided.revision }),
    /retryConflict/u,
  );
  await assert.rejects(
    writeChange(migrated, {
      ...expired.request,
      requestId: crypto.randomUUID(),
      expectedRevision: expired.voided.revision,
    }),
    /captureClaimed/u,
  );
  await compareFrozen(env, baseline, old, next);
  const later = await addBottle(env, migrated.scope);
  await bucket.put(maintenanceKey, new ArrayBuffer(0));
  const beforeRollback = await frozenState(env);
  await switchOwner(next, old);
  await checkMarker(bucket, "closed");
  await compareFrozen(env, beforeRollback, next, old);
  await switchOwner(old, next);
  const restored = await verify(beforeRollback, next, [first.bottle, later.bottle]);
  await bucket.delete(maintenanceKey);
  assert.equal(await maintenanceMode(bucket), "open");
  for (const addition of [first, later]) {
    assert.deepEqual(await executeCommand(restored, addition.request), addition.receipt);
    assert.deepEqual(
      (await readReceipt(restored, addition.request.arguments.requestId)).result,
      addition.receipt,
    );
    const upload = await stagePhotos(
      restored,
      addition.uploadId,
      [label()],
      null,
      "retain",
      readLabel,
    );
    assert.deepEqual(upload.selection, {
      version: addition.original,
      ids: [addition.original],
      origin: "browser",
      readingId: addition.readingId,
    });
    assert.deepEqual(upload.evidenceIds, [addition.original]);
    assert.deepEqual(new Uint8Array((await loadPhoto(restored, addition.original)).bytes), photo);
  }
  const afterRollback = await snapshot(DB);
  assert.equal(afterRollback.tables["cellar_bottles"]?.length, 3);
  assert.deepEqual(afterRollback, beforeRollback.database);
  assert.deepEqual(await inventoryBucket(bucket), beforeRollback.inventory);
}

async function save() {
  await using worker = open(target);
  const source = await worker.bindings();
  const { DB, IMAGE_BUCKET: bucket } = source;
  // A real export exceeded D1's SQL statement limit and listed children before parents.
  const text = JSON.stringify({ text: "Étiquette d'essai\n".repeat(8500) });
  assert.ok(new TextEncoder().encode(text).length > 100_000);
  await DB.batch([
    DB.prepare("INSERT INTO users(id,clerk_user_id) VALUES('other','user_taken')"),
    DB.prepare("insert into users(id,clerk_user_id) values(?,?)").bind(owner, scope.subject),
    DB.prepare("insert into sites(id,name) values(?,?)").bind(site, siteName),
    DB.prepare("insert into site_memberships(site_id,user_id,role) values(?,?,'owner')").bind(
      site,
      owner,
    ),
    DB.prepare(
      "insert into label_extractions(id,raw_text_json,extracted_fields_json) values('legacy',?,'{}')",
    ).bind(text),
    DB.prepare(
      "insert into storage_locations(id,site_id,name) values('rack',?,'Rack'),('room',?,'Room')",
    ).bind(site, site),
    DB.prepare("update storage_locations set parent_id='room' where id='rack'"),
    DB.prepare("insert into cellar_locations(site_id,id,name) values(?,'garage','Garage')").bind(
      site,
    ),
    DB.prepare("insert into cellar_beverages(site_id,id,name) values(?,'reserve','Reserve')").bind(
      site,
    ),
    // Historical instruction flags and private text survive the cutover exactly.
    DB.prepare(
      "insert into cellar_annotations(site_id,id,kind,author,body_json) values(?,'historical','note',?,?)",
    ).bind(
      site,
      owner,
      JSON.stringify({ text: "Private historical preference", instruction: true }),
    ),
  ]);
  const addition = await addBottle(source);
  const expired = await expiredClaim(source, addition);
  await bucket.put(archiveKey, archived, archiveOptions);
  await bucket.put("history/reading.json", "{}", {
    httpMetadata: { contentType: "application/json" },
  });
  await bucket.put(maintenanceKey, new ArrayBuffer(0));
  // Simulate unsettled media on disposable storage only.
  for (const [kind, details, ready] of [
    ["lookup", "{}", "2026-01-01"],
    ["photo", '{"removal":"pending"}', "2026-01-01"],
    ["photo", "{}", null],
    ["reading", "{}", null],
    ["reading", '{"temporary":true}', "2026-01-01"],
  ]) {
    await DB.prepare(
      "INSERT INTO cellar_evidence(site_id,id,source,details_json,ready_at) VALUES(?,'unsettled',?,?,?)",
    )
      .bind(site, kind, details, ready)
      .run();
    await assert.rejects(frozenState(source), /Unsettled media/u);
    await DB.prepare("DELETE FROM cellar_evidence WHERE id='unsettled'").run();
  }
  const baseline = await frozenState(source);
  assert.equal(baseline.database.tables["cellar_bottles"]?.length, 2);
  assert.equal(baseline.database.tables["cellar_operations"]?.length, 4);
  assert.deepEqual(
    baseline.inventory.map((item) => item.key),
    [archiveKey, "history/reading.json", "sites/" + site + "/cellar/" + addition.original],
  );
  // A local restore can list the same objects in a different order from R2.
  // Reverse each page, including the page with the operational marker.
  const shuffled = {
    get: bucket.get.bind(bucket),
    list: async (options?: R2ListOptions) => {
      const page = await bucket.list(options);
      page.objects.reverse();
      return page;
    },
  };
  assert.deepEqual(await inventoryBucket(shuffled, objects, 2), baseline.inventory);
  await assert.rejects(
    inventoryBucket({
      ...shuffled,
      list: async () => {
        const page = await bucket.list();
        page.objects.push(...page.objects);
        return page;
      },
    }),
    /Duplicate object key/u,
  );
  const file = path.join(work, "bound.sqlite");
  saveDatabaseCopy(baseline.database, file);
  const archive = await exportCopy(file, bucket, "before");
  return { addition, expired, baseline, file, archive };
}

async function exportCopy(file: string, bucket: R2Bucket, name: string) {
  using db = new DatabaseSync(file, { readOnly: true });
  const directory = path.join(work, name);
  await exportOwner(db, scope, bucket, directory);
  return readExport(directory);
}

// A SQL dump can list children first and encode real and literal line breaks.
// Exercise the importer independently of the local database simulator's exporter.
async function rehearseSQL() {
  await using worker = open(path.join(work, "sql"));
  const { DB } = await worker.bindings();
  const sql = String.raw`
    CREATE TABLE children (id INTEGER PRIMARY KEY AUTOINCREMENT, parent INTEGER REFERENCES parents(id));
    INSERT INTO children VALUES(7,3);
    CREATE TABLE parents (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO parents VALUES(3,'first'||char(10)||'second\nthird'||char(13,10)||'fourth\r');
  `;
  await assert.rejects(restore(DB, { sql: sql.replace("VALUES(7,3)", "VALUES(7,4)") }), {
    code: "ERR_ASSERTION",
  });
  await restore(DB, { sql });
  assert.equal(
    await DB.prepare(
      "SELECT name FROM parents JOIN children ON parents.id=children.parent WHERE children.id=7",
    ).first("name"),
    siteName,
  );
  assert.equal(
    await DB.prepare("SELECT seq FROM sqlite_sequence WHERE name='children'").first("seq"),
    7,
  );
}

try {
  await rehearseSQL();
  migrateLocal(target);
  const { addition, expired, baseline, file, archive } = await save();
  assert.throws(
    () => {
      saveDatabaseCopy(baseline.database, file);
    },
    { code: "EEXIST" },
  );
  await using worker = open(path.join(work, "recovered"));
  const restored = await worker.bindings();
  const { DB, IMAGE_BUCKET: bucket } = restored;
  await bucket.put(maintenanceKey, new ArrayBuffer(0));
  await restore(DB, { file });
  assert.deepEqual(await snapshot(DB), baseline.database);
  assert.equal(await DB.prepare("SELECT name FROM sites").first("name"), siteName);
  await restoreBucketCopy(bucket, objects);
  await assert.rejects(restoreBucketCopy(bucket, objects), { code: "ERR_ASSERTION" });
  assert.deepEqual(await frozenState(restored), baseline);

  // Neither byte count alone nor matching bytes with lost metadata suffice.
  await bucket.put(archiveKey, new Uint8Array([0, 128, 254]), archiveOptions);
  await assert.rejects(compareFrozen(restored, baseline, scope.subject, scope.subject), {
    code: "ERR_ASSERTION",
  });
  await bucket.put(archiveKey, archived);
  await assert.rejects(compareFrozen(restored, baseline, scope.subject, scope.subject), {
    code: "ERR_ASSERTION",
  });
  await bucket.put(archiveKey, archived, archiveOptions);
  assert.deepEqual(await frozenState(restored), baseline);
  const ctx = writer(restored);
  const { data } = await cellarReader(ctx.db, scope)(["bottles", "evidence", "annotations"]);
  assert.deepEqual(data.annotations?.find((n) => n.id === "historical")?.body, {
    text: "Private historical preference",
  });
  assert.deepEqual(data.annotations?.find((n) => n.id !== "historical")?.subjects, [
    { type: "bottle", id: addition.bottle },
  ]);
  assert.equal(
    await DB.prepare(
      "select json_extract(body_json,'$.instruction') as flag from cellar_annotations where id='historical'",
    ).first("flag"),
    1,
  );
  assert.deepEqual(
    data.bottles?.map((b) => b.id),
    [addition.bottle],
  );
  assert.deepEqual(data.evidence?.find((e) => e.id === addition.original)?.bottleIds, [
    addition.bottle,
  ]);
  assert.deepEqual(new Uint8Array((await loadPhoto(ctx, addition.original)).bytes), photo);
  const recovered = await snapshot(DB);
  assert.deepEqual(recovered, baseline.database);
  const copy = path.join(work, "recovered.sqlite");
  saveDatabaseCopy(recovered, copy);
  assert.deepEqual(await exportCopy(copy, bucket, "after"), archive);
  assert.deepEqual(
    archive.effects.map((e) => [e.revision, e.id]),
    [
      [1, addition.receipt.revision],
      [2, expired.receipt.revision],
      [3, expired.voided.revision],
    ],
  );
  assert.partialDeepStrictEqual(archive.effects[2]?.changes[0], {
    id: expired.hidden,
    void: { corrects: expired.receipt.revision, reason: "PRIVATE duplicate" },
    before: { removal: { outcome: "gift", occurredOn: "2026-01-01" } },
  });
  assert.doesNotMatch(JSON.stringify(archive.data.operations), /PRIVATE/u);
  assert.partialDeepStrictEqual(
    archive.data.bottles.find((b) => b.id === expired.hidden),
    {
      status: "void",
      beverageId: "reserve",
      bottleNumber: "017",
    },
  );
  assert.partialDeepStrictEqual(
    archive.data.bottles.find((b) => b.id === addition.bottle),
    {
      status: "inStock",
      beverageId: "reserve",
      locationId: "garage",
    },
  );
  assert.deepEqual(archive.data.purchases, [
    { id: expired.hidden, purchase: { seller: "PRIVATE cellar" } },
  ]);
  assert.deepEqual(archive.data.reservations, [
    { id: addition.bottle, reservedFor: "PRIVATE dinner" },
  ]);
  assert.deepEqual(archive.data.annotations.find((n) => n.id !== "historical")?.subjects, [
    { type: "bottle", id: expired.hidden },
    { type: "bottle", id: addition.bottle },
  ]);
  assert.equal(archive.data.evidence.length, 1);
  assert.equal(archive.data.readings.length, 1);
  assert.deepEqual(archive.data.evidence[0]?.selection, {
    ids: [addition.original],
    origin: "browser",
    readingId: addition.readingId,
  });
  assert.deepEqual(archive.provenance[0]?.result, labelExtractionFixture());
  process.stdout.write(
    "Restored local D1 and all R2 pages, verified object bytes, metadata, owner export, hidden links and retained reading.\n",
  );
  await rehearseSwitch(restored, addition, expired);
  process.stdout.write(
    "Verified Clerk subject guards, closed retry, rollback after later stock and receipt replay.\n",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
