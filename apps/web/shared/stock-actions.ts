import { z } from "zod";
import { entityIdSchema } from "./entity-id.ts";

export const removalReasons = ["given_away", "broken", "sold", "missing"] as const;

export const stockActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("drink"), occurredOn: z.iso.date().optional() }),
  z
    .strictObject({
      kind: z.literal("move"),
      storageLocationId: entityIdSchema.nullable(),
      needsPutAway: z.boolean().optional(),
    })
    .refine((move) => move.needsPutAway !== true || move.storageLocationId === null, {
      message: "Choose a location or put away later.",
    }),
  z.strictObject({ kind: z.literal("reserve"), reservedFor: z.string().trim().min(1).max(160) }),
  z.strictObject({ kind: z.literal("release") }),
  z.strictObject({
    kind: z.literal("remove"),
    occurredOn: z.iso.date().optional(),
    reason: z.enum(removalReasons),
  }),
  z.strictObject({
    kind: z.literal("count"),
    observed: z.number().int().nonnegative(),
    note: z.string().trim().max(1000).optional(),
  }),
]);

export const rackSourceSchema = z.strictObject({ siteId: entityIdSchema, rackId: entityIdSchema });
const rackLineSchema = z.strictObject({
  pick: z.literal("rack"),
  rackId: entityIdSchema,
  stockKey: z.string().min(1),
  quantity: z.number().int().positive(),
});
export const rackPreviewSchema = z.object({
  line: rackLineSchema,
  wineCount: z.number().int().positive(),
  sizes: z.array(z.object({ volumeMl: z.number(), quantity: z.number().int().positive() })),
  reserved: z.number().int().nonnegative(),
  marked: z.number().int().nonnegative(),
  positioned: z.number().int().nonnegative(),
});
export type RackPreview = z.infer<typeof rackPreviewSchema>;

export const stockLineSchema = z.union([
  rackLineSchema,
  z.strictObject({
    wineVintageId: entityIdSchema,
    storageLocationId: entityIdSchema.nullable(),
    volumeMl: z.number().int(),
    stockKey: z.string().min(1),
    quantity: z.number().int().positive(),
    pick: z.enum(["ordinary", "all", "reserved"]),
  }),
  z.strictObject({ id: entityIdSchema, stockRevision: z.number().int().nonnegative() }),
]);

const operation = { operationId: z.uuid(), siteId: entityIdSchema };
export const stockCommandSchema = z.union([
  z.strictObject({
    ...operation,
    expectedRack: z
      .strictObject({ rackId: entityIdSchema, stockKey: z.string().min(1) })
      .optional(),
    filters: z.record(z.string(), z.string()),
    lines: z.array(stockLineSchema).min(1).readonly(),
    action: stockActionSchema,
  }),
  z.strictObject({ ...operation, undoOf: z.uuid() }),
]);
export const stockReceiptSchema = z.strictObject({
  ...operation,
  quantity: z.number().int().positive(),
});

export type StockAction = z.infer<typeof stockActionSchema>;
export type StockLine = z.infer<typeof stockLineSchema>;
export type StockCommand = z.infer<typeof stockCommandSchema>;
export type StockReceipt = z.infer<typeof stockReceiptSchema>;
