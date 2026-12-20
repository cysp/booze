import {
  createD1Client,
  siteMemberships,
  stockOperations as log,
  wineVintages,
} from "@chikachow/booze-db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { stockActivityPageSchema } from "../../shared/stock-activity.ts";
import { stockActionSchema } from "../../shared/stock-actions.ts";
import { requireAuthenticatedUser } from "../api/auth.ts";
import { readPageQuerySchema } from "../api/read-page-input.ts";
import type { Bindings } from "../api/types.ts";
import { pageFromRows, pageLimit, readPaginationCursor } from "../read-pagination.ts";

const toolName = "http.stock-activity";
const cursorSchema = z.strictObject({ createdAt: z.string(), id: z.uuid() });

// Read only the caller's own confirmed actions at sites still accessible to them.
// Neither other actors' receipts nor the full snapshots belong in the browser.
export const stockActivityRoutes = new Hono<{ Bindings: Bindings }>().get(
  "/stock/activity",
  async (context) => {
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const input = { ...readPageQuerySchema.parse(context.req.query()), userId };
    const cursor = readPaginationCursor({ input, toolName, cursorSchema });
    const visible = and(eq(log.userId, userId), isNull(log.undoOf));
    const membership = and(
      eq(siteMemberships.siteId, log.siteId),
      eq(siteMemberships.userId, log.userId),
    );
    const [counts, rows] = await database.batch([
      database
        .select({ total: sql<number>`count(*)` })
        .from(log)
        .innerJoin(siteMemberships, membership)
        .where(visible),
      database
        .select({
          id: log.operationId,
          siteId: log.siteId,
          createdAt: log.createdAt,
          action: sql<string>`json_extract(${log.requestJson},'$.action')`.as("action"),
          quantity: sql<number>`json_array_length(${log.beforeJson})`.as("quantity"),
          undone:
            sql<number>`exists(select 1 from stock_operations inverse where inverse.user_id=${log.userId} and inverse.undo_of=${log.operationId})`.as(
              "undone",
            ),
          filtered:
            sql<number>`json_extract(${log.requestJson},'$.filters.query') is not null or json_extract(${log.requestJson},'$.filters.stock') is not null or json_extract(${log.requestJson},'$.filters.drinkQueue')='true'`.as(
              "filtered",
            ),
          rack: sql<number>`json_extract(${log.requestJson},'$.lines[0].rackId') is not null`.as(
            "rack",
          ),
          locationId: sql<
            string | null
          >`case when json_array_length(${log.requestJson},'$.lines')=1 then json_extract(${log.beforeJson},'$[0].storageLocationId') end`.as(
            "location_id",
          ),
          volumeMl: sql<
            number | null
          >`case when json_array_length(${log.requestJson},'$.lines')=1 then json_extract(${log.beforeJson},'$[0].volumeMl') end`.as(
            "volume_ml",
          ),
          wine: sql<
            string | null
          >`trim(coalesce(${wineVintages.vintageLabel},'') || ' ' || ${wineVintages.displayName})`.as(
            "wine",
          ),
        })
        .from(log)
        .innerJoin(siteMemberships, membership)
        .leftJoin(
          wineVintages,
          and(
            eq(wineVintages.siteId, log.siteId),
            sql`${wineVintages.id}=json_extract(${log.beforeJson},'$[0].wineVintageId')`,
          ),
        )
        .where(
          and(
            visible,
            cursor === null
              ? undefined
              : sql`(${log.createdAt},${log.operationId}) < (${cursor.createdAt},${cursor.id})`,
          ),
        )
        .orderBy(desc(log.createdAt), desc(log.operationId))
        .limit(pageLimit(input)),
    ]);
    const page = pageFromRows({
      input,
      toolName,
      items: rows,
      cursorForItem: ({ createdAt, id }) => ({ createdAt, id }),
    });
    return context.json(
      stockActivityPageSchema.parse({
        data: page.items.map((row) => ({
          ...row,
          action: stockActionSchema.parse(JSON.parse(row.action)),
          undone: row.undone === 1,
          filtered: row.filtered === 1,
          rack: row.rack === 1,
        })),
        totalCount: counts[0]?.total ?? 0,
        nextPageToken: page.metadata.nextPageToken,
      }),
    );
  },
);
