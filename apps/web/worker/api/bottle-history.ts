import type { BoozeDatabase } from "@chikachow/booze-db";
import { sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  historyStateSchema,
  placementSchema,
  type BottleChange,
  type BottleHistoryPage,
} from "../../shared/bottle-history.ts";
import { placementProblem } from "../../shared/allocation.ts";
import { entityIdSchema } from "../../shared/entity-id.ts";
import { pageFromRows, pageLimit, readPaginationCursor } from "../read-pagination.ts";
import { retainedImports } from "./label-evidence.ts";
import { readPageQuerySchema } from "./read-page-input.ts";

export const bottleHistoryQuerySchema = readPageQuerySchema
  .extend({ siteId: entityIdSchema, bottleId: entityIdSchema })
  .strict();
type Input = z.infer<typeof bottleHistoryQuerySchema>;
const cursorSchema = z.strictObject({ sequence: z.number().int().positive() });
const toolName = "http.bottle-history";

const receiptSchema = z.object({
  bottleIds: z.array(z.string().min(1)).min(1),
  storageLocationId: entityIdSchema.nullable().optional(),
  positionHint: z.string().nullish(),
  allocation: z
    .object({
      splits: z.array(
        placementSchema.extend({
          storageLocationId: entityIdSchema.nullable(),
          quantity: z.number().int().positive(),
        }),
      ),
    })
    .nullish(),
});

// The writer expands the split quantities in order. A missing or ambiguous
// receipt cannot establish where a bottle started, even if it has a rack now.
function initialPlacement(
  raw: string | null,
  bottleId: string,
): BottleHistoryPage["acquisition"]["initial"] {
  if (raw === null) return null;
  const result = receiptSchema.safeParse(JSON.parse(raw));
  if (!result.success) return null;
  const { bottleIds, allocation, storageLocationId, positionHint } = result.data;
  const quantity = bottleIds.length;
  let offset = bottleIds.indexOf(bottleId);
  if (offset < 0 || new Set(bottleIds).size !== quantity) return null;
  if (!allocation)
    return storageLocationId === undefined ||
      placementProblem({ storageLocationId, positionHint }) !== undefined
      ? null
      : {
          ...placementSchema.parse({ storageLocationId, positionHint }),
          quantity,
          groupSize: quantity,
          split: false,
        };
  if (
    allocation.splits.some((row) => placementProblem(row) !== undefined) ||
    allocation.splits.reduce((sum, row) => sum + row.quantity, 0) !== quantity
  )
    return null;
  for (const row of allocation.splits) {
    if (offset < row.quantity)
      return {
        ...placementSchema.parse(row),
        quantity,
        groupSize: row.quantity,
        split: allocation.splits.length > 1,
      };
    offset -= row.quantity;
  }
  return null;
}

function origin(userId: string, allowed: SQL, bottleId: string) {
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
   select r.receipt,null from links l join receipts r on r.captureId=l.captureId
     where l.physical and l.siteId=visible.site_id and json_type(r.receipt,'$.allocation')='object'
 )
 select case when count(*)=1 and (json_type(receipt,'$.allocation')='object' or json_type(receipt,'$.storageLocationId') in ('text','null')) then json_object('positionHint',position,'bottleIds',json_extract(receipt,'$.bottleIds'),
   'allocation',json_extract(receipt,'$.allocation'),'storageLocationId',json_extract(receipt,'$.storageLocationId')) end from origins)`;
}

// All three paths write their actual changes to the same transaction log.
// Stock actions include only changed pairs, in matching array positions.
// Exact edits can change several physical facts at once. Location deletion
// detaches a bottle without claiming that anyone physically moved it.
function recordedChanges(allowed: SQL): SQL {
  return sql`with visible as (${allowed}),
 events as (
   select a.rowid as ordinal,a.created_at as entered,case when substr(a.tool_name,1,5)='http.' then substr(a.tool_name,6) else a.tool_name end as action,
     a.user_id as actor,a.site_id as site,a.target_persisted_id as target,
     a.target_kind as kind,a.before_json as prior,a.after_json as current,
     a.input_json as input,b.id as bottle
   from visible b join mcp_tool_audit_events a on a.site_id=b.site_id
   where a.affected_record_count>0 and a.target_kind in ('bottle','location')
     and (a.target_persisted_id=b.id or instr(a.before_json,json_quote(b.id))>0)
     and json_valid(a.before_json) and json_valid(a.after_json)
 ),
 pairs as (
   select ordinal,entered,site,prior,current,'individual' as selection,0 as reversal,null as occurred
   from events where kind='bottle' and target=bottle
    and action in ('cellar.edit_bottle','cellar.set_bottle_location','cellar.mark_bottle_consumed','cellar.restore_bottle')
    and json_extract(prior,'$.bottleId')=bottle and json_extract(current,'$.bottleId')=bottle
    and json_extract(prior,'$.siteId')=site and json_extract(current,'$.siteId')=site
   union all
   -- The original MCP writer recorded identity on the target and input,
   -- and recorded only the affected fields in the two snapshots.
   select ordinal,entered,site,prior,current,case when action='cellar.set_bottle_location' then 'legacyMove' else 'individual' end,0,null from events
   where kind='bottle' and target=bottle and case when json_valid(input) then json_extract(input,'$.bottleId')=bottle end
     and json_type(prior,'$.bottleId') is null and json_type(current,'$.bottleId') is null
     and json_type(prior,'$.siteId') is null and json_type(current,'$.siteId') is null
     and ((action='cellar.mark_bottle_consumed' and json_extract(prior,'$.status')='in_stock'
       and json_extract(current,'$.status')='consumed')
      or (action='cellar.set_bottle_location' and json_type(prior,'$.storageLocationId') is not null
       and json_type(current,'$.storageLocationId') is not null))
   union all
   select e.ordinal,e.entered,e.site,item.value,json_extract(e.current,'$['||item.key||']'),
     case when json_extract(original.request_json,'$.lines[0].pick')='rack' then 'rack'
       when json_extract(original.request_json,'$.lines[0].pick') is not null then 'quantity'
       else 'individual' end,
     op.undo_of is not null,
     case when op.undo_of is null then json_extract(op.request_json,'$.action.occurredOn') end
   from events e join stock_operations op on op.site_id=e.site and op.user_id=e.actor
    and op.operation_id=case when json_valid(e.input) then json_extract(e.input,'$.operationId') end
   join stock_operations original on original.site_id=op.site_id and original.user_id=op.user_id
    and original.operation_id=coalesce(op.undo_of,op.operation_id)
   join json_each(e.prior) item
   where e.kind='bottle' and e.action in ('cellar.undo_stock','cellar.stock_move','cellar.stock_drink','cellar.stock_reserve','cellar.stock_release','cellar.stock_remove')
     and item.type='object' and json_extract(item.value,'$.id')=e.bottle
     and json_extract(e.current,'$['||item.key||'].id')=e.bottle
   union all
   select e.ordinal,e.entered,e.site,item.value,'{"storageLocationId":null}','location',0,null
   from events e join json_each(e.prior,'$.bottleLocations') item
   where e.kind='location' and e.action='cellar.delete_storage_location'
     and item.type='object' and json_extract(item.value,'$.bottleId')=e.bottle
     and json_extract(item.value,'$.storageLocationId')=e.target
 ),
 changes as (
  select *,row_number() over (order by entered,ordinal) as sequence,count(*) over () as total
  from pairs where json_extract(prior,'$.status','$.storageLocationId','$.positionHint','$.position','$.reservedFor','$.needsPutAway','$.wineVintageId')
    is not json_extract(current,'$.status','$.storageLocationId','$.positionHint','$.position','$.reservedFor','$.needsPutAway','$.wineVintageId')
 )
 select sequence,total,entered,selection,reversal,occurred,
    ${snapshot(sql`prior`)} as previousState,${snapshot(sql`current`)} as nextState,
    case when json_extract(prior,'$.wineVintageId')<>json_extract(current,'$.wineVintageId')
    then json_object('from',json(${wineName(sql`prior`)}),'to',json(${wineName(sql`current`)})) end as assignment
 from changes`;
}

function wineName(state: SQL) {
  return sql`(select json_object('id',w.id,'name',case when p.name is not null and instr(w.display_name,p.name)=0 then p.name||' · ' else '' end||w.vintage_label||' '||w.display_name)
 from wine_vintages w left join wineries p on p.site_id=w.site_id and p.id=w.winery_id
 where w.site_id=changes.site and w.id=json_extract(${state},'$.wineVintageId'))`;
}
function snapshot(state: SQL) {
  return sql`json_object('status',json_extract(${state},'$.status'),
 'storageLocationId',json_extract(${state},'$.storageLocationId'),
 'positionHint',coalesce(json_extract(${state},'$.positionHint'),json_extract(${state},'$.position')),
 'reservedFor',json_extract(${state},'$.reservedFor'),
 'needsPutAway',json(case when json_extract(${state},'$.needsPutAway') then 'true' else 'false' end))`;
}

export async function queryBottleHistory(
  database: BoozeDatabase,
  userId: string,
  query: Input,
): Promise<BottleHistoryPage> {
  const input = { ...query, userId };
  const cursor = readPaginationCursor({ cursorSchema, input, toolName });
  const allowed = sql`select b.* from bottles b join site_memberships m on m.site_id=b.site_id and m.user_id=${userId} where b.site_id=${query.siteId} and b.id=${query.bottleId}`;
  const [[summary], rows] = await database.batch([
    database
      .select({
        recordedAt: sql<string>`created_at`,
        acquiredAt: sql<string | null>`acquired_at`,
        supplier: sql<string | null>`supplier`,
        delivery: sql<number>`delivery_id is not null`,
        receipt: origin(userId, allowed, query.bottleId),
      })
      .from(sql`(${allowed}) visible`),
    database
      .select({
        sequence: sql<number>`sequence`,
        total: sql<number>`total`,
        recordedAt: sql<string>`entered`,
        selection: sql<BottleChange["selection"] | "legacyMove">`selection`,
        reversal: sql<number>`reversal`,
        occurredOn: sql<string | null>`occurred`,
        before: sql<string>`previousState`,
        after: sql<string>`nextState`,
        assignment: sql<string | null>`assignment`,
      })
      .from(sql`(${recordedChanges(allowed)})`)
      .where(cursor === null ? undefined : sql`sequence<${cursor.sequence}`)
      .orderBy(sql`sequence desc`)
      .limit(pageLimit(input)),
  ]);
  if (!summary) throw new HTTPException(404, { message: "Bottle not found" });
  const page = pageFromRows({
    input,
    toolName,
    items: rows,
    cursorForItem: ({ sequence }) => ({ sequence }),
  });
  const { receipt, delivery, ...facts } = summary;
  return {
    acquisition: {
      ...facts,
      delivery: delivery === 1,
      initial: initialPlacement(receipt, query.bottleId),
    },
    totalCount: rows[0]?.total ?? 0,
    nextPageToken: page.metadata.nextPageToken,
    data: page.items.map(
      ({ sequence, recordedAt, selection, reversal, occurredOn, before, after, assignment }) => ({
        id: String(sequence),
        recordedAt,
        selection: selection === "legacyMove" ? "individual" : selection,
        reversal: reversal === 1,
        occurredOn,
        before: historyState(before, selection === "legacyMove"),
        after: historyState(after, selection === "legacyMove"),
        reassignment: assignment === null ? null : describeAssignment(assignment),
      }),
    ),
  };
}

function historyState(raw: string, legacyMove: boolean): BottleChange["before"] {
  const state = historyStateSchema.parse(JSON.parse(raw));
  // Older MCP moves persisted aliases. They are not catalogue location IDs
  // and a coincidentally matching ID must not identify a rack.
  if (legacyMove && state.storageLocationId !== null) delete state.storageLocationId;
  return state;
}
const wineRef = z.object({ id: entityIdSchema, name: z.string() }).nullable();
function describeAssignment(raw: string) {
  const { from, to } = z.object({ from: wineRef, to: wineRef }).parse(JSON.parse(raw));
  if (from && to && from.name === to.name)
    return { from: from.name + " (" + from.id + ")", to: to.name + " (" + to.id + ")" };
  return { from: from?.name ?? null, to: to?.name ?? null };
}
