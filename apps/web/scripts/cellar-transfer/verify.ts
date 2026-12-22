import type { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { z } from "zod";
import { createD1Client } from "@chikachow/booze-db";
import { asD1 } from "../../worker/d1-support.ts";
import { loadPhoto } from "../../worker/cellar-media.ts";
import { cellarReader } from "../../worker/cellar-reader.ts";
import { dataset, cellarDatasets, type CellarData } from "../../shared/cellar.ts";
import { legacy, personal, type Owner } from "./source.ts";

function digest(value: string | ArrayBuffer) {
  return createHash("sha256")
    .update(typeof value === "string" ? value : new Uint8Array(value))
    .digest("hex");
}
const sorted = (rows: unknown[]) => rows.map((r) => digest(JSON.stringify(r))).toSorted();
// Compare multisets, including duplicate rows. Never print private values on failure.
function same(label: string, source: unknown[], target: unknown[]) {
  assert.deepEqual(sorted(target), sorted(source), label);
}
export function tuples(db: DatabaseSync, query: string): unknown[][] {
  return db
    .prepare(query)
    .all()
    .map((row) => Object.values(row));
}

function records(source: DatabaseSync, target: DatabaseSync) {
  function check(label: string, from: string, to: string) {
    same(label, tuples(source, "select " + from), tuples(target, "select " + to));
  }
  const coverage: Record<string, number> = {};
  for (const table of Object.keys(legacy)) {
    const rows = source.prepare("select * from " + table).all();
    same("Legacy " + table, rows, target.prepare("select * from " + table).all());
    coverage[table] = rows.length;
  }
  const info = target
    .prepare("select details_json from cellar_evidence where source='baseline'")
    .all();
  assert.equal(info.length, 1);
  assert.deepEqual(
    z
      .object({ coverage: z.record(z.string(), z.number()) })
      .parse(JSON.parse(String(info[0]?.["details_json"]))).coverage,
    coverage,
  );
  check("Locations", "id,name from storage_locations", "id,name from cellar_locations");
  check(
    "Stock assignments",
    `id,wine_vintage_id,iif(status='in_stock',storage_location_id,null),iif(status='in_stock',position_hint,null),
 bottle_number,iif(volume_ml=750,null,volume_ml),iif(status='in_stock',reserved_for,null),
 case status when 'voided' then 'void' when 'consumed' then 'consumed' when 'in_stock' then 'inStock' else 'removed' end,
 lot_code,barcode,supplier,case when purchase_price>=0 and purchase_currency glob '[A-Z][A-Z][A-Z]' then purchase_price end,
 case when purchase_price>=0 and purchase_currency glob '[A-Z][A-Z][A-Z]' then purchase_currency end
 from bottles b left join bottle_locations l on l.bottle_id=b.id`,
    `id,beverage_id,location_id,position,bottle_number,volume_ml,reserved_for,status,details_json->>'lot',details_json->>'$.identifiers[0].value',
 purchase_json->>'seller',cast(purchase_json->>'$.unitPrice.value' as real),purchase_json->>'$.unitPrice.currency' from cellar_bottles`,
  );
  check(
    "Releases",
    `v.id,v.display_name,v.brand_name,v.designation,case when vintage_status='non_vintage' then 'NV' when vintage_status='year' then vintage_year end,
 alcohol_percent,nullif(concat_ws(', ',v.appellation,v.region,v.country),''),w.name,v.source_url from wine_vintages v left join wineries w on w.id=v.winery_id`,
    `id,name,details_json->>'brand',details_json->>'designation',details_json->>'vintage',details_json->>'percentageOfAlcoholByVolume',details_json->>'origin',details_json->>'$.parties[0].name',details_json->>'source' from cellar_beverages`,
  );
  check(
    "Blend quantities",
    "wine_vintage_id,name,percentage from wine_constituents join grape_varieties on id=grape_variety_id",
    "b.id,j.value->>'variety',j.value->>'percentage' from cellar_beverages b,json_each(details_json,'$.composition') j",
  );
  check(
    "Classification",
    ["wine_type", "wine_color", "classification"]
      .map((k) => "id,'" + k + "'," + k + " from wine_vintages where " + k + " is not null")
      .join(" union all select "),
    "b.id,j.value->>'vocabulary',j.value->>'term' from cellar_beverages b,json_each(details_json,'$.classifications') j",
  );
  const joined =
    " from cellar_annotations a join cellar_annotation_targets t on t.annotation_id=a.id ";
  check(
    "Reviews",
    `'review:'||r.id,r.wine_vintage_id,s.name,r.rating_text,r.rating_scale,r.notes,coalesce(r.created_by_user_id,'legacy'),coalesce(r.source_url,s.url,r.provenance) from critic_reviews r join review_sources s on r.review_source_id=s.id`,
    "id,beverage_id,body_json->>'reviewer',body_json->>'$.rating.value',body_json->>'$.rating.scale',body_json->>'text',author,body_json->>'source'" +
      joined +
      "where id like 'review:%'",
  );
  check(
    "Awards",
    "'award:'||id,wine_vintage_id,award_name,award_level,award_year,notes,coalesce(created_by_user_id,'legacy'),coalesce(source_url,provenance) from wine_awards",
    "id,beverage_id,body_json->>'$.award.competition',body_json->>'$.award.distinction',body_json->>'$.award.year',body_json->>'text',author,body_json->>'source'" +
      joined +
      "where id like 'award:%'",
  );
  check(
    "Windows",
    "'window:'||id,id,drink_from_year,drink_to_year,drinking_advice from wine_vintages where coalesce(drink_from_year,drink_to_year,drinking_advice) is not null",
    "id,beverage_id,body_json->>'$.drinkingWindow.fromYear',body_json->>'$.drinkingWindow.toYear',body_json->>'text'" +
      joined +
      "where id like 'window:%'",
  );
  check(
    "Notes",
    ["bottles", "storage_locations", "wine_vintages"]
      .map((table) => "'" + table + ":'||id,id,notes from " + table + " where trim(notes)!=''")
      .join(" union all select "),
    "id,coalesce(bottle_id,location_id,beverage_id),body_json->>'text'" +
      joined +
      "where kind='note'",
  );
  assert.ok(
    !target
      .prepare(
        "select 1 from cellar_annotations where withdrawn_at is not null or body_json->>'instruction' is not null or kind not in ('note','assessment')",
      )
      .get(),
    "Unexpected annotation",
  );
  const effects =
    " from cellar_operations o,json_each(o.effects_json) j where o.client='import' and j.value->>'type'=";
  same(
    "Baseline stock",
    tuples(
      target,
      "select id,status,location_id,position,beverage_id,volume_ml,bottle_number,reserved_for,details_json,purchase_json from cellar_bottles",
    ),
    tuples(
      target,
      "select j.value->>'id'," +
        [
          "status",
          "locationId",
          "position",
          "beverageId",
          "volumeMl",
          "bottleNumber",
          "reservedFor",
          "details",
          "purchase",
        ]
          .map((k) => "j.value->>'$.after." + k + "'")
          .join(",") +
        effects +
        "'bottle'",
    ),
  );
  same(
    "Annotation targets",
    tuples(
      target,
      "select a.id,a.kind,bottle_id,beverage_id,location_id from cellar_annotations a join cellar_annotation_targets t on a.id=t.annotation_id",
    ),
    tuples(
      target,
      "select j.value->>'id',j.value->>'$.after.kind'," +
        ["bottle", "beverage", "location"]
          .map(
            (type) =>
              "case when j.value->>'$.after.subjects[0].type'='" +
              type +
              "' then j.value->>'$.after.subjects[0].id' end",
          )
          .join(",") +
        effects +
        "'annotation'",
    ),
  );
  same(
    "Baseline annotations",
    tuples(target, "select id,body_json from cellar_annotations"),
    tuples(target, "select j.value->>'id',j.value->>'$.after.body'" + effects + "'annotation'"),
  );
  const keys = tuples(
    source,
    "select operation_id from stock_operations union select operation_id from addition_receipts",
  );
  same(
    "Retired writes",
    keys.map(([key]) => [digest(JSON.stringify(key))]),
    tuples(
      target,
      "select request_fingerprint from cellar_operations where input_fingerprint='retired' and revision is null",
    ),
  );
  return coverage;
}

async function compareKeys(bucket: R2Bucket, site: string, data: CellarData) {
  const prefix = "sites/" + site + "/cellar/";
  const actual: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
    actual.push(...page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  same(
    "R2 original inventory",
    data.evidence.map((p) => prefix + p.id),
    actual,
  );
}
async function media(
  source: DatabaseSync,
  target: DatabaseSync,
  originals: R2Bucket,
  bucket: R2Bucket,
  scope: Awaited<ReturnType<typeof personal>>,
  data: CellarData,
) {
  const db = createD1Client(asD1(target));
  const imports = target
    .prepare("select id,details_json from cellar_evidence where source='import'")
    .all();
  const captures = imports.map((row) => ({
    id: String(row["id"]),
    ...z
      .object({
        original: z.string(),
        images: z.array(z.object({ asset: z.string(), id: z.uuid(), order: z.int() })),
        runs: z.array(
          z.object({
            run: z.string(),
            id: z.uuid().optional(),
            digest: z.string(),
            recordedBytes: z.int().optional(),
            observedBytes: z.int().optional(),
            gap: z.string().optional(),
          }),
        ),
      })
      .parse(JSON.parse(String(row["details_json"]))),
  }));
  same(
    "Captures",
    tuples(source, "select id from bottle_captures"),
    captures.map((c) => [c.original]),
  );
  same(
    "Originals",
    tuples(source, "select capture_id,image_asset_id,sort_order from bottle_capture_images"),
    captures.flatMap((c) => c.images.map((i) => [c.original, i.asset, i.order])),
  );
  same(
    "Runs",
    tuples(
      source,
      "select capture_id,id from bottle_capture_runs where extraction_r2_key is not null",
    ),
    captures.flatMap((c) => c.runs.map((r) => [c.original, r.run])),
  );
  same(
    "Photo inventory",
    data.evidence.map((p) => p.id),
    captures.flatMap((c) => c.images.map((i) => i.id)),
  );
  same(
    "Reading inventory",
    data.readings.map((p) => p.id),
    captures.flatMap((c) => c.runs.flatMap((r) => r.id ?? [])),
  );
  const gaps: string[] = [];
  for (const c of captures) {
    assert.deepEqual(
      c.images.map((i) => i.order),
      c.images.map((i) => i.order).toSorted((a, b) => a - b),
      "Photo order",
    );
    const ids = source
      .prepare(
        "select b.id from bottle_captures c,json_each(c.imported_bottle_ids_json) j join bottles b on j.value=b.id where c.id=? order by j.key",
      )
      .all(c.original)
      .map((r) => r["id"]);
    for (const [ordinal, image] of c.images.entries()) {
      const photo = data.evidence.find((p) => p.id === image.id);
      assert.ok(
        photo &&
          !photo.withdrawn &&
          photo.captureId === c.id &&
          photo.ordinal === ordinal &&
          photo.sequence === 1,
      );
      assert.deepEqual(photo.bottleIds, ids, "Original intake links");
      const asset = source.prepare("select * from image_assets where id=?").get(image.asset);
      assert.ok(asset);
      const original = await originals.get(String(asset["r2_key"]));
      assert.ok(original, "Missing legacy original");
      assert.equal(digest(await original.arrayBuffer()), asset["sha256"]);
      const copy = await loadPhoto({ db, scope, bucket }, image.id);
      assert.equal(digest(copy.bytes), asset["sha256"]);
      assert.equal(copy.contentType, asset["content_type"]);
      assert.equal(copy.bytes.byteLength, asset["size_bytes"]);
    }
    for (const run of c.runs) {
      const row = source.prepare("select * from bottle_capture_runs where id=?").get(run.run);
      assert.ok(row);
      const artifact = await originals.get(String(row["extraction_r2_key"]));
      assert.ok(artifact);
      const bytes = await artifact.arrayBuffer();
      assert.equal(digest(bytes), run.digest);
      if (run.id === undefined) {
        assert.ok(run.gap !== undefined);
        gaps.push(run.run);
        continue;
      }
      const reading = data.readings.find((r) => r.id === run.id);
      assert.ok(reading?.ready === true && reading.captureId === c.id);
      assert.deepEqual(
        reading.evidenceIds,
        c.images.map((i) => i.id),
      );
      assert.equal(reading.model, row["model"]);
      assert.equal(run.recordedBytes, row["extraction_size_bytes"]);
      assert.equal(run.observedBytes, bytes.byteLength);
      const original = z
        .object({
          extractor: z.object({ result: z.record(z.string(), z.unknown()) }).optional(),
          imageText: z.record(z.string(), z.unknown()).optional(),
        })
        .parse(JSON.parse(new TextDecoder().decode(bytes)));
      const stored = target
        .prepare("select details_json from cellar_evidence where id=?")
        .get(run.id);
      const facts = z
        .object({
          result: z.unknown(),
          extractorId: z.string(),
          promptVersion: z.string(),
          schemaVersion: z.string(),
        })
        .parse(JSON.parse(String(stored?.["details_json"])));
      assert.equal(facts.extractorId, row["extractor_version"]);
      assert.equal(facts.promptVersion, row["prompt_version"]);
      assert.equal(facts.schemaVersion, row["schema_version"]);
      if (original.extractor) {
        assert.deepEqual(facts.result, original.extractor.result);
        assert.deepEqual(reading.lines, original.extractor.result["canonical_label_text_lines"]);
        assert.deepEqual(reading.images, original.extractor.result["raw_text_by_image"]);
      } else {
        const text = z
          .object({ combined: z.object({ canonical_label_text_lines: z.array(z.string()) }) })
          .parse(original.imageText);
        const saved = z
          .object({
            model_role: z.literal("combiner"),
            imageText: z.record(z.string(), z.unknown()),
          })
          .parse(facts.result);
        assert.deepEqual(saved.imageText, original.imageText, "Changed legacy reading");
        assert.deepEqual(reading.lines, text.combined.canonical_label_text_lines);
        assert.deepEqual(reading.images, []);
        assert.equal(reading.subjects, null);
      }
    }
  }
  for (const asset of source
    .prepare(`select a.* from image_assets a left join bottle_capture_images i on i.image_asset_id=a.id
    where i.capture_id is null`)
    .all()) {
    const object = await originals.get(String(asset["r2_key"]));
    assert.ok(
      object &&
        object.size === asset["size_bytes"] &&
        object.httpMetadata?.contentType === asset["content_type"] &&
        digest(await object.arrayBuffer()) === asset["sha256"],
      "Missing or damaged archive original",
    );
  }
  await compareKeys(bucket, scope.siteId, data);
  return gaps;
}

export async function reconcile(
  source: DatabaseSync,
  target: DatabaseSync,
  owner: Owner,
  originals: R2Bucket,
  bucket: R2Bucket,
): Promise<{
  coverage: Record<string, number>;
  stock: unknown[][];
  unsupportedRuns: string[];
  unverifiedVolumes: unknown[][];
  missingReceiptBottles: unknown[][];
  bytes: Record<string, number>;
}> {
  assert.notEqual(source, target);
  // Dedicated connections remain read-only, even on failure.
  source.exec("pragma query_only=on");
  target.exec("pragma query_only=on");
  const scope = await personal(target, owner);
  assert.deepEqual(await personal(source, owner), scope);
  const coverage = records(source, target);
  const read = cellarReader(createD1Client(asD1(target)), scope, undefined, "archive");
  const data = cellarDatasets.parse((await read(dataset.options)).data);
  assert.ok(data.operations.every((o, i) => o.imported === true && o.revision === "r" + (i + 1)));
  same(
    "Retired media",
    tuples(
      source,
      "select operation_id from stock_operations union select operation_id from addition_receipts",
    ).map(([key]) => [digest(JSON.stringify([scope.userId, key]))]),
    tuples(
      target,
      "select request_fingerprint from cellar_evidence where source='legacy-retry' and ordinal=0",
    ),
  );
  const unsupportedRuns = await media(source, target, originals, bucket, scope, data);
  return {
    coverage,
    stock: tuples(target, "select status,count(*) from cellar_bottles group by status"),
    unsupportedRuns,
    unverifiedVolumes: tuples(source, "select id from bottles where volume_ml=750"),
    missingReceiptBottles: tuples(
      source,
      `select operation_id,j.value from addition_receipts,json_each(result_json,'$.bottleIds') j where j.value not in (select id from bottles)
 union all select bottle_captures.id,j.value from bottle_captures,json_each(imported_bottle_ids_json) j where j.value not in (select id from bottles)`,
    ),
    bytes: Object.fromEntries(
      dataset.options.map((k) => [
        k,
        new TextEncoder().encode(JSON.stringify({ [k]: data[k] })).byteLength,
      ]),
    ),
  };
}
