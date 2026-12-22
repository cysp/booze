# Implementation status

> Historical reference for the pre-switch application. Use the [personal cellar design](cellar-mcp-design.md) and [implementation checklist](cellar-implementation-plan.md) for the replacement.

Booze is a private mobile-first wine-cellar catalogue with a React/Vite browser application and one Cloudflare Worker. `packages/db` contains the Drizzle schema and append-only D1 migrations. See [product intent](product.md) for maintained domain contracts and the [historical project audit](audit.md) for earlier findings.

## Available workflows

- Clerk browser sign-in and localhost-only development authentication.
- Mobile inventory with removable filters, wine-level stock counts, a bounded location and size breakdown, physical bottle selection and a separate storage view. Free-text terms can span wine, vintage, location, notes, reviews and awards, with case and accent folding.
- A drink queue ordered by urgency, with source selection, missing-date review and shared window editing directly on wine cards. MCP callers can opt in to the same order.
- [Mixed deliveries and stock actions](stock.md) with split quantities, pending put-away, reservations, quantity and whole-rack moves, removal reasons, count reports, resumable rack checks and guarded Undo.
- [Receipt review and correction](stock.md#correct-a-receipt) with exact reinstatement, supplementary bottles, same-tab retry and protected rack observations.
- Compact manual identification, direct review of the latest submitted photos, repeat additions from wine cards or bottle details, same-tab manual draft recovery and bottle entry with quantity, wine metadata, source details, critic reviews, awards, and optional storage position.
- Same-site wine suggestions across entry, photo review and reassignment. Stock, original labels and import facts load on demand. [Label evidence](product.md#original-label-evidence) distinguishes the physical bottle from the shared wine. Shared corrections preview changes and warn about affected blend measurements.
- [Disputed wine facts](product.md#review-a-disputed-fact) with retained evidence, linked bottle review, similar wines and reviewed reversals.
- Individual bottle selection within grouped wines, full read-only details, and focused actions for movement, bottle facts, shared wine corrections, reassignment, consumption, restoration, and deletion.
- Searchable consumed and removed bottles with [physical history](stock.md#bottle-history) across editors, assignments and reversals.
- Site and nested-location creation, renaming, and deletion. Deleting a location preserves its bottles, captures, and child locations within the site.
- [Add bottles](product.md) combines wine search, a free-text note, quantity, destination and optional photos. Selected wines support in-place confirmation. Confirm a known repeat in two taps from a single-source inventory card. Photo review keeps a separate stock confirmation.
- Sequential photo capture, recovery of unfinished uploads and review corrections after reload, stored originals, bounded image preparation, one extractor, retained evidence, and explicit confirmation before stock is added.
- Capture summaries and selected details, bounded progress polling, repeatable launch, retry, and deletion with durable R2 cleanup.
- Site-authorised MCP inventory and management tools using stored IDs and shared catalogue operations.
- On-demand bottle/capture details and wine choices, including wines without bottles. Inactive areas do not load their collections.

## Data and permissions

Owners can manage their site and its content. Editors can change content but cannot rename or delete the site. Viewers are read-only. The Worker enforces these roles independently of the browser.

Wine metadata is shared by a wine-vintage record. Individual bottles retain their own status, notes, barcode, lot, and location. Adding stock preserves existing wine facts; explicit edits and clears follow different rules from additions. Related mutations commit atomically. Browser and MCP bottle, location, wine-window, and critic-review operations commit permission checks, actual before/after audit facts, and writes together.

Bottle additions and capture submissions use durable operation IDs. Reviewed capture imports commit stock and receipts together without a separate importing claim. Lost acknowledgements can be replayed without duplicating stock. Canonical resources retain numeric values, literal array elements, and stored IDs; historical values outside new-entry limits remain readable for correction.

D1 is the source of truth. Original images and extraction artifacts live in R2. New originals are capture-owned; old shared assets remain valid. Explicit capture/site deletion queues cleanup transactionally and aborts pending multipart writes before deleting their keys. Scheduled maintenance retries queued launches every five minutes and R2 cleanup hourly. Audit rows and addition receipts survive site deletion so old operations cannot recreate deleted results. Existing IDs, evidence, originals, and accepted migration history are preserved.

## Delivery priorities and verification limits

See the [delivery backlog](backlog.md) for proposed work, tradeoffs and acceptance criteria. Browser editors can [resolve competing edits](product.md#resolving-competing-edits) in the open form. API and MCP clients that omit expectations can still replace an intervening edit. See the [bottle management contract](product.md) for scope and retry behavior.

Hosted Clerk/OAuth configuration, real model accuracy and latency, and production Workflow behavior require environment-specific validation. Local native D1/R2/Workflow checks establish the exercised binding behavior, not those hosted outcomes. Historical partial imports are left intact rather than guessed into a new state.

## Development and deployment

[README](../README.md) has local setup and verification commands. `pnpm check` runs formatting, lint, TypeScript, Worker/SQLite tests, an isolated D1 and R2 recovery drill, React tests, theme validation, and Chrome interaction/accessibility tests. The browser gate exercises manual stock changes, lost-acknowledgement retries, and photo capture through human confirmation against the local Worker and native D1. The photo case uses local R2, Images and Workflows with a fixed response from a loopback model gateway. The [production build](deployment.md#client-bundle-checks) checks asset references and reports bundle sizes.

GitHub CI gates production deployment. Deployment checks browser authentication configuration and builds before verifying the D1 ledger and applying pending migrations, then deploys and probes Worker liveness. See [deployment and recovery](deployment.md) for configuration, migration lineage, and backup procedures. Live Clerk, hosted extraction, and production recovery need environment-specific validation.
