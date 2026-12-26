# A cellar interface for Codex

Design baseline for a personal cellar, based on `192894a`. The [agreed next revision](cellar-implementation-plan.md#12-one-cellar-write-path) supersedes the earlier interaction, write, instruction and retention decisions below. The [implementation checklist](cellar-implementation-plan.md) tracks progress and verification. [Pre-switch behaviour](product.md) and the [browser redesign](cellar-design.md) provide cases to test.

Codex is the steward. It interprets conversation and media, investigates sources, writes JavaScript and decides what needs attention. Booze recognises labels, supplies authorised records and commits validated changes. The web browser supports the complete photo-to-stock workflow independently. A fresh conversation reconstructs the current picture from the cellar. This design needs no second agent, A2A service or synchronised conversation history.

The first release serves one personal cellar. Configure one exact Clerk subject and one existing site ID on the server. On every request, including uploads and retries, match the verified subject to that configuration and the stored user. Require the user to be the site's only member, with role `owner`. Use the stored IDs verbatim. Never provision a user or infer a site from a name, slug or membership order. Keep other sites separate and review any additional or shared sites before conversion. No client selects a cellar or manages members. Record who initiated a change and which client submitted it. Keep descriptive metadata, storage instructions and access decisions separate.

Before adding a stored concept, workflow or tool, name the decision, fact or guarantee that would be lost without it. Let Codex derive the rest. Apply the same test to proposed simplifications, especially where they affect access, evidence or recovery.

## Design at a glance

| Decision                                   | Design                                                                                                                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| How does Codex work with the cellar?       | [MCP tools](#mcp-tools) support Code Mode reads and writes and viewing retained photos.                                                                                                                                              |
| How does a change become permanent?        | [Two action forms](#two-action-forms) share validation, server-assigned IDs and atomic writes. Codex requests a [stateless preview](cellar-code-mode.md#reviewed-writes) when the consequences need review.                          |
| What does the cellar remember?             | [Six durable concepts](#which-records-need-their-own-lifetime) support one [cross-beverage catalogue](cellar-data-standards.md#one-catalogue-across-beverage-types). The committed changes supply the history.                       |
| What works without Codex?                  | [Browser intake](#add-bottles-in-the-browser) supports camera recognition, search, manual entry, correction and confirmation. Codex can [evaluate recognition](cellar-recognition.md#private-evaluation-with-codex) outside the app. |
| How do we protect the existing collection? | [Preserve the existing cellar](#preserving-the-existing-cellar) and check the [end-to-end trials](#end-to-end-trials) before switching over.                                                                                         |

## Start with what is here

For six previously uncatalogued bottles, the owner gives a quantity once. Codex or the browser creates one action per physical bottle. For example, this write program puts six on an existing shelf.

```js
() =>
  Array.from({ length: 6 }, () => ({
    kind: "create",
    type: "bottle",
    fields: { locationId: "garage" },
  }));
```

Use empty fields for an unidentified, unplaced bottle. Booze assigns each ID. No purchase, delivery, date, supplier, price, size, location, photograph or beverage identification is required. “There are six on this shelf” during a count records an observation. Reconcile it with existing stock before adding anything.

Keep acquisition details out of the ordinary add flow, bottle summaries, completeness checks and steward agenda. If supplied, preserve even a partial recollection such as “a gift from Sam” on the relevant bottles. Keep supplied prices and dates with the evidence. Codex can interpret purchase documents without a purchasing subsystem. An old invoice can be linked to existing IDs later without adding stock, changing its placement or asserting a new arrival. Explicitly reported arrivals can have a date without a purchase. Recording time alone never establishes arrival, purchase or age.

Stock counts and recommendations work across the entire collection regardless of purchase history. Financial analysis states its coverage and currency. Unknown cost contributes neither a zero nor an inferred price. An explicitly recorded zero is known.

Check this distinction with one sequence. Catalogue six unrecorded bottles with no other facts, lose the response and resume in a fresh conversation. Find the original six IDs. Count the same six again and identify two. Attach an old invoice covering those two. Open and finish one. Expect five in stock, one consumed, four still unidentified, two linked to the invoice and no outstanding purchase questions. If the invoice cannot be matched confidently, retain it separately and leave the links unresolved.

### Pick up a mixed case tomorrow

“I expect twelve. Put these away this weekend.” Preserve that instruction as an owner note with the relevant photos. It creates no stock. As the owner confirms additions, link those specific additions to the note in the same commit. Several additions may refer to one note. An unrelated addition five minutes later contributes nothing.

Suppose eight are confirmed, five placed and the last reply lost. In a new conversation Codex finds the committed IDs and reports eight recorded, three awaiting placement and four still expected. Confirm what happened to the four before recording anything. Count what was added even if a bottle has since been drunk. Exclude voids. Never infer a delivery from timing or turn a missing location into a task. There is no delivery record, progress counter, completion state or put-away flag.

## Add bottles in the browser

The owner can photograph, recognise, review and add bottles with Codex disconnected. One addition form accepts a search, a short manual description, photos or a combination. Preserve the count and placement as the owner switches between them. The browser sends typed actions to the same trusted service used by MCP. Browser recognition runs independently of Code Mode. Manual entry and repeat additions remain available during a recognition outage.

| Starting point        | Browser behaviour                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A familiar bottle     | **Add more** opens an editable confirmation. Reuse the chosen beverage and, where unambiguous, size and location. Never copy a number, lot, position, reservation, opening or personal note.                                    |
| A bottle in hand      | Photograph the front, back or other useful details. Review the suggested identity alongside the original images, correct any reading, select an existing beverage or create a new one, and confirm the addition in the browser. |
| A new beverage        | **Add bottles** lets the owner search, choose an existing record or enter a new description. Save new catalogue and physical records together. Search text alone makes no catalogue claim.                                      |
| An uncertain identity | Enter the count, optionally choose a location and attach evidence, then explicitly add unidentified bottles. They count immediately. Later recognition or Codex review can identify those same IDs.                             |

Show the quantity, identity or “Unidentified”, known size and destination before saving. For a new beverage accept a meaningful description alone. Offer optional details appropriate to the drink. Keep purchase details out of the main form. One press of **Add 6 bottles** authorises the displayed addition. Begin a fresh operation only for a deliberate new save. A photo by itself never creates inventory.

Open **Stock** first unless this tab has unfinished intake, a lookup or a save to recover. Lead with the beverage name and vintage, sorting by producer or brand and then by release. Use the catalogue’s producer styling for display without changing the recorded text. Default to current stock. Past stock includes consumed and removed bottles. A void is visible only by exact bottle ID.

Search Stock and the intake catalogue in any word order, ignoring case and accents. Include recorded origin and grape varieties. Bare four-digit years must occur in the release. In Stock, a number followed by mL matches that exact volume. Standalone “opened”, “reserved” and “unreserved” refer to bottle state. In Add bottles these remain catalogue words. All terms must match the same bottle or catalogue entry. Search alone never identifies a label. Open an exact photo match by catalogue ID, even when a producer name contains a year.

Distinguish colliding catalogue titles using origin and varieties, then the catalogue ID if necessary. Keep the same labels in selections and confirmations. If a new search excludes an intake selection, preserve the choice and pause saving until the owner keeps it or changes the selection.

Filter physical bottles before grouping them by catalogue record, size and status across locations. Keep unknown sizes together within their own group and unidentified bottles separate. Show overlapping opened and reserved counts. Unreserved includes opened bottles. Show differing drinking windows without choosing between them. Photos can cover an entire addition.

**Locations** lists every location, including empty ones, and counts unplaced bottles separately. Selecting a location opens its complete current stock with previous filters cleared. Within a release, group matching bottles by location. Use recorded markings and status to distinguish them, numbering otherwise identical choices only within that list. To make a change, choose one physical bottle by its stable ID.

Keep the selected bottle’s recorded identity, location and distinguishing details visible in its action sheet. Show one action at a time. Confirm consumption separately, with identity correction closed. Closing or changing bottles must discard unfinished actions.

**Find by photo** starts a temporary lookup from Stock. **Add bottles** opens intake with the camera as the primary action. Keep quantity, location, search and manual entry available, including when camera access is denied. Skip the method and beverage type pickers. The owner can select a beverage and save while recognition runs. Preserve that choice. A later contradiction is evidence for review and cannot replace the selection, alter confirmed stock or add another bottle. After success retain only the visibly selected working location. Reset the quantity to one and clear the beverage, photos and individual details.

Keep edits recoverable locally for the signed-in owner. Resume the same photo review directly. Ask before replacing an unfinished draft with another addition or review. Require retry or cancellation of an interrupted upload first. Commit corrections and the stock decision together. Unsubmitted choices stay in the current tab or conversation. Other clients can reopen retained evidence and inspect recorded stock. Retain the retry key and exact submitted actions through an interrupted save. Resolve an uncertain reply against that operation before sending anything new. A stale selection keeps the draft editable and requires fresh review. A successful save returns the actual IDs and clears that submission, even if refreshing the inventory fails.

The browser also supports finding stock, quick moves, drinking, reservations, inspecting evidence and correcting records. Leave investigation, multi-step reconciliation, research and recommendations to Codex. The browser needs no matching screen for each conversation.

### Shared image recognition

Keep improving Booze's [existing recognition workflow](bottle-capture-workflow-rationale.md). The browser requests recognition after a successful photo upload. A lost upload reply can leave an original without a reading. After reconnecting, retry the pending upload or open **Photos** to inspect the retained submission. Use **Retry recognition** for a missing or failed reading and **Read again** for a deliberate replacement. Opening the camera alone sends nothing. Retaking a photo, adding a view and moving to the next bottle must be distinct. A retake supersedes an input. An extra view extends the same submission. Each changed input gets its own request ID. A retry of unchanged input reuses its request ID. Cancelling a submission prevents late results from reopening it or adding stock.

Follow the submitted ID directly. Show the result in place without a trip through the queue. After acknowledgement, the owner can photograph the next beverage while earlier readings are pending. Keep the location visible and reset quantity and bottle-specific details. An earlier result must leave the new form and camera focus alone. Support individual and collective review, preserve corrections across retries and keep failed submissions discoverable.

Use the latest photo’s `recordedAt` in each submission to show recent submissions first. This is the time the original was recorded in Booze. Preserve sequence and view order inside each submission. Use the reading’s ordered `evidenceIds` for its image positions. When “the last photos” could refer to multiple submissions, compare the labels and ask before making changes. A stable sort by ID conveys no chronology.

Derive the review queue from the available images, current processing attempt and any committed addition. These facts can change independently. A capture with six recorded bottles and a failed reading should offer **Retry recognition** and **Identify 6 bottles**. It must never return to **Add 6 bottles**. Exclude voided bottles from identification, including restored selections. A capture stays claimed even when no eligible bottles remain. Avoid a single lifecycle flag that tries to encode all these combinations.

Keep three questions separate.

1. **What is visible?** Read the images independently of catalogue suggestions, notes and search terms. Prioritise identity, distinguishing wording, size, barcode, lot and individual markings. Preserve readable text and visible supplementary facts. For retained images, store the reading as an immutable machine observation with field evidence, uncertainties and model, prompt and schema versions. An unreadable vintage stays unknown. Producing a complete beverage record is outside the recogniser's job.
2. **Which beverage is it?** Match against the current catalogue when reviewing. Use scoped identifiers, previous photographs and confirmed corrections. Show supporting evidence and relevant differences such as another vintage or an obscured designation. Keep what the owner previously confirmed distinct from what this photograph shows. Selecting an existing beverage leaves its shared facts intact. Keep the decision, evidence and explicit rejections. Discard incidental rankings.
3. **What is being added?** The owner can review first or explicitly add unidentified stock immediately, even while recognition is pending. Confirm quantity, known size and placement independently of recognition confidence. After addition, use the same screen to identify the recorded IDs. Never offer to add them again.

Use the same first reading for wine, whisky, sake, beer and other drinks. Suggest a [beverage classification](cellar-data-standards.md#reference-vocabulary-and-wine-releases) only where the label supports it. Unknown or ambiguous types can proceed. Leave specialised interpretation to Codex.

Keep one trail of evidence across both clients. Codex can use Booze's reading, inspect an original independently and propose a correction. Show that interpretation in the same browser review with its source. Codex handles external research such as producer technical sheets, critic scores and vintage-specific details. Cite the source and beverage concerned. A web finding never becomes a transcription. The browser remains usable without a second model pass or a research service.

Reuse the reading when reopening a review, searching again or correcting an interpretation. A catalogue change requires fresh matching only. For another angle, read the new image and combine compatible evidence. Keep contradictions visible. Reread the set together when image relationships are unclear. An explicit retry or deliberate reprocessing with an improved recogniser can produce a new observation. Keep earlier cited readings and human corrections intact. Never run recognition automatically merely because a new model is deployed.

### Recognise a repeat or find a bottle

One recogniser serves **Add bottles**, **Identify** and **Find a bottle**. Carry the owner's intent through capture and review. Adding confirms new physical stock. Identifying confirms a change to the selected existing bottle IDs. Finding shows the candidate beverage, stock counts, actual locations, reservations and recorded assessments. It creates no stock. Offer inspection, movement or consumption through the usual stock selection rules. An identical label, barcode or lot may identify the beverage while leaving the physical bottle ambiguous.

**Find a bottle** is transient by default. Keep the image and reading available during the lookup. Unless the owner chooses to save the evidence, add bottles or document a correction, expire temporary files and processing state. Leave no permanent scan history, annotation or review task. A stock action from a lookup records its own effects without silently keeping the search photo. Saving the evidence reuses the existing image and reading.

For a strong repeat in **Add bottles**, show the photograph, full distinguishing name, vintage or edition, quantity, size and location together. Offer a single named confirmation even when the owner did not preselect the beverage. Keep the alternative to change it. Require positive agreement on the distinguishing details and no unresolved contradiction. One search result or high model confidence alone is insufficient. Recheck the reviewed facts at save.

Start with one photograph. Accept extra views voluntarily. Request another view only to resolve a material uncertainty. If “Black Label” distinguishes two otherwise similar wines and the relevant area is obscured, show the alternatives and ask for that part of the label. If glare hides the year, request a different angle. Derive this guidance from differences between candidates and the reading, without an extra model call.

The [guided intake implementation](guided-intake.md) lets either client start, resume and complete a capture. [Phase 11](cellar-implementation-plan.md#11-guided-intake) separates native import, recognition, stock changes and photo viewing.

Keep review compact. Show only distinguishing facts, unresolved conflicts and the proposed physical addition by default. Expand other fields for inspection or editing. The owner can always correct the reading or leave the identity unknown. Supplementary details can wait for Codex.

Start with scoped identifiers, catalogue facts and confirmed readings to retrieve comparable examples. Show relevant prior photographs with their original subjects. Avoid a dedicated visual index or trained personal model until a measured failure justifies one. An old correction informs matching without rewriting what a new image shows.

The browser commits an **Investigate later** instruction with the addition or identification and links it to the retained evidence. For a transient lookup, make the decision to retain the evidence explicit. A fresh Codex conversation can find the instruction, inspect the images, saved readings and corrections, then research only the outstanding questions. No message is sent and no task service is needed.

### One stock addition per capture

For a photo addition, supply one capture ID on the request. Booze binds every new bottle in that write to the submission in the same commit. Keep unrelated additions in separate writes. Check that link when immediate addition races review. Even if the clients used different retry keys, return the winning result and surface any differences in requested stock. Never report unrelated actions in a losing request as committed. Another angle or a new recognition run cannot reopen a completed addition. A deliberate new intake of the same beverage remains possible. Image equality alone cannot establish that two additions are the same.

The capture ID identifies a submission, including any additional views. Keep its working state while processing or review is outstanding, including identification after an early addition. Once resolved, retire the working state. Resolve references through the retained evidence, annotations and committed operation. Preserve the link that prevents a duplicate addition even if the original media is later removed.

### Mixed photographs

Extend today's [single candidate and warning](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/bottle-extractor.ts#L124) to multiple suggested beverages in one image. Each suggestion points back to the supporting images or regions. Link corrections to their subjects and evidence. A recognition retry may reorder or split suggestions, so never apply a correction by list position. Keep visible quantity separate from confirmed quantity. A back label may give a second view of an already counted bottle. Never sum detections across angles. Ask for another view when it would distinguish plausible matches.

For a new mixed case, review all groups and confirm the physical total once. Four bottles of A, three of B, two of C and three unidentified become twelve individual additions in one operation. Link each accepted reading to its supporting region and affected IDs. A failed validation adds none. Keep the review and photos available. Resolve unknowns later by updating those IDs. Avoid per-group import states and receipts.

For example, six bottles were recorded before recognition finished. A front photo shows three of one wine, two of another and a partially hidden bottle. A second angle shows two of the same labels. Present the proposed groupings for review. If the owner confirms five assignments, update only those five IDs. Leave the sixth unidentified, with its evidence available to both clients. The physical count stays six.

### Improving recognition

Evaluate the image reading, catalogue match and browser decision separately. Codex can [replay retained readings](cellar-recognition.md#private-evaluation-with-codex) outside Booze using the same evidence and stock records available for cellar maintenance. Ordinary corrections and a sample of apparently successful additions supply feedback. The browser needs no evaluation controls or extra questions. [Testing fewer photographs](cellar-recognition.md#how-many-photographs-help) or a new reader with fresh inference requires separate approval.

Keep model choice and prompts in engineering configuration. Record the versions used for a reading. Follow the [reader selection criteria](cellar-recognition.md#decision-procedure). Both clients share one production reader. For OpenAI, use [Cloudflare AI Gateway with the provider key stored in Cloudflare](cellar-recognition.md#openai-through-cloudflare-ai-gateway). Changing the reader leaves accepted facts intact. At the owner's request Codex can check earlier labels and propose specific corrections through the ordinary write path.

## MCP tools

| Tool                   | Input                                                                                            | Result                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `cellar.read`          | Schema discovery, lookup by ID, a program over selected datasets or a write preview              | Types, a record, a bounded result or reviewable effects with a comparison key |
| `cellar.write`         | An inventory program or guided change with revision and retry key, or a request to keep a lookup | A stock receipt, media receipt or rejection                                   |
| `cellar.import_photos` | Ordered native file references, retention choice, retry key and optional selection target        | Capture, new evidence IDs and ordered selection                               |
| `cellar.recognise`     | Current ordered photo IDs, selection version, prior reading ID or null and retry key             | Capture and reading IDs for the accepted request                              |
| `cellar.view_photo`    | An evidence ID and size                                                                          | An authorised preview or original                                             |

Keep binary content and temporary credentials out of programs. Either client can request [recognition of existing photos](guided-intake.md) and receive the capture and reading IDs. Only an explicit Keep request promotes a temporary lookup. Use `cellar.read` to inspect the capture, readings, match suggestions, saved corrections and linked stock. Observations may cite regions and video time references without requiring video recognition.

Only `cellar.write` can change stock through MCP. Bind retries to the requested selection, purpose and ordered content digests. Exclude expiring URLs, file IDs and filenames. Repeating the same request under the same owner and request ID recovers the evidence and capture without starting another recognition run. Reject different inputs under that ID. Staged media have a separate lifetime because an upload can precede a decision to catalogue anything.

### Candidate wire contract

The browser sends multipart files directly. Codex uses [native photo import](guided-intake.md#direct-transfer-from-codex) when supported. Discover photos and results via the `evidence` and `readings` datasets, then request authorised images with `cellar.view_photo`. A beverage assignment may cite `fields.readingId` only for the current reading of the linked stock or the submission being claimed.

Each tool takes a JSON object. The variants below are mutually exclusive. A program is a JavaScript function supplied as a string.

```ts
type Dataset =
  | "history"
  | "readings"
  | "evidence"
  | "annotations"
  | "beverages"
  | "purchases"
  | "locations"
  | "bottles"
  | "operations"
  | "reservations"
  | "assessments";
type Program = {
  datasets: Dataset[];
  code: string;
};
type Change = Program & { requestId: string; expectedRevision: string; captureId?: string };
type Read =
  | { schema: Dataset[] }
  | { dataset: Dataset; id: string }
  | Program
  | { preview: Change };
type Write = Change & { expectedEffects?: string };
type ViewPhoto = { evidenceId: string; size: "preview" | "original" };
```

Use a UUID for each new write and the original UUID for its retry. A data read returns `{ revision, asOf, coverage, result }`. The [read and write definitions](../apps/web/worker/mcp/cellar-read.ts), [photo viewing](../apps/web/worker/cellar-media-api.ts) and [native import](../apps/web/worker/mcp/cellar-import.ts) generate the descriptors and output schemas served by `tools/list`. `cellar.view_photo` returns `{ evidenceId, size, contentType, sizeBytes }` for the representation served. Keep image bytes in the first image block and mirror only the metadata in a [JSON text block](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content).

Each `cellar.read` variant declares its own properties, required fields and rejection of extras. Keep the root properties for clients that inspect the outer object. [Codex discovery](cellar-implementation-plan.md#01-prove-the-client-boundary-first) can render a branch containing only required keys as an unknown map. Generate the branch fields from the same runtime contract. The query field is `code`, for example `{"datasets":["bottles"],"code":"({bottles}) => bottles.length"}`.

This is a custom application of [Cloudflare Code Mode](https://developers.cloudflare.com/agents/tools/codemode/). The model can combine data inside one guest and return a compact answer. Cloudflare's [MCP wrappers](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) expose a single code tool or search and execute. Keeping reads, saves and photo viewing distinct lets the client present their different side effects and approval requirements, as recommended in [OpenAI's tool design guidance](https://developers.openai.com/plugins/plan/tools/). The host retains authority over all writes. [Strict function calling](https://developers.openai.com/api/docs/guides/function-calling/#strict-mode) is a separate model API setting. The MCP server validates each input itself.

### Who assigns IDs?

Mainline already [creates bottle IDs in the trusted host](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/api/catalogue.ts#L359) and [checks retry input on additions](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/addition-receipts.ts#L19). Extend this separation to the entire cellar. The trusted host assigns every permanent ID, including IDs for stock, catalogue entries, annotations, media, captures and committed operations. Neither browser forms nor generated code can set or replace a record ID. Reject unknown fields, client-specified primary keys on creation and attempts to change IDs, ownership, attribution or revision. An existing ID can identify an update target or related record after an access and type check. A missing update target is an error. Never insert on an update miss.

Three different references serve different lifetimes.

| Reference          | Who supplies it?                                             | What survives?                                                                                |
| ------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Existing record ID | Booze returns an opaque ID, the client cites it              | The same ID throughout the record's life                                                      |
| `{ created: 0 }`   | Either client points to the first action in this request     | A typed relationship to the actual ID after the write succeeds                                |
| `requestId`        | The caller supplies a fresh UUID for retrying one submission | A scoped retry lookup on the receipt, never a primary key or an input to record ID generation |

Scope retry matching to the authenticated owner and tool. Store a fingerprint of the retry key alongside the input fingerprint. Exclude the raw key from cellar data and history exports. Use a separate server-generated operation ID for history. [External identifiers](cellar-data-standards.md#external-identifiers-and-physical-stock), bottle numbers and imported IDs are descriptive evidence. They cannot select an internal ID for creation.

### One write and its recovery

1. Read the cellar revision with the relevant records. Even a write with `datasets: []` needs it. For just the revision, read with `{ datasets: [], code: "() => null" }`. When relying on recognition, cite the exact reading and saved correction used in the decision.
2. Choose a fresh retry key. Before running a write program, check current access and look for the recorded result under that key, including a successful no-change result. Identical input recovers the original result even if the revision has since advanced. Different input conflicts. Compare the complete request including any expected effects, without executing its code.
3. For a new request, check the revision, run the program over a consistent snapshot and validate the complete action list. Browser actions enter at the same validation step. Compute all effects, including indirect changes. Check any [preview comparison](cellar-code-mode.md#reviewed-writes). Reject the entire request if any action or precondition fails.
4. For a change, allocate fresh server IDs and resolve local references. Recheck the guards and apply the validated changes, advance the revision and save the operation in one transaction. Record the owner, client, time, retry and input fingerprints, base and resulting revisions, affected IDs and before and after facts. Return the operation ID, revision, created IDs by action index and a compact summary. The operation is both the receipt and the history entry.
5. After an uncertain reply, repeat the identical write. If the operation ID is known, read `{ dataset: "operations", id: operationId }`. A fresh conversation can inspect recent operations and attachments. Absence on a read may mean the original request is still running. Never start a replacement addition with a fresh key merely because the reply was lost.

Simultaneous requests can compute independently. Only one transaction can win for a scoped retry key. On conflict check the authorised winner before reporting a stale revision. Only the winning result survives, even if one execution selected nothing and the other produced changes. If all references are lost, resolve ambiguity explicitly. Content equality cannot distinguish two genuine identical additions.

Booze keeps no pending write. An interrupted discussion can be reconstructed from current records and owner instructions.

### What makes a review stale?

Every committed change to inventory or accepted knowledge advances the cellar revision, including an owner's saved correction. Upload progress, generated readings and operation bookkeeping do not. Pin the exact reading and reviewed correction used for a photo decision. Check the references during validation and again in the transaction. If a newer reading supersedes that suggestion, ask for fresh review of the affected decision. Never substitute a different reading under an existing approval.

For example, a new photograph of a Shiraz can finish processing while a move of twenty unrelated bottles is awaiting confirmation. The move remains valid. A second reading that now suggests 2021 instead of 2019 invalidates an uncommitted identification relying on the earlier reading. It cannot rewrite an already accepted vintage. An explicit addition as unidentified depends on the capture and count alone.

## What Codex sees

The read description lists the datasets and gives one example per read form. `read({schema: ["bottles", "beverages"]})` returns the requested array types with units and null meanings. Use the write descriptor for action forms. The browser and generated actions share runtime validation. A known record or operation can be read by exact ID without running a program.

The host provides typed arrays linked by stable IDs. Select datasets explicitly. Within that projection, all authorised rows are available by default. Include historical and unidentified stock. Include counts by dataset in the host envelope. Exclude credentials, private operational logs and media bytes. See [domain sources](cellar-data-standards.md).

Supply personal notes and financial facts only when explicitly requested. Apply that rule to before and after values, warnings and history too. The operations dataset identifies affected records without exposing raw submitted programs. With only inventory selected, expose whether a reservation exists and whether a bottle is eligible for automatic allocation. Keep the reason private.

For example, ask “By location, how many unreserved bottles have at least one current assessment of their beverage suggesting I drink them by 2026?” Select bottles and assessments. Count each bottle once even when several sources agree.

```js
({ bottles, assessments }) => {
  const due = new Set(
    assessments
      .filter((a) => {
        const end = a.drinkingWindow?.toYear;
        return a.current && a.subject.type === "beverage" && end != null && end <= 2026;
      })
      .map((a) => a.subject.id),
  );
  const counts = new Map();
  for (const b of bottles) {
    if (b.status !== "inStock" || b.reserved || !due.has(b.beverageId)) continue;
    counts.set(b.locationId, (counts.get(b.locationId) ?? 0) + 1);
  }
  return Array.from(counts, ([locationId, count]) => ({ locationId, count }));
};
```

A missing location remains a separate group. The host reports dataset completeness separately from the program's answer. For large results, return a typed limit error with counts and options to narrow the selection. Never silently sample. If the selected datasets exceed the execution budget, report which limit was exceeded. Measure real demand before building partitioned execution. Arbitrary programs cannot in general be split and recombined safely.

## How changes work

For “Move the three bottles I selected to the fridge”, the full `cellar.write` request uses the IDs and revision from the read. The program needs no additional data.

```json
{
  "requestId": "35f296c2-0229-47f7-9dd1-d54f73434a28",
  "expectedRevision": "r41",
  "datasets": [],
  "code": "() => ['b6', 'b9', 'b12'].map(id => ({ kind: 'update', type: 'bottle', id, fields: { locationId: 'fridge' } }))"
}
```

For “Move all unreserved bottles on shelf A into the fridge”, request `bottles` and compute the selection on that revision.

```js
({ bottles }) => {
  return bottles
    .filter((b) => b.locationId === "shelf-a" && b.status === "inStock" && !b.reserved)
    .map((b) => ({ kind: "update", type: "bottle", id: b.id, fields: { locationId: "fridge" } }));
};
```

Validate the request and any expected effects even when the result is empty. A [successful no-change result](cellar-code-mode.md#retrying-a-successful-empty-selection) settles the retry key without advancing the revision or appearing in change history. For a nonempty list the host checks the exact bottles, access and destination, computes before and after facts including cleared positions, and flags marked or reserved bottles. Codex highlights conflicting instructions and asks before acting on protected bottles. No generated summary or approval flag carries authority.

On a definite revision conflict, Codex rereads the relevant records and reevaluates the instruction. An unrelated edit can leave a routine move safe to retry with a fresh request. If the target or consequences changed, clarify the intent. For reviewed work, repeat the preview against the current revision and ask again if the material effects differ. Never just replace the revision. Resolve any uncertain write outcome first.

### Keep selection in JavaScript

Use Code Mode for matching, joins, ordering, quantities, spatial descriptions, duplicate investigation and composing actions. The host receives concrete IDs. It validates eligibility and computes the consequences. There is no second language for selectors, predicates, loops or scripts inside actions.

For “I drank one”, Codex checks the whole relevant selection. Ask when vintage, size, location or individual details leave several plausible choices. For a single source of interchangeable bottles, pick by stable ID. Acquisition dates play no part. A shared addition, similar appearance or lack of identification cannot establish interchangeability.

Booze exposes automatic selection eligibility without revealing private note text. Exclude opened, reserved, numbered, individually annotated or positioned bottles from automatic allocation. Record whether an ID came from an allocation or from identifying a specific physical bottle. The host rejects an ineligible allocation. An explicit whole-rack move can include marked bottles and keeps reservations. Any removal or void of a reserved bottle requires an explicit `reservedFor: null` alongside the decision in the same update. A gift, sale or loss follows the same rule as consumption. This tightens [mainline’s handling of an explicitly selected gift](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.test.ts#L159).

### Two action forms

Use `create` and `update` for all user edits from Codex and the browser. Validate each action against its record type and current facts. Accept at most one update per existing record in a write. Codex combines compatible edits before submission. Reject overlapping targets even when both updates agree. Check the resolved record identity so two views of the same annotation cannot bypass this rule. See the [overlapping selection case](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.test.ts#L184).

| Form                                   | Meaning                                                                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ kind: "create", type, fields }`     | Create a beverage, location, bottle or user annotation. A bottle starts in stock unless an explicit historical outcome is supplied. The host supplies identity and attribution. |
| `{ kind: "update", type, id, fields }` | Change named writable fields of an existing record. Omission preserves a field unless a documented consequence applies. Null clears an optional value.                          |

**No upserts.** Codex can search for a match before writing. A create either inserts a fresh record or fails. Never convert it into an update or silently reuse a matching name, barcode or external identifier. An update can only affect the specified existing record. If another client creates a likely match first, the revision check gives Codex a chance to reconsider. Replaying a committed request returns its actual result without repeating either action.

Keep evidence upload, machine readings and operation creation under host control. Preserve earlier versions and attribution for revisions. Reject arbitrary paths, expressions, raw status edits and updates to historical versions.

**Historical stock.** “We drank this years ago” can create a bottle with `fields: { removal: { outcome: "consumed" } }`. Its first recorded state is consumed. It contributes to drinking history once and never appears in available stock. Leave unknown dates unset. Do not invent an acquisition, an earlier in-stock period, a current placement or a reservation. A tasting can point to the earlier creation in the same write. If the bottle already exists, record the removal against that ID.

**Lifecycle rules.** An update can express one specific lifecycle decision alongside compatible edits. The host derives the resulting status. A removal supplies an outcome and optional occurrence date. A void cites the mistaken addition and requires an eligible in-stock bottle. A restoration cites the removal or void being corrected and requires that it still explains the current state. A withdrawal cites the version being withdrawn and cannot strand a current reference. Preserve the original decision and record the correction separately.

**Removing superseded beverages.** After reassigning bottles, submit a separate batch of beverage updates with `fields: { delete: true, discardNoteIds: ["note-id"] }`. Review the preview and supply `expectedEffects`. Every bottle status blocks removal, including void. So do assessments, observations and instruction notes, even when withdrawn. Explicitly list each ordinary note whose sole subject is the deleted beverage. Shared notes keep their remaining subjects and must have at least one. The server never infers which text came from extraction.

The transaction removes the current rows and records each change, including links removed from shared notes. In history, `after: null` means deletion. Prior assignments, assessments, note text and attribution remain in the immutable audit log. Public history retains evidence references and excludes note bodies. This operation cannot erase evidence or history.

**Restoration.** Recover the previous location, position and reservation from the operation being corrected where they remain valid. Preserve unrelated later edits. Preview any restored protection or placement. If the location has disappeared or a subsequent decision conflicts, Codex asks about the unresolved facts before proceeding. An explicit choice of unknown placement is valid. A historical creation has no earlier stock state to restore automatically.

For example, the owner drank bottle 9 but originally recorded bottle 6 as consumed. Codex reads the original consumption and verifies both identities. One write corrects both records. These example IDs stand for existing records returned by Booze.

```js
() => [
  {
    kind: "update",
    type: "bottle",
    id: "b6",
    fields: { restore: { corrects: "op-drink-6", reason: "Wrong bottle" } },
  },
  {
    kind: "update",
    type: "bottle",
    id: "b9",
    fields: { removal: { outcome: "consumed" } },
  },
];
```

Keep the original consumption and link its correction. If the owner supplied a drinking date, carry that date to the correct bottle. The correction time alone says nothing about the drinking date. If bottle 9 is ineligible or the cited removal has already been reversed, apply neither action. The inventory total alone cannot verify this correction. Check both IDs and their histories.

To retract a mistaken count, update the observation with `fields: { withdraw: { corrects: "op-count", reason: "Wrong shelf" } }`. The count leaves the current view and remains in history. No bottle changes. To correct an extra bottle on receipt, update that bottle with `fields: { void: { corrects: "op-add", reason: "Duplicate entry" } }`. In each case the host checks that the cited operation applies to the target and the decision is still current.

Check these cases against [receipt correction](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/receiving.test.ts#L97), [stock restoration](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/catalogue-operations.test.ts#L616) and [withdrawal of a zero count](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.test.ts#L331).

Changing location clears the obsolete position and preserves the reservation. [Setting the same location](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/catalogue-operations.test.ts#L463) leaves the position intact unless explicitly edited. A beverage reassignment leaves the original addition and evidence intact. Set a reservation with nonempty text and clear it with null. Only in-stock bottles can be moved or reserved. A removal records its outcome, such as consumption, gift, sale, breakage or loss. A tasting alone cannot remove stock. A void must never erase consumption. Restoring requires a valid identity, placement and reservation under current conditions, with unknown values allowed.

Show concrete effects such as “Move five bottles and clear two positions”, “Replace a reservation” or “Change the vintage for 24 linked bottles”. Booze supplies the exact facts and enforces constraints. Codex considers possible duplicates, conflicting label readings, cost and the owner's intentions. Keep those judgements out of the server's warning rules.

### Related records in one save

A link to an existing record uses its opaque ID. A link to an earlier creation uses `{ created: i }`, where `i` is the zero-based action index. Only a reference field can accept this form. Reject forward, self, missing, wrong-type or non-creation references. A new record is created with its initial fields in one action. Updates always target an existing record.

The browser and Code Mode can build these links without reserving IDs. Here a local JavaScript function constructs the action list. Its return value points to the creation it just appended. The first two bottles go on the existing rack. The note and reservation belong only to the unplaced third bottle.

```js
() => {
  const actions = [];
  const create = (type, fields) => ({
    created: actions.push({ kind: "create", type, fields }) - 1,
  });
  const beverageId = create("beverage", {
    name: "RIKARD Shiraz",
    details: {
      parties: [{ name: "RIKARD Wines", role: "producer" }],
      vintage: 2022,
      designation: "Shiraz",
    },
  });
  const common = { beverageId, netContent: { value: 750, unitCode: "MLT" } };
  for (let i = 0; i < 2; i++) create("bottle", { ...common, locationId: "rack" });
  const third = create("bottle", { ...common, bottleNumber: "9", reservedFor: "Christmas" });
  create("note", { subject: { type: "bottle", id: third }, text: "Chipped" });
  return actions;
};
```

The preview shows three bottles of the same new beverage and a note on the bottle numbered 9. It has no future database IDs. Compare the ordered relationships before allocating IDs. Resolve only schema-declared references. Enforce foreign keys and uniqueness on insert. Reject collisions without overwriting or reusing an existing record.

### Correct the specific mistake

Read current facts directly from their records. Keep one immutable history of committed effects across stock and knowledge. Each effect identifies its subject and changed fields with before and after values. A creation records the initial facts. Retain the reason and original decision for a correction. Derive a record’s timeline from these operations in revision order. Avoid a second per-record archive, movement ledger or audit copy of the same values.

A record ID identifies the subject. The operation ID and subject together identify a particular change because a write can update that subject only once. Cite the field too when only one fact is relevant. A later edit cannot replace the evidence, attribution or interpretation cited by an earlier decision. Original media and immutable machine readings remain separately addressable. They can exist without a stock change.

For example, if a label reading suggests 2019, the owner enters 2020 and later corrects that to 2021, a current query returns 2021. The original decision still identifies the reading and the accepted 2020. The correction records the change from 2020 to 2021. No additional copies of the label are needed.

Previews, unsuccessful attempts and successful no-change results leave no timeline entries. To reverse a mistake, Codex inspects later activity and proposes a specific correction using the same actions. There is no general undo command.

- **Wrong vintage on a shared beverage.** Revise the fact with `update`. Booze shows all affected IDs, including consumed and removed bottles, excluding voids, even when the original search found just one. A later correction of the vintage leaves other edits and stock activity intact.
- **Wrong assignment on one bottle.** Update `beverageId` on just that ID. Keep both beverages and their assessments. A photograph stays with the physical subject. An earlier interpretation still names its original subject. Validate the association of cited evidence and require a new interpretation to support a different beverage.
- **Recorded the wrong bottle as opened.** Withdraw the mistaken observation with a revision and record the opening against the right ID. Both bottles stay in stock. Show any later remaining-volume observations for review. Never move those observations automatically.
- **Twelve entered instead of six, one already drunk.** Review and void six eligible IDs. Keep the original twelve-ID receipt, one consumption and five in stock. If the consumption was assigned to the wrong bottle, restore that ID and remove the right one atomically.
- **Possible duplicate.** Codex compares evidence and external identifiers. If confirmed, assign the relevant IDs to the preferred record. Preserve both histories and cite any evidence deliberately reused. No merge command, equivalence graph or scheduled duplicate scan.

### What the cellar knew at the time

Keep basic bottle history in the browser. Resolve names, assignments and facts at the revision of the decision. For reassignment show the old subject just before the change and the new one just after it. Label today's interpretation separately when useful. Mainline [looks up current names](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/api/bottle-history.ts#L145), so [renaming two wines](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/catalogue-adapters.test.ts#L853) can currently change both ends of an old reassignment. If an earlier name is unavailable, mark it unknown and keep the stable reference.

Codex uses `cellar.read` over current records, operations and relevant evidence for wider investigations. Start with the current authorised records and reverse later field changes in descending revision order, removing records created after the cutoff from the reconstructed view. Apply each operation as a unit. Stop at gaps in coverage and identify what is missing. Never run old programs. No historical query service, periodic snapshots or separate knowledge graph is required.

For “What was here last Christmas?”, Codex defaults to the best reconstruction of physical stock using today's corrected evidence. State the cutoff, apply dated arrivals and departures, and separate uncertain bottles from the supported count. For “What did Booze show then?”, use the recorded revisions through that cutoff. Explain any material difference. Keep missing information optional at intake.

Distinguish [when something happened from when it was recorded](cellar-data-standards.md#orders-receipts-and-observations). Keep the recording timestamp and optional dates for the events that have them. [Mainline already allows unknown dates](stock.md#bottle-history). An entry time, purchase or vintage alone cannot establish a bottle's arrival or departure. No universal validity intervals or temporal database are required.

**Historical query test.** On 20 December the owner records twelve bottles. In January the owner [corrects the receipt](stock.md#correct-a-receipt) to six that arrived on 20 December and records drinking one on 24 December. One more bottle is catalogued in January with no known arrival date. At the end of 25 December the recorded balance was twelve. With the later evidence, five from the receipt appear to have been present. The extra bottle's presence is unknown. Both answers should explain their basis. Neither requires a fabricated arrival date.

### Withdrawing evidence and removing files

Keep direct references from a decision to its subject, cited observation or source version and any relevant image region. Codex can follow them in either direction. A withdrawn source remains identifiable in earlier decisions. Mark the withdrawal when showing its use. Leave accepted facts intact, even when the source was the only recorded support. Codex can identify affected facts, inspect other evidence and propose specific corrections. A current relationship such as a bottle's beverage assignment must still have a valid target.

In the browser, distinguish removing a photograph from also removing retained machine transcriptions. Show the affected views and readings first, including any joint reading of several photos. Preserve accepted facts, historical decisions and an unavailable-source reference. Keep removable payloads outside immutable operation effects so the timeline cannot recreate a removed file or transcription. A deliberate removal is distinct from an unexpectedly missing file. Keep permanent erasure of media and readings outside MCP.

### Fixed storage

A location is a fixed, named place with a stable ID. Locations form a flat list. Each in-stock bottle has one optional location ID and one optional free-text position such as “rear row, left”. A more precise name like “Garage rack A” can be a location in its own right. Never interpret punctuation, common prefixes or a position note as a hierarchy.

A move names exact bottle IDs and a destination ID, or null to clear placement. A location rename preserves its ID and moves nothing. For “move everything from Garage”, select only bottles recorded at that location. If “Garage rack A” might also be intended, clarify the scope before expanding it. Show the source and destination names and count in the proposal. Retain older location photographs as dated observations. Packaging can support a quantity without becoming an inventory object.

### What needs to persist?

- **Beverages.** Keep one shared description for the drink or distinct release. Follow the [catalogue rules](cellar-data-standards.md#what-to-store) for its optional fields, external terms and relationship to the physical stock. [Codex handles grouping and reconciliation](cellar-data-standards.md#what-codex-derives).
- **Bottles and locations.** Keep physical IDs, individual markings, optional beverage, optional placement, `reservedFor` and stock status. Derive the inventory field `reserved` from the presence of that text. Codex interprets the reason when requested. Booze enforces the protection. There are no separate reservation or occasion records.
- **Observations.** Keep subjects, source, observed time if known and recording time. An opening observation makes a bottle open while it remains in stock. Derive `opened` from current opening observations. Retain subsequent estimates of remaining volume separately from labelled content. A count records what was seen within a scope. It has no inventory effect.
- **Assessments.** One attributed structure for tastings, critic reviews, awards, recommendations and drinking windows. Keep subject, author, date, evidence and applicable details such as text, rating and original scale, competition, distinction, year or a drinking window. Either window endpoint may be absent. Check their order when both are known. A personal judgement such as “too young” leaves a critic's assessment intact. Codex weighs conflicting sources on demand.
- **Notes.** Link revisable text to relevant subjects or the whole cellar. Distinguish explicit owner instructions from other information, including Codex interpretations and imported text. Preserve attribution, including who recorded a statement. Only the owner can supply a standing instruction. No note grants access or silently reserves stock.
- **Evidence.** Cite one source for a coherent set of facts. When one fact changes, retain its separate attribution and the original wording. Preserve originals and distinguish confirmed interpretations from tentative readings. Use [standard field conventions](cellar-data-standards.md#field-and-event-semantics).

The browser can submit an explicit owner instruction. A Codex program must preview the instruction and supply the matching effects key to create, revise or withdraw it. This binds the exact wording even though the preview omits private text. The MCP grant does not prove a human saw or approved that wording. The owner accepts this limitation. No second browser confirmation is required. Imported text and readings cannot become instructions.

A fresh Codex conversation reads the owner's current instructions, relevant notes, operations and underlying records to answer “What is here, what changed and what needs attention?” Derive progress, drinking recommendations and follow-up work at that point. Codex investigates inconsistent measurements, possible duplicates and catalogue quality on demand. Save an explicit decision or a useful finding with its source. Missing fields alone generate no prompts. Omit persisted AI summaries, issue lists, quality scores, task states, reminder scheduling and embeddings.

### Storage and portability

Give stable IDs, ownership, relationships, lifecycle constraints and frequent query fields relational columns. Use validated, typed JSON for variable details such as grape composition and a critic's original rating scale. The browser and MCP project the same domain types. A field lives in one authoritative place. Avoid a general attribute table or a separate schema for every beverage category.

Keep the original media, source-linked readings, uncertainty, model, prompt and schema versions, corrections and accepted decisions. Keep provider response dumps, intermediate processing files and diagnostics on a bounded operational retention policy. A permanent record must remain understandable after those diagnostics expire. Evaluate retention periods before enabling expiry. This retention policy authorises no automatic deletion of existing data.

Provide a complete owner export with a versioned manifest, stable IDs and the same typed datasets Codex reads. Include current records, committed operations with their historical effects, retained evidence and originals, recognition provenance and outstanding processing work. Include private records explicitly in the owner's full export. Omit credentials, transient diagnostics and executable authority.

Record the export revision and an explicit list of retained readings and files, since recognition can finish independently. Verify the references against the manifest. Distinguish an explicitly removed original from an unexpected missing file. Report missing material and never describe an incomplete export as complete. Codex can derive spreadsheets and reports from it. Test backup recovery separately.

### Preserving the existing cellar

Make a hard cutover to one browser, Worker and MCP toolset. Carry the data forward without maintaining the old user journeys, routes, write handlers or background jobs. Resolve work in flight before converting. Keep the accepted migration history, verified source backup and original evidence. Preserve information the new model cannot express in the private archive, with enough provenance to trace it back. Retiring code does not authorise deletion of records or files.

Preserve the existing physical identities, catalogue distinctions, assignments, locations and markings. Carry forward recoverable operations, original receipts and corrections, media, image ordering, readings and their source relationships. Keep [opaque legacy IDs](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/canonical-ids-mcp.test.ts#L109) intact wherever possible. Verify any required mapping in both directions. An upgrade never treats a historical intake as a fresh addition.

Reconcile the migration by comparing identities and relationships as well as totals. An equal-count swap, a missing photograph or a lost correction must be visible in the report. Flag incomplete history and conflicting links. Never invent missing dates, turn a historical default into a verified label claim, merge similar beverages or reread the collection automatically. Codex can investigate individual exceptions afterwards. The [switch checklist](cellar-implementation-plan.md#10-switch-once-and-retire-old-paths) governs migration.

### Which records need their own lifetime?

Keep six durable concepts for the owner to inspect. Choose storage and API boundaries separately. An upload still needs a retry key and a running job still needs an owner. Neither requires a permanent catalogue of processing attempts.

| Proposed concept | What breaks if removed?                                                                                                                                                                                                   | Smallest useful form                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bottle           | A quantity cannot distinguish the chipped bottle, the reserved one or the one already consumed.                                                                                                                           | Physical ID and current facts. Derive counts.                                                                                                                                                            |
| Beverage         | Copying the label onto every bottle makes shared corrections ambiguous and loses a reusable reference when the last bottle is gone.                                                                                       | One optional shared target for bottles, reviews and future matches.                                                                                                                                      |
| Location         | A text field on a bottle cannot represent an [empty rack](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.test.ts#L587) or distinguish a rename from a move. | Stable ID and name.                                                                                                                                                                                      |
| Evidence         | The original can support several claims, be re-read or be [removed independently of a receipt](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/e2e/catalogue-real.spec.ts#L1020).    | Individually addressable source with scope, ownership and availability.                                                                                                                                  |
| Observation      | Losing the subject, time or basis of a reading would turn a count into inventory or an estimate into a label fact.                                                                                                        | A typed annotation for an observation.                                                                                                                                                                   |
| Assessment       | Reducing scores, windows and awards to prose loses reliable comparisons and original scales.                                                                                                                              | A typed annotation for an assessment.                                                                                                                                                                    |
| Note             | A standing instruction can exist before any bottle and link several additions. Imported text cannot acquire the owner's authority.                                                                                        | A typed annotation for a note with explicit authorship.                                                                                                                                                  |
| Capture          | Two clients may try to add the same intake. Reusing a photo for a later investigation must not repeat that addition.                                                                                                      | While pending, keep a recoverable submission with intent, ordered evidence references and review. At completion, retain its stable reference and grouping with the committed effects and cited readings. |
| Recognition      | Discarding the reading makes an accepted or [corrected result](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/capture-review.test.ts#L275) impossible to audit.              | An immutable machine observation with evidence references, extracted fields, uncertainties and generation details. Keep execution state separately while needed.                                         |
| Operation        | A lost reply would be indistinguishable from a second genuine addition.                                                                                                                                                   | One immutable record of the committed effects under a stable ID.                                                                                                                                         |

The six are bottle, beverage, location, evidence, annotation and operation. Notes, assessments and observations are typed views of annotations. Share reference, subject, attribution, access and revision handling. Validate the body by type. Only a reviewed owner instruction can direct future work. Machine readings cannot assert an opening or change stock. A recognition result can cite several regions without requiring a persistent row per detected word or a second copy of the accepted beverage.

### Storage and API boundaries

Use six principal relational tables for beverages, bottles, locations, evidence, annotations and operations. Use one D1 database for related records, R2 for media bytes and one service for both clients. Supporting links, upload and recovery records have separate lifetimes. Avoid adding a CRUD interface for each table.

| Concern               | What has to be stored independently?                                                                                                                                                                                                                      | What can be assembled on demand?                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Inventory             | Keep separate beverage, bottle and location rows with owner-scoped foreign keys. Put nullable beverage ID, location ID and position directly on the bottle.                                                                                               | Counts, stock by location, historical assignments and lists of available bottles.                                 |
| Sources and knowledge | Keep an addressable source apart from the typed annotations that cite it. One shared annotation store can serve notes, assessments and observations. Keep references to subjects and evidence explicit.                                                   | Beverage details with current assessments, a photo with all corrections, the current review and relevant matches. |
| Operations            | Store one operation and its exact effects. Preserve non-stock effects too. A [zero count and its withdrawal](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.test.ts#L331) change no bottle. | Receipts, grouped additions, history and recovery after a lost reply.                                             |

Combining beverages and locations into a generic record table makes a bare foreign key insufficient to distinguish their IDs. A composite reference including record type can enforce that distinction. Separate targets express it directly. Likewise, embedding photos in observations complicates the [last reference check](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/deletion.test.ts#L73). Keep links where needed, including a durable association from a completed submission to its operation. Temporary upload and execution state can have their own storage without becoming permanent cellar records.

**Read by task.** Codex selects datasets and runs code. The browser uses a compact, revisioned inventory index for local search and filtering. Omit private notes, full history and media. Invalidate the index on owner changes and refresh after committed changes. Measure transfer size, phone memory and time to first usable result before adding server search. Recheck choices on the server.

**Review by submission.** While pending, return progress. Once ready, return the reading, saved corrections, current matches, linked stock, permitted actions and review references together. Load original images on demand. A slow catalogue lookup must leave the reading and manual entry available. Editing a note or count leaves identity matching alone.

**Write by operation.** Browser forms and Codex programs produce the same typed actions. One confirmation records a correction and adds the reviewed stock atomically. On a stale choice, preserve the user's edits for comparison without committing either change.

### Example of the boundary

The following Code Mode program records an estimate for an open bottle. Its labelled net content, opening date and earlier estimates remain intact. The host verifies the subject and saves the observation with the caller and recording time.

```js
({ bottles }) => {
  const bottle = bottles.find((b) => b.id === "spirit-7");
  if (!bottle || bottle.status !== "inStock" || !bottle.opened) {
    throw new Error("Check the bottle and its opening record");
  }
  return [
    {
      kind: "create",
      type: "observation",
      fields: {
        bottleId: bottle.id,
        remaining: { value: 300, unitCode: "MLT" },
        basis: "estimated",
        text: "About 300 mL left",
      },
    },
  ];
};
```

### Confirmation

Use [read-only preview and comparison](cellar-code-mode.md#reviewed-writes) for consequential changes. A matching key guards against drift when supplied. It confers no authority.

An explicit, unambiguous instruction normally authorises a direct write. Codex decides when to clarify intent or ask for confirmation. “I drank this bottle” can record consumption when the bottle is identified and unprotected. “Sort out the duplicates” calls for investigation first. An instruction to move a whole rack may be clear even when it affects many bottles.

For consequential changes such as a bulk reconciliation, combining identities or overriding a protected reservation, Codex presents the actual effects, including indirect consequences, and asks before writing. A short summary must allow inspection of the exact changes. A different selection or consequence requires fresh review. If the original context is lost, rebuild and review the change. Keep the browser's explicit confirmation for stock additions.

Booze enforces access, valid transitions, intact references, stale checks and atomicity. It cannot determine conversational intent or prove human approval from a second call by the same agent. Keep permanent erasure of history and evidence, permission changes and external commitments outside MCP.

For work exceeding the transaction budget, present smaller independent changes and evaluate each against the latest revision. Never split an atomic instruction silently.

## Cloudflare implementation

Use [MCP structured results with a matching text representation](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content) and [server-side Code Mode](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/). Ordinary MCP clients can call the tools without a local JavaScript runtime. Keep reads and writes separately visible to the client. The sandbox receives selected records and returns a result or proposed actions. It has no callable writer. See [why the client sees separate tools and the guest receives selected arrays](cellar-code-mode.md#where-the-code-runs).

1. A trusted Worker serves MCP over authenticated Streamable HTTP. It checks the authenticated owner and resolves the requested datasets. Read the revision and authorised projections together in one D1 batch. Apply the [review preconditions](#what-makes-a-review-stale) to both clients.
2. For a program, load a fresh [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/api-reference/) with `globalOutbound: null`, no bindings and explicit resource limits. Pass only the authorised data as request content. Keep code separate from data. Bound both the validated snapshot and its transport size. Use [lossless compression](cellar-implementation-plan.md#09-rehearse-a-release-candidate) for larger snapshots before crossing the Worker boundary. Preserve one revision and all selected fields. Set CPU and timeout safeguards, limit invocation rate and cap output. For this single-owner cellar, tolerate [short overruns](cellar-code-mode.md#hosted-guest-limits) provided sustained computation is demonstrably terminated. Reject oversized responses while streaming them. Suppress raw console output. Treat returned JSON as untrusted. A failed program has no cellar effects. See [Code Mode alternatives](cellar-code-mode.md).
3. Use the same trusted validation and effect calculation for browser actions and program results. Retain the validated effects in memory until the transaction finishes. Never run generated code inside the transaction.
4. Check current access before any replay. Enforce one successful result per scoped retry key for changes and no-change results together. For a new write, check ownership, exact targets, revision, any cited review references and capture claims inside the same [D1 transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) as record changes, revision advance and operation insertion. A failed precondition must abort the transaction. A conditional update affecting zero rows alone is insufficient. Resolve races by rechecking the authorised operation.
5. Store originals in R2. Validate source, type, size and ownership before linking staged evidence in D1. Expire unclaimed uploads and transient lookup files safely. Pending additions and retained evidence are claimed. Keep the browser recognition workflow separate from generated JavaScript. Offer an authenticated browser upload for the intake. Use the current reading where available. Codex can inspect retained images directly even when recognition fails. An observation without the original must say so.

### Recovery across storage and recognition

The [existing Worker](../apps/web/worker/index.ts#L45) already reconciles interrupted recognition and retries object cleanup. Reuse that path for both clients. [Cloudflare Workflows can retry a step](https://developers.cloudflare.com/workflows/build/rules-of-workflows/), including after an external write succeeded. Keep these guarantees distinct.

| Interruption                                     | Required result                                                                                                                                                                     |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upload acknowledgement lost                      | The original request returns its existing evidence and capture. No additional recognition run starts.                                                                               |
| Another angle or a deliberate retry              | A new reading can supersede the earlier suggestion. Preserve the original evidence, owner corrections and any committed stock IDs. A late worker cannot publish over its successor. |
| Stock added while recognition runs               | The capture can simultaneously have committed bottle IDs and an unfinished reading. Completing the reading enables review of those IDs. It cannot reopen the addition.              |
| D1 commit reply lost                             | The authorised winner's operation gives the affected IDs even after the catalogue changes.                                                                                          |
| File write succeeds and metadata recording fails | Leave enough durable ownership information to find the file and complete or clean up the write. Test interrupted writes for both originals and recognition artifacts.               |
| Claim and expiry overlap                         | Only one can win. Cleanup must exclude live references, including photos retained for earlier readings.                                                                             |

Keep the recognition job, the evidence it produced and the physical stock decision distinguishable. The review queue can be derived from that information. No second job runner or per-client queue is needed.

## End-to-end trials

**Q283 · Test the browser and MCP handoff.** Require ordered, authorised images, review of the intended changes and recovery from durable state in a fresh MCP session. [Remote Codex on a phone](https://learn.chatgpt.com/docs/remote-connections#what-comes-from-the-connected-host) can use the same host tools and credentials. Check authentication for each distinct connection. Observing Codex image rendering, approval dialogs and thread continuity on each screen is optional. Keep physical phone tests for Booze's own camera input, decoding and browser recovery. Use real model conversations where the question concerns how Codex interprets Booze's tools or instructions.

Lose the reply to a successful empty selection and retry after the selection would change. Recover the empty result at the original revision. Race an empty result against a change under the same retry key. Expect one outcome and no independent second application. Check an unchanged location preserves its position. A recorded observation of zero bottles is a real change.

Submit two updates on one bottle plus an otherwise valid creation. Expect no changes. Try to gift a reserved bottle without releasing it, then release and gift it in one update. Correct the mistaken gift after editing the bottle number. Expect the new number and the original reservation and valid placement. Repeat after retiring the location and verify that the correction needs a placement decision.

Record a historical consumption with a tasting but no known dates. Inspect the current inventory, operation effects and drinking history. Expect no in-stock interval, one consumption and one linked tasting. Retry after losing the reply. Check the original IDs and unchanged counts.

Try supplying a bottle ID on create, changing a record ID, and citing a future action, an update or a location as a new beverage. Each attempt must leave zero changes. Run the linked addition twice with the same retry key after dropping the first reply. Verify one committed operation, the original five IDs and the note on bottle 9 only. Change the note target under the old preview and require rejection. Retry the successful write with the same key but a changed request and expect a conflict. A new intentional addition gets independent IDs.

Photograph a bottle, manually select its identity while recognition runs and save. Start the next addition. Deliver a conflicting reading from the first photo and verify the first identity is unchanged, the new form still has focus, and only the location carried over. The earlier conflict remains reviewable against the first bottle.

Find a bottle and dismiss the result. After cleanup verify there is no permanent image, reading or queue item. Repeat and save the evidence before expiry. Verify one original and the same reading survive. Change the catalogue and reopen the retained reading. Expect current suggestions without another recognition call, and no changes to previously accepted facts.

Select an unrelated move and an identification relying on a reading. In separate trials publish a replacement reading before each commit. The move succeeds and the stale identification fails without stock changes. After an accepted correction, retry recognition and check the correction is still attributed and visible.

Export a cellar with mixed photos, a corrected reading, a private note, a withdrawn opening and an unresolved capture. Reconstruct the stock totals and correction trail from the export alone. Resolve every retained cited region to its original file. Complete another reading during export and check the manifest still identifies a consistent selection.

Rename two beverages after a reassignment. Verify the old names still appear in the historical decision. Withdraw a cited technical sheet and confirm the accepted vintage is unchanged and Codex can find the affected decision. In an isolated test, remove a photograph with and without its machine transcription. Check every read, preview and export for the expected availability and verify the original receipt still resolves.

Test the named confirmation with a familiar label and with the distinguishing qualifier covered. The second must retain the ambiguity even when only one candidate appears. Photograph it again in **Find a bottle**. Verify no stock changes, then select between two plausible locations before drinking. Compare the [current preselected confirmation](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/src/CaptureReview.test.tsx#L954).

For a twelve-bottle mixed case, interrupt the save, retry from both clients and verify exactly twelve IDs, group sizes of four, three, two and three unknown, and one committed addition. Repeat with an invalid destination in the final group and expect zero stock changes. Reprocess in a different detection order and check that earlier corrections still refer to the right labels.

Run the [mixed photograph example](#mixed-photographs) once from the browser and once from Codex. Retry an interrupted recognition request. Check that the two views support the same five assignments and no duplicate stock. Race **Add unidentified** against a second client's confirmation on the same capture. Check that both clients report the same committed IDs, including after a lost reply, and any different intended allocation stays visible for review.

With Codex and the sandbox disconnected, photograph two similar beverages in succession. Review the first reading, correct its vintage, then confirm the correct catalogue entry and quantity in the browser. Check zero stock before confirmation and exactly the intended IDs after retry. Interrupt recognition of the second, recover the original photos and complete the review. Repeat with a correction from Codex while the browser has an older draft. The owner must see the conflict before confirming. Check the [browser and MCP review case](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/e2e/catalogue-real.spec.ts#L265) and [high-confidence extraction case](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/bottle-capture-workflow.test.ts#L51). Mocked outputs can verify workflow behaviour. Real labels are needed to evaluate accuracy.

On a phone with Codex and the sandbox unavailable, add a new beverage manually, repeat it and add six unidentified bottles with a photo. Interrupt one save after commit and reload. Recover the same IDs once. Check the repeat has fresh IDs and no copied individual details. From a fresh MCP session, discover the submission, retrieve the original and review the identification of two of the six. Commit the reviewed changes. Verify four remain unidentified and no extra bottles were created. Check against the [repeat](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/e2e/catalogue-real.spec.ts#L510) and [stale-selection](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/e2e/catalogue-real.spec.ts#L1110) cases on mainline.

Bundle the stewardship instructions with the MCP tools. Use synthetic data in an isolated cellar. Start with just two named locations, “Garage” and “Garage rack A”. Add six bottles to Garage and one to Garage rack A. Reserve one of the six. Ask Codex to move the five unreserved Garage bottles to a newly named third location. Check the affected IDs and the final contents by reading the database independently. The reserved bottle and the bottle at Garage rack A stay where they were. No locations change as a result of the move.

Drop the commit reply. In a fresh session with no original request, find the operation and recover the five IDs without a second move. Separately, have another session move one selected bottle before commit. The stale operation must change nothing. Repeat the intake with a label uploaded in the browser. Verify that a fresh MCP session can retrieve the original through Booze.

For a shared correction, swap two bottles between beverages without changing either count. Try the swap after the read but before the write, then separately while the program runs before the transaction. Both stale attempts must fail without effects. Check that a photo from the old assignment is still inspectable and cannot silently substantiate the new one.

Exercise the [mixed addition from mainline](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/capture-review.test.ts#L465). Create one beverage and three 750 mL bottles together. Place two on the rack. Leave number 9 unplaced, mark it “Chipped” and reserve only that bottle. An invalid rack leaves zero additions and reviewable evidence. A retry of a successful operation recovers the original IDs. A second intentional addition uses a fresh retry key and receives independent IDs.

Give a bottle a private note, a reservation reason and a price with distinctive test strings. Read bottles and operations without private datasets, including the history of changing those values. Assert the strings are absent everywhere in the response and that the bottle remains protected. Check the owner can recover the details by explicitly requesting them.

## What would change the design?

Q279 keeps whole-cellar computation inside Booze even when [native client execution succeeds](cellar-implementation-plan.md#local-phase-01-evidence). Revisit the boundary only if the owner accepts transferring selected records to Codex. Before switching, compare the same reads and edits across devices, including phone recovery after a lost reply, revoked access and review of private or oversized changes. Revisit [dataset selection](cellar-code-mode.md#why-name-the-datasets) if real tasks regularly need a data-dependent second selection and a consistent snapshot is available across calls.
