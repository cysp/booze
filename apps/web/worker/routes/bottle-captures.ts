import { createBottleCapture } from "../capture-intake.ts";
// oxlint-disable import/max-dependencies -- Capture route composes storage, workflow, OCR, import, and authorization boundaries.
import { createD1Client } from "@chikachow/booze-db";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  captureReviewCandidateSchema,
  isIdentifiedCapture,
  firstBottleDefaults,
  savedReviewResolvesIssue,
} from "../../shared/capture-review.ts";
import { allocationSchema, type Allocation } from "../../shared/allocation.ts";
import {
  bottleQuantitySchema,
  candidateValidationIssueSchema,
} from "../../shared/catalogue-inputs.ts";
import { deliveryFieldsSchema } from "../../shared/delivery.ts";
import type { CaptureResource } from "../../shared/capture-resources.ts";
import { additionOperationIdSchema } from "../../shared/addition-operation.ts";
import { wineOptionSchema } from "../../shared/wine-options.ts";
import { entityIdSchema } from "../../shared/entity-id.ts";
import { captureListQuerySchema, captureStatusQuerySchema } from "../capture-query-inputs.ts";
import { validateBottleQuantity } from "../../shared/quantity.ts";
import { z } from "zod";

import { requireAuthenticatedUser, requireSitePermission } from "../api/auth.ts";
import { created, noContent } from "../api/http.ts";
import { optionalText } from "../api/ids.ts";
import {
  readDetailId,
  readMutationId,
  readRequestBytes,
  readRequestJson,
} from "../api/request-body.ts";
import type { Bindings } from "../api/types.ts";
import { getCommittedCaptureImport, importReviewedCapture } from "../bottle-importer.ts";
import type { ImportCandidate } from "../bottle-extractor.ts";
import { canImportCapture, canRetryCapture } from "../capture-state.ts";
import {
  ensureManualCaptureRun,
  saveCaptureReview,
  getBottleCapture,
  getCaptureImageObject,
  listBottleCaptures,
  listBottleCaptureStatuses,
  reserveCaptureRetry,
} from "../capture-store.ts";
import { deleteBottleCaptureData, tryDrainR2ObjectDeletionQueue } from "../deletion.ts";
import { ensureCaptureWorkflowStarted } from "../capture-start.ts";

const manualImportSchema = z.object({
  quantity: bottleQuantitySchema.optional(),
  allocation: allocationSchema.optional(),
  captureId: entityIdSchema.optional(),
  wineVintageId: entityIdSchema.optional(),
  expectedWine: wineOptionSchema.optional(),
  expectedReviewRevision: z.number().int().nonnegative().default(0),
  allowUnidentified: z.boolean().default(false),
});

// An unfinished photo belongs to its original delivery even after the tab
// starts another. Older clients have no allocation to carry those facts.
function captureAllocation(
  capture: CaptureResource,
  payload: z.infer<typeof manualImportSchema>,
): Allocation | undefined {
  const deliveryId = capture.deliveryId ?? undefined;
  if (payload.allocation !== undefined) {
    if (payload.allocation.deliveryId !== undefined && payload.allocation.deliveryId !== deliveryId)
      throw new HTTPException(400, { message: "The delivery must match the original capture." });
    return { ...payload.allocation, deliveryId };
  }
  if (
    deliveryId === undefined &&
    (capture.supplier ?? capture.acquiredAt ?? undefined) === undefined
  )
    return undefined;
  return {
    deliveryId,
    acquiredAt: capture.acquiredAt ?? undefined,
    supplier: capture.supplier ?? undefined,
    splits: [
      {
        quantity: payload.quantity ?? capture.quantity,
        storageLocationId: capture.storageLocationId,
        positionHint:
          capture.storageLocationId === null ? undefined : (capture.positionHint ?? undefined),
      },
    ],
  };
}

export const bottleCaptureRoutes = new Hono<{ Bindings: Bindings }>()
  .on("GET", "/bottle-captures", readCaptures)
  .on("POST", "/bottle-captures/query", readCaptures)
  .on("GET", "/bottle-capture-statuses", readStatuses)
  .on("POST", "/bottle-capture-statuses/query", readStatuses)
  .on("POST", ["/bottle-captures", "/additions/bottle-captures"], async (context) => {
    const contentType = context.req.header("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      throw new HTTPException(415, { message: "Use multipart/form-data for capture images" });
    }

    const database = createD1Client(context.env.DB);
    const authenticatedUser = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const formData = await readCaptureFormData(context.req.raw);
    const siteId = entityIdSchema.parse(stringField(formData, "siteId"));
    const operationId = additionOperationIdSchema.parse(stringField(formData, "operationId"));
    await requireSitePermission({
      database,
      permission: "site.content.write",
      siteId,
      userId: authenticatedUser.userId,
    });
    const locationId = stringField(formData, "storageLocationId");
    const storageLocationId =
      locationId === undefined || locationId === "" ? null : entityIdSchema.parse(locationId);
    const files = formData.getAll("images").filter((entry) => entry instanceof File);

    const capture = await createBottleCapture({
      operationId,
      bucket: context.env.IMAGE_BUCKET,
      database,
      files,
      intakeNote: z
        .string()
        .trim()
        .min(1)
        .max(2000)
        .optional()
        .parse(stringField(formData, "intakeNote")),
      suggestedWineVintageId: entityIdSchema
        .optional()
        .parse(stringField(formData, "suggestedWineVintageId")),
      delivery: deliveryFieldsSchema.parse({
        deliveryId: stringField(formData, "deliveryId"),
        acquiredAt: stringField(formData, "acquiredAt"),
        supplier: stringField(formData, "supplier"),
      }),
      positionHint: optionalText(stringField(formData, "positionHint")),
      quantity: parseCaptureQuantity(stringField(formData, "quantity")),
      siteId,
      storageLocationId,
      userId: authenticatedUser.userId,
    });
    if (capture.status !== "upload_failed") {
      await ensureCaptureWorkflowStarted({
        captureId: capture.captureId,
        database,
        workflow: context.env.BOTTLE_CAPTURE_WORKFLOW,
      });
    }
    return created(
      await captureSubmissionResult({
        captureId: capture.captureId,
        database,
        userId: authenticatedUser.userId,
      }),
    );
  })
  .on("GET", "/bottle-captures/:captureId", readCapture)
  .on("POST", "/bottle-captures/detail", readCapture)
  .on("GET", "/bottle-captures/:captureId/images/:imageAssetId", readCaptureImage)
  .on("POST", "/bottle-capture-image", readCaptureImage)
  .on("POST", ["/bottle-captures/:captureId/retry", "/bottle-captures/retry"], async (context) => {
    const database = createD1Client(context.env.DB);
    const authenticatedUser = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const capture = await getBottleCapture({
      captureId: await readMutationId(context.req.raw, context.req.param("captureId")),
      database,
      userId: authenticatedUser.userId,
    });
    await requireSitePermission({
      database,
      permission: "site.content.write",
      siteId: capture.siteId,
      userId: authenticatedUser.userId,
    });
    if (capture.status !== "queued") {
      if (!canRetryCapture(capture.status)) {
        throw new HTTPException(409, { message: "Capture is not retryable" });
      }
      if (
        !(await reserveCaptureRetry({
          captureId: capture.id,
          database,
          workflowInstanceId: crypto.randomUUID(),
          expectedWorkflowInstanceId: capture.workflowInstanceId,
          expectedReviewRevision: capture.reviewRevision,
          siteId: capture.siteId,
          userId: authenticatedUser.userId,
        }))
      ) {
        throw new HTTPException(409, {
          message: "Capture processing or saved corrections changed",
        });
      }
    }
    const started = await ensureCaptureWorkflowStarted({
      captureId: capture.id,
      database,
      workflow: context.env.BOTTLE_CAPTURE_WORKFLOW,
    });
    return context.json({ data: { captureId: capture.id, ...started } });
  })
  .on(
    "PATCH",
    ["/bottle-captures/:captureId/review", "/bottle-captures/review"],
    async (context) => {
      const payload = z
        .object({
          captureId: entityIdSchema.optional(),
          expectedRevision: z.number().int().nonnegative(),
          candidate: captureReviewCandidateSchema,
        })
        .parse(await readRequestJson(context.req.raw));
      const database = createD1Client(context.env.DB);
      const user = await requireAuthenticatedUser({
        database,
        request: context.req.raw,
        headers: context.req.raw.headers,
        secretKey: context.env.CLERK_SECRET_KEY,
      });
      const { after } = await saveCaptureReview(
        { database, userId: user.userId, source: "http" },
        {
          ...payload,
          captureId: entityIdSchema.parse(context.req.param("captureId") ?? payload.captureId),
        },
      );
      return context.json({
        data: { reviewRevision: after.reviewRevision, reviewCandidate: payload.candidate },
      });
    },
  )
  .on(
    "POST",
    ["/bottle-captures/:captureId/import", "/bottle-captures/import"],
    async (context) => {
      const payload = manualImportSchema.parse(await readRequestJson(context.req.raw));
      const database = createD1Client(context.env.DB);
      const authenticatedUser = await requireAuthenticatedUser({
        database,
        request: context.req.raw,
        headers: context.req.raw.headers,
        secretKey: context.env.CLERK_SECRET_KEY,
      });
      const capture = await getBottleCapture({
        captureId: entityIdSchema.parse(context.req.param("captureId") ?? payload.captureId),
        database,
        userId: authenticatedUser.userId,
      });
      await requireSitePermission({
        database,
        permission: "site.content.write",
        siteId: capture.siteId,
        userId: authenticatedUser.userId,
      });
      if (capture.status === "imported" && capture.latestRun !== null) {
        const committed = await getCommittedCaptureImport({
          captureId: capture.id,
          database,
          runId: capture.latestRun.id,
        });
        if (committed !== null) return context.json({ data: committed });
      }
      if (!canImportCapture(capture.status)) {
        throw new HTTPException(409, { message: "Capture is not ready for manual import" });
      }
      if (capture.reviewRevision !== payload.expectedReviewRevision) {
        throw new HTTPException(409, {
          message: "Saved corrections changed. Refresh the capture before importing.",
        });
      }
      const source = capture.reviewCandidate ?? capture.latestRun?.importCandidate;
      const extractionIssues = z
        .object({ validationIssues: z.array(candidateValidationIssueSchema).optional() })
        .safeParse(capture.latestRun?.importCandidate);
      const unresolved = (
        extractionIssues.success ? (extractionIssues.data.validationIssues ?? []) : []
      ).filter((issue) => {
        if (payload.wineVintageId !== undefined && issue.path.startsWith("wine.")) return false;
        return !savedReviewResolvesIssue(capture.reviewCandidate, issue.path);
      });
      if (unresolved.length > 0) {
        throw new HTTPException(400, {
          message: `${unresolved.map((issue) => `${issue.path}: ${issue.message} Label value: ${JSON.stringify(issue.rawValue)}.`).join(" ")} Save corrected details before importing this capture.`,
        });
      }
      // Reusing a selected wine does not apply OCR wine metadata. Validate only
      // the physical bottle facts, so conflicting OCR wine facts cannot block it.
      const reviewed =
        payload.wineVintageId === undefined
          ? captureReviewCandidateSchema.parse(source)
          : captureReviewCandidateSchema.parse({
              wine: {},
              bottle: z.object({ bottle: captureReviewCandidateSchema.shape.bottle }).parse(source)
                .bottle,
            });
      const candidate: ImportCandidate = {
        ...reviewed,
        rawSuggestion: {},
        bottle: {
          ...reviewed.bottle,
          ...firstBottleDefaults(capture.reviewCandidate, capture.intakeNote),
        },
      };
      if (
        payload.wineVintageId === undefined &&
        !isIdentifiedCapture(reviewed) &&
        !payload.allowUnidentified
      ) {
        throw new HTTPException(400, {
          message:
            "Confirm saving as an unidentified wine, or enter a producer and a designation, grape variety, or appellation.",
        });
      }
      const runId =
        capture.latestRun?.id ??
        (await ensureManualCaptureRun({
          captureId: capture.id,
          database,
          expectedReviewRevision: payload.expectedReviewRevision,
          siteId: capture.siteId,
          userId: authenticatedUser.userId,
        }));
      const imported = await importReviewedCapture({
        candidate,
        captureId: capture.id,
        database,
        runId,
        workflowInstanceId: capture.workflowInstanceId,
        quantity: payload.quantity ?? capture.quantity,
        allocation: captureAllocation(capture, payload),
        siteId: capture.siteId,
        wineVintageId: payload.wineVintageId,
        expectedWine: payload.expectedWine,
        userId: authenticatedUser.userId,
        expectedReviewRevision: payload.expectedReviewRevision,
      });
      return context.json({ data: imported });
    },
  )
  .on("DELETE", "/bottle-captures/:captureId", deleteCapture)
  .on("POST", "/bottle-captures/delete", deleteCapture);

async function deleteCapture(context: Context<{ Bindings: Bindings }>) {
  const database = createD1Client(context.env.DB);
  const authenticatedUser = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  const capture = await getBottleCapture({
    captureId: await readMutationId(context.req.raw, context.req.param("captureId")),
    database,
    userId: authenticatedUser.userId,
  });
  await requireSitePermission({
    database,
    permission: "site.content.write",
    siteId: capture.siteId,
    userId: authenticatedUser.userId,
  });
  if (
    capture.status === "extracting" ||
    capture.status === "importing" ||
    (capture.status === "queued" && capture.errorMessage === null)
  ) {
    throw new HTTPException(409, {
      message: "Wait for capture processing to finish before deleting it",
    });
  }

  const deleted = await deleteBottleCaptureData({
    captureId: capture.id,
    database: context.env.DB,
    siteId: capture.siteId,
    userId: authenticatedUser.userId,
  });
  if (!deleted) {
    throw new HTTPException(409, {
      message: "Capture processing started before deletion. Wait for it to finish.",
    });
  }
  await tryDrainR2ObjectDeletionQueue({
    bucket: context.env.IMAGE_BUCKET,
    database: context.env.DB,
  });
  return noContent();
}

function stringField(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

export function parseCaptureQuantity(value: string | undefined): number {
  const result = validateBottleQuantity(value);
  if (!result.ok) {
    throw new HTTPException(400, { message: result.message });
  }
  return result.value;
}

export async function readCaptureFormData(request: Request): Promise<FormData> {
  // Four 8 MiB originals plus bounded room for multipart headers and form fields.
  const maxRequestBytes = 33 * 1024 * 1024;
  if (Number(request.headers.get("content-length")) > maxRequestBytes) {
    throw new HTTPException(413, { message: "Capture upload exceeds 33MB" });
  }
  let size = 0;
  const body = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > maxRequestBytes) {
          throw new HTTPException(413, { message: "Capture upload exceeds 33MB" });
        }
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(body, { headers: request.headers }).formData();
  } catch (error) {
    if (size > maxRequestBytes) {
      throw new HTTPException(413, { message: "Capture upload exceeds 33MB" });
    }
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(400, { message: "Invalid capture upload form" });
  }
}

async function captureSubmissionResult({
  captureId,
  database,
  userId,
}: {
  readonly captureId: string;
  readonly database: ReturnType<typeof createD1Client>;
  readonly userId: string;
}) {
  const capture = await getBottleCapture({ captureId, database, userId });
  const intakeComplete = capture.status !== "uploading" && capture.status !== "upload_failed";
  if (!intakeComplete) {
    return {
      captureId,
      workflowInstanceId: null,
      intakeComplete,
      errorMessage:
        capture.errorMessage ??
        "Capture images are not all saved yet. Submit the same photos again to resume, or delete this capture.",
    };
  }
  if (capture.errorMessage !== null) {
    return {
      captureId,
      workflowInstanceId: null,
      intakeComplete,
      errorMessage: capture.errorMessage,
    };
  }
  return { captureId, workflowInstanceId: capture.workflowInstanceId, intakeComplete };
}

async function readCaptures(context: Context<{ Bindings: Bindings }>) {
  const database = createD1Client(context.env.DB);
  const authenticatedUser = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  const query = captureListQuerySchema.parse(
    context.req.method === "POST" ? await readRequestJson(context.req.raw) : context.req.query(),
  );
  return context.json(
    await listBottleCaptures({ database, query, userId: authenticatedUser.userId }),
  );
}

async function readStatuses(context: Context<{ Bindings: Bindings }>) {
  const database = createD1Client(context.env.DB);
  const authenticatedUser = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  return context.json({
    data: await listBottleCaptureStatuses({
      captureIds:
        context.req.method === "POST"
          ? captureStatusQuerySchema.parse(await readRequestJson(context.req.raw)).captureIds
          : (context.req.queries("captureId") ?? []),
      database,
      userId: authenticatedUser.userId,
    }),
  });
}

async function readCapture(context: Context<{ Bindings: Bindings }>) {
  const database = createD1Client(context.env.DB);
  const authenticatedUser = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  return context.json({
    data: await getBottleCapture({
      captureId: await readDetailId(context.req.raw, context.req.param("captureId")),
      database,
      userId: authenticatedUser.userId,
    }),
  });
}

async function readCaptureImage(context: Context<{ Bindings: Bindings }>) {
  const database = createD1Client(context.env.DB);
  const authenticatedUser = await requireAuthenticatedUser({
    database,
    request: context.req.raw,
    headers: context.req.raw.headers,
    secretKey: context.env.CLERK_SECRET_KEY,
  });
  const parameters =
    context.req.method === "POST"
      ? new URLSearchParams(new TextDecoder().decode(await readRequestBytes(context.req.raw)))
      : null;
  const preview =
    parameters?.getAll("preview").includes("1") === true ||
    context.req.queries("preview")?.includes("1") === true;
  const image = await getCaptureImageObject({
    captureId: entityIdSchema.parse(parameters?.get("captureId") ?? context.req.param("captureId")),
    database,
    imageAssetId: entityIdSchema.parse(
      parameters?.get("imageAssetId") ?? context.req.param("imageAssetId"),
    ),
    original: !preview && (parameters?.get("original") ?? context.req.query("original")) === "1",
    userId: authenticatedUser.userId,
  });
  if (preview && image.needsThumbnail && context.env.IMAGES === undefined) {
    throw new HTTPException(404, { message: "Capture preview unavailable" });
  }
  const object = await context.env.IMAGE_BUCKET.get(image.r2Key);
  if (object === null) {
    throw new HTTPException(404, { message: "Capture image object not found" });
  }
  if (image.needsThumbnail && context.env.IMAGES !== undefined) {
    const bytes = object.body.pipeThrough(
      new TransformStream<unknown, Uint8Array>({
        transform(chunk, controller) {
          if (!(chunk instanceof Uint8Array))
            throw new TypeError("Image object body must contain bytes");
          controller.enqueue(chunk);
        },
      }),
    );
    const thumbnail = await context.env.IMAGES.input(bytes)
      .transform({ fit: "cover", height: 240, width: 240 })
      .output({ format: "image/webp", quality: 75 });
    return new Response(thumbnail.image(), {
      headers: { "content-type": thumbnail.contentType() },
    });
  }
  return new Response(object.body, { headers: { "content-type": image.contentType } });
}
