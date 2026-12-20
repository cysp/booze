import { z } from "zod";
import { readPageSchema } from "./read-pagination.ts";
import { stockActionSchema } from "./stock-actions.ts";

export const stockActivityPageSchema = readPageSchema.extend({
  data: z
    .array(
      z.object({
        id: z.uuid(),
        siteId: z.string(),
        createdAt: z.string(),
        action: stockActionSchema,
        quantity: z.number().int().positive(),
        undone: z.boolean(),
        filtered: z.boolean(),
        wine: z.string().nullable(),
        rack: z.boolean(),
        locationId: z.string().nullable(),
        volumeMl: z.number().nullable(),
      }),
    )
    .readonly(),
});
