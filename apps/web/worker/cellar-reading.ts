import { cellarEvidence as evidence } from "@chikachow/booze-db";
import {
  authorisedReading,
  readingSelection,
  knownReadingInputs,
  exactSelection,
  latestReading,
  nextSequence,
} from "./cellar-selection.ts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { additionFingerprint } from "../shared/addition-operation.ts";
import { inPersonalCellar, cellarPermissionGuard } from "./api/auth.ts";
import { requireOpen } from "./maintenance.ts";
import { ChangeError } from "./cellar-effects.ts";
import { bytesToBase64, available, viewPhoto, type MediaContext } from "./cellar-media.ts";

import {
  cellarExtraction,
  extractorResultSchema,
  type BottleOcrImageContent,
  type BottleExtractorStepResult,
} from "./bottle-ocr.ts";

export const readingRequest = z.strictObject({
  requestId: z.uuid(),
  recogniseLabels: z.literal(true),
  ...readingSelection,
});
export type ReadingWorkflow = {
  createBatch(input: { instances: { id: string; params: { readingId: string } }[] }): Promise<{
    created: { id: string }[];
    errors: { id?: string; code: number }[];
  }>;
};
// Pending jobs can predate versioned selections. Auto-started readings
// have no predecessor. Neither changes what a new request must supply.
const intent = z
  .object({
    ownerId: z.string(),
    ...readingSelection,
    temporarySince: z.string().nullable().optional(),
  })
  .partial({ version: true, predecessor: true });
async function photoCapture({ db, scope }: MediaContext, ids: string[]) {
  const photos = await db
    .select({ captureId: evidence.captureId })
    .from(evidence)
    .where(
      and(
        inPersonalCellar(scope, evidence.siteId),
        available,
        sql`id in (select value from json_each(${JSON.stringify(ids)}))`,
      ),
    );
  const captureId = photos[0]?.captureId;
  if (
    typeof captureId !== "string" ||
    photos.length !== ids.length ||
    photos.some((p) => p.captureId !== captureId)
  )
    throw new ChangeError("unavailable");
  return captureId;
}
async function reserveReading(ctx: MediaContext, input: z.infer<typeof readingRequest>) {
  const { db, scope } = ctx;
  const { siteId, userId: ownerId } = scope;
  const fingerprint = await additionFingerprint([ownerId, input.requestId]);
  const find = async () =>
    db
      .select()
      .from(evidence)
      .where(
        and(
          inPersonalCellar(scope, evidence.siteId),
          eq(evidence.requestFingerprint, fingerprint),
          eq(evidence.ordinal, 0),
        ),
      )
      .get();
  const existing = await find();
  if (existing) return { row: existing, replay: true };
  const captureId = await photoCapture(ctx, input.evidenceIds);
  const { version, predecessor, evidenceIds } = input;
  // A fresh request can join a pending or successful attempt. Only a
  // failed predecessor admits a retry on the same ordered views.
  const reusable = async () =>
    db
      .select()
      .from(evidence)
      .where(
        and(
          inPersonalCellar(scope, evidence.siteId),
          eq(evidence.captureId, captureId),
          eq(evidence.source, "reading"),
          latestReading,
          sql`json_extract(details_json,'$.version')=${version} and json_extract(details_json,'$.evidenceIds')=${JSON.stringify(evidenceIds)} and json_extract(details_json,'$.failed') is not 1`,
        ),
      )
      .get();
  const active = await reusable();
  if (active) return { row: active, replay: false };
  const failed = sql`(select case when json_extract(details_json,'$.failed')=1 then id else 'active' end from cellar_evidence where site_id=${siteId} and capture_id=${captureId} and source='reading' and ${latestReading} limit 1)`;
  const details = JSON.stringify({ evidenceIds, ownerId, version, predecessor, temporary: true });
  // A lookup follows its photos' clock. When all views were already
  // kept, the first request starts a day of its own, shared by retries.
  const temporarySince = sql`case when not exists(
    select 1 from cellar_evidence p where p.site_id=${siteId} and p.source='lookup'
    and p.id in (select value from json_each(${JSON.stringify(evidenceIds)})))
    then coalesce((select json_extract(details_json,'$.temporarySince') from cellar_evidence
      where site_id=${siteId} and id=${predecessor}),CURRENT_TIMESTAMP) end`;
  try {
    await db.batch([
      cellarPermissionGuard(
        db,
        scope,
        sql`${exactSelection(siteId, captureId, version, evidenceIds)} and ${failed} is ${predecessor}`,
      ),
      // Expiry of the retry must not put its failed predecessor back in use.
      db
        .update(evidence)
        .set({ withdrawnAt: sql`CURRENT_TIMESTAMP` })
        .where(
          sql`site_id=${siteId} and capture_id=${captureId} and id=${predecessor} and source='reading'`,
        ),
      db.insert(evidence).values({
        siteId,
        source: "reading",
        captureId,
        requestFingerprint: fingerprint,
        ordinal: 0,
        sequence: nextSequence(siteId, captureId),
        detailsJson: sql`json_set(${details},'$.temporarySince',${temporarySince})`,
      }),
    ]);
  } catch {
    if (!(await find())) {
      const winner = await reusable();
      if (winner) return { row: winner, replay: false };
      throw new ChangeError("stale");
    }
  }
  return { row: await find(), replay: true };
}

type DispatchContext = MediaContext & { defer?: (task: Promise<void>) => boolean };
export async function dispatch(
  ctx: DispatchContext,
  workflow: ReadingWorkflow | undefined,
  id: string | null,
): Promise<void> {
  if (id === null || !workflow) return;
  const job = (async () => {
    try {
      await launchPending(ctx, workflow, id);
    } catch {
      // Scheduled recovery retries this durable reading ID after a lost acknowledgement.
    }
  })();
  if (ctx.defer?.(job) === true) return;
  await job;
}
export async function requestReading(
  ctx: DispatchContext,
  workflow: ReadingWorkflow,
  input: z.infer<typeof readingRequest>,
): Promise<{ captureId: string; readingId: string }> {
  const { row, replay } = await reserveReading(ctx, input);
  if (!row || row.captureId === null || row.detailsJson === null || row.withdrawnAt !== null)
    throw new ChangeError("unavailable");
  if (row.source !== "reading") throw new ChangeError("retryConflict");
  const prior = intent.parse(JSON.parse(row.detailsJson));
  if (
    prior.version !== input.version ||
    (replay && prior.predecessor !== input.predecessor) ||
    JSON.stringify(prior.evidenceIds) !== JSON.stringify(input.evidenceIds)
  )
    throw new ChangeError("retryConflict");
  if (row.readyAt === null) await dispatch(ctx, workflow, row.id);
  return { captureId: row.captureId, readingId: row.id };
}

// The row is the launch intent. Reconcile only unacknowledged starts,
// always with the original instance ID. No second queue or client state.
export async function launchPending(
  { db, scope }: MediaContext,
  workflow: ReadingWorkflow,
  readingId?: string,
): Promise<void> {
  const pending = and(
    inPersonalCellar(scope, evidence.siteId),
    eq(evidence.source, "reading"),
    isNull(evidence.readyAt),
    isNull(evidence.withdrawnAt),
    authorisedReading,
    sql`json_extract(details_json,'$.ownerId')=${scope.userId} and json_extract(details_json,'$.launched') is null and json_extract(details_json,'$.failed') is null`,
    readingId === undefined ? undefined : eq(evidence.id, readingId),
  );
  const rows = await db
    .select({ id: evidence.id })
    .from(evidence)
    .where(pending)
    .orderBy(evidence.recordedAt, evidence.id)
    .limit(16);
  if (rows.length === 0) return;
  const result = await workflow.createBatch({
    instances: rows.map(({ id }) => ({ id, params: { readingId: id } })),
  });
  const acknowledged = rows
    .filter(
      ({ id }) =>
        result.created.some((i) => i.id === id) ||
        result.errors.some((e) => e.id === id && e.code === 10405),
    )
    .map((r) => r.id);
  await db
    .update(evidence)
    .set({ detailsJson: sql`json_set(details_json,'$.launched',1)` })
    .where(and(pending, sql`id in (select value from json_each(${JSON.stringify(acknowledged)}))`));
  if (acknowledged.length !== rows.length) throw new ChangeError("unavailable");
}

function unfinished({ scope }: MediaContext, readingId: string) {
  return and(
    inPersonalCellar(scope, evidence.siteId),
    eq(evidence.id, readingId),
    eq(evidence.source, "reading"),
    isNull(evidence.withdrawnAt),
    isNull(evidence.readyAt),
    sql`json_extract(details_json,'$.failed') is null and json_extract(details_json,'$.ownerId')=${scope.userId}`,
    authorisedReading,
  );
}

// Failure recording can retry without resending photos. Never store diagnostic text.
export async function failReading(ctx: MediaContext, readingId: string): Promise<void> {
  await ctx.db
    .update(evidence)
    .set({ detailsJson: sql`json_set(details_json,'$.failed',json('true'))` })
    .where(unfinished(ctx, readingId));
}

export type LabelReader = (
  images: BottleOcrImageContent[],
) => Promise<
  Pick<BottleExtractorStepResult, "model" | "extractorId" | "result"> &
    Partial<Pick<BottleExtractorStepResult, "configuration">>
>;
export async function publishReading(
  ctx: MediaContext,
  readingId: string,
  read: LabelReader,
): Promise<boolean> {
  const { db, scope } = ctx;
  const target = unfinished(ctx, readingId);
  const row = await db.select().from(evidence).where(target).get();
  if (typeof row?.detailsJson !== "string") return false;
  const request = intent.parse(JSON.parse(row.detailsJson));
  if (request.ownerId !== scope.userId) return false;
  const images: BottleOcrImageContent[] = [];
  for (const id of request.evidenceIds) {
    const { bytes, contentType } = await viewPhoto(ctx, id, "preview", true);
    images.push({
      type: "image_url",
      image_url: { url: `data:${contentType};base64,${bytesToBase64(new Uint8Array(bytes))}` },
    });
  }
  if (!(await db.select({ id: evidence.id }).from(evidence).where(target).get())) return false;
  await requireOpen(ctx.bucket);
  const { model, extractorId, result, configuration } = await read(images);
  const parsed =
    result.subjects === undefined
      ? extractorResultSchema.parse(result)
      : cellarExtraction.parse(result);
  if (
    result.raw_text_by_image.some((r) => r.image_index > images.length) ||
    result.subjects?.some((s) => s.regions.some((r) => r.image_index > images.length)) === true
  )
    throw new ChangeError("invalid");
  const detailsJson = JSON.stringify({
    ...request,
    model,
    extractorId,
    promptVersion: configuration?.promptVersion,
    schemaVersion: result.subjects === undefined ? undefined : "cellar-v1",
    result: parsed,
  });
  if (new TextEncoder().encode(detailsJson).byteLength > 65536) throw new ChangeError("limit");
  await requireOpen(ctx.bucket);
  // A concurrent Keep can pin a running attempt. Retain its live decision
  // when publishing the model output, never the earlier request snapshot.
  const updated = await db
    .update(evidence)
    .set({
      readyAt: sql`CURRENT_TIMESTAMP`,
      detailsJson: sql`json_set(${detailsJson},'$.temporary',coalesce(json_extract(details_json,'$.temporary'),0))`,
    })
    .where(
      and(
        target,
        sql`(select count(*) from cellar_evidence p where p.site_id=${scope.siteId} and p.capture_id=${row.captureId} and p.source in ('photo','lookup') and p.ready_at is not null and p.withdrawn_at is null and p.id in (select value from json_each(${JSON.stringify(request.evidenceIds)})))=${images.length}`,
      ),
    )
    .returning({ id: evidence.id });
  return updated.length === 1;
}

// Historical combined output has text but no reliable per-image attribution.
// Strip private component readings at the browser boundary.
export const combinedText = z.object({
  model_role: z.literal("combiner"),
  canonical_label_text_lines: extractorResultSchema.shape.canonical_label_text_lines,
  warnings: z.array(z.string()),
  raw_text_by_image: z.tuple([]),
});

// The browser can inspect its exact lookup without publishing transient
// results into the retained catalogue or returning provider diagnostics.
const readingFields = intent.pick({ evidenceIds: true }).extend({
  result: z.union([cellarExtraction.partial({ subjects: true }), combinedText]).optional(),
  model: z.string().optional(),
  failed: z.boolean().default(false),
});

export type ReadingDetail = z.infer<typeof readingFields> & {
  readingId: string;
  captureId: string | null;
  current: boolean;
};
export async function reviewReading(
  { db, scope }: MediaContext,
  readingId: string,
): Promise<ReadingDetail> {
  const row = await db
    .select({
      detailsJson: evidence.detailsJson,
      captureId: evidence.captureId,
      current: latestReading.mapWith(Boolean).as("current"),
    })
    .from(evidence)
    .where(
      and(
        inPersonalCellar(scope, evidence.siteId),
        eq(evidence.id, readingId),
        eq(evidence.source, "reading"),
        isNull(evidence.withdrawnAt),
        knownReadingInputs,
        sql`exists(select 1 from cellar_evidence p where p.site_id=cellar_evidence.site_id and p.capture_id=cellar_evidence.capture_id and p.source in ('lookup','photo') and p.ready_at is not null and p.withdrawn_at is null)`,
      ),
    )
    .get();
  if (typeof row?.detailsJson !== "string") throw new ChangeError("unavailable");
  const { evidenceIds, result, model, failed } = readingFields.parse(JSON.parse(row.detailsJson));
  return {
    captureId: row.captureId,
    readingId,
    evidenceIds,
    result,
    model,
    failed,
    current: row.current,
  };
}
