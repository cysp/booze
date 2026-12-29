import { z } from "zod";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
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
const targets = [
  "cellar_locations",
  "cellar_beverages",
  "cellar_bottles",
  "cellar_evidence",
  "cellar_reading_joins",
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

const legacyImage = z.object({
  id: z.string(),
  r2_key: z.string(),
  sha256: z.string(),
  content_type: z.string(),
  size_bytes: z.int().positive().max(8388608),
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
    object.size === a.size_bytes && object.httpMetadata?.contentType === a.content_type,
    "Original mismatch",
  );
  const body = await object.arrayBuffer();
  assert.ok(
    body.byteLength === a.size_bytes && (await contentDigest(body)) === a.sha256,
    "Original mismatch",
  );
  return body;
}
