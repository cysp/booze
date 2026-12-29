import { cellarEvidence as evidence, cellarReadingJoins as joins } from "@chikachow/booze-db";
import {
  authorisedReading,
  readingSelection,
  knownReadingInputs,
  intactReadingInputs,
  noReadingJoin,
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
import { bytesToBase64, viewPhoto, type MediaContext } from "./cellar-media.ts";

import {
  cellarExtraction,
  extractorResultSchema,
  type BottleOcrImageContent,
  type BottleExtractorStepResult,
} from "./bottle-ocr.ts";

export const readingRequest = z.strictObject({
  captureId: z.uuid(),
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
type ReadingRequest = z.infer<typeof readingRequest>;
async function resumeReading(
  { db, scope }: MediaContext,
  input: ReadingRequest,
  fingerprint: string,
) {
  const { captureId, version, predecessor, evidenceIds } = input;
  const visible = inPersonalCellar(scope, evidence.siteId);
  const fields = {
    id: evidence.id,
    source: evidence.source,
    captureId: evidence.captureId,
    version: sql<string>`json_extract(details_json,'$.version')`,
    inputs: sql<string>`json_extract(details_json,'$.evidenceIds')`,
    intact: intactReadingInputs.mapWith(Boolean),
    pending:
      sql`ready_at is null and withdrawn_at is null and json_extract(details_json,'$.failed') is null`.mapWith(
        Boolean,
      ),
  };
  // Bind a join and read the receipt in the same transaction. A request
  // naming a pending reading must never become a paid retry after it fails.
  const [, original, joined] = await db.batch([
    db
      .insert(joins)
      .select(sql`
      select site_id,${fingerprint},id,${predecessor} from cellar_evidence
      where ${visible} and capture_id=${captureId} and source='reading' and ${latestReading}
      and json_extract(details_json,'$.version')=${version}
      and json_extract(details_json,'$.evidenceIds')=${JSON.stringify(evidenceIds)}
      and json_extract(details_json,'$.failed') is not 1
      and (id=${predecessor} or json_extract(details_json,'$.predecessor') is ${predecessor})
      and (${predecessor} is null or exists(select 1 from cellar_evidence
        where site_id=${scope.siteId} and id=${predecessor} and source='reading'))
      and not exists(select 1 from cellar_evidence
        where site_id=${scope.siteId} and request_fingerprint=${fingerprint})`)
      .onConflictDoNothing(),
    db
      .select({
        ...fields,
        predecessor: sql<string | null>`json_extract(details_json,'$.predecessor')`,
      })
      .from(evidence)
      .where(and(visible, eq(evidence.requestFingerprint, fingerprint), eq(evidence.ordinal, 0))),
    db
      .select({ ...fields, predecessor: joins.predecessor })
      .from(joins)
      .innerJoin(evidence, and(eq(evidence.siteId, joins.siteId), eq(evidence.id, joins.readingId)))
      .where(and(visible, eq(joins.requestFingerprint, fingerprint))),
  ]);
  const row = original[0] ?? joined[0];
  if (!row) return null;
  if (
    row.source !== "reading" ||
    row.captureId !== input.captureId ||
    row.version !== input.version ||
    row.predecessor !== input.predecessor ||
    row.inputs !== JSON.stringify(input.evidenceIds)
  )
    throw new ChangeError("retryConflict");
  // A superseded attempt can still be acknowledged. Withdrawing a photo
  // or expiring a lookup must not make its old reading accessible again.
  if (!row.intact) throw new ChangeError("unavailable");
  return row;
}

async function reserveReading(ctx: MediaContext, input: ReadingRequest) {
  const { db, scope } = ctx;
  const { siteId, userId: ownerId } = scope;
  const fingerprint = await additionFingerprint([ownerId, input.requestId]);
  const { captureId, version, predecessor, evidenceIds } = input;
  const existing = await resumeReading(ctx, input, fingerprint);
  if (existing) return existing;
  const failed = sql`(select case when json_extract(details_json,'$.failed')=1 then id else 'active' end from cellar_evidence where site_id=${siteId} and capture_id=${captureId} and source='reading' and ${latestReading} limit 1)`;
  const details = JSON.stringify({ evidenceIds, ownerId, version, predecessor, temporary: true });
  // A lookup follows its photos' clock. When all views were already
  // kept, the first request starts a day of its own, shared by retries.
  const temporarySince = sql`case when not exists(
    select 1 from cellar_evidence p where p.site_id=${siteId} and p.source='lookup'
    and p.id in (select value from json_each(${JSON.stringify(evidenceIds)})))
    then coalesce((select json_extract(details_json,'$.temporarySince') from cellar_evidence
      where site_id=${siteId} and id=${predecessor}),CURRENT_TIMESTAMP) end`;
  const id = crypto.randomUUID();
  try {
    await db.batch([
      cellarPermissionGuard(
        db,
        scope,
        sql`${exactSelection(siteId, captureId, version, evidenceIds)} and ${failed} is ${predecessor} and ${noReadingJoin(siteId, fingerprint)}`,
      ),
      // Expiry of the retry must not put its failed predecessor back in use.
      db
        .update(evidence)
        .set({ withdrawnAt: sql`CURRENT_TIMESTAMP` })
        .where(
          sql`site_id=${siteId} and capture_id=${captureId} and id=${predecessor} and source='reading'`,
        ),
      db.insert(evidence).values({
        id,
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
    const winner = await resumeReading(ctx, input, fingerprint);
    if (winner) return winner;
    throw new ChangeError("stale");
  }
  return { id, pending: true };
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
  const row = await reserveReading(ctx, input);
  if (row.pending) await dispatch(ctx, workflow, row.id);
  return { captureId: input.captureId, readingId: row.id };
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
