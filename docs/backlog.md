# Booze delivery backlog

> Historical reference for the pre-switch application. Use the [personal cellar design](cellar-mcp-design.md) and [implementation checklist](cellar-implementation-plan.md) for the replacement.

**Codex-first cellar.** Use the [implementation checklist](cellar-implementation-plan.md) for the next task, dependencies, design constraints and verification evidence. Update progress there. The [agreed design](cellar-mcp-design.md#design-at-a-glance) supersedes earlier product choices for this work.

## Current browser priorities

**P5, finish larger acquisitions.** Try a delivery in several sittings with repeats, lookalikes and one interrupted save. Check what remains to be put away and whether the next wine can be added without reconstructing earlier work. Keep individual saves independent. Test a consolidated review only if it removes repeated work.

Time a known wine and a marked exception through to the correct rack on a real phone. The ten-second target remains unverified until that trial.

Keep validating [acquisition and reconciliation](stock.md). Trust in physical stock takes precedence over convenience. Treat a duplicate, lost evidence, misleading receipt or unsafe correction as a P0 regression.

[Product requirements](product.md) describe current behaviour. The [cellar design](cellar-design.md) defines the direction for subsequent releases. Keep fixtures synthetic and private data out of the repository.

## Sequence the cellar redesign

| Priority | Outcome                                    | Evidence required                                                                                                                                                                    |
| -------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0       | Trust the inventory                        | Correct twelve received to six after consumption, retry after losing the acknowledgement, inspect the original evidence and resolve a rack difference without inventing a loss.      |
| P1       | Make a familiar purchase quick             | Test the single draft with a repeat, similar wines, manual entry and photos. Preserve two taps for one known source. Compare visible choices and corrections alongside elapsed time. |
| P2       | Identify wines as they arrive              | Reduce effort across consecutive wines while preserving correct matches, evidence and the two-tap repeat.                                                                            |
| P3       | Maintain trustworthy catalogue facts       | Prioritise contradictory evidence, likely duplicates and missing facts that affect decisions. Require provenance, explicit scope and reversible corrections.                         |
| P4       | Find, choose, locate and use a bottle      | Test the ten-second find, drinking-window maintenance and exact exceptions.                                                                                                          |
| P5       | Finish larger acquisitions                 | Resume independent confirmed progress, group deliveries by intent and test consolidated review only where repetition warrants it.                                                    |
| P6       | Recognise related vintages                 | Keep availability, drinking windows and selection separate by vintage.                                                                                                               |
| P7       | Separate collection ownership from storage | Prove existing access boundaries survive before changing site semantics.                                                                                                             |

## Validation and maintenance

| Work                              | Start now                                                                                                                                                                                                                                                                                                                        | Evidence that changes priority                                                                                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acquisition and hosted validation | Prepare a mixed-case fixture with repeats, similar labels, missing facts, invalid measurements and a lost acknowledgement. Compare manual and photo outcomes for the same facts. Exercise hosted sign-in, role changes, camera, extraction and Workflow restart in an isolated test site.                                        | Treat data loss, duplicated stock, cross-site visibility or an unconfirmed import as release blockers. Prioritise recurring problems with corrections or resuming interrupted captures. |
| Extraction quality                | Assemble rights-cleared labels with independently checked answers. Separate missing, ambiguous and wrong values. Record errors by field, unsupported confident answers, corrections per label and latency.                                                                                                                       | Use the baseline to justify changes to the current extractor. Keep original evidence and human confirmation. Avoid new enrichment sources.                                              |
| Tooling and release safety        | Keep dependency automation. Review the Cloudflare Vite plugin, CLI, local runtime and types together. Preserve [isolated test bindings](../apps/web/vite.config.ts). Upgrade unplugin with a compatible StyleX adapter. Validate both auth builds, themes and browser behaviour. Check the deployed revision alongside liveness. | Prioritise broken builds, unsafe deployment or failures in existing release checks immediately. Add no new framework or infrastructure for routine maintenance.                         |

## What waits and what would move it forward

- **Independent bulk receipt.** Most wines are identified on arrival. Revisit [counting before identification](cellar-design.md#receive-before-identifying-deferred) if identification regularly delays putting bottles away. Include later identification and correction work in the comparison before changing storage.
- **Batch reconciliation.** Keep [rack corrections](stock.md#check-a-rack) individual until observed stocktakes justify a bulk action and its recovery requirements.
- **Backup and recovery.** Defer coordinated D1 and R2 snapshots, hosted restore rehearsals and scheduled backups. Keep the existing [deployment procedure](deployment.md) and synthetic drill. Revisit before destructive migrations or bulk reconciliation. When resumed, verify records, originals, pending uploads, cleanup and replay safety in an isolated restore before choosing retention and scheduling.
- **Portable export.** Revisit a versioned single-site export when owners need migration. Exclude private audit and operational records.
- **Membership.** Move invitations forward when a second person needs access. Specify invite expiry, revocation, last-owner protection, draft cleanup and export permissions first.
- **Longer-lived drafts.** Keep same-tab recovery for now. Measure lost work after tab closure or device changes before introducing synced drafts, additional photo retention and permission cleanup.
- **Enrichment and recommendations.** Keep external producer data, critic ingestion, technical sheets, semantic search and personalised recommendations deferred. Revisit after representative phone sessions meet the [ten-second find and thirty-second add goals](product.md#success-criteria) and a physical stocktake can be reconciled without guessing. Never fill an unknown drinking window solely to reduce a missing-data count.

## How to judge progress

For the personal cellar, follow the [release criteria](cellar-implementation-plan.md#09-rehearse-a-release-candidate). For other releases, run independent standards and product reviews and local and hosted checks.

For all releases, reproduce material failures, verify the correction, compare the merged tree and verify the deployed revision. Keep release evidence with its PR. Test writes in isolated environments.

For acquisition trials, compare the same sequence of new wines, lookalikes and a wrong vintage through manual entry and photo review. Use search and Add more as controls. Check saved identities, sizes, quantities and locations independently. Count all interactions through correct stock, including waits, retries and corrections. Track wrong matches and duplicate records separately. Simulated readings cannot establish extraction accuracy.

Before interviews, record viewport visibility, interactions, retries and incorrect outcomes on repeatable fixtures. In real phone trials, time finding a named wine through identifying its location, and adding a known wine through confirmed stock. Record failures and slow cases alongside the median. Track corrections per capture, unintended duplicates and unresolved physical discrepancies. Browser automation demonstrates behaviour and layout. Only timed human sessions establish usability.
