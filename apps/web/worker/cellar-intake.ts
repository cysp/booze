import { allocate, identifiable } from "../shared/cellar-allocation.ts";
import { sql } from "drizzle-orm";
import type { Proposal } from "../shared/cellar-facts.ts";
import type { CellarAction, GuidedWrite } from "../shared/cellar-change.ts";
import { ChangeError, maximumActions } from "./cellar-effects.ts";
import { inPersonalCellar } from "./api/auth.ts";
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

export function reviewedSelection({
  captureId,
  proposal,
}: GuidedWrite["intake"]): { captureId: string; version: string; groups: number[] } | undefined {
  const groups: number[] = [];
  let version;
  for (const [index, { beverage, selectionVersion }] of proposal.groups.entries()) {
    if (selectionVersion === undefined) continue;
    if (beverage === null) throw new ChangeError("invalid");
    if (version !== undefined && version !== selectionVersion) throw new ChangeError("stale");
    version = selectionVersion;
    groups.push(index);
  }
  return version === undefined ? undefined : { captureId, version, groups };
}

export async function expandIntake(ctx: Access, { intake }: GuidedWrite): Promise<CellarAction[]> {
  const { captureId, proposal } = intake;
  const linked = proposal.intent === "identify" ? await claim(ctx, captureId) : [];
  validateGroups(proposal, linked);
  const actions = allocate(proposal);
  const evidence = { captureId };
  if (intake.note !== undefined)
    actions.push({ kind: "create", type: "note", fields: { text: intake.note, evidence } });
  if (intake.instruction !== undefined)
    actions.push({
      kind: "create",
      type: "note",
      fields: { text: intake.instruction, evidence, instruction: true },
    });
  return actions;
}

function validateGroups(proposal: Proposal, linked: Linked[]) {
  const eligible = identifiable(linked);
  let cost = 0;
  for (const { beverage, bottles } of proposal.groups) {
    if (proposal.intent === "identify" && beverage === null) throw new ChangeError("invalid");
    if (beverage !== null && typeof beverage === "object") cost += 1;
    for (const part of bottles) {
      if (beverage === null && part.source) throw new ChangeError("invalid");
      cost += "quantity" in part ? part.quantity : part.bottleIds.length;
      if (cost > maximumActions) throw new ChangeError("limit");
      if ("quantity" in part) continue;
      for (const id of part.bottleIds) {
        if (!eligible.delete(id)) throw new ChangeError("invalid");
      }
    }
  }
}
