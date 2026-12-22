import { physicalBottle } from "../api/physical-stock.ts";
import { bottleCaptures, bottles, createD1Client, siteMemberships } from "@chikachow/booze-db";
import { and, eq, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireAuthenticatedUser } from "../api/auth.ts";
import type { Bindings } from "../api/types.ts";

// A delivery groups independently committed stock. A tab can be interrupted
// after a save, so derive progress from authorised records on every refresh.
export const deliveryRoutes = new Hono<{ Bindings: Bindings }>().get(
  "/deliveries/:id",
  async (context) => {
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const deliveryId = z.uuid().parse(context.req.param("id"));
    const [stock, captures] = await database.batch([
      database
        .select({
          added: sql<number>`count(*)`.as("added"),
          putAway:
            sql<number>`count(*) filter(where ${bottles.needsPutAway} and ${bottles.status}='in_stock')`.as(
              "put_away",
            ),
        })
        .from(bottles)
        .innerJoin(siteMemberships, eq(siteMemberships.siteId, bottles.siteId))
        .where(
          and(
            physicalBottle,
            eq(siteMemberships.userId, userId),
            eq(bottles.deliveryId, deliveryId),
          ),
        ),
      database
        .select({ pending: sql<number>`count(*)` })
        .from(bottleCaptures)
        .innerJoin(siteMemberships, eq(siteMemberships.siteId, bottleCaptures.siteId))
        .where(
          and(
            eq(siteMemberships.userId, userId),
            eq(bottleCaptures.deliveryId, deliveryId),
            ne(bottleCaptures.status, "imported"),
          ),
        ),
    ]);
    return context.json({
      deliveryId,
      added: stock[0]?.added ?? 0,
      putAway: stock[0]?.putAway ?? 0,
      pending: captures[0]?.pending ?? 0,
    });
  },
);
