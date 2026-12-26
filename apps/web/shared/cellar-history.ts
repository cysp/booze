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
    continuedReviewId: z.uuid().optional(),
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
    bottleIds: z.array(id),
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

// Resolve the old and new assignments on opposite sides of the whole operation.
// With incomplete history retain IDs and leave unknown names unset.
export function bottleHistory(operations: z.infer<typeof history>, bottleId: string): object[] {
  const names = new Map<string, string>();
  const entries: object[] = [];
  for (const { changes, ...operation } of operations) {
    const stock = changes.find((c) => c.type === "bottle" && c.id === bottleId);
    const previous = stock?.type === "bottle" ? stock.before?.beverageId : null;
    const oldName = typeof previous === "string" ? (names.get(previous) ?? null) : null;
    for (const change of changes)
      if (change.type === "beverage" && change.after) names.set(change.id, change.after.name);
    for (const change of changes) {
      if (change.type === "bottle" && change.id === bottleId) {
        const next = change.after.beverageId;
        entries.push({
          ...operation,
          change,
          oldName,
          newName: typeof next === "string" ? (names.get(next) ?? null) : null,
        });
      }
      if (change.type === "beverage" && change.bottleIds.includes(bottleId)) {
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
