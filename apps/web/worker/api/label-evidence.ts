import { bottleCaptures, type BoozeDatabase } from "@chikachow/booze-db";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { entityIdSchema } from "../../shared/entity-id.ts";
import type { LabelEvidence, LabelEvidencePage } from "../../shared/label-evidence.ts";
import { latestCaptureRunId } from "../capture-store.ts";
import { pageFromRows, pageLimit, readPaginationCursor } from "../read-pagination.ts";
import { readPageQuerySchema } from "./read-page-input.ts";

export const labelEvidenceQuerySchema = readPageQuerySchema
  .extend({
    siteId: entityIdSchema,
    wineVintageId: entityIdSchema,
    bottleId: entityIdSchema.optional(),
  })
  .strict();

// The capture and its final run retain independent copies of the imported IDs.
// Use the receipt for the original wine, never today's bottle assignment. Guard
// JSON reads with CASE so a malformed historical receipt cannot break inventory.
// Check duplicate claims across the site before narrowing to the requested
// wines. A deleted sibling can no longer support a preview, but doesn't erase
// evidence for the surviving physical bottles. A foreign sibling invalidates it.
export function retainedImports(userId: string, requested?: SQL, bottleId?: string): SQL {
  return sql`
    ${requested ? sql`requested(siteId, wineVintageId) as (${requested}),` : sql``}
    receipts as (
      select bottle_captures.id as captureId, bottle_captures.site_id as siteId,
        bottle_captures.created_at as createdAt, bottle_captures.quantity,
        case when json_valid(imported_bottle_ids_json) then imported_bottle_ids_json end as ids,
        case when json_valid(run.import_result_json) then run.import_result_json end as receipt
      from bottle_captures
      join site_memberships m on m.site_id = bottle_captures.site_id and m.user_id = ${userId}
      join bottle_capture_runs run on run.id = ${latestCaptureRunId(bottleCaptures.id)}
      where bottle_captures.status = 'imported' and run.status = 'imported'
        and bottle_captures.id <> ''
        ${requested ? sql`and bottle_captures.site_id in (select siteId from requested)` : sql``}
        and (select count(*) filter (where other.status = 'imported') from bottle_capture_runs other
          where other.capture_id = bottle_captures.id) = 1
    ),
    claims as (
      select r.captureId, r.createdAt, r.siteId, r.quantity, w.id as wineVintageId,
        b.id as bottleId, b.wine_vintage_id as currentWine,
        count(*) over (partition by r.siteId, item.value) as claimCount
      from receipts r
      join wine_vintages w on w.site_id = r.siteId and w.id = json_extract(r.receipt, '$.wineVintageId')
      join json_each(r.ids) item
      left join bottles b on b.id = item.value
      where json_type(r.receipt, '$.wineVintageId') = 'text' and w.id <> ''
        and (json_type(r.receipt, '$.kind') is null or json_extract(r.receipt, '$.kind') = 'imported')
        and coalesce(json_extract(r.receipt, '$.matchResult.wineVintageCandidate.id'),w.id) = w.id
        and json_type(r.receipt, '$.bottleIds') = 'array'
        and json_type(r.ids) = 'array' and json_array_length(r.ids) = r.quantity
        and json(r.ids) = json_extract(r.receipt, '$.bottleIds')
        and item.type = 'text' and item.value <> '' and (b.id is null or b.site_id = r.siteId)
    ),
    links as (
      select captureId, createdAt, siteId, quantity, wineVintageId,
        max(bottleId is not null and bottleId is ${bottleId ?? null}) as physical,
        min(currentWine is wineVintageId) as unchanged
      from claims group by captureId
      having count(*) = quantity and max(claimCount) = 1
    )`;
}

function retainedLabels(userId: string, requested?: SQL, bottleId?: string): SQL {
  return sql`${retainedImports(userId, requested, bottleId)},
    labels as (
      select l.*, count(*) as imageCount, min(i.sort_order) as firstImage
      from links l join bottle_capture_images i on i.capture_id = l.captureId
      join image_assets a on a.site_id = l.siteId and a.id = i.image_asset_id and a.id <> ''
      ${requested ? sql`where l.physical or (l.siteId, l.wineVintageId) in (select siteId, wineVintageId from requested)` : sql``}
      group by l.captureId
    )`;
}

// Join once inside the paged stock read so a concurrent import cannot
// attach new label evidence to an older stock summary.
export function labelPreviews(userId: string): SQL {
  return sql`(with ${retainedLabels(userId)}
    select l.siteId, l.wineVintageId, l.captureId, i.image_asset_id as imageAssetId
    from labels l join bottle_capture_images i on i.capture_id = l.captureId and i.sort_order = l.firstImage
    group by l.siteId,l.wineVintageId having count(*) = 1 and l.unchanged)`;
}

const toolName = "http.label-evidence";
const cursorSchema = z.strictObject({
  physical: z.number(),
  createdAt: z.string(),
  captureId: entityIdSchema,
});

export async function queryLabelEvidence(
  database: BoozeDatabase,
  userId: string,
  query: z.infer<typeof labelEvidenceQuerySchema>,
): Promise<LabelEvidencePage> {
  const input = { ...query, userId };
  const cursor = readPaginationCursor({ cursorSchema, input, toolName });
  const after =
    cursor === null
      ? sql`1`
      : sql`
    (physical, createdAt, captureId) < (${cursor.physical}, ${cursor.createdAt}, ${cursor.captureId})`;
  const requested =
    query.bottleId === undefined
      ? sql`select ${query.siteId}, ${query.wineVintageId}`
      : sql`select site_id, wine_vintage_id from bottles
          where status<>'voided' and id = ${query.bottleId} and site_id = ${query.siteId} and wine_vintage_id = ${query.wineVintageId}`;
  const rows = await database.all<LabelEvidence & { totalCount: number; physical: number }>(sql`
    with ${retainedLabels(userId, requested, query.bottleId)},
    relevant as (
      select captureId, createdAt, wineVintageId, quantity, imageCount, physical,
        case when physical then case when wineVintageId = ${query.wineVintageId} then 'both' else 'bottle' end
          else 'wine' end as scope, count(*) over () as totalCount
      from labels
    )
    select * from relevant where ${after}
    order by physical desc, createdAt desc, captureId desc limit ${pageLimit(input)}
  `);
  const page = pageFromRows({
    input,
    toolName,
    items: rows,
    cursorForItem: ({ physical, createdAt, captureId }) => ({ physical, createdAt, captureId }),
  });
  return {
    data: page.items.map(({ physical: _physical, totalCount: _totalCount, ...row }) => row),
    totalCount: rows[0]?.totalCount ?? 0,
    nextPageToken: page.metadata.nextPageToken,
  };
}
