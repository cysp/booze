import type { BoozeDatabase } from "@chikachow/booze-db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { entityIdSchema } from "../../shared/entity-id.ts";
import { recordedFactsSchema, wineChangesPageSchema } from "../../shared/wine-changes.ts";
import { pageFromRows, pageLimit, readPaginationCursor } from "../read-pagination.ts";
import { readPageQuerySchema } from "./read-page-input.ts";

export const wineChangesQuerySchema = readPageQuerySchema
  .extend({
    siteId: entityIdSchema,
    bottleId: entityIdSchema,
    wineVintageId: entityIdSchema,
  })
  .strict();

const toolName = "http.wine-changes";
const cursorSchema = z.strictObject({ sequence: z.number().int().positive() });

// Shared facts follow the wine across edits made through any bottle. A change
// of assignment follows only the physical bottle. Never return the audit rows.
const changedFacts = sql.join(
  recordedFactsSchema
    .keyof()
    .options.map(
      (key) =>
        sql`json_extract(prior,${"$.wine." + key}) is not json_extract(current,${"$.wine." + key})`,
    ),
  sql` or `,
);

export async function queryWineChanges(
  database: BoozeDatabase,
  userId: string,
  query: z.infer<typeof wineChangesQuerySchema>,
): Promise<z.infer<typeof wineChangesPageSchema>> {
  const input = { ...query, userId };
  const cursor = readPaginationCursor({ cursorSchema, input, toolName });
  const events = sql`with edits as (
 select a.rowid as ordinal, a.created_at as recordedAt,
   a.target_persisted_id as target,a.site_id as site,
   case when json_valid(a.before_json) then a.before_json end as prior,
   case when json_valid(a.after_json) then a.after_json end as current,
   case when json_valid(a.input_json) then json_extract(a.input_json,'$.reviewedCaptureId') end as capture
 from bottles b join site_memberships m on m.site_id=b.site_id and m.user_id=${userId}
 join mcp_tool_audit_events a on a.site_id=b.site_id
 where b.id=${query.bottleId} and b.site_id=${query.siteId} and b.wine_vintage_id=${query.wineVintageId} and b.status<>'voided'
 and a.affected_record_count>0 and a.target_kind='bottle' and a.tool_name in ('http.cellar.edit_bottle','cellar.edit_bottle')
 ), scoped as (
 select *,json_extract(prior,'$.wineVintageId') as originalWine,json_extract(current,'$.wineVintageId') as nextWine
 from edits where json_extract(prior,'$.siteId')=site and json_extract(current,'$.siteId')=site
 and json_extract(prior,'$.bottleId')=target and json_extract(current,'$.bottleId')=target
 )
 select row_number() over(order by ordinal) as sequence,recordedAt,originalWine,nextWine,count(*) over() as total,
 case when originalWine=nextWine then json_extract(prior,'$.wine') end as previousFacts,
 case when originalWine=nextWine then json_extract(current,'$.wine') end as nextFacts,
 case when originalWine=nextWine then json_extract(prior,'$.wineBottleCount') else 1 end as affected,capture
 from scoped where (originalWine=${query.wineVintageId} and nextWine=originalWine
 and json_type(prior,'$.wine')='object' and json_type(current,'$.wine')='object'
 and (${changedFacts})) or (target=${query.bottleId} and originalWine<>nextWine)`;
  const rows = await database
    .select({
      sequence: sql<number>`sequence`,
      recordedAt: sql<string>`recordedAt`,
      from: sql<string>`originalWine`,
      to: sql<string>`nextWine`,
      previousFacts: sql<string | null>`previousFacts`,
      nextFacts: sql<string | null>`nextFacts`,
      affected: sql<number>`affected`,
      comparedCaptureId: sql<string | null>`capture`,
      total: sql<number>`total`,
    })
    .from(sql`(${events})`)
    .where(cursor === null ? undefined : sql`sequence<${cursor.sequence}`)
    .orderBy(sql`sequence desc`)
    .limit(pageLimit(input));
  const page = pageFromRows({
    input,
    toolName,
    items: rows,
    cursorForItem: ({ sequence }) => ({ sequence }),
  });
  return wineChangesPageSchema.parse({
    totalCount: rows[0]?.total ?? 0,
    nextPageToken: page.metadata.nextPageToken,
    data: page.items.map(({ sequence, previousFacts, nextFacts, ...fields }) => ({
      ...fields,
      id: String(sequence),
      before: JSON.parse(previousFacts ?? "{}") as unknown,
      after: JSON.parse(nextFacts ?? "{}") as unknown,
    })),
  });
}
