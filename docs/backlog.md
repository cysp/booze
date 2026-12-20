# Booze delivery backlog

**Next priority — validate everyday stock work.** Use the acquisition and hosted validation scenarios below to identify the next product change before expanding the catalogue.

The order below is a recommendation. [Product requirements](product.md) define current behaviour and [implementation status](status.md) records what ships. The acceptance examples here are proposed tests. Use synthetic cellars for development and keep private records and photos out of the repository.

[Receiving and using stock](stock.md) follows mobile inventory, wine stock and the drink queue. Next, test entire jobs from a mixed delivery through finding a specific bottle and checking a rack. Prioritise errors in stock or identity over adding new data.

## Sequence the cellar redesign

Use the [cellar design](cellar-design.md) to guide changes. Deliver each step with the current stock, identity and permission guarantees intact.

1. Measure the mixed case below. Unify the acquisition draft across search, typing and photography. Preserve the two-tap repeat for a single known source.
2. Separate physical receipt from identification. Verify six alike and six assorted, historical identification, correction, competing edits and replay across browser and MCP before changing existing data.
3. Link delivery receipts, expected counts, corrections and unfinished work across sessions. Exercise interrupted camera receiving and accountable retries before allowing offline submission.
4. Introduce consolidated review and evidence-backed catalogue suggestions. Establish accuracy by field before accepting supplementary facts automatically.
5. Link successive vintages and simplify inventory browsing. Prove that grouping never changes which bottles a stock action may select.
6. Separate collection ownership from physical storage. Rehearse preservation of each existing access boundary before changing site semantics.

## Validation and maintenance

| Work                              | Start now                                                                                                                                                                                                                                                                                                                   | Evidence that changes priority                                                                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acquisition and hosted validation | Prepare a mixed-case fixture with repeats, similar labels, missing facts, invalid measurements and a lost acknowledgement. Compare manual and photo outcomes for the same facts. Exercise hosted sign-in, role changes, camera, extraction and Workflow restart in an isolated test site.                                   | Treat data loss, duplicated stock, cross-site visibility or an unconfirmed import as release blockers. Prioritise recurring problems with corrections or resuming interrupted captures. |
| Extraction quality                | Assemble rights-cleared labels with independently checked answers. Separate missing, ambiguous and wrong values. Record errors by field, unsupported confident answers, corrections per label and latency.                                                                                                                  | Use the baseline to justify changes to the current extractor. Keep original evidence and human confirmation. Avoid new enrichment sources.                                              |
| Tooling and release safety        | Keep dependency automation. Separate Wrangler updates from the Cloudflare Vite plugin migration. Preserve [isolated test bindings](../apps/web/vite.config.ts). Upgrade unplugin with a compatible StyleX adapter. Validate both auth builds, themes and browser behaviour. Check the deployed revision alongside liveness. | Prioritise broken builds, unsafe deployment or failures in existing release checks immediately. Add no new framework or infrastructure for routine maintenance.                         |

## What waits and what would move it forward

- **Batch reconciliation.** Keep [rack corrections](stock.md#check-a-rack) individual until observed stocktakes justify a bulk action and its recovery requirements.
- **Backup and recovery.** Defer coordinated D1 and R2 snapshots, hosted restore rehearsals and scheduled backups. Keep the existing [deployment procedure](deployment.md) and synthetic drill. Revisit before destructive migrations or bulk reconciliation. When resumed, verify records, originals, pending uploads, cleanup and replay safety in an isolated restore before choosing retention and scheduling.
- **Portable export.** Revisit a versioned single-site export when owners need migration. Exclude private audit and operational records.
- **Membership.** Move invitations forward when a second person needs access. Specify invite expiry, revocation, last-owner protection, draft cleanup and export permissions first.
- **Longer-lived drafts.** Keep same-tab recovery for now. Measure lost work after tab closure or device changes before introducing synced drafts, additional photo retention and permission cleanup.
- **Enrichment and recommendations.** Keep external producer data, critic ingestion, technical sheets, semantic search and personalised recommendations deferred. Revisit after representative phone sessions meet the [ten-second find and thirty-second add goals](product.md#success-criteria) and a physical stocktake can be reconciled without guessing. Never fill an unknown drinking window solely to reduce a missing-data count.

## How to judge progress

For every release, run independent standards and product reviews, reproduce material failures, verify the correction, run local and hosted checks, compare the merged tree and verify the deployed revision. Keep release evidence with its PR. Test writes in isolated environments.

Before interviews, record viewport visibility, interactions, retries and incorrect outcomes on repeatable fixtures. In real phone trials, time finding a named wine through identifying its location, and adding a known wine through confirmed stock. Record failures and slow cases alongside the median. Track corrections per capture, unintended duplicates and unresolved physical discrepancies. Browser automation demonstrates behaviour and layout. Only timed human sessions establish usability.
