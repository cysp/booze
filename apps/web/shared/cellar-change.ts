import { z } from "zod";
import {
  labelRegion,
  note,
  observation,
  assessment,
  subjectType,
  beverageDetails,
  bottleDetails,
  purchase,
  wording,
} from "./cellar-facts.ts";
import { entityIdSchema as id } from "./entity-id.ts";

export const maximumActions = 32;
const reference = z.union([id, z.strictObject({ created: z.int().nonnegative() })]);
export const correction = z.strictObject({ corrects: id.optional(), reason: wording.optional() });
export const removal = z.strictObject({
  outcome: z.enum(["consumed", "gift", "sale", "loss", "breakage"]),
  occurredOn: z.iso.date().optional(),
});
const stock = z.strictObject({
  readingId: z.uuid().optional(),
  region: labelRegion.optional(),
  beverageId: reference.nullable().optional(),
  netContent: z
    .strictObject({ value: z.number().positive(), unitCode: z.literal("MLT") })
    .nullable()
    .optional(),
  bottleNumber: wording.nullable().optional(),
  details: bottleDetails.nullable().optional(),
  purchase: purchase.nullable().optional(),
  removal: removal.optional(),
  locationId: reference.nullable().optional(),
  position: z.string().regex(/\S/u).nullable().optional(),
  reservedFor: z.string().regex(/\S/u).nullable().optional(),
});
const beverage = z.strictObject({ name: wording, details: beverageDetails.nullable().optional() });
const update = { kind: z.literal("update"), id };
const nonempty = (value: object) => Object.keys(value).length > 0;
// Only direct children are editable. Arrays, prices and measured values are atomic.
export function edits<S extends z.ZodRawShape>(
  schema: z.ZodObject<S>,
): z.ZodOptional<
  z.ZodNullable<z.ZodObject<{ [K in keyof S]: z.ZodOptional<z.ZodNullable<S[K]>> }>>
>;
export function edits(
  schema: z.ZodObject<Record<string, z.ZodType>>,
): z.ZodOptional<z.ZodNullable<z.ZodObject>> {
  const fields = Object.fromEntries(
    Object.entries(schema.shape).map(([key, value]) => [key, value.nullish()]),
  );
  return z.strictObject(fields).refine(nonempty).nullable().optional();
}
const subject = z.strictObject({ type: subjectType, id: reference });
const annotationAction = z.union([
  z.strictObject({
    kind: z.literal("create"),
    type: z.literal("note"),
    fields: note
      .extend({ subject: subject.optional(), subjects: z.array(subject).min(1).max(12).optional() })
      .refine((f) => !(f.subject && f.subjects)),
  }),
  z.strictObject({
    kind: z.literal("create"),
    type: z.literal("observation"),
    fields: observation.safeExtend({ subject }),
  }),
  z.strictObject({
    kind: z.literal("create"),
    type: z.literal("assessment"),
    fields: assessment.safeExtend({
      subject: subject.extend({ type: z.enum(["bottle", "beverage"]) }),
    }),
  }),
  z.strictObject({
    ...update,
    type: z.enum(["note", "observation", "assessment"]),
    fields: z.strictObject({ withdraw: correction }),
  }),
  z.strictObject({
    ...update,
    type: z.literal("note"),
    fields: correction.extend({ text: wording }),
  }),
]);
export type AnnotationAction = z.infer<typeof annotationAction>;
export const cellarAction = z.union([
  annotationAction,
  z.strictObject({ kind: z.literal("create"), type: z.literal("beverage"), fields: beverage }),
  z.strictObject({
    ...update,
    type: z.literal("beverage"),
    fields: z.union([
      beverage
        .partial()
        .extend({ details: edits(beverageDetails) })
        .refine(nonempty),
      z.strictObject({ delete: z.literal(true) }),
    ]),
  }),
  z.strictObject({
    kind: z.literal("update"),
    type: z.literal("beverage"),
    ids: z.array(id).min(1),
    fields: z.strictObject({ mergeInto: id }),
  }),
  z.strictObject({
    ...update,
    type: z.literal("location"),
    fields: z.strictObject({ name: wording }),
  }),
  z.strictObject({
    kind: z.literal("create"),
    type: z.literal("location"),
    fields: z.strictObject({ name: z.string().regex(/\S/u) }),
  }),
  z.strictObject({
    kind: z.literal("create"),
    type: z.literal("bottle"),
    selectionVersion: z.uuid().optional(),
    quantity: z.int().positive().optional(),
    fields: stock,
  }),
  z.strictObject({
    kind: z.literal("update"),
    type: z.literal("bottle"),
    ids: z.array(id).min(1),
    selectionVersion: z.uuid().optional(),
    selection: z.enum(["allocated", "identified"]).optional(),
    fields: stock
      .extend({
        details: edits(bottleDetails),
        purchase: edits(purchase),
        expectedBeverageId: id.nullable().optional(),
        editRemoval: correction
          .extend({
            outcome: removal.shape.outcome.optional(),
            occurredOn: z.iso.date().nullable().optional(),
          })
          .refine((v) => v.outcome !== undefined || v.occurredOn !== undefined)
          .optional(),
        restore: correction.optional(),
        void: correction.optional(),
      })
      .refine(nonempty),
  }),
]);
const change = {
  captureId: z.uuid().optional(),
  requestId: z.uuid(),
  expectedRevision: id.nullable(),
};
export const cellarWrite = z.strictObject({ ...change, actions: z.array(cellarAction) });
export type CellarAction = z.infer<typeof cellarAction>;
export type CellarChange = z.infer<typeof cellarWrite>;

export function actionSize(action: CellarAction): number {
  if ("ids" in action) return action.ids.length;
  return action.type === "bottle" ? (action.quantity ?? 1) : 1;
}

export const writeReceipt = z.strictObject({
  revision: id.nullable(),
  results: z.array(
    z.union([
      z.strictObject({ created: z.array(id).nonempty() }),
      z.strictObject({ updated: z.array(z.int().nonnegative()) }),
    ]),
  ),
});
export type WriteReceipt = z.infer<typeof writeReceipt>;
