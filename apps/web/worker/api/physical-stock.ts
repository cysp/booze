import { bottles } from "@chikachow/booze-db";
import { sql, type SQL } from "drizzle-orm";

// A void keeps identity, evidence and placement available for a later correction.
// It is never physical stock, including in historical totals and edit guards.
export const physicalBottle = sql`${bottles.status}<>'voided'`;
export function wineBottleCount(siteId: SQL | string, wineId: SQL | string): SQL<number> {
  return sql<number>`(select count(*) from bottles related where related.site_id=${siteId} and related.status<>'voided' and related.wine_vintage_id=${wineId})`;
}
