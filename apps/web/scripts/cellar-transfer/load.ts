import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createD1Client } from "@chikachow/booze-db";
import { asD1 } from "../../worker/d1-support.ts";
import { loadPhoto } from "../../worker/cellar-media.ts";
import { maintenanceKey } from "../../worker/maintenance.ts";
import { inventory, legacy, type Owner, personal, targets } from "./source.ts";
import { reconcile, tuples } from "./verify.ts";

export const schemaQuery =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' ORDER BY type,name";

// The two copies come from the same post-migration export. Compare whole
// rows rather than keys so that a retry can never overwrite a correction.
type Session = Pick<D1DatabaseSession, "prepare" | "batch">;
async function missingRows(db: Session, frozen: DatabaseSync, staged: DatabaseSync) {
  const schema = JSON.stringify(tuples(frozen, schemaQuery));
  assert.ok(
    schema === JSON.stringify(await db.prepare(schemaQuery).raw()) &&
      schema === JSON.stringify(tuples(staged, schemaQuery)),
    "Schema changed",
  );
  const missing = new Map<string, unknown[][]>();
  let started = false;
  for (const table of [...Object.keys(legacy), "d1_migrations", "sqlite_sequence", ...targets]) {
    const converted = targets.includes(table);
    const sql = "SELECT * FROM " + table;
    const expected = tuples(converted ? staged : frozen, sql);
    const remaining = new Map(expected.map((row) => [JSON.stringify(row), row]));
    assert.equal(remaining.size, expected.length, "Duplicate row in " + table);
    const page = db.prepare(sql + " ORDER BY rowid LIMIT 128 OFFSET ?");
    for (let offset = 0; ; offset += 128) {
      const rows = await page.bind(offset).raw();
      if (converted && rows.length > 0) started = true;
      for (const row of rows)
        assert.ok(remaining.delete(JSON.stringify(row)), "Unexpected row in " + table);
      if (rows.length < 128) break;
    }
    if (remaining.size === 0) continue;
    assert.ok(converted, "Missing row in " + table);
    missing.set(table, [...remaining.values()]);
  }
  return { missing, started };
}

// Offline only. The operator must keep writers drained throughout. A marker
// check detects a lost closure but cannot transact across R2 and D1.
export async function loadConverted(
  frozen: DatabaseSync,
  staged: DatabaseSync,
  photos: R2Bucket,
  owner: Owner,
  destination: { db: Session; bucket: R2Bucket; markerVersion: string },
): Promise<{ photos: number; rows: number }> {
  const { db, bucket, markerVersion } = destination;
  async function requireClosed() {
    const marker = await bucket.head(maintenanceKey);
    assert.ok(
      markerVersion !== "" && marker?.size === 0 && marker.version === markerVersion,
      "Expected the same maintenance closure",
    );
  }
  await requireClosed();
  assert.notEqual(bucket, photos);
  inventory(frozen);
  await reconcile(frozen, staged, owner, bucket, photos);
  const { missing, started } = await missingRows(db, frozen, staged);
  const scope = await personal(staged, owner);
  const read = createD1Client(asD1(staged));
  const prefix = "sites/" + scope.siteId + "/cellar/";
  const absent = new Set(
    staged
      .prepare("SELECT id FROM cellar_evidence WHERE source='photo'")
      .all()
      .map((row) => String(row["id"])),
  );
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
    for (const obj of page.objects) {
      const id = obj.key.slice(prefix.length);
      assert.ok(absent.delete(id), "Unexpected cellar object");
      await loadPhoto({ db: read, scope, bucket }, id);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);

  // All originals precede the first D1 insert. Never repair a disappearance
  // after publication by resurrecting a possibly withdrawn original.
  assert.ok(!started || absent.size === 0, "Missing original after database load began");
  for (const id of absent) {
    const photo = await loadPhoto({ db: read, scope, bucket: photos }, id);
    await requireClosed();
    assert.ok(
      await bucket.put(prefix + id, photo.bytes, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: photo.contentType },
        customMetadata: { captureWriteId: id },
      }),
      "Occupied photo destination",
    );
    await loadPhoto({ db: read, scope, bucket }, id);
  }

  let inserted = 0;
  // targets is parent-first. Retry from the same staged files, including
  // their original conversion timestamps, after a failed or lost batch.
  for (const [table, rows] of missing) {
    for (let offset = 0; offset < rows.length; offset += 32) {
      const batch = rows
        .slice(offset, offset + 32)
        .map((values) =>
          db
            .prepare("INSERT INTO " + table + " VALUES (" + values.map(() => "?").join(",") + ")")
            .bind(...values),
        );
      await requireClosed();
      await db.batch(batch);
      inserted += batch.length;
    }
  }
  assert.equal((await missingRows(db, frozen, staged)).missing.size, 0, "Incomplete database load");
  await requireClosed();
  return { photos: absent.size, rows: inserted };
}
