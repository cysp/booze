import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createD1Client } from "@chikachow/booze-db";
import { asD1 } from "../../worker/d1-support.ts";
import { cellarReader } from "../../worker/cellar-reader.ts";
import { legacy, personal, type Owner, unassigned, originalBytes } from "./source.ts";
import { cellarDatasets, dataset, type CellarData } from "../../shared/cellar.ts";

import { archive, provenance, original, manifest, sha, verifyFiles } from "./format.ts";
function supplement(db: DatabaseSync) {
  const result: Record<string, object[]> = {};
  for (const [table, names] of Object.entries(legacy)) {
    if (table === "users" || names === "") continue;
    const columns = names
      .split(" ")
      .map((name) =>
        name.endsWith("candidate_json")
          ? "json_remove(" + name + ",'$.rawSuggestion') as " + name
          : name,
      );
    if (table === "stock_operations")
      columns.push(
        "request_json->>'$.action.kind' as action",
        "request_json->>'$.action.occurredOn' as occurred_on",
        "request_json->>'$.action.reason' as reason",
        "request_json->>'$.action.observed' as observed",
        "request_json->>'$.action.note' as note",
        "request_json->>'$.lines[0].pick' as selection",
      );
    if (table === "mcp_tool_audit_events")
      columns.push(
        "case when json_valid(input_json) then input_json->>'operationId' end as operation_id",
        ...["before_json", "after_json"].map(
          (k) =>
            "case when target_kind in ('bottle','location') and json_valid(" +
            k +
            ") then " +
            k +
            " end as " +
            k,
        ),
      );
    result[table] = db.prepare("select " + columns.join(",") + " from " + table).all();
  }
  return result;
}

function details(db: DatabaseSync, data: CellarData) {
  const effects = db
    .prepare(
      "select id,revision,user_id author,client,effects_json from cellar_operations where revision is not null order by revision",
    )
    .all()
    .map((row) => ({
      id: row["id"],
      revision: row["revision"],
      author: row["author"],
      client: row["client"],
      changes: JSON.parse(String(row["effects_json"])) as unknown,
    }));
  const imports = db
    .prepare(
      "select id,source,details_json from cellar_evidence where source in ('baseline','import')",
    )
    .all()
    .map((row) => ({
      id: row["id"],
      source: row["source"],
      details: JSON.parse(String(row["details_json"])) as unknown,
    }));
  const evidence =
    db.prepare(`select id,recorded_at recordedAt,ready_at readyAt,withdrawn_at withdrawnAt,details_json->>'extractorId' extractorId,
 details_json->>'promptVersion' promptVersion,details_json->>'schemaVersion' schemaVersion,details_json->>'result' result
 from cellar_evidence where id=? and source='reading'`);
  const readings = data.readings.map((r) => {
    const row = evidence.get(r.id);
    assert.ok(row);
    const facts = provenance.parse({
      ...row,
      result: JSON.parse(String(row["result"])) as unknown,
    });
    assert.ok(!r.ready || facts.result, "Missing reading result");
    return facts;
  });
  return { effects, imports, provenance: readings, legacy: supplement(db) };
}

// A reading with a lost parent disappears from the interactive projection.
// Compare its retained inventory independently before declaring completeness.
function checkInventory(db: DatabaseSync, data: CellarData) {
  const count = db
    .prepare(
      `select count(*) n from cellar_evidence r where r.source='reading'
       and r.details_json->>'temporary' is not 1 and not exists(
         select 1 from json_each(r.details_json,'$.evidenceIds') i join cellar_evidence p
         on p.site_id=r.site_id and p.id=i.value where p.source='lookup')`,
    )
    .get();
  assert.equal(count?.["n"], data.readings.length, "Incomplete reading inventory");
  assert.ok(
    !db
      .prepare(`select 1 from bottle_captures c left join cellar_evidence m on m.source='import' and m.details_json->>'original'=c.id
 where m.id is null or json_array_length(m.details_json,'$.images')!=(select count(*) from bottle_capture_images where capture_id=c.id)
 or json_array_length(m.details_json,'$.runs')!=(select count(*) from bottle_capture_runs where capture_id=c.id and extraction_r2_key is not null)`)
      .get(),
    "Incomplete import inventory",
  );
  assert.ok(
    !db
      .prepare(`with links as (
 select m.id capture,j.value->>'id' id,'reading' kind from cellar_evidence m,json_each(m.details_json,'$.runs') j where m.source='import'
 union all select m.id,j.value->>'id','photo' from cellar_evidence m,json_each(m.details_json,'$.images') j where m.source='import')
 select 1 from links left join cellar_evidence e on e.id=links.id and e.capture_id=links.capture and e.source=links.kind where e.id is null`)
      .get(),
    "Missing imported evidence",
  );
  assert.ok(
    !db
      .prepare("select 1 from bottles b left join cellar_bottles c on c.id=b.id where c.id is null")
      .get(),
    "Incomplete stock conversion",
  );
}
// Use a dedicated offline connection. Check for another connection committing
// during the copy, including recognition, which need not advance stock revision.
export async function exportOwner(
  raw: DatabaseSync,
  owner: Owner,
  bucket: R2Bucket,
  directory: string,
): Promise<void> {
  raw.exec("pragma query_only=on");
  const version = () => raw.prepare("pragma data_version").get()?.["data_version"];
  const start = version();
  const scope = await personal(raw, owner);
  assert.ok(
    !raw
      .prepare(
        "select 1 from cellar_evidence where source='photo' and ready_at is null and withdrawn_at is null",
      )
      .get(),
    "Reconcile unfinished uploads first",
  );
  assert.ok(
    !raw
      .prepare(
        "select 1 from cellar_evidence e,json_each(e.details_json,'$.runs') j where source='import' and j.value->>'gap' is not null",
      )
      .get(),
    "Unsupported legacy extraction in recovery copy",
  );
  const read = cellarReader(createD1Client(asD1(raw)), scope, undefined, "archive");
  const snapshot = await read(dataset.options);
  const data = cellarDatasets.parse(snapshot.data);
  checkInventory(raw, data);
  const bundle = archive.parse({ revision: snapshot.revision, data, ...details(raw, data) });
  const json = JSON.stringify(bundle);
  const files = [];
  mkdirSync(directory, { mode: 0o700 });
  const media = path.join(directory, "originals");
  mkdirSync(media, { mode: 0o700 });
  const exclusive = { flag: "wx", mode: 0o600 };
  for (const p of data.evidence) {
    const id = original.shape.id.parse(p.id);
    if (p.removal === "removed") {
      assert.ok(p.withdrawn);
      continue;
    }
    assert.equal(p.removal, null, "Reconcile pending removal");
    const digest = raw
      .prepare("select details_json->>'digest' digest from cellar_evidence where id=?")
      .get(id)?.["digest"];
    const item = original.parse({
      id,
      sha256: digest,
      size: p.sizeBytes,
      contentType: p.contentType,
    });
    const object = await bucket.get("sites/" + scope.siteId + "/cellar/" + id);
    assert.ok(object, "Missing retained original " + id);
    assert.equal(object.customMetadata?.["captureWriteId"], id);
    assert.equal(object.httpMetadata?.contentType, p.contentType);
    writeFileSync(path.join(media, id), new Uint8Array(await object.arrayBuffer()), exclusive);
    files.push(item);
  }
  for (const asset of unassigned(raw, scope.userId)) {
    const id = "unassigned-" + sha(asset.id);
    const bytes = await originalBytes(bucket, asset);
    writeFileSync(path.join(media, id), new Uint8Array(bytes), exclusive);
    files.push({
      id,
      sha256: asset.sha256,
      size: asset.size_bytes,
      contentType: asset.content_type,
    });
  }
  writeFileSync(path.join(directory, "cellar.json"), json, exclusive);
  const info = manifest.parse({
    format: "booze-owner-v2",
    revision: snapshot.revision,
    asOf: snapshot.asOf,
    dataSha256: sha(json),
    coverage: Object.fromEntries(dataset.options.map((name) => [name, data[name].length])),
    readings: data.readings.map((r) => r.id),
    removed: data.evidence.filter((p) => p.removal === "removed").map((p) => p.id),
    files,
  });
  verifyFiles(directory, info);
  assert.equal(version(), start, "Source changed during export");
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(info, null, 2), exclusive);
}
