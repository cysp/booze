# Cellar redesign

> Historical reference for the pre-switch application. Use the [personal cellar design](cellar-mcp-design.md) and [implementation checklist](cellar-implementation-plan.md) for the replacement.

This is the target experience for subsequent releases. [Product requirements](product.md) describe what ships. Use the [delivery backlog](backlog.md) for sequencing and release evidence.

## Find and use bottles

Inventory opens on wine and quantity. Show vintages together with their own counts, storage and drinking windows. Keep every vintage directly actionable and order the drink queue by vintage urgency. Offer individual bottles where markings, history or an exception matter. Keep the [physical selection rules](stock.md#choose-the-bottles) within one vintage. Never silently choose between vintages.

Use a single location picker across inventory and the drink queue. Browse a location with its descendants and show the actual source of every quantity. Check or move direct rack contents separately from moving a container with everything inside it. Location management stays in Cellar tools.

## Receive a mixed case

- Open **Add bottles** directly. One draft accepts search, free text and photographs in any order. Preserve quantity, destination and evidence across input changes. Keep **Add more** for a known wine, with an editable confirmation and no copied individual markings. Offer shortcuts for 1, 3, 6 and 12.
- Identify the wine while adding it. If the identity remains unclear, offer a secondary action to save it as unidentified in manual entry or label review. Keep this choice off the initial screen. One save still represents one wine.
- **Add another** continues a purchase. An expected delivery total records intent and creates no stock. Shared purchase details or an expected quantity can establish the delivery earlier. Never group purchases just because they happened close together. Keep supplier, date and destination visible when reused. Reset quantity and individual facts. Defer placement when locations exist and the destination is unknown. Keep deliberate unspecified storage available.
- A single addition needs no delivery setup. Confirmed deliveries should be resumable across devices. Leaving must preserve progress. Compare expected and received counts separately from identification and placement. Acknowledge discrepancies explicitly. Offer safe Undo or reviewed quantity correction with the original receipt intact. A counting error is neither consumption nor loss.

## Acquisition design and validation

Keep the [current acquisition rules](product.md) as the baseline. Use one draft and one primary action per state. The context that opens the draft should supply any decision already made. Make a known repeat the shortest path. Preserve an explicit stock confirmation for every path.

| Starting point                  | Primary interaction                                                                                                        | Keep secondary                          |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| One known wine, size and source | Add more → confirm one. Keep quantity and location editable.                                                               | Individual details and split allocation |
| Unknown bottle in hand          | Open the camera directly from the photo action. Show the selected images, count and best same-site candidates together.    | Retake, another view, type instead      |
| Search or typing                | Choose an existing wine with distinguishing facts and confirm stock in place. Keep the entered facts if no candidate fits. | Create new, correct an exception        |
| Conflicting candidates          | Ask only about the contradiction. Preserve the original reading and any human correction.                                  | Full catalogue edit                     |
| Confirmed receipt               | Show the saved quantity, Correct quantity and Add another. Clear individual facts.                                         | Delivery details                        |
| Uncertain acknowledgement       | Retry the identical request before starting another for that stock.                                                        | Review confirmed receipts               |

Keep an explicit send while photos can still be removed or replaced. Before processing at capture time, prove that retakes, extra angles and interrupted uploads retain one acquisition and that abandoned images are handled deliberately. Keep identification and stock confirmation together in one save. Test a 360 px viewport, interruption after every network step, changed access, stale candidates and a mixed case. Time real phone sessions against the thirty-second known-wine goal. Reject a shorter path if it increases wrong matches or duplicates.

## Receive before identifying (deferred)

If [independent bulk receipt](backlog.md#what-waits-and-what-would-move-it-forward) becomes a priority, let someone record assorted bottles by quantity and location alone. Explain that an unmarked record tracks a count and cannot prove which bottle moved. Keep individual markings and photos with the exact bottle. Allow unidentified stock in rack checks, reservations, consumption and removal. Exclude it from wine counts and drinking recommendations.

Maintain one site-scoped receipt with ordered physical members, independent of identification and delivery. A receipt answers which records were created together. An equivalence group answers which may substitute for one another. Preserve the [correction rules](stock.md#correct-a-receipt) across identification. A later assignment cannot change what was received.

- A single unknown bottle needs no grouping choice. For several unknown bottles, offer **These are alike** only when it changes later identification or selection. Without an assertion of equivalence keep each independent. Never infer equivalence across receipts from photographs or shared text.
- Create physical IDs at confirmation and link evidence to the receipt, exact subset or bottle as observed. A retry returns the same IDs. Link a catalogue vintage later without allocating new bottles. An identification retry and an addition retry have independent identities.
- Preview identification across the explicitly equivalent set, including moved, consumed, removed and reserved members. Show counts by status and offer a subset. Exclude voids. A correction that reinstates a member must recheck identification scope before assigning any intervening decision. Recheck membership, revisions, permissions and evidence at commit.
- Keep unknown stock visible by location and in physical totals. Do not fabricate a vintage or drinking window. A quantity action still respects group boundaries and protected markings. Recognising the same wine permits ordinary selection across receipts while preserving separate provenance.

Test six alike and six assorted. Identify after a move and consumption, correct a subset, race another editor and replay across browser and MCP. Before migrating, rehearse optional wine assignment, authorised reads without an inner wine join, original IDs, historical actions and old-client retries against a synthetic copy. Keep legacy unidentified wine records until explicitly resolved. Require a browser and MCP contract for unknown stock before exposing the first unassigned record.

## Photograph and review

The camera inherits intent from adding, identifying existing bottles, searching or checking a rack. Keep the distinction between creating and identifying stock visible. An intentional photo starts processing. Another photo of the same group adds evidence. Only an explicit receipt action adds bottles. Let the user retake, adjust quantity and continue in the viewfinder without waiting for extraction. Treat a mixed photograph as supporting evidence. Separate pending local work from confirmed server inventory and retry the same operation after an uncertain acknowledgement.

Prioritise uncertain submissions, unidentified bottles, ambiguous identities and put-away work. Offer consolidated review of clear suggestions with explicit human confirmation. Show distinguishing facts and label thumbnails. Isolate contradictions. Never require optional catalogue work to finish receiving. Preserve corrections when new evidence arrives.

Keep physical facts, source observations and accepted catalogue facts separate. Preserve sources and distinguish automatic readings from verified facts. Reliable readings may supply missing supplementary facts once field-level accuracy and provenance are established. Never overwrite an existing value or silently reinstate a rejected one. Keep differing bottling observations with the relevant stock. Use confirmed aliases and corrections to improve matching inside the collection.

## Recognise a wine over time

Connect confirmed vintages of a commercial wine while retaining every vintage ID. A description can suggest a relationship. Only confirmation establishes one. Keep lookalikes distinct and relationships reversible. Allow wine-level identification with an unknown vintage, distinct from confirmed non-vintage. Support meaningful releases where evidenced. Label or blend changes alone need not break continuity.

Reuse confirmed producer, brand and designation. Suggest region, style, colour and varieties. Require fresh evidence for percentages, alcohol and drinking windows. Never copy awards, reviews or personal tasting notes across vintages.

## Keep ownership separate from storage

Aim for one implicit personal cellar with optional nested locations. Show a switcher only for multiple accessible cellars. Each independent cellar owns its catalogue, inventory, evidence and history. Share at cellar level with owner, editor and viewer roles. Moving a case inside a cellar preserves its contents and records the move. Removing a location must retain bottles, evidence and history.

Existing sites are permission boundaries. Preserve those boundaries, IDs and memberships until an explicit migration is reviewed. Never infer consolidation from common ownership, names or similar labels. Keep historical unidentified records associated until intent is established. Defer destructive merges, cross-collection transfers, backup work and external enrichment.
