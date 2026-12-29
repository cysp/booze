import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const currentTimestamp = sql`CURRENT_TIMESTAMP`;
const timestampColumns = {
  createdAt: text("created_at").notNull().default(currentTimestamp),
  updatedAt: text("updated_at")
    .notNull()
    .default(currentTimestamp)
    .$onUpdate(() => currentTimestamp),
};

// Table-level primary keys preserve explicit NOT NULL in Kit RC4 (#6165).
// See docs/drizzle-migrations.md before changing these constraint declarations.
export const users = sqliteTable(
  "users",
  {
    id: text("id").notNull(),
    clerkUserId: text("clerk_user_id").notNull(),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    uniqueIndex("users_clerk_user_id_unique").on(table.clerkUserId),
  ],
);

export const sites = sqliteTable(
  "sites",
  {
    id: text("id").notNull(),
    name: text("name").notNull(),
    ...timestampColumns,
  },
  (table) => [primaryKey({ columns: [table.id] })],
);

export const siteMemberships = sqliteTable(
  "site_memberships",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").notNull(),
    ...timestampColumns,
  },
  (table) => [
    index("site_memberships_user_id_idx").on(table.userId),
    primaryKey({
      columns: [table.siteId, table.userId],
      name: "site_memberships_site_id_user_id_pk",
    }),
  ],
);

export const wineries = sqliteTable(
  "wineries",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    name: text("name").notNull(),
    addressText: text("address_text"),
    country: text("country"),
    region: text("region"),
    establishedYear: integer("established_year"),
    notes: text("notes"),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("wineries_site_id_idx").on(table.siteId),
    uniqueIndex("wineries_site_id_id_unique").on(table.siteId, table.id),
    uniqueIndex("wineries_site_id_name_region_unique").on(table.siteId, table.name, table.region),
  ],
);

export const wineVintages = sqliteTable(
  "wine_vintages",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    wineryId: text("winery_id"),
    brandName: text("brand_name"),
    baseName: text("base_name").notNull(),
    displayName: text("display_name").notNull(),
    designation: text("designation"),
    vintageYear: integer("vintage_year"),
    vintageStatus: text("vintage_status", { enum: ["year", "non_vintage", "unknown"] })
      .notNull()
      .default("unknown"),
    vintageLabel: text("vintage_label").notNull(),
    wineType: text("wine_type"),
    wineColor: text("wine_color"),
    country: text("country"),
    region: text("region"),
    appellation: text("appellation"),
    classification: text("classification"),
    addressQualification: text("address_qualification"),
    alcoholPercent: real("alcohol_percent"),
    drinkFromYear: integer("drink_from_year"),
    drinkToYear: integer("drink_to_year"),
    description: text("description"),
    drinkingAdvice: text("drinking_advice"),
    labelText: text("label_text"),
    sourceUrl: text("source_url"),
    notes: text("notes"),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("wine_vintages_site_id_idx").on(table.siteId),
    index("wine_vintages_site_id_winery_id_idx").on(table.siteId, table.wineryId),
    uniqueIndex("wine_vintages_site_id_id_unique").on(table.siteId, table.id),
    foreignKey({
      columns: [table.siteId, table.wineryId],
      foreignColumns: [wineries.siteId, wineries.id],
      name: "wine_vintages_site_id_winery_id_wineries_fk",
    }),
  ],
);

export const grapeVarieties = sqliteTable(
  "grape_varieties",
  {
    id: text("id").notNull(),
    name: text("name").notNull(),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    uniqueIndex("grape_varieties_name_unique").on(table.name),
  ],
);

export const wineConstituents = sqliteTable(
  "wine_constituents",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    wineVintageId: text("wine_vintage_id").notNull(),
    grapeVarietyId: text("grape_variety_id")
      .notNull()
      .references(() => grapeVarieties.id),
    blendText: text("blend_text"),
    percentage: real("percentage"),
    ...timestampColumns,
  },
  (table) => [
    index("wine_constituents_grape_variety_id_idx").on(table.grapeVarietyId),
    primaryKey({
      columns: [table.wineVintageId, table.grapeVarietyId],
      name: "wine_constituents_wine_vintage_id_grape_variety_id_pk",
    }),
    foreignKey({
      columns: [table.siteId, table.wineVintageId],
      foreignColumns: [wineVintages.siteId, wineVintages.id],
      name: "wine_constituents_site_id_wine_vintage_id_vintages_fk",
    }),
  ],
);

export const reviewSources = sqliteTable(
  "review_sources",
  {
    id: text("id").notNull(),
    siteId: text("site_id").references(() => sites.id),
    name: text("name").notNull(),
    sourceType: text("source_type").notNull().default("critic"),
    url: text("url"),
    notes: text("notes"),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("review_sources_site_id_idx").on(table.siteId),
    uniqueIndex("review_sources_site_id_id_unique").on(table.siteId, table.id),
    uniqueIndex("review_sources_site_id_name_unique").on(table.siteId, table.name),
  ],
);

export const criticReviews = sqliteTable(
  "critic_reviews",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    wineVintageId: text("wine_vintage_id").notNull(),
    reviewSourceId: text("review_source_id")
      .notNull()
      .references(() => reviewSources.id),
    ratingText: text("rating_text").notNull(),
    ratingValue: real("rating_value"),
    ratingScale: text("rating_scale"),
    sourceUrl: text("source_url"),
    reviewedAt: text("reviewed_at"),
    provenance: text("provenance"),
    notes: text("notes"),
    createdByUserId: text("created_by_user_id").references(() => users.id),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("critic_reviews_site_id_wine_vintage_id_idx").on(table.siteId, table.wineVintageId),
    index("critic_reviews_review_source_id_idx").on(table.reviewSourceId),
    uniqueIndex("critic_reviews_site_wine_source_unique").on(
      table.siteId,
      table.wineVintageId,
      table.reviewSourceId,
    ),
    foreignKey({
      columns: [table.siteId, table.wineVintageId],
      foreignColumns: [wineVintages.siteId, wineVintages.id],
      name: "critic_reviews_site_id_wine_vintage_id_vintages_fk",
    }),
  ],
);

export const wineAwards = sqliteTable(
  "wine_awards",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    wineVintageId: text("wine_vintage_id").notNull(),
    awardName: text("award_name").notNull(),
    awardLevel: text("award_level").notNull(),
    awardYear: integer("award_year"),
    awardBody: text("award_body"),
    category: text("category"),
    points: real("points"),
    sourceUrl: text("source_url"),
    provenance: text("provenance"),
    notes: text("notes"),
    createdByUserId: text("created_by_user_id").references(() => users.id),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("wine_awards_site_id_wine_vintage_id_idx").on(table.siteId, table.wineVintageId),
    uniqueIndex("wine_awards_site_wine_award_unique").on(
      table.siteId,
      table.wineVintageId,
      table.awardName,
      table.awardLevel,
      table.awardYear,
    ),
    foreignKey({
      columns: [table.siteId, table.wineVintageId],
      foreignColumns: [wineVintages.siteId, wineVintages.id],
      name: "wine_awards_site_id_wine_vintage_id_vintages_fk",
    }),
  ],
);

export const storageLocations = sqliteTable(
  "storage_locations",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    parentId: text("parent_id"),
    name: text("name").notNull(),
    locationType: text("location_type").notNull().default("area"),
    notes: text("notes"),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("storage_locations_site_id_idx").on(table.siteId),
    uniqueIndex("storage_locations_site_id_id_unique").on(table.siteId, table.id),
    uniqueIndex("storage_locations_site_parent_name_unique").on(
      table.siteId,
      table.parentId,
      table.name,
    ),
    foreignKey({
      columns: [table.siteId, table.parentId],
      foreignColumns: [table.siteId, table.id],
      name: "storage_locations_site_id_parent_id_self_fk",
    }),
  ],
);

export const bottles = sqliteTable(
  "bottles",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    wineVintageId: text("wine_vintage_id").notNull(),
    bottleNumber: text("bottle_number"),
    volumeMl: integer("volume_ml").notNull().default(750),
    barcode: text("barcode"),
    lotCode: text("lot_code"),
    status: text("status").notNull().default("in_stock"),
    acquiredAt: text("acquired_at"),
    purchasePrice: real("purchase_price"),
    purchaseCurrency: text("purchase_currency"),
    supplier: text("supplier"),
    deliveryId: text("delivery_id"),
    reservedFor: text("reserved_for"),
    needsPutAway: integer("needs_put_away", { mode: "boolean" }).notNull().default(false),
    stockRevision: integer("stock_revision").notNull().default(0),
    notes: text("notes"),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("bottles_site_id_wine_vintage_id_idx").on(table.siteId, table.wineVintageId),
    foreignKey({
      columns: [table.siteId, table.wineVintageId],
      foreignColumns: [wineVintages.siteId, wineVintages.id],
      name: "bottles_site_id_wine_vintage_id_vintages_fk",
    }),
  ],
);

// Keep replay receipts even when a selected bottle or site is later deleted.
// Replaying a confirmed action must never allocate replacement stock.
export const stockOperations = sqliteTable(
  "stock_operations",
  {
    userId: text("user_id").notNull(),
    operationId: text("operation_id").notNull(),
    siteId: text("site_id").notNull(),
    requestJson: text("request_json").notNull(),
    beforeJson: text("before_json").notNull(),
    afterJson: text("after_json").notNull(),
    undoOf: text("undo_of"),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.operationId] }),
    uniqueIndex("stock_operations_undo_idx").on(table.userId, table.undoOf),
    index("stock_operations_site_created_idx").on(table.siteId, table.createdAt),
  ],
);

export const bottleLocations = sqliteTable(
  "bottle_locations",
  {
    bottleId: text("bottle_id")
      .notNull()
      .references(() => bottles.id),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    storageLocationId: text("storage_location_id").notNull(),
    positionHint: text("position_hint"),
    updatedAt: text("updated_at").notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.bottleId] }),
    index("bottle_locations_site_id_location_id_idx").on(table.siteId, table.storageLocationId),
    foreignKey({
      columns: [table.siteId, table.storageLocationId],
      foreignColumns: [storageLocations.siteId, storageLocations.id],
      name: "bottle_locations_site_id_storage_location_id_locations_fk",
    }),
  ],
);

export const imageAssets = sqliteTable(
  "image_assets",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    sha256: text("sha256").notNull(),
    r2Key: text("r2_key").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    thumbnailR2Key: text("thumbnail_r2_key"),
    thumbnailContentType: text("thumbnail_content_type"),
    thumbnailSizeBytes: integer("thumbnail_size_bytes"),
    thumbnailWidth: integer("thumbnail_width"),
    thumbnailHeight: integer("thumbnail_height"),
    width: integer("width"),
    height: integer("height"),
    uploadedByUserId: text("uploaded_by_user_id")
      .notNull()
      .references(() => users.id),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("image_assets_site_id_idx").on(table.siteId),
    uniqueIndex("image_assets_r2_key_unique").on(table.r2Key),
  ],
);

export const bottleCaptures = sqliteTable(
  "bottle_captures",
  {
    id: text("id").notNull(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    storageLocationId: text("storage_location_id"),
    positionHint: text("position_hint"),
    quantity: integer("quantity").notNull().default(1),
    status: text("status").notNull().default("queued"),
    deliveryId: text("delivery_id"),
    acquiredAt: text("acquired_at"),
    supplier: text("supplier"),
    intakeNote: text("intake_note"),
    suggestedWineVintageId: text("suggested_wine_vintage_id"),
    workflowInstanceId: text("workflow_instance_id"),
    importedBottleIdsJson: text("imported_bottle_ids_json"),
    reviewCandidateJson: text("review_candidate_json"),
    reviewRevision: integer("review_revision").notNull().default(0),
    errorMessage: text("error_message"),
    errorDetailJson: text("error_detail_json"),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("bottle_captures_site_id_status_idx").on(table.siteId, table.status),
    index("bottle_captures_user_id_idx").on(table.userId),
    foreignKey({
      columns: [table.siteId, table.storageLocationId],
      foreignColumns: [storageLocations.siteId, storageLocations.id],
      name: "bottle_captures_site_id_storage_location_id_locations_fk",
    }),
  ],
);

// Reserves each original's immutable key before R2 can commit it. The upload
// ID is registered here before parts are sent, and survives retries/deletion.
export const captureImageUploads = sqliteTable(
  "capture_image_uploads",
  {
    captureId: text("capture_id")
      .notNull()
      .references(() => bottleCaptures.id),
    sortOrder: integer("sort_order").notNull(),
    writeId: text("write_id").notNull(),
    r2Key: text("r2_key").notNull(),
    uploadId: text("upload_id"),
    sha256: text("sha256").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    originalFilename: text("original_filename"),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.captureId, table.sortOrder] }),
    uniqueIndex("capture_image_uploads_write_id_unique").on(table.writeId),
    uniqueIndex("capture_image_uploads_r2_key_unique").on(table.r2Key),
  ],
);

export const bottleCaptureImages = sqliteTable(
  "bottle_capture_images",
  {
    captureId: text("capture_id")
      .notNull()
      .references(() => bottleCaptures.id),
    imageAssetId: text("image_asset_id")
      .notNull()
      .references(() => imageAssets.id),
    sortOrder: integer("sort_order").notNull(),
    originalFilename: text("original_filename"),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [
    index("bottle_capture_images_image_asset_id_idx").on(table.imageAssetId),
    primaryKey({
      columns: [table.captureId, table.sortOrder],
      name: "bottle_capture_images_capture_id_sort_order_pk",
    }),
  ],
);

export const bottleCaptureRuns = sqliteTable(
  "bottle_capture_runs",
  {
    id: text("id").notNull(),
    captureId: text("capture_id")
      .notNull()
      .references(() => bottleCaptures.id),
    status: text("status").notNull(),
    extractionR2Key: text("extraction_r2_key"),
    extractionContentType: text("extraction_content_type"),
    extractionSizeBytes: integer("extraction_size_bytes"),
    importCandidateJson: text("import_candidate_json"),
    matchResultJson: text("match_result_json"),
    importResultJson: text("import_result_json"),
    extractorVersion: text("extractor_version").notNull(),
    model: text("model"),
    promptVersion: text("prompt_version").notNull(),
    schemaVersion: text("schema_version").notNull(),
    attemptNumber: integer("attempt_number").notNull().default(1),
    errorMessage: text("error_message"),
    errorDetailR2Key: text("error_detail_r2_key"),
    errorDetailContentType: text("error_detail_content_type"),
    errorDetailSizeBytes: integer("error_detail_size_bytes"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("bottle_capture_runs_capture_id_idx").on(table.captureId),
    index("bottle_capture_runs_status_idx").on(table.status),
  ],
);

export const labelExtractions = sqliteTable(
  "label_extractions",
  {
    id: text("id").notNull(),
    bottleId: text("bottle_id").references(() => bottles.id),
    wineVintageId: text("wine_vintage_id").references(() => wineVintages.id),
    captureId: text("capture_id").references(() => bottleCaptures.id),
    captureRunId: text("capture_run_id").references(() => bottleCaptureRuns.id),
    provider: text("provider"),
    model: text("model"),
    rawTextJson: text("raw_text_json"),
    extractedFieldsJson: text("extracted_fields_json").notNull(),
    confidence: real("confidence"),
    requiresReview: integer("requires_review", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("label_extractions_bottle_id_idx").on(table.bottleId),
    index("label_extractions_wine_vintage_id_idx").on(table.wineVintageId),
    index("label_extractions_capture_id_idx").on(table.captureId),
    index("label_extractions_capture_run_id_idx").on(table.captureRunId),
  ],
);

export const mcpToolAuditEvents = sqliteTable(
  "mcp_tool_audit_events",
  {
    id: text("id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    siteId: text("site_id"),
    toolName: text("tool_name").notNull(),
    targetKind: text("target_kind").notNull(),
    targetMcpId: text("target_mcp_id").notNull(),
    targetPersistedId: text("target_persisted_id").notNull(),
    inputJson: text("input_json").notNull(),
    beforeJson: text("before_json").notNull(),
    afterJson: text("after_json").notNull(),
    affectedRecordCount: integer("affected_record_count").notNull(),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("mcp_tool_audit_events_user_id_created_at_idx").on(table.userId, table.createdAt),
    index("mcp_tool_audit_events_site_id_created_at_idx").on(table.siteId, table.createdAt),
    index("mcp_tool_audit_events_target_idx").on(table.targetKind, table.targetPersistedId),
  ],
);

export const r2ObjectDeletionQueue = sqliteTable(
  "r2_object_deletion_queue",
  {
    r2Key: text("r2_key").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceId: text("source_id").notNull(),
    multipartUploadId: text("multipart_upload_id"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    lastAttemptAt: text("last_attempt_at"),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.r2Key] }),
    index("r2_object_deletion_queue_attempts_created_at_idx").on(table.attempts, table.createdAt),
  ],
);

// Durable addition identity outlives catalogue deletion. Opaque user/site IDs have
// no foreign keys: replay must never recreate deliberately deleted catalogue rows.
export const additionReceipts = sqliteTable(
  "addition_receipts",
  {
    userId: text("user_id").notNull(),
    kind: text("kind", { enum: ["bottles", "capture"] }).notNull(),
    operationId: text("operation_id").notNull(),
    siteId: text("site_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    resultJson: text("result_json").notNull(),
    createdAt: text("created_at").notNull().default(currentTimestamp),
  },
  (table) => [primaryKey({ columns: [table.userId, table.kind, table.operationId] })],
);

// Additive replacement storage. A site is the existing personal cellar scope.
// Only trusted imports supply existing IDs. Ordinary inserts use a server UUID.
const cellarIdentity = {
  siteId: text("site_id")
    .notNull()
    .references(() => sites.id),
  id: text("id")
    .notNull()
    .$defaultFn(() => crypto.randomUUID()),
};

export const cellarLocations = sqliteTable(
  "cellar_locations",
  {
    ...cellarIdentity,
    name: text("name").notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.id] })],
);

export const cellarBeverages = sqliteTable(
  "cellar_beverages",
  {
    ...cellarIdentity,
    name: text("name").notNull(),
    detailsJson: text("details_json"),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.id] }),
    check("beverage_details", sql`details_json is null or json_type(details_json) = 'object'`),
  ],
);

export const cellarBottles = sqliteTable(
  "cellar_bottles",
  {
    ...cellarIdentity,
    beverageId: text("beverage_id"),
    locationId: text("location_id"),
    position: text("position"),
    bottleNumber: text("bottle_number"),
    volumeMl: real("volume_ml"),
    reservedFor: text("reserved_for"),
    status: text("status").notNull().default("inStock"),
    detailsJson: text("details_json"),
    purchaseJson: text("purchase_json"),
    removalJson: text("removal_json"),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.id] }),
    foreignKey({
      columns: [t.siteId, t.beverageId],
      foreignColumns: [cellarBeverages.siteId, cellarBeverages.id],
    }),
    foreignKey({
      columns: [t.siteId, t.locationId],
      foreignColumns: [cellarLocations.siteId, cellarLocations.id],
    }),
    check(
      "bottle_volume",
      sql`volume_ml is null or (typeof(volume_ml) = 'real' and volume_ml > 0)`,
    ),
    check("bottle_status", sql`status in ('inStock','consumed','removed','void')`),
    check(
      "bottle_placement",
      sql`status = 'inStock' or (location_id is null and position is null and reserved_for is null)`,
    ),
  ],
);

// Sources can outlive a file or a withdrawal. R2 objects and upload jobs
// have their own lifetimes and are never copied into operation effects.
export const cellarEvidence = sqliteTable(
  "cellar_evidence",
  {
    ...cellarIdentity,
    source: text("source").notNull(),
    recordedAt: text("recorded_at").notNull().default(currentTimestamp),
    withdrawnAt: text("withdrawn_at"),
    // One row per original or reading. An ordered upload is published as a unit.
    captureId: text("capture_id"),
    requestFingerprint: text("request_fingerprint"),
    ordinal: integer("ordinal"),
    sequence: integer("sequence"),
    detailsJson: text("details_json"),
    uploadId: text("upload_id"),
    readyAt: text("ready_at"),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.id] }),
    uniqueIndex("cellar_evidence_retry").on(t.siteId, t.requestFingerprint, t.ordinal),
    index("cellar_capture_evidence").on(t.siteId, t.captureId, t.sequence),
  ],
);

// The initiating request lives on the evidence row. Further requests can
// join that same reading, with a different predecessor or request ID.
export const cellarReadingJoins = sqliteTable(
  "cellar_reading_joins",
  {
    siteId: text("site_id").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    readingId: text("reading_id").notNull(),
    predecessor: text("predecessor"),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.requestFingerprint] }),
    foreignKey({
      columns: [t.siteId, t.readingId],
      foreignColumns: [cellarEvidence.siteId, cellarEvidence.id],
    }).onDelete("cascade"),
    index("cellar_reading_joins_by_reading").on(t.siteId, t.readingId),
  ],
);

export const cellarAnnotations = sqliteTable(
  "cellar_annotations",
  {
    ...cellarIdentity,
    kind: text("kind").notNull(),
    author: text("author").notNull(),
    bodyJson: text("body_json").notNull(),
    evidenceId: text("evidence_id"),
    recordedAt: text("recorded_at").notNull().default(currentTimestamp),
    withdrawnAt: text("withdrawn_at"),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.id] }),
    foreignKey({
      columns: [t.siteId, t.evidenceId],
      foreignColumns: [cellarEvidence.siteId, cellarEvidence.id],
    }),
    check("annotation_kind", sql`kind in ('assessment','observation','note')`),
    check("annotation_body", sql`json_type(body_json) = 'object'`),
  ],
);

// A shared note can cover several subjects. A cellar-wide note has none.
export const cellarAnnotationTargets = sqliteTable(
  "cellar_annotation_targets",
  {
    siteId: text("site_id").notNull(),
    annotationId: text("annotation_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    bottleId: text("bottle_id"),
    beverageId: text("beverage_id"),
    locationId: text("location_id"),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.annotationId, t.ordinal] }),
    foreignKey({
      columns: [t.siteId, t.annotationId],
      foreignColumns: [cellarAnnotations.siteId, cellarAnnotations.id],
    }),
    foreignKey({
      columns: [t.siteId, t.bottleId],
      foreignColumns: [cellarBottles.siteId, cellarBottles.id],
    }),
    foreignKey({
      columns: [t.siteId, t.beverageId],
      foreignColumns: [cellarBeverages.siteId, cellarBeverages.id],
    }),
    foreignKey({
      columns: [t.siteId, t.locationId],
      foreignColumns: [cellarLocations.siteId, cellarLocations.id],
    }),
    check(
      "annotation_target",
      sql`(bottle_id is not null) + (beverage_id is not null) + (location_id is not null) = 1`,
    ),
    index("annotation_bottle").on(t.siteId, t.bottleId),
  ],
);

// The greatest committed revision (initially zero) is the cellar revision.
// A no-op settles its key at baseRevision without claiming a revision or appearing in history.
export const cellarOperations = sqliteTable(
  "cellar_operations",
  {
    ...cellarIdentity,
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    client: text("client").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    inputFingerprint: text("input_fingerprint").notNull(),
    baseRevision: integer("base_revision").notNull(),
    revision: integer("revision"),
    effectsJson: text("effects_json"),
    recordedAt: text("recorded_at").notNull().default(currentTimestamp),
    captureId: text("capture_id"),
    receiptJson: text("receipt_json"),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.id] }),
    uniqueIndex("cellar_capture_claim").on(t.siteId, t.captureId),
    uniqueIndex("cellar_write_retry").on(t.siteId, t.userId, t.requestFingerprint),
    uniqueIndex("cellar_revision").on(t.siteId, t.revision),
    check(
      "operation_revision",
      sql`typeof(base_revision) = 'integer' and base_revision >= 0 and (
    (revision is null and effects_json is null) or
    (revision is not null and revision = base_revision + 1 and effects_json is not null
      and json_type(effects_json) = 'array' and json_array_length(effects_json) > 0))`,
    ),
  ],
);
