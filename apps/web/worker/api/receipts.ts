import { stockKey, unchangedStock } from "./stock-key.ts";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { entityIdSchema } from "../../shared/entity-id.ts";
import { additionFingerprint } from "../../shared/addition-operation.ts";
import {
  receiptFacts,
  type ReceiptRack,
  type ReceiptReview,
  type receiptPage,
} from "../../shared/receiving.ts";
import type { OperationContext } from "../operation-transaction.ts";
import { pageFromRows, pageLimit, readPaginationCursor } from "../read-pagination.ts";
import { retainedImports } from "./label-evidence.ts";
import { readPageQuerySchema } from "./read-page-input.ts";
export const receiptQuery = readPageQuerySchema
  .extend({ bottleId: entityIdSchema.optional(), siteId: entityIdSchema.optional() })
  .strict();
export const retainReceiptTool = "http.cellar.retain_receipt";
export const correctionTool = "http.cellar.correct_receipt";
const toolName = "http.receipts";

// The first original ID remains an anchor even after correcting to zero.
// Never infer siblings from a wine, delivery or timestamp. Only completed
// photo imports with corroborating run results can establish membership.
export function receiptSnapshots(userId: string, bottleId?: string): SQL {
  return sql`with ${retainedImports(userId)},
 sources as (
 select a.site_id as site, a.created_at as entered, null as capture, case when json_valid(a.result_json) then a.result_json end as result
 from addition_receipts a join site_memberships m on a.site_id=m.site_id and m.user_id=${userId}
 where a.kind='bottles' and exists (
  select 1 from mcp_tool_audit_events e
  where e.target_kind='bottle' and e.target_persisted_id=case when json_valid(a.result_json) then json_extract(a.result_json,'$.bottleIds[0]') end
    and e.site_id=a.site_id and e.user_id=a.user_id and e.tool_name in ('cellar.add_bottles','http.cellar.add_bottles')
    and e.after_json=a.result_json and e.affected_record_count=json_array_length(e.after_json,'$.bottleIds'))
 union all
 select l.siteId,b.created_at,l.captureId,r.receipt from links l join receipts r on r.captureId=l.captureId
 join bottles b on b.site_id=l.siteId and b.id=json_extract(r.ids,'$[0]')
 union all
 select a.site_id,b.created_at,a.target_persisted_id,a.after_json
 from mcp_tool_audit_events a join site_memberships m on m.site_id=a.site_id and m.user_id=${userId}
 join bottles b on b.site_id=a.site_id and b.id=json_extract(a.after_json,'$.bottleIds[0]')
 where a.target_kind='capture' and a.tool_name=${retainReceiptTool}
 ),
 originals as (
 select site,entered,capture,json_extract(result,'$.bottleIds[0]') as anchor,
 json_extract(result,'$.wineVintageId') as wine,json_extract(result,'$.bottleIds') as ids
 from sources where json_type(result,'$.bottleIds')='array' and json_array_length(result,'$.bottleIds') between 1 and 24
 and (capture is not null or json_extract(result,'$.siteId')=site)
 ),
 corrections as (
 select a.site_id as site,a.target_persisted_id as anchor,a.created_at as entered,a.rowid as ordinal,a.after_json as outcome
 from mcp_tool_audit_events a where a.tool_name=${correctionTool} and a.target_kind='receipt'
 and exists(select 1 from originals o where o.anchor=a.target_persisted_id and o.site=a.site_id)
 ),
 members as (
 select o.site,o.anchor,i.key as position,i.value as id from originals o,json_each(o.ids) i
 union all
 select c.site,c.anchor,json_extract(c.outcome,'$.previous')+i.key,i.value from corrections c,json_each(c.outcome,'$.added') i
 ),
 checked as (
 select *,count(*) over(partition by site,id) as claims from members
 ),
 groups_ as (
 select o.site,o.anchor,o.entered,o.wine,o.capture,o.ids,
 max(case when m.position=0 then b.supplier end) as supplier,
 max(case when m.position=0 then b.acquired_at end) as acquired,
 max(case when m.position=0 then b.delivery_id end) as delivery,
 json_group_array(json_object('id',b.id,'wineVintageId',b.wine_vintage_id,'status',b.status,
 'stockRevision',b.stock_revision,'storageLocationId',bl.storage_location_id,'positionHint',bl.position_hint,
 'needsPutAway',json(case when b.needs_put_away then 'true' else 'false' end),'reservedFor',b.reserved_for,
 'volumeMl',b.volume_ml,'bottleNumber',b.bottle_number,'barcode',b.barcode,'lotCode',b.lot_code,'notes',b.notes)
 order by m.position) as items
 from originals o join checked m on m.site=o.site and m.anchor=o.anchor
 left join bottles b on b.id=m.id and b.site_id=o.site
 left join bottle_locations bl on bl.bottle_id=b.id and bl.site_id=b.site_id
 group by o.site,o.anchor
 having count(*)=count(b.id) and max(m.claims)=1 and count(*) between 1 and 24
 ${bottleId === undefined ? sql`` : sql`and max(b.id=${bottleId})=1`}
 )
 select g.site as siteId,g.anchor as id,g.entered as recordedAt,json_object('id',g.anchor,'siteId',g.site,'wineVintageId',g.wine,
 'wine',case when p.name is not null and instr(w.display_name,p.name)=0 then p.name||' · ' else '' end||case when w.vintage_label='Unknown' then '' else w.vintage_label||' ' end||w.display_name,
 'captureId',g.capture,'recordedAt',g.entered,'original',json_array_length(g.ids),'members',json(g.items),
 'supplier',g.supplier,'acquiredAt',g.acquired,'deliveryId',g.delivery,
 'corrections',json((select json_group_array(json_object('recordedAt',c.entered,
 'previous',json_extract(c.outcome,'$.previous'),'received',json_extract(c.outcome,'$.received'),
 'reason',json_extract(c.outcome,'$.reason'),'ids',json_extract(c.outcome,'$.ids')) order by c.ordinal desc)
 from corrections c where c.site=g.site and c.anchor=g.anchor))) as facts
 from groups_ g join wine_vintages w on w.id=g.wine and w.site_id=g.site
 left join wineries p on p.id=w.winery_id and p.site_id=g.site`;
}
export async function reviewReceipt(facts: string): Promise<ReceiptReview> {
  return { ...receiptFacts.parse(JSON.parse(facts)), revision: await additionFingerprint(facts) };
}
export async function listReceipts(
  { database, userId }: OperationContext,
  query: z.infer<typeof receiptQuery>,
): Promise<z.infer<typeof receiptPage>> {
  const input = { ...query, userId };
  const cursor = readPaginationCursor({
    input,
    toolName,
    cursorSchema: z.strictObject({ id: entityIdSchema, recordedAt: z.string() }),
  });
  const rows = await database.all<{
    id: string;
    recordedAt: string;
    facts: string;
    total: number;
  }>(sql`
 select * from (select *,count(*) over() as total from (${receiptSnapshots(userId, query.bottleId)}) where (${query.siteId ?? null} is null or siteId=${query.siteId ?? null}))
 ${cursor === null ? sql`` : sql`where (recordedAt,id)<(${cursor.recordedAt},${cursor.id})`}
 order by recordedAt desc,id desc limit ${pageLimit(input)}`);
  const page = pageFromRows({
    input,
    toolName,
    items: rows,
    cursorForItem: ({ id, recordedAt }) => ({ id, recordedAt }),
  });
  return {
    totalCount: rows[0]?.total ?? 0,
    nextPageToken: page.metadata.nextPageToken,
    data: await Promise.all(page.items.map(async (row) => reviewReceipt(row.facts))),
  };
}

export async function receiptRackGuard(
  { database, userId }: OperationContext,
  rack: ReceiptRack,
): Promise<SQL | null> {
  const current = sql`select b.id,b.stock_revision from bottles b join bottle_locations l on l.bottle_id=b.id and l.site_id=b.site_id
 join site_memberships m on m.site_id=b.site_id and m.user_id=${userId}
 where b.site_id=${rack.siteId} and b.status='in_stock' and l.storage_location_id=${rack.rackId}`;
  const rows = await database.all<{ id: string; stockRevision: number }>(
    sql`select id,stock_revision as stockRevision from (${current})`,
  );
  if ((await stockKey(rows)) !== rack.stockKey) return null;
  return sql`exists(select 1 from storage_locations where site_id=${rack.siteId} and id=${rack.rackId})
 and (${unchangedStock(sql`(${current})`, rows)})`;
}

export function receiptOrigin(userId: string, allowed: SQL, bottleId: string): SQL<string | null> {
  // Only a completed import with consistent physical links can establish a
  // photo allocation. A submission receipt alone proves no stock was added.
  return sql<
    string | null
  >`(with ${retainedImports(userId, sql`select site_id as siteId,wine_vintage_id as wineVintageId from (${allowed})`, bottleId)},
 origins as (
   select a.after_json as receipt,case when json_valid(a.input_json) then json_extract(a.input_json,'$.positionHint') end as position from mcp_tool_audit_events a
   where a.site_id=visible.site_id and a.target_kind='bottle'
     and a.tool_name in ('cellar.add_bottles','http.cellar.add_bottles') and a.affected_record_count>0
     and instr(a.after_json,json_quote(${bottleId}))>0
     and case when json_valid(a.after_json) then json_extract(a.after_json,'$.siteId')=a.site_id
       and exists(select 1 from json_each(a.after_json,'$.bottleIds') where value=${bottleId}) end
   union all
   select a.after_json,null from mcp_tool_audit_events a
   where a.site_id=visible.site_id and a.target_kind='capture' and a.tool_name=${retainReceiptTool}
     and exists(select 1 from json_each(a.after_json,'$.bottleIds') where value=${bottleId})
   union all
   select json_object('bottleIds',json_extract(a.after_json,'$.added'),
     'storageLocationId',json_extract(a.input_json,'$.change.storageLocationId')),null
   from mcp_tool_audit_events a where a.site_id=visible.site_id and a.target_kind='receipt' and a.tool_name=${correctionTool}
     and exists(select 1 from json_each(a.after_json,'$.added') where value=${bottleId})
   union all
   select r.receipt,null from links l join receipts r on r.captureId=l.captureId
     where l.physical and l.siteId=visible.site_id and json_type(r.receipt,'$.allocation')='object'
 )
 select case when count(*)=1 and (json_type(receipt,'$.allocation')='object' or json_type(receipt,'$.storageLocationId') in ('text','null')) then json_object('positionHint',position,'bottleIds',json_extract(receipt,'$.bottleIds'),
   'allocation',json_extract(receipt,'$.allocation'),'storageLocationId',json_extract(receipt,'$.storageLocationId')) end from origins)`;
}
