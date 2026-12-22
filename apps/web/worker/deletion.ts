import { sql } from "drizzle-orm";
import { retainedImports } from "./api/label-evidence.ts";
import { retainReceiptTool } from "./api/receipts.ts";
import { createD1Client, mcpToolAuditEvents } from "@chikachow/booze-db";
import { requireSitePermission } from "./api/auth.ts";
import { operationConstraintFailed, operationPermissionGuard } from "./operation-transaction.ts";
import { errorDetails, logError, logInfo } from "./observability.ts";

const deletionBatchSize = 1_000;
const maximumDeletionBatchesPerDrain = 10;

function shortQueueError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length <= 1_000 ? message : `${message.slice(0, 997)}...`;
}

export async function deleteBottleCaptureData({
  captureId,
  database,
  siteId,
  userId,
}: {
  readonly captureId: string;
  readonly database: D1Database;
  readonly siteId: string;
  readonly userId: string;
}): Promise<boolean> {
  const deletableCapture = `SELECT id FROM bottle_captures
    WHERE id = ? AND site_id = ? AND (status NOT IN ('queued', 'extracting', 'importing') OR (status = 'queued' AND error_message IS NOT NULL))`;
  const client = createD1Client(database);
  const guard = operationPermissionGuard(
    { database: client, userId, source: "http" },
    siteId,
  ).toSQL();
  // A user may erase the photographs and extraction after receiving the
  // bottles. Keep only corroborated stock membership, never the image data.
  const retain = client
    .insert(mcpToolAuditEvents)
    .select(sql`
    with ${retainedImports(userId)}
    select ${crypto.randomUUID()},${userId},l.siteId,${retainReceiptTool},'capture',l.captureId,l.captureId,
      '{}','{}',json_object('bottleIds',json(r.ids),'wineVintageId',l.wineVintageId,'allocation',json_extract(r.receipt,'$.allocation')),l.quantity,CURRENT_TIMESTAMP
    from links l join receipts r on r.captureId=l.captureId
    where l.captureId=${captureId} and l.siteId=${siteId}`)
    .toSQL();
  let results: D1Result[];
  try {
    results = await database.batch([
      database.prepare(guard.sql).bind(...guard.params),
      database.prepare(retain.sql).bind(...retain.params),
      database
        .prepare(`INSERT INTO r2_object_deletion_queue
      (r2_key, source_kind, source_id, multipart_upload_id)
      SELECT r2_key, 'capture_upload', write_id, upload_id FROM capture_image_uploads
      WHERE capture_id = (${deletableCapture})
      ON CONFLICT (r2_key) DO UPDATE SET multipart_upload_id =
        coalesce(excluded.multipart_upload_id, r2_object_deletion_queue.multipart_upload_id)`)
        .bind(captureId, siteId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT image_assets.r2_key, 'image_asset', image_assets.id
         FROM image_assets
         INNER JOIN bottle_capture_images
           ON bottle_capture_images.image_asset_id = image_assets.id
         WHERE bottle_capture_images.capture_id = (${deletableCapture})
           AND NOT EXISTS (
             SELECT 1
             FROM bottle_capture_images AS other_capture_image
             WHERE other_capture_image.image_asset_id = image_assets.id
               AND other_capture_image.capture_id <> ?
           )
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(captureId, siteId, captureId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT image_assets.thumbnail_r2_key, 'image_asset', image_assets.id
         FROM image_assets
         INNER JOIN bottle_capture_images
           ON bottle_capture_images.image_asset_id = image_assets.id
         WHERE bottle_capture_images.capture_id = (${deletableCapture})
           AND image_assets.thumbnail_r2_key IS NOT NULL
           AND NOT EXISTS (
             SELECT 1
             FROM bottle_capture_images AS other_capture_image
             WHERE other_capture_image.image_asset_id = image_assets.id
               AND other_capture_image.capture_id <> ?
           )
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(captureId, siteId, captureId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT extraction_r2_key, 'capture_run', id
         FROM bottle_capture_runs
         WHERE capture_id = (${deletableCapture}) AND extraction_r2_key IS NOT NULL
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(captureId, siteId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT error_detail_r2_key, 'capture_run', id
         FROM bottle_capture_runs
         WHERE capture_id = (${deletableCapture}) AND error_detail_r2_key IS NOT NULL
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(captureId, siteId),
      database
        .prepare(
          `DELETE FROM label_extractions
         WHERE capture_id = (${deletableCapture})
            OR capture_run_id IN (
              SELECT id FROM bottle_capture_runs WHERE capture_id = (${deletableCapture})
            )`,
        )
        .bind(captureId, siteId, captureId, siteId),
      database
        .prepare(`DELETE FROM bottle_capture_images WHERE capture_id = (${deletableCapture})`)
        .bind(captureId, siteId),
      database
        .prepare(`DELETE FROM bottle_capture_runs WHERE capture_id = (${deletableCapture})`)
        .bind(captureId, siteId),
      database
        .prepare(`DELETE FROM capture_image_uploads WHERE capture_id = (${deletableCapture})`)
        .bind(captureId, siteId),
      database
        .prepare(`DELETE FROM bottle_captures WHERE id = (${deletableCapture})`)
        .bind(captureId, siteId),
      database.prepare(
        `DELETE FROM image_assets
       WHERE r2_key IN (
         SELECT r2_key FROM r2_object_deletion_queue
       )
       AND NOT EXISTS (
         SELECT 1
         FROM bottle_capture_images
         WHERE bottle_capture_images.image_asset_id = image_assets.id
       )`,
      ),
    ]);
  } catch (error) {
    if (operationConstraintFailed(error, "NOT NULL constraint failed: site_memberships.role")) {
      await requireSitePermission({
        database: client,
        siteId,
        userId,
        permission: "site.content.write",
      });
    }
    throw error;
  }
  return results.at(-2)?.meta.changes === 1;
}

export async function deleteSiteData({
  database,
  siteId,
  userId,
}: {
  readonly database: D1Database;
  readonly siteId: string;
  readonly userId: string;
}): Promise<boolean> {
  const deletableSite = `SELECT id FROM sites WHERE id = ? AND NOT EXISTS (
    SELECT 1 FROM bottle_captures WHERE site_id = sites.id
      AND status IN ('queued', 'extracting', 'importing')
  )`;
  const client = createD1Client(database);
  const guard = operationPermissionGuard(
    { database: client, userId, source: "http" },
    siteId,
    "site.manage",
  ).toSQL();
  let results: D1Result[];
  try {
    results = await database.batch([
      database.prepare(guard.sql).bind(...guard.params),
      database
        .prepare(`INSERT INTO r2_object_deletion_queue
      (r2_key, source_kind, source_id, multipart_upload_id)
      SELECT uploads.r2_key, 'capture_upload', uploads.write_id, uploads.upload_id
      FROM capture_image_uploads AS uploads
      INNER JOIN bottle_captures ON bottle_captures.id = uploads.capture_id
      WHERE bottle_captures.site_id = (${deletableSite})
      ON CONFLICT (r2_key) DO UPDATE SET multipart_upload_id =
        coalesce(excluded.multipart_upload_id, r2_object_deletion_queue.multipart_upload_id)`)
        .bind(siteId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT r2_key, 'image_asset', id
         FROM image_assets
         WHERE site_id = (${deletableSite})
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(siteId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT thumbnail_r2_key, 'image_asset', id
         FROM image_assets
         WHERE site_id = (${deletableSite}) AND thumbnail_r2_key IS NOT NULL
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(siteId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT bottle_capture_runs.extraction_r2_key, 'capture_run', bottle_capture_runs.id
         FROM bottle_capture_runs
         INNER JOIN bottle_captures ON bottle_captures.id = bottle_capture_runs.capture_id
         WHERE bottle_captures.site_id = (${deletableSite})
           AND bottle_capture_runs.extraction_r2_key IS NOT NULL
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(siteId),
      database
        .prepare(
          `INSERT INTO r2_object_deletion_queue (r2_key, source_kind, source_id)
         SELECT bottle_capture_runs.error_detail_r2_key, 'capture_run', bottle_capture_runs.id
         FROM bottle_capture_runs
         INNER JOIN bottle_captures ON bottle_captures.id = bottle_capture_runs.capture_id
         WHERE bottle_captures.site_id = (${deletableSite})
           AND bottle_capture_runs.error_detail_r2_key IS NOT NULL
         ON CONFLICT (r2_key) DO NOTHING`,
        )
        .bind(siteId),
      database
        .prepare(
          `DELETE FROM label_extractions
         WHERE bottle_id IN (SELECT id FROM bottles WHERE site_id = (${deletableSite}))
            OR wine_vintage_id IN (SELECT id FROM wine_vintages WHERE site_id = (${deletableSite}))
            OR capture_id IN (SELECT id FROM bottle_captures WHERE site_id = (${deletableSite}))
            OR capture_run_id IN (
              SELECT bottle_capture_runs.id
              FROM bottle_capture_runs
              INNER JOIN bottle_captures ON bottle_captures.id = bottle_capture_runs.capture_id
              WHERE bottle_captures.site_id = (${deletableSite})
            )`,
        )
        .bind(siteId, siteId, siteId, siteId),
      database
        .prepare(`DELETE FROM critic_reviews WHERE site_id = (${deletableSite})`)
        .bind(siteId),
      database.prepare(`DELETE FROM wine_awards WHERE site_id = (${deletableSite})`).bind(siteId),
      database
        .prepare(
          `DELETE FROM bottle_capture_images
         WHERE capture_id IN (SELECT id FROM bottle_captures WHERE site_id = (${deletableSite}))`,
        )
        .bind(siteId),
      database
        .prepare(
          `DELETE FROM bottle_capture_runs
         WHERE capture_id IN (SELECT id FROM bottle_captures WHERE site_id = (${deletableSite}))`,
        )
        .bind(siteId),
      database
        .prepare(`DELETE FROM capture_image_uploads
      WHERE capture_id IN (SELECT id FROM bottle_captures WHERE site_id = (${deletableSite}))`)
        .bind(siteId),
      database
        .prepare(`DELETE FROM bottle_captures WHERE site_id = (${deletableSite})`)
        .bind(siteId),
      database.prepare(`DELETE FROM image_assets WHERE site_id = (${deletableSite})`).bind(siteId),
      database
        .prepare(
          `DELETE FROM bottle_locations
         WHERE bottle_id IN (SELECT id FROM bottles WHERE site_id = (${deletableSite}))`,
        )
        .bind(siteId),
      database.prepare(`DELETE FROM bottles WHERE site_id = (${deletableSite})`).bind(siteId),
      database
        .prepare(`DELETE FROM wine_constituents WHERE site_id = (${deletableSite})`)
        .bind(siteId),
      database
        .prepare(`DELETE FROM review_sources WHERE site_id = (${deletableSite})`)
        .bind(siteId),
      database.prepare(`DELETE FROM wine_vintages WHERE site_id = (${deletableSite})`).bind(siteId),
      database.prepare(`DELETE FROM wineries WHERE site_id = (${deletableSite})`).bind(siteId),
      database
        .prepare(`DELETE FROM storage_locations WHERE site_id = (${deletableSite})`)
        .bind(siteId),
      database
        .prepare(`DELETE FROM site_memberships WHERE site_id = (${deletableSite})`)
        .bind(siteId),
      database.prepare(`DELETE FROM sites WHERE id = (${deletableSite})`).bind(siteId),
    ]);
  } catch (error) {
    if (operationConstraintFailed(error, "NOT NULL constraint failed: site_memberships.role")) {
      await requireSitePermission({ database: client, siteId, userId, permission: "site.manage" });
    }
    throw error;
  }
  return results.at(-1)?.meta.changes === 1;
}

export async function drainR2ObjectDeletionQueue({
  bucket,
  database,
}: {
  readonly bucket: R2Bucket;
  readonly database: D1Database;
}): Promise<number> {
  let deletedObjectCount = 0;
  // Older uploads reused content-addressed keys. A pending deletion may refer
  // to an object that has since been attached to a live image or capture run.
  await database
    .prepare(`DELETE FROM r2_object_deletion_queue
    WHERE r2_key IN (
      SELECT r2_key FROM image_assets
      UNION SELECT thumbnail_r2_key FROM image_assets WHERE thumbnail_r2_key IS NOT NULL
      UNION SELECT extraction_r2_key FROM bottle_capture_runs WHERE extraction_r2_key IS NOT NULL
      UNION SELECT error_detail_r2_key FROM bottle_capture_runs WHERE error_detail_r2_key IS NOT NULL
    )`)
    .run();
  for (let batchNumber = 0; batchNumber < maximumDeletionBatchesPerDrain; batchNumber += 1) {
    const queued = await database
      .prepare(
        `SELECT r2_key, multipart_upload_id
         FROM r2_object_deletion_queue
         ORDER BY attempts, created_at
         LIMIT ?`,
      )
      .bind(deletionBatchSize)
      .all<{ readonly r2_key: string; readonly multipart_upload_id: string | null }>();
    if (queued.results.length === 0) break;
    const keys: string[] = [];
    let abortFailure: { error: unknown } | undefined;
    for (const row of queued.results) {
      if (row.multipart_upload_id !== null) {
        if (abortFailure) continue;
        try {
          // An in-flight multipart completion could recreate the key after deletion.
          await bucket.resumeMultipartUpload(row.r2_key, row.multipart_upload_id).abort();
        } catch (error) {
          abortFailure = { error };
          await recordDeletionFailure(database, [row.r2_key], error);
          continue;
        }
      }
      keys.push(row.r2_key);
    }
    if (keys.length > 0) {
      try {
        await bucket.delete(keys);
      } catch (error) {
        await recordDeletionFailure(database, keys, error);
        throw error;
      }
      await database.batch(
        keys.map((key) =>
          database.prepare("DELETE FROM r2_object_deletion_queue WHERE r2_key = ?").bind(key),
        ),
      );
      deletedObjectCount += keys.length;
    }
    if (abortFailure) throw abortFailure.error;
    if (queued.results.length < deletionBatchSize) break;
  }
  return deletedObjectCount;
}

async function recordDeletionFailure(
  database: D1Database,
  keys: readonly string[],
  error: unknown,
): Promise<void> {
  const message = shortQueueError(error);
  try {
    await database.batch(
      keys.map((key) =>
        database
          .prepare(
            `UPDATE r2_object_deletion_queue SET attempts = attempts + 1,
        last_error = ?, last_attempt_at = CURRENT_TIMESTAMP WHERE r2_key = ?`,
          )
          .bind(message, key),
      ),
    );
  } catch (queueError) {
    logError("r2_deletion_queue_failure_record_failed", {
      error: errorDetails(queueError),
      objectCount: keys.length,
    });
  }
}

export async function tryDrainR2ObjectDeletionQueue({
  bucket,
  database,
}: {
  readonly bucket: R2Bucket;
  readonly database: D1Database;
}): Promise<void> {
  try {
    const deletedObjectCount = await drainR2ObjectDeletionQueue({ bucket, database });
    if (deletedObjectCount > 0) {
      logInfo("r2_deletion_queue_drained", { deletedObjectCount });
    }
  } catch (error) {
    logError("r2_deletion_queue_drain_failed", { error: errorDetails(error) });
  }
}
