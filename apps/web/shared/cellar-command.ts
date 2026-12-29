import { z } from "zod";
import { correction, edits, maximumActions, removal } from "./cellar-change.ts";
import {
  assessment,
  beverageDetails,
  bottleDetails,
  labelRegion,
  note,
  observation,
  purchase,
  subjectType,
  wording,
} from "./cellar-facts.ts";
import { entityIdSchema as id } from "./entity-id.ts";

export { maximumActions };
const base = { requestId: z.uuid(), expectedRevision: id.nullable() };
const list = <T extends z.ZodType>(entry: T) => z.array(entry).min(1).max(maximumActions);
const ids = list(id);
const quantity = z.int().min(1).max(maximumActions);
const volume = z.number().positive();
const beverage = z.strictObject({ name: wording, details: beverageDetails.optional() });
const beverageEdit = { name: wording.optional(), details: edits(beverageDetails) };
const evidence = z.strictObject({
  captureId: z.uuid(),
  selectionVersion: z.uuid(),
  readingId: z.uuid().optional(),
  region: labelRegion.optional(),
});
const add = z.strictObject({
  quantity,
  volumeMl: volume.optional(),
  locationId: id.optional(),
  position: wording.optional(),
  reservedFor: wording.optional(),
  bottleNumber: wording.optional(),
  details: bottleDetails.optional(),
  purchase: purchase.optional(),
  removal: removal.optional(),
});
const registration = z.strictObject({
  beverage: z.union([z.strictObject({ id }), z.strictObject({ create: beverage })]).nullable(),
  action: z.union([
    z.strictObject({ add }),
    z.strictObject({ identify: z.strictObject({ bottleIds: ids }) }),
  ]),
  evidence: evidence.optional(),
});

const exact = z.strictObject({ bottleIds: ids });
const allocate = z.strictObject({
  quantity,
  match: z.strictObject({
    beverageId: id,
    locationId: id.nullish(),
    volumeMl: volume.nullish(),
    lot: wording.nullish(),
    packaging: wording.nullish(),
    withinBottleIds: z.array(id).nonempty().optional(),
  }),
});

const releaseReservation = z.literal(true).optional();
const specific = correction.extend({ corrects: id });
const change = z.union([
  z.strictObject({
    target: z.union([exact, allocate]),
    action: z.union([
      z.strictObject({
        set: z
          .strictObject({
            locationId: id.nullish(),
            position: wording.nullish(),
            reservedFor: wording.nullish(),
            volumeMl: volume.nullish(),
            bottleNumber: wording.nullish(),
            details: edits(bottleDetails),
            purchase: edits(purchase),
          })
          .refine((v) => Object.keys(v).length > 0),
      }),
      z.strictObject({ remove: removal.extend({ releaseReservation }) }),
    ]),
  }),
  z.strictObject({
    target: exact,
    action: z.union([
      z.strictObject({ restore: specific }),
      z.strictObject({
        correctRemoval: specific
          .extend({ outcome: removal.shape.outcome.optional(), occurredOn: z.iso.date().nullish() })
          .refine((v) => v.outcome !== undefined || v.occurredOn !== undefined),
      }),
      z.strictObject({ void: specific.extend({ releaseReservation }) }),
      z.strictObject({
        reassign: z.strictObject({ expectedBeverageId: id, beverageId: id.nullable() }),
      }),
    ]),
  }),
]);

const location = z.strictObject({ name: wording });
const subject = z.strictObject({ type: subjectType, id });
const annotation = z.union([
  z.strictObject({ note: note.extend({ subjects: z.array(subject).min(1).max(12).optional() }) }),
  z.strictObject({ observation: observation.safeExtend({ subject }) }),
  z.strictObject({
    assessment: assessment.safeExtend({
      subject: subject.extend({ type: z.enum(["beverage", "bottle"]) }),
    }),
  }),
  z.strictObject({ editNote: correction.extend({ id, text: wording }) }),
  z.strictObject({
    withdraw: correction.extend({ id, type: z.enum(["note", "observation", "assessment"]) }),
  }),
]);

// HTTP pairs a command with the exact arguments advertised by its MCP tool.
export const commands = {
  register_bottles: z.strictObject({ ...base, entries: list(registration) }),
  change_bottles: z.strictObject({ ...base, changes: list(change) }),
  edit_beverages: z.strictObject({
    ...base,
    changes: list(
      z.union([
        z.strictObject({ create: beverage }),
        z.strictObject({
          edit: z
            .strictObject({ id, ...beverageEdit })
            .refine((v) => v.name !== undefined || v.details !== undefined),
        }),
      ]),
    ),
  }),
  edit_locations: z.strictObject({
    ...base,
    changes: list(
      z.union([
        z.strictObject({ create: location }),
        z.strictObject({ rename: location.extend({ id }) }),
      ]),
    ),
  }),
  annotate: z.strictObject({ ...base, entries: list(annotation) }),
  repair_beverages: z.strictObject({
    ...base,
    action: z.union([
      z.strictObject({ merge: z.strictObject({ intoId: id, fromIds: ids, ...beverageEdit }) }),
      z.strictObject({ delete: z.strictObject({ ids }) }),
    ]),
  }),
};
function envelope<K extends keyof typeof commands>(command: K) {
  return z.strictObject({ command: z.literal(command), arguments: commands[command] });
}
export const cellarCommand = z.discriminatedUnion("command", [
  envelope("register_bottles"),
  envelope("change_bottles"),
  envelope("edit_beverages"),
  envelope("edit_locations"),
  envelope("annotate"),
  envelope("repair_beverages"),
]);
export type CellarCommand = z.infer<typeof cellarCommand>;
export type CommandInput<K extends keyof typeof commands> = z.infer<(typeof commands)[K]>;
export const commandReceipt = z.strictObject({
  requestId: z.uuid(),
  command: z.object(commands).keyof(),
  revision: id.nullable(),
  results: z.array(
    z.strictObject({
      selection: z.enum(["exact", "allocated"]).optional(),
      bottleIds: z.array(id).optional(),
      beverageIds: z.array(id).optional(),
      locationIds: z.array(id).optional(),
      annotationIds: z.array(id).optional(),
    }),
  ),
});
export type CommandReceipt = z.infer<typeof commandReceipt>;
