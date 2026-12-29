# Bottle-based commands for the cellar

The [cellar interface](cellar-mcp-design.md) replaces `cellar.write` with six commands shared by the browser and MCP. [Shared validators](../apps/web/shared/cellar-command.ts) define the arguments and receipts. The four photo tools and `cellar.read` remain. There are eleven tools in total.

## What the owner means

A [bottle](../GLOSSARY.md) is one physical item. A beverage describes what is in it. Recording six matching bottles together or one at a time must give the same stock choices. A quantity saves typing. Each bottle has its own ID and history.

A request records a decision. A receipt records its outcome. Neither creates a permanent stock group. A photo may support a fact about a bottle. It cannot establish a quantity, authorise a change or tell us that a later request is a duplicate.

**One save succeeds or fails as a whole.** A conversation may need several saves. The client reports what succeeded, what failed and what remains uncertain. For example, creating a location can succeed even if registering stock there fails. The next attempt must reuse the location.

## What to expose

Keep separate commands where a different owner decision, permission or failure needs a different response. This follows [OpenAI’s guidance on defining tools](https://developers.openai.com/plugins/plan/tools). Reuse the same validators, transaction engine and history for both clients.

| MCP command               | Owner decision                                                             | Normalised input bytes | Rendered input bytes |
| ------------------------- | -------------------------------------------------------------------------- | ---------------------: | -------------------: |
| `cellar.register_bottles` | Add new physical bottles or identify existing unknown bottles              |                  4,087 |                1,671 |
| `cellar.change_bottles`   | Change existing stock, record a departure or correct a mistake             |                  4,348 |                1,375 |
| `cellar.edit_beverages`   | Create a beverage or edit shared facts                                     |                  3,759 |                1,465 |
| `cellar.edit_locations`   | Create or rename places                                                    |                    698 |                  148 |
| `cellar.annotate`         | Record a note, observation or assessment, edit a note or withdraw a record |                  3,266 |                1,346 |
| `cellar.repair_beverages` | Explicitly merge duplicates or delete unreferenced beverages               |                  2,473 |                  875 |

One general writer forces every caller to discover the union of all permitted work. One tool per verb makes a simple correction such as “I drank the other bottle” require two independent saves. With these boundaries, one `change_bottles` call can restore one bottle and record the departure of another. A note about the correction is a separate decision and save.

The browser sends the same command name and arguments to the authenticated service. It can still offer a Drink button, a shelf view and a multi-step form. MCP and HTTP both use the same command handler. The service can expand commands to internal effects. Keep that translation private to the service.

## Register bottles

An entry has a beverage, an action and optional evidence. A beverage is an existing `{id}`, an inline `{create: …}` or `null` for an unidentified addition. `identify` requires a known or newly created beverage and specific in-stock bottle IDs whose current beverage is unknown. It preserves those IDs, placement and quantity. Changing a known assignment is a correction.

Here and below, short opaque IDs stand for values returned by the service. Request IDs are fresh UUIDs. `expectedRevision` is the revision the caller inspected, initially `null`.

### “Add six more Arneis to Garage”

```json
{
  "requestId": "10000000-0000-4000-8000-000000000001",
  "expectedRevision": "r7",
  "entries": [
    {
      "beverage": { "id": "arneis" },
      "action": {
        "add": {
          "quantity": 6,
          "volumeMl": 750,
          "locationId": "garage",
          "purchase": {
            "seller": "Example Wines",
            "purchasedOn": "2026-12-04",
            "unitPrice": { "value": "27.50", "currency": "AUD" }
          }
        }
      }
    }
  ]
}
```

All six share the stated facts. Require quantity one for a bottle number or instance identifier. Use `volumeMl` consistently on reads and writes. Keep unknown volume distinct from 750 mL. Unit price is an exact decimal string and currency. Never infer a price from a case total.

For one new beverage, `{"create":{"name":"Estate Red","details":{"vintage":2020}}}` can replace `{"id":"arneis"}`. Every inline creation is intentional. Never combine similar names automatically. To use one new beverage across different entries, create it once through `edit_beverages` and reuse its returned ID. This can leave a valid beverage with no bottles if registration fails.

### “Four half bottles here, two full bottles there, and these two are the same wine”

```json
{
  "requestId": "10000000-0000-4000-8000-000000000002",
  "expectedRevision": "r8",
  "entries": [
    {
      "beverage": { "id": "red" },
      "action": { "add": { "quantity": 4, "volumeMl": 375, "locationId": "garage" } }
    },
    {
      "beverage": { "id": "red" },
      "action": { "add": { "quantity": 2, "volumeMl": 750, "locationId": "fridge" } }
    },
    { "beverage": { "id": "red" }, "action": { "identify": { "bottleIds": ["b15", "b16"] } } }
  ]
}
```

The result is six additions and two identifications. A stale assignment rejects the entire save. If the owner says only “I see six” when four are recorded, ask whether those four are included. A count observation never changes inventory.

## Choose and change bottles

### “Move two Arneis from Garage to Fridge”

```json
{
  "requestId": "10000000-0000-4000-8000-000000000003",
  "expectedRevision": "r9",
  "changes": [
    {
      "target": {
        "quantity": 2,
        "match": { "beverageId": "arneis", "locationId": "garage" }
      },
      "action": { "set": { "locationId": "fridge" } }
    }
  ]
}
```

The caller resolves which beverage and place the owner means. The server resolves the physical IDs once, against the checked snapshot.

- **Specific bottles.** Use `{"bottleIds":["b12","b18"]}`. Never substitute another ID. The schema requires exact IDs for identification, reassignment, restore, correction and void. The service also requires them for distinguishing marks and private fact edits.
- **Interchangeable bottles.** Match a known beverage, plus any requested location, size, lot or packaging. For “two of those six”, add `withinBottleIds` inside `match`. Those IDs may come from an earlier read, several receipts or an explicit choice. Resolve a lost reference or ask. Never silently widen it.
- **Eligibility.** Exclude reserved, opened, numbered, specifically positioned or individually identified bottles and those with active bottle annotations from automatic selection. A label citation alone does not distinguish an individual. Exact choices still require authority to release a reservation.
- **Equivalence.** Check for meaningful differences among eligible candidates before choosing a subset. If a choice would decide between sizes, lots, packaging or places the owner did not resolve, ask. Unknown facts do not satisfy known requirements. Eligibility alone cannot make a half bottle and a full bottle interchangeable.
- **Purchases.** Ignore acquisition history unless requested. For a price, seller or purchase date condition, filter the private purchase dataset inside a bounded read and restrict the subsequent selection to the resulting IDs. The same revision must still apply. A selected record’s cost is not proof of which indistinguishable physical bottle was consumed.
- **Selection.** If too few qualify, fail the save. For equivalent candidates use a stable order such as ascending opaque bottle ID, independent of entry order. Reject repeated targets and ambiguous overlapping selections. Return the actual IDs and preserve whether they were specified or allocated.

### “I drank the other bottle”

One `change_bottles` request can correct both sides. `corrects` names the original departure, while `expectedRevision` guards the current snapshot.

```json
{
  "requestId": "10000000-0000-4000-8000-000000000004",
  "expectedRevision": "r12",
  "changes": [
    { "target": { "bottleIds": ["b1"] }, "action": { "restore": { "corrects": "r10" } } },
    { "target": { "bottleIds": ["b2"] }, "action": { "remove": { "outcome": "consumed" } } }
  ]
}
```

Restore the prior placement and reservation by default. Reject a superseded correction. `correctRemoval` edits the specific departure. `void` corrects an erroneous registration. Reversing a void of a consumed bottle returns it to consumed. `reassign` requires the expected prior beverage. For a reserved departure or void, require the owner’s authority and explicit `releaseReservation: true`.

Omission preserves a fact. A permitted `null` clears it. Replace unit prices and arrays whole. Validate the resulting record. Opening a bottle is an independently withdrawable observation in `annotate`. It does not remove stock.

## Other decisions

- **Beverages and locations.** Use `changes` containing `create` or `edit` for beverages and `create` or `rename` for locations. Renaming a place moves nothing. Changes to a beverage apply to all bottles assigned to it.
- **Annotations.** Use `entries` containing `note`, `observation`, `assessment`, `editNote` or `withdraw`. An observation records one of opening, remaining volume or count. Preserve withdrawn records. Correct assessments or observations by withdrawing and replacing them together. A note for newly added stock uses the returned IDs in a subsequent save. Until it succeeds the note offers no allocation protection.
- **Repairs.** Require an explicit choice of survivor and source IDs for `merge`. Allow a survivor edit in the same save. Preserve linked history and remap assignments and subjects, including past and withdrawn ones. Reject conflicts, chains and oversize changes. A separate `delete` accepts only unreferenced beverages. Never choose a survivor by similarity alone.
- **Reads.** Keep bounded queries, record lookup, history, reviews and dataset type discovery. Recover a save with `cellar.read({"receipt":"<requestId>"})`. Discover arguments directly from each tool. A missing bottle still differs from an existing bottle with no history.

### Optional evidence

Keep `import_photos`, `recognise`, `view_photo` and `keep_photos` separate. Transferring, sending for recognition, retaining and committing stock remain independent decisions. A typed entry needs no photo. A registration entry that cites a selection pins its version and, where relevant, its reading and region. A note can cite already retained evidence by capture ID and optionally reading ID. A region requires its reading. Reject a stale selection, a superseded or unrelated reading or a region outside the reviewed reading. Preserve the [temporary and retained media rules](guided-intake.md).

A capture can inform several entries or several saves. Only link entries that cite evidence. Never imply that every bottle appeared in every view. New saves record the retained originals for each entry in reviewed order. A region links just its indexed view. Historic capture-only links remain readable. A new request ID can deliberately add more bottles from the same evidence. It can also duplicate work after a lost handoff. Recover by request first. If the original request and its ID are lost, inspect stock and history and resolve uncertainty with the owner before adding again.

## Receipts and recovery

Use one owner-scoped request ID across transports for each submitted save. Bind it to the command and the submitted content, including the expected revision and explicit subset. Compare the original request before resolving a match, inspecting current stock or checking media expiry. Never allocate again on a retry.

A successful save returns the request ID, command, resulting revision and ordered results with exact affected IDs. Distinguish an explicitly selected bottle from an allocated one. Preserve the result of every entry, including empty updates. This is an illustrative receipt for the move.

```json
{
  "requestId": "10000000-0000-4000-8000-000000000003",
  "command": "change_bottles",
  "revision": "r9a",
  "results": [{ "selection": "allocated", "bottleIds": ["b3", "b5"] }]
}
```

| Situation                              | Required behaviour                                                                                                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reply missing, exact request available | Replay unchanged. Return the stored outcome even if stock or media has since changed. Reusing the key for different input or another command fails.                          |
| Only the request ID remains            | Look up the submitted receipt in the authenticated owner’s scope. Distinguish a committed save, a settled no-op and an unknown outcome. Never disclose another owner’s work. |
| No record yet                          | The request may be in flight. An unknown outcome never authorises a fresh key. Stop dependent work until reconciled.                                                         |
| Definitive rejection                   | Report the affected entry and reason. Refresh stale facts, resolve ambiguity and use a new key for a changed decision.                                                       |
| Earlier step succeeded                 | Report it immediately. Carry its revision and IDs into the next step. On interruption, resume only outstanding work. Never claim that unsent steps were recovered.           |

The [operation log](../packages/db/src/schema.ts) stores a bounded receipt alongside the fingerprints and effects in every new settlement. The submitted request ID supplies the key on lookup. Empty positions and no-op results cannot always be recovered from effects alone. A no-op gets a receipt without advancing the inventory revision. Do not copy private purchase details into public history. Return the historical receipt revision separately from the current read revision. No queue of unfinished instructions is required.

## Why these shapes render

The previous general writer occupied 21,243 bytes in SDK discovery. In the tested builds Codex normalised it to 14,910 bytes. Its [5,000-byte compaction policy](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tools/src/json_schema/compaction.rs#L15-L46) can [replace complex nodes at depth three](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tools/src/json_schema/compaction.rs#L110-L129). That is precisely where the original array’s alternatives sit. The result was eight `unknown` members.

A second [TypeScript rendering budget](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/code-mode-protocol/src/json_schema_types.rs#L9-L19) also applies. In isolated profiles the previous input showed eight unknown alternatives at 14,909 bytes, a single unknown input at 14,910 and 16,986, and a complete declaration at 16,987. An [ordinary server override](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/config.schema.json#L5005-L5013) is a useful diagnostic. The design must work with defaults, including clients where the owner cannot tune this setting.

| Alternative                                                           | Observed result or trade-off                                                                                                                   |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Flatten the union or give every action a named key                    | The full set still lost nested fields. Short names do not address the repeated structure.                                                      |
| Replace details with generic objects, references or a string program  | Clients lose visible arguments or must discover a second language.                                                                             |
| Duplicate the entire new beverage and evidence under Add and Identify | 6,170 normalised bytes. Both alternatives became unknown. Sharing those fields at entry level brought registration down to 4,087.              |
| Combine registration and bottle changes                               | A combined prototype measured 7,623 normalised bytes and lost six types.                                                                       |
| Give every verb a tool, or stage writes across calls                  | More choices and handoffs. A staged transaction adds expiry and recovery work. The six commands retain the important within-save combinations. |

### Evidence and acceptance

The [SDK trial](../apps/web/test/mcp.ts) estimates structural size after excluding common validation constraints. It flags inputs over 4,500 bytes for another client check. The estimate cannot establish how a client renders a declaration.

The design experiment used Codex CLI 0.180.0 and the desktop-bundled 0.180.0-alpha.5.1. A synthetic MCP server advertised all eleven proposed inputs. A local mock model requested each tool declaration individually. At default settings both binaries produced identical input types with all 320 field occurrences and zero `unknown` types. All eleven declarations matched TypeScript types independently derived from the schemas, including nested fields, optionality and literal alternatives. A separate CLI check lowered the per-server limit to one byte below each proposed write schema’s normalised size. All six lost fields. The measured sizes restored them.

All 30 synthetic requests across the eleven tools passed JSON Schema validation and strict TypeScript checking against the rendered declarations. The schemas rejected all 17 malformed requests, including attempts to restore, void or reassign bottles using a broad match.

These are input discovery results. They do not establish tool choice, live execution, output rendering or ChatGPT compatibility for the new contract. JSON Schema cannot express every domain rule. Follow the [release sequence](deployment.md#bottle-command-cutover) and use these checks before release.

1. Generate discovery from the shared validators. Compare each rendered input with its intended field paths, literal alternatives and required fields in both clients. Reserve headroom and check again after schema, SDK or client changes.
2. Test equivalent stock entered in one request and six requests. Compare eligible choices, totals and resulting facts. Include unequal sizes, lot differences, missing facts, price-only differences, protected bottles, too few eligible targets and a lost subset reference.
3. Test mixed Add and Identify rollback, repeated evidence under genuinely new keys, stale readings, competing writes, a lost allocation reply, no-op lookup and a correction after a later departure. Retain existing expanded-action, mutation and result limits. Never silently split a save to fit.
4. Run uncoached tasks against isolated data in fresh ChatGPT and Codex conversations. Check actual calls, resulting IDs, private fields and history independently in SQL and the browser.
5. Before switching both clients, resolve pending requests under their original contract. Recover saved receipts where possible, preserve existing operation history and evidence links, and reconcile older drafts without resubmitting them under new IDs. Refresh discovery and verify all eleven inputs. Do not backfill invented receipts for old operations.
