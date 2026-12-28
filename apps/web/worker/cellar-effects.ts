import type { z } from "zod";
import { canonicalAdditionInput } from "../shared/addition-operation.ts";
import {
  annotationBody,
  beverageDetails,
  bottleDetails,
  purchase,
} from "../shared/cellar-facts.ts";
import type { CellarData } from "../shared/cellar.ts";
import {
  actionSize,
  maximumActions,
  type correction,
  type removal,
  type CellarAction,
  type AnnotationAction,
} from "../shared/cellar-change.ts";

export class ChangeError extends Error {
  public constructor(
    reason:
      | "captureClaimed"
      | "invalid"
      | "unavailable"
      | "duplicate"
      | "stale"
      | "retryConflict"
      | "reviewChanged"
      | "limit",
    index?: number,
    winner?: { operationId: string; bottleIds: string[]; createdCount: number },
  ) {
    super(reason);
    this.name = "ChangeError";
    this.index = index;
    this.winner = winner;
  }
  public readonly winner:
    | { operationId: string; bottleIds: string[]; createdCount: number }
    | undefined;
  public member?: number;
  public limit?: string;
  public readonly index: number | undefined;
}

type Local = string | { created: number };
type Beverage = Omit<CellarData["beverages"][number], "id">;
type Bottle<T> = {
  locationId: T | null;
  beverageId: T | null;
  position: string | null;
  bottleNumber: string | null;
  volumeMl: number | null;
  reservedFor: string | null;
  status: CellarData["bottles"][number]["status"];
  removal: NonNullable<CellarData["bottles"][number]["removal"]> | null;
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
  reason?: string | undefined;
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
  | Change<T, "beverage", Beverage, Beverage | null>
  | (Change<T, "bottle", Bottle<string>, Bottle<T>> & {
      member?: number;
      captureId?: string;
      readingId?: string;
      region?: NonNullable<CellarData["readings"][number]["subjects"]>[number]["regions"][number];
      protected: boolean;
      selection?: "allocated" | "identified";
      removal?: z.infer<typeof removal>;
      restore?: z.infer<typeof correction>;
      editRemoval?: z.infer<typeof correction>;
      void?: z.infer<typeof correction>;
    });
export type Prior = {
  operation: string;
  type: string;
  id: string;
  before: {
    status: Bottle<string>["status"];
    removal?: Bottle<string>["removal"] | undefined;
    locationId: string | null;
    position: string | null;
    reservedFor: string | null;
  } | null;
  status: string | null;
};
export type Inventory = Pick<CellarData, "bottles" | "locations" | "reservations"> &
  Partial<Pick<CellarData, "beverages" | "purchases" | "annotations">> & { prior?: Prior[] };

export function limitError(limit: string, index?: number): ChangeError {
  const error = new ChangeError("limit", index);
  error.limit = limit;
  return error;
}

export function validateActions(actions: CellarAction[]): void {
  let total = 0;
  for (const [index, action] of actions.entries()) {
    const count = actionSize(action);
    if (
      action.type === "bottle" &&
      count > 1 &&
      (typeof action.fields.bottleNumber === "string" ||
        action.fields.details?.identifiers?.some((i) => i.scope === "instance") === true)
    )
      throw new ChangeError("invalid", index);
    total += count;
    if (total > maximumActions) throw limitError("actions", index);
  }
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
  removal: null,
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
    removal: row.removal ?? null,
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

function restoredPlacement(
  fields: StockAction["fields"],
  before: Bottle<string>,
  prior: Prior | undefined,
  index: number,
) {
  if (!prior || before.status === "inStock") throw new ChangeError("invalid", index);
  const target = prior.before;
  if (before.status === "void") {
    if (!target || target.status === "void") throw new ChangeError("invalid", index);
    if (target.status !== "inStock") {
      return {
        ...departure(fields, before, index),
        status: target.status,
        removal: target.removal ?? null,
      };
    }
  }
  return { ...placement(fields, target), status: "inStock" as const, removal: null };
}

type UpdatedStock = Extract<StockAction, { kind: "update" }>["fields"];
function departedPlacement(
  fields: StockAction["fields"],
  before: Bottle<string>,
  editRemoval: UpdatedStock["editRemoval"],
  index: number,
) {
  const { removal } = fields;
  const outcome = removal?.outcome ?? editRemoval?.outcome ?? before.removal?.outcome;
  const when =
    removal?.occurredOn ??
    (editRemoval?.occurredOn === undefined ? before.removal?.occurredOn : editRemoval.occurredOn);
  return {
    ...departure(fields, before, index),
    status:
      outcome === undefined
        ? before.status
        : outcome === "consumed"
          ? ("consumed" as const)
          : ("removed" as const),
    removal:
      outcome !== undefined || typeof when === "string"
        ? {
            ...(outcome ? { outcome } : {}),
            ...(typeof when === "string" ? { occurredOn: when } : {}),
          }
        : null,
  };
}
function decision(action: StockAction, prior: Prior | undefined, index: number) {
  const fields = action.fields;
  const { removal } = fields;
  const { restore, void: voiding, editRemoval } = action.kind === "update" ? action.fields : {};
  if ([restore, voiding, removal, editRemoval].filter(Boolean).length > 1)
    throw new ChangeError("invalid", index);
  const asserted = restore?.corrects ?? voiding?.corrects ?? editRemoval?.corrects;
  if (asserted !== undefined && asserted !== prior?.operation)
    throw new ChangeError("invalid", index);
  return { restore, voiding, editRemoval, removal };
}
function transition(
  action: StockAction,
  before: Bottle<string>,
  prior: Prior | undefined,
  index: number,
) {
  const { fields } = action;
  const { restore, voiding, editRemoval, removal } = decision(action, prior, index);
  const past = before.status === "consumed" || before.status === "removed";
  if (restore) return restoredPlacement(fields, before, prior, index);
  if (voiding) {
    if (before.status === "void" || (action.kind === "update" && action.selection === "allocated"))
      throw new ChangeError("invalid", index);
    return { ...departure(fields, before, index), status: "void" as const, removal: null };
  }
  if (
    before.status !== "inStock" &&
    (removal || "locationId" in fields || "position" in fields || "reservedFor" in fields)
  )
    throw new ChangeError("unavailable", index);
  if (editRemoval && !past) throw new ChangeError("invalid", index);
  if (removal || editRemoval) return departedPlacement(fields, before, editRemoval, index);
  return { ...placement(fields, before), status: before.status, removal: before.removal };
}

function patch<T extends object>(
  schema: z.ZodType<T>,
  before: T | null,
  changes: object | null | undefined,
): T | null {
  if (changes === undefined) return before;
  if (changes === null) return null;
  const merged = Object.fromEntries(
    Object.entries({ ...before, ...changes }).filter(([, v]) => v !== null),
  );
  return Object.keys(merged).length > 0 ? schema.parse(merged) : null;
}
function physicalFacts(fields: StockAction["fields"], base: Bottle<string>) {
  const { beverageId = base.beverageId, bottleNumber = base.bottleNumber, netContent } = fields;
  return {
    beverageId,
    bottleNumber,
    details: patch(bottleDetails, base.details, fields.details),
    purchase: patch(purchase, base.purchase, fields.purchase),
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
function checkIdentity(
  { beverageId, expectedBeverageId }: Extract<StockAction, { kind: "update" }>["fields"],
  before: Bottle<string>,
  index: number,
) {
  if (expectedBeverageId === undefined && beverageId === undefined) return;
  if (expectedBeverageId === undefined || beverageId === undefined)
    throw new ChangeError("invalid", index);
  if (before.beverageId !== expectedBeverageId) throw new ChangeError("stale", index);
  if (expectedBeverageId === null && (beverageId === null || before.status !== "inStock"))
    throw new ChangeError("unavailable", index);
}

function checkDates(after: StockChange["after"], index: number) {
  if (
    after.removal?.occurredOn !== undefined &&
    after.details?.arrivedOn !== undefined &&
    after.removal.occurredOn < after.details.arrivedOn
  )
    throw new ChangeError("invalid", index);
}
function recordDecision(change: StockChange, action: StockAction, prior: Prior | undefined) {
  citeReading(change, action);
  if (action.fields.removal) change.removal = action.fields.removal;
  if (action.kind === "update") {
    if (action.fields.restore)
      change.restore = { ...action.fields.restore, corrects: prior?.operation };
    if (action.fields.editRemoval) {
      const { corrects, reason } = action.fields.editRemoval;
      change.editRemoval = { corrects, reason };
    }
    if (action.fields.void) change.void = action.fields.void;
  }
}
function stockEffect(
  action: StockAction,
  index: number,
  inventory: Inventory,
  member: number,
): StockChange {
  const row =
    action.kind === "update"
      ? requireRecord(
          inventory.bottles.find((b) => b.id === action.ids[member]),
          index,
        )
      : null;
  const before = row && currentBottle(row, inventory, index);
  const selection = action.kind === "update" ? (action.selection ?? "identified") : undefined;
  if (selection === "allocated" && row?.eligibleForAllocation !== true)
    throw new ChangeError("invalid", index);
  if (action.kind === "update" && before) checkIdentity(action.fields, before, index);
  const prior = inventory.prior?.find((p) => p.id === row?.id && p.type === "bottle");
  const base = before ?? empty;
  const after = {
    ...physicalFacts(action.fields, base),
    ...transition(action, base, prior, index),
  };
  checkDates(after, index);
  const change: StockChange = {
    index,
    id: row?.id ?? { created: index },
    type: "bottle",
    before,
    after,
    protected: row ? !row.eligibleForAllocation : false,
  };
  if (selection) {
    change.selection = selection;
    change.member = member;
  }
  recordDecision(change, action, prior);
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
    if (!existing) throw new ChangeError("invalid", index);
    return { index, type: "beverage", id, before, after: null };
  }
  const after = {
    name: action.fields.name ?? existing?.name ?? "",
    details: patch(beverageDetails, existing?.details ?? null, action.fields.details),
  };
  return { index, type: "beverage", id, before, after };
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
  if (row.kind === "note" && row.body.instruction === true) throw new ChangeError("invalid", index);
  const { body, subjects, kind } = row;
  const before = { body, subjects, kind, current: true };
  const fields = action.fields;
  const assertion = "withdraw" in fields ? fields.withdraw : fields;
  const corrects = inventory.prior?.find(
    (p) => p.type === "annotation" && p.id === row.id,
  )?.operation;
  if (
    corrects === undefined ||
    (assertion.corrects !== undefined && assertion.corrects !== corrects)
  )
    throw new ChangeError("stale", index);
  const change = {
    index,
    id: row.id,
    type: "annotation" as const,
    before,
    corrects,
    reason: assertion.reason,
  };
  if ("withdraw" in fields) return { ...change, after: { ...before, current: false } };
  return { ...change, after: { ...before, body: { ...body, text: fields.text } } };
}

// A cleanup is reviewed against already-reconciled records. Never turn a
// single-subject note into a cellar-wide note by removing its last link.
function cleanupTargets(actions: CellarAction[]) {
  const deletions = new Map<string, number>();
  const discard = new Map<string, string>();
  const detachments = new Map<string, Set<string>>();
  for (const [index, action] of actions.entries()) {
    if (action.type !== "beverage" || action.kind !== "update" || !("delete" in action.fields))
      throw new ChangeError("invalid", index);
    deletions.set(action.id, index);
    const requested = action.fields.detachNoteIds ?? [];
    const targets = new Set(requested);
    if (targets.size !== requested.length) throw new ChangeError("duplicate", index);
    detachments.set(action.id, targets);
    for (const note of action.fields.discardNoteIds ?? []) {
      if (discard.has(note)) throw new ChangeError("duplicate", index);
      discard.set(note, action.id);
    }
  }
  return { deletions, discard, detachments };
}
function cleanupNotes(actions: CellarAction[], inventory: Inventory): Effect[] {
  const { deletions, discard, detachments } = cleanupTargets(actions);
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
    } else
      for (const target of detach)
        if (detachments.get(target)?.delete(id) !== true)
          throw new ChangeError("invalid", deletions.get(target));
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
  for (const target of discard.values()) throw new ChangeError("invalid", deletions.get(target));
  for (const [target, ids] of detachments)
    if (ids.size > 0) throw new ChangeError("invalid", deletions.get(target));
  return changes;
}

function stockEffects(
  action: StockAction,
  index: number,
  actions: CellarAction[],
  inventory: Inventory,
  updated: Set<string>,
): Effect[] {
  function checked(member: number) {
    const change = stockEffect(action, index, inventory, member);
    const { locationId, beverageId } = change.after;
    if (locationId !== change.before?.locationId)
      checkReference(actions, index, locationId, "location", inventory.locations);
    if (beverageId !== change.before?.beverageId)
      checkReference(actions, index, beverageId, "beverage", inventory.beverages ?? []);
    return change;
  }
  if (action.kind === "create") {
    const change = checked(0);
    return Array.from({ length: action.quantity ?? 1 }, () => ({ ...change }));
  }
  return action.ids.map((id, member) => {
    try {
      const key = "bottle/" + id;
      if (updated.has(key)) throw new ChangeError("duplicate", index);
      updated.add(key);
      return checked(member);
    } catch (error) {
      if (error instanceof ChangeError) error.member = member;
      throw error;
    }
  });
}

export function calculateEffects(actions: CellarAction[], inventory: Inventory): Effect[] {
  return evaluateActions(actions, inventory).filter(
    (e) =>
      e.before === null || canonicalAdditionInput(e.before) !== canonicalAdditionInput(e.after),
  );
}
function evaluateActions(actions: CellarAction[], inventory: Inventory): Effect[] {
  const updated = new Set<string>();
  const effects: Effect[] = [];
  for (const [index, action] of actions.entries()) {
    if (action.type === "bottle") {
      effects.push(...stockEffects(action, index, actions, inventory, updated));
      continue;
    }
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
    } else
      effect =
        action.kind === "create"
          ? annotate(action, index, actions, inventory)
          : reviseAnnotation(action, index, inventory);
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
