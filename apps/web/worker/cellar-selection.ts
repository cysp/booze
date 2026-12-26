import { sql, type SQL } from "drizzle-orm";
import { cellarEvidence as evidence, type BoozeDatabase } from "@chikachow/booze-db";
import {
  MAX_CAPTURE_FILES,
  selection,
  type CapturePlan,
  type lookupWindow,
} from "../shared/cellar-capture.ts";
import { additionFingerprint } from "../shared/addition-operation.ts";
import { cellarPermissionGuard, inPersonalCellar, type PersonalCellar } from "./api/auth.ts";
import { ChangeError } from "./cellar-effects.ts";
import { z } from "zod";

// The first photo of a published batch is the immutable selection version.
// Order by reservation sequence only after publication has checked the parent.
// A withdrawn head must never bring a superseded selection back to life.
export function head(site: string | SQL, capture: string | SQL): SQL {
  return sql`(select h.id from cellar_evidence h where h.site_id=${site} and h.capture_id=${capture}
 and h.source in ('photo','lookup') and h.ordinal=0 and h.ready_at is not null
 and json_type(h.details_json,'$.selection')='object' order by h.sequence desc limit 1)`;
}
function availableInputs(path: string, retained: boolean) {
  const source = retained ? sql`p.source='photo'` : sql`p.source in ('photo','lookup')`;
  return sql`(select count(*) > 0 and count(*)=json_array_length(cellar_evidence.details_json,${path})
 from cellar_evidence p where p.site_id=cellar_evidence.site_id and p.capture_id=cellar_evidence.capture_id
 and ${source} and p.ready_at is not null and p.withdrawn_at is null
 and p.id in (select value from json_each(cellar_evidence.details_json,${path})))`;
}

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
 where h.site_id=cellar_evidence.site_id and h.id=${version}
 and json_extract(h.details_json,'$.selection.ids')=json_extract(cellar_evidence.details_json,'$.evidenceIds')))
 and ${availableInputs("$.evidenceIds", retained)}`;
}

export const latestReading = currentReading(false);
export const retainedReading = currentReading(true);

// A historical choice can cite an explicit reading or the first photo of
// one intact upload. Neither can serve as the parent of a managed upload.
export function currentViews(site: string, capture: string, version: string): SQL {
  const managed = head(site, capture);
  return sql`exists(select 1 from cellar_evidence where site_id=${site} and capture_id=${capture} and id=${version}
 and case when ${managed} is not null then id=${managed}
 and ${availableInputs("$.selection.ids", true)}
 when source='reading' then ${retainedReading}
 else source='photo' and ordinal=0 and ready_at is not null and not exists(
 select 1 from cellar_evidence p where p.site_id=cellar_evidence.site_id and p.capture_id=cellar_evidence.capture_id
 and p.source='photo' and p.ready_at is not null and (p.withdrawn_at is not null or p.request_fingerprint is not cellar_evidence.request_fingerprint)) end)`;
}

type Context = { db: BoozeDatabase; scope: PersonalCellar };
export async function selected(
  { db, scope }: Context,
  captureId: string,
  requireIntact = false,
): Promise<({ version: string } & z.infer<typeof selection>) | undefined> {
  const [row] = await db.all<{
    id: string;
    selection: string;
  }>(sql`select id,json_extract(details_json,'$.selection') selection from cellar_evidence where
 ${inPersonalCellar(scope, sql`site_id`)} and id=${head(scope.siteId, captureId)}
 ${requireIntact ? sql`and ${availableInputs("$.selection.ids", false)}` : sql``}`);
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
  const prior = await selected(ctx, parent, plan.append);
  if ((prior?.version ?? null) !== plan.version || (plan.append && !prior))
    throw new ChangeError("stale");
  const previous = plan.append && prior ? prior.ids : [];
  if (previous.length + count > MAX_CAPTURE_FILES) throw new ChangeError("invalid");
  return previous;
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
  const active = [...previous, ...ids];
  const version = ids[0];
  if (version === undefined || active.length > MAX_CAPTURE_FILES) throw new ChangeError("invalid");
  const readingId = plan.mode === "keep" ? null : crypto.randomUUID();
  const value = selection.parse({ ids: active, readingId, origin });
  const expected = sql`${head(siteId, capture)} is ${plan.version} and ${valid}
 and (select count(*) from cellar_evidence p where p.site_id=${siteId} and p.capture_id=${capture}
 and p.withdrawn_at is null and ((p.request_fingerprint=${fingerprint} and p.ready_at is null)
 or (p.ready_at is not null and p.id in (select value from json_each(${JSON.stringify(previous)})))))=${active.length}`;
  // D1 evaluates the precondition once before any row becomes visible.
  const guard = cellarPermissionGuard(db, scope, expected);
  const publish = db
    .update(evidence)
    .set({
      readyAt: sql`CURRENT_TIMESTAMP`,
      uploadId: null,
      detailsJson: sql`case when ordinal=0 then json_set(details_json,'$.selection',json(${JSON.stringify(value)})) else details_json end`,
    })
    .where(
      sql`site_id=${siteId} and request_fingerprint=${fingerprint} and ready_at is null and withdrawn_at is null`,
    );
  // Otherwise an overtaken job would remain pending forever and block recovery.
  const retire = db
    .update(evidence)
    .set({ withdrawnAt: sql`CURRENT_TIMESTAMP` })
    .where(overtaken(siteId, capture));
  if (readingId === null) {
    await db.batch([guard, publish, retire]);
    return;
  }
  await db.batch([
    guard,
    publish,
    retire,
    db.insert(evidence).values({
      id: readingId,
      siteId,
      captureId: capture,
      ordinal: 0,
      source: "reading",
      sequence: nextSequence(siteId, capture),
      requestFingerprint: await additionFingerprint(["reading", fingerprint]),
      detailsJson: JSON.stringify({ ownerId, version, evidenceIds: active }),
    }),
  ]);
}
export const managedIntent = {
  version: z.uuid().optional(),
  predecessor: z.uuid().nullable().optional(),
};

export function overtaken(site: string, capture: string): SQL {
  return sql`site_id=${site} and capture_id=${capture} and source='reading'
 and ready_at is null and withdrawn_at is null and json_extract(details_json,'$.failed') is null`;
}
