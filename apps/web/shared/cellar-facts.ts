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
export const labelRegion = z
  .strictObject({
    image_index: z.int().min(1).max(4),
    x: z.int().min(0).max(99),
    y: z.int().min(0).max(99),
    width: z.int().min(1).max(100),
    height: z.int().min(1).max(100),
  })
  .refine((r) => r.x + r.width <= 100 && r.y + r.height <= 100);
export const labelSubject = z.strictObject({
  name: wording,
  regions: z.array(labelRegion).min(1).max(16),
  uncertainties: z.array(z.string()),
});
const identity = z.union([
  wording,
  z.null(),
  z.strictObject({
    name: wording,
    details: beverageDetails
      .pick({ brand: true, designation: true, vintage: true, edition: true })
      .optional(),
  }),
]);
const source = z.strictObject({ readingId: z.uuid(), region: labelRegion }).optional();
function groups<T extends z.ZodType>(part: T) {
  return z
    .array(
      z.strictObject({
        beverage: identity.optional(),
        selectionVersion: z.uuid().optional(),
        bottles: z.array(part).min(1).max(32),
      }),
    )
    .min(1)
    .max(32);
}
export const proposal = z.discriminatedUnion("intent", [
  z.strictObject({
    intent: z.literal("add"),
    locationId: wording.nullable(),
    groups: groups(
      z.strictObject({
        quantity: z.int().min(1).max(32),
        volumeMl: z.number().positive().optional(),
        source,
      }),
    ),
  }),
  z.strictObject({
    intent: z.literal("identify"),
    groups: groups(z.strictObject({ bottleIds: z.array(wording).min(1).max(32), source })),
  }),
]);
export type Proposal = z.infer<typeof proposal>;
export function reviewSources(review?: Proposal): NonNullable<z.infer<typeof source>>[] {
  const sources = [];
  for (const group of review?.groups ?? [])
    for (const part of group.bottles) if (part.source) sources.push(part.source);
  return sources;
}
export const note = z.strictObject({
  text: wording,
  instruction: z.literal(true).optional(),
  evidence: z
    .strictObject({
      captureId: z.uuid(),
      readingId: z.uuid().optional(),
      region: labelRegion.optional(),
    })
    .optional(),
  review: z.strictObject({ version: z.literal(1), proposal }).optional(),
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
export const annotationBody = { note, observation, assessment };
