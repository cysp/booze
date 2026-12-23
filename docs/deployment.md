# Deployment and data recovery

## Configuration

The GitHub `production` environment supplies `VITE_CLERK_PUBLISHABLE_KEY` as a variable and `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` as secrets. The build compiles the publishable key into browser assets.

Configure the four required Worker secrets listed below through Cloudflare outside source control. Non-secret bindings and `CLERK_OAUTH_ISSUER` live in `apps/web/wrangler.jsonc`. The Worker fails closed for MCP OAuth metadata when the issuer is absent or blank.

Keep local Worker secrets in the ignored `apps/web/.dev.vars`. Export the public key in the shell. Use the same Clerk application for the key, issuer and OAuth client. Enable the audience claim for the exact MCP URL and register the client callback.

### Build the Worker and browser

From `apps/web`, export `VITE_CLERK_PUBLISHABLE_KEY` in the shell for the intended Clerk application. This build does not read the browser key from `.env.local`. [CI](../.github/workflows/ci-build.yml) uses a public fixture key. Use Node 24 and the pinned workspace tools.

```sh
pnpm run build
pnpm exec wrangler deploy --dry-run --config dist/booze/wrangler.json
```

[Vite](../apps/web/vite.config.ts) builds the [Worker](../apps/web/worker/index.ts) and browser together from [one Wrangler configuration](../apps/web/wrangler.jsonc). Check the generated manifest in `dist/booze` and assets in `dist/client` together at the approved SHA. The [release job](../.github/workflows/deploy.yml) selects that manifest explicitly. It names live resources.

- Only `dist/client` contains public assets. Requests for `/api/*`, `/healthz`, `/mcp` and `/.well-known/*` reach the Worker ahead of browser navigation fallback.
- Keep the exact owner’s Clerk subject and existing site ID aligned with the sole owner in D1. Supply `CELLAR_OWNER_SUBJECT` and `CELLAR_SITE_ID` as Worker secrets alongside `CLERK_SECRET_KEY` and `CF_AIG_TOKEN`. The manifest requires their names. The plugin may warn about missing local preview secrets. Leave them unset for packaging. The dry run cannot verify their deployed values.
- Keep the private bucket, D1, Images, `booze-cellar-readings` Workflow, Worker Loader, rate limiter and [hourly schedule](#verify-scheduled-work) in the generated manifest. A later deployment reapplies the configured triggers.

### Isolated candidate rehearsal

Run `pnpm run test:browser` in `apps/web`. The [loopback harness](../apps/web/scripts/cellar-move.ts) uses a private temporary database, bucket, fixture reader, SDK client and browser build without a Clerk key. It exercises the Worker with and without recognition, whole-cellar reads and guest isolation. No legacy server or Codex process is required. The release itself requires Clerk credentials. Test hosted changes only with separate authorisation and isolated bindings.

### Codex sign-in

Use the existing Booze connection in ChatGPT. Its registered Clerk PKCE callback belongs to that connection. The browser and the connector sign in separately.

1. Connect or reconnect Booze in ChatGPT as the configured owner. Complete Clerk authorisation and refresh the connection. A new grant is needed after a change to the token audience. Use the exact registered MCP URL for discovery and audience.
2. Start a fresh Codex conversation if an old one still lists retired tools. Expect [`cellar.read`, `cellar.write` and `cellar.view_photo`](cellar-mcp-design.md#three-mcp-tools). Ask for a read-only stock count and compare the same status and revision in the browser.
3. If access fails, check the issuer, exact resource URL, scopes, owner and site membership. Keep credentials and callback URLs out of logs. A standalone CLI login needs its own registered callback.

Resolve any outstanding write against its receipt before retrying. A new request ID can record another addition.

### Client bundle checks

CI builds with a public test key. Deployment builds with the production key. Each build checks that the entry HTML references JavaScript and CSS and that the referenced scripts, module preloads and stylesheets exist. Missing assets fail the build. The [bundle check](../apps/web/scripts/check-client-bundle.mjs) reports sizes in the build log and GitHub Actions job summary for review.

Use the entry and preload sizes to spot changes in startup code. Total JavaScript includes lazy chunks that a visitor may never request. Neither measure captures the entire sign-in or inventory path. Gzip sizes allow comparisons across builds but do not measure CDN transfers, cache hits or time to usable content.

When a change affects loading, compare the base and proposed production builds in fresh browser contexts. Record first-party assets requested before the external Clerk client loads and on a cold visit to a populated inventory. State which authentication flow and assets each measurement covers. Investigate unexpected changes before merging. [Sign-in and inventory measurements](https://github.com/cysp/booze/pull/242)

## Release sequence

Routine releases use the existing D1 and R2 data in place. The [completed switch](cellar-implementation-plan.md#10-switch-once-and-retire-old-paths) is recorded separately. Never rerun the conversion or deploy a historical writer over the current cellar.

Before merging, review the diff and CI at the proposed commit. For data changes, verify [migration lineage](#d1-migration-lineage) and prepare a [recovery point](#recovery-preparation). Migrations run while the previous Worker can still serve traffic. Arrange [maintenance](#maintenance-window) when a change requires writers to stop or the old Worker cannot safely use the migrated schema.

`deploy.yml` queues successful push builds of `main` for release one at a time. Each job checks out its tested commit, checks browser authentication configuration, and builds the Worker and browser assets. Immediately before applying D1 migrations, it reads the tip of `main`. A superseded commit skips migration, Worker deployment, and the `/healthz` probe. If the newest commit fails CI, production stays on its last release.

Once a commit passes this check, a later push lets its migration, deployment, and probe finish before another release starts. A failed ledger check or migration stops deployment, and a failed deployment stops the probe.

Verify the job actually deployed the intended commit and check the serving version and traffic in Cloudflare. The job probes `https://booze.chikachow.workers.dev/healthz`. Check `https://booze.chikachow.org/healthz` too when routing changes. Liveness alone cannot verify owner access, data or scheduled work. Check affected behaviour with read-only requests and use isolated fixtures for synthetic writes.

### Verify scheduled work

Compare the [source](../apps/web/wrangler.jsonc), generated manifest and the live Worker’s Cron Triggers in Cloudflare. Expect one trigger, `9 * * * *` UTC, at minute nine of each hour. After a schedule change, check the next scheduled invocation for success and inspect outstanding work if it fails. A manual invocation can delete expired files.

Browser recognition starts immediately. The [scheduled handler](../apps/web/worker/index.ts) retries pending reading launches, finishes requested removals and cleans up abandoned uploads and temporary lookups older than 24 hours. Cleanup is batched. Published retained originals are excluded from expiry.

## Maintenance window

Use the [maintenance gate](../apps/web/worker/maintenance.ts) only for an approved outage. Verify the running version and bound private `IMAGE_BUCKET` on every serving Worker first. Confirm the reserved key `maintenance/closed` is absent before normal service. Each request other than liveness, each scheduled invocation and each new reading step consults R2 directly. Budget one metadata read per check. A failed check stops work. There is no public override.

1. Stop competing releases, owner sessions and automations. Let uploads and [reading jobs](../apps/web/worker/cellar-reading-workflow.ts) settle. Record active instances, pending launches, multipart uploads, unlinked completed objects and pending removals. If a separate schedule pause is needed, verify the live triggers after every deployment.
2. Create an empty object at `maintenance/closed` through authenticated storage administration. Confirm the write succeeded and read it back through the binding. Require HTTP 503 on authenticated browser and MCP requests at every hostname. Use `/healthz` on both hosts for liveness while closed. Cached assets do not prove access.
3. Drain previously admitted work including scheduled and background jobs. [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/) cannot cancel a request already in flight. Reconcile job states, D1 writes, uploads and R2 changes. Abort on unexplained activity or an uncertain marker write. Take the paired backup only after confirming quiescence.
4. Preserve the marker across replacement and restore. Before exposing a restored bucket, create and verify the marker there too. Keep both hostnames closed, verify new bindings and repeat the denied requests. Use an isolated copy for write checks.
5. Inspect expired lookups, incomplete uploads, removals and pending reading launches. After reconciliation and owner approval, remove only the marker, verify absence and confirm owner access. Writes and any enabled schedule become eligible immediately. Restore and verify the hourly trigger if paused. A 503 or lost reply does not establish that a previous write failed.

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

## Owner export

For a portable archive, use a private, settled offline copy of the current database and its matching bucket. On a dedicated SQLite connection, call [`exportOwner(db, owner, bucket, directory)`](../apps/web/scripts/cellar-transfer/export.ts) with the configured `siteId` and Clerk `subject`. The connection becomes read-only. Use a new owner-only directory outside Git. The [integration tests](../apps/web/worker/cellar-transfer.test.ts) show the API with synthetic data.

The `booze-owner-v1` directory contains `cellar.json`, `originals/` and a final `manifest.json`. Verify it with [`readExport(directory)`](../apps/web/scripts/cellar-transfer/format.ts). Keep the entire directory private. It contains purchases, operation details, recognition provenance and historical records. Unassigned originals use `unassigned-` followed by the SHA-256 of the legacy asset ID. Treat imported wording as evidence only. A failed export can leave partial files. Resolve the cause before exporting again to a fresh directory.

Use the paired D1 and R2 backup below for recovery. The portable archive omits sign-in subjects, retry state, multipart handles and provider diagnostics.

## Recovery preparation

Before a data-changing release, keep a D1 export, its recovery bookmark and the matching R2 objects and metadata in a new private backup directory outside Git. Save the bookmark returned by the first command with the export. Both commands read the remote database.

```sh
pnpm --filter @chikachow/booze-web exec wrangler d1 time-travel info booze --json
pnpm --filter @chikachow/booze-web exec wrangler d1 export booze --remote --output /absolute/private/backup/booze-before-release.sql
```

D1 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) has a retention window determined by the account plan. An [SQL export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) provides a separate portable snapshot. Neither includes R2 image bytes.

### Recover after later writes

1. Close and drain under the [maintenance procedure](#maintenance-window). Preserve the current database, ledger, bookmark and bucket inventory before any repair. Investigate every uncertain write using the request, operation, revision, resulting rows and linked originals. Check uploads, readings and removals separately because they can change without advancing stock revision.
2. Prefer repairing the current state. Never rewind past a newer write. A pre-switch backup cannot recover subsequent activity. If restoration is necessary, assemble a consistent D1 and R2 pair in isolation, account for all subsequent changes and respect deliberate removals. Stay closed if any outcome is unresolved.
3. Preserve object keys, bytes, content types and custom metadata including `captureWriteId`. Compare retained originals under `sites/<siteId>/cellar/<photoId>` with `cellar_evidence` and the backup digests. Keep historical originals, thumbnails and extraction artifacts too. An interrupted multipart upload can have parts without a completed object, or a completed object before the D1 acknowledgement. Check upload handles and pending removals against storage before resuming cleanup.
4. Verify the [restore input](#test-the-export-as-a-restore-input), current stock, history, retry receipts and media links against the preserved state. Exercise replay only in isolation. Keep the restored service closed until an approved recovery and supervised reopening.

### Run the isolated catalogue and photo recovery drill

Run `node apps/web/scripts/rehearse-recovery.ts` from the root. The [synthetic drill](../apps/web/scripts/rehearse-recovery.ts) saves a photo-backed bottle through the browser writer, exports local D1 and copies the original with its metadata. It restores to empty local D1 and R2 under immediate foreign-key constraints. It compares schema, rows, sequences, ledger, oversized text, photo bytes and metadata. It reads the linked photo and replays the addition, requiring the same receipt and an unchanged database. This exercises local recovery after normal use. A live backup requires its own verification.

### Test the export as a restore input

Keep the original export unchanged and checksummed. Test a separate copy in empty local storage. Actual exports have contained child rows before their parents and extraction text too large for a single SQL statement.

1. Create tables and indexes first. Load parent rows before dependants, including legacy locations. Stop on unresolved cycles. A hosted synthetic import failed with deferred foreign keys and passed after reordering. The [local drill](../apps/web/scripts/rehearse-recovery.ts) uses immediate constraints.
2. Preserve oversized values, quoting, nulls, blobs, ledger and autoincrement state. The local drill uses bound parameters. For SQL file imports, a previous recovery used bounded updates to append text by row ID. Check intermediate constraints, triggers and row identity before using that approach.
3. Compare the restored schema and every application row with the original export. Require an empty foreign-key check. Record any excluded platform metadata. If a migration is planned, apply it to another restored copy, verify only the intended changes and require a no-op second application.
4. Keep snapshot-specific scripts, tool versions, commands, checksums and results with the private backup. Never import over a populated database or commit private evidence to this repository.
