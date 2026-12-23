// oxlint-disable import/max-dependencies, node/no-top-level-await -- This local rehearsal is invoked directly with Node.
import { stagePhotos, loadPhoto } from "../worker/cellar-media.ts";
import { browserWrite } from "../shared/cellar-change.ts";
import { writeChange } from "../worker/cellar-writer.ts";
import { cellarReader } from "../worker/cellar-reader.ts";
import { z } from "zod";
import { createD1Client } from "@chikachow/booze-db";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { getPlatformProxy } from "wrangler";
import { DatabaseSync } from "node:sqlite";

type DrillBindings = { DB: D1Database; IMAGE_BUCKET: R2Bucket };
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
const owner = "user_dev-drill";
const site = "site-drill";
const scope = { siteId: site, userId: owner, subject: "dev:drill" };
function imageBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (character) => character.codePointAt(0) ?? 0);
}
const photo = imageBytes(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4JmEHAALEAR1doRiYAAAAAElFTkSuQmCC",
);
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

const schemaQuery =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' ORDER BY type,name";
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

async function save() {
  await using source = await open(target);
  const { DB, IMAGE_BUCKET: bucket } = source.env;
  // A real export exceeded D1's SQL statement limit and listed children before parents.
  const text = JSON.stringify({ text: "Étiquette d'essai\n".repeat(8500) });
  assert.ok(new TextEncoder().encode(text).length > 100_000);
  await DB.batch([
    DB.prepare("insert into users(id,clerk_user_id) values(?,?)").bind(owner, scope.subject),
    DB.prepare("insert into sites(id,name) values(?,'Home')").bind(site),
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
  ]);
  const addition = await addBottle(source.env);
  const object = await bucket.get("sites/" + site + "/cellar/" + addition.original);
  assert.ok(object);
  const baseline = await snapshot(DB);
  assert.equal(baseline.tables["cellar_bottles"]?.length, 1);
  return {
    addition,
    baseline,
    key: object.key,
    bytes: await object.arrayBuffer(),
    metadata: options(object),
  };
}

try {
  setup(target);
  cpSync(path.join(root, "packages/db/migrations"), path.join(target, "migrations"), {
    recursive: true,
  });
  runD1(target, "migrations", "apply", "synthetic");

  const { addition, baseline, key, bytes, metadata } = await save();
  const file = path.join(target, "backup.sql");
  runD1(target, "export", "synthetic", "--output", file);

  const recovered = path.join(work, "recovered");
  setup(recovered);
  await using restored = await open(recovered);
  const { DB, IMAGE_BUCKET: bucket } = restored.env;
  await restore(DB, readFileSync(file, "utf8"));
  assert.deepEqual(await snapshot(DB), baseline);
  await bucket.put(key, bytes, metadata);
  const object = await bucket.head(key);
  assert.ok(object);
  assert.deepEqual(options(object), metadata);
  const ctx = writer(restored.env);
  const { data } = await cellarReader(ctx.db, scope)(["bottles", "evidence"]);
  assert.deepEqual(
    data.bottles?.map((b) => b.id),
    [addition.bottle],
  );
  assert.deepEqual(data.evidence?.find((e) => e.id === addition.original)?.bottleIds, [
    addition.bottle,
  ]);
  assert.deepEqual(new Uint8Array((await loadPhoto(ctx, addition.original)).bytes), photo);
  assert.deepEqual(await writeChange(ctx, addition.request), addition.receipt);
  assert.deepEqual(await snapshot(DB), baseline);
  process.stdout.write(
    "Restored local D1 and R2, verified exact photo and replayed the addition without duplicating stock.\n",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
