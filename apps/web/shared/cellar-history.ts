import { z } from "zod";
import { labelRegion, beverageDetails, bottleDetails, subjectType, note } from "./cellar-facts.ts";
import { entityIdSchema as id } from "./entity-id.ts";

// Public history is an allowlist. Never forward raw effects, correction reasons,
// purchase data, annotation bodies, or reservation text to inventory clients.
const bottle = z
  .object({
    beverageId: id.nullable(),
    locationId: id.nullable(),
    position: z.string().nullable(),
    volumeMl: z.number().nullable(),
    bottleNumber: z.string().nullable(),
    status: z.enum(["inStock", "consumed", "removed", "void"]),
    details: bottleDetails.nullable(),
    reserved: z.boolean(),
    removal: z
      .object({
        outcome: z.enum(["consumed", "gift", "sale", "loss", "breakage"]).optional(),
        occurredOn: z.iso.date().optional(),
      })
      .nullable(),
  })
  .partial();
const beverage = z.object({ name: z.string(), details: beverageDetails.nullable() });
const location = z.object({ name: z.string() });
const annotation = z.object({
  kind: z.enum(["observation", "assessment", "note"]),
  current: z.boolean(),
  subjects: z.array(z.object({ type: subjectType, id })),
});
const corrected = z.object({ corrects: id });
const historicalChange = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("bottle"),
    captureId: id.optional(),
    evidenceIds: z.array(id).optional(),
    readingId: z.uuid().optional(),
    region: labelRegion.optional(),
    id,
    before: bottle.nullable(),
    after: bottle,
    // Pre-command operations called exact selections "identified".
    selection: z.enum(["allocated", "exact", "identified"]).optional(),
    removal: z.object({ outcome: z.string(), occurredOn: z.iso.date().optional() }).optional(),
    restore: corrected.optional(),
    void: corrected.partial().optional(),
    editRemoval: corrected.partial().optional(),
  }),
  z.object({
    type: z.literal("beverage"),
    id,
    mergeInto: id.optional(),
    before: beverage.nullable(),
    after: beverage.nullable(),
    bottleIds: z.array(id).optional(),
  }),
  z.object({ type: z.literal("location"), id, before: location.nullable(), after: location }),
  z.object({
    type: z.literal("annotation"),
    id,
    evidence: note.shape.evidence,
    before: annotation.nullable(),
    after: annotation.nullable(),
    corrects: id.optional(),
  }),
]);
export const history = z.array(
  z.object({
    id,
    imported: z
      .boolean()
      .optional()
      .describe("Imported baseline, never a delivery or arrival date"),
    recordedAt: z.iso.datetime(),
    changes: z.array(historicalChange).nonempty(),
  }),
);

function nameAt(names: Map<string, string>, key: string | null | undefined) {
  return typeof key === "string" ? (names.get(key) ?? null) : null;
}

type Operation = z.infer<typeof history>[number];
type Change = Operation["changes"][number];
type Assignment = Pick<z.infer<typeof bottle>, "beverageId" | "locationId">;

function references(
  subjects: z.infer<typeof annotation>["subjects"],
  bottleId: string,
  link: Assignment,
) {
  return subjects.some(
    (s) =>
      s.id ===
      (s.type === "bottle" ? bottleId : s.type === "beverage" ? link.beverageId : link.locationId),
  );
}

function assignmentAt(operation: Operation, bottleId: string, current: Assignment) {
  const change = operation.changes.find((c) => c.type === "bottle" && c.id === bottleId);
  if (change?.type !== "bottle") return { before: current, after: current };
  const after = { ...current, ...change.after };
  // Only a recorded before-state can tell us what an assignment replaced.
  const before: Assignment =
    change.before === null
      ? {}
      : {
          beverageId: change.after.beverageId === undefined ? current.beverageId : undefined,
          locationId: change.after.locationId === undefined ? current.locationId : undefined,
          ...change.before,
        };
  return { before, after };
}

function relevantChange(change: Change, bottleId: string, before: Assignment, after: Assignment) {
  switch (change.type) {
    case "bottle":
      return change.id === bottleId;
    case "beverage":
      return (
        change.bottleIds?.includes(bottleId) ??
        (change.id === before.beverageId || change.id === after.beverageId)
      );
    case "location":
      return change.id === before.locationId || change.id === after.locationId;
    case "annotation":
      return (
        references(change.before?.subjects ?? [], bottleId, before) ||
        references(change.after?.subjects ?? [], bottleId, after)
      );
    default:
      throw new Error("Unknown operation change");
  }
}

// A merge can move a withdrawn note without withdrawing it again.
// Older catalogue repairs also changed links.
function annotationChange({ before, after }: Extract<Change, { type: "annotation" }>) {
  if (!after) return "deleted";
  if (!before) return "created";
  if (before.current && !after.current) return "withdrawn";
  if (JSON.stringify(before.subjects) !== JSON.stringify(after.subjects)) return "retargeted";
  return "edited";
}

function timelineChange(change: Change) {
  if (change.type === "beverage") {
    const { bottleIds: _, ...release } = change;
    return release;
  }
  if (change.type === "annotation") {
    const { before, after, ...record } = change;
    const state = after ?? before;
    if (!state) throw new Error("Missing annotation");
    return {
      ...record,
      kind: state.kind,
      current: after?.current ?? false,
      event: annotationChange(change),
    };
  }
  return change;
}

// Trace sparse assignments backwards. Resolve names forwards, applying the
// entire operation between its before and after labels, regardless of order.
export function bottleHistory(
  operations: z.infer<typeof history>,
  bottleId: string,
  current?: Assignment,
): object[] {
  const links = new Map<string, ReturnType<typeof assignmentAt>>();
  let cursor = current ?? {};
  for (const operation of operations.toReversed()) {
    const pair = assignmentAt(operation, bottleId, cursor);
    links.set(operation.id, pair);
    cursor = pair.before;
  }

  const names = new Map<string, string>();
  const locations = new Map<string, string>();
  const entries: object[] = [];
  for (const { changes, ...operation } of operations) {
    const pair = links.get(operation.id);
    if (!pair) throw new Error("Missing assignment");
    const { before, after } = pair;
    for (const change of changes)
      if (change.type === "beverage" && change.before) names.set(change.id, change.before.name);
    const oldName = nameAt(names, before.beverageId);
    for (const change of changes) {
      if (change.type === "beverage" && change.after) names.set(change.id, change.after.name);
      if (change.type === "location") locations.set(change.id, change.after.name);
    }
    for (const change of changes) {
      if (!relevantChange(change, bottleId, before, after)) continue;
      if (change.type === "bottle") {
        entries.push({
          ...operation,
          change,
          oldName,
          newName: nameAt(names, after.beverageId),
          locationName: nameAt(locations, after.locationId),
        });
      } else entries.push({ ...operation, change: timelineChange(change) });
    }
  }
  return entries;
}
