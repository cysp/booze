# Deployment and data recovery

## Catalogue client cutover

Deploy the shared catalogue operations and stored-ID contract together in #212. The intermediate #211 Worker can return a stored ID to a client that expects the old hashed ID and record inconsistent public IDs in the audit log. Use the deployed #210 Worker if the coordinated cutover needs to be postponed.

When the release switches to stored catalogue IDs, finish or save open edits before deployment. Reload the catalogue in each open browser tab after the release. In an existing MCP conversation, call `cellar.list_sites` and the relevant wine, bottle, or storage-location list/search tool again. Use the newly returned IDs for subsequent detail and write calls. Copy IDs exactly, including any surrounding spaces. An older hashed ID cannot identify the stored record after this cutover.

Repeat the browser refresh when the paged catalogue reads deploy. Verify the new browser can open a detail and fetch a subsequent page. For MCP, verify a newly listed ID opens the expected detail before making a change.

## Configuration

The GitHub `production` environment supplies `VITE_CLERK_PUBLISHABLE_KEY` as a variable and `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` as secrets. The publishable key is compiled into browser assets; setting only a Worker runtime key cannot configure the browser.

Worker secrets include `CLERK_SECRET_KEY` and, for photo extraction, `CF_AIG_TOKEN`. Configure them through Cloudflare outside source control. Non-secret bindings and `CLERK_OAUTH_ISSUER` live in `apps/web/wrangler.jsonc`. The Worker fails closed for MCP OAuth metadata when the issuer is absent or blank.

Local Worker secrets belong in `apps/web/.dev.vars`; browser build variables belong in `apps/web/.env.local`. Both are ignored. See [Cloudflare's environment-variable guidance](https://developers.cloudflare.com/workers/local-development/environment-variables/).

### Client bundle checks

CI builds without a browser key and with a public test key. Deployment builds with the production key. Each build checks that the entry HTML references JavaScript and CSS and that the referenced scripts, module preloads and stylesheets exist. Missing assets fail the build. The [bundle check](../apps/web/scripts/check-client-bundle.mjs) reports sizes in the build log and GitHub Actions job summary for review.

Use the entry and preload sizes to spot changes in startup code. Total JavaScript includes lazy chunks that a visitor may never request. Neither measure captures the entire sign-in or inventory path. Gzip sizes allow comparisons across builds but do not measure CDN transfers, cache hits or time to usable content.

When a change affects loading, compare the base and proposed production builds in fresh browser contexts. Record first-party assets requested before the external Clerk client loads and on a cold visit to a populated inventory. State which authentication flow and assets each measurement covers. Investigate unexpected changes before merging. [Sign-in and inventory measurements](https://github.com/cysp/booze/pull/242)

## Release sequence

`deploy.yml` queues successful push builds of `main` for release one at a time. Each job checks out its tested commit, checks browser authentication configuration, and builds the Worker and browser assets. Immediately before applying D1 migrations, it reads the tip of `main`. A superseded commit skips migration, Worker deployment, and the `/healthz` probe. If the newest commit fails CI, production stays on its last release.

Once a commit passes this check, a later push lets its migration, deployment, and probe finish before another release starts. A failed ledger check or migration stops deployment, and a failed deployment stops the probe.

The health route confirms that the Worker responds; it does not verify Clerk sign-in, D1 schema, R2 access, or model extraction. Verify sign-in and a catalogue read after deployment. Use a dedicated test site for any write smoke test.

The wine identity migration has additional release and rollback constraints. Complete the [wine identity release checklist](wine-identity-release.md) before merging it. CI success alone does not satisfy those checks.

### Receipt corrections

After the first correction, use a Worker that understands voided stock and correction receipts. An older Worker can expose voids in historical totals and permit edits. Preserve the receipt and audit rows and fix forward. No schema migration or backfill is required.

### Addition receipts and capture uploads

Deploy the shared-image writer from #222 before applying the capture upload migrations in #210. Until the first write with #210, that writer can serve the migrated schema. From the first write, keep #210 as the earliest Worker rollback target. Earlier Workers cannot replay addition receipts or drain multipart cleanup records. If #210 itself needs repair after that point, deploy a forward fix that preserves the receipts, upload manifests and cleanup queue.

## Maintenance window

Use the [maintenance gate](../apps/web/worker/maintenance.ts) only for an approved outage. Verify the running version and bound private `IMAGE_BUCKET` on every serving Worker first. Confirm the reserved key `maintenance/closed` is absent before normal service. Each request other than liveness, each scheduled invocation and each fresh capture step consults R2 directly. Budget one metadata read per check. A failed check stops work. There is no public override.

1. Stop competing releases. Let uploads and capture jobs settle, including instances started before the gate existed. Record queued, extracting and failed jobs, active instances, multipart uploads, unlinked completed objects and pending deletions. Arrange explicit recovery for anything outstanding.
2. Create an empty object at `maintenance/closed` through authenticated storage administration. Confirm the write succeeded and read it back through the binding. Require HTTP 503 on authenticated browser and MCP requests at every hostname. Only `/healthz` and `/api/healthz` should continue to report Worker liveness. Cached assets do not prove access.
3. Drain previously admitted work including scheduled and background jobs. [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/) cannot cancel a request already in flight. Reconcile job states, D1 writes, uploads and R2 changes. Abort on unexplained activity or an uncertain marker write. Take the paired backup only after confirming quiescence.
4. Preserve the marker across replacement and restore. Before exposing a restored bucket, create and verify the marker there too. Keep both hostnames closed, verify new bindings and repeat the denied requests. Use an isolated copy for write checks.
5. After release approval and reconciliation, remove only the marker and verify absence and authorised access. Scheduled work becomes eligible immediately. The capture reconciler checks queued and stale extracting owners. Inspect exhausted jobs and deliberately retry failed captures from retained originals. Recover interrupted uploads with the same receipt and files per [recovery preparation](#recovery-preparation). Do not treat a 503 or lost reply as proof that a previous write failed.

## D1 migration lineage

Migrations `0000` through `0008` establish the original lineage. A comment-only v1 baseline follows them; subsequent generated migrations use timestamped folders. Keep every existing SQL file unchanged and in order. Schema changes append a new migration; do not replace history with a generated initial migration, rename old files, or hide mismatches with `IF NOT EXISTS`.

Drizzle Kit exports the current TypeScript schema as SQL DDL for inspection and database management:

```sh
pnpm --filter @chikachow/booze-db exec drizzle-kit export
```

Export describes the desired schema; it does not export stored data or apply a database change. Wrangler applies the checked-in SQL migrations and tracks their application. See the [Drizzle export documentation](https://orm.drizzle.team/docs/drizzle-kit-export).

`pnpm --filter @chikachow/booze-db test` compares that export with a fresh SQLite database built from every checked-in SQL migration. It checks tables, columns, keys, indexes, and table options while allowing column order and foreign-key numbering to differ. The database tests also validate the snapshot graph and no-change generation. `pnpm check` additionally tests upgrade from the accepted target history on populated local D1. These checks do not read production. See [migration authoring, concurrent edits, and D1 rebuilds](drizzle-migrations.md).

The [deployment gate](../apps/web/scripts/apply-d1-migrations.ts) reads the production ledger before any migration write. It requires the original SQL through the upload manifests to match the deployed baseline and the retained ledger IDs to form a continuous sequence ending at the SQLite sequence value. CI checks all previously accepted SQL against the PR target and again against the previous main tip on push. The first retained ID can be greater than one. Each subsequent batch must match the pending files of a revision on the first-parent path to the tested commit. Intermediate commits with SQL that changed before the PR landed cannot explain a batch. This allows superseded pushes and independent additions whose filenames sort before an earlier release. CI checks that filename order agrees with Wrangler on fresh local D1.

With no pending files the gate skips application. Otherwise it runs Wrangler once, then requires all original ledger rows to remain unchanged and all pending names to have been appended in order. The gate assumes a single deployment writer. If a release stops partway through a batch, inspect the ledger, schema and migration effects before resuming. A partial batch that matches no complete revision requires manual reconciliation. The ledger alone cannot distinguish a restored older database from one awaiting a release, prove the original SQL contents or establish that a backup is usable.

Before a release that adds a migration, read the **applied ledger** and compare it with the accepted deployed history and the proposed release's checked-in filenames:

```sh
pnpm --filter @chikachow/booze-web exec wrangler d1 execute booze --remote --command 'SELECT id, name, applied_at FROM d1_migrations ORDER BY id' --json
git ls-tree -r --name-only HEAD -- packages/db/migrations
pnpm --filter @chikachow/booze-web exec wrangler d1 migrations list booze --remote
```

Compare only `.sql` paths, relative to `packages/db/migrations/`, with the ledger names. Every applied name must be accounted for; missing accepted migrations, unknown names, or an unexplained order are stop conditions. The only unapplied files should be the reviewed release additions. `migrations list` lists pending files; it does **not** expose unknown applied entries and is not a lineage check by itself. The ledger contains no SQL checksums: also verify immutable SQL against the recorded deployed source revision and inspect the exported schema. [Cloudflare migration tracking](https://developers.cloudflare.com/d1/reference/migrations/).

Reconcile any disagreement against the deployed lineage before applying anything. Do not insert ledger records to make the check pass. Migration `0008` adds the durable R2 deletion queue; earlier migrations established the catalogue, captures, reviews, awards, and audit log.

Migration `0003` historically removed inline OCR evidence columns. Do not apply it to an old database that still holds that evidence without first exporting and retaining it. This audit preserves the checked-in lineage; it does not reverse historical evidence removal.

## Recovery preparation

Keep a D1 export and its recovery bookmark in a private backup directory outside the repository before a data-changing release. These commands read the remote database; choose an output filename that does not overwrite an existing backup:

```sh
pnpm --filter @chikachow/booze-web exec wrangler d1 time-travel info booze --json
pnpm --filter @chikachow/booze-web exec wrangler d1 export booze --remote --output /absolute/private/backup/booze-before-release.sql
```

D1 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) has a retention window determined by the account plan. An [SQL export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) provides a separate portable snapshot. Neither includes R2 image bytes.

Preserve original images independently when preparing a full recovery point. A D1 rollback alone cannot restore an object already deleted from R2, and restoring an old deletion queue can reintroduce pending deletions. Pause capture processing and cleanup before a coordinated recovery; restore D1 and R2 to a consistent point, inspect pending cleanup keys, then resume. Rehearse recovery against a separate database and bucket before using it on production.

### Run the isolated catalogue and photo recovery drill

The test suite runs this drill. To run it alone from a checkout with Node 24 and workspace dependencies installed, run `node apps/web/scripts/rehearse-recovery.ts`. The command creates a synthetic cellar and two temporary local D1 and R2 environments. It stages the export in SQLite, creates the schema first, and loads rows using bound parameters. It verifies oversized extraction text exactly, compares all application tables, sequences and the migration ledger, and reads the restored catalogue and original photos through the application routes. Its JSON report includes byte hashes, object metadata and results for a missing preview, a same-length substitution and a missing upload identity.

For a settled capture, the recovery set includes original images, stored thumbnails, and extraction and error artifacts from every retained run. Compare D1's recorded sizes, types and original-image hashes with source objects. Preserve the `captureWriteId` custom metadata on upload-owned originals. A live reference takes precedence over a legacy deletion-queue entry for the same key. Reconcile queued-only objects and unfinished uploads at the chosen recovery point before resuming cleanup.

For an interrupted upload, inventory the reserved keys in `capture_image_uploads` while all writers are stopped. A completed object can exist before D1 links it. Preserve and verify its bytes and upload identity. A multipart upload can also have parts but no complete object. Record that distinction at the source and verify it at the target. Stop if an expected object is missing, a claim conflicts with the stored bytes, or an unfinished key also appears in the deletion queue.

The drill retries the original operation with the original files in a fresh, isolated bucket. It checks that a completed original retains its version, the unfinished image receives a new key, and a second retry replays the same receipt. It then removes only matching source upload IDs from the target manifests and queue before exercising cleanup and checking every retained object again. This assumes the target has no source uploads or concurrent writers. Never clear handles this way on a bucket that can still complete those writes. An object backup cannot recover uncommitted parts. The drill needs the original files for retry and covers synthetic data at fixture scale.

### Test the export as a restore input

A completed export is not proof that D1 can import it unchanged. The wine identity release rehearsal on 2026-09-22 found two independent failures with the real export: inserts appeared before referenced tables existed, and large saved extraction text exceeded the SQL statement size accepted by local D1. Creating the schema first resolved only the first failure.

Keep the original export unchanged and checksummed. If an isolated import fails, prepare a separate restore copy for that snapshot:

1. Create all tables and required indexes before inserting rows; use deferred foreign-key checks while loading related tables. Preserve the applied migration ledger as data rather than recreating or guessing it.
2. Bound statement sizes without truncating values. The tested copy inserted rows and then appended large text in bounded updates addressed by the original row ID. It preserved SQL quoting, nulls, blobs, and autoincrement state. This method was validated for that snapshot; tables without row IDs, triggers, generated columns, or constraints on intermediate values require separate handling and another rehearsal.
3. Import into a fresh private local D1 persistence directory. Compare the restored schema and every application row with the original export, including IDs, relationships, full extraction text, and ledger values. Require an empty foreign-key check. Counts alone cannot detect changed values. Document any excluded platform metadata explicitly.
4. Keep this recovery test separate from the migration rehearsal. Apply the exact candidate migrations to another restored copy, verify only the intended transformations and ledger additions, and require a no-op second migration application.

The successful rehearsal used a snapshot-specific builder and comparator retained with the private backup. They are recovery artifacts, not general migration tooling. Keep their dependencies, input/output checksums, exact commands, tool versions, and comparison results with the backup so recovery does not depend on a temporary worktree. Do not copy production exports or extraction evidence into this repository.

Use the verified restore copy for subsequent local rehearsals, from the matching checkout with dependencies installed:

```sh
umask 077
BOOZE_RECOVERY_TEST=$(mktemp -d)
pnpm --filter @chikachow/booze-web exec wrangler d1 execute booze --local --persist-to "$BOOZE_RECOVERY_TEST" --file /absolute/private/backup/recovery/before-bounded.sql
pnpm --filter @chikachow/booze-web exec wrangler d1 execute booze --local --persist-to "$BOOZE_RECOVERY_TEST" --command 'PRAGMA foreign_key_check' --json
```

The commands above do not replace the full data/schema comparison. Never import a restore copy over an existing populated database. A local rehearsal does not itself authorize or prove a production restore: choose the recovery point, preserve later writes, and coordinate D1, R2, and the compatible Worker before any production recovery.

No production restore, migration, or object cleanup is part of the project audit. Existing metadata or photos lost before a fix require recovery from an available backup; code changes cannot reconstruct them reliably.
