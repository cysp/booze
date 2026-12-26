import { allocate, identifiable } from "../shared/cellar-allocation.ts";
import { canonicalAdditionInput } from "../shared/addition-operation.ts";
import { sql } from "drizzle-orm";
import { note, type Proposal } from "../shared/cellar-facts.ts";
import type { CellarAction, GuidedWrite } from "../shared/cellar-change.ts";
import { catalogueTitle } from "../shared/cellar-match.ts";
import { ChangeError, maximumActions } from "./cellar-effects.ts";
import { inPersonalCellar } from "./api/auth.ts";
import { cellarReader } from "./cellar-reader.ts";
import type { WriterContext } from "./cellar-writer.ts";

type Access = Pick<WriterContext, "db" | "scope">;
export type Linked = {
  operation: string;
  id: string;
  status: string;
  beverageId: string | null;
};
export async function claim({ db, scope }: Access, capture: string): Promise<Linked[]> {
  return db.all<Linked>(sql`
 select o.id operation,b.id,b.status,b.beverage_id beverageId from cellar_operations o,json_each(o.effects_json) e
 join cellar_bottles b on b.site_id=o.site_id and b.id=json_extract(e.value,'$.id')
 where ${inPersonalCellar(scope, sql`o.site_id`)} and o.capture_id=${capture}
 and json_extract(e.value,'$.type')='bottle' and json_extract(e.value,'$.captureId')=o.capture_id order by e.key`);
}

// A claim closes an Add checkpoint, even if every bottle was later voided.
// A subsequent assignment consumes just that target of an Identify checkpoint.
export async function checkpoint(
  { db, scope }: Access,
  capture: string,
  claimed: boolean,
): Promise<{
  id: string;
  operation: string;
  progress?: number | undefined;
  proposal: Proposal;
} | null> {
  const [row] = await db.all<{ id: string; body: string; operation: string; revision: number }>(sql`
 select a.id,a.body_json body,o.id operation,o.revision from cellar_annotations a
 -- Keep the note outermost. A fresh capture needs no operation history.
 cross join cellar_operations o cross join json_each(o.effects_json) e
 where ${inPersonalCellar(scope, sql`a.site_id`)} and a.kind='note' and a.withdrawn_at is null
 and json_extract(a.body_json,'$.evidence.captureId')=${capture}
 and json_extract(a.body_json,'$.review.proposal.intent')=${claimed ? "identify" : "add"}
 and o.site_id=a.site_id and json_extract(e.value,'$.id')=a.id and json_type(e.value,'$.before')='null'
 order by o.revision desc limit 1`);
  if (!row) return null;
  const proposal = note.parse(JSON.parse(row.body)).review?.proposal;
  if (!proposal) return null;
  let progress;
  if (proposal.intent === "identify") {
    const ids = proposal.groups.flatMap((g) => g.bottles.flatMap((part) => part.bottleIds));
    const changes = await db.all<{
      id: string;
      revision: number;
      review: string | null;
      beverage: string | null;
    }>(sql`select o.revision,json_extract(e.value,'$.id') id, json_extract(e.value,'$.continuedReviewId') review,
      json_extract(e.value,'$.after.beverageId') beverage from cellar_operations o,json_each(o.effects_json) e
   where ${inPersonalCellar(scope, sql`o.site_id`)} and o.revision>${row.revision} and json_extract(e.value,'$.type')='bottle'
   and json_extract(e.value,'$.after.beverageId') is not json_extract(e.value,'$.before.beverageId')
   and json_extract(e.value,'$.id') in (select value from json_each(${JSON.stringify(ids)}))`);
    // Assignments change the outstanding proposal without replacing its note.
    for (const c of changes) progress = Math.max(progress ?? 0, c.revision);
    const done = new Set(changes.map((c) => c.id));
    for (const group of proposal.groups) {
      const targets = new Set(group.bottles.flatMap((b) => b.bottleIds));
      group.bottles = group.bottles
        .map((b) => ({ ...b, bottleIds: b.bottleIds.filter((id) => !done.has(id)) }))
        .filter((b) => b.bottleIds.length);
      const assigned = changes.filter((c) => targets.has(c.id));
      if (
        assigned.length === 0 ||
        group.bottles.length === 0 ||
        group.beverage === null ||
        group.beverage === undefined
      )
        continue;
      const actual = assigned[0]?.beverage;
      const consistent = typeof actual === "string" && assigned.every((c) => c.beverage === actual);
      if (
        consistent &&
        (typeof group.beverage === "string"
          ? group.beverage === actual
          : assigned.some((c) => c.review === row.id))
      ) {
        group.beverage = actual;
      } else {
        delete group.beverage;
        delete group.selectionVersion;
        for (const part of group.bottles) delete part.source;
      }
    }
    proposal.groups = proposal.groups.filter((g) => g.bottles.length);
    if (proposal.groups.length === 0) return null;
  }
  return {
    id: row.id,
    operation: row.operation,
    progress,
    proposal,
  };
}

export function reviewedSelection({
  captureId,
  proposal,
}: GuidedWrite["intake"]): { captureId: string; version: string; groups: number[] } | undefined {
  const groups: number[] = [];
  let version;
  for (const [index, { beverage, selectionVersion }] of proposal.groups.entries()) {
    if (selectionVersion === undefined) continue;
    if (beverage === undefined || beverage === null) throw new ChangeError("invalid");
    if (version !== undefined && version !== selectionVersion) throw new ChangeError("stale");
    version = selectionVersion;
    groups.push(index);
  }
  return version === undefined ? undefined : { captureId, version, groups };
}

export async function expandIntake(
  ctx: Access,
  { intake }: GuidedWrite,
): Promise<{ actions: CellarAction[]; continued: Set<string> }> {
  const { captureId, proposal, saveForLater } = intake;
  const linked = await claim(ctx, captureId);
  if (
    proposal.intent === "identify"
      ? linked.length === 0
      : saveForLater === true && linked.length > 0
  )
    throw new ChangeError("invalid");
  const previous = await checkpoint(ctx, captureId, linked.length > 0);
  if (
    (previous?.id ?? null) !== (intake.baseReviewId ?? null) ||
    previous?.progress !== intake.baseProgress
  )
    throw new ChangeError("stale");
  validateGroups(intake, linked);
  const actions: CellarAction[] = saveForLater ? [] : allocate(proposal);
  const evidence = { captureId };
  if (saveForLater) {
    const summaries = await describe(ctx, proposal);
    if (previous)
      actions.push({
        type: "note",
        kind: "update",
        id: previous.id,
        fields: { withdraw: { corrects: previous.operation, reason: "Replaced saved review" } },
      });
    actions.push({
      kind: "create",
      type: "note",
      fields: { text: summaries.join("\n"), evidence, review: { version: 1, proposal } },
    });
  }
  if (intake.note !== undefined)
    actions.push({ kind: "create", type: "note", fields: { text: intake.note, evidence } });
  if (intake.instruction !== undefined)
    actions.push({
      kind: "create",
      type: "note",
      fields: { text: intake.instruction, evidence, instruction: true },
    });
  return { actions, continued: continuedTargets(intake, previous?.proposal) };
}

function continuedTargets({ proposal, saveForLater }: GuidedWrite["intake"], previous?: Proposal) {
  // Only the exact saved choice applied to a subset links its new ID to this review.
  const continued = new Set<string>();
  if (!saveForLater && proposal.intent === "identify" && previous?.intent === "identify") {
    for (const group of proposal.groups) {
      if (group.beverage === null || typeof group.beverage !== "object") continue;
      const ids = group.bottles.flatMap((b) => b.bottleIds);
      if (
        previous.groups.some((saved) => {
          const targets = new Set(saved.bottles.flatMap((b) => b.bottleIds));
          return (
            ids.every((id) => targets.has(id)) &&
            canonicalAdditionInput(saved.beverage) === canonicalAdditionInput(group.beverage)
          );
        })
      )
        for (const id of ids) continued.add(id);
    }
  }
  return continued;
}

function validateGroups({ proposal, saveForLater }: GuidedWrite["intake"], linked: Linked[]) {
  const seen = new Set<string>();
  const eligible = identifiable(linked);
  let cost = 0;
  for (const { beverage, bottles } of proposal.groups) {
    if (
      (!saveForLater && beverage === undefined) ||
      (proposal.intent === "identify" && beverage === null)
    )
      throw new ChangeError("invalid");
    if (beverage !== null && typeof beverage === "object") cost += 1;
    for (const part of bottles) {
      if ((beverage === null || beverage === undefined) && part.source)
        throw new ChangeError("invalid");
      cost += "quantity" in part ? part.quantity : part.bottleIds.length;
      if (cost > maximumActions) throw new ChangeError("limit");
      if ("quantity" in part) continue;
      for (const id of part.bottleIds) {
        if (seen.has(id) || !eligible.has(id)) throw new ChangeError("invalid");
        seen.add(id);
      }
    }
  }
}

// Direct writes already resolve ID references through changeFacts. Only a
// deferred note needs human-readable names and an independent reference check.
async function describe(ctx: Access, proposal: Proposal) {
  const location = proposal.intent === "add" ? proposal.locationId : null;
  const ids = proposal.groups.flatMap((g) => (typeof g.beverage === "string" ? [g.beverage] : []));
  const { data } = await cellarReader(ctx.db, ctx.scope, {
    beverages: ids,
    locations: location === null ? [] : [location],
  })(["beverages", "locations"]);
  if (location !== null && data.locations?.length !== 1) throw new ChangeError("invalid");
  return proposal.groups.flatMap(({ beverage: v, bottles }) => {
    const record = typeof v === "string" ? data.beverages?.find((b) => b.id === v) : v;
    if (typeof v === "string" && record === undefined) throw new ChangeError("invalid");
    const description = record
      ? catalogueTitle({ name: record.name, details: record.details ?? null })
      : v === null
        ? "Unidentified"
        : "Undecided";
    return bottles.map((g) =>
      "bottleIds" in g
        ? g.bottleIds.length + " recorded · " + description
        : [
            String(g.quantity),
            description,
            g.volumeMl === undefined ? "" : g.volumeMl + " mL",
            data.locations?.[0]?.name,
          ]
            .filter(Boolean)
            .join(" · "),
    );
  });
}
