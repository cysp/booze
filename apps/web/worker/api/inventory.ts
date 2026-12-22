// oxlint-disable import/max-dependencies -- Inventory reads compose shared contracts, SQL projections, pagination, evidence and catalogue counts.
import {
  bottleLocations,
  bottles,
  siteMemberships,
  storageLocations,
  wineVintages,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, asc, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { grapeConstituentSchema, type BottleResource } from "../../shared/catalogue-resources.ts";
import {
  calculateDrinkStatus,
  drinkStatuses,
  drinkQueueStatuses,
  type DrinkStatus,
} from "../../shared/drink-status.ts";
import type { InventoryPage } from "../../shared/inventory-queries.ts";
import type { CatalogueSummary } from "../../shared/catalogue-summary.ts";
import type { InventoryQuery } from "./read-query-inputs.ts";
import { listWineAwards } from "./wine-awards.ts";
import { removalReasons } from "../../shared/stock-actions.ts";
import { listCriticReviews } from "./critic-reviews.ts";
import { siteRoleSchema, roleHasSitePermission } from "./auth.ts";
import { getCaptureCounts } from "../capture-store.ts";
import { pageFromRows, pageLimit, readPaginationCursor } from "../read-pagination.ts";
import {
  authorisedBottleQuery,
  bottleColumns,
  bottleSummaryColumns,
  readGrapeVarieties,
} from "./catalogue-projections.ts";
import { bottleLocationPath, bottleTextSearch } from "./catalogue-search.ts";

export type { BottleResource } from "../../shared/catalogue-resources.ts";
export { calculateDrinkStatus } from "../../shared/drink-status.ts";
export type { DrinkStatus } from "../../shared/drink-status.ts";
export type BottleWithDrinkStatus = BottleResource & { readonly drinkStatus: DrinkStatus };

const inventoryPageName = "http.inventory";
const bottleCursorSchema = z.strictObject({ createdAt: z.string(), id: z.string() });

export function drinkStatusExpression(now = new Date()): SQL<string> {
  const currentYear = now.getUTCFullYear();
  return sql<string>`case
    when ${wineVintages.drinkFromYear} is null and ${wineVintages.drinkToYear} is null then 'unknown'
    when ${wineVintages.drinkToYear} is not null and ${currentYear} > ${wineVintages.drinkToYear} then 'past-window'
    when ${wineVintages.drinkFromYear} is not null and ${currentYear} < ${wineVintages.drinkFromYear} then 'hold'
    when ${wineVintages.drinkToYear} is not null and ${wineVintages.drinkToYear} - ${currentYear} <= 2 then 'drink-soon'
    else 'drink-now'
  end`;
}

export function drinkUrgency(now: Date): { urgency: SQL<number>; endYear: SQL<number> } {
  return {
    // Each status has two ranks so open-ended windows follow every stored end year.
    urgency: sql<number>`(case ${drinkStatusExpression(now)}
      when 'past-window' then 0 when 'drink-soon' then 2 when 'drink-now' then 4 else 6 end) + (${wineVintages.drinkToYear} is null)`,
    endYear: sql<number>`coalesce(${wineVintages.drinkToYear}, 0)`,
  };
}

export function inDrinkQueue(
  now: Date,
  statuses: readonly DrinkStatus[] = drinkQueueStatuses,
): SQL {
  return sql`(${bottles.reservedFor} is null and ${inArray(drinkStatusExpression(now), [...statuses])})`;
}

export function inventoryLocationWhere({
  storageLocationId,
  includeNested,
}: Pick<InventoryQuery, "storageLocationId" | "includeNested">): SQL | undefined {
  if (includeNested === undefined)
    return storageLocationId === undefined
      ? undefined
      : eq(bottleLocations.storageLocationId, storageLocationId);
  if (storageLocationId === undefined)
    throw new HTTPException(400, { message: "Choose a location to include nested locations." });
  // Materialise the subtree once per query. UNION also terminates on a legacy cycle.
  return sql`(${bottleLocations.siteId}, ${bottleLocations.storageLocationId}) in (
    with recursive subtree(site_id, id) as (
      select site_id, id from storage_locations where id = ${storageLocationId}
      union
      select child.site_id, child.id from storage_locations child
        join subtree parent on child.site_id = parent.site_id and child.parent_id = parent.id
    )
    select site_id, id from subtree
  )`;
}

function inventoryWhere(input: InventoryQuery, now: Date): SQL | undefined {
  if (
    input.status === "removed" &&
    (input.drinkQueue || input.drinkStatus !== undefined || input.stock !== undefined)
  )
    throw new HTTPException(400, {
      message: "Drink and stock filters do not apply to removed bottles.",
    });
  return and(
    input.status === "any"
      ? undefined
      : input.status === "removed"
        ? inArray(bottles.status, [...removalReasons])
        : eq(bottles.status, input.status),
    input.siteId === undefined ? undefined : eq(bottles.siteId, input.siteId),
    input.wineVintageId === undefined ? undefined : eq(bottles.wineVintageId, input.wineVintageId),
    inventoryLocationWhere(input),
    input.grapeVariety === undefined
      ? undefined
      : sql`exists (
      select 1 from wine_constituents constituent
      join grape_varieties grape on grape.id = constituent.grape_variety_id
      where constituent.site_id = ${bottles.siteId} and constituent.wine_vintage_id = ${bottles.wineVintageId}
        and grape.name = ${input.grapeVariety}
    )`,
    input.drinkStatus === undefined ? undefined : eq(drinkStatusExpression(now), input.drinkStatus),
    input.drinkQueue ? inDrinkQueue(now) : undefined,
    input.stock === "reserved" ? sql`${bottles.reservedFor} is not null` : undefined,
    input.stock === "put-away" ? eq(bottles.needsPutAway, true) : undefined,
    bottleTextSearch(input.query),
  );
}

// oxlint-disable-next-line typescript/explicit-module-boundary-types -- Keep Drizzle CTE field and batch selection types inferred.
export function inventorySelection(
  database: BoozeDatabase,
  userId: string,
  input: InventoryQuery,
  now: Date,
) {
  const where = inventoryWhere(input, now);
  const filtered = database.$with("filtered_inventory").as(
    authorisedBottleQuery({
      database,
      columns: {
        id: bottles.id,
        wineVintageId: bottles.wineVintageId,
        siteId: bottles.siteId,
        drinkStatus: drinkStatusExpression(now).as("drink_status"),
      },
      userId,
      where,
    }),
  );
  const grapeQuery = database
    .with(filtered)
    .select({ name: sql<string>`grape.name`.as("grape_name") })
    .from(filtered)
    .innerJoin(
      sql`wine_constituents constituent`,
      sql`constituent.site_id = ${filtered.resource.siteId} and constituent.wine_vintage_id = ${filtered.resource.wineVintageId}`,
    )
    .innerJoin(sql`grape_varieties grape`, sql`grape.id = constituent.grape_variety_id`)
    .groupBy(sql`grape.name`)
    .orderBy(sql`grape.name`);
  const drinkQuery = database
    .with(filtered)
    .select({ drinkStatus: filtered.resource.drinkStatus })
    .from(filtered)
    .groupBy(filtered.resource.drinkStatus);
  return { where, filtered, grapeQuery, drinkQuery };
}

export function inventoryFacets(
  grapes: readonly { name: string }[],
  statusRows: readonly { drinkStatus: string }[],
): InventoryPage["facets"] {
  const presentStatuses = new Set(statusRows.map((row) => row.drinkStatus));
  return {
    grapeVarieties: grapes.map((row) => row.name),
    drinkStatuses: drinkStatuses.filter((status) => presentStatuses.has(status)),
  };
}

export async function queryInventory({
  database,
  input,
  userId,
  now = new Date(),
}: {
  readonly database: BoozeDatabase;
  readonly input: InventoryQuery;
  readonly userId: string;
  readonly now?: Date;
}): Promise<InventoryPage> {
  const scopedInput = { ...input, userId, currentYear: now.getUTCFullYear() };
  const cursor = readPaginationCursor({
    cursorSchema: bottleCursorSchema,
    input: scopedInput,
    toolName: inventoryPageName,
  });
  const { where, filtered, grapeQuery, drinkQuery } = inventorySelection(
    database,
    userId,
    input,
    now,
  );
  const countQuery = database
    .with(filtered)
    .select({ totalCount: sql<number>`count(*)`.as("total_count") })
    .from(filtered);
  const pageQuery = authorisedBottleQuery({
    database,
    columns: bottleSummaryColumns,
    userId,
    where: and(
      where,
      cursor === null
        ? undefined
        : or(
            lt(bottles.createdAt, cursor.createdAt),
            and(eq(bottles.createdAt, cursor.createdAt), gt(bottles.id, cursor.id)),
          ),
    ),
  })
    .orderBy(desc(bottles.createdAt), asc(bottles.id))
    .limit(pageLimit(input));
  const [counts, rows, grapes, statusRows] = await database.batch([
    countQuery,
    pageQuery,
    grapeQuery,
    drinkQuery,
  ]);
  const page = pageFromRows({
    input: scopedInput,
    items: rows.map((row) => row.resource),
    cursorForItem: (row) => ({ createdAt: row.createdAt, id: row.id }),
    toolName: inventoryPageName,
  });
  return {
    data: page.items.map((row) => ({
      ...row,
      grapeVarieties: readGrapeVarieties(row.grapeVarieties),
    })),
    totalCount: counts[0]?.totalCount ?? 0,
    nextPageToken: page.metadata.nextPageToken,
    facets: inventoryFacets(grapes, statusRows),
  };
}

export async function getBottle({
  forEdit = false,
  bottleId,
  database,
  userId,
}: {
  readonly forEdit?: boolean;
  readonly bottleId: string;
  readonly database: BoozeDatabase;
  readonly userId: string;
}): Promise<BottleResource> {
  const details = authorisedBottleQuery({
    database,
    columns: {
      ...bottleColumns,
      storageLocationPath: bottleLocationPath().as("storage_location_path"),
      grapeVarieties:
        sql<string>`(select json_group_array(json_object('name', grape.name, 'percentage', constituent.percentage, 'blendText', constituent.blend_text) order by grape.name)
        from wine_constituents constituent join grape_varieties grape on grape.id = constituent.grape_variety_id
        where constituent.site_id = ${wineVintages.siteId} and constituent.wine_vintage_id = ${wineVintages.id})`.as(
          "grape_constituents",
        ),
    },
    userId,
    where: and(
      eq(bottles.id, bottleId),
      forEdit
        ? inArray(
            siteMemberships.role,
            siteRoleSchema.options.filter((role) =>
              roleHasSitePermission(role, "site.content.write"),
            ),
          )
        : undefined,
    ),
  }).limit(1);
  // Bind the evidence to the bottle assignment at the same instant as the
  // displayed facts and permissions, even during a concurrent reassignment.
  const scope = {
    database,
    userId,
    wineVintageId: sql`(select wine_vintage_id from bottles where id=${bottleId})`,
  };
  const [[result], criticReviews, awards] = await database.batch([
    details,
    listCriticReviews({ ...scope, includeSourceSite: forEdit }),
    listWineAwards(scope),
  ]);
  const row = result?.resource;
  if (row === undefined) throw new HTTPException(404, { message: "Bottle not found" });
  const grapeConstituents = z.array(grapeConstituentSchema).parse(JSON.parse(row.grapeVarieties));
  return {
    ...row,
    grapeConstituents,
    grapeVarieties: grapeConstituents.map((grape) => grape.name),
    criticReviews,
    awards,
  };
}

export async function getCatalogueSummary({
  database,
  userId,
  now = new Date(),
}: {
  readonly database: BoozeDatabase;
  readonly userId: string;
  readonly now?: Date;
}): Promise<CatalogueSummary> {
  const [counts, captures] = await Promise.all([
    authorisedBottleQuery({
      database,
      userId,
      where: eq(bottles.status, "in_stock"),
      columns: {
        inStockBottleCount: sql<number>`count(*)`.as("in_stock_count"),
        putAwayCount: sql<number>`count(*) filter(where ${bottles.needsPutAway})`.as(
          "put_away_count",
        ),
        drinkQueueBottleCount: sql<number>`coalesce(sum(case when ${inDrinkQueue(now)} then 1 else 0 end), 0)`,
      },
    }),
    getCaptureCounts({ database, userId }),
  ]);
  return {
    inStockBottleCount: counts[0]?.resource.inStockBottleCount ?? 0,
    drinkQueueBottleCount: counts[0]?.resource.drinkQueueBottleCount ?? 0,
    ...(counts[0] !== undefined && counts[0].resource.putAwayCount > 0
      ? { putAwayCount: counts[0].resource.putAwayCount }
      : {}),
    captures,
  };
}

export function withDrinkStatus(
  bottle: BottleResource,
  now: Date = new Date(),
): BottleWithDrinkStatus {
  return { ...bottle, drinkStatus: calculateDrinkStatus({ ...bottle, now }) };
}

export async function assertCanReadStorageLocation({
  database,
  storageLocationId,
  userId,
}: {
  readonly database: BoozeDatabase;
  readonly storageLocationId: string;
  readonly userId: string;
}): Promise<void> {
  const rows = await database
    .select({ id: storageLocations.id })
    .from(storageLocations)
    .innerJoin(siteMemberships, eq(storageLocations.siteId, siteMemberships.siteId))
    .where(and(eq(storageLocations.id, storageLocationId), eq(siteMemberships.userId, userId)))
    .limit(1);
  if (rows[0] === undefined)
    throw new HTTPException(404, { message: "Storage location not found" });
}
