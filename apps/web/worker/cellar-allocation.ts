import { sql } from "drizzle-orm";
import type { CommandInput } from "../shared/cellar-command.ts";
import { maximumActions } from "../shared/cellar-change.ts";
import { ChangeError, limitError } from "./cellar-effects.ts";
import { eligibleForAllocation } from "./cellar-reader.ts";
import { inPersonalCellar } from "./api/auth.ts";
import type { WriterContext } from "./cellar-writer.ts";

type Change = CommandInput<"change_bottles">["changes"][number];

// Evaluate all matches together. Rank before limiting so even a difference
// beyond the first page or an overlap with another match is visible.
export async function allocate(
  { db, scope }: WriterContext,
  changes: Change[],
): Promise<Map<number, string[]>> {
  const requests = [];
  const exact: string[] = [];
  let count = 0;
  for (const [index, { target, action }] of changes.entries()) {
    count += "match" in target ? target.quantity : target.bottleIds.length;
    if (count > maximumActions) throw limitError("actions", index);
    if (!("match" in target)) {
      exact.push(...target.bottleIds);
      continue;
    }
    if (
      "set" in action &&
      Object.keys(action.set).some((key) => !["locationId", "reservedFor"].includes(key))
    )
      throw ChangeError.invalid(index, "exactTargets");
    const subset = target.match.withinBottleIds;
    if (subset && new Set(subset).size !== subset.length) throw new ChangeError("duplicate", index);
    requests.push({ ...target.match, quantity: target.quantity, idx: index });
  }
  const result = new Map<number, string[]>();
  if (requests.length === 0) return result;
  const rows = await db.all<{ idx: number; id: string; ambiguous: number; overlap: number }>(sql`
 with candidates as (
 select r.value->>'idx' idx,r.value->>'quantity' qty,cellar_bottles.id,
 json_array(location_id,volume_ml,details_json->>'lot',details_json->>'packaging',
  (select json_group_array(json_array(value->>'scope',value->>'scheme',value->>'value') order by value->>'scope',value->>'scheme',value->>'value') from json_each(details_json,'$.identifiers'))) facts
 from json_each(${JSON.stringify(requests)}) r join cellar_bottles
 on beverage_id=r.value->>'beverageId'
 where ${inPersonalCellar(scope, sql`cellar_bottles.site_id`)} and ${eligibleForAllocation}
 and (json_type(r.value,'$.withinBottleIds') is null or cellar_bottles.id in (select value from json_each(r.value,'$.withinBottleIds')))
 and (json_type(r.value,'$.volumeMl') is null or volume_ml is (r.value->>'volumeMl'))
 and (json_type(r.value,'$.locationId') is null or location_id is (r.value->>'locationId'))
 and (json_type(r.value,'$.lot') is null or (details_json->>'lot') is (r.value->>'lot'))
 and (json_type(r.value,'$.packaging') is null or (details_json->>'packaging') is (r.value->>'packaging'))
 ), ranked as (
 select idx,id,qty,row_number() over(partition by idx order by id) n,
 count(*) over pool > qty and min(facts) over pool <> max(facts) over pool ambiguous,
 max(counted) over pool > 1 overlap
 from (select *,count(*) over(partition by id) + (id in (select value from json_each(${JSON.stringify(exact)}))) counted from candidates)
 window pool as (partition by idx))
 select idx,id,ambiguous,overlap from ranked where n<=qty order by idx,n`);
  for (const { idx, id, ambiguous, overlap } of rows) {
    if (ambiguous || overlap) throw new ChangeError("ambiguous", idx);
    const ids = result.get(idx) ?? [];
    ids.push(id);
    result.set(idx, ids);
  }
  for (const { idx, quantity } of requests)
    if (result.get(idx)?.length !== quantity) throw new ChangeError("unavailable", idx);
  return result;
}
