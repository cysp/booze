import { z } from "zod";
import { wineInputSchema } from "./catalogue-inputs.ts";
import { entityIdSchema } from "./entity-id.ts";
import { wineOptionSchema } from "./wine-options.ts";

export const wineMatchesQuerySchema = z.object({
  siteId: entityIdSchema,
  wine: wineInputSchema,
});
export type WineMatchesQuery = z.infer<typeof wineMatchesQuerySchema>;

export const wineMatchLimit = 5;
export const wineMatchFields = [
  "wineryName",
  "brandName",
  "designation",
  "grapeVarieties",
  "appellation",
  "vintage",
] as const;
export const wineMatchFieldLabels = {
  wineryName: "Winery",
  brandName: "Brand",
  designation: "Designation",
  grapeVarieties: "Grapes",
  appellation: "Appellation",
  vintage: "Vintage",
} satisfies Record<(typeof wineMatchFields)[number], string>;

const wineMatchSchema = wineOptionSchema
  .unwrap()
  .extend({
    wineVintageId: entityIdSchema,
    siteId: entityIdSchema,
    brandName: z.string().nullable(),
    designation: z.string().nullable(),
    appellation: z.string().nullable(),
    matchedFields: z.array(z.enum(wineMatchFields)).min(2).readonly(),
  })
  .readonly();

export type WineMatch = z.infer<typeof wineMatchSchema>;
export const wineMatchesResponseSchema = z
  .object({
    data: z.array(wineMatchSchema).max(wineMatchLimit).readonly(),
  })
  .readonly();
