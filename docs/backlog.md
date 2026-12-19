# Booze delivery backlog

**Next release — find the right wine and inspect its evidence.** Build on the [current inventory and drink queue](product.md#catalogue-reads). Keep stocktaking possible without requiring a catalogue rewrite or new data sources.

The order below is a recommendation. [Product requirements](product.md) define current behaviour and [implementation status](status.md) records what ships. The acceptance examples here are proposed tests. Use synthetic cellars for development and keep private records and photos out of the repository.

## Ordered releases

Numbers continue from the mobile inventory, wine stock and drink queue redesign. The search increment can proceed before interviews. Start read-only rack checks independently if physical discrepancies become the most pressing problem.

| Order | Outcome                                 | Why here                                                                                                |
| ----- | --------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 4     | Search across fields and compare labels | Improve discovery and distinguish similar records before changing them. Search can start independently. |
| 5     | Resolve competing edits                 | Protect work during shared corrections. Move this up if editors frequently collide.                     |
| 6     | Take a portable copy                    | Bring forward if an owner needs to leave or migrate.                                                    |
| 7     | Reconcile a rack                        | Counting can start now. Corrections need conflict handling from 5.                                      |

### 4. Find the right record and inspect its evidence

Ship in two increments. First support accent-insensitive, Unicode-aware discovery and tokens across producer, wine and location fields. Keep original spelling, exact identifiers and literal punctuation. Share the rules between browser and MCP search. Measure cost before adding an index. Keep the [identity comparison](../apps/web/worker/api/wine-matches.ts) conservative.

Then make the original label reachable from bottle details and matching choices. Show the capture, what was read and what the reviewer accepted. Derive links from retained evidence. After reassignment, distinguish evidence about that physical bottle from evidence about its current shared wine. Add lazy thumbnails to cards only where the association is clear.

**Acceptance.** Search for `Étoile` using `étoile` and `etoile`, match `Blanc Shelf` across fields, and test literal `%`, `_` and quotes. Distinguish two identically titled records by human-readable evidence. Never infer a merge or fetch another site's image. Missing, deleted and ambiguous photos have a useful fallback. The first inventory page never downloads full originals.

### 5. Finish a correction without copying and retyping

The [conflict comparison](../apps/web/src/BottleChanges.tsx) currently asks people to copy work before discarding it. Offer an explicit review against the latest authorised read. Preserve unrelated changes and let the user resolve competing values. Keep coupled facts such as drinking windows together. Reconfirm any changed bottle count or wine assignment. Extend optional expectations to corresponding MCP writes without breaking existing clients.

**Acceptance.** Two editors change the same fact, then a third write lands during resolution. No silent overwrite, duplicate stock or lost draft. A revoked editor sees no fresh private data. Reviews, awards and measured blends require deliberate resolution. Support reassignment of a misidentified bottle while retaining both wine records. Defer destructive duplicate merging.

### 6. Give an owner a portable catalogue

Produce a versioned, documented, single-site export with stable IDs, readable tables, relationships, source facts and retained originals. Include depleted wines and consumed bottles. Exclude credentials, internal audit identifiers, operational receipts and other sites. Verify access when creating and retrieving it.

**Acceptance.** An independent reader can reconstruct a fixture catalogue and verify its images without Booze. Test duplicate names, non-ASCII text, embedded newlines, spreadsheet formula-like values, missing evidence and access revoked before download. Decide expiry and deletion behaviour before retaining generated archives.

### 7. Check a rack against reality

Start read-only. Select one location, count observed bottles by wine and size, pause, resume and review missing, extra, ambiguous and misplaced stock. Let users identify a specific bottle when its notes or markings matter. Never equate a missing bottle with consumption.

**Acceptance.** A mixed rack with indistinguishable bottles and an intervening move yields understandable differences and zero writes during counting. After conflict handling ships, offer explicit corrections through existing guarded actions. Show what changed since counting began, recheck before committing and make retries safe. Defer batch writes until individual reconciliation is reliable.

## Work that runs alongside delivery

| Work                              | Start now                                                                                                                                                                                                                                                                                                                   | Evidence that changes priority                                                                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acquisition and hosted validation | Prepare a mixed-case fixture with repeats, similar labels, missing facts, invalid measurements and a lost acknowledgement. Compare manual and photo outcomes for the same facts. Exercise hosted sign-in, role changes, camera, extraction and Workflow restart in an isolated test site.                                   | Treat data loss, duplicated stock, cross-site visibility or an unconfirmed import as release blockers. Prioritise recurring problems with corrections or resuming interrupted captures. |
| Extraction quality                | Assemble rights-cleared labels with independently checked answers. Separate missing, ambiguous and wrong values. Record errors by field, unsupported confident answers, corrections per label and latency.                                                                                                                  | Use the baseline to justify changes to the current extractor. Keep original evidence and human confirmation. Avoid new enrichment sources.                                              |
| Tooling and release safety        | Keep dependency automation. Separate Wrangler updates from the Cloudflare Vite plugin migration. Preserve [isolated test bindings](../apps/web/vite.config.ts). Upgrade unplugin with a compatible StyleX adapter. Validate both auth builds, themes and browser behaviour. Check the deployed revision alongside liveness. | Prioritise broken builds, unsafe deployment or failures in existing release checks immediately. Add no new framework or infrastructure for routine maintenance.                         |

## What waits and what would move it forward

- **Backup and recovery.** Defer coordinated D1 and R2 snapshots, hosted restore rehearsals and scheduled backups. Keep the existing [deployment procedure](deployment.md) and synthetic drill. Revisit before destructive migrations or bulk reconciliation. When resumed, verify records, originals, pending uploads, cleanup and replay safety in an isolated restore before choosing retention and scheduling.
- **Bottle history.** When reconciliation or user questions require it, record acquisition source, movement, consumption and restoration alongside committed mutations. Distinguish the date of an event from the time it was entered. Keep technical audit separate. Never invent past dates. Add tasting notes and buy-again preferences only when people use that history.
- **Membership.** Move invitations forward when a second person needs access. Specify invite expiry, revocation, last-owner protection, draft cleanup and export permissions first.
- **Longer-lived drafts.** Keep same-tab recovery for now. Measure lost work after tab closure or device changes before introducing synced drafts, additional photo retention and permission cleanup.
- **Enrichment and recommendations.** Keep external producer data, critic ingestion, technical sheets, semantic search and personalised recommendations deferred. Revisit after representative phone sessions meet the [ten-second find and thirty-second add goals](product.md#success-criteria) and a physical stocktake can be reconciled without guessing. Never fill an unknown drinking window solely to reduce a missing-data count.

## How to judge progress

For every release, run independent standards and product reviews, reproduce material failures, verify the correction, run local and hosted checks, compare the merged tree and verify the deployed revision. Keep release evidence with its PR. Test writes in isolated environments.

Before interviews, record viewport visibility, interactions, retries and incorrect outcomes on repeatable fixtures. In real phone trials, time finding a named wine through identifying its location, and adding a known wine through confirmed stock. Record failures and slow cases alongside the median. Track corrections per capture, unintended duplicates and unresolved physical discrepancies. Browser automation demonstrates behaviour and layout. Only timed human sessions establish usability.
