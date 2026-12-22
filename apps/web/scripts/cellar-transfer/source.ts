import { z } from "zod";
import assert from "node:assert/strict";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { createD1Client } from "@chikachow/booze-db";
import { requirePersonalCellar, type PersonalCellar } from "../../worker/api/auth.ts";
import { contentDigest } from "../../shared/addition-operation.ts";
import { asD1 } from "../../worker/d1-support.ts";

// Positive list for the private, inert legacy supplement. Never give the owner
// archive a replay surface, sign-in subjects, upload handles or provider dumps.
export const legacy = {
  users: "id",
  sites: "id name",
  site_memberships: "user_id site_id role",
  wineries: "id name address_text country region established_year notes",
  wine_vintages:
    "id winery_id brand_name base_name display_name designation vintage_year vintage_status vintage_label wine_type wine_color country region appellation classification address_qualification alcohol_percent drink_from_year drink_to_year description drinking_advice label_text source_url notes created_at updated_at",
  grape_varieties: "id name",
  wine_constituents: "wine_vintage_id grape_variety_id blend_text percentage",
  storage_locations: "id parent_id name location_type notes",
  bottles:
    "id wine_vintage_id bottle_number volume_ml barcode lot_code status acquired_at purchase_price purchase_currency notes supplier delivery_id reserved_for needs_put_away stock_revision created_at updated_at",
  bottle_locations: "bottle_id storage_location_id position_hint updated_at",
  review_sources: "id name source_type url notes is_active",
  critic_reviews:
    "id wine_vintage_id review_source_id rating_text rating_value rating_scale source_url reviewed_at provenance notes created_by_user_id created_at",
  wine_awards:
    "id wine_vintage_id award_name award_level award_year award_body category points source_url provenance notes created_by_user_id created_at",
  bottle_captures:
    "id user_id storage_location_id position_hint quantity status imported_bottle_ids_json review_candidate_json review_revision delivery_id acquired_at supplier intake_note suggested_wine_vintage_id created_at updated_at",
  bottle_capture_images: "capture_id image_asset_id sort_order original_filename",
  image_assets: "id sha256 content_type size_bytes width height uploaded_by_user_id created_at",
  capture_image_uploads:
    "capture_id sort_order write_id sha256 content_type size_bytes original_filename",
  bottle_capture_runs:
    "id capture_id status import_candidate_json import_result_json extractor_version model prompt_version schema_version attempt_number started_at completed_at created_at",
  label_extractions:
    "id bottle_id wine_vintage_id provider model raw_text_json extracted_fields_json confidence requires_review created_at capture_id capture_run_id",
  addition_receipts: "user_id kind operation_id result_json created_at",
  stock_operations: "user_id operation_id before_json after_json undo_of created_at",
  mcp_tool_audit_events:
    "id user_id tool_name target_kind target_persisted_id affected_record_count created_at",
  r2_object_deletion_queue: "",
};
export const targets = [
  "cellar_locations",
  "cellar_beverages",
  "cellar_bottles",
  "cellar_evidence",
  "cellar_annotations",
  "cellar_annotation_targets",
  "cellar_operations",
];
export type Owner = { siteId: string; subject: string };
export async function personal(raw: DatabaseSync, owner: Owner): Promise<PersonalCellar> {
  const db = createD1Client(asD1(raw));
  const scope = await requirePersonalCellar(db, owner.subject, {
    CELLAR_OWNER_SUBJECT: owner.subject,
    CELLAR_SITE_ID: owner.siteId,
  });
  assert.equal(
    raw.prepare("select count(*) n from sites").get()?.["n"],
    1,
    "Isolate the personal site first",
  );
  assert.deepEqual(raw.prepare("pragma foreign_key_check").all(), []);
  const tables = raw
    .prepare(
      "select name from sqlite_schema where type='table' and name not glob '_cf_*' and name not glob 'sqlite_*' and name!='d1_migrations'",
    )
    .all()
    .map((r) => String(r["name"]));
  assert.deepEqual(
    tables.toSorted(),
    [...Object.keys(legacy), ...targets].toSorted(),
    "Unmapped schema",
  );
  for (const table of tables) {
    const columns = raw
      .prepare("select name from pragma_table_info(?)")
      .all(table)
      .map((c) => c["name"]);
    if (columns.includes("site_id")) {
      const nullable = table === "review_sources" ? " and site_id is not null" : "";
      assert.ok(
        !raw
          .prepare("select 1 from " + table + " where site_id is not ?" + nullable)
          .get(owner.siteId),
        "Unscoped rows in " + table,
      );
    }
  }
  return scope;
}

const conflict = "Conflicting import receipts";
const imported = z.object({
  kind: z.literal("imported").optional(),
  wineVintageId: z.string().min(1),
  bottleIds: z.array(z.string()),
  matchResult: z.object({ wineVintageCandidate: z.object({ id: z.string() }).nullish() }).nullish(),
});
const skipped = z.object({ kind: z.string().optional(), bottleIds: z.never().optional() });
function agreedWine(attempts: StatementSync, capture: string, ids: unknown[]) {
  let wine: string | undefined;
  const runs = attempts.all(capture);
  const lastImport = runs.findLastIndex((row) => row["status"] === "imported");
  for (const [index, run] of runs.entries()) {
    if (run["status"] !== "imported" && wine === undefined) continue;
    // Only a later agreeing import can resolve a failed retry with no receipt.
    if (run["status"] === "failed" && run["absent"] === 1 && index < lastImport) continue;
    const result: unknown = JSON.parse(String(run["receipt"]));
    if (run["status"] === "skipped") {
      const skip = skipped.safeParse(result);
      assert.ok(run["absent"] === 1 || (skip.success && skip.data.kind !== "imported"), conflict);
      continue;
    }
    const receipt = imported.safeParse(result);
    assert.ok(run["status"] === "imported" && receipt.success, conflict);
    const r = receipt.data;
    assert.ok(
      (wine === undefined || wine === r.wineVintageId) &&
        (r.matchResult?.wineVintageCandidate?.id ?? r.wineVintageId) === r.wineVintageId &&
        JSON.stringify(r.bottleIds) === JSON.stringify(ids),
      conflict,
    );
    wine = r.wineVintageId;
  }
  assert.ok(wine !== undefined, conflict);
  return wine;
}

// On a frozen single-site copy, validate every import against the capture
// before counting each physical claim once. A skip cannot supersede an import
// or introduce a claim. The live browser still requires a single final import.
function checkImports(raw: DatabaseSync) {
  assert.ok(
    !raw
      .prepare(`select 1 from bottle_capture_runs r join bottle_captures c on c.id=r.capture_id
 where r.status='imported' and c.status!='imported'`)
      .get(),
    conflict,
  );
  const attempts =
    raw.prepare(`select status, case when json_valid(import_result_json) then import_result_json end receipt,
 import_result_json is null absent from bottle_capture_runs where capture_id=?
 order by attempt_number,created_at,id`);
  const valid = raw.prepare(`select 1 from wine_vintages where id=? and id<>''`);
  const claims = new Set<string>();
  for (const capture of raw
    .prepare(`select id,quantity,case when json_valid(imported_bottle_ids_json) then imported_bottle_ids_json end ids
 from bottle_captures where status='imported'`)
    .all()) {
    const ids: unknown = JSON.parse(String(capture["ids"]));
    assert.ok(
      typeof capture["id"] === "string" &&
        capture["id"] !== "" &&
        Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length === capture["quantity"],
      conflict,
    );
    for (const id of ids) {
      assert.ok(typeof id === "string" && id !== "" && !claims.has(id), conflict);
      claims.add(id);
    }
    assert.ok(valid.get(agreedWine(attempts, capture["id"], ids)), conflict);
  }
}
export function inventory(raw: DatabaseSync): Record<string, number> {
  for (const table of targets)
    assert.ok(!raw.prepare("select 1 from " + table).get(), "Nonempty " + table);
  const coverage = Object.fromEntries(
    Object.keys(legacy).map((table) => [
      table,
      Number(raw.prepare("select count(*) n from " + table).get()?.["n"]),
    ]),
  );
  assert.equal(coverage["r2_object_deletion_queue"], 0, "Reconcile deletion queue");
  assert.ok(
    !raw
      .prepare(`select 1 from capture_image_uploads u left join bottle_capture_images l using(capture_id,sort_order)
 left join image_assets a on a.id=l.image_asset_id where a.id is not u.write_id or a.r2_key is not u.r2_key
 or a.size_bytes is not u.size_bytes or a.sha256 is not u.sha256 or a.content_type is not u.content_type`)
      .get(),
    "Unreconciled upload",
  );
  assert.ok(
    !raw
      .prepare(
        "select 1 from bottle_captures where status in ('uploading','upload_failed') or (status!='imported' and imported_bottle_ids_json is not null)",
      )
      .get(),
    "Unsettled capture",
  );
  checkImports(raw);
  assert.ok(
    !raw
      .prepare(
        "select 1 from bottle_captures c where c.status='imported' and not exists(select 1 from json_each(c.imported_bottle_ids_json) j join bottles b on b.id=j.value)",
      )
      .get(),
    "No surviving bottle for imported capture",
  );
  return coverage;
}

export const legacyImage = z.object({
  id: z.string(),
  r2_key: z.string(),
  sha256: z.string(),
  content_type: z.string(),
  size_bytes: z.int().positive().max(8388608),
  created_at: z.string(),
  write_id: z.string().nullable().optional(),
});
export function unassigned(db: DatabaseSync, userId: string): z.infer<typeof legacyImage>[] {
  const assets = legacyImage
    .extend({ uploaded_by_user_id: z.string() })
    .array()
    .parse(
      db
        .prepare(`
 select a.* from image_assets a where not exists
 (select 1 from bottle_capture_images where image_asset_id=a.id) order by a.id`)
        .all(),
    );
  assert.ok(
    assets.every((a) => a.uploaded_by_user_id === userId),
    "Unassigned photo from another user",
  );
  return assets;
}
export async function originalBytes(
  bucket: R2Bucket,
  a: z.infer<typeof legacyImage>,
): Promise<ArrayBuffer> {
  const object = await bucket.get(a.r2_key);
  assert.ok(object, "Missing original");
  assert.ok(
    object.size === a.size_bytes &&
      object.httpMetadata?.contentType === a.content_type &&
      (a.write_id === undefined ||
        a.write_id === null ||
        object.customMetadata?.["captureWriteId"] === a.write_id),
    "Original mismatch",
  );
  const body = await object.arrayBuffer();
  assert.ok(
    body.byteLength === a.size_bytes && (await contentDigest(body)) === a.sha256,
    "Original mismatch",
  );
  return body;
}
