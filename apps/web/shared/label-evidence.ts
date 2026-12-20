import { z } from "zod";
import { entityIdSchema } from "./entity-id.ts";
import { readPageSchema } from "./read-pagination.ts";

export const labelPreviewSchema = z
  .object({
    captureId: entityIdSchema,
    imageAssetId: entityIdSchema,
  })
  .readonly();
export type LabelPreview = z.infer<typeof labelPreviewSchema>;

export const labelEvidenceSchema = z
  .object({
    captureId: entityIdSchema,
    createdAt: z.string(),
    scope: z.enum(["bottle", "wine", "both"]),
    // The wine accepted at import, which may differ from the bottle's current wine.
    wineVintageId: entityIdSchema,
    imageCount: z.number().int().positive(),
    quantity: z.number().int().positive(),
  })
  .readonly();
export type LabelEvidence = z.infer<typeof labelEvidenceSchema>;

export const labelEvidencePageSchema = readPageSchema
  .extend({
    data: z.array(labelEvidenceSchema).readonly(),
  })
  .readonly();
export type LabelEvidencePage = z.infer<typeof labelEvidencePageSchema>;
