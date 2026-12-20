import { z } from "zod";
import { readPageSchema } from "./read-pagination.ts";

// Only physical facts belong on a member's timeline. Keep the projection
// independent of private operation inputs, audit entries and sibling bottles.
export const placementSchema = z.object({
  storageLocationId: z.string().nullable(),
  positionHint: z.string().nullish().default(null),
  needsPutAway: z.boolean().default(false),
  reservedFor: z.string().nullish().default(null),
});
export type Placement = z.infer<typeof placementSchema>;
// An absent ID means the recorded location cannot be identified. Null
// means the writer explicitly recorded an unassigned bottle.
export const historyStateSchema = placementSchema.extend({
  storageLocationId: z.string().nullable().optional(),
  status: z.string().nullable(),
});
const changeSchema = z.strictObject({
  id: z.string(),
  recordedAt: z.string(),
  occurredOn: z.iso.date().nullable(),
  selection: z.enum(["individual", "quantity", "rack", "location"]),
  reversal: z.boolean(),
  before: historyStateSchema,
  after: historyStateSchema,
  reassignment: z
    .strictObject({ from: z.string().nullable(), to: z.string().nullable() })
    .nullable(),
});
export type BottleChange = z.infer<typeof changeSchema>;
export const bottleHistoryPageSchema = readPageSchema.extend({
  acquisition: z.strictObject({
    acquiredAt: z.string().nullable(),
    supplier: z.string().nullable(),
    recordedAt: z.string(),
    delivery: z.boolean(),
    initial: placementSchema
      .extend({ quantity: z.number(), groupSize: z.number(), split: z.boolean() })
      .nullable(),
  }),
  data: z.array(changeSchema).readonly(),
});
export type BottleHistoryPage = z.infer<typeof bottleHistoryPageSchema>;
