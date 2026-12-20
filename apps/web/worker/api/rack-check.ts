import {
  bottleLocations,
  bottles,
  siteMemberships,
  storageLocations,
  users,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, eq, or, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import type { RackCheck, rackCheckInput } from "../../shared/rack-check.ts";
import { authorisedBottleQuery, bottleColumns as b } from "./catalogue-projections.ts";
import { roleHasSitePermission, siteRoleSchema } from "./auth.ts";
import { ordinaryBottle, stockKey, stockOrder } from "./stock-key.ts";

// A location can exist with no stock. Read membership, location and every
// direct bottle together. Previously observed IDs can now be elsewhere.
export async function readRack(
  database: BoozeDatabase,
  clerkUserId: string,
  input: z.infer<typeof rackCheckInput>,
): Promise<RackCheck> {
  const { siteId, rackId, tracked } = input;
  const userId = sql`(select ${users.id} from ${users} where ${users.clerkUserId} = ${clerkUserId})`;
  const access = database
    .select({ role: siteMemberships.role })
    .from(storageLocations)
    .innerJoin(siteMemberships, eq(siteMemberships.siteId, storageLocations.siteId))
    .where(
      and(
        eq(siteMemberships.userId, userId),
        eq(storageLocations.siteId, siteId),
        eq(storageLocations.id, rackId),
      ),
    );
  const inventory = authorisedBottleQuery({
    database,
    userId,
    columns: {
      id: b.id,
      ordinary: sql<number>`${ordinaryBottle()}`.as("ordinary"),
      stockRevision: b.stockRevision,
      wineVintageId: b.wineVintageId,
      displayName: b.displayName,
      wineryName: b.wineryName,
      vintageLabel: b.vintageLabel,
      vintageStatus: b.vintageStatus,
      region: b.region,
      volumeMl: b.volumeMl,
      storageLocationId: b.storageLocationId,
      positionHint: b.positionHint,
      bottleNumber: b.bottleNumber,
      bottleNotes: b.bottleNotes,
      reservedFor: b.reservedFor,
      barcode: b.barcode,
      lotCode: b.lotCode,
    },
    where: and(
      eq(bottles.siteId, siteId),
      eq(bottles.status, "in_stock"),
      or(
        eq(bottleLocations.storageLocationId, rackId),
        tracked.length === 0
          ? undefined
          : sql`${bottles.id} in (select value from json_each(${JSON.stringify(tracked)}))`,
      ),
    ),
  }).orderBy(...stockOrder());
  const [members, rows] = await database.batch([access, inventory]);
  const role = siteRoleSchema.safeParse(members[0]?.role);
  if (!role.success || !roleHasSitePermission(role.data, "site.read"))
    throw new HTTPException(404, { message: "Location unavailable" });
  const items = rows.map(({ resource }) => ({ ...resource, ordinary: resource.ordinary === 1 }));
  return {
    siteId,
    rackId,
    canEdit: roleHasSitePermission(role.data, "site.content.write"),
    stockKey: await stockKey(items.filter((item) => item.storageLocationId === rackId)),
    bottles: items,
  };
}
