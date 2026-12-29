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

type ChangeRequirement = "exactTargets" | "bottleSubject" | "priorOperation";

export class ChangeError extends Error {
  public static invalid(index: number, requirement: ChangeRequirement): ChangeError {
    const error = new ChangeError("invalid", index);
    error.requirement = requirement;
    return error;
  }

  public constructor(
    reason:
      | "captureClaimed"
      | "invalid"
      | "unavailable"
      | "ambiguous"
      | "duplicate"
      | "stale"
      | "unsettled"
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
  public requirement?: ChangeRequirement;
  public index: number | undefined;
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
type SubjectList = Omit<Annotation<string>, "body">;
type Retarget = {
  type: "annotation";
  index: number;
  id: string;
  indirect: true;
  before: SubjectList;
  after: SubjectList;
};
type Merge = Extract<CellarAction, { type: "beverage"; ids: string[] }>;
type ActionEffect<T, BottleBefore, BottleAfter> =
  | AnnotationChange<T>
  | Retarget
  | Change<T, "location", { name: string }>
  | (Change<T, "beverage", Beverage, Beverage | null> & { mergeInto?: string; member?: number })
  | (Change<T, "bottle", BottleBefore, BottleAfter> & {
      indirect?: true;
      member?: number;
      captureId?: string;
      evidenceIds?: string[];
      readingId?: string;
      region?: NonNullable<CellarData["readings"][number]["subjects"]>[number]["regions"][number];
      protected: boolean;
      selection?: "allocated" | "identified" | "exact";
      removal?: z.infer<typeof removal>;
      restore?: z.infer<typeof correction>;
      editRemoval?: z.infer<typeof correction>;
      void?: z.infer<typeof correction>;
    });
type Evaluated = ActionEffect<Local, Bottle<string>, Bottle<Local>>;
export type Effect<T = Local> = ActionEffect<T, Partial<Bottle<string>>, Partial<Bottle<T>>>;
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
  if (actions.some((a) => "delete" in a.fields) && !actions.every((a) => "delete" in a.fields))
    throw new ChangeError("invalid");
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
type StockChange = Extract<Evaluated, { type: "bottle" }>;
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
    throw ChangeError.invalid(index, "priorOperation");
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
// Validate dependencies on every requested edit, before dropping no-ops.
function citeReading(change: StockChange, action: StockAction) {
  const { readingId, region } = action.fields;
  if (readingId === undefined && action.selectionVersion === undefined && region === undefined)
    return;
  const { before, after, index } = change;
  const assignment = after.beverageId !== null && (before === null || before.beverageId === null);
  const size = before === null && after.volumeMl !== null && readingId !== undefined && !region;
  if (!assignment && !size) throw new ChangeError("invalid", index);
  if (readingId !== undefined) change.readingId = readingId;
  if (region) {
    if (readingId === undefined) throw new ChangeError("invalid", index);
    change.region = region;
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
  action: Exclude<Extract<CellarAction, { type: "beverage" }>, Merge>,
  index: number,
  id: Local,
  inventory: Inventory,
): Evaluated {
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
    throw ChangeError.invalid(index, "bottleSubject");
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

// A merge owns its entire set of relinks. The only other permissible
// change is an explicit correction to the surviving description.
function mergeEffects(
  action: Merge,
  index: number,
  actions: CellarAction[],
  inventory: Inventory,
): Evaluated[] {
  const { mergeInto } = action.fields;
  const sources = new Set(action.ids);
  if (sources.size !== action.ids.length || sources.has(mergeInto))
    throw new ChangeError("duplicate", index);
  for (const other of actions) {
    if (other === action) continue;
    if (
      other.type !== "beverage" ||
      !("id" in other) ||
      other.id !== mergeInto ||
      "delete" in other.fields
    )
      throw new ChangeError("invalid", index);
  }
  const catalogue = inventory.beverages ?? [];
  requireRecord(
    catalogue.find((b) => b.id === mergeInto),
    index,
  );
  const changes: Evaluated[] = [];
  for (const row of inventory.bottles) {
    const before = currentBottle(row, inventory, index);
    changes.push({
      type: "bottle",
      index,
      id: row.id,
      indirect: true,
      protected: !row.eligibleForAllocation,
      before,
      after: { ...before, beverageId: mergeInto },
    });
  }
  for (const { id, kind, current, subjects } of inventory.annotations ?? []) {
    const before = { kind, current, subjects };
    const seen = new Set<string>();
    const ordered = subjects
      .map((s) => (s.type === "beverage" && sources.has(s.id) ? { ...s, id: mergeInto } : s))
      .filter((s) => {
        const key = s.type + "/" + s.id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    changes.push({
      type: "annotation",
      index,
      id,
      indirect: true,
      before,
      after: { ...before, subjects: ordered },
    });
  }
  for (const [member, id] of action.ids.entries()) {
    const { name, details } = requireRecord(
      catalogue.find((b) => b.id === id),
      index,
    );
    changes.push({
      type: "beverage",
      index,
      id,
      member,
      mergeInto,
      before: { name, details },
      after: null,
    });
  }
  return changes;
}

function stockEffects(
  action: StockAction,
  index: number,
  actions: CellarAction[],
  inventory: Inventory,
  updated: Set<string>,
): Evaluated[] {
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

// Keep the full transition context for reversal, including unchanged placement.
function changedFields<After extends object, Before extends After>(
  from: Before,
  to: After,
  lifecycle: boolean,
) {
  const before: Partial<Before> = {};
  const after: Partial<After> = {};
  for (const key in to) {
    if (
      (lifecycle && ["status", "locationId", "position", "reservedFor", "removal"].includes(key)) ||
      (from[key] !== to[key] &&
        canonicalAdditionInput(from[key]) !== canonicalAdditionInput(to[key]))
    ) {
      before[key] = from[key];
      after[key] = to[key];
    }
  }
  return { before, after };
}

function effectiveChange(effect: Evaluated): Effect | undefined {
  if (effect.before === null) return effect;
  if (effect.type !== "bottle")
    return canonicalAdditionInput(effect.before) === canonicalAdditionInput(effect.after)
      ? undefined
      : effect;
  const lifecycle = effect.restore ?? effect.void ?? effect.removal;
  const change = {
    ...effect,
    ...changedFields(effect.before, effect.after, lifecycle !== undefined),
  };
  if (Object.keys(change.after).length === 0) return undefined;
  if (change.after.removal === undefined) delete change.editRemoval;
  return change;
}

export function calculateEffects(actions: CellarAction[], inventory: Inventory): Effect[] {
  const updated = new Set<string>();
  const effects: Evaluated[] = [];
  for (const [index, action] of actions.entries()) {
    if (action.type === "bottle") {
      effects.push(...stockEffects(action, index, actions, inventory, updated));
      continue;
    }
    if ("ids" in action) {
      effects.push(...mergeEffects(action, index, actions, inventory));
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
    let effect: Evaluated;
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

  checkAnnotationTargets(inventory.bottles, effects);
  return effects.flatMap((effect) => effectiveChange(effect) ?? []);
}

// A simultaneous void or restoration counts in either action order.
function checkAnnotationTargets(bottles: Inventory["bottles"], effects: Evaluated[]) {
  const status = new Map(bottles.map((b) => [b.id, b.status]));
  for (const effect of effects)
    if (effect.type === "bottle" && typeof effect.id === "string")
      status.set(effect.id, effect.after.status);
  for (const effect of effects) {
    if (effect.type !== "annotation" || effect.before !== null) continue;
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
