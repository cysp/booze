// oxlint-disable import/max-dependencies, node/no-top-level-await -- This local rehearsal is invoked directly with Node.
import { maintenance, maintenanceKey } from "../worker/maintenance.ts";
import { convert } from "./cellar-transfer/convert.ts";
import { loadConverted, schemaQuery } from "./cellar-transfer/load.ts";
import { reconcile } from "./cellar-transfer/verify.ts";
import { stagePhotos, loadPhoto } from "../worker/cellar-media.ts";
import { browserWrite } from "../shared/cellar-change.ts";
import { writeChange } from "../worker/cellar-writer.ts";
import { cellarReader } from "../worker/cellar-reader.ts";
import { z } from "zod";
import { createD1Client } from "@chikachow/booze-db";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { getPlatformProxy } from "wrangler";
import { DatabaseSync } from "node:sqlite";

type DrillBindings = { DB: D1Database; IMAGE_BUCKET: R2Bucket };
const entrySchema = z.object({
  key: z.string(),
  kinds: z.array(z.string()),
  bytes: z.number(),
  sha256: z.string(),
  httpMetadata: z.object({ contentType: z.string() }),
  customMetadata: z.record(z.string(), z.string()),
});
type Entry = z.infer<typeof entrySchema>;
type SchemaRow = { type: string; name: string; tbl_name: string; sql: string };
process.umask(0o077);
for (const key of Object.keys(process.env)) {
  if (!["PATH", "TMPDIR", "TMP", "TEMP"].includes(key)) Reflect.deleteProperty(process.env, key);
}
Object.assign(process.env, {
  CI: "true",
  CLOUDFLARE_CF_FETCH_ENABLED: "false",
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_WRITE_LOGS: "false",
});
const root = fileURLToPath(new URL("../../../", import.meta.url));
const web = path.join(root, "apps/web");
const cli = path.join(web, "node_modules/wrangler/bin/wrangler.js");
const work = mkdtempSync(path.join(tmpdir(), "booze-synthetic-recovery-"));
const target = path.join(work, "target");
const sample = {
  wine: { wineryName: "Synthetic producer", designation: "Reviewed" },
  bottle: { notes: "Hand-corrected notes" },
};
const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const objects = {
  modern: "owned/photo.png",
  legacy: "legacy/shared.png",
  unassigned: "legacy/unassigned.png",
  thumbnail: "legacy/shared-preview.png",
  extraction: "runs/reviewed-extraction.json",
  error: "runs/old-error.json",
};
const owner = "user_dev-drill";
const site = "site-drill";
const scope = { siteId: site, userId: owner, subject: "dev:drill" };
const capture = "capture-drill";
const oldCapture = "capture-legacy";
function imageBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (character) => character.codePointAt(0) ?? 0);
}
const photo = imageBytes(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4JmEHAALEAR1doRiYAAAAAElFTkSuQmCC",
);
const legacyPhoto = imageBytes(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgsg4EAADRAI9zdWVmAAAAAElFTkSuQmCC",
);
const thumbnail = imageBytes(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOo5OcBAAGZAJUegQ5nAAAAAElFTkSuQmCC",
);
const evidence = {
  captureId: capture,
  runId: "run-new",
  extractor: "synthetic",
  rawResponse: "Étiquette – 2022",
  images: ["modern", "legacy"],
};
const oldError = { captureId: capture, runId: "run-old", error: "synthetic upstream timeout" };
const rawText = JSON.stringify({ text: "Étiquette d'essai\n".repeat(8500) });
const controls: string[] = [];
const report: Record<string, unknown> = {
  node: process.version,
  wrangler: z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(path.join(web, "node_modules/wrangler/package.json"), "utf8")))
    .version,
  sha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  controls,
};
const quoteIdentifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';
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
function options(meta: Pick<R2Object, "httpMetadata" | "customMetadata">) {
  return { httpMetadata: meta.httpMetadata ?? {}, customMetadata: meta.customMetadata ?? {} };
}
function config(dir: string) {
  return path.join(dir, "wrangler.json");
}
function runD1(dir: string, ...args: string[]) {
  return execFileSync(process.execPath, [cli, "d1", ...args, "--local", "--config", config(dir)], {
    cwd: dir,
    env: process.env,
    encoding: "utf8",
    timeout: 60000,
  });
}
async function open(dir: string) {
  const proxy = await getPlatformProxy<DrillBindings>({
    configPath: config(dir),
    persist: { path: path.join(dir, ".wrangler/state/v3") },
    remoteBindings: false,
    envFiles: [],
  });
  return { env: proxy.env, [Symbol.asyncDispose]: async () => proxy.dispose() };
}
function setup(dir: string) {
  mkdirSync(dir);
  writeFileSync(
    config(dir),
    JSON.stringify({
      name: "booze-drill",
      compatibility_date: "2026-05-30",
      d1_databases: [
        {
          binding: "DB",
          database_name: "synthetic",
          database_id: "00000000-0000-4000-8000-000000000001",
          migrations_dir: "migrations",
          migrations_pattern: "migrations/**/*.sql",
        },
      ],
      r2_buckets: [{ binding: "IMAGE_BUCKET", bucket_name: "booze-synthetic-drill" }],
    }),
  );
}
async function seed({ DB: db, IMAGE_BUCKET: bucket }: DrillBindings) {
  const put = async (
    key: string,
    body: Uint8Array<ArrayBuffer> | string,
    contentType: string,
    customMetadata: Record<string, string> = {},
  ) => bucket.put(key, body, { httpMetadata: { contentType }, customMetadata });
  await put(objects.modern, photo, "image/png", { captureWriteId: "modern" });
  await put(objects.legacy, legacyPhoto, "image/png");
  await put(objects.unassigned, photo, "image/png");
  await put(objects.thumbnail, thumbnail, "image/png");
  await put(objects.extraction, JSON.stringify(evidence), "application/json");
  await put(objects.error, JSON.stringify(oldError), "application/json");
  const values: D1PreparedStatement[] = [];
  function add(table: string, row: Record<string, string | number>) {
    const fields = Object.keys(row);
    values.push(
      db
        .prepare(
          "INSERT INTO " +
            quoteIdentifier(table) +
            " (" +
            fields.map((name) => quoteIdentifier(name)).join(",") +
            ") VALUES (" +
            fields.map(() => "?").join(",") +
            ")",
        )
        .bind(...Object.values(row)),
    );
  }
  add("users", { id: owner, clerk_user_id: "dev:drill" });
  add("users", { id: "user_dev-nonmember", clerk_user_id: "dev:nonmember" });
  add("sites", { id: site, name: "Synthetic cellar" });
  add("site_memberships", { site_id: site, user_id: owner, role: "owner" });
  add("storage_locations", { id: "rack", site_id: site, name: "Rack" });
  // The exported child precedes its parent after a legacy reassignment.
  add("storage_locations", { id: "room", site_id: site, name: "Room" });
  values.push(db.prepare("update storage_locations set parent_id='room' where id='rack'"));
  add("wineries", { id: "winery", site_id: site, name: "Synthetic producer" });
  add("wine_vintages", {
    id: "wine",
    site_id: site,
    winery_id: "winery",
    base_name: "Synthetic",
    display_name: "Synthetic 2022",
    vintage_year: 2022,
    vintage_status: "year",
    vintage_label: "2022",
  });
  add("grape_varieties", { id: "grape", name: "Synthetic grape" });
  add("wine_constituents", {
    site_id: site,
    wine_vintage_id: "wine",
    grape_variety_id: "grape",
    percentage: 88.5,
  });
  add("review_sources", { id: "critic", site_id: site, name: "Synthetic critic" });
  add("critic_reviews", {
    id: "review",
    site_id: site,
    wine_vintage_id: "wine",
    review_source_id: "critic",
    rating_text: "4.5 / 5",
    rating_scale: "5",
    rating_value: 4.5,
    provenance: "Synthetic tasting",
  });
  add("wine_awards", {
    id: "award",
    site_id: site,
    wine_vintage_id: "wine",
    award_name: "Synthetic cup",
    award_level: "Gold",
  });
  for (const status of ["in_stock", "consumed"])
    add("bottles", { id: "bottle-" + status, site_id: site, wine_vintage_id: "wine", status });
  add("bottle_locations", {
    bottle_id: "bottle-in_stock",
    site_id: site,
    storage_location_id: "rack",
  });
  add("bottle_captures", {
    id: capture,
    site_id: site,
    user_id: owner,
    status: "needs_review",
    review_revision: 7,
    review_candidate_json: JSON.stringify(sample),
    workflow_instance_id: "settled-owner",
    storage_location_id: "rack",
  });
  add("bottle_captures", { id: oldCapture, site_id: site, user_id: owner, status: "failed" });
  for (const [asset, key] of [
    ["modern", objects.modern],
    ["legacy", objects.legacy],
    ["unassigned", objects.unassigned],
  ] as const) {
    const bytes = asset === "legacy" ? legacyPhoto : photo;
    add("image_assets", {
      id: asset,
      site_id: site,
      sha256: sha(bytes),
      r2_key: key,
      content_type: "image/png",
      size_bytes: bytes.length,
      uploaded_by_user_id: owner,
      ...(asset === "legacy"
        ? {
            thumbnail_r2_key: objects.thumbnail,
            thumbnail_content_type: "image/png",
            thumbnail_size_bytes: thumbnail.length,
          }
        : {}),
    });
  }
  add("capture_image_uploads", {
    capture_id: capture,
    sort_order: 0,
    write_id: "modern",
    r2_key: objects.modern,
    sha256: sha(photo),
    content_type: "image/png",
    size_bytes: photo.length,
    original_filename: "owned.png",
  });
  for (const [cap, asset, order] of [
    [capture, "modern", 0],
    [capture, "legacy", 1],
    [oldCapture, "legacy", 0],
  ] as const)
    add("bottle_capture_images", {
      capture_id: cap,
      sort_order: order,
      image_asset_id: asset,
      original_filename: asset + ".png",
    });
  const run = {
    capture_id: capture,
    extractor_version: "fixture",
    prompt_version: "fixture",
    schema_version: "fixture",
  };
  add("bottle_capture_runs", {
    ...run,
    id: "run-old",
    created_at: "2026-01-01",
    attempt_number: 1,
    status: "failed",
    error_detail_r2_key: objects.error,
    error_detail_content_type: "application/json",
    error_detail_size_bytes: byteLength(JSON.stringify(oldError)),
  });
  add("bottle_capture_runs", {
    ...run,
    id: "run-new",
    created_at: "2026-01-02",
    attempt_number: 2,
    status: "needs_review",
    import_candidate_json: JSON.stringify(sample),
    extraction_r2_key: objects.extraction,
    extraction_content_type: "application/json",
    extraction_size_bytes: byteLength(JSON.stringify(evidence)),
  });
  add("label_extractions", {
    id: "extraction",
    bottle_id: "bottle-in_stock",
    wine_vintage_id: "wine",
    capture_id: capture,
    capture_run_id: "run-new",
    raw_text_json: rawText,
    extracted_fields_json: JSON.stringify({ designation: "Reviewed" }),
  });
  add("addition_receipts", {
    user_id: owner,
    site_id: site,
    kind: "bottles",
    operation_id: "synthetic-operation",
    fingerprint: "synthetic",
    result_json: JSON.stringify({ bottleIds: ["bottle-in_stock", "bottle-consumed"] }),
  });
  add("mcp_tool_audit_events", {
    id: "audit",
    user_id: owner,
    site_id: site,
    tool_name: "synthetic",
    target_kind: "bottle",
    target_mcp_id: "synthetic",
    target_persisted_id: "bottle-in_stock",
    input_json: "{}",
    before_json: "null",
    after_json: "{}",
    affected_record_count: 1,
  });
  await db.batch(values);
  // Cross both the 128-row comparison page and 32-row write batch boundaries.
  await db
    .prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<127)
    INSERT INTO bottles(id,site_id,wine_vintage_id,status)
    SELECT 'extra-' || n, ?, 'wine', 'in_stock' FROM seq`)
    .bind(site)
    .run();
}
async function snapshot(db: D1Database) {
  const schema = await rows<SchemaRow>(db, schemaQuery);
  const tables: Record<string, string[]> = {};
  for (const table of [
    ...schema.filter((row) => row.type === "table").map((row) => row.name),
    "sqlite_sequence",
  ]) {
    const contents = await rows(db, "SELECT * FROM " + quoteIdentifier(table));
    tables[table] = contents.map((row) => JSON.stringify(row)).toSorted();
  }
  assert.deepEqual(await rows(db, "PRAGMA foreign_key_check"), []);
  return { schema, tables };
}
async function classify({ DB: db }: DrillBindings) {
  const refs = new Map<string, string[]>();
  function record(key: string | null, kind: string) {
    if (key !== null) refs.set(key, [...(refs.get(key) ?? []), kind]);
  }
  for (const row of await rows<{ r2_key: string; thumbnail_r2_key: string | null }>(
    db,
    "SELECT * FROM image_assets",
  )) {
    record(row.r2_key, "original");
    record(row.thumbnail_r2_key, "thumbnail");
  }
  for (const row of await rows<{
    extraction_r2_key: string | null;
    error_detail_r2_key: string | null;
  }>(db, "SELECT * FROM bottle_capture_runs")) {
    record(row.extraction_r2_key, "extraction");
    record(row.error_detail_r2_key, "error");
  }
  for (const row of await rows<{ id: string; site_id: string }>(
    db,
    "select id,site_id from cellar_evidence where source='photo' and ready_at is not null and json_extract(details_json,'$.removal') is null",
  ))
    record("sites/" + row.site_id + "/cellar/" + row.id, "cellar");
  return [...refs].toSorted(([a], [b]) => a.localeCompare(b));
}
// Check recorded claims independently before accepting the source manifest.
async function checkReferences(db: D1Database, inventory: Entry[]) {
  const byKey = new Map(inventory.map((item) => [item.key, item]));
  const references = await rows<{
    key: string;
    bytes: number;
    mime: string;
    hash: string | null;
    write_id: string | null;
  }>(
    db,
    `
    SELECT r2_key AS key, size_bytes AS bytes, content_type AS mime, sha256 AS hash, NULL AS write_id FROM image_assets
    UNION ALL SELECT thumbnail_r2_key, thumbnail_size_bytes, thumbnail_content_type, NULL, NULL FROM image_assets WHERE thumbnail_r2_key IS NOT NULL
    UNION ALL SELECT extraction_r2_key, extraction_size_bytes, extraction_content_type, NULL, NULL FROM bottle_capture_runs WHERE extraction_r2_key IS NOT NULL
    UNION ALL SELECT error_detail_r2_key, error_detail_size_bytes, error_detail_content_type, NULL, NULL FROM bottle_capture_runs WHERE error_detail_r2_key IS NOT NULL
    UNION ALL SELECT r2_key, size_bytes, content_type, sha256, write_id FROM capture_image_uploads`,
  );
  for (const row of references) {
    const item = byKey.get(row.key);
    assert.ok(item, row.key);
    assert.equal(item.bytes, row.bytes, row.key);
    assert.equal(item.httpMetadata.contentType, row.mime, row.key);
    if (row.hash !== null) assert.equal(item.sha256, row.hash, row.key);
    if (row.write_id !== null)
      assert.equal(item.customMetadata["captureWriteId"], row.write_id, row.key);
  }
}
async function manifest(bucket: R2Bucket, classified: Awaited<ReturnType<typeof classify>>) {
  const result = [];
  for (const [key, kinds] of classified) {
    const object = await bucket.get(key);
    assert.ok(object, "missing " + kinds.join(",") + " object " + key);
    const body = new Uint8Array(await object.arrayBuffer());
    result.push({ key, kinds, bytes: body.length, sha256: sha(body), ...options(object) });
  }
  return z.array(entrySchema).parse(result);
}
async function verify(bucket: R2Bucket, expected: Entry[]) {
  for (const item of expected) {
    const object = await bucket.get(item.key);
    assert.ok(object, "missing " + item.kinds.join(",") + " object " + item.key);
    assert.equal(object.size, item.bytes, "size " + item.key);
    assert.equal(
      sha(new Uint8Array(await object.arrayBuffer())),
      item.sha256,
      "SHA-256 " + item.key,
    );
    assert.deepEqual(options(object), options(item), "metadata " + item.key);
  }
}
// Hosted file imports can fail on child-first rows even with deferred
// checks in the dump. Exercise the restore with immediate constraints.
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

async function restore(db: D1Database, sql: string) {
  // Read only the portable export, not the source database. Preserve the raw file.
  const staging = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try {
    staging.exec(sql);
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
        const names = Object.keys(rec);
        writes.push(
          db
            .prepare(
              "INSERT INTO " +
                quoteIdentifier(name) +
                " (" +
                names.map((column) => quoteIdentifier(column)).join(",") +
                ") VALUES (" +
                names.map(() => "?").join(",") +
                ")",
            )
            .bind(...Object.values(rec)),
        );
      }
    }
    await db.batch(writes);
  } finally {
    staging.close();
  }
}

function localExport(directory: string, name: string) {
  const file = path.join(directory, name);
  runD1(directory, "export", "synthetic", "--output", file);
  return readFileSync(file, "utf8");
}
async function interruptLoad(
  { DB, IMAGE_BUCKET: bucket }: DrillBindings,
  frozen: DatabaseSync,
  staged: DatabaseSync,
  photos: R2Bucket,
  markerVersion: string,
) {
  const beforeLoad = await snapshot(DB);

  const publish = async (
    db: Pick<D1DatabaseSession, "prepare" | "batch"> = DB.withSession("first-primary"),
    version = markerVersion,
  ) => loadConverted(frozen, staged, photos, scope, { db, bucket, markerVersion: version });
  await assert.rejects(publish(undefined, "stale"), /same maintenance closure/u);
  const prefix = "sites/" + site + "/cellar/";
  await DB.prepare("UPDATE d1_migrations SET name='drift/' || name").run();
  await assert.rejects(publish(), /Unexpected row in d1_migrations/u);
  assert.equal((await bucket.list({ prefix })).objects.length, 0);
  await DB.prepare("UPDATE d1_migrations SET name=substr(name,7)").run();
  const [first] = (await photos.list({ prefix })).objects;
  assert.ok(first);
  const file = await photos.get(first.key);
  assert.ok(file);
  const bytes = await file.arrayBuffer();
  // Interrupted after one original. Neither different metadata nor a
  // different body of the same size can be silently replaced on retry.
  await bucket.put(first.key, bytes, { httpMetadata: file.httpMetadata ?? {} });
  await assert.rejects(publish(), /unavailable/u);
  const changed = new Uint8Array(bytes.slice(0));
  changed[0] = 0;
  await bucket.put(first.key, changed, options(file));
  await assert.rejects(publish(), /unavailable/u);
  assert.deepEqual(await snapshot(DB), beforeLoad);
  assert.equal((await bucket.list({ prefix })).objects.length, 1);
  const retained = await bucket.put(first.key, bytes, options(file));
  controls.push(
    "Partial R2 load rejected conflicting bytes and missing upload identity before SQL",
  );

  // Lose the first full bottle batch response after commit, then use a fresh
  // session for recovery. No checkpoint supplied by the interrupted loader.
  const session = DB.withSession("first-primary");
  await assert.rejects(
    publish({
      prepare: (sql) => session.prepare(sql),
      async batch<T>(statements: D1PreparedStatement[]) {
        const saved = await session.batch<T>(statements);
        if (statements.length === 32) throw new Error("Lost committed batch reply");
        return saved;
      },
    }),
    /Lost committed batch reply/u,
  );
  const partial = await snapshot(DB);
  assert.equal(partial.tables["cellar_bottles"]?.length, 32);
  assert.deepEqual(partial.tables["cellar_operations"], []);
  assert.equal((await bucket.list({ prefix })).objects.length, 3);
  assert.equal((await bucket.head(first.key))?.version, retained.version);
  const change = await DB.prepare(`UPDATE cellar_bottles SET reserved_for='newer change'
      WHERE id=(SELECT id FROM cellar_bottles WHERE status='inStock' LIMIT 1)`).run();
  assert.equal(change.meta.changes, 1);
  const newer = await snapshot(DB);
  await assert.rejects(publish(), /Unexpected row in cellar_bottles/u);
  assert.deepEqual(await snapshot(DB), newer);
  await DB.prepare(
    "UPDATE cellar_bottles SET reserved_for=NULL WHERE reserved_for='newer change'",
  ).run();
  await bucket.delete(first.key);
  await assert.rejects(publish(), /Missing original after database load began/u);
  assert.equal(await bucket.head(first.key), null);
  assert.deepEqual(await snapshot(DB), partial);
  const repaired = await bucket.put(first.key, bytes, options(file));
  controls.push(
    "Changed gate, ledger drift, conflicting stock and a missing original blocked loading",
  );
  return { beforeLoad, key: first.key, version: repaired.version };
}

async function resumeLoad(
  { DB, IMAGE_BUCKET: bucket }: DrillBindings,
  directory: string,
  photos: R2Bucket,
  markerVersion: string,
  { beforeLoad, key, version }: Awaited<ReturnType<typeof interruptLoad>>,
) {
  // Reopen the exact conversion. Only the assertions below use the prior
  // session's observations. The loader has no checkpoint or retry cursor.
  using frozen = new DatabaseSync(path.join(directory, "frozen.sqlite"), { readOnly: true });
  using staged = new DatabaseSync(path.join(directory, "staged.sqlite"), { readOnly: true });
  const publish = async () =>
    loadConverted(frozen, staged, photos, scope, {
      db: DB.withSession("first-primary"),
      bucket,
      markerVersion,
    });
  const result = await publish();
  assert.equal(result.photos, 0);
  assert.ok(result.rows > 0);
  const baseline = await snapshot(DB);
  assert.equal(baseline.tables["cellar_bottles"]?.length, 129);
  assert.deepEqual(baseline.schema, beforeLoad.schema);
  for (const [name, contents] of Object.entries(beforeLoad.tables))
    if (!name.startsWith("cellar_")) assert.deepEqual(baseline.tables[name], contents, name);

  assert.deepEqual(await publish(), { photos: 0, rows: 0 });
  assert.deepEqual(await snapshot(DB), baseline);
  assert.equal((await bucket.head(key))?.version, version);
  assert.equal((await bucket.head(maintenanceKey))?.version, markerVersion);
  controls.push(
    "Reopened read-only SQLite files and fresh D1/R2 bindings after a lost committed reply",
    "Recovered without rewriting matching rows or originals",
  );
}
// Only the baseline can be reconciled against the frozen legacy cellar.
// Later additions must survive a full restore with their own receipts.
function writer({ DB, IMAGE_BUCKET: bucket }: DrillBindings) {
  return {
    db: createD1Client(DB),
    scope,
    bucket,
    run: async () => assert.fail("unexpected program"),
  };
}
async function addBottle(env: DrillBindings) {
  const ctx = writer(env);
  const { captureId, evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), [
    new File([photo], "new.png", { type: "image/png" }),
  ]);
  const { revision } = await cellarReader(ctx.db, scope)(["bottles"]);
  const request = browserWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: revision,
    captureId,
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  });
  const receipt = await writeChange(ctx, request);
  const bottle = receipt.created[0]?.id;
  const original = evidenceIds[0];
  assert.ok(bottle !== undefined && original !== undefined);
  return { request, receipt, bottle, original };
}

async function convertedRestore(markerVersion: string) {
  const start = performance.now();
  const converted = path.join(work, "converted");
  const recovered = path.join(work, "recovered");
  setup(converted);
  setup(recovered);
  const input = localExport(target, "before.sql");
  let legacy;
  let interruptedLoad;
  {
    await using destination = await open(target);
    await using staging = await open(converted);
    const bucket = destination.env.IMAGE_BUCKET;
    const photos = staging.env.IMAGE_BUCKET;
    legacy = await manifest(bucket, await classify(destination.env));
    using frozen = new DatabaseSync(path.join(converted, "frozen.sqlite"), {
      enableForeignKeyConstraints: false,
    });
    using staged = new DatabaseSync(path.join(converted, "staged.sqlite"), {
      enableForeignKeyConstraints: false,
    });
    frozen.exec(input);
    staged.exec(input);
    await photos.put(maintenanceKey, "");
    await convert(staged, scope, bucket, photos);
    assert.ok(await maintenance(photos));
    interruptedLoad = await interruptLoad(destination.env, frozen, staged, photos, markerVersion);
  }
  const bodies = [];
  {
    await using restarted = await open(target);
    await using stagedMedia = await open(converted);
    const bucket = restarted.env.IMAGE_BUCKET;
    await resumeLoad(
      restarted.env,
      converted,
      stagedMedia.env.IMAGE_BUCKET,
      markerVersion,
      interruptedLoad,
    );
    await verify(bucket, legacy);
  }
  const loaded = localExport(target, "loaded.sql");
  using before = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  using after = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  before.exec(input);
  after.exec(loaded);
  let addition;
  let baseline;
  {
    await using reopened = await open(target);
    const bucket = reopened.env.IMAGE_BUCKET;
    const comparison = await reconcile(before, after, scope, bucket, bucket);
    assert.deepEqual(comparison.unsupportedRuns, ["run-new"]);
    report["importedStock"] = comparison.stock;
    await bucket.delete(objects.unassigned);
    await assert.rejects(
      reconcile(before, after, scope, bucket, bucket),
      /damaged archive original/u,
    );
    await bucket.put(objects.unassigned, photo, { httpMetadata: { contentType: "image/png" } });
    await verify(bucket, legacy);
    await bucket.delete(maintenanceKey);
    addition = await addBottle(reopened.env);
    baseline = await snapshot(reopened.env.DB);
    assert.equal(baseline.tables["cellar_bottles"]?.length, 130);
    const convertedObjects = await manifest(bucket, await classify(reopened.env));
    assert.equal(
      convertedObjects.length,
      legacy.length + 4,
      "three imported links and one new photo",
    );
    for (const item of convertedObjects) {
      const object = await bucket.get(item.key);
      assert.ok(object);
      bodies.push({ item, bytes: await object.arrayBuffer() });
    }
  }
  const exported = localExport(target, "published.sql");
  const recoveryStart = performance.now();
  {
    await using restored = await open(recovered);
    const { DB, IMAGE_BUCKET: bucket } = restored.env;
    await bucket.put(maintenanceKey, "");
    await restore(DB, exported);
    assert.deepEqual(await snapshot(DB), baseline);
    for (const { item, bytes } of bodies) await bucket.put(item.key, bytes, options(item));
    await verify(
      bucket,
      bodies.map((b) => b.item),
    );
    assert.equal((await bucket.head(maintenanceKey))?.size, 0);
    await bucket.delete(maintenanceKey);
    const ctx = writer(restored.env);
    const { data } = await cellarReader(ctx.db, scope)(["bottles", "evidence"]);
    assert.equal(data.bottles?.length, 130);
    assert.deepEqual(data.evidence?.find((e) => e.id === addition.original)?.bottleIds, [
      addition.bottle,
    ]);
    const photos = await rows<{ id: string }>(
      DB,
      "select id from cellar_evidence where source='photo'",
    );
    assert.equal(photos.length, 4);
    for (const { id } of photos) {
      const original = await loadPhoto(ctx, id);
      if (id === addition.original) assert.deepEqual(new Uint8Array(original.bytes), photo);
    }
    assert.deepEqual(await writeChange(ctx, addition.request), addition.receipt);
    assert.deepEqual(await snapshot(DB), baseline);
    controls.push(
      "Replayed a new photo-backed addition on restored storage without duplicating stock",
    );
    report["convertedRestore"] = {
      prepareAndExportMs: Math.round(recoveryStart - start),
      restoreAndVerifyMs: Math.round(performance.now() - recoveryStart),
      photos: photos.length,
      objects: bodies.length,
      bottles: data.bottles.length,
    };
  }
}
const began = performance.now();
try {
  setup(target);
  cpSync(path.join(root, "packages/db/migrations"), path.join(target, "migrations"), {
    recursive: true,
  });
  runD1(target, "migrations", "apply", "synthetic");
  let markerVersion;
  {
    await using proxy = await open(target);
    await seed(proxy.env);
    const { DB, IMAGE_BUCKET: bucket } = proxy.env;
    assert.ok(byteLength(rawText) > 100_000);
    const inventory = await manifest(bucket, await classify(proxy.env));
    await checkReferences(DB, inventory);
    assert.deepEqual(
      (await bucket.list()).objects.map((i) => i.key).toSorted(),
      inventory.map((i) => i.key).toSorted(),
    );
    markerVersion = (await bucket.put(maintenanceKey, ""))?.version;
  }
  assert.ok(markerVersion !== undefined);
  await convertedRestore(markerVersion);
  report["elapsedMs"] = Math.round(performance.now() - began);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} finally {
  rmSync(work, { recursive: true, force: true });
}
