# Receiving and using stock

People count wines and reach for bottles. A six-pack adds six physical records. The usual question is how many of that wine are in the rack. The answer must still lead to the exact bottle when a marking matters.

## Receive one wine at a time

Use Add bottles for a single purchase, Add more for a known wine or Start a delivery for a mixed case. A delivery needs no name. Each save commits one wine independently. The progress panel counts added bottles, outstanding photo sets and bottles still to put away. Finishing clears the active session. It leaves each save and unfinished photo review intact.

- Manual entry, repeat additions and reviewed photos share the same allocation rules. A photo upload alone never adds stock. A competing reviewer receives the winning receipt, including differences from their own proposed allocation.
- A delivery remembers the last successful primary site and destination, optional supplier and acquisition date in the signed-in user's tab. Use only destinations that are still writable. Explicit choices, repeat stock and recovered drafts take precedence. Keep a photo tied to its original delivery. Never carry an individual number, quantity, lot, position or personal note into the next wine.
- Enter the total once, from 1 to 24. The primary group takes the remainder after splits. Each group goes to a location within the same site, needs putting away, or has deliberately unspecified storage. Only the second choice creates outstanding work. Splits can change size, lot, barcode and reservation. Number and individual notes on the main entry apply to the first bottle alone. A further individual exception needs a one-bottle split.
- Wine identity and drinking window belong to the shared wine. Size, barcode and lot describe the physical stock. Preserve acquisition facts per bottle even when the user handles identical bottles together. A missing fact stays unknown.
- Corrections before save are cheap. Once submitted, keep the request identity and contents for a retry after a lost acknowledgement. Never guess whether a timeout created stock. A new delivery can start while earlier photo sets are awaiting review.

## Choose the bottles

A stock group is one site, stored wine vintage, location and bottle size within the current filters. A text match on a lot or a visit through Drink queue narrows the selection. Never expand it to all bottles with a similar label. The first eight groups form the preview. More locations and sizes load on demand. Choose a bottle remains available for individual inspection.

A quantity may draw from bottles with different purchase dates, suppliers, barcodes or lots. Select the earliest known acquisition first, then undated stock. Creation time and stored ID break ties. This is a consistent accounting convention. It makes no claim about the physical bottle someone took. Choose the exact bottle when the distinction matters.

A number, individual note, position hint or reservation protects a bottle from automatic selection. Clearing the last distinction makes it interchangeable again. Missing facts alone never exclude stock. A reservation can have a reason. It counts in inventory and stays out of the drink queue. An explicit whole group or rack move can include protected bottles. Moving to another location clears old position hints and keeps reservations.

| Intent             | Consequence                                                                                                                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drink one          | When exactly one known group has interchangeable bottles and all groups are loaded, take one from it. Otherwise select the source or exact bottle. Consumed history retains its identity.                   |
| Move               | Select quantities from one or more groups or preview an entire rack under By location. A whole rack covers its own in-stock bottles, including those beyond the current page. Child locations are separate. |
| Reserve or release | Reserve a quantity or individual bottle. Release an individual reservation or explicitly release all in a group.                                                                                            |
| Remove             | Record given away, broken or discarded, sold or returned, or missing. These outcomes are separate from consumption. Permanent deletion is for erroneous records.                                            |
| Report discrepancy | Record the observed count and optional note against a matching group. Reporting and closing a report leave stock untouched. Investigate and make any correction separately.                                 |

## Check a rack

Choose **Check rack** under By location, or open **Cellar tools → Check a rack** to start with an empty location or resume a paused count. The check covers all direct in-stock bottles there, including reservations, regardless of inventory filters or pagination. Count nested locations separately. Readers can count and review. Only editors and owners can correct stock.

Count each wine and size. Leave unchecked groups blank and enter zero for an empty group. Identifying a specific bottle includes it in that total. A bottle seen here but listed elsewhere can explain an apparent surplus or reveal a shortage even when totals agree. Record unidentified bottles separately and remove those observations once accounted for.

Counts stay in this browser tab, scoped to the signed-in person, site and location. Resume and review require a fresh authorised read. Review shows changes since the opening count, including arrivals, departures and updated bottles, even when the totals match. A changed or unavailable identified bottle needs particular attention. Clearing the count leaves confirmed changes intact.

Counting leaves inventory unchanged. After review, confirm one identified move here or one missing bottle at a time. A shortage does not establish consumption. Check unidentified observations and reservations before removing stock. Pause and use Add bottles for genuinely new stock. Each correction checks the exact bottle revision and the whole reviewed rack again at commit. The usual Retry and Undo rules apply.

## Trust a change

The browser sends the selected groups' membership and revision fingerprints or an exact ID and revision. The Worker repeats the authorised selection at commit. A change to membership, versions or permission stops the operation. It never substitutes another group or retries against a fresh selection automatically. Use the same operation ID and input to confirm an uncertain result. Retry and the latest Undo survive a reload in the same tab when session storage is available.

My stock changes lists the current person's stock actions on sites they can still read. Undo requires current write access and restores only the original changed IDs, including prior position, reservation and put-away state. Later changes, removal of a required destination and a second reversal block it. No-op edits leave Undo valid. Explicit bottle edits, additions, photo reviews and destructive deletion have their own workflows. Restoring from consumed history returns the same physical ID.

MCP keeps exact-ID writes. Read the bottle first and pass its stockRevision as expectedStockRevision for moves, consumption and restoration. Confirm a protected bottle explicitly. Consuming reserved stock requires its revision. Legacy requests without a revision retain ordinary exact-ID operation. Neither restore nor consumption can overwrite an unrelated removal reason.

## Bottle history

Open Bottle history in the details of an individual bottle. Filter inventory by Consumed or Removed to find stock that has left the cellar. Removed covers gifts, breakages or discards, sales or returns and missing bottles. Inspect removed records here and use My stock changes to undo eligible actions.

The acquisition summary uses the recorded supplier and acquisition date. A confirmed allocation identifies the bottle's own starting group by its position in the receipt. Missing or contradictory allocations leave the initial placement unknown. The timeline follows the physical bottle across wine corrections. [Label evidence](product.md#original-label-evidence) keeps original photos separate from those of the current wine.

Entries run newest recorded first. Entered is the time the record was made. Consumption and removal forms accept an optional calendar date. Quick Drink one leaves that date unknown. Never infer when a bottle moved or left the cellar from entry time. Names reflect today's catalogue. A historical alias alone cannot identify a location. A quantity selection identifies the stock record allocated by the cellar. Only an exact selection asserts which bottle the user chose.

`POST /api/bottles/history` takes `siteId` and `bottleId`, with optional `limit` and `pageToken`. Every page checks membership and the current bottle together. All site members see the recorded physical changes across actors. The Worker projects only physical facts from committed changes, including exact browser and MCP actions, location deletion and the changed members of group operations. It keeps technical audit data, actors and other bottles private. Undo contributes its own entry. No-ops, count reports and changes to shared wine details do not establish a physical change. Earlier stock may have incomplete records.
