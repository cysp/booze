import {
  bottleLocations,
  bottles,
  sites,
  wineries,
  wineVintages,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import {
  authorisedBottleQuery,
  bottleColumns,
  readGrapeVarieties,
} from "../api/catalogue-projections.ts";
import { bottleLocationPath, bottleTextSearch } from "../api/catalogue-search.ts";
import {
  calculateDrinkStatus,
  drinkUrgency,
  inDrinkQueue,
  type BottleWithDrinkStatus,
} from "../api/inventory.ts";
import { decodePageCursor, pageFromRows, pageLimit, type Page } from "../read-pagination.ts";
import type {
  bottleDetailSchema,
  bottleSummaryListOutputSchema,
  listDrinkQueueInputSchema,
  locationInventoryInputSchema,
  searchBottlesInputSchema,
} from "./schemas.ts";
import {
  containsAnyText,
  cursorPredicate,
  sqliteLower,
  drinkStatusExpression,
  jsonArrayContainsText,
  optionalContains,
  optionalEquals,
} from "./sql.ts";

const searchBottlesToolName = "cellar.search_bottles";
const listDrinkQueueToolName = "cellar.list_drink_queue";
const locationInventoryToolName = "cellar.list_location_bottles";

const bottleCursorSchema = z.strictObject({
  bottleId: z.string(),
  site: z.string(),
  storageLocationId: z.string(),
  vintageSort: z.number(),
  wine: z.string(),
  winery: z.string(),
});

type BottleSummary = z.infer<typeof bottleSummaryListOutputSchema.bottles>[number];

const summaryColumns = {
  bottleId: bottles.id,
  bottleNumber: bottles.bottleNumber,
  stockRevision: bottles.stockRevision,
  needsPutAway: bottles.needsPutAway,
  reservedFor: bottles.reservedFor,
  brand: wineVintages.brandName,
  drinkFromYear: wineVintages.drinkFromYear,
  drinkToYear: wineVintages.drinkToYear,
  grapeVarieties: bottleColumns.grapeVarieties,
  position: bottleLocations.positionHint,
  region: wineVintages.region,
  site: sites.name,
  siteId: bottles.siteId,
  storageLocation: bottleLocationPath(),
  storageLocationId: bottleColumns.storageLocationId,
  vintageLabel: bottleColumns.vintageLabel,
  vintageYear: wineVintages.vintageYear,
  wine: wineVintages.displayName,
  wineColor: wineVintages.wineColor,
  wineId: bottles.wineVintageId,
  wineType: wineVintages.wineType,
  winery: bottleColumns.wineryName,
  wineryId: bottleColumns.wineryId,
};

function bottleSummary(
  resource: Omit<BottleSummary, "grapeVarieties" | "drinkStatus" | "reservedFor"> & {
    readonly reservedFor: string | null;
    readonly grapeVarieties: string;
  },
  now: Date,
): BottleSummary {
  const { reservedFor, needsPutAway, ...fields } = resource;
  return {
    ...fields,
    ...(typeof reservedFor === "string" ? { reservedFor } : {}),
    ...(needsPutAway === true ? { needsPutAway } : {}),
    drinkStatus: calculateDrinkStatus({ ...resource, now }),
    grapeVarieties: readGrapeVarieties(resource.grapeVarieties),
  };
}

export async function listBottleSummaries({
  database,
  input,
  storageLocationId,
  userId,
}: {
  readonly database: BoozeDatabase;
  readonly input: z.infer<typeof searchBottlesInputSchema>;
  readonly storageLocationId: string | undefined;
  readonly userId: string;
}): Promise<Page<BottleSummary>> {
  return listBottleSummaryRows({
    database,
    input,
    toolName: searchBottlesToolName,
    status: input.status ?? "in_stock",
    userId,
    where: and(
      optionalEquals(bottles.siteId, input.siteId),
      optionalEquals(bottleLocations.storageLocationId, storageLocationId),
      optionalContains(wineries.name, input.winery),
      optionalContains(wineVintages.region, input.region),
      containsAnyText(input.wine, [
        wineVintages.brandName,
        wineVintages.baseName,
        wineVintages.designation,
        wineVintages.displayName,
      ]),
      jsonArrayContainsText(bottleColumns.grapeVarieties.sql, input.grapeVariety),
      optionalEquals(wineVintages.vintageYear, input.vintageYear),
      optionalEquals(drinkStatusExpression(), input.drinkStatus),
      bottleTextSearch(input.query),
    ),
  });
}

const urgencyCursorSchema = z.strictObject({
  urgency: z.number().int(),
  endYear: z.number().int(),
  wineId: z.string(),
  bottleId: z.string(),
});

export async function listDrinkQueueBottleSummaries({
  database,
  input,
  userId,
  now = new Date(),
}: {
  readonly database: BoozeDatabase;
  readonly input: z.infer<typeof listDrinkQueueInputSchema>;
  readonly userId: string;
  readonly now?: Date;
}): Promise<Page<BottleSummary>> {
  const where = inDrinkQueue(now, input.drinkStatuses);
  if (input.order === undefined) {
    return listBottleSummaryRows({
      database,
      input,
      toolName: listDrinkQueueToolName,
      userId,
      where,
      now,
    });
  }

  const scopedInput = { ...input, userId, currentYear: now.getUTCFullYear() };
  const cursor = decodePageCursor({
    cursorSchema: urgencyCursorSchema,
    input: scopedInput,
    toolName: listDrinkQueueToolName,
  });
  const { urgency, endYear } = drinkUrgency(now);
  const rows = await authorisedBottleQuery({
    database,
    userId,
    columns: { ...summaryColumns, urgency, endYear },
    where: and(
      eq(bottles.status, "in_stock"),
      where,
      cursorPredicate({
        cursor,
        sortKeys: [
          { cursorKey: "urgency", direction: "asc", expression: urgency },
          { cursorKey: "endYear", direction: "asc", expression: endYear },
          { cursorKey: "wineId", direction: "asc", expression: bottles.wineVintageId },
          { cursorKey: "bottleId", direction: "asc", expression: bottles.id },
        ],
      }),
    ),
  })
    .orderBy(asc(urgency), asc(endYear), asc(bottles.wineVintageId), asc(bottles.id))
    .limit(pageLimit(input));

  const page = pageFromRows({
    input: scopedInput,
    toolName: listDrinkQueueToolName,
    items: rows,
    cursorForItem: ({ resource }) => ({
      urgency: resource.urgency,
      endYear: resource.endYear,
      wineId: resource.wineId,
      bottleId: resource.bottleId,
    }),
  });
  return {
    metadata: page.metadata,
    items: page.items.map(({ resource: { urgency: _urgency, endYear: _endYear, ...resource } }) =>
      bottleSummary(resource, now),
    ),
  };
}

export async function listLocationBottleSummaries({
  database,
  input,
  storageLocationId,
  userId,
}: {
  readonly database: BoozeDatabase;
  readonly input: z.infer<typeof locationInventoryInputSchema>;
  readonly storageLocationId: string;
  readonly userId: string;
}): Promise<Page<BottleSummary>> {
  return listBottleSummaryRows({
    database,
    input,
    toolName: locationInventoryToolName,
    userId,
    where: eq(bottleLocations.storageLocationId, storageLocationId),
  });
}

async function listBottleSummaryRows({
  database,
  input,
  toolName,
  status = "in_stock",
  now = new Date(),
  userId,
  where,
}: {
  readonly database: BoozeDatabase;
  readonly input:
    | z.infer<typeof searchBottlesInputSchema>
    | z.infer<typeof listDrinkQueueInputSchema>
    | z.infer<typeof locationInventoryInputSchema>;
  readonly toolName: string;
  readonly status?: "in_stock" | "consumed";
  readonly now?: Date;
  readonly userId: string;
  readonly where: SQL | undefined;
}): Promise<Page<BottleSummary>> {
  const siteSort = sql<string>`lower(${sites.name})`;
  const storageLocationSort = sql<string>`coalesce(${bottleLocations.storageLocationId}, '')`;
  const vintageSort = sql<number>`coalesce(${wineVintages.vintageYear}, -1)`;
  const winerySort = sql<string>`lower(coalesce(${wineries.name}, ''))`;
  const wineSort = sql<string>`lower(${wineVintages.displayName})`;
  const cursor = decodePageCursor({
    cursorSchema: bottleCursorSchema,
    input,
    toolName,
  });

  const rows = await authorisedBottleQuery({
    database,
    userId,
    columns: summaryColumns,
    where: and(
      eq(bottles.status, status),
      where,
      cursorPredicate({
        cursor,
        sortKeys: [
          { cursorKey: "site", direction: "asc", expression: siteSort },
          { cursorKey: "storageLocationId", direction: "asc", expression: storageLocationSort },
          { cursorKey: "vintageSort", direction: "desc", expression: vintageSort },
          { cursorKey: "winery", direction: "asc", expression: winerySort },
          { cursorKey: "wine", direction: "asc", expression: wineSort },
          { cursorKey: "bottleId", direction: "asc", expression: bottles.id },
        ],
      }),
    ),
  })
    .orderBy(
      asc(siteSort),
      asc(storageLocationSort),
      desc(vintageSort),
      asc(winerySort),
      asc(wineSort),
      asc(bottles.id),
    )
    .limit(pageLimit(input));

  return pageFromRows({
    input,
    toolName,
    items: rows.map(({ resource }) => bottleSummary(resource, now)),
    cursorForItem: (bottle) => ({
      bottleId: bottle.bottleId,
      site: sqliteLower(bottle.site),
      storageLocationId: bottle.storageLocationId ?? "",
      vintageSort: bottle.vintageYear ?? -1,
      wine: sqliteLower(bottle.wine),
      winery: sqliteLower(bottle.winery),
    }),
  });
}

export function bottleDetail({
  bottle,
  storageLocationsById,
}: {
  readonly bottle: BottleWithDrinkStatus;
  readonly storageLocationsById: ReadonlyMap<string, string>;
}): z.infer<typeof bottleDetailSchema> {
  return {
    addressQualification: bottle.addressQualification,
    alcoholPercent: bottle.alcoholPercent,
    appellation: bottle.appellation,
    barcode: bottle.barcode,
    baseName: bottle.baseName,
    bottleId: bottle.id,
    bottleNotes: bottle.bottleNotes,
    bottleNumber: bottle.bottleNumber,
    stockRevision: bottle.stockRevision,
    ...(typeof bottle.reservedFor === "string" ? { reservedFor: bottle.reservedFor } : {}),
    ...(bottle.needsPutAway === true ? { needsPutAway: true } : {}),
    ...(typeof bottle.acquiredAt === "string" ? { acquiredAt: bottle.acquiredAt } : {}),
    ...(typeof bottle.supplier === "string" ? { supplier: bottle.supplier } : {}),
    brand: bottle.brandName,
    classification: bottle.classification,
    country: bottle.country,
    createdAt: bottle.createdAt,
    description: bottle.description,
    designation: bottle.designation,
    drinkFromYear: bottle.drinkFromYear,
    drinkStatus: bottle.drinkStatus,
    drinkToYear: bottle.drinkToYear,
    drinkingAdvice: bottle.drinkingAdvice,
    grapeVarieties: [...bottle.grapeVarieties],
    labelText: bottle.labelText,
    lotCode: bottle.lotCode,
    position: bottle.positionHint,
    region: bottle.region,
    site: bottle.siteName,
    siteId: bottle.siteId,
    sourceUrl: bottle.sourceUrl,
    status: bottle.status,
    storageLocation:
      bottle.storageLocationId === null
        ? null
        : (storageLocationsById.get(bottle.storageLocationId) ?? bottle.storageLocationName),
    storageLocationId: bottle.storageLocationId,
    vintageLabel: bottle.vintageLabel,
    vintageYear: bottle.vintageYear,
    volumeMl: bottle.volumeMl,
    wine: bottle.displayName,
    wineColor: bottle.wineColor,
    wineNotes: bottle.wineNotes,
    wineType: bottle.wineType,
    wineId: bottle.wineVintageId,
    winery: bottle.wineryName,
    wineryId: bottle.wineryId,
  };
}
