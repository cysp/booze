import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { imageText, extractedReading } from "./format.ts";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { additionFingerprint, contentDigest } from "../../shared/addition-operation.ts";
import { maintenanceKey } from "../../worker/maintenance.ts";
import {
  inventory,
  personal,
  type Owner,
  legacyImage,
  unassigned,
  originalBytes,
} from "./source.ts";
import { annotations, catalogue } from "./catalogue.ts";

type Scope = Awaited<ReturnType<typeof personal>>;
// UUIDv5 in a private namespace. Keep the original opaque keys in the manifest.
function mapped(...parts: (string | number)[]) {
  const bytes = createHash("sha1")
    .update(
      Uint8Array.from([191, 67, 208, 26, 105, 231, 79, 78, 141, 25, 181, 214, 128, 174, 145, 90]),
    )
    .update(JSON.stringify(parts))
    .digest();
  bytes[6] = ((bytes[6] ?? 0) % 16) + 80;
  bytes[8] = ((bytes[8] ?? 0) % 64) + 128;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

async function retire(db: DatabaseSync, { siteId, userId }: Scope) {
  for (const row of db
    .prepare(
      "select operation_id from addition_receipts union select operation_id from stock_operations",
    )
    .all()) {
    const key = z.string().parse(row["operation_id"]);
    const id = mapped(siteId, "retired", key);
    db.prepare(
      "insert into cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision) values(?,?,?,'legacy',?,'retired',0)",
    ).run(siteId, id, userId, await additionFingerprint(key));
    db.prepare(
      "insert into cellar_evidence(site_id,id,source,request_fingerprint,ordinal) values(?,?,'legacy-retry',?,0)",
    ).run(siteId, id, await additionFingerprint([userId, key]));
  }
}

const image = legacyImage.extend({
  sort_order: z.int(),
  write_id: z.string().nullable(),
});
async function photos(
  db: DatabaseSync,
  site: string,
  source: R2Bucket,
  target: R2Bucket,
  capture: string,
  captureId: string,
) {
  const images = image.array().parse(
    db
      .prepare(`select a.*,l.sort_order,u.write_id from bottle_capture_images l join image_assets a on l.image_asset_id=a.id
 left join capture_image_uploads u on u.r2_key=a.r2_key where l.capture_id=? order by l.sort_order`)
      .all(capture),
  );
  const links = [];
  for (const [ordinal, a] of images.entries()) {
    const id = mapped(captureId, "photo", a.id, ordinal);
    const body = await originalBytes(source, a);
    const key = "sites/" + site + "/cellar/" + id;
    assert.ok(
      await target.put(key, body, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: a.content_type },
        customMetadata: { captureWriteId: id },
      }),
      "Occupied destination",
    );
    const details = JSON.stringify({
      contentType: a.content_type,
      size: a.size_bytes,
      digest: a.sha256,
      parent: null,
      lookup: false,
    });
    db.prepare(
      "insert into cellar_evidence(site_id,id,source,capture_id,sequence,ordinal,details_json,recorded_at,ready_at) values(?,?,'photo',?,1,?,?,?,?)",
    ).run(site, id, captureId, ordinal, details, a.created_at, a.created_at);
    links.push({ id, asset: a.id, order: a.sort_order });
  }
  return links;
}

const extraction = z.object({
  captureId: z.string(),
  runId: z.string(),
  images: z.unknown().optional(),
  extractor: z.unknown().optional(),
  imageText: z.unknown().optional(),
  importCandidate: z.unknown().optional(),
  importResult: z.unknown().optional(),
});
function combinedResult(input: unknown, count: number) {
  const saved = imageText.safeParse(input);
  if (!saved.success) return null;
  const record = saved.data;
  // Do not silently lose fields through schema projection.
  assert.ok(isDeepStrictEqual(record, input), "Unrecognised combined evidence");
  const sources = Object.values(record.extractors);
  assert.ok(
    sources.length > 0 &&
      Object.keys(record.extractors).every((k) => Object.hasOwn(record.models.extractors, k)),
    "Missing extractor provenance",
  );
  const invalid = sources.some((s) => s.raw_text_by_image.some((r) => r.image_index > count));
  return {
    model_role: "combiner" as const,
    canonical_label_text_lines: record.combined.canonical_label_text_lines,
    raw_text_by_image: [] as [],
    warnings: invalid
      ? ["A legacy extractor referred to an unavailable image. Only combined text is shown."]
      : [],
    imageText: record,
  };
}
const matches = (json: unknown, expected: unknown) =>
  typeof json === "string" &&
  expected !== undefined &&
  expected !== null &&
  isDeepStrictEqual(JSON.parse(json), expected);
function corroborate(
  db: DatabaseSync,
  artifact: z.infer<typeof extraction>,
  row: Record<string, unknown>,
) {
  const labels = db
    .prepare("select capture_id,raw_text_json from label_extractions where capture_run_id=?")
    .all(artifact.runId);
  assert.ok(
    labels.length > 0 &&
      labels.every(
        (l) =>
          l["capture_id"] === artifact.captureId && matches(l["raw_text_json"], artifact.imageText),
      ) &&
      matches(row["import_candidate_json"], artifact.importCandidate) &&
      matches(row["import_result_json"], artifact.importResult),
    "Uncorroborated extraction size",
  );
}

async function readings(
  db: DatabaseSync,
  site: string,
  source: R2Bucket,
  capture: string,
  captureId: string,
  images: Awaited<ReturnType<typeof photos>>,
) {
  const runs = db
    .prepare(
      "select * from bottle_capture_runs where capture_id=? and extraction_r2_key is not null order by attempt_number,created_at,id",
    )
    .all(capture);
  const links = [];
  for (const [i, row] of runs.entries()) {
    const run = String(row["id"]);
    const object = await source.get(String(row["extraction_r2_key"]));
    assert.ok(object, "Missing extraction");
    assert.equal(object.httpMetadata?.contentType, row["extraction_content_type"]);
    const bytes = await object.arrayBuffer();
    assert.equal(bytes.byteLength, object.size);
    const artifact = extraction.parse(
      JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)),
    );
    assert.ok(
      artifact.captureId === capture && artifact.runId === run,
      "Conflicting extraction identity",
    );
    const parsed = z.object({ result: extractedReading }).safeParse(artifact.extractor);
    const result =
      artifact.extractor === undefined
        ? combinedResult(artifact.imageText, images.length)
        : parsed.data?.result;
    const recordedBytes = z.int().positive().parse(row["extraction_size_bytes"]);
    const observedBytes = bytes.byteLength;
    const digest = await contentDigest(bytes);
    if (observedBytes !== recordedBytes) {
      assert.ok(result?.model_role === "combiner", "Uncorroborated extraction size");
      corroborate(db, artifact, row);
    }
    if (!result || images.length === 0) {
      links.push({ run, digest, gap: "legacy artifact retained separately" });
      continue;
    }
    if (artifact.images !== undefined) {
      const order = z
        .array(z.object({ imageAssetId: z.string(), sortOrder: z.int() }))
        .parse(artifact.images);
      assert.deepEqual(
        order,
        images.map((imageLink) => ({ imageAssetId: imageLink.asset, sortOrder: imageLink.order })),
        "Conflicting image order",
      );
    }
    if (result.model_role === "extractor")
      assert.ok(
        result.raw_text_by_image.every((line) => line.image_index <= images.length) &&
          result.subjects?.some((s) =>
            s.regions.some((region) => region.image_index > images.length),
          ) !== true,
        "Unknown original",
      );
    const id = mapped(captureId, "reading", run);
    const details = JSON.stringify({
      evidenceIds: images.map((a) => a.id),
      model: row["model"] ?? undefined,
      extractorId: row["extractor_version"],
      promptVersion: row["prompt_version"],
      schemaVersion: row["schema_version"],
      result,
    });
    db.prepare(
      "insert into cellar_evidence(site_id,id,source,capture_id,sequence,ordinal,details_json,recorded_at,ready_at) values(?,?,'reading',?,?,0,?,?,?)",
    ).run(
      site,
      id,
      captureId,
      i + 2,
      details,
      row["created_at"] ?? null,
      row["completed_at"] ?? row["created_at"] ?? null,
    );
    links.push({ run, digest, id, recordedBytes, observedBytes });
  }
  return links;
}

function baseline(db: DatabaseSync, { siteId, userId }: Scope) {
  // Use the same correction and immutable capture links as later operations.
  // The baseline says nothing about arrival dates or original purchase quantities.
  const grouped = db
    .prepare(`with claims as (
 select m.capture_id capture,j.value id,j.key ordinal from bottle_captures c join cellar_evidence m
 on m.source='import' and json_extract(m.details_json,'$.original')=c.id,json_each(c.imported_bottle_ids_json) j
 ), facts as (
 select 'bottle' type,b.id,capture,ordinal,json_object('beverageId',beverage_id,'locationId',location_id,'position',position,'volumeMl',volume_ml,
 'bottleNumber',bottle_number,'reservedFor',reserved_for,'status',status,'details',json(details_json),'purchase',json(purchase_json)) snapshot
 from cellar_bottles b left join claims c on b.id=c.id
 union all select 'annotation',a.id,null,null,json_object('kind',kind,'body',json(body_json),'current',json('true'),'subjects',
 json_array(json_object('type',case when bottle_id is not null then 'bottle' when location_id is not null then 'location' else 'beverage' end,'id',coalesce(bottle_id,location_id,beverage_id))))
 from cellar_annotations a join cellar_annotation_targets t on t.annotation_id=a.id
 ) select *,row_number() over(partition by capture order by ordinal,type,id) n from facts order by capture,n`)
    .all();
  const groups = new Map<string, { capture: string | null; effects: object[] }>();
  for (const row of grouped) {
    const capture = z.string().nullable().parse(row["capture"]);
    const key = capture ?? "page-" + Math.floor((Number(row["n"]) - 1) / 32);
    const group = groups.get(key) ?? { capture, effects: [] };
    group.effects.push({
      type: row["type"],
      id: row["id"],
      index: group.effects.length,
      ...(capture === null ? {} : { captureId: capture }),
      before: null,
      after: z.record(z.string(), z.unknown()).parse(JSON.parse(String(row["snapshot"]))),
    });
    groups.set(key, group);
  }
  let revision = 0;
  for (const [key, group] of groups) {
    const id = mapped(siteId, "import", key);
    db.prepare(
      "insert into cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,capture_id,effects_json) values(?,?,?,'import',?,'import',?,?,?,?)",
    ).run(
      siteId,
      id,
      userId,
      id,
      revision,
      revision + 1,
      group.capture,
      JSON.stringify(group.effects),
    );
    revision += 1;
  }
}

// Only a disposable, fully migrated SQLite copy and a separate empty R2
// destination. On any failure discard BOTH, including any partial R2 writes.
export async function convert(
  db: DatabaseSync,
  owner: Owner,
  source: R2Bucket,
  target: R2Bucket,
): Promise<void> {
  assert.notEqual(source, target);
  db.exec("pragma foreign_keys=on;begin immediate");
  try {
    const scope = await personal(db, owner);
    const coverage = inventory(db);
    const site = scope.siteId;
    const page = await target.list({ limit: 2 });
    assert.ok(
      !page.truncated && page.objects.every((o) => o.key === maintenanceKey && o.size === 0),
      "Nonempty media target",
    );
    // Keep loose originals in the private legacy backup only.
    for (const asset of unassigned(db, scope.userId)) await originalBytes(source, asset);
    catalogue(db);
    annotations(db);
    await retire(db, scope);
    for (const row of db.prepare("select id,status from bottle_captures order by id").all()) {
      const original = String(row["id"]);
      const id = mapped(site, "capture", original);
      const images = await photos(db, site, source, target, original, id);
      const runs = await readings(db, site, source, original, id, images);
      db.prepare(
        "insert into cellar_evidence(site_id,id,source,capture_id,details_json) values(?,?,'import',?,?)",
      ).run(site, id, id, JSON.stringify({ original, images, runs }));
    }
    baseline(db, scope);
    db.prepare(
      "insert into cellar_evidence(site_id,id,source,details_json) values(?,?,'baseline',?)",
    ).run(
      site,
      mapped(site, "baseline"),
      JSON.stringify({
        coverage,
        history:
          "Imported state only. Earlier receipts and reversals remain in the legacy supplement.",
        unverifiedVolumeMl: 750,
      }),
    );
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}
