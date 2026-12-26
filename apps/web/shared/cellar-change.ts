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
import { dataset } from "./cellar.ts";
import { entityIdSchema as id } from "./entity-id.ts";

export const maximumActions = 32;
const reference = z.union([id, z.strictObject({ created: z.int().nonnegative() })]);
export const correction = z.strictObject({ corrects: id, reason: wording });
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
function edits<S extends z.ZodRawShape>(
  schema: z.ZodObject<S>,
): z.ZodOptional<
  z.ZodNullable<z.ZodObject<{ [K in keyof S]: z.ZodOptional<z.ZodNullable<S[K]>> }>>
>;
function edits(schema: z.ZodObject<Record<string, z.ZodType>>) {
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
    fields: z.strictObject({ text: wording, corrects: id }),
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
      z.strictObject({
        delete: z.literal(true),
        discardNoteIds: z.array(id).max(maximumActions).optional(),
        detachNoteIds: z.array(id).max(maximumActions).optional(),
      }),
    ]),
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
        restore: correction.optional(),
        void: correction.optional(),
      })
      .refine(nonempty),
  }),
]);
const change = {
  captureId: z.uuid().optional(),
  requestId: z.uuid(),
  expectedRevision: z.string().regex(/^r(?:0|[1-9]\d*)$/u),
};
export const datasetSelection = z
  .array(dataset)
  .refine((names) => new Set(names).size === names.length, "Duplicate dataset")
  .meta({ uniqueItems: true });
export const cellarWrite = z.strictObject({ ...change, actions: z.array(cellarAction) });
export type CellarAction = z.infer<typeof cellarAction>;
export type CellarChange = z.infer<typeof cellarWrite>;

export function actionSize(action: CellarAction): number {
  if (action.type !== "bottle") return 1;
  return action.kind === "create" ? (action.quantity ?? 1) : action.ids.length;
}

export const writeReceipt = z.strictObject({
  operationId: z.string().nullable(),
  revision: z.string(),
  changed: z.int().nonnegative(),
  updated: z.array(
    z.strictObject({
      index: z.int().nonnegative(),
      members: z.array(z.int().nonnegative()),
    }),
  ),
  created: z.array(
    z.strictObject({
      index: z.int().nonnegative(),
      type: z.enum(["location", "bottle", "beverage", "annotation"]),
      id: z.string(),
    }),
  ),
});
