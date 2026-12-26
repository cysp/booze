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
import { and, count, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { bottleHistory } from "../shared/cellar-history.ts";
import { HTTPException } from "hono/http-exception";
import { selectedDatasets, type SelectedDatasets, type Dataset } from "../shared/cellar.ts";
import { inPersonalCellar, type PersonalCellar } from "./api/auth.ts";

export type RunProgram = (code: string, data: SelectedDatasets) => Promise<unknown>;
export type CellarReader = (
  names: Dataset[],
  lookupId?: string,
) => Promise<{
  data: SelectedDatasets;
  revision: string;
  asOf: string;
  coverage: Partial<Record<Dataset, number>>;
}>;
export const maximumResultBytes = 8 * 1024;
// Bound the trusted JSON before compression and the request sent to the guest separately.
export const maximumDatasetBytes = 512 * 1024;
export const maximumSnapshotBytes = 2 * 1024 * 1024;
export const maximumProgramRows = 4096;

export class ProgramLimit extends Error {
  public constructor(
    limit: "datasetRows" | "sourceBytes" | "datasetBytes" | "resultBytes" | "wallTime" | "rate",
  ) {
    super(limit);
    this.name = "ProgramLimit";
  }
}

export function annotationSubjects(siteId: SQL, id: SQL): SQL {
  return sql`(select json_group_array(json_object('type',case when t.bottle_id is not null then 'bottle' when t.location_id is not null then 'location' else 'beverage' end,'id',coalesce(t.bottle_id,t.location_id,t.beverage_id)) order by t.ordinal)
       from cellar_annotation_targets t where t.site_id=${siteId} and t.annotation_id=${id})`;
}

// Never fetch a private column for an ordinary inventory or history query.
function projection(
  db: BoozeDatabase,
  scope: PersonalCellar,
  name: Dataset,
  ids?: string[],
  screen = false,
) {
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
          bottleIds:
            sql`(select json_group_array(json_extract(e.value,'$.id')) from cellar_operations o,json_each(o.effects_json) e
             where o.site_id=cellar_evidence.site_id and o.capture_id=cellar_evidence.capture_id and json_extract(e.value,'$.captureId')=o.capture_id and json_extract(e.value,'$.type')='bottle')`
              .mapWith(parseJson)
              .as("bottleIds"),
        })
        .from(evidence)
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
          bottleIds:
            sql`(select json_group_array(b.id order by b.id) from cellar_bottles b where b.site_id=cellar_beverages.site_id and b.beverage_id=cellar_beverages.id and b.status!='void')`
              .mapWith(parseJson)
              .as("linked"),
          details: sql`details_json`.mapWith(parseJson).as("details"),
        })
        .from(beverages)
        .where(visible(beverages))
        .orderBy(beverages.id);
    case "purchases":
      return db
        .select({ id: bottles.id, purchase: sql`purchase_json`.mapWith(parseJson).as("purchase") })
        .from(bottles)
        .where(visible(bottles, isNotNull(bottles.purchaseJson)))
        .orderBy(bottles.id);
    case "locations":
      return db
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .where(visible(locations))
        .orderBy(locations.id);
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
          opened:
            sql`status='inStock' and exists (select 1 from cellar_annotation_targets t join cellar_annotations a
          on a.site_id=t.site_id and a.id=t.annotation_id where t.site_id=cellar_bottles.site_id and t.bottle_id=cellar_bottles.id
          and a.withdrawn_at is null and a.kind='observation' and json_extract(a.body_json,'$.opened')=1)`
              .mapWith(Boolean)
              .as("opened"),
          reserved: sql`reserved_for is not null`.mapWith(Boolean).as("reserved"),
          eligibleForAllocation:
            sql`status='inStock' and reserved_for is null and bottle_number is null and position is null
          and not exists (select 1 from json_each(details_json,'$.identifiers') where json_extract(value,'$.scope')='instance')
          and not exists (select 1 from cellar_annotation_targets t join cellar_annotations a
            on a.site_id=t.site_id and a.id=t.annotation_id
            where t.site_id=cellar_bottles.site_id and t.bottle_id=cellar_bottles.id and a.withdrawn_at is null)`
              .mapWith(Boolean)
              .as("eligible"),
        })
        .from(bottles)
        .where(visible(bottles))
        .orderBy(bottles.id);
    case "reservations":
      return db
        .select({ id: bottles.id, reservedFor: bottles.reservedFor })
        .from(bottles)
        .where(visible(bottles, isNotNull(bottles.reservedFor)))
        .orderBy(bottles.id);
    case "history":
      return db
        .select({
          id: operations.id,
          imported: sql`client='import'`.mapWith(Boolean).as("imported"),
          revision: sql`'r' || revision`.as("revision"),
          recordedAt: sql`strftime('%Y-%m-%dT%H:%M:%SZ',recorded_at)`.as("recorded"),
          changes:
            sql`(select json_group_array(json_remove(case when json_extract(value,'$.type')='bottle'
         then json_set(value,'$.after.reserved',json(case when json_type(value,'$.after.reservedFor')='text' then 'true' else 'false' end),
          '$.before.reserved',json(case when json_type(value,'$.before.reservedFor')='text' then 'true' else 'false' end))
         when json_extract(value,'$.after.kind')='note' and json_type(value,'$.after.body.evidence')='object'
         then json_insert(value,'$.evidence',json_extract(value,'$.after.body.evidence'))
         else value end,'$.before.reservedFor','$.after.reservedFor','$.before.purchase','$.after.purchase',
         '$.before.body','$.after.body','$.reason','$.restore.reason','$.void.reason')) from json_each(effects_json))`
              .mapWith(parseJson)
              .as("changes"),
        })
        .from(operations)
        .where(visible(operations, isNotNull(operations.revision)))
        .orderBy(operations.revision);
    case "operations":
      return db
        .select({
          id: operations.id,
          imported: sql`client='import'`.mapWith(Boolean).as("imported"),
          revision: sql`'r' || revision`.as("revision"),
          recordedAt: sql`strftime('%Y-%m-%dT%H:%M:%SZ',recorded_at)`.as("recorded"),
          affected:
            sql`(select json_group_array(json_object('type',json_extract(value,'$.type'),'id',json_extract(value,'$.id')))
            from json_each(effects_json))`
              .mapWith(parseJson)
              .as("affected"),
        })
        .from(operations)
        .where(visible(operations, isNotNull(operations.revision)))
        .orderBy(operations.revision);
    case "annotations":
      return db
        .select({
          id: annotations.id,
          kind: annotations.kind,
          author: annotations.author,
          recordedAt: sql`strftime('%Y-%m-%dT%H:%M:%SZ',recorded_at)`.as("recorded"),
          current: sql`withdrawn_at is null`.mapWith(Boolean).as("current"),
          body: sql`body_json`.mapWith(parseJson).as("body"),
          subjects: annotationSubjects(sql`cellar_annotations.site_id`, sql`cellar_annotations.id`)
            .mapWith(parseJson)
            .as("subjects"),
        })
        .from(annotations)
        .where(
          visible(
            annotations,
            screen
              ? sql`kind='note' and json_extract(body_json,'$.instruction') is not 1 and json_type(body_json,'$.evidence')='object'`
              : undefined,
          ),
        )
        .orderBy(annotations.id);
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
        .leftJoin(
          targets,
          and(eq(annotations.siteId, targets.siteId), eq(annotations.id, targets.annotationId)),
        )
        .where(visible(annotations, eq(annotations.kind, "assessment")))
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

// Read the revision, authority and selected rows together. Exact lookups keep
// full coverage counts without transferring the rest of the dataset.
export function cellarReader(
  db: BoozeDatabase,
  scope: PersonalCellar,
  restrict?: Partial<Record<Dataset, string[]>>,
  audience: "program" | "browser" | "archive" = "program",
): CellarReader {
  const publicNotes = audience === "program" && !restrict;
  return async (names, lookupId) => {
    const header = db
      .select({
        revision:
          sql<string>`'r' || coalesce((select max(revision) from cellar_operations where site_id=${scope.siteId}),0)`.as(
            "revision",
          ),
        asOf: sql<string>`strftime('%Y-%m-%dT%H:%M:%SZ','now')`.as("observed"),
      })
      .from(sites)
      .where(inPersonalCellar(scope, sites.id));
    const rowLimit =
      audience === "archive"
        ? Number.MAX_SAFE_INTEGER - 1
        : audience === "browser"
          ? 16384
          : maximumProgramRows;
    const queries = names.map((name) =>
      projection(
        db,
        scope,
        name,
        lookupId === undefined ? restrict?.[name] : [lookupId],
        audience === "browser",
      ).limit(rowLimit + 1),
    );
    const totals =
      lookupId === undefined
        ? []
        : names.map((name) =>
            db.select({ total: count() }).from(projection(db, scope, name).as("records")),
          );
    const [metadata, ...results] = await db.batch([header, ...queries, ...totals]);
    const head = metadata[0];
    if (!head) throw new HTTPException(403);
    const coverage: Partial<Record<Dataset, number>> = {};
    const rows: Partial<Record<Dataset, unknown>> = {};
    for (const [i, name] of names.entries()) {
      const selected = results[i];
      if (!selected) throw new Error("Missing dataset");
      if (selected.length > rowLimit) throw new ProgramLimit("datasetRows");
      const total = results[names.length + i]?.[0];
      if (lookupId === undefined) coverage[name] = selected.length;
      else if (total && "total" in total) coverage[name] = total.total;
      else throw new Error("Missing coverage");
      if (name === "evidence") for (const row of selected) omitMissingSelection(row);
      rows[name] = selected;
    }
    const parsed = selectedDatasets.safeParse(rows);
    if (!parsed.success) throw new Error("Invalid stored cellar data");
    if (publicNotes) omitHistoricalFlags(parsed.data);
    if (
      audience !== "archive" &&
      new TextEncoder().encode(JSON.stringify(parsed.data)).length >
        (audience === "browser"
          ? 8 * 1024 * 1024
          : lookupId === undefined
            ? maximumSnapshotBytes
            : maximumDatasetBytes)
    )
      throw new ProgramLimit("datasetBytes");
    return { ...head, coverage, data: parsed.data };
  };
}

export async function browserHistory(
  read: CellarReader,
  id: string,
): Promise<{ revision: string; asOf: string; entries: object[] }> {
  const { revision, asOf, data } = await read(["history"]);
  if (!data.history) throw new Error("Missing history");
  return { revision, asOf, entries: bottleHistory(data.history, id) };
}

export async function browserWorkspace(read: CellarReader, scope: PersonalCellar): Promise<object> {
  const snapshot = await read([
    "bottles",
    "locations",
    "beverages",
    "assessments",
    "evidence",
    "readings",
    "annotations",
  ]);
  return {
    ...snapshot,
    scope: await additionFingerprint([scope.subject, scope.siteId, scope.userId]),
  };
}
