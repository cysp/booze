import {
  capturePlan,
  freshLookup,
  lookupWindow,
  selection,
  MAX_CAPTURE_FILES,
  MAX_PHOTO_BYTES,
  type CapturePlan,
} from "../shared/cellar-capture.ts";
import {
  head,
  latestReading,
  overtaken,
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
const photo = z.strictObject({
  contentType: z.string(),
  size: z.int().positive().max(MAX_PHOTO_BYTES),
  digest: z.string(),
  parent: z.uuid().nullable(),
  lookup: z.boolean(),
  guide: capturePlan.optional(),
  origin: z.enum(["browser", "codex"]).optional(),
  selection: selection.optional(),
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
  parent: string | null = null,
  purpose: "retain" | "find" = "retain",
  guide?: CapturePlan,
  {
    origin = "browser",
    readerAvailable = true,
  }: { origin?: "codex" | "browser"; readerAvailable?: boolean } = {},
): Promise<{ captureId: string; evidenceIds: string[]; selection?: z.infer<typeof selection> }> {
  const details = await manifest(files, parent, purpose, requestId, origin, guide);
  const { db, scope } = ctx;
  const fingerprint = await additionFingerprint([scope.userId, z.uuid().parse(requestId)]);
  const { rows, lookup, find, previous } = await reservePhotos(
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
      if (origin === "codex") await requireOpen(ctx.bucket);
      if (guide) {
        const window = purpose === "find" ? lookupWindow(requestId) : undefined;
        // The manifest records the requested plan. Only publication decides
        // whether this browser upload can also start a reading.
        await publishSelection(ctx, {
          plan: readerAvailable ? guide : { ...guide, mode: "keep" },
          origin,
          capture: targetId,
          previous,
          ids: rows.map((r) => r.id),
          fingerprint,
          window,
        });
      } else
        await db.batch([
          cellarPermissionGuard(db, scope, sql`${head(scope.siteId, targetId)} is null`),
          db
            .update(evidence)
            .set({ readyAt: sql`CURRENT_TIMESTAMP`, uploadId: null })
            .where(and(lookup, pending)),
          db
            .update(evidence)
            .set({ withdrawnAt: sql`CURRENT_TIMESTAMP` })
            .where(and(overtaken(scope.siteId, targetId), sql`not (${latestReading})`)),
        ]);
    } catch (error) {
      const current = await find();
      if (current.some((r) => r.readyAt === null)) {
        if (
          (await selected(ctx, targetId, guide?.append))?.version !== (guide?.version ?? undefined)
        )
          throw new ChangeError("stale");
        throw error;
      }
      return current;
    }
    return find();
  }
  if (
    published.length !== files.length ||
    published.some((r) => r.readyAt === null || r.withdrawnAt !== null)
  )
    throw new ChangeError("unavailable");
  const order = photo.parse(JSON.parse(published[0]?.detailsJson ?? "null")).selection;
  return {
    captureId,
    evidenceIds: published.map((r) => r.id),
    ...(order ? { selection: order } : {}),
  };
}

function verifyManifest(rows: Row[], details: string[]): void {
  if (
    rows.length !== details.length ||
    rows.some((row, i) => {
      if (row.detailsJson === null) return true;
      const stored = z.record(z.string(), z.unknown()).parse(JSON.parse(row.detailsJson));
      delete stored["selection"];
      return JSON.stringify(stored) !== details[i];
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
  guide?: CapturePlan,
): Promise<{
  lookup: ReturnType<typeof and>;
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
  if (parent !== null && guide && (rows.length === 0 || rows.some((r) => r.readyAt === null))) {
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
          and(inPersonalCellar(scope, evidence.siteId), eq(evidence.captureId, parent), retained),
        )
        .get();
      if (!capture) {
        // A recorded addition survives withdrawal of its last photo. Only a
        // replacement can start a new selection for that existing claim.
        if (purpose !== "retain" || guide?.append !== false) throw new ChangeError("unavailable");
        const [claim] = await db.all(
          sql`select 1 from cellar_operations where ${inPersonalCellar(scope, sql`site_id`)} and capture_id=${parent}`,
        );
        if (!claim) throw new ChangeError("unavailable");
      }
    }
    const captureId = parent ?? crypto.randomUUID();
    const siteId = scope.siteId;
    try {
      await db.batch([
        cellarPermissionGuard(db, scope),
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
      if ((await find()).length === 0) throw error;
    }
    rows = await find();
  }
  return { rows, lookup, find, previous };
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

// A lookup cannot be cited by a stock decision. Promotion and expiry
// contend on the same rows before any R2 deletion can start.
export async function retainLookup(
  { db, scope }: MediaContext,
  captureId: string,
): Promise<{ captureId: string }> {
  const target = and(
    inPersonalCellar(scope, evidence.siteId),
    eq(evidence.captureId, captureId),
    available,
  );
  await db
    .update(evidence)
    .set({ source: "photo" })
    .where(and(target, eq(evidence.source, "lookup")));
  if (
    !(await db
      .select({ id: evidence.id })
      .from(evidence)
      .where(and(target, eq(evidence.source, "photo")))
      .get())
  )
    throw new ChangeError("unavailable");
  return { captureId };
}

// Only abandoned uploads and temporary lookups are eligible. Published objects can be referenced by
// multiple readings and bottle decisions and never enter this cleanup path.
export async function expireUploads(
  { db, scope, bucket }: MediaContext,
  cutoff: string,
): Promise<void> {
  await finishRemoval({ db, scope, bucket });
  const visible = inPersonalCellar(scope, evidence.siteId);
  await db
    .update(evidence)
    .set({
      withdrawnAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(
      and(
        visible,
        isNull(evidence.withdrawnAt),
        sql`(source='lookup' or (source='photo' and ready_at is null)) and recorded_at < ${cutoff}`,
      ),
    );
  const abandoned = await db
    .select()
    .from(evidence)
    .where(
      and(
        visible,
        isNotNull(evidence.withdrawnAt),
        sql`(source='lookup' or (source='photo' and ready_at is null and upload_id is not null))`,
      ),
    )
    .limit(16);
  for (const row of abandoned) {
    const key = objectKey(row);
    if (row.uploadId !== null) await abortUpload(bucket, key, row.uploadId);
    await bucket.delete(key);
    const expired = and(visible, eq(evidence.id, row.id), isNotNull(evidence.withdrawnAt));
    if (row.source === "lookup" && row.captureId !== null) {
      await db.batch([
        db
          .delete(evidence)
          .where(
            and(visible, eq(evidence.captureId, row.captureId), eq(evidence.source, "reading")),
          ),
        db.delete(evidence).where(and(expired, eq(evidence.source, "lookup"))),
      ]);
    } else {
      await db
        .update(evidence)
        .set({ uploadId: null })
        .where(and(expired, isNull(evidence.readyAt)));
    }
  }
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
  action: z.enum(["withdraw", "remove", "removeWithReadings"]),
  readingIds: z.array(z.uuid()).refine((ids) => new Set(ids).size === ids.length),
});
export async function decidePhoto(
  ctx: MediaContext,
  decision: z.infer<typeof photoDecision>,
): Promise<{ photoId: string }> {
  const { db, scope } = ctx;
  const { photoId, action, readingIds } = decision;
  const visible = inPersonalCellar(scope, evidence.siteId);
  const target = and(
    visible,
    eq(evidence.id, photoId),
    eq(evidence.source, "photo"),
    isNotNull(evidence.readyAt),
  );
  const joint = sql`source='reading' and exists(select 1 from json_each(details_json,'$.evidenceIds') where value=${photoId})`;
  const reviewed = sql`(select count(*)=${readingIds.length} and count(*)=count(case when id in (select value from json_each(${JSON.stringify(readingIds)})) then 1 end)
   from cellar_evidence where site_id=${scope.siteId} and ${joint})`;
  const erase = action === "removeWithReadings";
  const rows = await db
    .update(evidence)
    .set({
      withdrawnAt: sql`case when source='photo' or ${erase ? 1 : 0} or ready_at is null then coalesce(withdrawn_at,CURRENT_TIMESTAMP) else withdrawn_at end`,
      detailsJson: sql`case when source='reading' and ${erase ? 1 : 0} then json_remove(details_json,'$.result')
    when source='photo' and ${action === "withdraw" ? 0 : 1} and json_extract(details_json,'$.removal') is null then json_set(details_json,'$.removal','pending')
    else details_json end`,
    })
    .where(
      and(
        visible,
        reviewed,
        sql`exists(select 1 from cellar_evidence where ${target})`,
        sql`(id=${photoId} or (${joint}))`,
      ),
    )
    .returning({ id: evidence.id });
  if (!rows.some((row) => row.id === photoId)) throw new ChangeError("reviewChanged");
  if (action !== "withdraw") await finishRemoval(ctx, photoId);
  return { photoId };
}

async function finishRemoval({ db, scope, bucket }: MediaContext, id?: string) {
  const pendingRemoval = and(
    inPersonalCellar(scope, evidence.siteId),
    eq(evidence.source, "photo"),
    isNotNull(evidence.withdrawnAt),
    sql`json_extract(details_json,'$.removal')='pending'`,
    id === undefined ? undefined : eq(evidence.id, id),
  );
  for (const row of await db.select().from(evidence).where(pendingRemoval).limit(16)) {
    await bucket.delete(objectKey(row));
    await db
      .update(evidence)
      .set({ detailsJson: sql`json_set(details_json,'$.removal','removed')` })
      .where(and(pendingRemoval, eq(evidence.id, row.id)));
  }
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
  guide?: CapturePlan,
) {
  if (guide && purpose === "find" && !freshLookup(requestId)) throw new ChangeError("unavailable");
  if (guide && parent === null && (guide.append || guide.version !== null))
    throw new ChangeError("invalid");
  validateCaptureFiles(files);
  if (purpose === "find" && parent !== null) throw new ChangeError("invalid");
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
        photo.parse({
          parent,
          guide,
          origin: guide ? origin : undefined,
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
