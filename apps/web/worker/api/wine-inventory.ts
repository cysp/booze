// oxlint-disable import/max-dependencies -- Wine pages compose authorised inventory, paging, stock and label projections.
import {
  bottleLocations,
  bottles,
  storageLocations,
  wineries,
  wineVintages,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  stockPreviewLimit,
  stockGroupSchema,
  type WineInventoryPage,
} from "../../shared/inventory-queries.ts";
import { calculateDrinkStatus } from "../../shared/drink-status.ts";
import { pageFromRows, pageLimit, readPaginationCursor } from "../read-pagination.ts";
import {
  authorisedBottleQuery,
  authorisedWineQuery,
  readGrapeVarieties,
  wineSummaryColumns,
} from "./catalogue-projections.ts";
import { labelPreviews } from "./label-evidence.ts";
import { ordinaryBottle, stockKey } from "./stock-key.ts";
import { drinkUrgency, inventoryFacets, inventorySelection } from "./inventory.ts";
import type { WineInventoryQuery } from "./read-query-inputs.ts";

const stockRowsSchema = z.array(
  stockGroupSchema.extend({
    members: z.array(z.tuple([z.string(), z.number()])),
  }),
);

async function readStock(raw: string) {
  const rows = stockRowsSchema.parse(JSON.parse(raw));
  return Promise.all(
    rows.map(async ({ members, ...row }) => ({
      ...row,
      stockKey: await stockKey(members.map(([id, stockRevision]) => ({ id, stockRevision }))),
    })),
  );
}

const toolName = "http.wine-inventory";

function wineOrder(input: WineInventoryQuery, now: Date) {
  const id = wineVintages.id;
  if (input.drinkQueue) {
    const { urgency, endYear } = drinkUrgency(now);
    const cursorSchema = z.strictObject({
      urgency: z.number(),
      endYear: z.number(),
      id: z.string(),
    });
    const cursor = readPaginationCursor({ cursorSchema, input, toolName });
    return {
      after:
        cursor === null
          ? undefined
          : sql`(${urgency}, ${endYear}, ${id}) > (${cursor.urgency}, ${cursor.endYear}, ${cursor.id})`,
      order: [asc(urgency), asc(endYear), asc(id)],
      cursorSchema,
      keys: sql<string>`json_object('urgency',${urgency},'endYear',${endYear},'id',${id})`,
    };
  }
  const winery = sql<string>`lower(coalesce(${wineries.name}, ''))`;
  const producer = sql<string>`coalesce(${wineVintages.wineryId}, ${wineVintages.siteId})`;
  const title = sql<string>`lower(${wineVintages.displayName})`;
  const cursorSchema = z.strictObject({
    winery: z.string(),
    producer: z.string(),
    title: z.string(),
    id: z.string(),
  });
  const cursor = readPaginationCursor({ cursorSchema, input, toolName });
  return {
    after:
      cursor === null
        ? undefined
        : sql`(${winery}, ${producer}, ${title}, ${id}) > (${cursor.winery}, ${cursor.producer}, ${cursor.title}, ${cursor.id})`,
    order: [asc(winery), asc(producer), asc(title), asc(id)],
    cursorSchema,
    keys: sql<string>`json_object('winery',${winery},'producer',${producer},'title',${title},'id',${id})`,
  };
}

export async function queryWineInventory({
  database,
  input,
  userId,
  now = new Date(),
}: {
  readonly database: BoozeDatabase;
  readonly input: WineInventoryQuery;
  readonly userId: string;
  readonly now?: Date;
}): Promise<WineInventoryPage> {
  const scopedInput = { ...input, userId, currentYear: now.getUTCFullYear() };
  const { after, order, keys, cursorSchema } = wineOrder(scopedInput, now);
  const { where, filtered, grapeQuery, drinkQuery } = inventorySelection(
    database,
    userId,
    input,
    now,
  );
  const countQuery = database
    .with(filtered)
    .select({
      totalCount: sql<number>`count(distinct ${filtered.resource.wineVintageId})`.as("total_count"),
      bottleCount: sql<number>`count(*)`.as("bottle_count"),
    })
    .from(filtered);

  // Group before paging. Rank location/size pairs so only the preview is truncated,
  // never the count or the filtering used to select the individual bottles.
  const stock = authorisedBottleQuery({
    database,
    userId,
    where: and(where, after),
    columns: {
      siteId: bottles.siteId,
      wineVintageId: bottles.wineVintageId,
      storageLocationId: bottleLocations.storageLocationId,
      storageLocationName: sql<string | null>`${storageLocations.name}`.as("storage_location_name"),
      volumeMl: bottles.volumeMl,
      bottleCount: sql<number>`count(*)`.as("bottle_count"),
      members:
        sql<string>`json_group_array(json_array(${bottles.id}, ${bottles.stockRevision}))`.as(
          "members",
        ),
      ordinary: sql<number>`count(*) filter(where ${ordinaryBottle()})`.as("ordinary"),
      reserved: sql<number>`count(${bottles.reservedFor})`.as("reserved"),
      putAway: sql<number>`count(*) filter(where ${bottles.needsPutAway})`.as("put_away"),
      bottleId: sql<string>`min(${bottles.id})`.as("bottle_id"),
      bottleNumber: sql<string | null>`min(${bottles.bottleNumber})`.as("bottle_number"),
      positionHint: sql<string | null>`min(${bottleLocations.positionHint})`.as("position_hint"),
      rank: sql<number>`row_number() over (
        partition by ${bottles.siteId}, ${bottles.wineVintageId}
        order by count(*) desc, ${bottleLocations.storageLocationId}, ${bottles.volumeMl}
      )`.as("stock_rank"),
    },
  })
    .groupBy(
      bottles.siteId,
      bottles.wineVintageId,
      bottleLocations.storageLocationId,
      bottles.volumeMl,
    )
    .as("stock");
  const group = stock.resource;
  const offset = input.stockOffset ?? 0;
  const count = sql<number>`sum(${group.bottleCount})`;
  const pageQuery = authorisedWineQuery({
    database,
    userId,
    columns: {
      keys: keys.as("sort_keys"),
      captureId: sql<string | null>`preview.captureId`.as("preview_capture_id"),
      imageAssetId: sql<string | null>`preview.imageAssetId`.as("preview_image_id"),
      wineVintageId: wineVintages.id,
      ...wineSummaryColumns,
      designation: wineVintages.designation,
      bottleCount: count.as("matching_count"),
      singleBottleId: sql<string | null>`case when ${count}=1 then min(${group.bottleId}) end`.as(
        "single_bottle_id",
      ),
      positionHint: sql<string | null>`case when ${count}=1 then min(${group.positionHint}) end`.as(
        "position_hint",
      ),
      stock: sql<string>`json_group_array(json_object(
        'storageLocationId', ${group.storageLocationId},
        'storageLocationName', ${group.storageLocationName},
        'volumeMl', ${group.volumeMl},
        'bottleCount', ${group.bottleCount},
        'singleBottle',case when ${group.bottleCount}=1 then json_object(
          'positionHint',${group.positionHint}, 'bottleNumber',${group.bottleNumber}) end,
        'ordinaryCount', ${group.ordinary},
        'reservedCount', ${group.reserved},
        'putAwayCount', ${group.putAway},
        'members', json(${group.members})
      ) order by ${group.rank}) filter (where ${group.rank} > ${offset} and ${group.rank} <= ${offset + stockPreviewLimit})`.as(
        "stock_preview",
      ),
    },
  })
    .innerJoin(
      stock,
      and(eq(group.siteId, wineVintages.siteId), eq(group.wineVintageId, wineVintages.id)),
    )
    .leftJoin(
      sql`${labelPreviews(userId)} as preview`,
      sql`preview.siteId = ${wineVintages.siteId} and preview.wineVintageId = ${wineVintages.id}`,
    )
    .groupBy(wineVintages.siteId, wineVintages.id)
    .orderBy(...order)
    .limit(pageLimit(input));
  const [counts, rows, grapes, statusRows] = await database.batch([
    countQuery,
    pageQuery,
    grapeQuery,
    drinkQuery,
  ]);
  const page = pageFromRows({
    input: scopedInput,
    toolName,
    items: rows.map((row) => row.resource),
    cursorForItem: (row) => cursorSchema.parse(JSON.parse(row.keys)),
  });
  return {
    data: await Promise.all(
      page.items.map(async ({ keys: _keys, captureId, imageAssetId, ...row }) => ({
        ...row,
        grapeVarieties: readGrapeVarieties(row.grapeVarieties),
        drinkStatus: calculateDrinkStatus({ ...row, now }),
        status: input.status,
        stock: await readStock(row.stock),
        labelPreview:
          captureId === null || imageAssetId === null ? undefined : { captureId, imageAssetId },
      })),
    ),
    totalCount: counts[0]?.totalCount ?? 0,
    bottleCount: counts[0]?.bottleCount ?? 0,
    nextPageToken: page.metadata.nextPageToken,
    facets: inventoryFacets(grapes, statusRows),
  };
}
