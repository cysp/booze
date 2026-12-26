import { z } from "zod";
import { additionFingerprint, canonicalAdditionInput } from "../shared/addition-operation.ts";
import { annotationBody } from "../shared/cellar-facts.ts";
import type { CellarData } from "../shared/cellar.ts";
import {
  cellarAction,
  type correction,
  type removal,
  type CellarAction,
  type AnnotationAction,
} from "../shared/cellar-change.ts";
import type { PersonalCellar } from "./api/auth.ts";

export class ChangeError extends Error {
  public constructor(
    reason:
      | "captureClaimed"
      | "invalid"
      | "unavailable"
      | "duplicate"
      | "stale"
      | "retryConflict"
      | "reviewRequired"
      | "reviewChanged"
      | "limit"
      | "execution",
    index?: number,
    winner?: { operationId: string; bottleIds: string[] },
  ) {
    super(reason);
    this.name = "ChangeError";
    this.index = index;
    this.winner = winner;
  }
  public readonly winner: { operationId: string; bottleIds: string[] } | undefined;
  public readonly index: number | undefined;
}

type Local = string | { created: number };
type Beverage = Omit<CellarData["beverages"][number], "id" | "bottleIds">;
type Bottle<T> = {
  locationId: T | null;
  beverageId: T | null;
  position: string | null;
  bottleNumber: string | null;
  volumeMl: number | null;
  reservedFor: string | null;
  status: CellarData["bottles"][number]["status"];
  details: NonNullable<CellarData["bottles"][number]["details"]> | null;
  purchase: CellarData["purchases"][number]["purchase"] | null;
};
type Change<T, K, Before, After = Before> = {
  index: number;
  type: K;
  id: T;
  before: Before | null;
  after: After;
};
type StoredAnnotation = CellarData["annotations"][number];
type Annotation<T> = Pick<StoredAnnotation, "body" | "current" | "kind"> & {
  subjects: { type: StoredAnnotation["subjects"][number]["type"]; id: T }[];
};
type AnnotationChange<T> = Change<T, "annotation", Annotation<string>, Annotation<T>> & {
  corrects?: string;
  reason?: string;
};
type DetachedNote = {
  type: "annotation";
  id: string;
  index: number;
  before: Omit<Extract<StoredAnnotation, { kind: "note" }>, "id">;
  after: Annotation<string> | null;
  detach: string[];
  evidence?: z.infer<typeof annotationBody.note>["evidence"];
};
export type Effect<T = Local> =
  | AnnotationChange<T>
  | DetachedNote
  | Change<T, "location", { name: string }>
  | (Change<T, "beverage", Beverage, Beverage | null> & { bottleIds: string[] })
  | (Change<T, "bottle", Bottle<string>, Bottle<T>> & {
      captureId?: string;
      readingId?: string;
      region?: NonNullable<CellarData["readings"][number]["subjects"]>[number]["regions"][number];
      protected: boolean;
      selection?: "allocated" | "identified";
      removal?: z.infer<typeof removal>;
      restore?: z.infer<typeof correction>;
      void?: z.infer<typeof correction>;
    });
export type Prior = {
  operation: string;
  type: string;
  id: string;
  before: { locationId: string | null; position: string | null; reservedFor: string | null } | null;
  status: string | null;
  marked: boolean;
};
export type Inventory = Pick<CellarData, "bottles" | "locations" | "reservations"> &
  Partial<Pick<CellarData, "beverages" | "purchases" | "annotations">> & { prior?: Prior[] };
export const maximumActions = 32;

export function validateActions(input: unknown): CellarAction[] {
  if (Array.isArray(input) && input.length > maximumActions) throw new ChangeError("limit");
  const parsed = z.array(cellarAction).safeParse(input);
  if (!parsed.success) {
    const index = parsed.error.issues[0]?.path[0];
    throw new ChangeError("invalid", typeof index === "number" ? index : undefined);
  }
  let total = 0;
  for (const [index, action] of parsed.data.entries()) {
    if (action.type === "bottle" && action.kind === "create") {
      const count = action.quantity ?? 1;
      if (
        count > 1 &&
        (action.fields.bottleNumber != null ||
          action.fields.details?.identifiers?.some((i) => i.scope === "instance"))
      )
        throw new ChangeError("invalid", index);
      total += count;
    } else total++;
    if (total > maximumActions) throw new ChangeError("limit", index);
  }
  return parsed.data;
}

function requireRecord<T>(value: T | undefined, index: number): T {
  if (value === undefined) throw new ChangeError("unavailable", index);
  return value;
}

type StockAction = Extract<CellarAction, { type: "bottle" }>;
type StockChange = Extract<Effect, { type: "bottle" }>;
const empty: Bottle<string> = {
  locationId: null,
  beverageId: null,
  status: "inStock",
  bottleNumber: null,
  volumeMl: null,
  position: null,
  reservedFor: null,
  purchase: null,
  details: null,
};

function currentBottle(row: CellarData["bottles"][number], inventory: Inventory, index: number) {
  const before: Bottle<string> = {
    locationId: row.locationId,
    position: row.position,
    beverageId: row.beverageId,
    volumeMl: row.volumeMl,
    bottleNumber: row.bottleNumber,
    status: row.status,
    details: row.details ?? null,
    purchase: inventory.purchases?.find((p) => p.id === row.id)?.purchase ?? null,
    reservedFor: inventory.reservations.find((r) => r.id === row.id)?.reservedFor ?? null,
  };
  if (row.reserved !== (before.reservedFor !== null)) throw new ChangeError("unavailable", index);
  return before;
}

function departure(fields: StockAction["fields"], before: Bottle<string>, index: number) {
  const placed = [fields.locationId, fields.position, fields.reservedFor].some(
    (v) => v !== undefined && v !== null,
  );
  if (placed || (before.reservedFor !== null && fields.reservedFor !== null))
    throw new ChangeError("invalid", index);
  const when = fields.removal?.occurredOn;
  const arrival = (fields.details === undefined ? before.details : fields.details)?.arrivedOn;
  if (when !== undefined && arrival !== undefined && when < arrival)
    throw new ChangeError("invalid", index);
  return { locationId: null, position: null, reservedFor: null };
}

function placement(fields: StockAction["fields"], base: Prior["before"]) {
  const {
    locationId = base?.locationId ?? null,
    position = locationId === base?.locationId ? base.position : null,
    reservedFor = base?.reservedFor ?? null,
  } = fields;
  return { locationId, position, reservedFor };
}

function restorePlacement(
  prior: Prior | undefined,
  corrects: string,
  before: Bottle<string>,
  fields: StockAction["fields"],
  index: number,
) {
  if (
    !prior?.before ||
    prior.operation !== corrects ||
    before.status === "inStock" ||
    prior.status !== before.status
  )
    throw new ChangeError("invalid", index);
  return { ...placement(fields, prior.before), status: "inStock" as const };
}
function requireVoid(
  before: Bottle<string>,
  prior: Prior | undefined,
  corrects: string,
  index: number,
) {
  if (
    prior?.before !== null ||
    prior.operation !== corrects ||
    prior.marked ||
    before.bottleNumber !== null ||
    before.position !== null ||
    before.details?.identifiers?.some((i) => i.scope === "instance") === true
  )
    throw new ChangeError("invalid", index);
}

function transition(
  action: StockAction,
  before: Bottle<string>,
  prior: Prior | undefined,
  index: number,
) {
  const fields = action.fields;
  const { removal } = fields;
  const restore = action.kind === "update" ? action.fields.restore : undefined;
  const voiding = action.kind === "update" ? action.fields.void : undefined;
  if ([restore, voiding, removal].filter(Boolean).length > 1)
    throw new ChangeError("invalid", index);
  if (restore) return restorePlacement(prior, restore.corrects, before, fields, index);
  if (
    before.status !== "inStock" &&
    (removal ||
      voiding ||
      "locationId" in fields ||
      "position" in fields ||
      "reservedFor" in fields)
  )
    throw new ChangeError("unavailable", index);
  if (voiding) {
    requireVoid(before, prior, voiding.corrects, index);
    return { ...departure(fields, before, index), status: "void" as const };
  }
  if (removal)
    return {
      ...departure(fields, before, index),
      status: removal.outcome === "consumed" ? ("consumed" as const) : ("removed" as const),
    };
  return { ...placement(fields, before), status: before.status };
}

function physicalFacts(fields: StockAction["fields"], base: Bottle<string>) {
  const {
    beverageId = base.beverageId,
    bottleNumber = base.bottleNumber,
    details = base.details,
    purchase = base.purchase,
    netContent,
  } = fields;
  return {
    beverageId,
    bottleNumber,
    details,
    purchase,
    volumeMl: netContent === undefined ? base.volumeMl : (netContent?.value ?? null),
  };
}
function validateAssignment({ before, after, index }: StockChange) {
  if (after.beverageId === null || before?.beverageId === after.beverageId)
    throw new ChangeError("invalid", index);
}

function citeReading(change: StockChange, action: StockAction) {
  if (action.fields.readingId !== undefined) {
    validateAssignment(change);
    change.readingId = action.fields.readingId;
  }
  if (action.fields.region) {
    if (change.readingId === undefined) throw new ChangeError("invalid", change.index);
    change.region = action.fields.region;
  }
}
function stockEffect(action: StockAction, index: number, inventory: Inventory): StockChange {
  const row =
    action.kind === "update"
      ? requireRecord(
          inventory.bottles.find((b) => b.id === action.id),
          index,
        )
      : null;
  const before = row && currentBottle(row, inventory, index);
  const selection = action.kind === "update" ? (action.selection ?? "identified") : undefined;
  if (selection === "allocated" && row?.eligibleForAllocation !== true)
    throw new ChangeError("invalid", index);
  const prior = inventory.prior?.find((p) => p.id === row?.id && p.type === "bottle");
  const base = before ?? empty;
  const after = {
    ...physicalFacts(action.fields, base),
    ...transition(action, base, prior, index),
  };
  const change: StockChange = {
    index,
    id: row?.id ?? { created: index },
    type: "bottle",
    before,
    after,
    protected: row ? !row.eligibleForAllocation : false,
  };
  if (selection) change.selection = selection;
  citeReading(change, action);
  if (action.fields.removal) change.removal = action.fields.removal;
  if (action.kind === "update") {
    if (action.fields.restore) change.restore = action.fields.restore;
    if (action.fields.void) change.void = action.fields.void;
  }
  return change;
}

function beverageEffect(
  action: Extract<CellarAction, { type: "beverage" }>,
  index: number,
  id: Local,
  inventory: Inventory,
): Effect {
  const existing =
    action.kind === "update"
      ? requireRecord(
          inventory.beverages?.find((b) => b.id === action.id),
          index,
        )
      : null;
  const before = existing && { name: existing.name, details: existing.details };
  if ("delete" in action.fields) {
    if (!existing || existing.bottleIds.length > 0) throw new ChangeError("invalid", index);
    return { index, type: "beverage", id, before, after: null, bottleIds: [] };
  }
  const after = {
    name: action.fields.name ?? existing?.name ?? "",
    details:
      action.fields.details === undefined ? (existing?.details ?? null) : action.fields.details,
  };
  return { index, type: "beverage", id, before, after, bottleIds: existing?.bottleIds ?? [] };
}

export function subjectsOf(
  action: Extract<AnnotationAction, { kind: "create" }>,
): Annotation<Local>["subjects"] {
  if (action.type === "note")
    return action.fields.subjects ?? (action.fields.subject ? [action.fields.subject] : []);
  return [action.fields.subject];
}

function annotate(
  action: Extract<AnnotationAction, { kind: "create" }>,
  index: number,
  actions: CellarAction[],
  inventory: Inventory,
): AnnotationChange<Local> {
  const subjects = subjectsOf(action);
  const seen = new Set<string>();
  for (const subject of subjects) {
    const records =
      subject.type === "location"
        ? inventory.locations
        : subject.type === "bottle"
          ? inventory.bottles
          : (inventory.beverages ?? []);
    checkReference(actions, index, subject.id, subject.type, records);
    const key = canonicalAdditionInput(subject);
    if (seen.has(key)) throw new ChangeError("duplicate", index);
    seen.add(key);
  }
  if (
    action.type === "observation" &&
    action.fields.count === undefined &&
    action.fields.subject.type !== "bottle"
  )
    throw new ChangeError("invalid", index);
  const { subject: _, ...fields } = action.fields;
  const body =
    "subjects" in fields
      ? Object.fromEntries(Object.entries(fields).filter(([k]) => k !== "subjects"))
      : fields;
  return {
    type: "annotation",
    index,
    id: { created: index },
    before: null,
    after: {
      kind: action.type,
      subjects,
      current: true,
      body: annotationBody[action.type].parse(body),
    },
  };
}

function reviseAnnotation(
  action: Extract<AnnotationAction, { kind: "update" }>,
  index: number,
  inventory: Inventory,
): AnnotationChange<Local> {
  const row = requireRecord(
    inventory.annotations?.find((r) => r.id === action.id && r.kind === action.type && r.current),
    index,
  );
  const { body, subjects, kind } = row;
  const before = { body, subjects, kind, current: true };
  const fields = action.fields;
  const corrects = "withdraw" in fields ? fields.withdraw.corrects : fields.corrects;
  if (
    inventory.prior?.some(
      (p) => p.type === "annotation" && p.id === row.id && p.operation === corrects,
    ) !== true
  )
    throw new ChangeError("stale", index);
  const change = { index, id: row.id, type: "annotation" as const, before, corrects };
  if ("withdraw" in fields)
    return { ...change, after: { ...before, current: false }, reason: fields.withdraw.reason };
  return { ...change, after: { ...before, body: { ...body, text: fields.text } } };
}

// A cleanup is reviewed against already-reconciled records. Never turn a
// single-subject note into a cellar-wide note by removing its last link.
function cleanupNotes(actions: CellarAction[], inventory: Inventory): Effect[] {
  const deletions = new Map<string, number>();
  const discard = new Map<string, string>();
  for (const [index, action] of actions.entries()) {
    if (action.type !== "beverage" || action.kind !== "update" || !("delete" in action.fields))
      throw new ChangeError("invalid", index);
    deletions.set(action.id, index);
    for (const note of action.fields.discardNoteIds ?? []) {
      if (discard.has(note)) throw new ChangeError("duplicate", index);
      discard.set(note, action.id);
    }
  }
  const changes: DetachedNote[] = [];
  for (const row of inventory.annotations ?? []) {
    const detach = row.subjects.flatMap((s) =>
      s.type === "beverage" && deletions.has(s.id) ? [s.id] : [],
    );
    const first = detach[0];
    if (first === undefined) continue;
    const index = requireRecord(deletions.get(first), 0);
    if (row.kind !== "note" || row.body.instruction) throw new ChangeError("invalid", index);
    const { id, ...before } = row;
    const remaining = row.subjects.filter((s) => s.type !== "beverage" || !deletions.has(s.id));
    if (remaining.length === 0) {
      if (discard.get(id) !== first || row.subjects.length !== 1)
        throw new ChangeError("invalid", index);
      discard.delete(id);
    }
    changes.push({
      type: "annotation",
      index,
      id,
      before,
      detach,
      ...(row.body.evidence && { evidence: row.body.evidence }),
      after: remaining.length === 0 ? null : { ...before, subjects: remaining },
    });
  }
  if (discard.size > 0) throw new ChangeError("invalid");
  return changes;
}

export function calculateEffects(actions: CellarAction[], inventory: Inventory): Effect[] {
  const updated = new Set<string>();
  const effects: Effect[] = [];
  for (const [index, action] of actions.entries()) {
    const id = action.kind === "update" ? action.id : { created: index };
    if (action.kind === "update") {
      const key =
        (["note", "assessment", "observation"].includes(action.type) ? "annotation" : action.type) +
        "/" +
        action.id;
      if (updated.has(key)) throw new ChangeError("duplicate", index);
      updated.add(key);
    }
    let effect: Effect;
    if (action.type === "location") {
      const existing =
        action.kind === "update"
          ? requireRecord(
              inventory.locations.find((l) => l.id === action.id),
              index,
            )
          : null;
      effect = {
        index,
        type: "location",
        id,
        before: existing && { name: existing.name },
        after: action.fields,
      };
    } else if (action.type === "beverage") {
      effect = beverageEffect(action, index, id, inventory);
    } else if (action.type === "bottle") {
      effect = stockEffect(action, index, inventory);
      const { locationId, beverageId } = effect.after;
      if (locationId !== effect.before?.locationId)
        checkReference(actions, index, locationId, "location", inventory.locations);
      if (beverageId !== effect.before?.beverageId)
        checkReference(actions, index, beverageId, "beverage", inventory.beverages ?? []);
    } else
      effect =
        action.kind === "create"
          ? annotate(action, index, actions, inventory)
          : reviseAnnotation(action, index, inventory);
    if (action.type === "bottle" && action.kind === "create") {
      for (let member = 0; member < (action.quantity ?? 1); member++) effects.push({ ...effect });
    } else if (canonicalAdditionInput(effect.before) !== canonicalAdditionInput(effect.after))
      effects.push(effect);
  }
  if (effects.some((e) => e.after === null))
    return [...cleanupNotes(actions, inventory), ...effects];
  checkAnnotationTargets(inventory.bottles, effects);
  return effects;
}

// A simultaneous void or restoration counts in either action order.
function checkAnnotationTargets(bottles: Inventory["bottles"], effects: Effect[]) {
  const status = new Map(bottles.map((b) => [b.id, b.status]));
  for (const effect of effects)
    if (effect.type === "bottle" && typeof effect.id === "string")
      status.set(effect.id, effect.after.status);
  for (const effect of effects) {
    if (effect.type !== "annotation" || "detach" in effect || effect.before !== null) continue;
    for (const { type, id } of effect.after.subjects)
      if (type === "bottle" && typeof id === "string" && status.get(id) === "void")
        throw new ChangeError("invalid", effect.index);
  }
}

function checkReference(
  actions: CellarAction[],
  index: number,
  id: Local | null,
  type: string,
  records: { id: string }[],
) {
  if (id === null) return;
  if (typeof id === "string") {
    if (!records.some((r) => r.id === id)) throw new ChangeError("unavailable", index);
    return;
  }
  const target = actions[id.created];
  if (
    id.created >= index ||
    target?.kind !== "create" ||
    target.type !== type ||
    (target.type === "bottle" && (target.quantity ?? 1) !== 1)
  )
    throw new ChangeError("invalid", index);
}

export async function effectsKey(
  scope: PersonalCellar,
  requestFingerprint: string,
  revision: string,
  actions: CellarAction[],
  effects: Effect[],
  views?: { captureId: string; version: string; groups: number[] },
): Promise<string> {
  return additionFingerprint({ scope, requestFingerprint, revision, actions, effects, views });
}

function publicStock(value: Bottle<Local>) {
  const { locationId, position, beverageId, bottleNumber, volumeMl, status, details } = value;
  return {
    locationId,
    position,
    beverageId,
    bottleNumber,
    volumeMl,
    status,
    details,
    reserved: value.reservedFor !== null,
  };
}

function reviewSources({ readingId, captureId, region }: StockChange) {
  return {
    ...(region ? { region } : {}),
    readingId: readingId ?? null,
    captureId: captureId ?? null,
  };
}

export function reviewEffects(effects: Effect[]): object[] {
  return effects.map((effect) => {
    if (effect.type === "annotation") return reviewAnnotation(effect);
    if (effect.type !== "bottle") return effect;
    const { index, id, type, before, after, removal, selection } = effect;
    return {
      index,
      id,
      type,
      selection: selection ?? null,
      removal: removal ?? null,
      corrects: effect.restore?.corrects ?? effect.void?.corrects ?? null,
      ...reviewSources(effect),
      protected: effect.protected,
      before: before && publicStock(before),
      after: publicStock(after),
      reservationChanged: (before?.reservedFor ?? null) !== after.reservedFor,
      purchaseChanged:
        canonicalAdditionInput(before?.purchase ?? null) !== canonicalAdditionInput(after.purchase),
    };
  });
}

function reviewAnnotation(effect: AnnotationChange<Local> | DetachedNote) {
  if ("detach" in effect) {
    return {
      index: effect.index,
      type: effect.type,
      id: effect.id,
      kind: "note",
      current: effect.before.current,
      ...(effect.evidence && { evidence: effect.evidence }),
      before: { subjects: effect.before.subjects },
      after: effect.after && { subjects: effect.after.subjects },
    };
  }
  const { kind, subjects, body, current } = effect.after;
  return {
    index: effect.index,
    id: effect.id,
    type: effect.type,
    kind,
    subjects,
    current,
    corrects: effect.corrects ?? null,
    ...("evidence" in body ? { evidence: body.evidence } : {}),
    instruction: "instruction" in body && body.instruction === true,
    observation:
      kind === "observation"
        ? {
            count: "count" in body ? body.count : null,
            remainingMl: "remainingMl" in body ? body.remainingMl : null,
            opened: "opened" in body,
          }
        : null,
  };
}
