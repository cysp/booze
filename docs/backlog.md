# Booze delivery backlog

**Next release — find the right wine and inspect its evidence.** Build on the [current inventory and drink queue](product.md#catalogue-reads). Keep stocktaking possible without requiring a catalogue rewrite or new data sources.

The order below is a recommendation. [Product requirements](product.md) define current behaviour and [implementation status](status.md) records what ships. The acceptance examples here are proposed tests. Use synthetic cellars for development and keep private records and photos out of the repository.

## Ordered releases

[Receiving and using stock](stock.md) follows mobile inventory, wine stock and the drink queue. Next, test entire jobs from a mixed delivery through finding a specific bottle and checking a rack. Prioritise errors in stock or identity over adding new data.

| Order | Outcome                                          | Why here                                                                                        |
| ----- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| 4     | Search across fields and compare original labels | Resolve ambiguous stock before editing it.                                                      |
| 5     | Reconcile a rack over multiple visits            | Build on single-group discrepancy reports and explicit corrections.                             |
| 6     | Resolve competing edits                          | Keep local work through shared corrections and reconfirm changed scope.                         |
| 7     | Explain the history of a bottle                  | Extend beyond the current actor's reversible actions with trustworthy event dates and evidence. |

### 4. Find the right record and inspect its evidence

Ship in two increments. First support accent-insensitive, Unicode-aware discovery and tokens across producer, wine and location fields. Keep original spelling, exact identifiers and literal punctuation. Share the rules between browser and MCP search. Measure cost before adding an index. Keep the [identity comparison](../apps/web/worker/api/wine-matches.ts) conservative.

Then make the original label reachable from bottle details and matching choices. Show the capture, what was read and what the reviewer accepted. Derive links from retained evidence. After reassignment, distinguish evidence about that physical bottle from evidence about its current shared wine. Add lazy thumbnails to cards only where the association is clear.

**Acceptance.** Search for `Étoile` using `étoile` and `etoile`, match `Blanc Shelf` across fields, and test literal `%`, `_` and quotes. Distinguish two identically titled records by human-readable evidence. Never infer a merge or fetch another site's image. Missing, deleted and ambiguous photos have a useful fallback. The first inventory page never downloads full originals.

### 5. Check a rack against reality

Start read-only. Select one location, count observed bottles by wine and size, pause, resume and review missing, extra, ambiguous and misplaced stock. Let users identify a specific bottle when its notes or markings matter. Never equate a missing bottle with consumption.

**Acceptance.** A mixed rack with indistinguishable bottles and an intervening move yields understandable differences and zero writes during counting. Offer explicit corrections through existing guarded actions. Show what changed since counting began, recheck before committing and make retries safe. Defer batch writes until individual reconciliation is reliable.

### 6. Finish a correction without copying and retyping

The [conflict comparison](../apps/web/src/BottleChanges.tsx) currently asks people to copy work before discarding it. Offer an explicit review against the latest authorised read. Preserve unrelated changes and let the user resolve competing values. Keep coupled facts such as drinking windows together. Reconfirm any changed bottle count or wine assignment. Extend optional expectations to corresponding MCP writes without breaking existing clients.

**Acceptance.** Two editors change the same fact, then a third write lands during resolution. No silent overwrite, duplicate stock or lost draft. A revoked editor sees no fresh private data. Reviews, awards and measured blends require deliberate resolution. Support reassignment of a misidentified bottle while retaining both wine records. Defer destructive duplicate merging.

### 7. Explain how a bottle got here

Show acquisition, movement, reservation, consumption, removal and reversal in context. Keep technical audit private. Distinguish the date of an event from the date it was entered. Never invent past dates.

**Acceptance.** An editor can trace a bottle from a split delivery through a rack move and reversal. A viewer can distinguish a missing date from a recorded one. Revoked membership removes access. Reassignment keeps physical evidence separate from the current wine.

## Work that runs alongside delivery

| Work                              | Start now                                                                                                                                                                                                                                                                                                                   | Evidence that changes priority                                                                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acquisition and hosted validation | Prepare a mixed-case fixture with repeats, similar labels, missing facts, invalid measurements and a lost acknowledgement. Compare manual and photo outcomes for the same facts. Exercise hosted sign-in, role changes, camera, extraction and Workflow restart in an isolated test site.                                   | Treat data loss, duplicated stock, cross-site visibility or an unconfirmed import as release blockers. Prioritise recurring problems with corrections or resuming interrupted captures. |
| Extraction quality                | Assemble rights-cleared labels with independently checked answers. Separate missing, ambiguous and wrong values. Record errors by field, unsupported confident answers, corrections per label and latency.                                                                                                                  | Use the baseline to justify changes to the current extractor. Keep original evidence and human confirmation. Avoid new enrichment sources.                                              |
| Tooling and release safety        | Keep dependency automation. Separate Wrangler updates from the Cloudflare Vite plugin migration. Preserve [isolated test bindings](../apps/web/vite.config.ts). Upgrade unplugin with a compatible StyleX adapter. Validate both auth builds, themes and browser behaviour. Check the deployed revision alongside liveness. | Prioritise broken builds, unsafe deployment or failures in existing release checks immediately. Add no new framework or infrastructure for routine maintenance.                         |

## What waits and what would move it forward

- **Backup and recovery.** Defer coordinated D1 and R2 snapshots, hosted restore rehearsals and scheduled backups. Keep the existing [deployment procedure](deployment.md) and synthetic drill. Revisit before destructive migrations or bulk reconciliation. When resumed, verify records, originals, pending uploads, cleanup and replay safety in an isolated restore before choosing retention and scheduling.
- **Portable export.** Revisit a versioned single-site export when owners need migration. Exclude private audit and operational records.
- **Membership.** Move invitations forward when a second person needs access. Specify invite expiry, revocation, last-owner protection, draft cleanup and export permissions first.
- **Longer-lived drafts.** Keep same-tab recovery for now. Measure lost work after tab closure or device changes before introducing synced drafts, additional photo retention and permission cleanup.
- **Enrichment and recommendations.** Keep external producer data, critic ingestion, technical sheets, semantic search and personalised recommendations deferred. Revisit after representative phone sessions meet the [ten-second find and thirty-second add goals](product.md#success-criteria) and a physical stocktake can be reconciled without guessing. Never fill an unknown drinking window solely to reduce a missing-data count.

## How to judge progress

For every release, run independent standards and product reviews, reproduce material failures, verify the correction, run local and hosted checks, compare the merged tree and verify the deployed revision. Keep release evidence with its PR. Test writes in isolated environments.

Before interviews, record viewport visibility, interactions, retries and incorrect outcomes on repeatable fixtures. In real phone trials, time finding a named wine through identifying its location, and adding a known wine through confirmed stock. Record failures and slow cases alongside the median. Track corrections per capture, unintended duplicates and unresolved physical discrepancies. Browser automation demonstrates behaviour and layout. Only timed human sessions establish usability.
