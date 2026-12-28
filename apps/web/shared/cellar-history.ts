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
    readingId: z.uuid().optional(),
    region: labelRegion.optional(),
    id,
    before: bottle.nullable(),
    after: bottle,
    selection: z.enum(["allocated", "identified"]).optional(),
    removal: z.object({ outcome: z.string(), occurredOn: z.iso.date().optional() }).optional(),
    restore: corrected.optional(),
    void: corrected.optional(),
  }),
  z.object({
    type: z.literal("beverage"),
    id,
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
    revision: z.string(),
    recordedAt: z.iso.datetime(),
    changes: z.array(historicalChange).nonempty(),
  }),
);

function nameAt(names: Map<string, string>, key: string | null | undefined) {
  return typeof key === "string" ? (names.get(key) ?? null) : null;
}

// Resolve the old and new assignments on opposite sides of the whole operation.
// With incomplete history retain IDs and leave unknown names unset.
export function bottleHistory(operations: z.infer<typeof history>, bottleId: string): object[] {
  const names = new Map<string, string>();
  const locations = new Map<string, string>();
  const entries: object[] = [];
  let assignment: string | null | undefined;
  for (const { changes, ...operation } of operations) {
    const stock = changes.find((c) => c.type === "bottle" && c.id === bottleId);
    const previous =
      stock?.type === "bottle" && stock.before === null
        ? null
        : stock?.type === "bottle" && stock.before?.beverageId !== undefined
          ? stock.before.beverageId
          : assignment;
    if (stock?.type === "bottle" && stock.after.beverageId !== undefined)
      assignment = stock.after.beverageId;
    const oldName = nameAt(names, previous);
    for (const change of changes) {
      if (change.type === "beverage" && change.after) names.set(change.id, change.after.name);
      if (change.type === "location") locations.set(change.id, change.after.name);
    }
    for (const change of changes) {
      if (change.type === "bottle" && change.id === bottleId) {
        entries.push({
          ...operation,
          change,
          oldName,
          newName: nameAt(names, change.after.beverageId),
          locationName: nameAt(locations, change.after.locationId),
        });
      }
      if (
        change.type === "beverage" &&
        (change.bottleIds?.includes(bottleId) ?? change.id === previous)
      ) {
        const { bottleIds: _, ...release } = change;
        entries.push({ ...operation, change: release });
      }
      if (
        change.type === "annotation" &&
        change.after &&
        change.after.subjects.some((s) => s.type === "bottle" && s.id === bottleId)
      ) {
        entries.push({
          ...operation,
          change: {
            type: change.type,
            id: change.id,
            kind: change.after.kind,
            current: change.after.current,
          },
        });
      }
    }
  }
  return entries;
}
