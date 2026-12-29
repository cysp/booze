# Guided intake in Booze and Codex

[Terminology](../GLOSSARY.md) · [MCP tools](cellar-mcp-design.md#mcp-tools) · [Six cellar journeys](cellar-implementation-plan.md#13-six-cellar-journeys)

Start with one label. Use what the owner has already supplied. Ask for the one fact or angle that could change the decision. The owner can answer in words, choose a catalogue entry, add unidentified stock or stop. Authority to identify a drink alone leaves inventory unchanged.

## A six-pack in hand

The owner wants six identical bottles in Garage. Farm Red 2020 and 2021 are in the catalogue. Glare covers the year. Ask “Is it 2020, 2021 or another year?” If useful, suggest tilting the label to show the name and year together. Preserve the count and destination. Once the release is clear, skip further questions.

- In the browser, set quantity and location while the label is being read. Enter the vintage inline and choose a release. A suggested match fills the same editor as a manual choice. After saving, the receipt and the next camera action appear together. The next addition carries forward only the location.
- In chat, visible facts can settle the choice without sending a file to Booze. If the owner has already authorised the exact addition, use one [`cellar.register_bottles` call](cellar-mcp-command-design.md#register-bottles). Here `farm-red-2020`, `garage` and `change-7` stand for the IDs and revision inspected.

```json
{
  "requestId": "ba39cbe6-0919-4314-a45f-81bcfab7bee6",
  "expectedRevision": "change-7",
  "entries": [
    {
      "beverage": { "id": "farm-red-2020" },
      "action": { "add": { "quantity": 6, "locationId": "garage" } }
    }
  ]
}
```

Show **Added 6 · Garage** from the [receipt](../apps/web/src/cellar-receipt.ts). **View bottles** filters Stock to those six IDs. Keep them for a follow-up such as “Those six cost $30 each.” Report the addition without calculating a new cellar total. If refresh fails, show that the save succeeded and offer a refresh. Never repeat a confirmed addition.

For a mixed shelf, start in Garage, describe four half bottles, then choose another beverage for two full bottles in Fridge. Select two already recorded unknowns under their intended choice. Preserve their placements. If a new beverage spans several entries, save it first and use its returned ID. Save the bottle entries together and show **Added 6 · Identified 2** with separate links. The next entry starts in Garage. There is no promised total. If the owner says “I see six” and four are recorded, clarify whether six is a count or an addition before changing stock.

### Comparing explicit facts

The [shared comparison](../apps/web/shared/cellar-match.ts) serves the browser and MCP review. Literal stock search can supply leads. For identity compare the complete catalogue, including sold-out releases. A known, explicitly chosen ID bypasses matching.

- Keep names, accents, punctuation, numbers and distinguishing wording. Missing vintage differs from explicit NV. Compare designation, edition and vintage. A number embedded in a name cannot establish a year.
- A possible release needs the product words in order in the subject name and on one cited view. A producer or region can separate those words on a single bottle. A conflicting year in the subject can rule out a release. A supported repeat requires the product phrase intact in both the subject and the cited view. A designation already present in the product name adds no independent evidence.
- The browser and MCP can point to one possible release when its catalogue title finds only that release, the reading confirms any recorded vintage and there is no correction. A conflicting year in the printed text rules out the comparison, except for numbers already explained by the catalogue title. Cite the view that shows the product. The browser offers **Use this beverage** and **Describe as new**. Each fills the draft. Add or Identify saves it. In MCP, `compare` gives the agent a lead to check against the label and catalogue.
- Corrections, broader results and search-only matches leave the choice open. The browser can offer **Compare catalogue** with a filtered list. MCP withholds the comparison ID. An absent ID does not establish that the drink is new.
- Show distinguishing facts for the active choice. When the year is missing and the candidates give different known years, offer a vintage field and a specific angle. Limit side-by-side descriptions to three releases. With more candidates, still ask for a year if every candidate has a known vintage and they differ. MCP signals this with `askForVintage`. Typing filters the candidates locally, even when the printed wording includes an unrecorded producer. Editing the search text takes precedence. Keep further views optional. Stop suggesting identities while the owner describes a new beverage.
- A named repeat requires positive support, no material contradiction and no credible alternative. Check unexplained wording on every view. A back label saying “Black Label” can require comparison even if only one Chardonnay appears. Explicit conflicting strengths rule out a match. Matching ABV alone cannot establish one.
- Keep each subject's regions and uncertainty together. Whole-label details cannot be assigned across several subjects. A region's `image_index` is one-based in the reading's ordered inputs. Coordinates are percentages from the upper left. Booze clips model estimates crossing the right or bottom edge before storing them. A citation must match the stored region.
- Record unresolved identity doubts on the affected subject and reserve warnings for the whole reading. Descriptions of photos and notes about missing values do not veto a match. Doubt about a reported brand, vintage or strength blocks both a named repeat and a new-release suggestion. Doubt about volume withholds only the size hint. Do not combine views marked as different bottles into one suggestion.
- A warning, correction, ambiguous qualifier or incomplete rival can prevent a repeat suggestion. If `reading.catalogueComplete` is false, offer manual search and avoid conclusions about uniqueness or absence. Check the catalogue separately if the flag is absent.
- A full MCP review reports `hasLinkedNotes` instead of returning private note text. Any active note linked to the capture could correct the label, so suggestions stay suppressed until those notes are withdrawn. Check the notes in Booze or, when needed, request the relevant records through `annotations`. A note can concern something else entirely.

For a single clear subject, a new beverage draft can combine wording from cited views explicitly identified as the same bottle. The reader must report the vintage or NV explicitly and the print must support it. A stacked year can occupy two consecutive lines of two digits each on one photo. A year embedded in the proposed product name needs a standalone printed year. Uncited views can contradict a vintage but cannot supply missing wording. Ignore measurements, explicit birth and establishment dates and postcodes following Australian state or territory abbreviations, including across line breaks. Consider four-digit years through 2099.

Browser and MCP use the same suggestion. A suggested vintage uses the catalogue representation, an integer year or `"NV"`. Only the browser editor converts it to text for editing. Choosing a new beverage after comparison keeps the label's description and supported vintage. With a single clear subject and one new row, offer a positive printed size in mL. Both 75 cL and 0.75 L give 750 mL. A split preserves the size and its source. A changed reading requires checking only dependent values. A manually entered size belongs to the owner.

A reading suggests identities. Only the owner can establish that six bottles share one identity. In a mixed case choose each group deliberately. An unanswered choice remains unanswered. Selecting **Unidentified** explicitly leaves the beverage unknown. An extra angle never increases the count.

## Interaction while waiting

**Browser.** [The tab](../apps/web/src/useCellar.ts) keeps owner-scoped edits and interrupted uploads. Keep quantity, placement and manual selection editable. Resolve an outstanding upload before saving. [Label status](../apps/web/src/CellarLabels.tsx) checks one request at a time, pauses while hidden and resumes on return. At five seconds the owner can keep entering details or finish unidentified. **Reconnect to reading** checks the same reading. If a retake or retry made it unavailable, **Review latest choices** reopens the capture. A late reading cannot replace a manual choice or take over the next draft.

**Codex.** Obtain separate authority for transfer, external recognition through Cloudflare AI Gateway and OpenRouter to Gemini, retention and stock changes. A single clear request can cover several. After a fresh, complete import with `selection.readingId` null, go directly to authorised `cellar.recognise` with a fresh UUID `requestId`, the returned `captureId`, `version: selection.version`, `evidenceIds: selection.ids` in order and `predecessor: null`. A typed answer requires no further recognition.

On resume, incomplete publication or uncertainty, check `cellar.read` with `review: { captureId }` or [recover by upload ID](#direct-transfer-from-codex). Reuse pending and ready results. If a full review has `requiresSelection` set to true or lacks a version, use the browser. Retry identical input after a lost response. A deliberate retry after a failed reading uses a fresh request ID and the failed reading as predecessor.

`cellar.recognise` returns `accepted: true`, `captureId` and `readingId` when Booze has recorded or reused the attempt. Provider delivery and completion are separate. Check `result.reading.status`. If `reviewError` is `stale` or `unavailable`, the status is `unknown`. Resume with `cellar.read` as for a pending reading and check that the returned reading ID still matches. If `reviewError` is `resultBytes`, the receipt retains the observed status and a browser `reviewUrl`. These compact responses omit `revision` and `asOf`. A review error alone never warrants a new recognition request.

When several requests share a reading, Booze records each request against that attempt. An exact replay of a recorded request cannot start a retry after failure. If another reading or selection has replaced the accepted attempt, `cellar.recognise` can return the original `readingId` with `result.reading.status` set to `"superseded"`. Review the capture to see the current views and reading before making a choice. Removed photos block replay. Temporary request links expire with their reading.

Earlier Workers recorded only the initiating request. For an uncertain request that may have joined a reading before the upgrade, inspect the capture with `cellar.read` first. A request naming a reading that has since failed could start another paid attempt. Obtain explicit retry authority before resubmitting it.

[Foreground review](../apps/web/worker/cellar-review.ts) returns a ready answer immediately. Recognition and `cellar.read` with `review: { captureId, waitFor: readingId }` check the expected attempt for up to five seconds, subject to cancellation. Checks are spaced up to 1,200 ms apart. Unchanged polls skip catalogue comparison. At the deadline a pending result supplies the capture and reading IDs. Resume with those IDs. A timeout never starts another reading. If the review exceeds the result budget, use the authenticated browser `reviewUrl`.

## One capture behind both clients

An acknowledged capture shares ordered views, the reading and the committed result. Unfinished choices stay in the tab or conversation. A link with `captureId` still requires authentication. Resolve ambiguity about the intended capture before opening it.

### Direct transfer from Codex

1. Use [native file references](https://developers.openai.com/plugins/reference/#define-file-inputs) only for owner-selected photos. If the host cannot supply them, use the authenticated browser picker. Never ask the owner for a URL or base64. A chat copy may differ from the camera original.
2. Send `cellar.import_photos` with a fresh `requestId` and ordered `photos`. Default `purpose: "find"` is temporary and requires a fresh UUIDv7. Use `purpose: "retain"` only for an explicit decision to keep the resulting set. Import always skips recognition.
3. Omit `target` for a new capture. To change an existing one, supply `target` with `captureId`, reviewed `version` and `action` of `append` or `replace`. Send only new bytes. To retake one angle use `replace` with `replaceId` and one new file. An unversioned capture allows replacement with a null version. A joint reading uses the entire resulting selection.
4. After an uncertain upload, check `cellar.read` with `review: { uploadId: requestId }` before reacquiring files. Reuse a published receipt. A pending upload can still finish. Unknown status alone cannot prove failure. Retry only the same request, ordered bytes and destination while valid. Never restore a withdrawn batch. If another edit won, review it before choosing to append, replace or cancel.

The [import adapter](../apps/web/worker/mcp/cellar-import.ts) accepts one to four files up to 8 MiB each. It validates the download host, disallows redirects and uses a shared 15-second download deadline. File names, native file IDs and signed URLs stay out of evidence, programs and receipts. Both delivery paths validate the actual bytes and store originals privately.

### Publish the selection atomically

Upload `purpose` controls retention. Browser upload `mode` independently controls recognition. `read` requests an authorised reading if available. `skip` publishes without one. A first **Keep photo only** saves the original. A temporary follow-up can also skip reading. The absence of a reader leaves manual intake available.

The [upload handler](../apps/web/worker/cellar-media.ts) reserves the ordered batch under the owner and request ID. Retries bind the same bytes, purpose, mode, source and target. Pending files stay private until the [selection](../apps/web/worker/cellar-selection.ts) publishes in one conditional transaction. It checks ownership, the expected version and availability, then records the new order and any pending attempt.

When a known Add includes keeping photos, check the catalogue and location together, import the chosen photos together and save from the successful receipt. On each dependent entry, set `evidence.captureId` to the returned `captureId` and `evidence.selectionVersion` to `selection.version`. Report the write receipt directly. The upload leaves the inspected stock revision unchanged. No intermediate review or subsequent read is needed for this path.

`selection.ids` gives the complete order, while `evidenceIds` lists just the uploaded files. Recovery returns the original publication version even after a later edit. Check the current selection when resuming, changing angles or resolving a stale rejection. A fresh receipt already establishes the order for [immediate recognition](#interaction-while-waiting).

[Workflow dispatch](../apps/web/worker/cellar-reading.ts) and [scheduled recovery](../apps/web/worker/index.ts) share a reading ID. Check the selected inputs before dispatch and publication. A superseded reader cannot become current again. A pending reading explicitly kept with its inputs can complete for that earlier selection.

### Temporary Find

**Find** adds nothing. Temporary views and unkept readings remain available through capture review. Ordinary datasets and the owner export include retained evidence. MCP image viewing requires a retained photo.

| Clock                                         | Behaviour                                                                                                                                                                                                         |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Temporary upload retry                        | The [request UUIDv7](../apps/web/shared/cellar-capture.ts) can be up to 15 minutes old or one minute ahead of server time, including at publication. After that, check status. A new upload needs a new decision. |
| Temporary photos and their readings           | Cleanup expires them together about 24 hours after the last new photo published for that capture. Reads and retries never extend this period.                                                                     |
| Fresh reading requested on already kept views | The unkept reading gets about 24 hours from the first request. Retries share that deadline. The originals stay kept.                                                                                              |

**Keep** retains the selected photos and current reading together, including a pending reading. If the owner wants only the photos and the current reading is temporary, skip Keep and explain expiry. The originals may already be kept. Check the selected IDs in `evidence` for records with `withdrawn: false`. For originals still temporary, the owner can separately authorise a [new import](#direct-transfer-from-codex) of the original files with `purpose: "retain"` and no recognition.

Send `cellar.keep_photos` the reviewed `captureId`, `version`, ordered `evidenceIds` and current `readingId`. Use `readingId: null` only when there is no current reading. A stale request requires fresh review. Keeping a selection copies no files, starts no inference and changes no stock. A kept front and reading survive a temporary back view and joint reading. Only an explicit Keep saves the new set. Expiry cannot reactivate an obsolete version.

For a lasting registration citation, keep the reviewed views and any cited reading **before** registering. A fresh reading of kept photos starts temporary. Confirm retention from a matching Keep reply or a full review. In the review, require `requiresSelection: false`, the authorised version, ordered photo IDs and intended reading ID, and `temporary: false`. A removed view or expired reading can leave the remaining photos kept. Pause the dependent registration if authority or success is unclear. A temporary reading can validate a choice, but the save links only retained originals and omits an unkept reading and region. A later Keep leaves earlier history unchanged.

To remove retained media, review the affected readings in the browser and confirm once. Removal clears linked machine results, preserves accepted facts and history and retries failed physical deletion.

### Resume without unnecessary conflicts

Recover an uncertain [save by request ID](cellar-mcp-command-design.md#receipts-and-recovery) before starting another one. Reopen the [capture review](../apps/web/worker/cellar-review.ts) to see the current selection and previously linked bottles. These links may span several saves. A retake, removed input or changed reading requires review only for a choice relying on it. Preserve independent choices. If evidence disappears, continue manually without another upload.

- **Add** creates physical IDs. **Identify** assigns a beverage to exact in-stock unknown IDs. The [browser](../apps/web/src/cellar-intake.ts) and MCP can combine both in one registration. To correct a known assignment, use `change_bottles` and name the prior beverage.
- Reopening linked photos offers identification. Choose **Use photos for a new addition** only after checking previous results. Reusing evidence with a fresh request ID can add bottles again.
- Put `captureId`, `selectionVersion` and any supporting `readingId` and `region` inside the entry’s `evidence`. A suggested size depends on the reading even for unidentified bottles. The [writer](../apps/web/worker/cellar-prior.ts) checks these dependencies at commit. Temporary views can validate a choice. Only retained originals and readings can be cited durably. A region uses the one-based index in the reviewed reading, even after a retake changes upload order.

## Evidence and limits

The [earlier intake trials](cellar-implementation-plan.md#11-guided-intake) record the native attachment experiment and its scope. The [current verification record](cellar-implementation-plan.md#13g-verification-and-cutover) distinguishes local SDK and browser fixtures from hosted evidence. A fixture reader cannot establish recognition accuracy, latency, physical camera behaviour or client approval prompts.
