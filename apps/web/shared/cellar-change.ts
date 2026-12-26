import { z } from "zod";
import {
  labelRegion,
  note,
  proposal,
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
      beverage.partial().refine(nonempty),
      z.strictObject({ delete: z.literal(true), discardNoteIds: z.array(id).max(32).optional() }),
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
  z.strictObject({ kind: z.literal("create"), type: z.literal("bottle"), fields: stock }),
  z.strictObject({
    kind: z.literal("update"),
    type: z.literal("bottle"),
    id,
    selection: z.enum(["allocated", "identified"]).optional(),
    fields: stock
      .extend({ restore: correction.optional(), void: correction.optional() })
      .refine(nonempty),
  }),
]);
const change = {
  captureId: z.uuid().optional(),
  requestId: z.uuid(),
  expectedRevision: z.string().regex(/^r(?:0|[1-9]\d*)$/u),
};
const review = {
  expectedEffects: z
    .string()
    .regex(/^[\da-f]{64}$/u)
    .optional(),
};
export const datasetSelection = z
  .array(dataset)
  .refine((names) => new Set(names).size === names.length, "Duplicate dataset")
  .meta({ uniqueItems: true });
export const guidedChange = z.strictObject({
  requestId: change.requestId,
  expectedRevision: change.expectedRevision,
  intake: z.strictObject({
    captureId: z.uuid(),
    proposal,
    saveForLater: z.literal(true).optional(),
    baseReviewId: z.uuid().nullable().optional(),
    baseProgress: z.int().positive().optional(),
    note: wording.optional(),
    instruction: wording.optional(),
  }),
});
export const guidedWrite = guidedChange.extend(review);
export type GuidedWrite = z.infer<typeof guidedWrite>;
export const programChange = z.strictObject({
  ...change,
  datasets: datasetSelection,
  code: z.string().regex(/\S/u),
});
export const programWrite = programChange.extend(review);
const browserChange = z.strictObject({ ...change, actions: z.array(cellarAction) });
export const browserWrite = browserChange.extend(review);
export const browserRequest = z.union([
  z.strictObject({ preview: z.union([browserChange, guidedChange]) }),
  browserWrite,
  guidedWrite,
]);
export type CellarAction = z.infer<typeof cellarAction>;
export type CellarChange =
  | GuidedWrite
  | z.infer<typeof programWrite>
  | z.infer<typeof browserWrite>;
