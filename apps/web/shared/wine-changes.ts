import { z } from "zod";
import { wineFactsResourceSchema } from "./catalogue-resources.ts";
import { entityIdSchema } from "./entity-id.ts";
import { readPageSchema } from "./read-pagination.ts";

// Project only independently editable label facts. Private operation inputs,
// notes and coupled changes to producer, title and composition stay off this read.
export const recordedFactsSchema = wineFactsResourceSchema
  .pick({
    vintageYear: true,
    vintageStatus: true,
    classification: true,
    country: true,
    wineType: true,
    wineColor: true,
    alcoholPercent: true,
  })
  .partial();
export type RecordedFacts = z.infer<typeof recordedFactsSchema>;
// Audit snapshots contain raw columns. Mirror the read projection for
// pre-migration writers which saved a year with the default unknown status.
const snapshot = recordedFactsSchema.transform((facts) => {
  if (facts.vintageYear !== undefined)
    facts.vintageStatus =
      facts.vintageYear === null
        ? facts.vintageStatus === "non_vintage"
          ? "non_vintage"
          : "unknown"
        : "year";
  return facts;
});
const changeSchema = z.object({
  id: z.string(),
  recordedAt: z.string(),
  from: entityIdSchema,
  to: entityIdSchema,
  before: snapshot,
  after: snapshot,
  affected: z.number().int().nonnegative(),
  comparedCaptureId: entityIdSchema.nullable(),
});
export const wineChangesPageSchema = readPageSchema.extend({
  data: z.array(changeSchema).readonly(),
});
export type WineChange = z.infer<typeof changeSchema>;
