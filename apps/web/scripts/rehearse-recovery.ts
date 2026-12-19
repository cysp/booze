// oxlint-disable import/max-dependencies, node/no-top-level-await -- This local rehearsal is invoked directly with Node.
import { z } from "zod";
import { createD1Client } from "@chikachow/booze-db";
import { additionFingerprint } from "../shared/addition-operation.ts";
import { createBottleCapture } from "../worker/capture-intake.ts";
import { captureResourceSchema } from "../shared/capture-resources.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { getPlatformProxy } from "wrangler";
import { bottleCaptureRoutes } from "../worker/routes/bottle-captures.ts";
import { bottleRoutes } from "../worker/routes/bottles.ts";
import { drainR2ObjectDeletionQueue } from "../worker/deletion.ts";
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
const source = path.join(work, "source");
const target = path.join(work, "target");
const backup = path.join(work, "backup");
const sample = {
  wine: { wineryName: "Synthetic producer", designation: "Reviewed" },
  bottle: { notes: "Hand-corrected notes" },
};
const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const objects = {
  modern: "owned/photo.png",
  legacy: "legacy/shared.png",
  thumbnail: "legacy/shared-preview.png",
  extraction: "runs/reviewed-extraction.json",
  error: "runs/old-error.json",
  queued: "dead/queued-only.png",
};
const owner = "user_dev-drill";
const site = "site-drill";
const capture = "capture-drill";
const oldCapture = "capture-legacy";
const interrupted = "capture-interrupted";
const operationId = crypto.randomUUID();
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
const uploads = [
  { id: "completed", key: "pending/completed", bytes: photo },
  { id: "partial", key: "pending/partial", bytes: legacyPhoto },
] as const;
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
  return getPlatformProxy<DrillBindings>({
    configPath: config(dir),
    persist: { path: path.join(dir, ".wrangler/state/v3") },
    remoteBindings: false,
    envFiles: [],
  });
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
  await put(objects.thumbnail, thumbnail, "image/png");
  await put(objects.extraction, JSON.stringify(evidence), "application/json");
  await put(objects.error, JSON.stringify(oldError), "application/json");
  await put(objects.queued, photo, "image/png");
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
  // Freeze intake after R2 completion of one image and before completion of
  // another. Neither has its D1 image link yet. Multipart parts aren't objects.
  add("bottle_captures", {
    id: interrupted,
    site_id: site,
    user_id: owner,
    status: "uploading",
    workflow_instance_id: interrupted,
  });
  add("addition_receipts", {
    user_id: owner,
    site_id: site,
    kind: "capture",
    operation_id: operationId,
    fingerprint: await additionFingerprint({
      siteId: site,
      storageLocationId: null,
      positionHint: null,
      quantity: 1,
      images: uploads.map(({ id, bytes }) => ({
        name: id + ".png",
        contentType: "image/png",
        size: bytes.length,
        digest: sha(bytes),
      })),
    }),
    result_json: JSON.stringify({ captureId: interrupted }),
  });
  for (const [index, { id, key, bytes }] of uploads.entries()) {
    const upload = await bucket.createMultipartUpload(key, {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { captureWriteId: id },
    });
    const part = await upload.uploadPart(1, bytes);
    if (id === "completed") await upload.complete([part]);
    add("capture_image_uploads", {
      capture_id: interrupted,
      sort_order: index,
      write_id: id,
      r2_key: key,
      upload_id: upload.uploadId,
      sha256: sha(bytes),
      size_bytes: bytes.length,
      content_type: "image/png",
      original_filename: id + ".png",
    });
  }
  for (const [asset, key] of [
    ["modern", objects.modern],
    ["legacy", objects.legacy],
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
  const abandoned = await bucket.createMultipartUpload(objects.queued);
  await abandoned.uploadPart(1, photo);
  for (const key of [objects.legacy, objects.queued])
    add("r2_object_deletion_queue", {
      r2_key: key,
      source_kind: "fixture",
      source_id: "old-owner",
      ...(key === objects.queued ? { multipart_upload_id: abandoned.uploadId } : {}),
    });
  await db.batch(values);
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
async function classify({ DB: db, IMAGE_BUCKET: bucket }: DrillBindings) {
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
  const awaitingOriginal: string[] = [];
  for (const row of await rows<{ r2_key: string; status: string }>(
    db,
    `SELECT u.r2_key, c.status FROM capture_image_uploads u
     JOIN bottle_captures c ON c.id=u.capture_id
     LEFT JOIN image_assets i ON i.id=u.write_id AND i.r2_key=u.r2_key
     WHERE i.id IS NULL ORDER BY u.r2_key`,
  )) {
    assert.ok(row.status === "uploading" || row.status === "upload_failed");
    assert.ok(!refs.has(row.r2_key));
    if (await bucket.head(row.r2_key)) record(row.r2_key, "unlinked");
    else awaitingOriginal.push(row.r2_key);
  }
  const queue = (
    await rows<{ r2_key: string; multipart_upload_id: string | null }>(
      db,
      "SELECT r2_key,multipart_upload_id FROM r2_object_deletion_queue",
    )
  ).map((row) => {
    if (row.multipart_upload_id !== null) assert.ok(!refs.has(row.r2_key));
    assert.ok(
      !awaitingOriginal.includes(row.r2_key) && refs.get(row.r2_key)?.includes("unlinked") !== true,
    );
    return row.r2_key;
  });
  return {
    awaitingOriginal,
    live: [...refs].toSorted(([a], [b]) => a.localeCompare(b)),
    queueOnly: queue.filter((k) => !refs.has(k)).toSorted(),
    queueLive: queue.filter((k) => refs.has(k)).toSorted(),
  };
}
// Check recorded claims independently before accepting the source manifest.
async function checkReferences(db: D1Database, inventory: Entry[], awaitingOriginal: string[]) {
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
    if (row.write_id !== null && awaitingOriginal.includes(row.key)) continue;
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
  for (const [key, kinds] of classified.live) {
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
async function original(env: DrillBindings, cap: string, id: string, user: string) {
  return bottleCaptureRoutes.request(
    `http://localhost/bottle-captures/${cap}/images/${id}?original=1`,
    { headers: { "x-dev-user": user } },
    env,
  );
}
async function checkApp(env: DrillBindings) {
  for (const [cap, id] of [
    [capture, "modern"],
    [capture, "legacy"],
    [oldCapture, "legacy"],
  ] as const) {
    const res = await original(env, cap, id, "drill");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(
      new Uint8Array(await res.arrayBuffer()),
      id === "modern" ? photo : legacyPhoto,
    );
    assert.equal((await original(env, cap, id, "nonmember")).status, 404);
  }
  const detail = await bottleCaptureRoutes.request(
    "http://localhost/bottle-captures/" + capture,
    { headers: { "x-dev-user": "drill" } },
    env,
  );
  assert.equal(detail.status, 200);
  const { data } = z.object({ data: captureResourceSchema }).parse(await detail.json());
  assert.equal(data.reviewRevision, 7);
  assert.deepEqual(data.reviewCandidate, sample);
  assert.equal(data.status, "needs_review");
  assert.ok(data.latestRun !== null && data.latestRun.extractionR2Key !== null);
  assert.equal(data.latestRun.id, "run-new");
  assert.deepEqual(
    data.images.map((i) => i.imageAssetId),
    ["modern", "legacy"],
  );
  const extraction = await env.IMAGE_BUCKET.get(data.latestRun.extractionR2Key);
  assert.ok(extraction);
  assert.deepEqual(await extraction.json(), evidence);
  const [history] = await rows<{ error_detail_r2_key: string }>(
    env.DB,
    "SELECT error_detail_r2_key FROM bottle_capture_runs WHERE id=? AND capture_id=?",
    "run-old",
    data.id,
  );
  assert.ok(history);
  const errorDetail = await env.IMAGE_BUCKET.get(history.error_detail_r2_key);
  assert.ok(errorDetail);
  assert.deepEqual(await errorDetail.json(), oldError);
  for (const status of ["in_stock", "consumed"]) {
    const res = await bottleRoutes.request(
      "http://localhost/bottles/bottle-" + status,
      { headers: { "x-dev-user": "drill" } },
      env,
    );
    assert.equal(res.status, 200);
    const bottle = z
      .object({ data: z.object({ id: z.string(), status: z.string(), wineVintageId: z.string() }) })
      .parse(await res.json()).data;
    assert.equal(bottle.id, "bottle-" + status);
    assert.equal(bottle.status, status);
    assert.equal(bottle.wineVintageId, "wine");
  }
}

async function retryIntake({ DB, IMAGE_BUCKET: bucket }: DrillBindings) {
  const completed = await bucket.head(uploads[0].key);
  assert.ok(completed);
  const input = {
    database: createD1Client(DB),
    bucket,
    operationId,
    userId: owner,
    siteId: site,
    storageLocationId: null,
    positionHint: null,
    quantity: 1,
    files: uploads.map(({ id, bytes }) => new File([bytes], id + ".png", { type: "image/png" })),
  };
  assert.deepEqual(await createBottleCapture(input), { captureId: interrupted, status: "queued" });
  assert.deepEqual(await createBottleCapture(input), {
    captureId: interrupted,
    status: "replayed",
  });
  const images = await rows<{ id: string; r2_key: string }>(
    DB,
    "SELECT i.id, i.r2_key FROM image_assets i JOIN bottle_capture_images c ON c.image_asset_id=i.id WHERE c.capture_id=? ORDER BY c.sort_order",
    interrupted,
  );
  assert.equal(images.length, 2);
  assert.equal(images[0]?.r2_key, uploads[0].key);
  assert.notEqual(images[1]?.r2_key, uploads[1].key);
  assert.equal((await bucket.head(uploads[0].key))?.version, completed.version);
  for (const [index, image] of images.entries()) {
    const object = await bucket.get(image.r2_key);
    assert.ok(object);
    assert.equal(object.customMetadata?.["captureWriteId"], image.id);
    assert.deepEqual(new Uint8Array(await object.arrayBuffer()), uploads[index]?.bytes);
  }
  controls.push(
    "Same receipt recovered an unlinked original, replaced the expired multipart upload and replayed without duplicate images",
  );
}
async function reconcileUploads(env: DrillBindings, inventory: Entry[]) {
  const { DB: db, IMAGE_BUCKET: bucket } = env;
  // These IDs refer exclusively to the source bucket. Keep them through
  // intake replay so a completed original is recognised, never overwritten.
  const sourceUploads = await rows<{ r2_key: string; upload_id: string }>(
    db,
    `SELECT r2_key,upload_id FROM capture_image_uploads WHERE upload_id IS NOT NULL
       UNION ALL SELECT r2_key,multipart_upload_id FROM r2_object_deletion_queue WHERE multipart_upload_id IS NOT NULL`,
  );
  await retryIntake(env);
  // Only on this new, isolated bucket: never abort a source upload here.
  // A replaced upload's ID moved to the queue. A recovered one's stayed put.
  for (const { r2_key, upload_id } of sourceUploads) {
    const results = await db.batch([
      db
        .prepare("UPDATE capture_image_uploads SET upload_id=NULL WHERE r2_key=? AND upload_id=?")
        .bind(r2_key, upload_id),
      db
        .prepare(
          "UPDATE r2_object_deletion_queue SET multipart_upload_id=NULL WHERE r2_key=? AND multipart_upload_id=?",
        )
        .bind(r2_key, upload_id),
    ]);
    assert.equal(
      results.reduce((sum, r) => sum + r.meta.changes, 0),
      1,
    );
  }
  assert.equal(await drainR2ObjectDeletionQueue({ bucket, database: db }), 2);
  assert.deepEqual(await rows(db, "SELECT * FROM r2_object_deletion_queue"), []);
  const current = await classify(env);
  assert.deepEqual(current.awaitingOriginal, []);
  const restored = await manifest(bucket, current);
  await checkReferences(db, restored, []);
  assert.equal(restored.length, inventory.length + 1);
  await verify(bucket, inventory);
  await checkApp(env);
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
    const ordered = [
      ...schema.filter((r) => r.type === "table"),
      ...schema.filter((r) => r.type === "index"),
    ];
    assert.equal(ordered.length, schema.length, "fixture has only tables and indexes");
    for (const row of ordered) await db.prepare(row.sql).run();
    const writes = [db.prepare("PRAGMA defer_foreign_keys=ON")];
    for (const { name } of [
      ...schema.filter((r) => r.type === "table"),
      { name: "sqlite_sequence" },
    ]) {
      if (name === "sqlite_sequence") writes.push(db.prepare("DELETE FROM sqlite_sequence"));
      const records = staging.prepare("SELECT * FROM " + quoteIdentifier(name)).all();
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
const began = performance.now();
try {
  setup(source);
  setup(target);
  mkdirSync(backup);
  cpSync(path.join(root, "packages/db/migrations"), path.join(source, "migrations"), {
    recursive: true,
  });
  runD1(source, "migrations", "apply", "synthetic");
  let proxy;
  let baseline;
  try {
    proxy = await open(source);
    await seed(proxy.env);
    await checkApp(proxy.env);
    baseline = await snapshot(proxy.env.DB);
    const cls = await classify(proxy.env);
    assert.deepEqual(cls.awaitingOriginal, [uploads[1].key]);
    assert.deepEqual(cls.queueOnly, [objects.queued]);
    assert.deepEqual(cls.queueLive, [objects.legacy]);
    report["classification"] = cls;
    const inventory = await manifest(proxy.env.IMAGE_BUCKET, cls);
    await checkReferences(proxy.env.DB, inventory, cls.awaitingOriginal);
    for (const [i, item] of inventory.entries()) {
      const obj: R2ObjectBody | null = await proxy.env.IMAGE_BUCKET.get(item.key);
      assert.ok(obj);
      const bytes: Uint8Array = new Uint8Array(await obj.arrayBuffer());
      assert.equal(sha(bytes), item.sha256);
      writeFileSync(path.join(backup, "object-" + i), bytes);
    }
    writeFileSync(path.join(backup, "objects.json"), JSON.stringify(inventory));
  } finally {
    await proxy?.dispose();
  }
  const sqlFile = path.join(backup, "snapshot.sql");
  runD1(source, "export", "synthetic", "--output", sqlFile);
  const sql = readFileSync(sqlFile, "utf8");
  report["export"] = { bytes: byteLength(sql), sha256: sha(sql) };
  const restoreStart = performance.now();
  proxy = undefined;
  try {
    proxy = await open(target);
    const { DB: db, IMAGE_BUCKET: bucket } = proxy.env;
    assert.deepEqual(await rows<SchemaRow>(db, schemaQuery), []);
    assert.equal((await bucket.list()).objects.length, 0);
    await restore(db, sql);
    assert.ok(byteLength(rawText) > 100_000);
    assert.equal(
      await db
        .prepare("SELECT raw_text_json FROM label_extractions WHERE id='extraction'")
        .first("raw_text_json"),
      rawText,
    );
    assert.deepEqual(
      await snapshot(db),
      baseline,
      "schema and all rows in every table, ledger and sequences",
    );
    const inventory = z
      .array(entrySchema)
      .parse(JSON.parse(readFileSync(path.join(backup, "objects.json"), "utf8")));
    const putItem = async (i: number) => {
      const meta = inventory[i];
      assert.ok(meta);
      const body = readFileSync(path.join(backup, "object-" + i));
      assert.equal(sha(body), meta.sha256);
      await bucket.put(meta.key, body, options(meta));
    };
    for (const [i] of inventory.entries()) await putItem(i);
    const cls = await classify(proxy.env);
    assert.deepEqual(cls, report["classification"]);
    await verify(bucket, inventory);
    assert.deepEqual(
      (await bucket.list()).objects.map((i) => i.key).toSorted(),
      inventory.map((i) => i.key).toSorted(),
    );
    await checkApp(proxy.env);
    report["fixture"] = {
      tables: Object.keys(baseline.tables).length - 1,
      ledgerEntries: baseline.tables["d1_migrations"]?.length,
      rows: Object.fromEntries(Object.entries(baseline.tables).map(([k, v]) => [k, v.length])),
      objects: inventory,
      rawTextBytes: byteLength(rawText),
    };
    report["restoreAndVerifyMs"] = Math.round(performance.now() - restoreStart);
    const ix = (key: string) => inventory.findIndex((i) => i.key === key);
    await bucket.delete(uploads[0].key);
    await assert.rejects(verify(bucket, inventory), /missing unlinked object pending\/completed/u);
    await putItem(ix(uploads[0].key));
    await verify(bucket, inventory);
    controls.push("Completed original missing before D1 attachment rejected and restored");
    await bucket.delete(objects.thumbnail);
    await assert.rejects(
      verify(bucket, inventory),
      /missing thumbnail object legacy\/shared-preview\.png/u,
    );
    const preview = await bottleCaptureRoutes.request(
      "http://localhost/bottle-captures/" + capture + "/images/legacy",
      { headers: { "x-dev-user": "drill" } },
      proxy.env,
    );
    assert.equal(preview.status, 404);
    await putItem(ix(objects.thumbnail));
    await verify(bucket, inventory);
    controls.push(
      "Missing stored legacy thumbnail rejected; normal preview 404; copy restored and passed",
    );
    const modern = inventory[ix(objects.modern)];
    assert.ok(modern);
    const changed = new Uint8Array(photo);
    changed[0] = 0;
    assert.equal(changed.length, photo.length);
    await bucket.put(objects.modern, changed, options(modern));
    await assert.rejects(verify(bucket, inventory), /SHA-256 owned\/photo\.png/u);
    await putItem(ix(objects.modern));
    await verify(bucket, inventory);
    controls.push(
      "Same-length byte substitution with identical metadata rejected by source SHA-256; repaired copy passed",
    );
    await bucket.put(objects.modern, photo, { httpMetadata: modern.httpMetadata });
    await assert.rejects(verify(bucket, inventory), /metadata owned\/photo\.png/u);
    await putItem(ix(objects.modern));
    await verify(bucket, inventory);
    controls.push(
      "Original bytes and MIME with captureWriteId removed rejected; metadata restored and passed",
    );
    assert.equal(await bucket.head(objects.queued), null);
    await reconcileUploads(proxy.env, inventory);
    report["queueCheck"] =
      "Shared original retained, queued and superseded keys drained, restored objects verified again";
  } finally {
    await proxy?.dispose();
  }
  report["elapsedMs"] = Math.round(performance.now() - began);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} finally {
  rmSync(work, { recursive: true, force: true });
}
