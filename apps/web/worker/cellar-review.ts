// oxlint-disable import/max-dependencies -- Assemble the capture, reading, catalogue and linked bottles for both clients.
import { sql } from "drizzle-orm";
import { beverageDetails } from "../shared/cellar-facts.ts";
import { z } from "zod";
import { additionFingerprint } from "../shared/addition-operation.ts";
import { MAX_CAPTURE_FILES, selection, type uploadReceipt } from "../shared/cellar-capture.ts";
import { guidance, labelSuggestion } from "../shared/cellar-match.ts";
import { inPersonalCellar } from "./api/auth.ts";
import { ChangeError } from "./cellar-effects.ts";
import type { MediaContext } from "./cellar-media.ts";
import { cellarReader, maximumProgramRows } from "./cellar-reader.ts";
import { latestReading, selected, selectionIntact, temporaryReading } from "./cellar-selection.ts";
import { reviewReading, type ReadingDetail } from "./cellar-reading.ts";

export const reviewQuery = z.union([
  z.strictObject({ captureId: z.uuid(), waitFor: z.uuid().optional() }),
  z.strictObject({ uploadId: z.uuid() }),
]);
export async function receipt(
  ctx: MediaContext,
  id: string,
): Promise<
  | { status: "unknown" | "pending" | "withdrawn" }
  | ({ status: "published" } & z.infer<typeof uploadReceipt>)
> {
  const fingerprint = await additionFingerprint([ctx.scope.userId, id]);
  const rows = await ctx.db.all<{
    id: string;
    captureId: string;
    ready: string | null;
    withdrawn: string | null;
    selection: string | null;
    ordinal: number;
    incomplete: number;
  }>(sql`
 select id,ordinal,capture_id captureId,ready_at ready,withdrawn_at withdrawn,json_extract(details_json,'$.selection') selection,
 json_type(details_json,'$.selection')='object' and not ${selectionIntact} incomplete from cellar_evidence
 where ${inPersonalCellar(ctx.scope, sql`site_id`)} and source in ('photo','lookup') and request_fingerprint=${fingerprint} order by ordinal`);
  const first = rows[0];
  if (!first) return { status: "unknown" as const };
  // Retaking one angle can leave just part of an older batch retained.
  // Never acknowledge a truncated receipt as the original ordered upload.
  if (rows.some((r, i) => r.ordinal !== i || r.withdrawn !== null || r.incomplete === 1))
    return { status: "withdrawn" as const };
  if (rows.some((r) => r.ready === null)) return { status: "pending" as const };
  // Recover the original publication, even if the kept set later resumed under a new version.
  return {
    status: "published" as const,
    captureId: first.captureId,
    evidenceIds: rows.map((r) => r.id),
    ...(first.selection === null
      ? {}
      : { selection: { ...selection.parse(JSON.parse(first.selection)), version: first.id } }),
  };
}

type Linked = {
  operation: string | null;
  id: string;
  status: string;
  beverageId: string | null;
};
async function linkedBottles({ db, scope }: MediaContext, capture: string): Promise<Linked[]> {
  return db.all<Linked>(sql`
 select case when o.capture_id is not null then o.id end operation,b.id,b.status,b.beverage_id beverageId from cellar_operations o,json_each(o.effects_json) e
 join cellar_bottles b on b.site_id=o.site_id and b.id=json_extract(e.value,'$.id')
 where ${inPersonalCellar(scope, sql`o.site_id`)} and e.value->>'type'='bottle'
 and e.value->>'captureId'=${capture}
 group by b.id order by min(o.revision),e.key`);
}

async function attempt(ctx: MediaContext, id: string) {
  const [row] = await ctx.db.all<{
    id: string;
    ready: number;
    failed: number;
    temporary: number;
  }>(sql`
 select id,${temporaryReading} temporary,ready_at is not null ready,coalesce(json_extract(details_json,'$.failed'),0) failed from cellar_evidence
 where ${inPersonalCellar(ctx.scope, sql`site_id`)} and capture_id=${id} and source='reading' and withdrawn_at is null and ${latestReading}`);
  return row;
}

export async function captureReview(
  ctx: MediaContext,
  query: z.infer<typeof reviewQuery>,
  signal?: AbortSignal,
  browser = false,
): Promise<{
  revision: string | null;
  asOf: string;

  result:
    | Awaited<ReturnType<typeof receipt>>
    | Awaited<ReturnType<typeof reviewState>>
    | { captureId: string; reading: { id: string; status: "pending" } };
}> {
  const read = cellarReader(ctx.db, ctx.scope);
  if ("uploadId" in query) {
    const { revision, asOf } = await read([]);
    return { revision, asOf, result: await receipt(ctx, query.uploadId) };
  }
  const current = await waitForReading(ctx, query.captureId, query.waitFor, signal);
  const { revision, asOf } = await read([]);
  signal?.throwIfAborted();
  if (current && current.id === query.waitFor && !current.ready && !current.failed)
    return {
      revision,
      asOf,

      result: { captureId: query.captureId, reading: { id: current.id, status: "pending" } },
    };
  const result = await reviewState(ctx, query.captureId, current, browser);
  if ((await read([])).revision !== revision) throw new ChangeError("stale");
  return { revision, asOf, result };
}
async function waitForReading(
  ctx: MediaContext,
  id: string,
  waitFor?: string,
  signal?: AbortSignal,
) {
  const deadline = Date.now() + 5000;
  signal?.throwIfAborted();
  let current = await attempt(ctx, id);
  signal?.throwIfAborted();
  if (waitFor === undefined) return current;
  while (current?.id === waitFor && current.ready === 0 && current.failed === 0) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, Math.min(1200, left));
      function finish() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        resolve();
      }
      signal?.addEventListener("abort", finish, { once: true });
    });
    signal?.throwIfAborted();
    current = await attempt(ctx, id);
    signal?.throwIfAborted();
  }
  return current;
}
async function reviewNotes(ctx: MediaContext, id: string, browser: boolean) {
  const linked = sql`from cellar_annotations where
    ${inPersonalCellar(ctx.scope, sql`site_id`)} and withdrawn_at is null and kind='note'
    and json_extract(body_json,'$.instruction') is not 1
    and json_extract(body_json,'$.evidence.captureId')=${id}`;
  if (browser) {
    const corrections = await ctx.db.all<{ id: string; text: string }>(sql`
      select id,json_extract(body_json,'$.text') text ${linked} order by id`);
    return { corrections };
  }
  // Any linked note could correct the label. MCP needs that signal alone.
  const notes = await ctx.db.all(sql`select 1 ${linked} limit 1`);
  return { hasLinkedNotes: notes.length > 0 };
}
async function reviewState(
  ctx: MediaContext,
  id: string,
  current: Awaited<ReturnType<typeof attempt>>,
  browser: boolean,
) {
  const [choice, bottles, photos] = await Promise.all([
    selected(ctx, id),
    linkedBottles(ctx, id),
    ctx.db.all<{
      id: string;
      source: string;
      batch: string;
      withdrawn: number;
    }>(sql`select id,source,request_fingerprint batch,withdrawn_at is not null withdrawn from cellar_evidence where ${inPersonalCellar(ctx.scope, sql`site_id`)}
 and capture_id=${id} and source in ('photo','lookup') and ready_at is not null order by sequence,ordinal`),
  ]);
  if (photos.every((p) => p.withdrawn) && bottles.length === 0)
    throw new ChangeError("unavailable");
  const [detail, notes] = await Promise.all([
    current && (!browser || !choice) ? reviewReading(ctx, current.id) : undefined,
    reviewNotes(ctx, id, browser),
  ]);
  const views = availableViews(photos, choice, detail);
  let reading;
  if (!views.requiresSelection && current) {
    if (browser) reading = { id: current.id };
    else if (detail) reading = await readingSummary(ctx, detail, notes.hasLinkedNotes === true);
  }
  await checkCurrent(ctx, id, current, choice, detail);
  return {
    captureId: id,
    version: choice?.version,
    origin: choice?.origin,
    ...views,
    temporary:
      current?.temporary === 1 ||
      photos.some((p) => p.source === "lookup" && views.evidenceIds.includes(p.id)),
    operationId: bottles[0]?.operation ?? undefined,
    bottles: bottles.map((b) => ({ id: b.id, status: b.status, beverageId: b.beverageId })),
    ...notes,
    reading: reading ?? null,
  };
}
// Media can change without advancing the stock revision.
async function checkCurrent(
  ctx: MediaContext,
  id: string,
  current: Awaited<ReturnType<typeof attempt>>,
  choice: Awaited<ReturnType<typeof selected>>,
  detail?: ReadingDetail,
) {
  const [end, latest] = await Promise.all([attempt(ctx, id), selected(ctx, id)]);
  if (
    end?.id !== current?.id ||
    end?.temporary !== current?.temporary ||
    latest?.version !== choice?.version ||
    detail?.current === false
  )
    throw new ChangeError("stale");
}
async function readingSummary(ctx: MediaContext, detail: ReadingDetail, corrected: boolean) {
  const result = detail.result;
  const subjects = result && "subjects" in result ? result.subjects : undefined;
  const catalogue = (subjects?.length ?? 0) > 0 ? await releases(ctx) : undefined;
  const choices =
    result &&
    subjects?.map((s) => {
      const comparison = catalogue && guidance(s, result, catalogue, corrected);
      return {
        name: s.name,
        region: s.regions.find((r) => r.image_index === comparison?.supportingView) ?? s.regions[0],
        askForVintage: comparison?.vintages ? true : undefined,
        alternatives: comparison?.alternatives.map(({ id, name, details }) => ({
          id,
          name,
          vintage: details?.vintage,
          edition: details?.edition,
          designation: details?.designation,
          brand: details?.brand,
        })),
        repeat: comparison?.repeat?.id,
        compare: comparison?.compare && {
          id: comparison.compare.id,
          reason: "Check the label against this possible release before choosing.",
        },
        uncertainties: s.uncertainties,
      };
    });
  return {
    id: detail.readingId,
    inputs: detail.evidenceIds,
    status: detail.failed ? "failed" : result ? "ready" : "pending",
    suggestion: result && !corrected ? labelSuggestion(result) : undefined,
    catalogueComplete: catalogue === undefined ? undefined : catalogue !== null,
    choices,
    warnings: result?.warnings,
  };
}

function availableViews(
  photos: { id: string; batch: string; withdrawn: number }[],
  choice: Awaited<ReturnType<typeof selected>>,
  detail?: ReadingDetail,
) {
  const ids = choice?.ids ?? detail?.evidenceIds;
  if (!ids) {
    const intact =
      photos.length > 0 &&
      photos.length <= MAX_CAPTURE_FILES &&
      photos.every((p) => !p.withdrawn && p.batch === photos[0]?.batch);
    return { evidenceIds: intact ? photos.map((p) => p.id) : [], requiresSelection: !intact };
  }
  const evidenceIds = ids.filter((id) => photos.some((p) => p.id === id && !p.withdrawn));
  return { evidenceIds, requiresSelection: evidenceIds.length !== ids.length };
}

// Matching needs only distinguishing release facts. In particular, avoid
// collecting every bottle ID for each release when answering a single label.
async function releases(ctx: MediaContext) {
  const rows = await ctx.db.all<{ id: string; name: string; details: string | null }>(sql`
 select id,name,details_json details from cellar_beverages where ${inPersonalCellar(ctx.scope, sql`site_id`)} order by id limit ${maximumProgramRows + 1}`);
  if (rows.length > maximumProgramRows) return null;
  return rows.map(({ id, name, details }) => ({
    id,
    name,
    details: details === null ? null : beverageDetails.parse(JSON.parse(details)),
  }));
}
