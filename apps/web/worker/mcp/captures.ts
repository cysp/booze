import type { CellarToolRegistration } from "./server.ts";
import { z } from "zod";
import { captureSummarySchema } from "../../shared/capture-read-resources.ts";
import { captureReviewCandidateResourceSchema } from "../../shared/capture-resources.ts";
import {
  applyCaptureCorrections,
  captureCorrectionSchema,
  extractedCandidateSchema,
} from "../capture-corrections.ts";
import { candidateValidationIssueSchema } from "../../shared/catalogue-inputs.ts";
import { entityIdSchema } from "../../shared/entity-id.ts";
import { getBottleCapture, listBottleCaptures, saveCaptureReview } from "../capture-store.ts";
import { toolJson } from "./pagination.ts";
import { paginationInputSchema, paginationOutputSchema } from "./schemas.ts";

const captureFields = captureSummarySchema
  .unwrap()
  .pick({
    siteId: true,
    siteName: true,
    storageLocationId: true,
    storageLocationName: true,
    positionHint: true,
    status: true,
    quantity: true,
    createdAt: true,
  })
  .extend({ captureId: entityIdSchema });

const validationIssuesSchema = z.object({
  validationIssues: z.array(candidateValidationIssueSchema),
});
const reviewStateSchema = z.object({
  reviewRevision: z.number().int().nonnegative(),
  status: z.string(),
});

export function registerCaptureTools(
  {
    database,
    server,
    userId,
    readOnlyToolAnnotations,
    writeToolAnnotations,
  }: CellarToolRegistration,
  confirmationUrl: (id: string, revision: number) => string,
): void {
  server.registerTool(
    "cellar.list_captures",
    {
      title: "List photo captures",
      description:
        "List authorised photo captures, newest first. Includes processing and unimported captures by default.",
      annotations: readOnlyToolAnnotations,
      inputSchema: z.strictObject({
        view: z.enum(["action", "all"]).default("action"),
        ...paginationInputSchema,
      }),
      outputSchema: { captures: z.array(captureFields), ...paginationOutputSchema },
    },
    async (input) => {
      const page = await listBottleCaptures({ database, userId, query: input });
      const captures = page.data.map((row) => captureFields.parse({ ...row, captureId: row.id }));
      return toolJson({
        captures,
        hasMore: page.nextPageToken !== null,
        limit: input.limit,
        nextPageToken: page.nextPageToken,
        returnedCount: captures.length,
      });
    },
  );

  server.registerTool(
    "cellar.get_capture_review",
    {
      title: "Get a photo capture draft",
      description:
        "Read the saved draft, original extracted wine and bottle facts, and original extraction issues. Use the saved candidate when present. A human confirms the reviewed wine and quantity in the browser's Captures screen.",
      annotations: readOnlyToolAnnotations,
      inputSchema: z.strictObject({ captureId: entityIdSchema }),
      outputSchema: captureFields.extend({
        intakeNote: z
          .string()
          .nullable()
          .describe(
            "Original intake note. Applies to bottle one until a saved review replaces it.",
          ),
        reviewRevision: reviewStateSchema.shape.reviewRevision,
        reviewCandidate: captureReviewCandidateResourceSchema.nullable(),
        extractedCandidate: extractedCandidateSchema.nullable(),
        extractionIssues: z.array(candidateValidationIssueSchema),
        confirmationUrl: z
          .url()
          .describe("Open Captures here to review the wine and quantity in the browser."),
      }).shape,
    },
    async ({ captureId }) => {
      const capture = await getBottleCapture({ captureId, database, userId });
      const extraction = capture.latestRun?.importCandidate;
      const extracted = extractedCandidateSchema.safeParse(extraction);
      const issues = validationIssuesSchema.safeParse(extraction);
      return toolJson({
        ...captureFields.parse({ ...capture, captureId }),
        intakeNote: capture.intakeNote ?? null,
        reviewRevision: capture.reviewRevision,
        reviewCandidate: capture.reviewCandidate,
        extractedCandidate: extracted.success ? extracted.data : null,
        extractionIssues: issues.success ? issues.data.validationIssues : [],
        confirmationUrl: confirmationUrl(captureId, capture.reviewRevision),
      });
    },
  );

  server.registerTool(
    "cellar.save_capture_review",
    {
      title: "Save photo capture corrections",
      description:
        "Correct individual wine or bottle fields at the expected revision. Omitted fields retain their saved or extracted values. Use null to clear a field. Correcting the designation also updates names copied from it. Saving creates no stock. Direct the user to Captures in the browser to confirm this capture.",
      annotations: writeToolAnnotations,
      inputSchema: z.strictObject({
        captureId: entityIdSchema,
        expectedRevision: reviewStateSchema.shape.reviewRevision,
        candidate: captureCorrectionSchema,
      }),
      outputSchema: {
        captureId: entityIdSchema,
        siteId: entityIdSchema,
        before: reviewStateSchema,
        after: reviewStateSchema,
        changed: z.boolean(),
        affectedRecordCount: z.number().int(),
        confirmationUrl: z
          .url()
          .describe("Open Captures here to review the wine and quantity in the browser."),
      },
    },
    async ({ captureId, expectedRevision, candidate: changes }) => {
      const capture = await getBottleCapture({ captureId, database, userId });
      if (capture.reviewRevision !== expectedRevision)
        throw new Error("Capture changed. Read its current review before saving.");
      const candidate = applyCaptureCorrections(
        capture.latestRun?.importCandidate,
        capture.reviewCandidate,
        changes,
        capture.intakeNote,
      );
      const result = await saveCaptureReview(
        { database, userId, source: "mcp" },
        { captureId, expectedRevision, candidate },
      );
      return toolJson({
        ...result,
        confirmationUrl: confirmationUrl(captureId, result.after.reviewRevision),
      });
    },
  );
}
