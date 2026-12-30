import { additionFingerprint } from "../shared/addition-operation.ts";
import { retainedReading, keptReading, keptSelection } from "./cellar-selection.ts";
import {
  cellarAnnotations as annotations,
  cellarEvidence as evidence,
  cellarAnnotationTargets as targets,
  cellarBottles as bottles,
  cellarBeverages as beverages,
  cellarLocations as locations,
  cellarOperations as operations,
  sites,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { bottleHistory, history } from "../shared/cellar-history.ts";
import { HTTPException } from "hono/http-exception";
import { selectedDatasets, type SelectedDatasets, type Dataset } from "../shared/cellar.ts";
import { inPersonalCellar, type PersonalCellar } from "./api/auth.ts";

export type RunProgram = (
  code: string,
  data: SelectedDatasets & { entries?: object[] },
) => Promise<unknown>;
export type CellarReader = (
  names: Dataset[],
  lookupId?: string,
) => Promise<{
  data: SelectedDatasets;
  revision: string | null;
  asOf: string;
}>;
export const maximumResultBytes = 8 * 1024;
// Bound the trusted JSON before compression and the request sent to the guest separately.
export const maximumDatasetBytes = 512 * 1024;
export const maximumSnapshotBytes = 2 * 1024 * 1024;
export const maximumProgramRows = 4096;
const maximumBrowserRows = 16384;
const maximumBrowserBytes = 8 * 1024 * 1024;

export class ProgramLimit extends Error {
  public constructor(
    limit: "datasetRows" | "sourceBytes" | "datasetBytes" | "resultBytes" | "wallTime" | "rate",
  ) {
    super(limit);
    this.name = "ProgramLimit";
  }
}

const orderedSubjects = sql`json_group_array(json_object('type',
  case when bottle_id is not null then 'bottle' when location_id is not null then 'location' else 'beverage' end,
  'id',coalesce(bottle_id,location_id,beverage_id)) order by ordinal)`;
export function annotationSubjects(siteId: SQL, id: SQL): SQL {
  return sql`(select ${orderedSubjects}
       from cellar_annotation_targets t where t.site_id=${siteId} and t.annotation_id=${id})`;
}

const targetLink = and(
  eq(annotations.siteId, targets.siteId),
  eq(annotations.id, targets.annotationId),
);
const visibleTarget = sql`not exists(select 1 from cellar_bottles b where b.site_id=${targets.siteId} and b.id=${targets.bottleId} and b.status='void')`;

const currentStock = eq(bottles.status, "inStock");
const pastStock = inArray(bottles.status, ["consumed", "removed"]);
const nonvoid = sql`${bottles.status} != 'void'`;
type BrowserStock = "current" | "past" | "all" | { exactIds: string[] };
type Audience = "program" | "archive" | { browser: true; stock?: BrowserStock };

function stockFilter(stock: BrowserStock) {
  switch (stock) {
    case "current":
      return currentStock;
    case "past":
      return pastStock;
    case "all":
      return nonvoid;
    default:
      return inArray(bottles.id, stock.exactIds);
  }
}

function bottleFilter(name: Dataset, stock: BrowserStock | undefined, complete: boolean) {
  if (name === "currentStock") return currentStock;
  if (name === "pastStock") return pastStock;
  if (stock !== undefined) return stockFilter(stock);
  return complete ? undefined : nonvoid;
}

function assessmentFilter(siteId: string, stock: BrowserStock | undefined, complete: boolean) {
  if (stock === undefined) return complete ? undefined : visibleTarget;
  const filter = and(eq(bottles.siteId, siteId), stockFilter(stock));
  return sql`${annotations.withdrawnAt} is null and json_type(${annotations.bodyJson}, '$.drinkingWindow')='object'
    and (${targets.bottleId} in (select id from cellar_bottles where ${filter})
      or ${targets.beverageId} in (select beverage_id from cellar_bottles where ${filter}))`;
}

// Keep genuinely cellar-wide notes, but never turn a hidden link into one.
// Filter before applying the row limit and preserve the original target order.
function annotationRows(db: BoozeDatabase, condition: SQL | undefined, complete: boolean) {
  const include = and(isNotNull(targets.ordinal), complete ? undefined : visibleTarget);
  return db
    .select({
      id: annotations.id,
      kind: annotations.kind,
      author: annotations.author,
      recordedAt: sql`strftime('%Y-%m-%dT%H:%M:%SZ',recorded_at)`.as("recorded"),
      current: sql`withdrawn_at is null`.mapWith(Boolean).as("current"),
      body: sql`body_json`.mapWith(parseJson).as("body"),
      subjects: sql`${orderedSubjects} filter (where ${include})`.mapWith(parseJson).as("subjects"),
    })
    .from(annotations)
    .leftJoin(targets, targetLink)
    .where(condition)
    .groupBy(annotations.siteId, annotations.id)
    .having(complete ? undefined : sql`count(${targets.ordinal}) = 0 or subjects != '[]'`)
    .orderBy(annotations.id);
}

// Preserve sparse updates. An absent reservation field says nothing about
// protection, whereas an explicit null releases a reservation.
function reservationFlag(side: "before" | "after", value: SQL) {
  const path = "$." + side + ".reservedFor";
  return sql`json_patch(${value}, case json_type(e.value,${path})
    when 'text' then json_object(${side},json('{"reserved":true}'))
    when 'null' then json_object(${side},json('{"reserved":false}'))
    else '{}' end)`;
}

const publicChange = sql`json_remove(case when e.value->>'type'='bottle'
    then ${reservationFlag("before", reservationFlag("after", sql`e.value`))}
    when e.value->>'$.after.kind'='note' and json_type(e.value,'$.after.body.evidence')='object'
    then json_insert(e.value,'$.evidence',json_extract(e.value,'$.after.body.evidence'))
    else e.value end,'$.before.reservedFor','$.after.reservedFor','$.before.purchase','$.after.purchase',
    '$.before.body','$.after.body','$.reason','$.restore.reason','$.void.reason','$.editRemoval.reason')`;

export const eligibleForAllocation = sql`status='inStock' and reserved_for is null and bottle_number is null and position is null
          and not exists (select 1 from json_each(details_json,'$.identifiers') where json_extract(value,'$.scope')='instance')
          and not exists (select 1 from cellar_annotation_targets t join cellar_annotations a
            on a.site_id=t.site_id and a.id=t.annotation_id
            where t.site_id=cellar_bottles.site_id and t.bottle_id=cellar_bottles.id and a.withdrawn_at is null)`;

// Filter Stock groups after collecting links from every citation.
function captureLinks(siteId: string, matches?: SQL) {
  // Evidence keeps receipt order. Stock uses a stable ID order for display.
  const order = matches ? sql`bottle` : sql`firstRevision, member`;
  // A bottle can be identified again. SQLite takes member from the row
  // with the minimum revision, where each target appears at most once.
  // Only historical links without a recorded selection span the whole capture.
  return sql`(
    select photo, json_group_array(bottle order by ${order}) ids
    from (
      select p.id photo, e.value->>'id' bottle,
             min(o.revision) firstRevision, e.key member
      from cellar_operations o,json_each(o.effects_json) e
      join cellar_evidence p on p.site_id=o.site_id and p.source='photo'
        and p.capture_id=cast(e.value->>'captureId' as text)
        and (json_type(e.value,'$.evidenceIds') is null
          or p.id in (select value from json_each(e.value,'$.evidenceIds')))
      where o.site_id=${siteId} and e.value->>'type'='bottle'
        and e.value->>'captureId' is not null
      group by photo, bottle
    )
    group by photo ${matches ? sql`having max(${matches})` : sql.empty()}
  ) linked`;
}

// Never fetch a private column for an ordinary inventory or history query.
function projection(
  db: BoozeDatabase,
  scope: PersonalCellar,
  name: Dataset,
  ids: string[] | undefined,
  audience: Audience,
) {
  const screen = typeof audience === "object";
  const stock = screen ? audience.stock : undefined;
  const complete = audience === "archive" || ids !== undefined;
  const visible = (
    table:
      | typeof evidence
      | typeof beverages
      | typeof bottles
      | typeof locations
      | typeof operations
      | typeof annotations,
    condition?: SQL,
  ) =>
    and(
      inPersonalCellar(scope, table.siteId),
      ids === undefined
        ? undefined
        : inArray(table.id, sql`(select value from json_each(${JSON.stringify(ids)}))`),
      condition,
    );
  switch (name) {
    case "readings":
      return db
        .select({
          id: evidence.id,
          captureId: evidence.captureId,
          current: retainedReading.mapWith(Boolean).as("current"),
          failed: sql`coalesce(json_extract(details_json,'$.failed'),0)`
            .mapWith(Boolean)
            .as("failed"),
          ready: sql`ready_at is not null and withdrawn_at is null`.mapWith(Boolean).as("ready"),
          evidenceIds: sql`json_extract(details_json,'$.evidenceIds')`
            .mapWith(parseJson)
            .as("evidenceIds"),
          model: sql`json_extract(details_json,'$.model')`.as("model"),
          subjects: sql`json_extract(details_json,'$.result.subjects')`
            .mapWith(parseJson)
            .as("subjects"),
          warnings: sql`json_extract(details_json,'$.result.warnings')`
            .mapWith(parseJson)
            .as("warnings"),
          lines: sql`json_extract(details_json,'$.result.canonical_label_text_lines')`
            .mapWith(parseJson)
            .as("lines"),
          images: (screen
            ? sql`null`
            : sql`json_extract(details_json,'$.result.raw_text_by_image')`
          )
            .mapWith(parseJson)
            .as("images"),
        })
        .from(evidence)
        .where(visible(evidence, keptReading))
        .orderBy(evidence.captureId, evidence.sequence);
    case "evidence":
      return db
        .select({
          id: evidence.id,
          captureId: evidence.captureId,
          recordedAt: sql`strftime('%Y-%m-%dT%H:%M:%fZ',recorded_at)`.as("recorded"),
          withdrawn: sql`withdrawn_at is not null`.mapWith(Boolean).as("withdrawn"),
          removal: sql`json_extract(details_json,'$.removal')`.as("removal"),
          selection: sql`coalesce(${keptSelection},'null')`
            .mapWith((value: unknown) => parseJson(value) ?? undefined)
            .as("selection"),
          sequence: evidence.sequence,
          ordinal: evidence.ordinal,
          contentType: sql`json_extract(details_json,'$.contentType')`.as("contentType"),
          sizeBytes: sql`json_extract(details_json,'$.size')`.as("sizeBytes"),
          bottleIds: sql`coalesce(linked.ids,'[]')`.mapWith(parseJson).as("bottleIds"),
        })
        .from(evidence)
        .leftJoin(captureLinks(scope.siteId), sql`linked.photo=${evidence.id}`)
        .where(visible(evidence, sql`source='photo' and ready_at is not null`))
        .orderBy(
          sql`max(julianday(recorded_at)) over (partition by capture_id) desc`,
          evidence.captureId,
          evidence.sequence,
          evidence.ordinal,
        );
    case "beverages":
      return db
        .select({
          id: beverages.id,
          name: beverages.name,
          details: sql`details_json`.mapWith(parseJson).as("details"),
        })
        .from(beverages)
        .where(visible(beverages))
        .orderBy(beverages.id);
    case "purchases":
      return db
        .select({ id: bottles.id, purchase: sql`purchase_json`.mapWith(parseJson).as("purchase") })
        .from(bottles)
        .where(
          visible(bottles, and(isNotNull(bottles.purchaseJson), complete ? undefined : nonvoid)),
        )
        .orderBy(bottles.id);
    case "locations":
      return db
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .where(visible(locations))
        .orderBy(locations.id);
    case "currentStock":
    case "pastStock":
    case "bottles":
      return db
        .select({
          id: bottles.id,
          beverageId: bottles.beverageId,
          locationId: bottles.locationId,
          position: bottles.position,
          bottleNumber: bottles.bottleNumber,
          details: sql`details_json`.mapWith(parseJson).as("details"),
          volumeMl: bottles.volumeMl,
          status: bottles.status,
          removal: sql`removal_json`.mapWith(parseJson).as("removal"),
          opened:
            sql`status='inStock' and exists (select 1 from cellar_annotation_targets t join cellar_annotations a
          on a.site_id=t.site_id and a.id=t.annotation_id where t.site_id=cellar_bottles.site_id and t.bottle_id=cellar_bottles.id
          and a.withdrawn_at is null and a.kind='observation' and json_extract(a.body_json,'$.opened')=1)`
              .mapWith(Boolean)
              .as("opened"),
          reserved: sql`reserved_for is not null`.mapWith(Boolean).as("reserved"),
          eligibleForAllocation: eligibleForAllocation.mapWith(Boolean).as("eligible"),
        })
        .from(bottles)
        .where(visible(bottles, bottleFilter(name, stock, complete)))
        .orderBy(bottles.id);
    case "reservations":
      return db
        .select({ id: bottles.id, reservedFor: bottles.reservedFor })
        .from(bottles)
        .where(visible(bottles, isNotNull(bottles.reservedFor)))
        .orderBy(bottles.id);
    case "operations":
      return db
        .select({
          id: operations.id,
          imported: sql`client='import'`.mapWith(Boolean).as("imported"),
          recordedAt: sql`strftime('%Y-%m-%dT%H:%M:%SZ',recorded_at)`.as("recorded"),
          changes: sql`(select json_group_array(${publicChange}) from json_each(effects_json) e)`
            .mapWith(parseJson)
            .as("changes"),
        })
        .from(operations)
        .where(visible(operations, isNotNull(operations.revision)))
        .orderBy(operations.revision);
    case "annotations":
      return annotationRows(db, visible(annotations), complete);
    case "assessments":
      return db
        .select({
          id: annotations.id,
          current: sql`withdrawn_at is null`.mapWith(Boolean).as("current"),
          subject:
            sql`json_object('type',case when bottle_id is null then 'beverage' else 'bottle' end,
          'id',coalesce(bottle_id,beverage_id))`
              .mapWith(parseJson)
              .as("subject"),
          drinkingWindow:
            sql`case when json_type(body_json,'$.drinkingWindow')='object' then json_object('fromYear',json_extract(body_json,'$.drinkingWindow.fromYear'),'toYear',json_extract(body_json,'$.drinkingWindow.toYear')) end`
              .mapWith(parseJson)
              .as("window"),
        })
        .from(annotations)
        .leftJoin(targets, targetLink)
        .where(
          visible(
            annotations,
            and(
              eq(annotations.kind, "assessment"),
              assessmentFilter(scope.siteId, stock, complete),
            ),
          ),
        )
        .orderBy(annotations.id);
    default:
      throw new TypeError("Invalid dataset");
  }
}

function omitMissingSelection(row: object) {
  if ("selection" in row && row.selection === undefined) Reflect.deleteProperty(row, "selection");
}
function parseJson(value: unknown): unknown {
  if (typeof value !== "string") throw new TypeError("Invalid JSON");
  return JSON.parse(value);
}

function omitHistoricalFlags(data: SelectedDatasets) {
  for (const row of data.annotations ?? []) if (row.kind === "note") delete row.body.instruction;
}

export function currentRevision(siteId: string): SQL<string | null> {
  return sql<string | null>`(select id from cellar_operations
    where site_id=${siteId} and revision is not null order by revision desc limit 1)`;
}

function readHeader(db: BoozeDatabase, scope: PersonalCellar) {
  return db
    .select({
      revision: currentRevision(scope.siteId).as("revision"),
      asOf: sql<string>`strftime('%Y-%m-%dT%H:%M:%SZ','now')`.as("observed"),
    })
    .from(sites)
    .where(inPersonalCellar(scope, sites.id));
}

// Read the revision, authority and selected rows together. Writer restrictions,
// archive reads and exact lookups retain every relationship.
export function cellarReader(
  db: BoozeDatabase,
  scope: PersonalCellar,
  restrict?: Partial<Record<Dataset, string[]>>,
  audience: Audience = "program",
): CellarReader {
  const publicNotes = audience === "program" && !restrict;
  return async (names, lookupId) => {
    const header = readHeader(db, scope);
    const rowLimit =
      audience === "archive"
        ? Number.MAX_SAFE_INTEGER - 1
        : typeof audience === "object"
          ? maximumBrowserRows
          : maximumProgramRows;
    const queries = names.map((name) =>
      projection(
        db,
        scope,
        name,
        lookupId === undefined ? restrict?.[name] : [lookupId],
        audience,
      ).limit(rowLimit + 1),
    );
    const [metadata, ...results] = await db.batch([header, ...queries]);
    const head = metadata[0];
    if (!head) throw new HTTPException(403);
    const rows: Partial<Record<Dataset, unknown>> = {};
    for (const [i, name] of names.entries()) {
      const selected = results[i];
      if (!selected) throw new Error("Missing dataset");
      if (selected.length > rowLimit) throw new ProgramLimit("datasetRows");
      if (name === "evidence") for (const row of selected) omitMissingSelection(row);
      rows[name] = selected;
    }
    const parsed = selectedDatasets.safeParse(rows);
    if (!parsed.success) throw new Error("Invalid stored cellar data");
    if (publicNotes) omitHistoricalFlags(parsed.data);
    if (
      audience !== "archive" &&
      new TextEncoder().encode(JSON.stringify(parsed.data)).length >
        (typeof audience === "object"
          ? maximumBrowserBytes
          : lookupId === undefined
            ? maximumSnapshotBytes
            : maximumDatasetBytes)
    )
      throw new ProgramLimit("datasetBytes");
    return { ...head, data: parsed.data };
  };
}

// Scan the log in D1. Bring back just this bottle, the descriptions it
// could have used and their annotations. The timeline resolves which side of
// each swap these facts belong to before enforcing the guest input limits.
function relatedOperations(db: BoozeDatabase, scope: PersonalCellar, id: string) {
  return db.select({
    id: sql`id`.as("id"),
    imported: sql`imported`.mapWith(Boolean).as("imported"),
    recordedAt: sql`recorded`.as("recorded"),
    changes: sql`changes`.mapWith(parseJson).as("changes"),
  }).from(sql`(
    with assignments as (
      select beverage_id, location_id from cellar_bottles where site_id=${scope.siteId} and id=${id}
      union all
      select state.value->>'beverageId',state.value->>'locationId'
      from cellar_operations o, json_each(o.effects_json) e,
        json_each(json_array(e.value->'before',e.value->'after')) state
      where o.site_id=${scope.siteId} and e.value->>'type'='bottle' and e.value->>'id'=${id}
    ), links(kind, target) as (
      select 'bottle',${id}
      union select 'beverage',beverage_id from assignments where beverage_id is not null
      union select 'location',location_id from assignments where location_id is not null
    )
    select o.id, o.client='import' imported, strftime('%Y-%m-%dT%H:%M:%SZ',o.recorded_at) recorded,
      json_group_array(${publicChange} order by e.key) changes
    from cellar_operations o, json_each(o.effects_json) e
    where ${inPersonalCellar(scope, sql`o.site_id`)} and o.revision is not null and (
      (e.value->>'type',e.value->>'id') in (select kind,target from links)
      or (e.value->>'type'='beverage' and exists(select 1 from json_each(e.value,'$.bottleIds') where value=${id}))
      or (e.value->>'type'='annotation' and exists(
        select 1 from json_each(json_array(e.value->'before',e.value->'after')) state,
        json_each(state.value,'$.subjects') s
        where (s.value->>'type',s.value->>'id') in (select kind,target from links)))
    )
    group by o.revision order by o.revision
  )`);
}

export async function readBottleHistory(
  db: BoozeDatabase,
  scope: PersonalCellar,
  id: string,
): Promise<{ revision: string | null; asOf: string; entries: object[] } | null> {
  const current = db
    .select({ beverageId: bottles.beverageId, locationId: bottles.locationId })
    .from(bottles)
    .where(and(inPersonalCellar(scope, bottles.siteId), eq(bottles.id, id)));
  const [header, stock, changes] = await db.batch([
    readHeader(db, scope),
    current,
    relatedOperations(db, scope, id),
  ]);
  const head = header[0];
  if (!head) throw new HTTPException(403);
  if (!stock[0]) return null;
  const entries = bottleHistory(history.parse(changes), id, stock[0]);
  if (entries.length > maximumProgramRows) throw new ProgramLimit("datasetRows");
  if (new TextEncoder().encode(JSON.stringify({ entries })).length > maximumSnapshotBytes)
    throw new ProgramLimit("datasetBytes");
  return { ...head, entries };
}

export async function browserScope(scope: PersonalCellar): Promise<string> {
  return additionFingerprint([scope.subject, scope.siteId, scope.userId]);
}

// Scope a Stock group by one member rather than transmitting a list of IDs.
// The tab applies any narrower search, location or saved-bottle filter.
export async function browserPhotoLinks(
  db: BoozeDatabase,
  scope: PersonalCellar,
  bottleId: string,
  group: boolean,
): Promise<{ scope: string; revision: string | null; data: { evidence: object[] } }> {
  const matches = group
    ? sql`bottle in (
          select b.id from cellar_bottles b join cellar_bottles target
          on b.site_id=target.site_id and b.beverage_id=target.beverage_id
            and b.status=target.status and b.volume_ml is target.volume_ml
          where target.site_id=${scope.siteId} and target.id=${bottleId})`
    : sql`bottle=${bottleId}`;
  const links = db
    .select({ id: evidence.id, bottleIds: sql`linked.ids`.mapWith(parseJson) })
    .from(evidence)
    .innerJoin(captureLinks(scope.siteId, matches), sql`linked.photo=${evidence.id}`)
    .where(
      and(
        inPersonalCellar(scope, evidence.siteId),
        sql`source='photo' and ready_at is not null and withdrawn_at is null
        and details_json->>'removal' is null`,
      ),
    )
    .orderBy(
      sql`max(julianday(recorded_at)) over (partition by capture_id) desc`,
      evidence.captureId,
      evidence.sequence,
      evidence.ordinal,
    )
    .limit(maximumBrowserRows + 1);
  const [header, photos] = await db.batch([readHeader(db, scope), links]);
  if (!header[0]) throw new HTTPException(403);
  if (photos.length > maximumBrowserRows) throw new ProgramLimit("datasetRows");
  if (new TextEncoder().encode(JSON.stringify(photos)).length > maximumBrowserBytes)
    throw new ProgramLimit("datasetBytes");
  return {
    scope: await browserScope(scope),
    revision: header[0].revision,
    data: { evidence: photos },
  };
}

export async function browserWorkspace(
  db: BoozeDatabase,
  scope: PersonalCellar,
  stock: BrowserStock,
  photos: boolean,
): Promise<object> {
  const read = cellarReader(db, scope, undefined, { browser: true, stock });
  const names: Dataset[] = ["bottles", "locations", "beverages", "assessments"];
  if (photos) names.push("evidence", "readings");
  return { ...(await read(names)), scope: await browserScope(scope) };
}
