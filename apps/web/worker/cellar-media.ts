import {
  capturePlan,
  freshLookup,
  lookupWindow,
  selection,
  type versionedSelection,
  MAX_CAPTURE_FILES,
  MAX_PHOTO_BYTES,
  type CapturePlan,
  type retain,
} from "../shared/cellar-capture.ts";
import {
  exactSelection,
  noReadingJoin,
  versionOf,
  pinViews,
  latestReading,
  temporaryReading,
  nextSequence,
  publishSelection,
  previousViews,
  selected,
} from "./cellar-selection.ts";
import { cellarEvidence as evidence, type BoozeDatabase } from "@chikachow/booze-db";
import { and, eq, isNull, isNotNull, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { additionFingerprint, contentDigest } from "../shared/addition-operation.ts";
import { cellarPermissionGuard, inPersonalCellar, type PersonalCellar } from "./api/auth.ts";

import { requireOpen } from "./maintenance.ts";
import { ChangeError } from "./cellar-effects.ts";

export type MediaContext = {
  db: BoozeDatabase;
  scope: PersonalCellar;
  bucket: R2Bucket;
  images?: ImagesBinding | undefined;
};
type Row = typeof evidence.$inferSelect;
const photo = z.object({
  contentType: z.string(),
  size: z.int().positive().max(MAX_PHOTO_BYTES),
  digest: z.string(),
});
// Compare only the immutable request fields, excluding subsequent selection,
// expiry and retention decisions. Older uploads called skip-reading "keep".
const photoManifest = photo.extend({
  parent: z.uuid().nullable(),
  lookup: z.boolean(),
  guide: capturePlan,
  origin: z.enum(["browser", "codex"]),
});
const storedManifest = photoManifest.extend({
  guide: capturePlan.extend({
    mode: z.preprocess((mode) => (mode === "keep" ? "skip" : mode), capturePlan.shape.mode),
  }),
});
const objectKey = (row: Row) => `sites/${row.siteId}/cellar/${row.id}`;
const photoSource = sql`source in ('photo','lookup')`;
const pending = and(photoSource, isNull(evidence.readyAt), isNull(evidence.withdrawnAt));
export const available = and(
  photoSource,
  isNotNull(evidence.readyAt),
  isNull(evidence.withdrawnAt),
);
const retained = and(
  eq(evidence.source, "photo"),
  isNotNull(evidence.readyAt),
  isNull(evidence.withdrawnAt),
);
const supportedImageTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

// Check the body independently of the declared MIME type. No URL or original
// filename participates in identity. Only ordered, bounded files enter storage.
function imageType(bytes: Uint8Array) {
  const ascii = (start: number, end: number) => String.fromCodePoint(...bytes.subarray(start, end));
  if (bytes.length < 16) return null;
  if (
    ascii(0, 8) === "\u0089PNG\r\n\u001A\n" &&
    ascii(12, 16) === "IHDR" &&
    ascii(bytes.length - 8, bytes.length - 4) === "IEND"
  )
    return "image/png";
  if (
    ascii(0, 3) === "\u00FF\u00D8\u00FF" &&
    ascii(bytes.length - 2, bytes.length) === "\u00FF\u00D9"
  )
    return "image/jpeg";
  if (
    ascii(0, 4) === "RIFF" &&
    ascii(8, 15) === "WEBPVP8" &&
    new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true) + 8 === bytes.length
  )
    return "image/webp";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (["heic", "heix", "hevc", "hevx"].includes(brand)) return "image/heic";
    if (["mif1", "msf1"].includes(brand)) return "image/heif";
  }
  return null;
}

// Native files arrive as bounded bytes. Keep the same photo interface as
// multipart files without copying a full batch into Files and back.
type Photo = Pick<File, "type" | "size" | "arrayBuffer">;
export function downloadedPhoto(bytes: Uint8Array<ArrayBuffer>): Photo {
  const type = imageType(bytes);
  if (type === null) throw new ChangeError("invalid");
  return { type, size: bytes.byteLength, arrayBuffer: async () => bytes.buffer };
}

export async function stagePhotos(
  ctx: MediaContext,
  requestId: string,
  files: Photo[],
  parent: string | null,
  purpose: "retain" | "find",
  guide: CapturePlan,
  {
    origin = "browser",
    readerAvailable = true,
  }: { origin?: "codex" | "browser"; readerAvailable?: boolean } = {},
): Promise<{
  captureId: string;
  evidenceIds: string[];
  selection: z.infer<typeof versionedSelection>;
}> {
  const details = await manifest(files, parent, purpose, requestId, origin, guide);
  const { scope } = ctx;
  const fingerprint = await additionFingerprint([scope.userId, z.uuid().parse(requestId)]);
  const { rows, find, previous } = await reservePhotos(
    ctx,
    fingerprint,
    details,
    parent,
    purpose,
    guide,
  );
  const captureId = rows[0]?.captureId;
  if (typeof captureId !== "string") throw new ChangeError("unavailable");
  verifyManifest(rows, details);
  if (rows.some((row) => row.withdrawnAt !== null)) throw new ChangeError("unavailable");
  // A published retry remains valid even after another selection.
  const published = rows.every((r) => r.readyAt !== null) ? rows : await publish(captureId);
  async function publish(targetId: string) {
    try {
      for (const [i, row] of rows.entries()) {
        const file = files[i];
        if (file && row.readyAt === null) await savePhoto(ctx, row, file);
      }
      await requireOpen(ctx.bucket);
      // A retry keeps its requested plan even if the reader has come online
      // or gone offline. Only publication decides whether a reading starts.
      await publishSelection(ctx, {
        plan: readerAvailable ? guide : { ...guide, mode: "skip" },
        origin,
        capture: targetId,
        previous,
        ids: rows.map((r) => r.id),
        fingerprint,
        window: purpose === "find" ? lookupWindow(requestId) : undefined,
      });
    } catch (error) {
      const current = await find();
      if (current.some((r) => r.readyAt === null)) {
        if (
          (await selected(ctx, targetId, guide.append || guide.replaceId !== undefined))
            ?.version !== (guide.version ?? undefined)
        )
          throw new ChangeError("stale");
        throw error;
      }
      return current;
    }
    return find();
  }
  const first = published[0];
  if (
    !first ||
    published.length !== files.length ||
    published.some((r) => r.readyAt === null || r.withdrawnAt !== null)
  )
    throw new ChangeError("unavailable");
  const { selection: order } = z
    .object({ selection })
    .parse(JSON.parse(first.detailsJson ?? "null"));
  return {
    captureId,
    evidenceIds: published.map((r) => r.id),
    selection: { ...order, version: first.id },
  };
}

function verifyManifest(rows: Row[], details: string[]): void {
  if (
    rows.length !== details.length ||
    rows.some((row, i) => {
      if (row.detailsJson === null) return true;
      const stored = storedManifest.safeParse(JSON.parse(row.detailsJson));
      return !stored.success || JSON.stringify(stored.data) !== details[i];
    })
  )
    throw new ChangeError("retryConflict");
}
async function reservePhotos(
  { db, scope }: MediaContext,
  fingerprint: string,
  details: string[],
  parent: string | null,
  purpose: "retain" | "find",
  guide: CapturePlan,
): Promise<{
  find: () => Promise<Row[]>;
  rows: Row[];
  previous: string[];
}> {
  const lookup = and(
    inPersonalCellar(scope, evidence.siteId),
    eq(evidence.requestFingerprint, fingerprint),
  );
  const find = async () => db.select().from(evidence).where(lookup).orderBy(evidence.ordinal);
  let rows = await find();
  let previous: string[] = [];
  // Check the target before reserving anything. A rejected reservation
  // would otherwise look like an interrupted upload and block export.
  if (parent !== null && (rows.length === 0 || rows.some((r) => r.readyAt === null))) {
    if (rows.length > 0) verifyManifest(rows, details);
    try {
      previous = await previousViews({ db, scope }, parent, guide, details.length);
    } catch (error) {
      // A concurrent identical upload may have published since the first lookup.
      rows = await find();
      if (rows.length === 0 || rows.some((r) => r.readyAt === null)) throw error;
    }
  }
  if (rows.length === 0) {
    if (parent !== null) {
      const capture = await db
        .select({ id: evidence.id })
        .from(evidence)
        .where(
          and(inPersonalCellar(scope, evidence.siteId), eq(evidence.captureId, parent), available),
        )
        .get();
      if (!capture) {
        // A recorded addition survives withdrawal of its last photo. Only a
        // replacement can start a new selection for that existing link.
        if (guide.append || guide.replaceId !== undefined) throw new ChangeError("unavailable");
        const [claim] = await db.all(
          sql`select 1 from cellar_operations where ${inPersonalCellar(scope, sql`site_id`)}
 and (capture_id=${parent} or exists(select 1 from json_each(effects_json) e
 where e.value->>'type'='bottle' and e.value->>'captureId'=${parent})) limit 1`,
        );
        if (!claim) throw new ChangeError("unavailable");
      }
    }
    const captureId = parent ?? crypto.randomUUID();
    const siteId = scope.siteId;
    try {
      await db.batch([
        cellarPermissionGuard(db, scope, noReadingJoin(siteId, fingerprint)),
        db.insert(evidence).values(
          details.map((detailsJson, ordinal) => ({
            siteId,
            source: purpose === "find" ? "lookup" : "photo",
            captureId,
            requestFingerprint: fingerprint,
            ordinal,
            detailsJson,
            sequence: nextSequence(siteId, captureId),
          })),
        ),
      ]);
    } catch (error) {
      const [joined] = await db.all(sql`select 1 from cellar_reading_joins where
        ${inPersonalCellar(scope, sql`site_id`)} and request_fingerprint=${fingerprint}`);
      if (joined) throw new ChangeError("retryConflict");
      if ((await find()).length === 0) throw error;
    }
    rows = await find();
  }
  return { rows, find, previous };
}

async function savePhoto(ctx: MediaContext, row: Row, file: Photo) {
  const { bucket, db, scope } = ctx;
  const key = objectKey(row);
  const target = and(inPersonalCellar(scope, evidence.siteId), eq(evidence.id, row.id), pending);
  let uploadId = row.uploadId;
  if (uploadId === null) {
    const created = await bucket.createMultipartUpload(key, {
      httpMetadata: { contentType: file.type },
      customMetadata: { captureWriteId: row.id },
    });
    let saved;
    try {
      saved = await db
        .update(evidence)
        .set({ uploadId: created.uploadId })
        .where(and(target, isNull(evidence.uploadId)))
        .returning();
    } catch (error) {
      const owner = await db.select().from(evidence).where(target).get();
      if (owner?.uploadId !== created.uploadId) {
        await created.abort();
        throw error;
      }
      saved = [owner];
    }
    uploadId = saved[0]?.uploadId ?? null;
    if (uploadId === null) {
      await created.abort();
      const current = await db.select().from(evidence).where(target).get();
      if (!current) return;
      uploadId = current.uploadId;
    }
  }
  if (uploadId === null) throw new ChangeError("unavailable");
  const upload = bucket.resumeMultipartUpload(key, uploadId);
  try {
    await upload.complete([await upload.uploadPart(1, await file.arrayBuffer())]);
  } catch (error) {
    if (!isMissingMultipartUpload(error)) throw error;
    // Terminal upload ID. A previous completion can have lost its reply.
    const object = await bucket.head(key);
    if (object?.customMetadata?.["captureWriteId"] !== row.id || object.size !== file.size) {
      await db
        .update(evidence)
        .set({ uploadId: null })
        .where(and(target, eq(evidence.uploadId, uploadId)));
      throw new ChangeError("unavailable");
    }
  }
}

type ImageData = { bytes: ArrayBuffer; contentType: string };
export async function loadPhoto(
  ctx: MediaContext,
  id: string,
  includeLookup = false,
): Promise<ImageData> {
  const { db, scope, bucket } = ctx;
  const target = and(
    inPersonalCellar(scope, evidence.siteId),
    includeLookup ? available : retained,
    eq(evidence.id, id),
  );
  const row = await db.select().from(evidence).where(target).get();
  if (typeof row?.detailsJson !== "string") throw new ChangeError("unavailable");
  const facts = photo.parse(JSON.parse(row.detailsJson));
  const original = await bucket.get(objectKey(row));
  if (
    !original ||
    original.size !== facts.size ||
    original.httpMetadata?.contentType !== facts.contentType ||
    original.customMetadata?.["captureWriteId"] !== id
  )
    throw new ChangeError("unavailable");
  const bytes = await original.arrayBuffer();
  if (
    (await contentDigest(bytes)) !== facts.digest ||
    !(await db.select({ id: evidence.id }).from(evidence).where(target).get())
  )
    throw new ChangeError("unavailable");
  return { bytes, contentType: facts.contentType };
}

export async function viewPhoto(
  ctx: MediaContext,
  id: string,
  size: "original" | "preview",
  includeLookup = false,
): Promise<ImageData> {
  const original = await loadPhoto(ctx, id, includeLookup);
  if (size === "original") return original;
  if (!ctx.images) {
    if (
      original.bytes.byteLength > 512 * 1024 ||
      !["image/png", "image/jpeg", "image/webp"].includes(original.contentType)
    )
      throw new ChangeError("unavailable");
    return original;
  }
  const result = await ctx.images
    .input(new Blob([original.bytes]).stream())
    .transform({ width: 1024, height: 1024, fit: "scale-down" })
    .output({ format: "image/jpeg", quality: 80 });
  return {
    bytes: await new Response(result.image()).arrayBuffer(),
    contentType: result.contentType(),
  };
}

// Freeze the current version, order and attempt before changing any row.
// Promotion copies no bytes and does not affect the stock revision.
export async function retainLookup(
  { db, scope }: MediaContext,
  input: z.infer<typeof retain>,
): Promise<z.infer<typeof retain>> {
  const { captureId, version, evidenceIds, readingId } = input;
  const { siteId } = scope;
  const target = sql`site_id=${siteId} and capture_id=${captureId}`;
  const exact = sql`${exactSelection(siteId, captureId, version, evidenceIds)}
    and (select id from cellar_evidence where ${target} and source='reading' and ${latestReading}) is ${readingId}`;
  try {
    await db.batch([cellarPermissionGuard(db, scope, exact), ...pinViews({ db, scope }, input)]);
  } catch (error) {
    const [unchanged] =
      await db.all(sql`select 1 where ${exact} and exists(select 1 from cellar_evidence
      where ${inPersonalCellar(scope, sql`site_id`)} and capture_id=${captureId})`);
    if (!unchanged) throw new ChangeError("stale");
    throw error;
  }
  return input;
}

// Only published photos extend the lifetime of a temporary selection.
// A standalone reading of kept photos follows its first request instead.
// Close expiring views and results before any physical deletion.
export async function expireUploads({ db, scope }: MediaContext, cutoff: string): Promise<void> {
  const visible = inPersonalCellar(scope, evidence.siteId);
  const expired = sql`not exists(select 1 from cellar_evidence p
    where p.site_id=cellar_evidence.site_id and p.capture_id=cellar_evidence.capture_id
    and p.source in ('photo','lookup') and p.ready_at>=${cutoff})`;
  const expiring = and(
    visible,
    eq(evidence.source, "reading"),
    temporaryReading,
    sql`coalesce(json_extract(details_json,'$.temporarySince') < ${cutoff}, ${expired})`,
  );
  await db.batch([
    // Once a reading's retry key is gone, no request using its old version
    // may start paid work. Reuse its server UUID as the fresh version of
    // the unchanged kept views, including for clients that joined the job.
    db
      .update(evidence)
      .set({ detailsJson: sql`json_set(details_json,'$.resumeVersion',retiring.token)` })
      .from(sql`(select id token,capture_id target,json_extract(details_json,'$.version') prior
        from cellar_evidence where ${expiring} and ${latestReading}) retiring`)
      .where(
        and(
          visible,
          eq(evidence.source, "photo"),
          sql`capture_id=retiring.target and ${versionOf}=retiring.prior`,
        ),
      ),
    db.delete(evidence).where(expiring),
    db
      .update(evidence)
      .set({ withdrawnAt: sql`CURRENT_TIMESTAMP` })
      .where(
        and(
          visible,
          isNull(evidence.withdrawnAt),
          photoSource,
          sql`(
        (ready_at is null and recorded_at<${cutoff}) or
        (source='lookup' and ready_at is not null and ${expired}))`,
        ),
      ),
  ]);
}

async function abortUpload(bucket: R2Bucket, key: string, uploadId: string) {
  try {
    await bucket.resumeMultipartUpload(key, uploadId).abort();
  } catch (error) {
    if (!(
      error instanceof Error &&
      /specified multipart upload does not exist.*10024/iu.test(error.message)
    ))
      throw error;
  }
}

// The browser must show every joint reading before removal. Freeze the
// reviewed set in the same statement that closes the photo to new readers.
export const photoDecision = z.strictObject({
  photoId: z.uuid(),
  action: z.literal("removeWithReadings"),
  readingIds: z.array(z.uuid()).refine((ids) => new Set(ids).size === ids.length),
});
function linkedReadings(photoId: string) {
  return sql`source='reading' and exists(select 1 from json_each(details_json,'$.evidenceIds') where value=${photoId})`;
}
export async function removalImpact(
  { db, scope }: MediaContext,
  photoId: string,
): Promise<{ photoId: string; readingIds: string[] }> {
  const [row] = await db.all<{ readingIds: string }>(sql`select (
    select json_group_array(id order by sequence) from cellar_evidence
    where site_id=${scope.siteId} and ${linkedReadings(photoId)}) readingIds
    from cellar_evidence where ${inPersonalCellar(scope, sql`site_id`)}
    and id=${photoId} and source='photo' and ready_at is not null`);
  if (!row) throw new ChangeError("unavailable");
  return {
    photoId,
    readingIds: photoDecision.shape.readingIds.parse(JSON.parse(row.readingIds)),
  };
}
export async function decidePhoto(
  ctx: MediaContext,
  decision: z.infer<typeof photoDecision>,
): Promise<{ photoId: string }> {
  const { db, scope } = ctx;
  const { photoId, readingIds } = decision;
  const visible = inPersonalCellar(scope, evidence.siteId);
  const joint = linkedReadings(photoId);
  const reviewed = sql`(select count(*)=${readingIds.length} and count(*)=count(case when id in (select value from json_each(${JSON.stringify(readingIds)})) then 1 end)
   from cellar_evidence where site_id=${scope.siteId} and ${joint})`;
  const rows = await db
    .update(evidence)
    .set({
      withdrawnAt: sql`coalesce(withdrawn_at,CURRENT_TIMESTAMP)`,
      detailsJson: sql`case when source='reading' then json_remove(details_json,'$.result')
        when json_extract(details_json,'$.removal') is null then json_set(details_json,'$.removal','pending')
        else details_json end`,
    })
    .where(
      and(
        visible,
        reviewed,
        sql`exists(select 1 from cellar_evidence where site_id=${scope.siteId} and id=${photoId} and source='photo' and ready_at is not null)`,
        sql`(id=${photoId} or (${joint}))`,
      ),
    )
    .returning({ id: evidence.id });
  if (!rows.some((row) => row.id === photoId)) throw new ChangeError("reviewChanged");
  await finishRemoval(ctx, photoId);
  return { photoId };
}

// Withdrawn originals keep their history. Expired lookups leave no record.
// One failed storage operation must not prevent work on the rest of the batch.
export async function finishRemoval(
  { db, scope, bucket }: MediaContext,
  id?: string,
): Promise<void> {
  const pendingRemoval = and(
    inPersonalCellar(scope, evidence.siteId),
    isNotNull(evidence.withdrawnAt),
    sql`(source='lookup' or (source='photo' and ((ready_at is null and upload_id is not null)
       or json_extract(details_json,'$.removal')='pending')))`,
    id === undefined ? undefined : eq(evidence.id, id),
  );
  let failure: Error | undefined;
  for (const row of await db.select().from(evidence).where(pendingRemoval).limit(16)) {
    const target = and(pendingRemoval, eq(evidence.id, row.id));
    const key = objectKey(row);
    try {
      if (row.uploadId !== null) await abortUpload(bucket, key, row.uploadId);
      if (!(await db.select({ id: evidence.id }).from(evidence).where(target).get())) continue;
      await bucket.delete(key);
      if (row.source === "lookup") await db.delete(evidence).where(target);
      else if (row.readyAt === null)
        await db.update(evidence).set({ uploadId: null }).where(target);
      else
        await db
          .update(evidence)
          .set({ detailsJson: sql`json_set(details_json,'$.removal','removed')` })
          .where(target);
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error("Photo removal failed");
    }
  }
  if (failure !== undefined) throw failure;
}

function validateCaptureFiles(files: readonly Photo[]): void {
  if (files.length === 0)
    throw new HTTPException(400, { message: "At least one image is required" });
  if (files.length > MAX_CAPTURE_FILES)
    throw new HTTPException(400, { message: "Choose up to 4 images" });
  for (const file of files) {
    if (!supportedImageTypes.has(file.type))
      throw new HTTPException(415, {
        message: "Only JPEG, PNG, WebP, HEIC, or HEIF images are supported",
      });
    if (file.size > MAX_PHOTO_BYTES)
      throw new HTTPException(413, { message: "Images must be smaller than 8MB" });
  }
}

function isMissingMultipartUpload(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^(?:uploadPart|completeMultipartUpload): The specified multipart upload does not exist\. \(10024\)$/u.test(
      error.message,
    )
  );
}
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCodePoint(...chunk);
  }
  return btoa(binary);
}

async function manifest(
  files: Photo[],
  parent: string | null,
  purpose: "retain" | "find",
  requestId: string,
  origin: "codex" | "browser",
  guide: CapturePlan,
) {
  if (purpose === "find" && !freshLookup(requestId)) throw new ChangeError("unavailable");
  if (parent === null && (guide.append || guide.replaceId !== undefined || guide.version !== null))
    throw new ChangeError("invalid");
  validateCaptureFiles(files);
  const details: string[] = [];
  for (const file of files) {
    const bytes = await file.arrayBuffer();
    // Browsers use either MIME type for these containers. Keep the original
    // declared type for browser retries while native imports use the brand.
    const detected = imageType(new Uint8Array(bytes));
    if (
      file.type !== detected &&
      !(
        (detected === "image/heif" || detected === "image/heic") &&
        (file.type === "image/heic" || file.type === "image/heif")
      )
    )
      throw new HTTPException(415);
    details.push(
      JSON.stringify(
        photoManifest.parse({
          parent,
          guide,
          origin,
          lookup: purpose === "find",
          contentType: file.type,
          size: file.size,
          digest: await contentDigest(bytes),
        }),
      ),
    );
  }
  return details;
}
