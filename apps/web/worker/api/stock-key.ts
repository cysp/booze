import { bottleLocations, bottles } from "@chikachow/booze-db";
import { asc, sql, type SQL } from "drizzle-orm";
import { additionFingerprint } from "../../shared/addition-operation.ts";

// A stock key identifies the membership and versions of one filtered rack/size
// group. The command still has to authorise its caller and validate the facts.
export async function stockKey(
  rows: readonly { readonly id: string; readonly stockRevision: number }[],
): Promise<string> {
  return additionFingerprint(
    rows
      .map(({ id, stockRevision }) => [id, stockRevision] as const)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export function ordinaryBottle(): SQL {
  return sql`(${bottles.reservedFor} is null and coalesce(${bottles.notes}, '') = ''
 and coalesce(${bottles.bottleNumber}, '') = '' and coalesce(${bottleLocations.positionHint}, '') = '')`;
}

export function stockOrder(): SQL[] {
  return [
    sql`${bottles.acquiredAt} is null`,
    asc(bottles.acquiredAt),
    asc(bottles.createdAt),
    asc(bottles.id),
  ];
}

export function unchangedStock(
  candidates: SQL,
  rows: readonly { readonly id: string; readonly stockRevision: number }[],
): SQL {
  const expected = JSON.stringify(rows.map((row) => [row.id, row.stockRevision]));
  return sql`with current_stock as ${candidates},
    expected as (select json_extract(value, '$[0]') as id, json_extract(value, '$[1]') as revision from json_each(${expected}))
    select (select count(*) from current_stock) = (select count(*) from expected)
    and not exists (select id, stock_revision from current_stock except select id, revision from expected)`;
}
