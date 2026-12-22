# Deployment and data recovery

## Configuration

The GitHub `production` environment supplies `VITE_CLERK_PUBLISHABLE_KEY` as a variable and `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` as secrets. The publishable key is compiled into browser assets; setting only a Worker runtime key cannot configure the browser.

Worker secrets include `CLERK_SECRET_KEY` and, for photo extraction, `CF_AIG_TOKEN`. Configure them through Cloudflare outside source control. Non-secret bindings and `CLERK_OAUTH_ISSUER` live in `apps/web/wrangler.jsonc`. The Worker fails closed for MCP OAuth metadata when the issuer is absent or blank.

Keep local Worker secrets in the ignored `apps/web/.dev.vars`. Export the public key in the shell. Use the same Clerk application for the key, issuer and OAuth client. Enable the audience claim for the exact MCP URL and register the client callback.

### Package the replacement cellar

From `apps/web`, export `VITE_CLERK_PUBLISHABLE_KEY` in the shell for the intended Clerk application. This build does not read the browser key from `.env.local`. [CI](../.github/workflows/ci-build.yml) uses a public fixture key. Use Node 24 and the pinned workspace tools.

```sh
pnpm run build
pnpm exec wrangler deploy --dry-run --config dist/booze/wrangler.json
```

[Vite](../apps/web/vite.config.ts) builds the [Worker](../apps/web/worker/index.ts) and browser together from [one Wrangler configuration](../apps/web/wrangler.jsonc). Check the generated manifest in `dist/booze` and assets in `dist/client` together at the approved SHA. The [release job](../.github/workflows/deploy.yml) selects that manifest explicitly. It names live resources.

- Only `dist/client` contains public assets. Requests for `/api/*`, `/healthz`, `/mcp` and `/.well-known/*` reach the Worker ahead of browser navigation fallback.
- Check the exact owner’s Clerk subject and existing site ID against the frozen data. Supply `CELLAR_OWNER_SUBJECT` and `CELLAR_SITE_ID` as Worker secrets alongside `CLERK_SECRET_KEY` and `CF_AIG_TOKEN`. The manifest requires their names. The plugin may warn about missing local preview secrets. Leave them unset for packaging. The dry run cannot verify their deployed values.
- The package replaces the capture binding with `booze-cellar-readings` and adds the loader and rate limiter. Confirm the new Workflow name and rate namespace are available before release. Drain the old Workflow and inspect its remaining instances independently. An empty cron list requests a paused schedule. Verify the actual pause and follow the [switch checklist](cellar-implementation-plan.md#10-switch-once-and-retire-old-paths) before re-enabling it. Keep the eventual schedule in the serving configuration so a later deploy preserves it.

### Isolated candidate rehearsal

Run `pnpm run test:browser` in `apps/web`. The [loopback harness](../apps/web/scripts/cellar-move.ts) uses a private temporary database, bucket, fixture reader, SDK client and browser build without a Clerk key. It exercises the Worker with and without recognition, whole-cellar reads and guest isolation. No legacy server or Codex process is required. The release itself requires Clerk credentials. Test hosted changes only with separate authorisation and isolated bindings.

### Codex sign-in

Use the approved Clerk public PKCE client. For example, configure the following in Codex with the actual client ID and the hostname used for the grant.

```toml
[mcp_servers.cellar]
url = "https://booze.chikachow.org/mcp"
oauth.client_id = "public-client-id"
```

Run `codex mcp login cellar` with the registered callback. Verify that discovery and the token audience use that exact MCP URL. Never paste grant or callback URLs into shared logs. After the switch, rediscover the [three tools](cellar-mcp-design.md#three-mcp-tools). Reload old browser tabs. Resolve outstanding receipts before retrying. A new request ID can record another addition.

### Client bundle checks

CI builds with a public test key. Deployment builds with the production key. Each build checks that the entry HTML references JavaScript and CSS and that the referenced scripts, module preloads and stylesheets exist. Missing assets fail the build. The [bundle check](../apps/web/scripts/check-client-bundle.mjs) reports sizes in the build log and GitHub Actions job summary for review.

Use the entry and preload sizes to spot changes in startup code. Total JavaScript includes lazy chunks that a visitor may never request. Neither measure captures the entire sign-in or inventory path. Gzip sizes allow comparisons across builds but do not measure CDN transfers, cache hits or time to usable content.

When a change affects loading, compare the base and proposed production builds in fresh browser contexts. Record first-party assets requested before the external Clerk client loads and on a cold visit to a populated inventory. State which authentication flow and assets each measurement covers. Investigate unexpected changes before merging. [Sign-in and inventory measurements](https://github.com/cysp/booze/pull/242)

## Release sequence

**First cellar release only.** Merging this branch can replace the live writer. Follow the [switch checklist](cellar-implementation-plan.md#10-switch-once-and-retire-old-paths). Verify the separate maintenance prerequisite is live, freeze unrelated pushes and merges, and let existing CI and deployment jobs finish. After approval, closure, drain and backup verification, allow just the reviewed switch merge. Keep the freeze through supervised reopening. Do not rerun older deployments.

The job migrates and deploys while the marker stays in place and cron stays off. Verify the serving revision, bindings and closure on both hosts before [loading the converted cellar](#load-the-converted-cellar). The job never converts data or reopens the cellar. If a step fails or is skipped, stay closed and establish the actual state before resuming.

`deploy.yml` queues successful push builds of `main` for release one at a time. Each job checks out its tested commit, checks browser authentication configuration, and builds the Worker and browser assets. Immediately before applying D1 migrations, it reads the tip of `main`. A superseded commit skips migration, Worker deployment, and the `/healthz` probe. If the newest commit fails CI, production stays on its last release.

Once a commit passes this check, a later push lets its migration, deployment, and probe finish before another release starts. A failed ledger check or migration stops deployment, and a failed deployment stops the probe.

The health route confirms that the Worker responds. Verify sign-in and inventory during supervised reopening. Use isolated fixtures for synthetic writes.

## Maintenance window

Use the [maintenance gate](../apps/web/worker/maintenance.ts) only for an approved outage. Verify the running version and bound private `IMAGE_BUCKET` on every serving Worker first. Confirm the reserved key `maintenance/closed` is absent before normal service. Each request other than liveness, each scheduled invocation and each fresh capture step consults R2 directly. Budget one metadata read per check. A failed check stops work. There is no public override.

1. Stop competing releases. For the cellar switch, pause cron separately and keep it paused across deployments. Let uploads and capture jobs settle, including instances started before the gate existed. Record queued, extracting and failed jobs, active instances, multipart uploads, unlinked completed objects and pending deletions. Arrange explicit recovery for anything outstanding.
2. Create an empty object at `maintenance/closed` through authenticated storage administration. Confirm the write succeeded and read it back through the binding. Require HTTP 503 on authenticated browser and MCP requests at every hostname. Only `/healthz` and `/api/healthz` should continue to report Worker liveness. Cached assets do not prove access.
3. Drain previously admitted work including scheduled and background jobs. [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/) cannot cancel a request already in flight. Reconcile job states, D1 writes, uploads and R2 changes. Abort on unexplained activity or an uncertain marker write. Take the paired backup only after confirming quiescence.
4. Preserve the marker across replacement and restore. Before exposing a restored bucket, create and verify the marker there too. Keep both hostnames closed, verify new bindings and repeat the denied requests. Use an isolated copy for write checks.
5. After release approval and reconciliation, remove only the marker and verify absence and authorised access. Any enabled schedule becomes eligible immediately. For the cellar switch follow [supervised reopening](cellar-implementation-plan.md#10-switch-once-and-retire-old-paths) with the schedule disabled. Inspect expired lookups, incomplete uploads and pending reading launches before resuming scheduled work. A 503 or lost reply does not establish that a previous write failed.

### Load the converted cellar

Replace the Worker and browser in place. Retain the existing D1 and private R2 bindings. The [loader](../apps/web/scripts/cellar-transfer/load.ts) runs locally with explicitly supplied storage bindings. It has no network endpoint or default credentials. Use it only during the [approved switch](cellar-implementation-plan.md#10-switch-once-and-retire-old-paths).

1. Record the empty marker's R2 `version` when closing. Keep writers drained and cron paused throughout. Verify the [paired backup](#recovery-preparation) before migrating. After the [migration gate](#d1-migration-lineage) succeeds, verify the expected schema and ledger additions, unchanged legacy rows and an empty replacement namespace in both stores. Stop if the account, database, bucket, site or sole owner differs from the approved target.
2. Take a fresh post-migration D1 export. Keep it separate from the pre-migration backup. Materialise the same export twice in private SQLite files as `frozen` and `staged`, including ledger timestamps and sequences. Run [`convert(staged, owner, originals, photos)`](../apps/web/scripts/cellar-transfer/convert.ts) against verified backup originals and an empty local bucket. Preserve the completed files, metadata and checksums together. Repeating conversion can change timestamps.
3. Use the same `owner` (Clerk subject and site ID) and the verified destination bindings. Call `loadConverted(frozen, staged, photos, owner, { db: DB.withSession("first-primary"), bucket: IMAGE_BUCKET, markerVersion })`. It checks the staged conversion and compares the destination with both copies. Only missing originals under `sites/<site>/cellar/` and missing rows in the [seven replacement tables](../apps/web/scripts/cellar-transfer/source.ts) are written. Conditional puts precede parent-first inserts. The marker is checked before each put and D1 batch. It cannot prevent concurrent writes or make the two services atomic.
4. After interruption, confirm the same uninterrupted closure, quiescence and staging checksums. Reopen both saved SQLite files read-only. Reconnect to the same staged photos and verified destination bindings. Retry with a fresh primary session and the recorded marker version. The destination records progress. A changed marker, conflicting row or object, or missing original after SQL started requires investigation. Preserve unexpected writes. Never force a retry by taking a new marker version, clearing tables or overwriting objects.
5. Re-export the loaded D1 into a separate SQLite file. Run [`reconcile(frozen, loaded, owner, originals, IMAGE_BUCKET)`](../apps/web/scripts/cellar-transfer/verify.ts). Review exceptions and compare all legacy keys, bytes and metadata with the backup, including unreferenced files. Account for the marker and every added key. Keep the cellar closed until the remaining release checks pass.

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

Run `node apps/web/scripts/rehearse-recovery.ts` from the root. The [synthetic drill](../apps/web/scripts/rehearse-recovery.ts) starts with a settled source. It interrupts a load, loses a committed batch reply and reopens the same staging files with fresh bindings. It checks for conflicting rows and objects and verifies that a subsequent replay writes nothing. Reconcile the imported baseline before accepting new writes. The converter and its verifier are scoped to that baseline.

The drill then saves a photo-backed bottle through the shared writer. It exports D1 and media and restores them to fresh storage under immediate foreign-key constraints. It compares schema, rows, sequences, ledger, oversized text, files and metadata. It reads the linked photo and replays the original addition, requiring the same receipt and unchanged stock. This checks the replacement after normal use. It does not certify the live backup.

For a settled capture, the recovery set includes original images, stored thumbnails, and extraction and error artifacts from every retained run. Compare D1's recorded sizes, types and original-image hashes with source objects. Preserve the `captureWriteId` custom metadata on upload-owned originals. A live reference takes precedence over a legacy deletion-queue entry for the same key. Reconcile queued-only objects and unfinished uploads at the chosen recovery point before resuming cleanup.

For an interrupted upload, inventory the reserved keys in `capture_image_uploads` while all writers are stopped. A completed object can exist before D1 links it. Preserve and verify its bytes and upload identity. A multipart upload can also have parts but no complete object. Record that distinction at the source and verify it at the target. Stop if an expected object is missing, a claim conflicts with the stored bytes, or an unfinished key also appears in the deletion queue.

Finish outstanding legacy work before conversion. Stop for unresolved uploads or queued deletions. Do not clear handles, run old writers against the replacement or assume that object backups preserve unfinished parts. After reopening, close and drain again on any uncertainty. Preserve all later writes, reconcile the current database and media together and repair forward. Never restore the pre-switch backup over newer work.

### Test the export as a restore input

A completed export is not proof that D1 can import it unchanged. The wine identity release rehearsal on 2026-09-22 found two independent failures with the real export: inserts appeared before referenced tables existed, and large saved extraction text exceeded the SQL statement size accepted by local D1. Creating the schema first resolved only the first failure.

Keep the original export unchanged and checksummed. If an isolated import fails, prepare a separate restore copy for that snapshot:

1. Create all tables and required indexes first. Load referenced rows before dependants, including parent locations before children. Stop on unresolved cycles. A synthetic hosted D1 import failed despite `PRAGMA defer_foreign_keys=TRUE` and passed after reordering the same statements. The [local drill](../apps/web/scripts/rehearse-recovery.ts) now exercises immediate constraints. Preserve the applied ledger as data.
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
