import { z } from "zod";
import { bottleResourceSchema } from "./catalogue-resources.ts";
import { entityIdSchema } from "./entity-id.ts";
import { rackSourceSchema } from "./stock-actions.ts";

export const rackCheckInput = rackSourceSchema.extend({
  tracked: z.array(entityIdSchema).default([]),
});
export const rackBottleSchema = bottleResourceSchema
  .unwrap()
  .pick({
    id: true,
    wineVintageId: true,
    wineryName: true,
    displayName: true,
    vintageLabel: true,
    vintageStatus: true,
    volumeMl: true,
    storageLocationId: true,
    positionHint: true,
    bottleNumber: true,
    bottleNotes: true,
    barcode: true,
    lotCode: true,
    region: true,
  })
  .extend({
    reservedFor: z.string().nullable(),
    stockRevision: z.number().int().nonnegative(),
  });
export type RackBottle = z.infer<typeof rackBottleSchema>;
export const rackCheckSchema = rackSourceSchema.extend({
  canEdit: z.boolean(),
  stockKey: z.string().min(1),
  bottles: z.array(rackBottleSchema.extend({ ordinary: z.boolean() })).readonly(),
});
export type RackCheck = z.infer<typeof rackCheckSchema>;
