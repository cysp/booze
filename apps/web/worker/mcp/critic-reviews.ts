import {
  criticReviews,
  reviewSources,
  siteMemberships,
  type createD1Client,
} from "@chikachow/booze-db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { CellarToolRegistration } from "./server.ts";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

import {
  createOrUpdateReviewSource,
  deleteCriticReview,
  listCriticReviews,
  listReviewSources,
  upsertCriticReview,
  type CriticReviewFact,
  type ReviewSourceResource,
} from "../api/critic-reviews.ts";
import { resolveWineVintageId } from "./catalogue.ts";
import {
  decodePageCursor,
  pageFromRows,
  pageLimit,
  type Page,
  type PaginationInput,
} from "../read-pagination.ts";
import { toolJson } from "./pagination.ts";
import {
  createReviewSourceInputSchema,
  createReviewSourceOutputSchema,
  criticReviewSummarySchema,
  deleteCriticReviewInputSchema,
  deleteCriticReviewOutputSchema,
  listCriticReviewsInputSchema,
  listReviewSourcesInputSchema,
  maxPageTokenLength,
  paginationOutputSchema,
  reviewSourceSummarySchema,
  upsertCriticReviewInputSchema,
  upsertCriticReviewOutputSchema,
} from "./schemas.ts";

const listReviewSourcesToolName = "cellar.list_review_sources";
const listCriticReviewsToolName = "cellar.list_critic_reviews";
const compactCursor = z.strictObject({ id: z.string() });
const listReviewSourcesCursorSchema = compactCursor
  .extend({ name: z.string() })
  .or(compactCursor)
  .or(z.strictObject({ reviewSourceId: z.string() }));
const listCriticReviewsCursorSchema = compactCursor
  .extend({ name: z.string(), ratingText: z.string() })
  .or(compactCursor)
  .or(z.strictObject({ reviewId: z.string() }));

export function registerCriticReviewTools({
  database,
  readOnlyToolAnnotations,
  server,
  userId,
  writeToolAnnotations,
}: CellarToolRegistration): void {
  server.registerTool(
    "cellar.list_review_sources",
    {
      annotations: readOnlyToolAnnotations,
      title: "List review sources",
      description: "List authorised critic review sources available for wine review facts.",
      inputSchema: listReviewSourcesInputSchema,
      outputSchema: {
        ...paginationOutputSchema,
        reviewSources: z.array(reviewSourceSummarySchema),
      },
    },
    async (input) => {
      const sources = await listReviewSourceSummaries({ database, input, userId });
      return toolJson({ reviewSources: sources.items, ...sources.metadata });
    },
  );

  server.registerTool(
    "cellar.create_review_source",
    {
      annotations: writeToolAnnotations,
      title: "Create review source",
      description: "Create or update one site-scoped critic review source.",
      inputSchema: createReviewSourceInputSchema,
      outputSchema: createReviewSourceOutputSchema.shape,
    },
    async (input) => {
      const result = await createOrUpdateReviewSource({
        database,
        input: {
          isActive: input.isActive,
          name: input.name,
          notes: input.notes ?? undefined,
          siteId: input.siteId,
          sourceType: input.sourceType,
          url: input.url ?? undefined,
        },
        source: "mcp",
        userId,
      });
      return toolJson({
        changed: result.affectedRecordCount !== 0,
        reviewSource: reviewSourceSummary(result.after),
      });
    },
  );

  server.registerTool(
    "cellar.list_critic_reviews",
    {
      annotations: readOnlyToolAnnotations,
      title: "List critic reviews",
      description: "List authorised critic review facts for wine vintages.",
      inputSchema: listCriticReviewsInputSchema,
      outputSchema: {
        criticReviews: z.array(criticReviewSummarySchema),
        ...paginationOutputSchema,
      },
    },
    async ({ wineId, ...input }) => {
      const wineVintageId =
        wineId === undefined ? undefined : await resolveWineVintageId({ database, userId, wineId });
      const reviews = await listCriticReviewSummaries({
        database,
        input: { wineId, ...input },
        userId,
        wineVintageId,
      });
      return toolJson({ criticReviews: reviews.items, ...reviews.metadata });
    },
  );

  server.registerTool(
    "cellar.upsert_critic_review",
    {
      annotations: writeToolAnnotations,
      title: "Upsert critic review",
      description: "Create or update one critic review fact for an authorised wine vintage.",
      inputSchema: upsertCriticReviewInputSchema,
      outputSchema: upsertCriticReviewOutputSchema.shape,
    },
    async (input) => upsertCriticReviewTool({ database, input, userId }),
  );

  server.registerTool(
    "cellar.delete_critic_review",
    {
      annotations: writeToolAnnotations,
      title: "Delete critic review",
      description: "Delete one authorised critic review fact.",
      inputSchema: deleteCriticReviewInputSchema,
      outputSchema: deleteCriticReviewOutputSchema.shape,
    },
    async ({ criticReviewId, expected }) => {
      const result = await deleteCriticReview({
        database,
        reviewId: criticReviewId,
        expected: expected
          ? { bottleCount: expected.bottleCount, review: observedReview(expected.review) }
          : undefined,
        source: "mcp",
        userId,
      });
      return toolJson({ criticReview: criticReviewSummary(result.before), deleted: true });
    },
  );
}

async function upsertCriticReviewTool({
  database,
  input: { wineId, ...input },
  userId,
}: {
  readonly database: ReturnType<typeof createD1Client>;
  readonly input: z.infer<typeof upsertCriticReviewInputSchema>;
  readonly userId: string;
}): Promise<ReturnType<typeof toolJson>> {
  const wineVintageId = await resolveWineVintageId({ database, userId, wineId });
  const reviewSourceId =
    input.reviewSourceId === undefined
      ? undefined
      : await resolveReviewSourceId({ database, reviewSourceId: input.reviewSourceId, userId });
  const { expected } = input;
  const result = await upsertCriticReview({
    expected: expected
      ? {
          bottleCount: expected.bottleCount,
          review: expected.review === null ? null : observedReview(expected.review),
        }
      : undefined,
    database,
    review: {
      notes: input.notes ?? undefined,
      provenance: input.provenance ?? undefined,
      ratingScale: input.ratingScale ?? undefined,
      ratingText: input.ratingText,
      ratingValue: input.ratingValue ?? undefined,
      reviewSourceId,
      reviewSourceName: input.reviewSourceName,
      reviewedAt: input.reviewedAt ?? undefined,
      sourceUrl: input.sourceUrl ?? undefined,
    },
    userId,
    wineVintageId,
    source: "mcp",
  });
  return toolJson({
    changed: result.affectedRecordCount !== 0,
    criticReview: criticReviewSummary(result.after),
  });
}

export async function listReviewSourceSummaries({
  database,
  input,
  userId,
}: {
  readonly database: ReturnType<typeof createD1Client>;
  readonly input: z.infer<typeof listReviewSourcesInputSchema>;
  readonly userId: string;
}): Promise<Page<z.infer<typeof reviewSourceSummarySchema>>> {
  const paging = { input, toolName: listReviewSourcesToolName };
  let cursor = decodePageCursor({ ...paging, cursorSchema: listReviewSourcesCursorSchema });
  const scope = { database, siteId: input.siteId, userId };
  if (cursor !== null && "reviewSourceId" in cursor) {
    const rows = (await listReviewSources(scope)).filter(
      (row) => input.includeInactive || row.isActive,
    );
    return pageFromRows({
      ...paging,
      items: rowsAfterLegacyId(rows, cursor.reviewSourceId).map((row) => reviewSourceSummary(row)),
      cursorForItem: (item) => ({ reviewSourceId: item.reviewSourceId }),
    });
  }
  const active = input.includeInactive ? undefined : eq(reviewSources.isActive, true);
  if (cursor !== null && !("name" in cursor)) {
    const [anchor] = await listReviewSources({
      ...scope,
      where: and(active, eq(reviewSources.id, cursor.id)),
      limit: 1,
    });
    if (anchor === undefined) throw new Error("Invalid pageToken");
    cursor = { name: anchor.name, id: anchor.id };
  }
  const after =
    cursor === null
      ? undefined
      : sql`(${reviewSources.name}, ${reviewSources.id}) > (${cursor.name}, ${cursor.id})`;
  const rows = await listReviewSources({
    ...scope,
    where: and(active, after),
    limit: pageLimit(input),
  });
  return reviewPage(
    paging,
    rows.map((row) => reviewSourceSummary(row)),
    (item) => ({
      name: item.reviewSource,
      id: item.reviewSourceId,
    }),
  );
}

export async function listCriticReviewSummaries({
  database,
  input,
  userId,
  wineVintageId,
}: {
  readonly database: ReturnType<typeof createD1Client>;
  readonly input: z.infer<typeof listCriticReviewsInputSchema>;
  readonly userId: string;
  readonly wineVintageId?: string | undefined;
}): Promise<Page<z.infer<typeof criticReviewSummarySchema>>> {
  const paging = { input, toolName: listCriticReviewsToolName };
  let cursor = decodePageCursor({ ...paging, cursorSchema: listCriticReviewsCursorSchema });
  const scope = { database, userId, wineVintageId };
  if (cursor !== null && "reviewId" in cursor) {
    const rows = (await listCriticReviews(scope)).filter(
      (row) => input.siteId === undefined || row.siteId === input.siteId,
    );
    return pageFromRows({
      ...paging,
      items: rowsAfterLegacyId(rows, cursor.reviewId).map((row) => criticReviewSummary(row)),
      cursorForItem: (item) => ({ reviewId: item.criticReviewId }),
    });
  }
  const site = input.siteId === undefined ? undefined : eq(criticReviews.siteId, input.siteId);
  if (cursor !== null && !("name" in cursor)) {
    const [anchor] = await listCriticReviews({
      ...scope,
      where: and(site, eq(criticReviews.id, cursor.id)),
      limit: 1,
    });
    if (anchor === undefined) throw new Error("Invalid pageToken");
    cursor = { name: anchor.reviewSourceName, ratingText: anchor.ratingText, id: anchor.id };
  }
  const after =
    cursor === null
      ? undefined
      : sql`(${reviewSources.name}, ${criticReviews.ratingText}, ${criticReviews.id})
        > (${cursor.name}, ${cursor.ratingText}, ${cursor.id})`;
  const rows = await listCriticReviews({
    ...scope,
    where: and(site, after),
    limit: pageLimit(input),
  });
  return reviewPage(
    paging,
    rows.map((row) => criticReviewSummary(row)),
    (item) => ({
      name: item.reviewSource,
      ratingText: item.ratingText,
      id: item.criticReviewId,
    }),
  );
}

// Old ID-only tokens used the database's original ordering among equal names and ratings.
function rowsAfterLegacyId<Row extends { id: string }>(
  rows: readonly Row[],
  id: string,
): readonly Row[] {
  const index = rows.findIndex((row) => row.id === id);
  if (index === -1) throw new Error("Invalid pageToken");
  return rows.slice(index + 1);
}

function reviewPage<T>(
  paging: { readonly input: PaginationInput; readonly toolName: string },
  items: readonly T[],
  cursorForItem: (item: T) => { id: string; name: string; ratingText?: string },
): Page<T> {
  const page = pageFromRows({ ...paging, items, cursorForItem });
  // A historical name or rating can exceed the token input bound. Its compact cursor
  // remains usable while the anchor is visible in this result set.
  if (
    page.metadata.nextPageToken !== null &&
    page.metadata.nextPageToken.length > maxPageTokenLength
  ) {
    return pageFromRows({
      ...paging,
      items,
      cursorForItem: (item) => ({ id: cursorForItem(item).id }),
    });
  }
  return page;
}

export async function resolveReviewSourceId({
  database,
  reviewSourceId,
  userId,
}: {
  readonly database: ReturnType<typeof createD1Client>;
  readonly reviewSourceId: string;
  readonly userId: string;
}): Promise<string> {
  const [source] = await database
    .select({ id: reviewSources.id })
    .from(reviewSources)
    .leftJoin(siteMemberships, eq(reviewSources.siteId, siteMemberships.siteId))
    .where(
      and(
        eq(reviewSources.id, reviewSourceId),
        or(isNull(reviewSources.siteId), eq(siteMemberships.userId, userId)),
      ),
    )
    .limit(1);
  if (source === undefined) {
    throw new HTTPException(404, { message: "Review source not found" });
  }
  return source.id;
}

export function reviewSourceSummary(
  source: ReviewSourceResource,
): z.infer<typeof reviewSourceSummarySchema> {
  return {
    isActive: source.isActive,
    notes: source.notes,
    reviewSource: source.name,
    reviewSourceId: source.id,
    site: source.siteName,
    siteId: source.siteId,
    sourceType: source.sourceType,
    url: source.url,
  };
}

function observedReview({
  criticReviewId,
  wineId,
  reviewSource,
  ...facts
}: z.infer<typeof criticReviewSummarySchema>): CriticReviewFact {
  return { ...facts, id: criticReviewId, wineVintageId: wineId, reviewSourceName: reviewSource };
}
export function criticReviewSummary(
  review: CriticReviewFact,
): z.infer<typeof criticReviewSummarySchema> {
  return {
    criticReviewId: review.id,
    notes: review.notes,
    provenance: review.provenance,
    ratingScale: review.ratingScale,
    ratingText: review.ratingText,
    ratingValue: review.ratingValue,
    reviewSource: review.reviewSourceName,
    reviewSourceId: review.reviewSourceId,
    reviewedAt: review.reviewedAt,
    siteId: review.siteId,
    sourceUrl: review.sourceUrl,
    wineId: review.wineVintageId,
  };
}
