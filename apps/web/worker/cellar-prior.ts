import { currentViews, latestReading, keptReading } from "./cellar-selection.ts";
import { sql, and, type SQL } from "drizzle-orm";
import type { BoozeDatabase } from "@chikachow/booze-db";
import { z } from "zod";
import { inPersonalCellar, type PersonalCellar } from "./api/auth.ts";
import { maximumActions, removal, type CellarAction } from "../shared/cellar-change.ts";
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
 json_extract(e.value,'$.after.status') status,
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
 select operation,id,type,prior,status from changes where ordinal=1`);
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
): Promise<{ inventory: Inventory; asOf: string }> {
  const prior = await priorDecisions(db, scope, actions);
  const { targets, destinations, beverages, annotations } = references(actions);
  const deleting = actions.flatMap((a) =>
    a.type === "beverage" && a.kind === "update" && "delete" in a.fields ? [a.id] : [],
  );
  if (deleting.length > 0) {
    // The public beverage projection omits void bottles. Every assignment
    // still has a foreign key, as do withdrawn annotation subjects.
    // Unlink a shared note once, regardless of how many targets it loses.
    const links = await db.all<{ note: string | null; assigned: string | null }>(sql`
      select distinct t.annotation_id note, case when exists(
        select 1 from cellar_bottles b where b.site_id=v.site_id and b.beverage_id=v.id
      ) then v.id end assigned from cellar_beverages v
      left join cellar_annotation_targets t on t.site_id=v.site_id and t.beverage_id=v.id
      where ${inPersonalCellar(scope, sql`v.site_id`)}
      and v.id in (select value from json_each(${JSON.stringify(deleting)}))
      limit ${maximumActions + 1}`);
    if (links.length > maximumActions) throw limitError("annotationLinks");
    for (const link of links) {
      if (link.assigned !== null)
        throw new ChangeError(
          "invalid",
          actions.findIndex(
            (a) => a.kind === "update" && a.type === "beverage" && a.id === link.assigned,
          ),
        );
      if (link.note !== null) annotations.push(link.note);
    }
  }
  for (const decision of prior)
    if (typeof decision.before?.locationId === "string")
      destinations.push(decision.before.locationId);
  const purchases = actions.flatMap((a) =>
    a.kind === "update" && a.type === "bottle" && a.fields.purchase !== undefined ? a.ids : [],
  );
  const facts = await cellarReader(db, scope, {
    bottles: targets,
    annotations,
    reservations: targets,
    purchases,
    locations: destinations,
    beverages,
  })([
    "bottles",
    "reservations",
    "locations",
    "beverages",
    "annotations",
    ...(purchases.length > 0 ? ["purchases" as const] : []),
  ]);
  if (facts.revision !== revision) throw new ChangeError("stale");
  const { bottles, locations, reservations } = facts.data;
  if (!bottles || !locations || !reservations) throw new ChangeError("unavailable");
  return {
    asOf: facts.asOf,
    inventory: {
      bottles,
      locations,
      reservations,
      prior,
      annotations: facts.data.annotations ?? [],
      beverages: facts.data.beverages ?? [],
      purchases: facts.data.purchases ?? [],
    },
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
      if (a.type === "beverage") beverages.push(a.id);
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

// A temporary reading can validate the owner's choice, but only kept
// evidence can be cited in the operation that outlives the photos.
export async function mediaGuard(
  db: BoozeDatabase,
  scope: PersonalCellar,
  effects: Effect[],
  captureId?: string,
  version?: string,
): Promise<SQL | undefined> {
  const sources = [];
  const notes = [];
  for (const e of effects) {
    if (e.type === "bottle" && e.readingId !== undefined) {
      if (captureId === undefined) throw new ChangeError("invalid", e.index);
      sources.push({ reading: e.readingId, region: e.region, captureId });
    }
    if (
      e.type === "annotation" &&
      !("detach" in e) &&
      e.before === null &&
      "evidence" in e.after.body &&
      e.after.body.evidence
    ) {
      const link = e.after.body.evidence;
      if (link.region && link.readingId === undefined) throw new ChangeError("invalid", e.index);
      notes.push(link.captureId);
      if (link.readingId !== undefined)
        sources.push({
          reading: link.readingId,
          captureId: link.captureId,
          region: link.region,
          note: true,
        });
    }
  }
  const retainedNotes =
    notes.length === 0
      ? undefined
      : sql`not exists(select 1 from json_each(${JSON.stringify(notes)}) n where not exists(
    select 1 from cellar_evidence p where p.site_id=${scope.siteId} and p.capture_id=n.value and p.source='photo' and p.ready_at is not null and p.withdrawn_at is null))`;
  const upload =
    captureId === undefined ? undefined : availableCapture(scope.siteId, captureId, version);
  if (sources.length === 0) return and(upload, retainedNotes);
  const rows = await db.all<{ id: string }>(sql`select id from cellar_evidence where
    ${inPersonalCellar(scope, sql`site_id`)} and id in (select value from json_each(${JSON.stringify(sources.map((s) => s.reading))})) and ${keptReading}`);
  const kept = new Set(rows.map((r) => r.id));
  for (const e of effects) {
    if (e.type === "bottle" && e.readingId !== undefined && !kept.has(e.readingId)) {
      delete e.readingId;
      delete e.region;
    }
  }
  const links = sources.map((s) => ({ ...s, retain: "note" in s || kept.has(s.reading) }));
  const readings = sql`not exists(
   select 1 from json_each(${JSON.stringify(links)}) link where not exists(
     select 1 from cellar_evidence where site_id=${scope.siteId}
       and source='reading' and id=json_extract(link.value,'$.reading')
       and capture_id=json_extract(link.value,'$.captureId')
       and ready_at is not null and ${latestReading}
       and (not json_extract(link.value,'$.retain') or (${keptReading}))
       and (json_type(link.value,'$.region') is null or exists(
         select 1 from json_each(cellar_evidence.details_json,'$.result.subjects') s,json_each(s.value,'$.regions') r
         where json(r.value)=json_extract(link.value,'$.region')))
    ))`;
  return and(upload, retainedNotes, readings);
}

function availableCapture(site: string, captureId: string, version?: string) {
  if (version !== undefined) return currentViews(site, captureId, version);
  return sql`exists(select 1 from cellar_evidence where site_id=${site} and capture_id=${captureId}
    and source in ('photo','lookup') and ready_at is not null and withdrawn_at is null)`;
}
