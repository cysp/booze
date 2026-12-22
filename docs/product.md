# Booze Product Requirements

> Historical reference for the pre-switch application. Use the [personal cellar design](cellar-mcp-design.md) and [implementation checklist](cellar-implementation-plan.md) for the replacement.

## Product Summary

Booze is a private, browser-based wine cellar catalogue for non-technical users. It tracks storage sites, storage locations, wineries, collapsed wine-vintage records, grape constituents, physical bottles, drinking windows, source details, label text, and notes. The app is mobile-first because bottles are usually entered, moved, or checked while standing near a rack, fridge, or box.

The product runs as a Cloudflare Worker with a React/Vite frontend, Hono API routes, Cloudflare D1 storage, and Clerk authentication. Local development may use a development auth header when Clerk keys are not configured.

See the [action inventory and design hierarchy](actions.md) when changing navigation, action priority or disclosure.

## Current MVP

The current usable product supports:

1. Clerk-backed browser access, with a localhost development auth workaround.
2. Separate bottle management and storage-location management areas.
3. Mobile and desktop responsive layouts.
4. Site and storage-location creation.
5. Storage-location rename within an authorised site.
6. Storage-location deletion that leaves affected bottles in the same site without a location.
7. Site creation, rename, and deletion.
8. Bottle entry with winery, brand, wine name, vintage, grape varieties, region, wine style, drink window, source URL, label text, wine notes, bottle notes, quantity, site, optional storage location, and position.
9. Bulk bottle creation for one wine entry.
10. Available inventory search.
11. A drink queue for bottles that are ready, soon due, or past their drink window.
12. Bottle moves between known storage locations or back to no location.
13. Consumed-history browsing and explicit restoration of physical bottles to available inventory.
14. Storage-location cards with available bottle counts.
15. Read-only bottle and shared-wine details for every authorised reader, with separate focused editing actions.

The current app intentionally keeps bottle capture, bottle display, and location management in separate UI contexts. This reduces accidental data manipulation while browsing inventory and keeps the common mobile workflows short.

## Primary Users

### Cellar Owner

The cellar owner needs to:

1. create storage sites and locations;
2. enter bottles quickly from a mobile browser;
3. find where a bottle is stored;
4. see what should be drunk now or soon;
5. mark bottles consumed;
6. keep enough notes and source links to trust the catalogue later.

### Trusted Household User

A trusted user needs to view and manage bottles in shared sites after signing in. The data model already has site memberships, but explicit invite/member management is not implemented yet.

### AI Client

An MCP-capable AI client is an authenticated user of site-authorised inventory tools. It receives no arbitrary SQL access. Bounded write tools use the same database-backed site roles as the browser API and record an audit event atomically with each mutation.

## Core Concepts

### Site

A top-level storage context such as `home`, `wine fridge`, `offsite storage`, or `parents house`.

### Storage Location

A storage position inside a site, such as `left rack`, `shelf 2`, or `box 4`. The data model supports parent locations so racks, shelves, bins, and slots can be represented without separate rack-specific tables. The UI supports optional containing locations while keeping a top-level location quick to create.

### Winery

The producer or estate record for one site catalogue. Wineries can be reused across multiple named wines and vintages.

### Wine Vintage

The bottle-facing wine record. It intentionally collapses UC Davis `Wine` and `Vintage` for v1: winery, brand, display name, designation, style, colour, geography, vintage, drink window, ABV, label text, and grape constituents live together because the app treats different vintages as distinct catalogue entries.

### Bottle

A physical bottle row with status, optional bottle facts, and notes. Its current storage position is represented by a separate bottle-location row. Multiple bottle rows are created when quantity is greater than one.

## Functional Requirements

## Authentication

The app must:

1. use Clerk for browser sessions when Clerk is configured;
2. verify Clerk session tokens on API requests;
3. map Clerk user IDs to internal users;
4. reject unauthenticated API access outside local development;
5. allow local development with `x-dev-user` only on localhost when `CLERK_SECRET_KEY` is absent.

## Authorisation

The app must:

1. enforce site membership server-side for site-scoped data;
2. prevent cross-site bottle and storage-location access;
3. create an owner membership only for a newly created site; reusing a site preserves the existing membership role;
4. avoid frontend-only access control;
5. allow owners to manage a site and its content;
6. allow editors to mutate site content but not rename or delete a site;
7. keep viewers read-only.

## Bottle Management

[Receiving and using stock](stock.md) defines delivery defaults, splits, quantity selection, reservations, put-away, removals, discrepancy reports, [rack checks](stock.md#check-a-rack) and Undo.

The app must support:

1. entering one or more bottles;
2. storing wine metadata and notes;
3. storing label text manually;
4. selecting a site and optional location by their stored IDs;
5. moving a bottle to another known location;
6. marking a bottle consumed and restoring it from consumed history;
7. searching available or consumed bottles;
8. showing drink status derived from the drink window;
9. reading full wine, bottle, and source details without entering an edit form.

The drinking window is edited as one fact: both endpoints are submitted together, with `null` for an unknown endpoint. The browser still presents separate Drink from and Drink to fields. REST bottle PATCH callers must send both fields when changing either one; MCP already uses this contract. On in-stock wine cards, **Set window** or **Edit window** reads the wine and shows the total linked bottle count across locations and statuses. The preview uses both proposed years. Clear both to remove a window. `POST /api/wines/drinking-window` requires `window` and `expected`. The latter contains the observed wine option including site and wine ID, both original endpoints and the linked count. A change to any of these facts at commit requires fresh review. The editor keeps the proposed pair separate from the latest pair until the user decides which to keep. Clients that omit expectations replace the complete window on each write. Adding bottles can supply a window only when both stored endpoints are unknown; it cannot combine endpoints from different records.

Opening a bottle shows its stored details without creating an edit draft. Explicit actions own separate drafts: move, edit individual bottle facts, correct shared wine facts, and reassign this bottle. Status changes and deletion never edit shared wine facts. Owners and editors can use these actions; viewers can read the same details. Shared corrections preview the changed facts and the number of linked bottles, including consumed bottles. The expected wine ID and count must still match at commit. Removing a measured grape or carrying its measurements into a new wine is disclosed before saving.

Browser bottle edits and deletes include `expected` values from the opened record. The transaction compares the affected facts and their dependencies, including paired values such as location and position. A concurrent edit to an unrelated fact can still succeed. A conflict returns 409 without writing stock or audit changes. Individual fact comparisons alone cannot detect a change restored to its original value. Browser moves, status changes and deletion also check the stock revision. Calls that omit expectations retain last-commit replacement of individual facts, subject to status and reservation guards.

Changing a bottle's wine identity can reuse an existing wine vintage or create a new one. Reusing an existing vintage preserves its grape blend. A new vintage can inherit the original wine's constituent measurements; the original vintage's reviews and awards remain attached to it unless explicitly edited.

Manual entry, photo review and reassignment suggest up to five same-site records, including wines with no stock. `POST /api/wines/matches` requires matching wineries or matching brands and at least one matching designation, appellation or grape set. A disagreement on any known comparison field rules out the match, including year versus non-vintage. Unknown fields contribute nothing. Matching trims text and folds ASCII case. More matching fields rank first, followed by known vintage agreement and stored ID. A title alone never identifies a wine. The user can inspect stock and evidence, select a record or continue with a separate one. Selection alone never adds stock or edits the chosen wine.

### Review a disputed fact

In Bottle details, open **Label photos and review**. Compare the catalogue with the saved import review or, where none exists, the original reading. A missing observation never clears a stored fact. Earlier readings remain visible even when corrected or rejected. A label belonging only to a previous assignment cannot propose a change to the current wine.

For vintage, country, classification, style, colour and alcohol, review one proposed change at a time. Check the photo, source, affected bottles and possible matches for the proposed identity. Only correct the shared fact if it applies across the wine. For different bottlings or identities, compare the existing records or use Manage bottle to assign a different wine. Reassignment changes one bottle. Both records keep their original reviews, awards and evidence. More complex corrections, including producer and grape composition, remain in the full editor.

The focused correction sends `expectedLinkedBottleIds` and, for a label comparison, `reviewedCaptureId`. The transaction checks the exact physical membership including consumed and removed bottles, source association, wine identity and affected values. A capture identifies evidence compared by an editor. The service does not certify the truth of a reading. The full editor retains the wine and count checks described above. If a legacy value could not be restored, only the full editor offers deliberate replacement.

**Wine changes** shows recorded changes to these six facts across linked bottles and assignments of this individual bottle. The site-scoped `POST /api/bottles/wine-changes` read projects recorded values without private notes or operation inputs. Review a previous value while the current value still matches its replacement, or inspect a previous wine and assign it again. Each save checks the present scope and creates another change. A restoration never rewinds stock activity.

### Adding a wine

When adding a new wine, type the year directly. A blank means unknown. Select “Non-vintage” only when the label says so. Brand and grapes are under “More wine details”. Bottle identifiers, notes and the optional storage position are grouped together. Use the save button to commit. Pressing Enter in a field leaves the draft open.

Manual and photo additions wait for an active comparison before enabling separate creation. If the comparison fails or takes more than five seconds, retry it, search explicitly or choose a separate record. A pending addition with an uncertain acknowledgement retains its original request.

New browser selections include the displayed wine identity at commit. Manual additions and photo imports send `expectedWine`, and reassignment includes `expected.targetWine`. A changed destination requires a new choice. A rejected manual selection returns 422 so the user can edit the draft. Capture and reassignment conflicts return 409. Committed receipts take precedence on replay. Older manual drafts retain their original ID-only selection contract across retries.

On a wine with a single visible source, “Add more” opens an editable confirmation with the same vintage, size, site and location. Pick a source first for mixed sizes or locations. Bottle details also offer this action. The new bottles start with no position note, identifiers or bottle notes. “Add bottles” opens one intake draft. Search the selected site, choose a wine, enter a note and attach label photos in any order. Search terms stay separate from evidence. The intake shows quantity shortcuts for 1, 3, 6 and 12. Changing sites clears the wine selection and position. The quantity and note stay with the draft.

Without photos, a selected wine can be confirmed in place. The button names the count and 750 ml size. “Change size or add details” opens the full editor for another size, splits or individual exceptions. “Enter wine details” opens that editor when no wine is selected. Search terms never become catalogue facts automatically. A confirmed addition offers “Add another” with a fresh quantity and cleared individual facts. Retain a separate unfinished draft if one exists.

“Review latest photos” opens the exact submitted capture when it is ready and present in the current site's list. Otherwise use the review queue. “Save corrections” preserves the reviewed facts separately from the original extraction. Confirm the wine, bottle size, quantity and destination before adding stock. The receipt offers “Add another” and “Correct quantity”.

With photos, “Send photos for review” saves the note and suggested wine ID with the capture. Neither contributes to extraction or confirms stock. Review shows the original note separately and checks the selected wine again. Only a sole same-site match with the chosen ID and a matching known vintage offers direct confirmation by name. Otherwise review the differences and choose explicitly. No extraction or candidate lookup adds stock. A competing import reports the committed quantity and warns if the winning wine choice or allocation differs. The note defaults to bottle one for either method. An explicit saved review can replace or clear it. The original photo intake note remains in Label photos and review. Use [receipt corrections](stock.md#correct-a-receipt) to fix a confirmed count. Check the current facts and explicitly confirm the import.

The same signed-in tab restores unfinished intake for a writable site. “Resume bottle draft” offers to resume or discard an unfinished manual confirmation independently of a pending upload. Before a shortcut sends anything, it records the same recoverable manual draft and operation ID used by the editor. If tab storage fails, it opens the full editor for explicit confirmation and in-memory retry. An acknowledged save clears its own draft immediately, even while inventory is refreshing.

Adding bottles or submitting photos requires an operation ID and an explicit site ID. Repeating the same operation returns its original result; changing its content under the same ID conflicts. The receipt and catalogue writes commit together. A lost acknowledgement must not create additional stock, and deleting the result must not make replay recreate it.

HTTP and MCP bottle, location, wine-window, and critic-review operations share complete domain operations. Their permission guard, mutation, and audit facts commit in one batch. Audit snapshots describe the state at that commit, rather than a later resource read. An unchanged request reports a successful no-op with no invented mutation.

Resource representations keep stored IDs, numeric values, and array elements intact. New-entry validation is separate from reading historical values: an old value outside today's entry limits remains visible for deliberate correction. Browser edits, deletions, and capture actions carry the stored ID in JSON so a dot segment or a long ID can address the same record returned by a read. Focused edits submit changed facts only, preserving unchanged historical values. Neither renaming a site or location nor punctuation within a grape name changes its identity.

### Resolving competing edits

When a move, individual correction, shared correction or reassignment conflicts, keep the open draft and compare it with the latest bottle and evidence. `POST /api/bottles/edit-review` takes the stored bottle ID in `id`. It reads permissions, assignment, linked count and evidence in one batch and only returns the comparison to a current editor or owner. Retry a failed comparison without submitting the edit again.

Keep unrelated changes from both editors. Choose between competing values as complete facts, including the drinking window, vintage and location with its position. Review critic reviews by source and awards by competition, level and year, including additions and removals. Check changed measurements before dropping grapes or copying them into a new wine. Confirm a changed assignment or shared bottle count explicitly. Recheck a previously selected destination before reassigning a bottle. Both wine records survive.

For a focused label or history proposal, compare the latest assignment, count and disputed value alongside the proposal. Review the refreshed bottle list if the fact and assignment still agree. If the source fact or assignment has changed, or the destination needs rechecking, discard and reselect against the latest evidence. A refreshed comparison never submits automatically.

**Update draft** applies decisions locally. A separate save compares the resulting changes against that reviewed record at commit. Another conflict repeats the comparison. Discarding edits is explicit. This recovery lasts for the open form.

## Catalogue Reads

Inventory, wine choices, and captures use server pages with a default limit of 50 and a maximum of 100. Bottle, wine-choice and capture cursors use immutable creation time and stored ID. HTTP cursors remain tied to the caller and filters and are opaque to clients. Inventory pages return summaries, full matching counts, and facets; bottle and wine details load by authorized ID. Wine choices include records with no bottles. Sites and storage locations remain shared lightweight directories.

The browser requests the active area's pages and loads more only on demand. On phones, the inventory heading shows the current stock view. Wines and By location stay visible when filters are closed. The drink queue has its own urgency order. Active filters can be removed individually. Storage groups count the physical bottles shown so far.

`GET /api/wine-inventory` pages distinct wine vintages with matching stock by producer, title and stored identity, or by urgency in the drink queue. Each page reports matching wine and bottle totals. Each wine reports its complete matching count and up to eight location and size combinations, largest counts first. To page these groups, supply the selected `wineVintageId` and a `stockOffset`. Additional bottles remain available in the separately paged chooser via `GET /api/bottles` with the same filters and `wineVintageId`. If just one bottle matches a location and size, its number and position can appear beside that source. A single match opens directly. Bottle details include the current rack path in `storageLocationPath`, read with the bottle so that a change of parent appears even when the rack ID stays the same. Add more uses the selected wine, size and location, with explicit choice for mixed stock. Position notes and individual bottle identifiers stay with the originals.

Counts and summaries reflect the same database read within a page. Later pages reflect live stock. Another person's edits can change sort order or membership between reads. The browser requests a refresh on changed totals, repeated identities or an incomplete final page. A change that leaves counts and ordering consistent can remain unseen until refresh. Wine inventory cursors also bind the UTC year. The two inventory endpoints accept equivalent JSON queries at their `/query` paths for long IDs and tokens.

Free-text search in the browser and MCP matches all whitespace-separated terms in any order. Each term is a literal substring of a stored fact. For example, `etoile Blanc Shelf` can match the producer Étoile, the wine Blanc and a parent location Shelf. A second bottle cannot supply a missing term. Search includes wine, grape, bottle, location, review and award facts omitted from summaries. Punctuation such as `%`, `_`, quotes and brackets is literal.

Discovery folds simple case and common Latin, Greek and Cyrillic accents, including decomposed accents. It does not transliterate or expand spellings such as ß to ss. Named MCP filters retain single-value substring matching. Stored spelling, identifiers, cursor ordering and [identity comparison](../apps/web/worker/api/wine-matches.ts) are unchanged.

### Original label evidence

Bottle details, possible matches and selected wines offer label photos and the retained reading alongside facts recorded at import. A saved human review is distinguished from historical imports where confirmation is uncertain. Selecting an existing wine leaves its shared facts intact. Bottle numbers and notes may apply to only one bottle in a delivery.

`POST /api/label-evidence` pages authorised capture references for a site and wine, optionally including an exact bottle. Both retained ID lists must agree with the completed import. A reassigned bottle keeps its physical evidence distinct from its current wine's captures. The original wine keeps its receipt even with no stock. Missing or contradictory links never infer identity. A visible wine card requests a thumbnail only for a single unambiguous capture with unchanged assignments. If the preview is unavailable the user can still inspect the evidence. Full originals require an explicit action.

### Inventory navigation

The inventory has In stock, Consumed and Removed views. The URL retains the chosen view and its search, site, location, grape, and grouping choices across navigation. Drinking-window filters apply to in-stock bottles. Consumed and Removed show current outcomes. Open [Bottle history](stock.md#bottle-history) for earlier changes and known dates. Restoring a bottle returns that same stored ID to inventory, retaining its location if it still exists.

`GET /api/bottles` defaults to `status=in_stock` with `consumed`, `removed` and `any` as explicit alternatives. `GET /api/bottle-captures` defaults to the action view, which includes processing and review work but excludes imported captures. Compact status reads track known captures independently of the current page. A missing tracked capture can invalidate inventory without being presented as a successful import.

## Location Management

The app must support:

1. creating locations by site;
2. editing location names;
3. deleting locations;
4. listing locations separately from bottle workflows;
5. showing available bottle counts;
6. using a location as the target for new bottle entry.

Deactivate, capacity, and short location codes are not implemented. Parent/child locations are supported; parent edits must stay within one site and cannot introduce cycles.

Deleting a location must set affected bottles and captures to a location-less state while preserving their site association. Child locations become top-level locations in the same site. These changes must commit together.

## Site Management

The app must support:

1. creating sites;
2. editing site names;
3. deleting sites;
4. listing sites with bottle and location counts.

Creating a site by name reuses the sole exact-name site accessible to the user, including a shared site where the user is a viewer, without granting additional permissions. Concurrent requests from the same user for the same name must return the same site. Separately shared sites may have duplicate names; ambiguous name-based operations must require a site ID. Renaming a site retains its ID.

Deleting a site removes its bottles, wine vintages, locations, memberships, and site row. This is intentionally different from deleting a location, because a bottle cannot remain associated with a deleted site.

## Drink Queue

The app must calculate:

1. `unknown` when no drink window is present;
2. `hold` when current year is before `drink_from_year`;
3. `past-window` when current year is after `drink_to_year`;
4. `drink-soon` when within two years of `drink_to_year`;
5. `drink-now` otherwise, when inside or past the start of the window.

The unfiltered drink queue count in the cellar summary opens the full inventory of accessible, unreserved, in-stock `drink-now`, `drink-soon`, and `past-window` bottles. From inventory, the Drink status filter can also narrow an existing search to the queue. The browser shows past-window wines first, then drink-soon and drink-now. Each group sorts by earliest end year, open-ended last, then wine ID. **Review missing windows** opens the Wines view filtered to **No window**, retaining the search and location. Back returns to the queue. The MCP tool `cellar.list_drink_queue` preserves storage order by default. Pass `order: "urgency"` for the same priority order with bottle ID breaking ties within each wine.

## Image and Enrichment Requirements

Photo capture accepts multiple images, stores originals in R2, and runs asynchronous extraction to prepare a draft. Every capture requires deliberate human confirmation before adding stock. Confidence is evidence for review and never authorizes a catalogue write. Manual entry remains available without extraction services.

In the same signed-in tab, switching areas, following an in-app review link or using browser history preserves selected photos and unsaved corrections. Returning to Capture reopens edited reviews by capture ID and checks their current details. Corrections retain the revision they were based on until saved or discarded. The browser rechecks site roles on entering Capture and after a denied capture write. When it learns that write access has been lost, it clears local drafts for that site.

Each capture groups up to four photos of one wine. Once the upload is acknowledged, the next capture keeps the location and resets quantity and position. Extraction runs independently. The review queue offers separate confirmation for each wine, with key measurements, conflicting readings, quantity and destination visible before confirmation.

Recovery is local to the signed-in browser tab and depends on available browser storage. Session storage holds manual and review drafts, upload details and retry identities. IndexedDB holds unfinished photos for recovery for up to 24 hours. Submission, removal and detected permission loss trigger cleanup. Closed tabs can leave unreachable photos until a later startup sweeps expired entries. Reopening the same tab never submits work automatically. If a photo is unavailable, reselect the original files and details to retry an uncertain upload. Check the catalogue before abandoning an unconfirmed operation or starting again in another tab.

One configured extractor supplies label text, field evidence, warnings, and a normalized candidate. The original response and run configuration remain in the extraction artifact. The model's accuracy is not established by schema validation; unsupported or ambiguous measurements must remain reviewable rather than becoming guessed numbers.

New originals belong to their capture and use immutable object keys. Duplicate bytes do not create shared ownership between new captures. Preview transformations happen on read; historical shared assets and stored thumbnails remain valid. Originals remain available for the capture's lifetime and are removed only through explicit capture or site deletion.

Image processing must:

1. store photos in R2, not D1;
2. keep R2 artifacts retryable and D1 as the source of truth;
3. retain candidates and evidence for authorised manual review;
4. durably reserve upload ownership before writing bytes;
5. durably queue object deletion, abort unfinished multipart uploads before deleting their keys, and retry failed cleanup.

If photos are saved but extraction startup is unconfirmed, retain the queued capture and its launch identity. Submission replay, explicit retry, and bounded scheduled dispatch use that same identity. An uncertain acknowledgement must not downgrade started processing or allocate a competing run. The same maintenance pass checks the recorded owner of stale extractions. When that Workflow has ended, a review already saved by its latest run becomes available for confirmation. Otherwise the capture becomes failed and can be retried explicitly. A running or unconfirmed owner retains its extraction. The current Workflow owner and latest run fence finalization; saved review revisions fence confirmation. Historical partial imports are not inferred or rewritten by this lifecycle.

Reviewed stock, locations, and the import receipt commit together. Saving a draft does not add stock. Unresolved label measurements cannot be dismissed by saving an unrelated note; selecting an existing wine preserves that wine's facts but still requires valid physical bottle facts. When a label supplies no size, the review must make the 750 mL default explicit before confirmation.

Trusted wine enrichment from winery pages, technical sheets, Vivino pages, or reviews is desirable but not required for MVP. Any enrichment must preserve source URLs and should not overwrite user-entered facts without review.

## MCP Requirements

The `/mcp` endpoint exposes `cellar.*` inventory and management tools. The [server tool definitions](../apps/web/worker/mcp/server.ts) are authoritative for the available surface. Tools return the exact stored IDs used by HTTP; clients must use those IDs rather than derive aliases from names.

MCP tools must authenticate callers, enforce site membership, return structured JSON, avoid arbitrary SQL, and keep each write scoped to an explicit domain action. Write tools should expose narrow inputs, validate ownership before mutation, report the affected records, and persist audit context to investigate accidental or agent-triggered changes.

MCP read and write authorisation requires valid Clerk OAuth identity plus server-side site membership and domain-action checks. Audit event identifiers stay server-private and are not exposed in tool results. Mutation results return committed before/after facts and affected-record counts.

Manual stock entry accepts either an existing wine ID or new wine details. Each distinct addition uses a fresh operation ID. Retrying the same addition returns its original receipt, including the bottle IDs and affected count. Bottle search defaults to in-stock bottles and accepts `status: "consumed"` to find a bottle to restore.

For `cellar.set_drinking_window`, optional `expected` contains the two observed nullable endpoints `drinkFromYear` and `drinkToYear` and the total `bottleCount` from `cellar.get_wine`. For `cellar.upsert_critic_review` and `cellar.delete_critic_review`, pass `expected` with the same total `bottleCount` and the complete `review` from `cellar.list_critic_reviews`. Upsert accepts `review: null` to require an empty slot for that source. A mismatch rejects the operation without a mutation or success audit. Read the facts again before deciding whether to retry. Existing clients can omit `expected`.

MCP clients can list photo captures, read the original extracted facts and saved draft, and correct individual fields at the revision they read. Omitted fields keep their values. An explicit null clears a field. Correcting the designation updates its extracted copies while independently supplied names stay editable. The browser shows differences between a saved draft and the latest reading. The user confirms the wine and quantity in the browser’s Captures screen before a photo capture adds stock.

The primary MCP client is ChatGPT. Tool results treat `structuredContent` as the canonical data channel and keep textual content terse instead of duplicating serialized JSON.

## Non-Functional Requirements

## Usability

The app should be comfortable on a mobile browser:

1. touch targets are large enough for one-handed use;
2. the capture form is grouped into short sections;
3. bottle management and location management are separate areas;
4. inventory and drink views avoid accidental edit fields except deliberate move/consume controls;
5. desktop layouts use available width without changing the underlying workflows.

Active pages, details, and shared directories own their refreshes. Each failed section keeps its warning and retry action until a current refresh succeeds. A committed mutation is reported as saved even when reloading its data fails; older requests must not overwrite newer queries, actors, drafts, or operation feedback.

## Security

The system must:

1. require authentication for non-health endpoints;
2. store secrets outside source control;
3. enforce membership checks on the Worker;
4. avoid arbitrary SQL or administrative endpoints;
5. validate uploaded images, store them in R2 only for the capture lifetime, and remove them through the durable deletion queue.

## Reliability and Portability

The system should:

1. keep D1 as the source of truth;
2. keep migrations in source control;
3. use explicit text IDs;
4. make future CSV export/import possible;
5. treat AI indexes and OCR output as rebuildable derived data.

See [implementation status](status.md) for current capabilities and the [delivery backlog](backlog.md) for proposed priorities. Detailed capture boundaries are documented in the [workflow rationale](bottle-capture-workflow-rationale.md).

## Success Criteria

The MVP is useful when:

1. adding a normal bottle takes less than 30 seconds after the user knows the wine details;
2. finding a bottle by search or location takes less than 10 seconds;
3. drink queue surfaces bottles that would otherwise be forgotten;
4. a non-technical user can manage sites, storage locations, and bottles from a phone;
5. server-side membership checks prevent cross-site data leakage.

## Location scope

The location picker in Inventory and Drink queue covers all authorised locations, a single site or a location within it. Counts in this picker mean all in-stock bottles at that scope, before applying search, status or drink filters. Hide the picker when there is only one site with no locations. Include descendants by default. Offer **Direct only** for containers and retain exact selections from saved links. Keep a missing selection visibly unavailable until cleared or replaced.

The selected scope survives search, grouping, status changes, reload and opening the drink queue from Inventory. Return to **All locations** to clear it. The global Drink queue shortcut outside Inventory still opens the whole queue. The put-away shortcut and photo work list refer to the entire cellar. A browsing scope never selects a destination for new stock.

On both browser inventory endpoints, `storageLocationId` alone means exactly that location. Add `includeNested=true` with the ID to include descendants. Apply the same restriction to totals, facets, pagination, bottle choices and the stock selection checked at commit. Keep each source group at its actual location. Moving or counting a rack operates on direct contents only. See [stock actions](stock.md#choose-the-bottles).
