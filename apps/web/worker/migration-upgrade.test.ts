import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { env } from "node:process";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { localD1, localId, migrateLocal, databaseFile } from "../test/local-d1.ts";

// oxlint-disable-next-line import/max-dependencies -- This integration test coordinates Node fixtures, cf, and schema validation.
import { applyRelease, releaseHistory } from "../scripts/apply-d1-migrations.ts";
import { schemaQueries } from "../../../packages/db/src/schema-test-support.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const migrationPath = "packages/db/migrations/";

function git(...args: readonly string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

type MigrationFiles = Readonly<Record<string, string>>;

function preserveHistory(base: MigrationFiles, candidate: MigrationFiles) {
  for (const [name, sql] of Object.entries(base)) {
    assert.equal(
      candidate[name],
      sql,
      `Previously accepted migration changed or disappeared: ${name}`,
    );
  }
}

// Only cf applies SQL migrations. Inspect the resulting rows independently,
// including every retained table (cf d1 raw returns only the last result).
function inspect(state: string, retainedRows: string) {
  using db = new DatabaseSync(databaseFile(state), { readOnly: true });
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  return {
    ledger: db.prepare("SELECT id,name,applied_at FROM d1_migrations ORDER BY id").all(),
    rows: retainedRows
      .split(";")
      .filter((sql) => sql.trim() !== "")
      .map((sql) => db.prepare(sql).all()),
    schema: Object.fromEntries(
      Object.entries(schemaQueries).map(([name, sql]) => [name, db.prepare(sql).all()]),
    ),
  };
}

function verifyUpgrade(
  base: MigrationFiles,
  source: MigrationFiles | "application",
  {
    seed = "",
    retainedRows = "",
    expectedRows = retainedRows,
    expectedFailure,
  }: {
    readonly seed?: string;
    readonly retainedRows?: string;
    readonly expectedRows?: string;
    readonly expectedFailure?: RegExp;
  } = {},
) {
  const application = source === "application";
  const candidate = application ? readCandidateMigrations() : source;
  preserveHistory(base, candidate);
  const directory = mkdtempSync(path.join(tmpdir(), "booze-d1-upgrade-"));
  const existing = path.join(directory, "existing");
  const fresh = path.join(directory, "fresh");
  const candidateDir = application ? undefined : path.join(directory, "candidate");
  const files = Object.keys(candidate).toSorted();
  try {
    for (const [layout, sqlFiles] of Object.entries(application ? { base } : { base, candidate })) {
      const folder = path.join(directory, layout);
      mkdirSync(folder);
      for (const [name, sql] of Object.entries(sqlFiles)) {
        const filename = path.join(folder, name);
        mkdirSync(path.dirname(filename), { recursive: true });
        writeFileSync(filename, sql);
      }
    }
    migrateLocal(existing, path.join(directory, "base"));
    if (seed !== "") {
      using db = new DatabaseSync(databaseFile(existing));
      db.exec(seed);
    }
    const before = inspect(existing, expectedRows);
    const accepted = Object.keys(base).toSorted();
    assert.deepEqual(
      before.ledger.map((row) => row["name"]),
      accepted,
    );
    if (expectedFailure !== undefined) {
      assert.throws(() => migrateLocal(existing, candidateDir), expectedFailure);
      assert.deepEqual(inspect(existing, expectedRows), before);
      return;
    }
    applyRelease([accepted, files], (args) => localD1(existing, args), localId, candidateDir);
    const after = inspect(existing, retainedRows);
    assert.deepEqual(after.ledger.slice(0, before.ledger.length), before.ledger);
    assert.deepEqual(after.ledger.map((row) => String(row["name"])).toSorted(), files);
    assert.deepEqual(after.rows, before.rows);
    assert.deepEqual(JSON.parse(migrateLocal(existing, candidateDir)), []);
    // Use the actual release directory for the application history, so
    // the independent filesystem listing also checks cf discovery and order.
    migrateLocal(fresh, candidateDir);
    const initial = inspect(fresh, "");
    assert.deepEqual(
      initial.ledger.map((row) => row["name"]),
      files,
    );
    assert.deepEqual(
      after.schema,
      initial.schema,
      "An upgrade must reach the same schema as a fresh database",
    );
    assert.deepEqual(JSON.parse(migrateLocal(fresh, candidateDir)), []);
    if (application) {
      if (env["CI"] === "true") assert.deepEqual(releaseHistory().at(-1), files);
      const readOnly = (args: string[]) => {
        assert.equal(args[0], "raw", "Fresh application should have no pending SQL");
        return localD1(fresh, args);
      };
      applyRelease([files], readOnly, localId);
      // A deleted final entry can otherwise look like an older release.
      {
        using db = new DatabaseSync(databaseFile(fresh));
        db.exec("DELETE FROM d1_migrations WHERE id=(SELECT max(id) FROM d1_migrations)");
      }
      assert.throws(() => {
        applyRelease([files.slice(0, -1), files], readOnly, localId);
      }, /Missing entries in D1 ledger/u);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

void it("upgrades the accepted target history on populated local D1 without replaying old migrations", () => {
  // CI supplies the PR target SHA or previous main SHA, never the merge base.
  // Local runs use the fetched origin/main; fetch it before validating a PR.
  const ref = env["BOOZE_MIGRATION_BASE"] ?? "origin/main";
  const sha = git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
  const names = git("ls-tree", "-r", "--name-only", "-z", sha, "--", migrationPath)
    .split("\0")
    .filter((name) => name.endsWith(".sql"));
  assert.ok(names.length > 0, `No migration history at target ${sha}`);
  const base = Object.fromEntries(
    names.map((name) => [name.slice(migrationPath.length), git("show", `${sha}:${name}`)]),
  );
  verifyUpgrade(base, "application", populatedCellar(base));
});

function readCandidateMigrations(): MigrationFiles {
  const folder = path.join(root, migrationPath);
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".sql"))
      .map((name) => [name, readFileSync(path.join(folder, name), "utf8")]),
  );
}

// Seed the accepted schema before the release gate runs. The live cellar and
// its historical supplement must both survive future migrations.
function populatedCellar(base: MigrationFiles) {
  const current = readFileSync(new URL("../test/cellar.sql", import.meta.url), "utf8");
  // On subsequent releases seed the same known values and require their retention.
  const migrated = Object.hasOwn(base, "20261228092651_effective_removal/migration.sql");
  const removal = `CASE
    WHEN site_id='personal' AND id='again' THEN '{"outcome":"sale","occurredOn":"2026-08-04"}'
    WHEN site_id='other' AND id='again' THEN '{"outcome":"breakage"}'
    WHEN id='historical' THEN '{"outcome":"consumed"}'
  END`;
  return {
    seed: `${current}
      INSERT INTO cellar_bottles (site_id,id,status,details_json,purchase_json) VALUES
        ('personal','again','removed','{"arrivedOn":"2026-01-01"}','{"seller":"PRIVATE"}'),
        ('other','again','removed',NULL,NULL),
        ('personal','historical','consumed',NULL,NULL),
        ('personal','unknown','consumed',NULL,NULL),
        ('personal','restored','inStock',NULL,NULL),
        ('personal','void','void',NULL,NULL),
        ('personal','ambiguous','removed',NULL,NULL),
        ('personal','repeated','removed',NULL,NULL),
        ('personal','bad-date','removed',NULL,NULL),
        ('personal','mismatch','removed',NULL,NULL),
        ('personal','gap','removed',NULL,NULL),
        ('personal','conflict','removed','{"arrivedOn":"2026-09-01"}',NULL);
      ${migrated ? `UPDATE cellar_bottles SET removal_json = ${removal};` : ""}
      INSERT INTO cellar_operations (site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json) VALUES
        ('personal','first','person','http','first','PRIVATE',1,2,'[
          {"type":"bottle","id":"again","before":{"status":"inStock"},"after":{"status":"removed"},"removal":{"outcome":"gift","occurredOn":"2026-02-02"}},
          {"type":"bottle","id":"historical","before":null,"after":{"status":"consumed"},"removal":{"outcome":"consumed"}},
          {"type":"bottle","id":"unknown","before":null,"after":{"status":"consumed"}},
          {"type":"bottle","id":"restored","before":{"status":"inStock"},"after":{"status":"consumed"},"removal":{"outcome":"consumed"}},
          {"type":"bottle","id":"repeated","before":null,"after":{"status":"removed"},"removal":{"outcome":"gift"}},
          {"type":"bottle","id":"void","before":null,"after":{"status":"removed"},"removal":{"outcome":"sale"}},
          {"type":"bottle","id":"gap","before":null,"after":{"status":"removed"},"removal":{"outcome":"loss"}}
        ]'),
        ('personal','undo','person','http','undo','PRIVATE',2,3,'[
          {"type":"bottle","id":"again","before":{"status":"removed"},"after":{"status":"inStock"},"restore":{"corrects":"first","reason":"PRIVATE"}},
          {"type":"bottle","id":"restored","before":{"status":"consumed"},"after":{"status":"inStock"},"restore":{"corrects":"first"}},
          {"type":"bottle","id":"gap","before":{"status":"removed"},"after":{"status":"inStock"},"restore":{"corrects":"first"}}
        ]'),
        ('personal','second','person','mcp','second','PRIVATE',3,4,'[
          {"type":"bottle","id":"again","before":{"status":"inStock"},"after":{"status":"removed"},"removal":{"outcome":"sale","occurredOn":"2026-08-04"}},
          {"type":"bottle","id":"ambiguous","before":null,"after":{"status":"removed"},"removal":{"outcome":"loss"}},
          {"type":"bottle","id":"ambiguous","before":null,"after":{"status":"removed"},"removal":{"outcome":"gift"}},
          {"type":"bottle","id":"repeated","before":{"status":"inStock"},"after":{"status":"removed"},"removal":{"outcome":"sale"}},
          {"type":"bottle","id":"bad-date","before":null,"after":{"status":"removed"},"removal":{"outcome":"gift","occurredOn":"2026-02-31"}},
          {"type":"bottle","id":"mismatch","before":null,"after":{"status":"removed"},"removal":{"outcome":"consumed"}},
          {"type":"bottle","id":"gap","before":{"status":"inStock"},"after":{"status":"removed"}},
          {"type":"bottle","id":"conflict","before":null,"after":{"status":"removed"},"removal":{"outcome":"gift","occurredOn":"2026-08-04"}}
        ]'),
        ('personal','edit','person','http','edit','PRIVATE',4,5,'[
          {"type":"bottle","id":"again","before":{"status":"removed","purchase":null},"after":{"status":"removed","purchase":{"seller":"PRIVATE"}}}
        ]'),
        ('other','first','foreign','http','first','PRIVATE',1,2,'[
          {"type":"bottle","id":"again","before":null,"after":{"status":"removed"},"removal":{"outcome":"breakage"}}
        ]');
      INSERT INTO cellar_evidence (site_id,id,source,capture_id,request_fingerprint,ordinal,sequence,details_json,upload_id)
        VALUES ('personal','pending','photo','upload','reserved',0,1,'{"size":1234}', 'multipart');
      INSERT INTO users (id, clerk_user_id) VALUES ('migration-user', 'migration-clerk');
      INSERT INTO sites (id, name) VALUES ('migration-site', 'Migration fixture');
      INSERT INTO site_memberships (site_id, user_id, role) VALUES ('migration-site', 'migration-user', 'owner');
      INSERT INTO wineries (id, site_id, name) VALUES ('producer', 'migration-site', 'RIKARD');
      INSERT INTO wine_vintages (id, site_id, winery_id, base_name, display_name, vintage_year, vintage_label, notes)
        VALUES ('known', 'migration-site', 'producer', 'Shiraz', 'RIKARD Shiraz', 2022, '2022', 'Keep facts'),
               ('yearless', 'migration-site', 'producer', 'Blend', 'RIKARD Blend', NULL, 'NV', 'Year was not read');
      UPDATE wine_vintages SET vintage_status = 'year' WHERE id = 'known';
      UPDATE wine_vintages SET vintage_label = 'Unknown' WHERE id = 'yearless';
      INSERT INTO bottles (id, site_id, wine_vintage_id) VALUES ('bottle-known', 'migration-site', 'known'), ('bottle-yearless', 'migration-site', 'yearless');
      INSERT INTO grape_varieties (id, name) VALUES ('shiraz', 'Shiraz');
      INSERT INTO wine_constituents (site_id, wine_vintage_id, grape_variety_id, percentage, blend_text)
        VALUES ('migration-site', 'known', 'shiraz', 100, 'Original blend');
      INSERT INTO storage_locations (id, site_id, name) VALUES ('migration-rack', 'migration-site', 'Legacy rack');
      INSERT INTO image_assets (id, site_id, sha256, r2_key, content_type, size_bytes,
        thumbnail_r2_key, thumbnail_content_type, thumbnail_size_bytes, thumbnail_width, thumbnail_height,
        width, height, uploaded_by_user_id)
        VALUES ('shared-image', 'migration-site', 'legacy-image-digest', 'legacy/original.heic', 'image/heic', 812345,
          'legacy/thumbnail.webp', 'image/webp', 4567, 240, 180, 4032, 3024, 'migration-user');
      INSERT INTO bottle_captures (id, site_id, user_id, storage_location_id, position_hint, quantity,
        status, workflow_instance_id, imported_bottle_ids_json, error_message, error_detail_json)
        VALUES ('legacy-imported', 'migration-site', 'migration-user', 'migration-rack', 'Upper left', 1,
          'imported', 'legacy-workflow', '["bottle-known"]', NULL, NULL),
          ('legacy-review', 'migration-site', 'migration-user', NULL, 'In box', 2,
          'needs_review', 'legacy-review-workflow', NULL, 'Check original label', '{"reason":"uncertain year"}');
      UPDATE bottle_captures SET review_candidate_json = '{"wine":{"wineryName":"RIKARD","designation":"Shiraz","vintageYear":2022},"bottle":{}}', review_revision = 3 WHERE id = 'legacy-review';
      INSERT INTO bottle_capture_images (capture_id, image_asset_id, sort_order, original_filename)
        VALUES ('legacy-imported', 'shared-image', 0, 'Front label.HEIC'),
          ('legacy-review', 'shared-image', 0, 'Retained review original.HEIC');
      INSERT INTO bottle_capture_runs (id, capture_id, status, import_candidate_json, match_result_json, import_result_json,
        extractor_version, model, prompt_version, schema_version, attempt_number,
        extraction_r2_key, extraction_content_type, extraction_size_bytes,
        error_detail_r2_key, error_detail_content_type, error_detail_size_bytes, completed_at)
        VALUES ('legacy-import-run', 'legacy-imported', 'imported', '{"wine":{"wineryName":"RIKARD"},"bottle":{}}',
          '{"wineVintageCandidates":[{"id":"known"}]}', '{"bottleIds":["bottle-known"],"wineVintageId":"known"}',
          'legacy-extractor', 'legacy-model', 'legacy-prompt', 'legacy-schema', 2,
          'legacy/extraction.json', 'application/json', 2345, NULL, NULL, NULL, '2026-09-01T00:00:00Z'),
          ('legacy-review-run', 'legacy-review', 'needs_review', '{"wine":{"wineryName":"RIKARD"},"bottle":{}}', NULL, NULL,
          'legacy-extractor', 'legacy-model', 'legacy-prompt', 'legacy-schema', 1,
          'legacy/review-extraction.json', 'application/json', 3456,
          'legacy/review-error.json', 'application/json', 678, '2026-09-02T00:00:00Z');
      INSERT INTO label_extractions (id, bottle_id, wine_vintage_id, capture_id, capture_run_id, extracted_fields_json)
        VALUES ('evidence', 'bottle-known', 'known', 'legacy-imported', 'legacy-import-run', '{"label":"RIKARD 2022 SHIRAZ"}');`,
    retainedRows: retainedCellarRows(),
    expectedRows: retainedCellarRows(
      migrated ? "" : `, ${removal} AS removal_json`,
      Object.hasOwn(base, "20261229101053_cellar_command_receipts/migration.sql")
        ? ""
        : ", NULL AS receipt_json",
    ),
  };
}

function retainedCellarRows(extraBottleColumns = "", extraOperationColumns = "") {
  return `SELECT * FROM users ORDER BY id;
      SELECT * FROM sites ORDER BY id;
      SELECT * FROM site_memberships ORDER BY site_id, user_id;
      SELECT * FROM cellar_locations ORDER BY site_id, id;
      SELECT * FROM cellar_beverages ORDER BY site_id, id;
      SELECT *${extraBottleColumns} FROM cellar_bottles ORDER BY site_id, id;
      SELECT * FROM cellar_annotations ORDER BY site_id, id;
      SELECT * FROM cellar_annotation_targets ORDER BY site_id, annotation_id, ordinal;
      SELECT * FROM cellar_evidence ORDER BY site_id, id;
      SELECT *${extraOperationColumns} FROM cellar_operations ORDER BY site_id, id;
      SELECT * FROM wineries ORDER BY id;
      SELECT * FROM wine_vintages ORDER BY id;
      SELECT * FROM bottles ORDER BY id;
      SELECT * FROM wine_constituents ORDER BY wine_vintage_id;
      SELECT * FROM storage_locations ORDER BY id;
      SELECT * FROM label_extractions ORDER BY id;
      SELECT * FROM image_assets ORDER BY id;
      SELECT * FROM bottle_capture_images ORDER BY capture_id, sort_order;
      SELECT * FROM bottle_capture_runs ORDER BY id;
      SELECT * FROM bottle_captures ORDER BY id;`;
}

void it("rejects removed, renamed, and edited accepted migrations", () => {
  const base = { "0000.sql": "CREATE TABLE sites (id TEXT);" };
  for (const candidate of [{}, { "renamed.sql": base["0000.sql"] }, { "0000.sql": "SELECT 1;" }]) {
    assert.throws(() => {
      preserveHistory(base, candidate);
    }, /Previously accepted migration/u);
  }
});

void it("accepts independent additions arriving in a different order than fresh replay", () => {
  const base = {
    "0000.sql": "CREATE TABLE sites (id TEXT PRIMARY KEY NOT NULL);",
    "20260101000003_b/migration.sql": "ALTER TABLE sites ADD b text;",
  };
  verifyUpgrade(base, {
    ...base,
    "20260101000002_a/migration.sql": "ALTER TABLE sites ADD a text;",
  });
});

void it("rejects the generated-chain conflict missed by RC4's snapshot checker", () => {
  const base = {
    "0000.sql": "CREATE TABLE sites (id TEXT PRIMARY KEY NOT NULL);",
    "20260101000003_b/migration.sql": "ALTER TABLE sites ADD flag text;",
  };
  verifyUpgrade(
    base,
    {
      ...base,
      "20260101000001_a1/migration.sql": "ALTER TABLE sites ADD flag text;",
      "20260101000002_a2/migration.sql": "ALTER TABLE sites DROP COLUMN flag;",
    },
    { expectedFailure: /duplicate column name: flag/u },
  );
});

const referencedSite = {
  "0000.sql": `CREATE TABLE sites (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL);
    CREATE TABLE memberships (site_id TEXT NOT NULL REFERENCES sites(id));`,
};
const siteFixture = {
  seed: "INSERT INTO sites VALUES ('site', 'Home'); INSERT INTO memberships VALUES ('site');",
  retainedRows: "SELECT * FROM sites ORDER BY id; SELECT * FROM memberships ORDER BY site_id;",
};
function rebuildSite(idExpression: string) {
  return `PRAGMA defer_foreign_keys=ON;
    CREATE TABLE __new_sites (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL DEFAULT 'Home');
    INSERT INTO __new_sites SELECT ${idExpression}, name FROM sites;
    DROP TABLE sites;
    ALTER TABLE __new_sites RENAME TO sites;
    CREATE TABLE __sites_default_fk_guard (violations INTEGER CHECK (violations = 0));
    INSERT INTO __sites_default_fk_guard SELECT count(*) FROM pragma_foreign_key_check;
    DROP TABLE __sites_default_fk_guard;
    PRAGMA defer_foreign_keys=OFF;`;
}

void it("preserves referenced rows during a D1 rebuild with explicit FK validation", () => {
  verifyUpgrade(
    referencedSite,
    {
      ...referencedSite,
      "20260101000001_rebuild/migration.sql": rebuildSite("id"),
    },
    siteFixture,
  );
});

void it("fails a corrupt rebuild inside D1 rather than committing dangling references", () => {
  verifyUpgrade(
    referencedSite,
    {
      ...referencedSite,
      "20260101000001_rebuild/migration.sql": rebuildSite("id || '-corrupted'"),
    },
    { ...siteFixture, expectedFailure: /CHECK constraint failed/u },
  );
});
