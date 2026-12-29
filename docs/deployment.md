# Deployment and data recovery

## Configuration

A push to `main` can trigger [deployment](#routine-releases). The [Clerk migration checklist](clerk-migration.md) applies only to the supervised initial switch to production Clerk.

Set two variables in the GitHub `production` environment. Keep `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` as GitHub secrets and the four Worker secrets below in Cloudflare.

- `VITE_CLERK_PUBLISHABLE_KEY` must be the live key for `clerk.booze.chikachow.org`. The [build](../apps/web/scripts/clerk-config.ts) supplies the same key to the browser and Worker and derives `CLERK_OAUTH_ISSUER` from it. Check the assigned Clerk hostname against this assumption before proceeding.
- `CLERK_OAUTH_CLIENT_IDS` is a comma-separated list of exact, case-sensitive registered client IDs. Only the Worker gets this list. Adding or removing an ID takes a deployment. Keep the OAuth registrations, issuer and Worker secret key on the same instance.

### Nonproduction environments

Keep the Booze Clerk Development instance for interactive local sign-in. The [Worker](../apps/web/worker/api/auth.ts) accepts its matching `pk_test_` and `sk_test_` keys only on `localhost` and `127.0.0.1`. Use Development client IDs, a local owner mapping and isolated local storage. Keep local secrets in the ignored `apps/web/.dev.vars`. The keyless loopback harness simulates users, and CI builds use fixture credentials.

There is no hosted staging or preview target. The release manifest names production resources. If hosted staging becomes necessary, follow [Clerk’s staging guidance](https://clerk.com/docs/guides/development/managing-environments) with a separate application and domain. Review the host and issuer checks and isolate the Worker, data, jobs, secrets and OAuth registrations before deploying.

### Build the Worker and browser

From `apps/web`, export both variables in the shell for the intended Clerk application. This build does not read the browser key from `.env.local`. [CI](../.github/workflows/ci-build.yml) uses a public fixture key and synthetic client IDs. Use Node 24 and the pinned workspace tools.

```sh
pnpm run build
pnpm exec cf deploy --prebuilt --no-provision --dry-run
```

[Vite](../apps/web/vite.config.ts) builds the [Worker](../apps/web/worker/index.ts) and browser together from [one Cloudflare configuration](../apps/web/cloudflare.config.ts). Check `worker.config.json`, `bundle/` and `assets/` together in `.cloudflare/output/v1/workers/default/` at the approved SHA. The [release job](../.github/workflows/deploy.yml) deploys that prebuilt output with automatic provisioning disabled. It names live resources.

- Only the generated `assets/` directory contains public assets. Requests for `/api/*`, `/healthz`, `/mcp` and `/.well-known/*` reach the Worker ahead of browser navigation fallback.
- Keep the exact owner’s Clerk subject and existing site ID aligned with the sole owner in D1. Supply `CELLAR_OWNER_SUBJECT` and `CELLAR_SITE_ID` as Worker secrets alongside `CLERK_SECRET_KEY` and `CF_AIG_TOKEN`. The manifest requires their names. The plugin may warn about missing local preview secrets. Leave them unset for packaging. The dry run cannot verify their deployed values.
- Keep the private bucket, D1, Images, `booze-cellar-readings` Workflow, Worker Loader, rate limiter and [hourly schedule](#verify-scheduled-work) in the generated manifest. A later deployment reapplies the configured triggers.

### Isolated candidate rehearsal

Run `pnpm run test:browser` in `apps/web`. The [loopback harness](../apps/web/scripts/cellar-move.ts) uses a private temporary database, bucket, fixture reader, SDK client and browser build without a Clerk key. It exercises the Worker with and without recognition, whole-cellar reads and guest isolation. No legacy server or Codex process is required. The release itself requires Clerk credentials. Test hosted changes only with separate authorisation and isolated bindings.

Refresh MCP discovery in each client without executing a live write. Expect [eleven tools](cellar-mcp-design.md#mcp-tools) in writable mode with a reader. Check that `cellar.import_photos` declares `photos` via `openai/fileParams` and defaults to temporary Find. Retention uses `cellar.keep_photos`. Only `cellar.read` accepts code. Check all six command inputs at default client settings, including `withinBottleIds`, regions, purchase prices and drinking windows. Confirm the general writer is gone and `cellar.recognise` is absent without a reader. Check the [native import procedure](guided-intake.md#direct-transfer-from-codex) against the connected instructions. Use the picker when native references are unavailable. Disclose the recognition provider before requesting a reading.

### Physical phone trial

Use an isolated owner, disposable D1 and R2, the candidate browser and a fixture reader. Use a harmless test label. The local automated harness accepts loopback requests only. Keep its simulated sign-in off the network.

1. In Safari on the phone, increase text size. Open **Add bottles**, tap **Read label** and cancel. Verify the draft stays unchanged. Try the camera and the file picker, including the phone’s usual image format.
2. During upload enter a quantity and location. Background Safari and return. Confirm the selection, quantity and location remain intact, then check the label result. Record elapsed time from selection to feedback and from receipt to the displayed decision.
3. With the page already open, go offline and select a photo. Reconnect, reload and retry. Confirm the original survived. Edit the quantity and reload the same tab. Confirm the edits survive and stock is unchanged. Open the photo in another tab and check that the quantity stays private to the first tab.
4. Complete the synthetic six-pack once. Compare the six recorded IDs with the isolated database and confirm the retry produced no duplicate. Remove the disposable data after verification.

For automated coverage on a Mac with the matching Playwright WebKit installed, run `node scripts/cellar-move.ts --browser --webkit` from `apps/web`. Repeat with `--without-reader`. These runs exercise mobile layout and offline storage. Native camera and picker checks require the phone.

### Codex sign-in

Use `https://booze.chikachow.org/mcp` for both the endpoint and OAuth resource. Browser and MCP sessions are independent. Use a fresh owner grant after changing the issuer, registration or audience. Only direct owner sessions and grants are accepted. In normal service every approved client can read private records, write, import and view original photos. During [read-only verification](#read-only-verification) only read and photo viewing tools are registered. Revoking renewal can leave a JWT usable until expiry. For a compromised client, also remove its ID from the Worker list and redeploy. The build requires at least one approved ID. If none are safe, close under [maintenance](#maintenance-window) until a replacement registration is verified.

In ChatGPT, verify the registered callback for the actual Booze connection and reconnect with its assigned client ID. For standalone Codex, configure the registered ID and fixed loopback port in the active config. The following example uses port 8765. Register the exact redirect URI the client generates for that port. Check the CLI and desktop separately and avoid concurrent logins on the same port.

```toml
[mcp_servers.booze]
url = "https://booze.chikachow.org/mcp"
scopes = ["openid", "offline_access"]
oauth.client_id = "<registered Codex client ID>"
oauth.callback_port = 8765
```

Let Codex discover the resource from Booze. Setting `oauth_resource` as well [duplicated the resource parameter in both tested builds](clerk-integration-research.md#codex-registration-check). Before consent, check for a single `resource=https://booze.chikachow.org/mcp` and the registered callback.

Use `codex mcp login booze` for CLI sign-in. Complete hosted consent in each client. After changing [MCP guidance](cellar-mcp-design.md#booze-cellar-guidance), refresh Booze Cellar’s tools in ChatGPT and start a fresh Codex session. Expect [the configured tools](cellar-mcp-design.md#mcp-tools) in a fresh conversation. Compare a read-only stock count and revision with the browser. Resolve outstanding writes against receipts before retrying. A new request ID can record another addition.

When checking [protocol negotiation](cellar-mcp-design.md#cloudflare-implementation), use a fresh client and a read-only call. A successful `server/discover` should need no subsequent `initialize`. A rejected probe followed by a successful legacy handshake can hide a regression. A client that starts with `initialize` can continue to use the legacy protocol. Compare method, version, status and timing without logging arguments or credentials.

For failures check issuer, audience, client ID, owner and sole site membership. Cross-origin browser MCP requests are denied. Keep credentials, codes and callback query strings out of logs.

### Client bundle checks

CI builds with a public test key. Deployment builds with the production key. Each build checks that the entry HTML references JavaScript and CSS and that the referenced scripts, module preloads and stylesheets exist. Missing assets fail the build. The [bundle check](../apps/web/scripts/check-client-bundle.mjs) reports sizes in the build log and GitHub Actions job summary for review.

Use the entry and preload sizes to spot changes in startup code. Total JavaScript includes lazy chunks that a visitor may never request. Neither measure captures the entire sign-in or inventory path. Gzip sizes allow comparisons across builds but do not measure CDN transfers, cache hits or time to usable content.

When a change affects loading, compare the base and proposed production builds in fresh browser contexts. Record first-party assets requested before the external Clerk client loads and on a cold visit to a populated inventory. State which authentication flow and assets each measurement covers. Investigate unexpected changes before merging. [Sign-in and inventory measurements](https://github.com/cysp/booze/pull/242)

## Release sequence

Follow [routine releases](#routine-releases) and apply the following steps when switching from the general writer.

### Bottle command cutover

1. Before merging, stop intake and reconcile outstanding requests in each tab and conversation. Recover uncertain saves on the old contract using the exact original requests. A settled no-op may have no visible history. Preserve any unsent draft separately. Drain old writes and prepare a [recovery point](#recovery-preparation). Use the [maintenance window](#maintenance-window) to prevent concurrent writes during the switch.
2. The release adds nullable `receipt_json` to `cellar_operations`. Leave existing operations, fingerprints, capture claims, evidence and IDs intact. Check migration lineage, the serving version and traffic allocation. Verify the owner's stock, assignments, history and retained photos under read-only verification before reopening.
3. Reload the browser and refresh MCP discovery in both clients. Check [eleven tools](#isolated-candidate-rehearsal) with a reader. Exercise commands, request lookup and retries on isolated data. Restore only unsent intent after checking current facts. The browser can recover an exact settled legacy request. If no settlement is visible it keeps the request pending. Check the original request, stock and history in another tab and reconcile before any new submission. Never infer failure from an absent receipt.
4. If verification fails, keep writes closed and investigate. After new commands settle, an older writer cannot preserve their receipt and evidence semantics. Use a forward fix or the [recovery procedure](#recover-after-later-writes) that accounts for every intervening change.

### Historical six-journey cutover

Rehearse the SQL migration once on a disposable copy of the verified D1 restore from step 2, before merging. To shorten the outage, an authorised recent private backup can serve instead. In that case check intervening changes against the final recovery point, including media changes outside the inventory revision. Verify the ledger, owner, IDs, assignments and links. Compare departure facts against recorded transitions, including ambiguous cases left unknown. Resolve unexplained differences before merging.

Keep the paired D1 and R2 recovery point in either case. Verify the retained files against the manifest, digests, metadata and database links. This SQL migration leaves objects untouched, so a second bucket restoration adds no release evidence. Keep the [synthetic recovery drill](#run-the-isolated-catalogue-and-photo-recovery-drill) separate from private data. Use isolated checks for writes and recognition. Physical phone testing and a later scheduled run are follow-ups.

1. Stop intake and resolve pending saves, uploads, launches and removals. Settle [temporary media](#recovery-preparation) before closing because maintenance suspends cleanup. Preserve exact requests for uncertain outcomes. The new tab format leaves earlier drafts untouched and warns the owner. It cannot replay a previous version’s submission. Reconcile the original claim, operations and affected stock before repeating anything. An absent operation cannot exclude a settled no-op.
2. Close and drain under [maintenance](#maintenance-window) **before merging**. Take a [paired recovery point](#recovery-preparation) and check the migration ledger. Keep writers closed across migration, deployment and verification. An old writer can change status without maintaining `removal_json`. Older readers also assume complete effects.
3. Apply the effective-removal migration through the release job. Preserve legacy effects, operation order, request keys, claims, retained readings and files. Verify the serving commit and health. In [read-only verification](#read-only-verification), check owner access, current IDs, past departures, history, a known retained photo and scheduled configuration. Expect only read and photo viewing tools.
4. Refresh browser tabs. Reconcile before reopening, then check discovery of all six tools in a fresh client. Use isolated data for write checks.
5. Before any new durable change, revert only to a verified compatible application and data pair. After a save, Keep or any other durable change, close and drain again, preserve receipts and files, reconcile and [fix forward](#recover-after-later-writes).

### Routine releases

Routine releases use the existing D1 and R2 data in place. The [completed switch](cellar-implementation-plan.md#10-switch-once-and-retire-old-paths) is recorded separately. Never rerun the conversion or deploy a historical writer over the current cellar.

Before merging, review the diff and CI at the proposed commit. For data changes, verify [migration lineage](#d1-migration-lineage) and prepare a [recovery point](#recovery-preparation). Migrations run while the previous Worker can still serve traffic. Arrange [maintenance](#maintenance-window) when a change requires writers to stop or the old Worker cannot safely use the migrated schema.

`deploy.yml` queues successful push builds of `main` for release one at a time. Each job checks out its tested commit, checks browser authentication configuration, and builds the Worker and browser assets. Immediately before applying D1 migrations, it reads the tip of `main`. A superseded commit skips migration, Worker deployment, and the `/healthz` probe. If the newest commit fails CI, production stays on its last release.

Once a commit passes this check, a later push lets its migration, deployment, and probe finish before another release starts. A failed ledger check or migration stops deployment, and a failed deployment stops the probe.

Verify the job actually deployed the intended commit and check the serving version and traffic in Cloudflare. The job probes `https://booze.chikachow.org/healthz`. Liveness alone cannot verify owner access, data or scheduled work. Check affected behaviour with read-only requests and use isolated fixtures for synthetic writes.

### Verify scheduled work

Compare the [source](../apps/web/cloudflare.config.ts), generated manifest and the live Worker’s Cron Triggers in Cloudflare. Expect one trigger, `9 * * * *` UTC, at minute nine of each hour. After a schedule change, check the next scheduled invocation for success and inspect outstanding work if it fails. A manual invocation can delete expired files.

An authorised browser reading can start at publication. The [scheduled handler](../apps/web/worker/index.ts) retries pending reading launches, finishes requested removals and cleans up abandoned uploads and temporary lookups older than 24 hours. Cleanup is batched. Temporary selections expire about a day after the latest added photo. A new reading of already-kept photos gets a day from the first request, including retries. Kept originals and retained readings survive cleanup.

## Maintenance window

Use the [maintenance gate](../apps/web/worker/maintenance.ts) only for an approved outage. Verify the running version and bound private `IMAGE_BUCKET` on every serving Worker first. Confirm the reserved key `maintenance/closed` is absent before normal service. Each request other than liveness, each scheduled invocation and each new reading step consults R2 directly. Budget one metadata read per check. A failed check stops work. There is no public override.

1. Stop competing releases, owner sessions and automations. Let uploads and [reading jobs](../apps/web/worker/cellar-reading-workflow.ts) settle. Record active instances, pending launches, multipart uploads, unlinked completed objects and pending removals. If a separate schedule pause is needed, verify the live triggers after every deployment.
2. Write an empty object without custom metadata at `maintenance/closed` through authenticated storage administration. When leaving verification for full closure, overwrite this key in place. Confirm the write succeeded and read it back through the binding. Require HTTP 503 on authenticated browser and MCP requests at every hostname. Use `/healthz` on each serving host for liveness while closed. Cached assets do not prove access.
3. Drain previously admitted work including scheduled and background jobs. [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/) cannot cancel a request already in flight. Reconcile job states, D1 writes, uploads and R2 changes. Abort on unexplained activity or an uncertain marker write. Take the paired backup only after confirming quiescence.
4. Preserve the marker across replacement and restore. Before exposing a restored bucket, create and verify the marker there too. Keep all serving hostnames closed, verify new bindings and repeat the denied requests. Use an isolated copy for write checks.
5. For the [Clerk switch](clerk-migration.md), complete the required read-only checks below before proceeding. Inspect expired lookups, incomplete uploads, removals and pending reading launches. After reconciliation and owner approval, remove only the marker, verify absence and confirm owner access. Writes and any enabled schedule become eligible immediately. Restore and verify the hourly trigger if paused. A 503 or lost reply does not establish that a previous write failed.

### Read-only verification

Only after full closure, drain, backup and deployment checks, replace the zero-byte `maintenance/closed` object with a zero-byte object at the **same key** carrying R2 custom metadata `mode=verify`. Never delete between modes. Confirm the write completed and [read back the metadata](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) via the private binding. Require the exact value. Missing metadata, other values, nonempty objects and failed reads keep service closed. An absent object means open. Stop and reconcile any uncertain write before another transition.

This mode admits discovery and ordinary authenticated owner reads, including private data and photo bytes. Browser saves, uploads, recognition requests and source changes receive 503. The MCP server exposes only ordinary `cellar.read` and `cellar.view_photo`. Even cached write calls fail. Scheduled recovery returns without running. The [Workflow](../apps/web/worker/cellar-reading-workflow.ts) throws on blocked steps, including failure recording. [Retries can run out](https://developers.cloudflare.com/workflows/build/sleeping-and-retrying/). Reconcile the actual Workflow state against D1 after drain and before reopening. Already admitted work must have drained first. To abort, overwrite the key with the plain closure marker and repeat the denial checks. To reopen, finish step 5 above.

## D1 migration lineage

Migrations `0000` through `0008` establish the original lineage. A comment-only v1 baseline follows them; subsequent generated migrations use timestamped folders. Keep every existing SQL file unchanged and in order. Schema changes append a new migration; do not replace history with a generated initial migration, rename old files, or hide mismatches with `IF NOT EXISTS`.

Drizzle Kit exports the current TypeScript schema as SQL DDL for inspection and database management:

```sh
pnpm --filter @chikachow/booze-db exec drizzle-kit export
```

Export describes the desired schema; it does not export stored data or apply a database change. The pinned `cf` CLI applies the checked-in SQL migrations and tracks their application. See the [Drizzle export documentation](https://orm.drizzle.team/docs/drizzle-kit-export).

`pnpm --filter @chikachow/booze-db test` compares that export with a fresh SQLite database built from every checked-in SQL migration. It checks tables, columns, keys, indexes, and table options while allowing column order and foreign-key numbering to differ. The database tests also validate the snapshot graph and no-change generation. `pnpm check` additionally tests upgrade from the accepted target history on populated local D1. These checks do not read production. See [migration authoring, concurrent edits, and D1 rebuilds](drizzle-migrations.md).

The [deployment gate](../apps/web/scripts/apply-d1-migrations.ts) reads the production ledger before any migration write. It requires the original SQL through the upload manifests to match the deployed baseline and the retained ledger IDs to form a continuous sequence ending at the SQLite sequence value. CI checks all previously accepted SQL against the PR target and again against the previous main tip on push. The first retained ID can be greater than one. Each subsequent batch must match the pending files of a revision on the first-parent path to the tested commit. Intermediate commits with SQL that changed before the PR landed cannot explain a batch. This allows superseded pushes and independent additions whose filenames sort before an earlier release. CI checks that filename order agrees with `cf` on fresh local D1.

With no pending files the gate skips application. Otherwise it runs `cf d1 migrations apply` once, then requires all original ledger rows to remain unchanged and all pending names to have been appended in order. The gate assumes a single deployment writer. If a release stops partway through a batch, inspect the ledger, schema and migration effects before resuming. A partial batch that matches no complete revision requires manual reconciliation. The ledger alone cannot distinguish a restored older database from one awaiting a release, prove the original SQL contents or establish that a backup is usable.

Before a release that adds a migration, read the **applied ledger** and compare it with the accepted deployed history and the proposed release's checked-in filenames:

```sh
DB_ID=$(node --input-type=module -e 'import config from "./apps/web/cloudflare.config.ts"; console.log(config.worker.env.DB.id)')
pnpm --filter @chikachow/booze-web exec cf d1 raw "$DB_ID" --sql 'SELECT id, name, applied_at FROM d1_migrations ORDER BY id'
git ls-tree -r --name-only HEAD -- packages/db/migrations
pnpm --filter @chikachow/booze-web exec cf d1 migrations list "$DB_ID" --dir ../../packages/db/migrations --pattern '../../packages/db/migrations/**/*.sql'
```

Compare only `.sql` paths, relative to `packages/db/migrations/`, with the ledger names. Every applied name must be accounted for; missing accepted migrations, unknown names, or an unexplained order are stop conditions. The only unapplied files should be the reviewed release additions. `migrations list` lists pending files; it does **not** expose unknown applied entries and is not a lineage check by itself. The ledger contains no SQL checksums: also verify immutable SQL against the recorded deployed source revision and inspect the exported schema. [Cloudflare migration tracking](https://developers.cloudflare.com/d1/reference/migrations/).

Reconcile any disagreement against the deployed lineage before applying anything. Do not insert ledger records to make the check pass. Migration `0008` adds the durable R2 deletion queue; earlier migrations established the catalogue, captures, reviews, awards, and audit log.

Migration `0003` historically removed inline OCR evidence columns. Do not apply it to an old database that still holds that evidence without first exporting and retaining it. This audit preserves the checked-in lineage; it does not reverse historical evidence removal.

## Owner export

For a portable archive, use a private, settled offline copy of the current database and its matching bucket. On a dedicated SQLite connection, call [`exportOwner(db, owner, bucket, directory)`](../apps/web/scripts/cellar-transfer/export.ts) with the configured `siteId` and Clerk `subject`. The connection becomes read-only. Use a new owner-only directory outside Git. The [integration tests](../apps/web/worker/cellar-transfer.test.ts) show the API with synthetic data.

The `booze-owner-v2` archive contains `cellar.json`, `originals/` and a final `manifest.json`. Verify it with [`readExport(directory)`](../apps/web/scripts/cellar-transfer/format.ts). Keep the entire directory private. It contains purchases, operation details, recognition provenance and historical records. Unassigned originals use `unassigned-` followed by the SHA-256 of the legacy asset ID. Treat imported wording as evidence only. A failed export can leave partial files. Resolve the cause before exporting again to a fresh directory.

Use the paired D1 and R2 backup below for recovery. The portable archive omits sign-in subjects, retry state, multipart handles and provider diagnostics.

## Recovery preparation

Before freezing a permanent recovery copy, apply the [rehearsal’s unsettled-media check](../apps/web/scripts/rehearse-recovery.ts) to the source. A completed reading can still be temporary after every job has finished. Let temporary photos and unkept readings expire, or Keep the specific selection at the owner’s request. Resolve unfinished uploads, removals and reading launches. Recheck after the [maintenance drain](#maintenance-window). A direct database backup includes every row, even those excluded from the portable archive.

Before a data-changing release, keep a D1 export, its recovery bookmark and the matching R2 objects and metadata in a new private backup directory outside Git. From the repository root, capture the remote Time Travel bookmark while writes are frozen.

```sh
DB_ID=$(node --input-type=module -e 'import config from "./apps/web/cloudflare.config.ts"; console.log(config.worker.env.DB.id)')
pnpm --filter @chikachow/booze-web exec cf d1 time-travel get-bookmark "$DB_ID"
```

Save that bookmark alongside the export. Use the [D1 export API](https://developers.cloudflare.com/d1/best-practices/import-export-data/#export-an-existing-d1-database) for the same account and database. Start `POST /accounts/{account_id}/d1/database/{database_id}/export` with `{"output_format":"polling"}`. Continue using the returned polling bookmark as `current_bookmark` until complete. Stop on error. Download the SQL from the signed URL to the private directory without forwarding the API token. Keep the URL out of logs. Checksum the original file and [verify restoration](#test-the-export-as-a-restore-input) before proceeding.

D1 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) has a retention window determined by the account plan. An [SQL export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) provides a separate portable snapshot. Neither includes R2 image bytes.

### Recover after later writes

1. Close and drain under the [maintenance procedure](#maintenance-window). Preserve the current database, ledger, bookmark and bucket inventory before any repair. Investigate every uncertain write using the request, operation, revision, resulting rows and linked originals. Check uploads, readings and removals separately because they can change without advancing stock revision.
2. Prefer repairing the current state. Never rewind past a newer write. A pre-switch backup cannot recover subsequent activity. If restoration is necessary, assemble a consistent D1 and R2 pair in isolation, account for all subsequent changes and respect deliberate removals. Stay closed if any outcome is unresolved.
3. Preserve object keys, bytes, content types and custom metadata including `captureWriteId`. Compare retained originals under `sites/<siteId>/cellar/<photoId>` with `cellar_evidence` and the backup digests. Keep historical originals, thumbnails and extraction artifacts too. An interrupted multipart upload can have parts without a completed object, or a completed object before the D1 acknowledgement. Check upload handles and pending removals against storage before resuming cleanup.
4. Verify the [restore input](#test-the-export-as-a-restore-input), current stock, history, retry receipts and media links against the preserved state. Exercise replay only in isolation. Keep the restored service closed until an approved recovery and supervised reopening.

### Run the isolated catalogue and photo recovery drill

Run `node apps/web/scripts/rehearse-recovery.ts` from the root. The [synthetic drill](../apps/web/scripts/rehearse-recovery.ts) uses temporary Miniflare bindings. It refuses unsettled media, saves an independent SQLite copy from direct reads, and copies every page of a fixture bucket, including historical objects. It restores to empty local D1 and R2 under closure, including oversized text, literal escapes and line breaks. A separate SQL fixture exercises child-first restoration and rejection of broken references. Verify the actual hosted SQL export separately. It compares schema, rows, sequences, ledger, photo links, content digests and metadata. The drill tests rejection of unintended database changes, altered bytes and lost metadata.

It executes the [bound owner update](../apps/web/scripts/switch-clerk-owner.sql), enters verification in place, returns to closure and reverses the mapping. It retries under closure, reopens, saves another photo-backed bottle and repeats recovery using the newer baseline. It checks that both receipts and originals survive. The fixture directory is disposable. Never point the drill at a real backup.

For a separately authorised rehearsal, use private bindings and a fresh owner-only directory. [`inventoryBucket(bucket, directory)`](../apps/web/scripts/recovery-bucket.ts) writes numbered files and a manifest. Call it without the directory to compare a second scan against the first. Compare the returned inventories by key. The on-disk manifest preserves the numbered file order, which can differ between hosted and local storage. Check the plain marker separately with `checkMarker(bucket, "closed")`. Restore a verified copy with `restoreBucketCopy(emptyLocalBucket, directory)` only into empty local storage with its own plain marker. Compare the result to the source inventory. Preserve the independent original manifest and checksums. Active multipart handles and Workflow status require separate inspection.

### Test the export as a restore input

Keep the original export unchanged and checksummed. Also save an independent [SQLite copy](../apps/web/scripts/recovery-database.ts) with `saveDatabaseCopy(snapshot, file)` from the direct table reads in the [drill](../apps/web/scripts/rehearse-recovery.ts). Use a new file in an owner-only directory. The snapshot includes the trusted schema, each table’s JSON-encoded rows and `sqlite_sequence`. Checksum the copy separately and restore it into a second empty database. Require exact agreement with independent reads of the source.

Local Wrangler 4.175.0 exported a value containing both line breaks and literal `\n` sequences using SQL that turned both into line breaks on restore. Test the hosted export independently. Never apply global text replacements or infer the original value from the SQL alone. Stop on any mismatch and preserve both inputs for review.

Test a separate copy of the SQL export in empty local storage. Actual exports have contained child rows before their parents and extraction text too large for a single SQL statement.

1. Create tables and indexes first. Load parent rows before dependants, including legacy locations. Stop on unresolved cycles. A hosted synthetic import failed with deferred foreign keys and passed after reordering. The [local drill](../apps/web/scripts/rehearse-recovery.ts) uses immediate constraints.
2. Preserve oversized values, quoting, nulls, blobs, ledger and autoincrement state. The local drill uses bound parameters. For SQL file imports, a previous recovery used bounded updates to append text by row ID. Check intermediate constraints, triggers and row identity before using that approach.
3. Compare the restored schema and every application row with the original export. Require an empty foreign-key check. Record any excluded platform metadata. For the [single migration rehearsal](#release-sequence), apply the migration to a disposable copy, verify only the intended changes and require a no-op second application. When rehearsed earlier, verify the final restore and reconcile the intervening changes without repeating the migration.
4. Keep snapshot-specific scripts, tool versions, commands, checksums and results with the private backup. Never import over a populated database or commit private evidence to this repository.
