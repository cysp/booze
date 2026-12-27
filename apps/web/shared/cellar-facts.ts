import { MAX_CAPTURE_FILES } from "./cellar-capture.ts";
import { z } from "zod";

export const wording = z.string().regex(/\S/u);
const year = z.int().min(1).max(9999);
const identifier = z.strictObject({ scheme: wording, value: wording });
const percentage = z.number().min(0).max(100);
export const beverageDetails = z.strictObject({
  brand: wording.optional(),
  designation: wording.optional(),
  origin: wording.optional(),
  vintage: z.union([year, z.literal("NV")]).optional(),
  edition: wording.optional(),
  percentageOfAlcoholByVolume: percentage.optional(),
  parties: z
    .array(
      z.strictObject({ name: wording, role: wording, identifiers: z.array(identifier).optional() }),
    )
    .optional(),
  identifiers: z.array(identifier.extend({ scope: z.enum(["product", "release"]) })).optional(),
  classifications: z
    .array(
      z.strictObject({
        vocabulary: wording,
        term: wording,
        code: wording.optional(),
        edition: wording.optional(),
      }),
    )
    .optional(),
  composition: z
    .array(z.strictObject({ variety: wording, percentage: percentage.optional() }))
    .optional(),
  source: wording.optional(),
});
export const bottleDetails = z.strictObject({
  packaging: wording.optional(),
  lot: wording.optional(),
  identifiers: z
    .array(identifier.extend({ scope: z.enum(["tradeItem", "lot", "instance"]) }))
    .optional(),
  arrivedOn: z.iso.date().optional(),
});
export const purchase = z
  .strictObject({
    seller: wording.optional(),
    purchasedOn: z.iso.date().optional(),
    unitPrice: z
      .strictObject({
        value: z.string().regex(/^\d+(?:\.\d+)?$/u),
        currency: z.string().regex(/^[A-Z]{3}$/u),
      })
      .optional(),
  })
  .refine((p) => Object.keys(p).length > 0);

export const subjectType = z.enum(["beverage", "bottle", "location"]);
// W3C media fragments use percentage coordinates from the upper left.
// image_index is one-based within a specific, immutable ordered reading.
const coordinates = z.strictObject({
  image_index: z.int().min(1).max(MAX_CAPTURE_FILES),
  x: z.int().min(0).max(99),
  y: z.int().min(0).max(99),
  width: z.int().min(1).max(100),
  height: z.int().min(1).max(100),
});
export const labelRegion = coordinates.refine((r) => r.x + r.width <= 100 && r.y + r.height <= 100);
function labelSubjectWith(region: typeof labelRegion) {
  return z.strictObject({
    name: wording,
    regions: z.array(region).min(1).max(16),
    uncertainties: z.array(z.string()),
  });
}
export const labelSubject = labelSubjectWith(labelRegion);
// Only model estimates may cross an edge. Intersect them with the image once
// before publication. Stored readings and citations still require exact bounds.
export const modelLabelSubject = labelSubjectWith(
  coordinates.overwrite((r) => ({
    ...r,
    width: Math.min(r.width, 100 - r.x),
    height: Math.min(r.height, 100 - r.y),
  })),
);
export const note = z.strictObject({
  text: wording,
  evidence: z
    .strictObject({
      captureId: z.uuid(),
      readingId: z.uuid().optional(),
      region: labelRegion.optional(),
    })
    .optional(),
});
export const observation = z
  .strictObject({
    opened: z.literal(true).optional(),
    remainingMl: z.number().nonnegative().optional(),
    count: z.int().nonnegative().optional(),
    observedOn: z.iso.date().optional(),
    source: wording.optional(),
  })
  .refine((v) => [v.opened, v.remainingMl, v.count].filter((n) => n !== undefined).length === 1);
const window = z
  .strictObject({ fromYear: year.nullable().optional(), toYear: year.nullable().optional() })
  .refine(
    (w) =>
      (w.fromYear ?? w.toYear) !== undefined &&
      (w.fromYear ?? w.toYear) !== null &&
      (w.fromYear ?? 0) <= (w.toYear ?? 9999),
  );
export const assessment = z
  .strictObject({
    text: wording.optional(),
    reviewer: wording.optional(),
    source: wording.optional(),
    assessedOn: z.iso.date().optional(),
    drinkingWindow: window.optional(),
    rating: z.strictObject({ value: wording, scale: wording.optional() }).optional(),
    award: z
      .strictObject({ competition: wording, distinction: wording, year: year.optional() })
      .optional(),
  })
  .refine((a) => [a.text, a.rating, a.award, a.drinkingWindow].some((v) => v !== undefined));
// The retired flag protects historical records during edits and backup only.
export const annotationBody = {
  note: note.extend({ instruction: z.literal(true).optional() }),
  observation,
  assessment,
};
