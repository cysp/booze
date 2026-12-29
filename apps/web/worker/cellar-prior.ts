import { versionOf, currentViews, latestReading, keptReading } from "./cellar-selection.ts";
import { sql, and, type SQL } from "drizzle-orm";
import type { BoozeDatabase } from "@chikachow/booze-db";
import { z } from "zod";
import { inPersonalCellar, type PersonalCellar } from "./api/auth.ts";
import { maximumActions, removal, type CellarAction } from "../shared/cellar-change.ts";
import { dataset, type Dataset } from "../shared/cellar.ts";
import { cellarReader } from "./cellar-reader.ts";
import {
  subjectsOf,
  ChangeError,
  limitError,
  type Inventory,
  type Effect,
  type Prior,
} from "./cellar-effects.ts";

const placement = z
  .object({
    status: z.enum(["inStock", "consumed", "removed", "void"]),
    removal: removal.partial().nullable().optional(),
    locationId: z.string().nullable(),
    position: z.string().nullable(),
    reservedFor: z.string().nullable(),
  })
  .nullable();
// A decision stays current through unrelated edits. Repeating a removal after
// restoration must not make the earlier removal a valid correction target again.
async function priorDecisions(
  db: BoozeDatabase,
  scope: PersonalCellar,
  actions: CellarAction[],
): Promise<Prior[]> {
  const originals: string[] = [];
  const ids = actions.flatMap((a) => {
    if (a.kind === "create" || a.type === "location" || a.type === "beverage") return [];
    if (a.type === "bottle") {
      if (a.fields.void?.corrects !== undefined) originals.push(...a.ids);
      else if (!a.fields.restore && a.fields.editRemoval?.corrects === undefined) return [];
    }
    return a.type === "bottle" ? a.ids : [a.id];
  });
  if (ids.length === 0) return [];
  const rows = await db.all<{
    id: string;
    operation: string;
    prior: string | null;
    status: string;
    type: string;
  }>(sql`
 with changes as (
 select o.id operation,json_extract(e.value,'$.type') type,json_extract(e.value,'$.id') id,json_extract(e.value,'$.before') prior,
 json_extract(e.value,'$.after.status') status,o.revision,e.value->>'$.void.corrects' registration,
 row_number() over (partition by json_extract(e.value,'$.type'),json_extract(e.value,'$.id') order by o.revision desc) ordinal
 from cellar_operations o,json_each(o.effects_json) e
 left join cellar_bottles b on b.site_id=o.site_id and b.id=e.value->>'id'
 where ${inPersonalCellar(scope, sql`o.site_id`)}
 and e.value->>'type' in ('bottle','annotation')
 and e.value->>'id' in (select value from json_each(${JSON.stringify(ids)}))
 and case
   when e.value->>'type'='annotation' then 1
   when b.id in (select value from json_each(${JSON.stringify(originals)})) then json_type(e.value,'$.before')='null'
   when b.status='void' then e.value->>'$.after.status'='void' and e.value->>'$.before.status' is not 'void'
   else e.value->>'$.after.status' in ('consumed','removed')
     and (json_type(e.value,'$.before')='null' or e.value->>'$.before.status'='inStock')
 end)
 select operation,id,type,status,
 -- Older voids pinned the original registration. For an initially past
 -- bottle only that effect held the departure, not the void's before-state.
 case when registration is not null and status='void'
   and prior->>'status' in ('consumed','removed') and json_type(prior,'$.removal') is null
 then (
   select case when count(*)=1 and json_type(e.value,'$.before')='null'
     and e.value->>'$.after.status'=c.prior->>'status'
     and ((c.prior->>'status'='consumed' and e.value->>'$.removal.outcome'='consumed')
       or (c.prior->>'status'='removed' and e.value->>'$.removal.outcome' in ('gift','sale','loss','breakage')))
     then json_set(c.prior,'$.removal',e.value->'removal') else c.prior end
   from cellar_operations o,json_each(o.effects_json) e
   where o.site_id=${scope.siteId} and o.id=c.registration and o.revision<c.revision
     and e.value->>'type'='bottle' and e.value->>'id'=c.id
 ) else prior end prior from changes c where ordinal=1`);
  return rows.map((r) => ({
    id: r.id,
    operation: r.operation,
    type: r.type,
    before: placement.parse(r.type !== "bottle" || r.prior === null ? null : JSON.parse(r.prior)),
    status: r.status,
  }));
}

export async function changeFacts(
  db: BoozeDatabase,
  scope: PersonalCellar,
  actions: CellarAction[],
  revision: string | null,
): Promise<Inventory> {
  const prior = await priorDecisions(db, scope, actions);
  const { targets, destinations, beverages, annotations } = references(actions);
  const sources = actions.flatMap((a) => {
    if (a.type !== "beverage" || a.kind !== "update") return [];
    if ("ids" in a) return a.ids;
    return "delete" in a.fields ? [a.id] : [];
  });
  if (sources.length > 0) {
    const merging = actions.some((a) => a.type === "beverage" && "ids" in a);
    const ids = JSON.stringify(sources);
    // Include void assignments and withdrawn annotations. Each shared
    // annotation is rewritten once, preserving its complete target order.
    const links = await db.all<{ kind: string; id: string }>(sql`
      select 'bottle' kind,b.id from cellar_bottles b where ${inPersonalCellar(scope, sql`b.site_id`)}
      and b.beverage_id in (select value from json_each(${ids}))
      union all
      select distinct 'annotation',t.annotation_id from cellar_annotation_targets t
      where ${inPersonalCellar(scope, sql`t.site_id`)}
      and t.beverage_id in (select value from json_each(${ids}))
      limit ${merging ? maximumActions + 1 : 1}`);
    if (!merging && links.length > 0) throw new ChangeError("invalid");
    if (links.length + sources.length > maximumActions) throw limitError("mutations");
    for (const link of links) (link.kind === "bottle" ? targets : annotations).push(link.id);
  }
  for (const decision of prior)
    if (typeof decision.before?.locationId === "string")
      destinations.push(decision.before.locationId);
  const purchases = actions.flatMap((a) =>
    a.kind === "update" && a.type === "bottle" && a.fields.purchase !== undefined ? a.ids : [],
  );
  const restrictions: Partial<Record<Dataset, string[]>> = {
    bottles: targets,
    annotations,
    reservations: targets,
    purchases,
    locations: destinations,
    beverages,
  };
  const names = dataset.options.filter((name) => (restrictions[name]?.length ?? 0) > 0);
  const facts = await cellarReader(db, scope, restrictions)(names);
  if (facts.revision !== revision) throw new ChangeError("stale");
  return {
    bottles: facts.data.bottles ?? [],
    locations: facts.data.locations ?? [],
    reservations: facts.data.reservations ?? [],
    prior,
    annotations: facts.data.annotations ?? [],
    beverages: facts.data.beverages ?? [],
    purchases: facts.data.purchases ?? [],
  };
}

function references(actions: CellarAction[]) {
  const annotations: string[] = [];
  const targets: string[] = [];
  const destinations: string[] = [];
  const beverages: string[] = [];
  for (const a of actions) {
    if (a.kind === "update") {
      if (a.type === "bottle") targets.push(...a.ids);
      if (a.type === "beverage") {
        if ("ids" in a) beverages.push(...a.ids, a.fields.mergeInto);
        else beverages.push(a.id);
      }
      if (a.type === "location") destinations.push(a.id);
    }
    if (a.type === "note" || a.type === "observation" || a.type === "assessment") {
      if (a.kind === "update") {
        annotations.push(a.id);
        continue;
      }
      for (const subject of subjectsOf(a)) {
        if (typeof subject.id === "string")
          ({ bottle: targets, location: destinations, beverage: beverages })[subject.type].push(
            subject.id,
          );
      }
    }
    if (a.type === "bottle") {
      if (typeof a.fields.locationId === "string") destinations.push(a.fields.locationId);
      if (typeof a.fields.beverageId === "string") beverages.push(a.fields.beverageId);
    }
  }
  return { targets, destinations, beverages, annotations };
}

type Citation = { index: number; captureId: string; selectionVersion: string };

// Resolve a checked version to retained originals while the commit guard still
// checks currency atomically. Empty IDs deliberately prevent a temporary view
// from acquiring unrelated photos added to this capture in the future.
async function linkOriginals(
  db: BoozeDatabase,
  scope: PersonalCellar,
  effects: Effect[],
  selections: Citation[],
) {
  if (selections.length === 0) return;
  const rows = await db.all<{ idx: number; ids: string }>(sql`
    select v.value->>'index' idx, (
      select json_group_array(p.id order by view.key)
      from json_each(coalesce(
        json_extract(cellar_evidence.details_json,'$.selection.ids'),
        json_extract(cellar_evidence.details_json,'$.evidenceIds'),
        (select json_group_array(u.id order by u.ordinal) from cellar_evidence u
         where u.site_id=cellar_evidence.site_id and u.request_fingerprint=cellar_evidence.request_fingerprint)
      )) view left join cellar_evidence p
        on p.site_id=cellar_evidence.site_id and p.capture_id=cellar_evidence.capture_id
        and p.id=view.value and p.source='photo' and p.ready_at is not null and p.withdrawn_at is null
      ) ids
    from json_each(${JSON.stringify(selections)}) v join cellar_evidence
      on capture_id=v.value->>'captureId' and ${versionOf}=v.value->>'selectionVersion'
    where ${inPersonalCellar(scope, sql`site_id`)}
      and ${currentViews(scope.siteId, sql`v.value->>'captureId'`, sql`v.value->>'selectionVersion'`)}`);
  const views = new Map(
    rows.map((row) => [row.idx, z.array(z.uuid().nullable()).parse(JSON.parse(row.ids))]),
  );
  for (const e of effects) {
    if (e.type !== "bottle" || e.captureId === undefined) continue;
    const ids = views.get(e.index);
    if (!ids) throw new ChangeError("stale", e.index);
    // Keep temporary slots until after the one-based image index is resolved.
    const image = e.region?.image_index;
    const cited = image === undefined ? ids : ids.slice(image - 1, image);
    e.evidenceIds = cited.filter((id) => id !== null);
  }
}

const matchesReading = sql`source='reading' and cellar_evidence.id=json_extract(link.value,'$.reading')
       and capture_id=json_extract(link.value,'$.captureId')
       and ready_at is not null and ${latestReading}
       and (json_type(link.value,'$.region') is null or exists(
         select 1 from json_each(cellar_evidence.details_json,'$.result.subjects') s,json_each(s.value,'$.regions') r
         where json(r.value)=json_extract(link.value,'$.region')))
`;

function mediaLinks(effects: Effect[]) {
  const sources = [];
  const notes = [];
  for (const e of effects) {
    if (e.type === "bottle" && e.readingId !== undefined) {
      if (e.captureId === undefined) throw new ChangeError("invalid", e.index);
      sources.push({
        index: e.index,
        reading: e.readingId,
        region: e.region,
        captureId: e.captureId,
      });
    }
    if (
      e.type === "annotation" &&
      !("indirect" in e) &&
      e.before === null &&
      "evidence" in e.after.body &&
      e.after.body.evidence
    ) {
      const link = e.after.body.evidence;
      if (link.region && link.readingId === undefined) throw new ChangeError("invalid", e.index);
      notes.push({ index: e.index, captureId: link.captureId });
      if (link.readingId !== undefined)
        sources.push({
          index: e.index,
          reading: link.readingId,
          captureId: link.captureId,
          region: link.region,
          note: true,
        });
    }
  }
  return { sources, notes };
}

async function retainedNoteGuard(
  db: BoozeDatabase,
  scope: PersonalCellar,
  notes: ReturnType<typeof mediaLinks>["notes"],
) {
  const missing = sql`select n.value->>'index' idx from json_each(${JSON.stringify(notes)}) n where not exists(
    select 1 from cellar_evidence p where p.site_id=${scope.siteId} and p.capture_id=n.value->>'captureId'
    and p.source='photo' and p.ready_at is not null and p.withdrawn_at is null)`;
  const [invalid] = await db.all<{ idx: number }>(missing);
  if (invalid) throw new ChangeError("stale", invalid.idx);
  return sql`not exists(${missing})`;
}

// A temporary reading can validate the owner's choice, but only kept
// evidence can be cited in the operation that outlives the photos.
export async function mediaGuard(
  db: BoozeDatabase,
  scope: PersonalCellar,
  effects: Effect[],
  captureId?: string,
  version?: string,
  selections: Citation[] = [],
): Promise<SQL | undefined> {
  await linkOriginals(db, scope, effects, selections);
  const { sources, notes } = mediaLinks(effects);
  const retainedNotes = notes.length === 0 ? undefined : await retainedNoteGuard(db, scope, notes);
  const upload = selectionGuard(scope.siteId, selections, captureId, version);
  if (sources.length === 0) return and(upload, retainedNotes);
  const rows = await db.all<{ idx: number; id: string; retained: number }>(sql`
    select link.value->>'index' idx,cellar_evidence.id,(${keptReading}) retained
    from json_each(${JSON.stringify(sources)}) link join cellar_evidence
      on ${inPersonalCellar(scope, sql`site_id`)} and ${matchesReading}`);
  for (const source of sources) {
    if (
      !rows.some((row) => row.idx === source.index && (!("note" in source) || row.retained === 1))
    )
      throw new ChangeError("stale", source.index);
  }
  const kept = new Set(rows.filter((r) => r.retained === 1).map((r) => r.id));
  for (const e of effects) {
    if (e.type === "bottle" && e.readingId !== undefined && !kept.has(e.readingId)) {
      delete e.readingId;
      delete e.region;
    }
  }
  const links = sources.map((s) => ({ ...s, retain: "note" in s || kept.has(s.reading) }));
  const readings = sql`not exists(
   select 1 from json_each(${JSON.stringify(links)}) link where not exists(
     select 1 from cellar_evidence where site_id=${scope.siteId} and ${matchesReading}
       and (not json_extract(link.value,'$.retain') or (${keptReading}))))`;
  return and(upload, retainedNotes, readings);
}

function availableCapture(site: string, captureId: string, version?: string) {
  if (version !== undefined) return currentViews(site, captureId, version);
  return sql`exists(select 1 from cellar_evidence where site_id=${site} and capture_id=${captureId}
    and source in ('photo','lookup') and ready_at is not null and withdrawn_at is null)`;
}

function selectionGuard(
  site: string,
  selections: Citation[],
  captureId?: string,
  version?: string,
) {
  return selections.length > 0
    ? sql`not exists(select 1 from json_each(${JSON.stringify(selections)}) v
    where not ${currentViews(site, sql`v.value->>'captureId'`, sql`v.value->>'selectionVersion'`)})`
    : captureId === undefined
      ? undefined
      : availableCapture(site, captureId, version);
}
