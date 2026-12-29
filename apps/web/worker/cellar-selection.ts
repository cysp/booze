import { sql, type SQL } from "drizzle-orm";
import { cellarEvidence as evidence, type BoozeDatabase } from "@chikachow/booze-db";
import {
  MAX_CAPTURE_FILES,
  viewIds,
  selection,
  type versionedSelection,
  type CapturePlan,
  type retain,
  type lookupWindow,
} from "../shared/cellar-capture.ts";
import { additionFingerprint } from "../shared/addition-operation.ts";
import { cellarPermissionGuard, inPersonalCellar, type PersonalCellar } from "./api/auth.ts";
import { ChangeError } from "./cellar-effects.ts";
import { z } from "zod";

export const readingSelection = {
  evidenceIds: viewIds,
  version: z.uuid(),
  predecessor: z.uuid().nullable(),
};

// A temporary edit supersedes the previous version even when its own
// photos later expire. A fresh review of the kept views gets a new token.
export const versionOf = sql`coalesce(json_extract(details_json,'$.resumeVersion'),cellar_evidence.id)`;
const headVersion = sql`coalesce(json_extract(h.details_json,'$.resumeVersion'),h.id)`;
// Order by reservation sequence only after publication has checked the parent.
// A withdrawn head must never bring a superseded selection back to life.
export function head(site: string | SQL, capture: string | SQL): SQL {
  return sql`(select ${headVersion} from cellar_evidence h where h.site_id=${site} and h.capture_id=${capture}
 and (h.source='photo' or (h.source='lookup' and h.withdrawn_at is null)) and h.ordinal=0 and h.ready_at is not null
 and json_type(h.details_json,'$.selection')='object' order by h.sequence desc limit 1)`;
}
function availableInputs(path: string, retained: boolean, history = false) {
  const source = retained ? sql`p.source='photo'` : sql`p.source in ('photo','lookup')`;
  return sql`(select count(*) > 0 and count(*)=json_array_length(cellar_evidence.details_json,${path})
 from cellar_evidence p where p.site_id=cellar_evidence.site_id and p.capture_id=cellar_evidence.capture_id
 and ${source} and p.ready_at is not null ${history ? sql`` : sql`and p.withdrawn_at is null`}
 and p.id in (select value from json_each(cellar_evidence.details_json,${path})))`;
}

// An old lookup may predate explicit retention metadata. A single temporary
// input makes the entire reading temporary, including in a mixed capture.
export const temporaryReading = sql`(json_extract(cellar_evidence.details_json,'$.temporary') is 1
 or exists(select 1 from cellar_evidence l where l.site_id=cellar_evidence.site_id
 and l.capture_id=cellar_evidence.capture_id and l.source='lookup'
 and l.id in (select value from json_each(cellar_evidence.details_json,'$.evidenceIds'))))`;
// Withdrawn originals remain in history. Missing or foreign ones never
// establish a retained reading just because a neighbouring photo survives.
export const keptReading = sql`source='reading' and json_extract(details_json,'$.temporary') is not 1
 and ${availableInputs("$.evidenceIds", true, true)}`;
export const intactReadingInputs = availableInputs("$.evidenceIds", false);
export const knownReadingInputs = availableInputs("$.evidenceIds", false, true);
export const selectionIntact = availableInputs("$.selection.ids", false);
// A reused view can carry a receipt for a different, never-kept selection.
// Preserve the upload receipt privately, project only deliberate Keep decisions.
export const keptSelection = sql`case
 when json_type(details_json,'$.keptReading') is not null then
 json_set(json_extract(details_json,'$.selection'),'$.readingId',json_extract(details_json,'$.keptReading'))
 when json_extract(details_json,'$.temporary') is not 1 then json_extract(details_json,'$.selection') end`;

// Sequence retires old attempts even when the newest is withdrawn. A region's
// image index is meaningful only for the exact order in the published selection.
function currentReading(retained: boolean): SQL {
  const version = sql`json_extract(cellar_evidence.details_json,'$.version')`;
  return sql`cellar_evidence.withdrawn_at is null and not exists(select 1 from cellar_evidence newer
 where newer.site_id=cellar_evidence.site_id and newer.capture_id=cellar_evidence.capture_id
 and newer.sequence>cellar_evidence.sequence and (newer.source='reading'
 or (newer.source in ('photo','lookup') and newer.ready_at is not null)))
 and ${version} is ${head(sql`cellar_evidence.site_id`, sql`cellar_evidence.capture_id`)}
 and (${version} is null or exists(select 1 from cellar_evidence h
 where h.site_id=cellar_evidence.site_id and h.capture_id=cellar_evidence.capture_id and ${headVersion}=${version}
 and json_extract(h.details_json,'$.selection.ids')=json_extract(cellar_evidence.details_json,'$.evidenceIds')))
 and ${availableInputs("$.evidenceIds", retained)}`;
}

export const latestReading = currentReading(false);
export const retainedReading = sql`${currentReading(true)} and not ${temporaryReading}`;

// A pending kept reading may still finish for its exact original views.
// It cannot become current again or pre-empt a later reading.
const pinned = sql`exists(select 1 from cellar_evidence h
 where h.site_id=cellar_evidence.site_id and h.capture_id=cellar_evidence.capture_id
 and h.source='photo' and h.withdrawn_at is null and h.ready_at is not null
 and json_extract(h.details_json,'$.keptReading')=cellar_evidence.id
 and json_extract(h.details_json,'$.selection.ids')=json_extract(cellar_evidence.details_json,'$.evidenceIds'))`;
export const authorisedReading = sql`((${latestReading}) or (${pinned} and ${availableInputs("$.evidenceIds", true)}))`;

// A historical choice can cite an explicit reading or the first photo of
// one intact upload. Neither can serve as the parent of a managed upload.
export function currentViews(site: string, capture: string | SQL, version: string | SQL): SQL {
  const managed = head(site, capture);
  return sql`exists(select 1 from cellar_evidence where site_id=${site} and capture_id=${capture} and ${versionOf}=${version}
 and case when ${managed} is not null then ${versionOf}=${managed}
 and ${selectionIntact}
 when source='reading' then ${retainedReading}
 else source='photo' and ordinal=0 and ready_at is not null and not exists(
 select 1 from cellar_evidence p where p.site_id=cellar_evidence.site_id and p.capture_id=cellar_evidence.capture_id
 and p.source='photo' and p.ready_at is not null and (p.withdrawn_at is not null or p.request_fingerprint is not cellar_evidence.request_fingerprint)) end)`;
}

// Uploads and explicit readings share a request ID namespace. A request
// that joined an existing reading already has a receipt outside the evidence row.
export function noReadingJoin(siteId: string, fingerprint: string): SQL {
  return sql`not exists(select 1 from cellar_reading_joins where site_id=${siteId} and request_fingerprint=${fingerprint})`;
}

export function exactSelection(site: string, capture: string, version: string, ids: string[]): SQL {
  return sql`${head(site, capture)}=${version} and exists(
    select 1 from cellar_evidence where site_id=${site} and capture_id=${capture}
    and ${versionOf}=${version} and json_extract(details_json,'$.selection.ids')=${JSON.stringify(ids)}
    and ${selectionIntact})`;
}

type Context = { db: BoozeDatabase; scope: PersonalCellar };
export async function selected(
  { db, scope }: Context,
  captureId: string,
  requireIntact = false,
): Promise<z.infer<typeof versionedSelection> | undefined> {
  const [row] = await db.all<{
    id: string;
    selection: string;
  }>(sql`select ${versionOf} id,json_extract(details_json,'$.selection') selection from cellar_evidence where
 ${inPersonalCellar(scope, sql`site_id`)} and capture_id=${captureId} and ${versionOf}=${head(scope.siteId, captureId)}
 ${requireIntact ? sql`and ${selectionIntact}` : sql``}`);
  return row ? { version: row.id, ...selection.parse(JSON.parse(row.selection)) } : undefined;
}
export function nextSequence(site: string, capture: string): SQL {
  return sql`(select coalesce(max(sequence),0)+1 from cellar_evidence where site_id=${site} and capture_id=${capture})`;
}
// Reject stale, incomplete or overfull appends before reservation. The
// publication guard still checks the version and each prior view atomically.
export async function previousViews(
  ctx: Context,
  parent: string,
  plan: CapturePlan,
  count: number,
): Promise<string[]> {
  const reuse = plan.append || plan.replaceId !== undefined;
  const prior = await selected(ctx, parent, reuse);
  if ((prior?.version ?? null) !== plan.version || (reuse && !prior))
    throw new ChangeError("stale");
  const previous = reuse && prior ? prior.ids : [];
  if (plan.replaceId !== undefined) {
    if (plan.append || count !== 1 || !previous.includes(plan.replaceId))
      throw new ChangeError("invalid");
  } else if (previous.length + count > MAX_CAPTURE_FILES) throw new ChangeError("invalid");
  return previous;
}

// Pin only the selected attempt. Mark older lookups before promoting any
// originals, including attempts created before the temporary flag existed.
export function pinViews(
  { db, scope }: Context,
  { captureId, version, evidenceIds, readingId }: z.infer<typeof retain>,
): Parameters<BoozeDatabase["batch"]>[0][number][] {
  const target = sql`site_id=${scope.siteId} and capture_id=${captureId}`;
  return [
    db
      .update(evidence)
      .set({ detailsJson: sql`json_set(details_json,'$.temporary',id is not ${readingId})` })
      .where(sql`${target} and source='reading' and (id=${readingId} or ${temporaryReading})`),
    db
      .update(evidence)
      .set({
        source: "photo",
        detailsJson: sql`case when ${versionOf}=${version}
          then json_set(details_json,'$.keptReading',${readingId})
          when source='lookup' then json_set(details_json,'$.temporary',1) else details_json end`,
      })
      .where(
        sql`${target} and id in (select value from json_each(${JSON.stringify(evidenceIds)}))`,
      ),
  ];
}

export async function publishSelection(
  ctx: Context,
  {
    plan,
    origin,
    capture,
    previous,
    ids,
    fingerprint,
    window,
  }: {
    plan: CapturePlan;
    origin: "browser" | "codex";
    capture: string;
    previous: string[];
    ids: string[];
    fingerprint: string;
    window: ReturnType<typeof lookupWindow> | undefined;
  },
): Promise<void> {
  const valid = window
    ? sql`unixepoch('subsec')*1000 between ${window.earliest} and ${window.latest}`
    : sql`1`;
  const { db, scope } = ctx;
  const { siteId, userId: ownerId } = scope;
  const version = ids[0];
  if (version === undefined) throw new ChangeError("invalid");
  const active =
    plan.replaceId === undefined
      ? [...previous, ...ids]
      : previous.map((id) => (id === plan.replaceId ? version : id));
  const readingId = plan.mode === "skip" ? null : crypto.randomUUID();
  const value = selection.parse({ ids: active, readingId, origin });
  const expected = sql`${head(siteId, capture)} is ${plan.version} and ${valid}
 and (select count(*) from cellar_evidence p where p.site_id=${siteId} and p.capture_id=${capture}
 and p.withdrawn_at is null and ((p.request_fingerprint=${fingerprint} and p.ready_at is null)
 or (p.ready_at is not null and p.id in (select value from json_each(${JSON.stringify(previous)})))))=${previous.length + ids.length}`;
  // D1 evaluates the precondition once before any row becomes visible.
  const guard = cellarPermissionGuard(db, scope, expected);
  const batch: Parameters<BoozeDatabase["batch"]>[0][number][] = [];
  if (window && plan.version !== null) {
    // A resumed kept set must reject stale appends, Keep and stock writes
    // that were prepared before the temporary edit.
    batch.push(
      db
        .update(evidence)
        .set({ detailsJson: sql`json_set(details_json,'$.resumeVersion',${crypto.randomUUID()})` })
        .where(
          sql`site_id=${siteId} and capture_id=${capture} and source='photo' and ${versionOf}=${plan.version}`,
        ),
    );
  }
  const details = sql`json_set(details_json,'$.selection',json(${JSON.stringify(value)}))`;
  const published = window
    ? sql`json_set(${details},'$.temporary',1)`
    : sql`json_set(${details},'$.keptReading',${readingId})`;
  batch.push(
    db
      .update(evidence)
      .set({
        readyAt: sql`CURRENT_TIMESTAMP`,
        uploadId: null,
        detailsJson: sql`case when ordinal=0 then ${published} else details_json end`,
      })
      .where(
        sql`site_id=${siteId} and request_fingerprint=${fingerprint} and ready_at is null and withdrawn_at is null`,
      ),
  );
  if (!window && previous.length > 0) {
    batch.push(...pinViews(ctx, { captureId: capture, version, evidenceIds: active, readingId }));
  }
  batch.push(
    db
      .update(evidence)
      .set({ withdrawnAt: sql`CURRENT_TIMESTAMP` })
      .where(overtaken(siteId, capture)),
  );
  if (readingId !== null) {
    batch.push(
      db.insert(evidence).values({
        id: readingId,
        siteId,
        captureId: capture,
        ordinal: 0,
        source: "reading",
        sequence: nextSequence(siteId, capture),
        requestFingerprint: await additionFingerprint(["reading", fingerprint]),
        detailsJson: JSON.stringify({ ownerId, version, evidenceIds: active, temporary: !!window }),
      }),
    );
  }
  await db.batch([guard, ...batch]);
}
function overtaken(site: string, capture: string): SQL {
  return sql`site_id=${site} and capture_id=${capture} and source='reading'
 and ready_at is null and withdrawn_at is null and json_extract(details_json,'$.failed') is null and not ${pinned}`;
}
