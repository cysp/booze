import { z } from "zod";
import { bottleInputSchema, wineInputSchema } from "../shared/catalogue-inputs.ts";
import {
  captureReviewCandidateSchema,
  copiedWineNames,
  firstBottleDefaults,
  type CaptureReviewCandidate,
} from "../shared/capture-review.ts";
import {
  copiedNameFieldsSchema,
  type CaptureReviewCandidateResource,
} from "../shared/capture-resources.ts";

export const extractedCandidateSchema = z.object({
  // Historical extraction facts can require correction before they meet today's input schema.
  wine: z.record(z.string(), z.unknown()),
  bottle: z.record(z.string(), z.unknown()),
});
// A correction can clear a field explicitly. Omission keeps the current draft value.
export const captureCorrectionSchema = z
  .strictObject({
    copiedNameFields: copiedNameFieldsSchema,
    wine: z
      .object(wineInputSchema.shape)
      .partial()
      .extend({
        wineryName: wineInputSchema.shape.wineryName.nullable().optional(),
        grapeVarieties: wineInputSchema.shape.grapeVarieties.nullable(),
        vintageStatus: wineInputSchema.shape.vintageStatus.nullable(),
      })
      .strict()
      .optional(),
    bottle: z
      .strictObject({
        bottleNumber: bottleInputSchema.shape.bottleNumber.nullable(),
        volumeMl: bottleInputSchema.shape.volumeMl.nullable(),
        barcode: bottleInputSchema.shape.barcode.nullable(),
        lotCode: bottleInputSchema.shape.lotCode.nullable(),
        notes: bottleInputSchema.shape.notes.nullable(),
      })
      .optional(),
  })
  .refine(
    (candidate) =>
      Object.keys(candidate.wine ?? {}).length + Object.keys(candidate.bottle ?? {}).length > 0,
    "Supply at least one correction.",
  );

type CaptureCorrections = z.infer<typeof captureCorrectionSchema>;

export function applyCaptureCorrections(
  original: unknown,
  saved: CaptureReviewCandidateResource | null,
  changes: CaptureCorrections,
  intakeNote?: string | null,
): CaptureReviewCandidate {
  const extracted = extractedCandidateSchema.safeParse(original);
  const base = saved ?? (extracted.success ? extracted.data : null);
  const wine: Record<string, unknown> = { ...base?.wine, ...changes.wine };
  const copiedNameFields = copiedWineNames(original, saved).filter(
    (key) =>
      changes.wine?.[key] === undefined ||
      (changes.copiedNameFields?.includes(key) === true &&
        changes.wine[key] === wine["designation"]),
  );
  for (const key of copiedNameFields) wine[key] = wine["designation"];

  if (wine["wineryName"] === null) wine["wineryName"] = "";
  if (wine["grapeVarieties"] === null) wine["grapeVarieties"] = [];
  if (changes.wine) applyVintageCorrection(wine, changes.wine);
  const bottle = Object.fromEntries(
    Object.entries({
      ...base?.bottle,
      ...firstBottleDefaults(saved, intakeNote),
      ...changes.bottle,
    }).filter(([, value]) => value !== null),
  );
  return captureReviewCandidateSchema.parse({
    wine,
    bottle,
    ...("baseName" in wine || "displayName" in wine ? { copiedNameFields } : {}),
  });
}

function applyVintageCorrection(
  wine: Record<string, unknown>,
  changes: NonNullable<CaptureCorrections["wine"]>,
): void {
  if (changes.vintageStatus === null) delete wine["vintageStatus"];
  if (
    changes.vintageStatus !== undefined &&
    changes.vintageStatus !== "year" &&
    changes.vintageYear === undefined
  )
    wine["vintageYear"] = null;
  if (
    changes.vintageYear !== undefined &&
    changes.vintageStatus === undefined &&
    wine["vintageStatus"] !== undefined
  )
    wine["vintageStatus"] = changes.vintageYear === null ? "unknown" : "year";
}
