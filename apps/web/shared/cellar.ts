import { selection } from "./cellar-capture.ts";
import { z } from "zod";
import {
  labelSubject,
  subjectType,
  annotationBody,
  note,
  beverageDetails,
  bottleDetails,
  purchase,
} from "./cellar-facts.ts";
import { history } from "./cellar-history.ts";
import { entityIdSchema as id } from "./entity-id.ts";

// Strip unlisted fields at every level before either lookup or execution.
const year = z.int().nullable().describe("integer calendar year, null if unknown");
const annotation = z.object({
  id,
  author: z.string(),
  recordedAt: z.iso.datetime(),
  current: z.boolean(),
  subjects: z.array(z.object({ type: subjectType, id })),
});
const annotationRows = <T extends z.ZodObject>(body: T) =>
  z.array(
    z.discriminatedUnion("kind", [
      annotation.extend({ kind: z.literal("note"), body }),
      annotation.extend({ kind: z.literal("assessment"), body: annotationBody.assessment }),
      annotation.extend({ kind: z.literal("observation"), body: annotationBody.observation }),
    ]),
  );
export const cellarDatasets = z.object({
  history,
  readings: z.array(
    z.object({
      id,
      captureId: id,
      evidenceIds: z.array(id),
      current: z.boolean(),
      ready: z.boolean(),
      failed: z.boolean(),
      model: z.string().nullable(),
      subjects: z.array(labelSubject).nullable(),
      warnings: z.array(z.string()).nullable(),
      lines: z.array(z.string()).nullable(),
      images: z
        .array(z.object({ image_index: z.int(), text: z.string(), notes: z.array(z.string()) }))
        .nullable(),
    }),
  ),
  evidence: z.array(
    z.object({
      id,
      captureId: id,
      recordedAt: z.iso.datetime(),
      withdrawn: z.boolean(),
      removal: z.enum(["pending", "removed"]).nullable(),
      selection: selection.optional(),
      sequence: z.int(),
      ordinal: z.int(),
      contentType: z.string(),
      sizeBytes: z.int(),
      bottleIds: z.array(id),
    }),
  ),
  annotations: annotationRows(annotationBody.note),
  beverages: z.array(z.object({ id, name: z.string(), details: beverageDetails.nullable() })),
  purchases: z.array(z.object({ id, purchase })),
  locations: z.array(z.object({ id, name: z.string() })),
  bottles: z.array(
    z.object({
      id,
      beverageId: id.nullable().describe("null if unidentified"),
      locationId: id.nullable().describe("null if unplaced"),
      position: z.string().nullable().describe("null if unknown"),
      bottleNumber: z.string().nullable().describe("null if unnumbered"),
      volumeMl: z.number().positive().nullable().describe("labelled mL, null if unknown"),
      status: z.enum(["inStock", "consumed", "removed", "void"]),
      details: bottleDetails.nullable().optional(),
      opened: z.boolean().optional(),
      reserved: z.boolean(),
      eligibleForAllocation: z.boolean(),
    }),
  ),
  operations: z.array(
    z.object({
      id,
      imported: z
        .boolean()
        .optional()
        .describe("Imported baseline, never a delivery or arrival date"),
      revision: z.string().min(1),
      recordedAt: z.iso.datetime(),
      affected: z
        .array(
          z.object({
            type: z.enum(["bottle", "beverage", "location", "evidence", "annotation"]),
            id,
          }),
        )
        .nonempty(),
    }),
  ),
  reservations: z.array(z.object({ id, reservedFor: z.string() })),
  assessments: z
    .array(
      z.object({
        id,
        current: z.boolean(),
        subject: z.object({ type: z.enum(["beverage", "bottle"]), id }),
        drinkingWindow: z
          .object({ fromYear: year, toYear: year })
          .nullable()
          .describe("null if no window"),
      }),
    )
    .refine(
      (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
      "An assessment must have one subject",
    ),
});
// Archives and exact lookups span all bottle states. Programs request stock by lifecycle.
export const dataset = cellarDatasets.keyof();
export type CellarData = z.infer<typeof cellarDatasets>;
const stock = {
  currentStock: cellarDatasets.shape.bottles,
  pastStock: cellarDatasets.shape.bottles,
};
const program = cellarDatasets
  .omit({ bottles: true })
  .extend({ ...stock, annotations: annotationRows(note) });
export const programDataset = program.keyof();
export const programDatasets = program.shape;
export const selectedDatasets = cellarDatasets.extend(stock).partial();
export type SelectedDatasets = z.infer<typeof selectedDatasets>;
export type Dataset = keyof SelectedDatasets;
