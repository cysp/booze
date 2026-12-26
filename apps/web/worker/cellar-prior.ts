import { reviewSources } from "../shared/cellar-facts.ts";
import { currentViews, head, latestReading } from "./cellar-selection.ts";
import { sql, and, type SQL } from "drizzle-orm";
import type { BoozeDatabase } from "@chikachow/booze-db";
import { z } from "zod";
import { inPersonalCellar, type PersonalCellar } from "./api/auth.ts";
import type { CellarAction } from "../shared/cellar-change.ts";
import { cellarReader } from "./cellar-reader.ts";
import {
  subjectsOf,
  ChangeError,
  maximumActions,
  type Inventory,
  type Effect,
  type Prior,
} from "./cellar-effects.ts";

const placement = z
  .object({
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
  const ids = actions.flatMap((a) => {
    if (a.kind === "create" || a.type === "location" || a.type === "beverage") return [];
    if (a.type === "bottle" && !a.fields.restore && !a.fields.void) return [];
    return [a.id];
  });
  if (ids.length === 0) return [];
  const rows = await db.all<{
    id: string;
    operation: string;
    prior: string | null;
    status: string;
    marked: number;
    type: string;
  }>(sql`
 with changes as (
 select o.id operation,json_extract(e.value,'$.type') type,json_extract(e.value,'$.id') id,json_extract(e.value,'$.before') prior,
 json_extract(e.value,'$.after.status') status,
 row_number() over (partition by json_extract(e.value,'$.type'),json_extract(e.value,'$.id') order by o.revision desc) ordinal
 from cellar_operations o,json_each(o.effects_json) e
 where ${inPersonalCellar(scope, sql`o.site_id`)}
 and json_extract(e.value,'$.type') in ('bottle','annotation')
 and json_extract(e.value,'$.id') in (select value from json_each(${JSON.stringify(ids)}))
 and (json_extract(e.value,'$.type')='annotation' or json_type(e.value,'$.before')='null' or json_extract(e.value,'$.before.status') is not json_extract(e.value,'$.after.status')))
 select operation,id,type,prior,status,exists(select 1 from cellar_annotation_targets t join cellar_annotations a
 on t.site_id=a.site_id and t.annotation_id=a.id
 where a.site_id=${scope.siteId} and t.bottle_id=changes.id and a.withdrawn_at is null) marked from changes where ordinal=1`);
  return rows.map((r) => ({
    id: r.id,
    operation: r.operation,
    type: r.type,
    before: placement.parse(r.type !== "bottle" || r.prior === null ? null : JSON.parse(r.prior)),
    status: r.status,
    marked: Boolean(r.marked),
  }));
}

export async function changeFacts(
  db: BoozeDatabase,
  scope: PersonalCellar,
  actions: CellarAction[],
  revision: string,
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
    if (links.length > maximumActions) throw new ChangeError("limit");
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
  const facts = await cellarReader(db, scope, {
    bottles: targets,
    annotations,
    reservations: targets,
    purchases: targets,
    locations: destinations,
    beverages,
  })(["bottles", "reservations", "purchases", "locations", "beverages", "annotations"]);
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
      if (a.type === "bottle") targets.push(a.id);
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

// Photos and recognition change independently of the stock revision. Use the
// same conditions at review and inside the final atomic write.
export function mediaGuard(
  scope: PersonalCellar,
  effects: Effect[],
  captureId?: string,
  views?: { captureId: string; version: string },
  legacy?: CellarAction[],
): SQL | undefined {
  const sources = [];
  const notes = [];
  for (const e of effects) {
    if (e.type === "bottle" && e.readingId !== undefined)
      sources.push({
        reading: e.readingId,
        bottle: e.before === null ? null : e.id,
        region: e.region,
      });
    if (
      e.type === "annotation" &&
      !("detach" in e) &&
      e.before === null &&
      "evidence" in e.after.body &&
      e.after.body.evidence
    ) {
      const link = e.after.body.evidence;
      if (link.region && link.readingId === undefined) throw new ChangeError("invalid");
      notes.push(link.captureId);
      if ("review" in e.after.body)
        sources.push(
          ...reviewSources(e.after.body.review?.proposal).map((source) => ({
            reading: source.readingId,
            note: link.captureId,
            region: source.region,
          })),
        );
      if (link.readingId !== undefined)
        sources.push({ reading: link.readingId, note: link.captureId, region: link.region });
    }
  }
  const retainedNotes =
    notes.length === 0
      ? undefined
      : sql`not exists(select 1 from json_each(${JSON.stringify(notes)}) n where not exists(
    select 1 from cellar_evidence p where p.site_id=${scope.siteId} and p.capture_id=n.value and p.source='photo' and p.ready_at is not null and p.withdrawn_at is null))`;
  const upload =
    captureId === undefined
      ? undefined
      : sql`exists(select 1 from cellar_evidence where ${inPersonalCellar(scope, sql`site_id`)} and capture_id=${captureId} and source='photo' and ready_at is not null and withdrawn_at is null)`;
  const readings =
    sources.length === 0
      ? undefined
      : sql`not exists(
   select 1 from json_each(${JSON.stringify(sources)}) link where not exists(
     select 1 from cellar_evidence where ${inPersonalCellar(scope, sql`cellar_evidence.site_id`)}
       and source='reading' and id=json_extract(link.value,'$.reading')
       and ready_at is not null and withdrawn_at is null and ${latestReading}
       and (json_type(link.value,'$.region') is null or exists(
         select 1 from json_each(cellar_evidence.details_json,'$.result.subjects') s,json_each(s.value,'$.regions') r
         where json(r.value)=json_extract(link.value,'$.region')))
       and case when json_type(link.value,'$.note') is not null then capture_id=json_extract(link.value,'$.note')
       when json_extract(link.value,'$.bottle') is null then capture_id=${captureId ?? null}
       else exists(select 1 from cellar_operations o,json_each(o.effects_json) e
         where o.site_id=cellar_evidence.site_id and o.capture_id=cellar_evidence.capture_id
           and json_extract(e.value,'$.captureId')=o.capture_id and json_extract(e.value,'$.id')=json_extract(link.value,'$.bottle')) end
    ))`;
  const selection = views && currentViews(scope.siteId, views.captureId, views.version);
  return and(
    upload,
    readings,
    retainedNotes,
    selection,
    legacyGuard(scope.siteId, legacy, captureId, notes),
  );
}

// Old HTTP tabs submitted capture edits as ordinary actions. They know
// neither the current selection nor the saved review. Explicit Stock
// corrections and guided edits have their own target semantics.
function legacyGuard(
  site: string,
  actions: CellarAction[] | undefined,
  captureId: string | undefined,
  notes: string[],
): SQL | undefined {
  if (!actions) return undefined;
  const ids = actions.flatMap((a) =>
    a.kind === "update" && a.type === "bottle" && !a.selection && a.fields.beverageId !== undefined
      ? [a.id]
      : [],
  );
  const captures = captureId === undefined ? notes : [...notes, captureId];
  return and(
    captures.length === 0
      ? undefined
      : sql`not exists(select 1 from json_each(${JSON.stringify(captures)}) c where
 ${head(site, sql`c.value`)} is not null or exists(select 1 from cellar_annotations a where a.site_id=${site} and a.kind='note' and a.withdrawn_at is null and json_extract(a.body_json,'$.evidence.captureId')=c.value and json_type(a.body_json,'$.review')='object'))`,
    ids.length === 0
      ? undefined
      : sql`not exists(select 1 from cellar_operations o, json_each(o.effects_json) e
 where o.site_id=${site} and o.capture_id is not null and json_extract(e.value,'$.captureId')=o.capture_id
 and json_extract(e.value,'$.id') in (select value from json_each(${JSON.stringify(ids)}))
 and ${head(site, sql`o.capture_id`)} is not null)`,
  );
}
