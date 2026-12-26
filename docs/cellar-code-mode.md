# Cloudflare Code Mode for a private cellar

Updated 26 December 2026. The [Codex cellar design](cellar-mcp-design.md#cloudflare-implementation) uses a Dynamic Worker for computation over selected datasets. A separate trusted host commits validated changes. The [agreed next revision](cellar-implementation-plan.md#12-one-cellar-write-path) supersedes the write and preview design below.

## Where the code runs

**Q279. Keep whole-cellar computation in Booze.** Codex can use native Code Mode to discover fields, prepare a self-contained function and combine compact replies. The function runs inside Booze. A count should cross the client boundary as a count. The [local comparison](cellar-implementation-plan.md#local-phase-01-evidence) shows why the distinction matters even when the model sees only the summary. No client flag, raw snapshot endpoint or second execution path is required.

### Why separate tools

[Cloudflare](https://developers.cloudflare.com/agents/tools/codemode/#choose-between-code-mode-and-direct-tool-calls) recommends direct calls for simple fixed operations and code for composition. We use both. We depart from the [single-tool wrapper](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) by exposing [separate tools](cellar-mcp-design.md#mcp-tools) for actions with different effects. A read can compute or preview. A write can commit. Photo viewing, importing files and sending photos for recognition each cross a different boundary. A single outer tool would give the client one set of annotations for all of them. The wrapper also leaves approval to the host. Keeping effects visible follows [OpenAI’s guidance on permissions and confirmation](https://developers.openai.com/plugins/plan/tools). Booze still has to check access and validate effects. A review key binds the proposed outcome and cannot prove human approval.

The browser can request recognition during upload. Codex imports only the selected files and can use visible facts directly. For an authorised reading, it checks the capture first and reuses pending or ready results. Only a new reading sends the selected photos to a provider.

The other departure is that the function receives arrays instead of callable API methods. It cannot make a second read, start recognition or commit part of a change. The price is a bounded snapshot and an explicit selection. There is no large API catalogue to search.

### Why name the datasets

The [reader](../apps/web/worker/cellar-reader.ts) needs the names before execution to put authority, revision, time and selected rows in [one D1 transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch). The host can check size and report complete counts independently of the answer. Selection limits what enters a particular guest. The authorised caller can still explicitly request private datasets.

| Alternative                                   | Consequence                                                                                                                                                                                               |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preload everything behind synchronous getters | Even a count pays for unrelated history and exposes notes, prices and reservation reasons to the guest. A single oversized dataset blocks unrelated work.                                                 |
| Fetch each dataset on demand over RPC         | Useful for data-dependent branches, but separate batches can straddle a new reading without a revision change. Consistent joins would need a stable snapshot plus aggregate budgets and failure handling. |
| Infer names from function arguments           | Destructuring works for simple examples. Aliases, computed access and helpers require either conservative overfetch or restrictions on JavaScript.                                                        |
| Call `await load(names)` exactly once         | Preserves batching. Keeps the list and adds an RPC interface to the guest.                                                                                                                                |

Keep the list at the MCP boundary. In Codex, use a single variable for both discovery and execution when the same fields are needed. Skip discovery when the types are known. A self-contained function can be sent with `query.toString()`. Local variables captured by a closure will be absent in Booze. Save the exact request for a retry.

```js
const datasets = ["bottles"];
const query = (data) => data.bottles.length;
const reply = await read({ datasets, code: query.toString() });
```

Here `read` is the discovered `cellar.read` method. Check for a tool error before using the structured reply. Use the query's own revision, coverage and observation time. Discovery and execution are separate requests.

The other read forms each avoid a concrete failure. Schema discovery gives Codex field names and units without needing sample records. An [exact lookup](../apps/web/worker/cellar-projection.test.ts) still finds one bottle with coverage 4,105 when a full scan exceeds 4,096 rows. Preview uses the trusted writer’s validation and computes effects the guest cannot certify. Splitting these into more tools would keep the same operations.

## What would Code Mode buy?

Consider “Which vintages are ready to drink, and how many bottles of each are in each location?” If one cellar query answers it, a direct MCP tool is enough. If answering requires paging through several searches, joining results and grouping counts, model-written JavaScript could do that in one MCP call and return only the summary. [Cloudflare’s comparison](https://developers.cloudflare.com/agents/tools/codemode/#choose-between-code-mode-and-direct-tool-calls) explains when that trade pays off. An experiment could compare answer accuracy, calls, latency and context used on the same synthetic cellar.

### Does a write need a stored proposal?

Use [one direct write](cellar-mcp-design.md#one-write-and-its-recovery) for an authorised instruction. Only committed changes need durable operation records. Mandatory preparation would add a call after every selection. Optional preparation would still require storage, expiry and recovery for unfinished proposals. Leave the discussion with Codex. Save a label review or owner instruction explicitly when it needs to survive the conversation.

Mainline already checks [membership and revisions](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/api/stock-key.ts#L5) before a [direct stock change](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.ts#L106). The [rack reconciliation tests](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.test.ts#L623) cover swaps that preserve counts. Membership and revision alone cannot detect a different destination submitted against the same shelf.

### Reviewed writes

Routine changes go straight to `cellar.write`. For a consequential change use the same program and one optional comparison.

1. Codex sends `cellar.read({ preview: request })`, where `request` is the usual write input. Check the caller's access and run the same validation and effect calculation as a real write. Return a bounded, inspectable summary of the effects and an opaque `effectsKey`. Store nothing. Refuse an incomplete review if the material consequences cannot be inspected.
2. Codex explains the effects and waits for the owner. A request to change the selection needs a fresh preview. Losing the conversation also requires fresh review.
3. Codex sends `cellar.write({ ...request, expectedEffects: effectsKey })`. After checking for a committed retry, evaluate the new request once. Recompute the comparison from those validated effects. Reject any mismatch before saving. Apply exactly those effects under the ordinary transaction guards. Never rerun the program between comparison and application.

Compute the key in the trusted host. Compare the owner, retry key, base revision, exact ordered actions with existing IDs and request-local references, evidence references, affected records and material before and after facts. Include indirect consequences such as cleared positions, affected beverage assignments and a changed reason for a [zero count](https://github.com/cysp/booze/blob/fc65af6f50ea9a8d445c17248584c6ce487c1926/apps/web/worker/stock-operations.test.ts#L331). Keep private values within their authorised projection. Use opaque record versions for hidden dependencies. Exclude incidental processing times. A date that describes when a bottle was consumed is material.

For new records compare the [ordered creations and their links](cellar-mcp-design.md#related-records-in-one-save). A note that now targets the second bottle instead of the third changes the comparison even when all other fields match. No permanent ID is needed at preview. Only the trusted writer assigns those IDs, independently of the caller's retry key. If the program reads the current time or selects a different record on a second run, changed effects fail comparison even at the same cellar revision.

The key detects drift when supplied. It conveys no permission. Codex is responsible for using it after review. A caller able to issue a direct write can omit the comparison, so this design cannot enforce a human approval policy. Input equality for retrying a committed request is a separate check. Replaying a committed operation never depends on reproducing the old preview against today's records.

**Synthetic comparison.** Using the [existing canonical input and fingerprint functions](../apps/web/shared/addition-operation.ts#L10), the same bottle and revision compared equal after changing only the destination. Comparing the full synthetic change detected that difference, a different target, a position left uncleared, an equal-count swap in linked bottles, changed reading or correction, changed reason for an observation, and reordered actions. Reordering object keys preserved equality. Running the [linked addition example](cellar-mcp-design.md#related-records-in-one-save) twice with local references reproduced the same five actions and note target without any ID allocation. These checks exercise data comparison only. For the isolated Worker, transaction and MCP preview see [phase 03](cellar-implementation-plan.md#03-deliver-one-trusted-path-from-codex-and-the-browser).

### Retrying a successful empty selection

Consider a direct write that moves eligible bottles only once a given date arrives. A synthetic replay used the same request, owner, stock and revision on both sides of midnight. The original result selected zero bottles. With no receipt, a retry selected one. With a saved empty result, the retry again returned zero. This illustrates a possible outcome of rerunning a program with a changing input. It does not measure clock behaviour in a deployed sandbox.

Settle a successful empty result under the ordinary retry key, including an update whose fields already match. Use the same atomic uniqueness check as a change. Keep only the scoped retry and input fingerprints and the original no-change result, including its revision. No separate receipt service is needed. Leave cellar revision and the owner's change history untouched. A new attempt to evaluate the condition needs a new request. Reject invalid transitions and mismatched review keys before considering this rule. Recording a count of zero remains a real change to knowledge.

### Code Mode for bulk moves

**Request size experiment.** A local synthetic move used UUIDs for bottles, shelf, destination and retry key, revision `r41` and compact JSON. One request contained explicit `update` actions. The other used the [selection example](cellar-mcp-design.md#how-changes-work) with literal shelf and destination IDs. Both selected the same bottles and excluded a reserved bottle, a consumed bottle and one elsewhere.

| Bottles moved | Explicit actions, bytes | Code Mode, bytes |
| ------------: | ----------------------: | ---------------: |
|             1 |                     230 |              337 |
|             6 |                     935 |              337 |
|            50 |                   7,139 |              337 |
|           500 |                  70,589 |              337 |

The saving depends on expressing the selection concisely. An arbitrary list of specific bottles still needs those IDs. This measures only the request body. It excludes reading the selection, review, host execution, receipts and client approval prompts. The experiment establishes no transaction capacity or speed advantage.

## Where to run it

The [Cloudflare API MCP server](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/#cloudflare-api-mcp-server) lets a model discover and call Cloudflare’s own API. Its `search` and `execute` tools illustrate the pattern. A private cellar would supply its own operations and permissions.

**Managed portal.** [Cloudflare Access MCP server portals](https://developers.cloudflare.com/changelog/post/2026-09-24-mcp-portals-ga/) are generally available. A portal can present an ordinary MCP server through [opt-in Code Mode](https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/mcp-portals/#code-mode) with separate search and execution tools. The upstream must expose its full tool list with its own Code Mode off. [Per-user upstream OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/mcp-portals/#create-a-portal) preserves individual grants. If the only problem is a large tool list, [context optimisation](https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/mcp-portals/#optimize-context) also supports finding tools and calling them by name without generated JavaScript.

**Application-hosted execution.** Cloudflare marks [`@cloudflare/codemode/mcp`](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) experimental. Its `codeMcpServer()` wraps an MCP server in one `code` tool whose description includes every method’s types. For a large OpenAPI specification, `openApiMcpServer()` separates schema search from execution through a host request callback. Both currently return MCP SDK v1 servers. The documented Workers setup uses a Worker Loader binding and `nodejs_compat`.

## What generated code can do

The SDK’s [`DynamicWorkerExecutor`](https://developers.cloudflare.com/agents/tools/codemode/api-reference/#dynamicworkerexecutor) defaults to a 60-second timeout and blocks direct network access. A [raw Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/api-reference/) inherits the parent’s network access by default. Setting [`globalOutbound` to `null`](https://developers.cloudflare.com/dynamic-workers/usage/egress-control/) blocks `fetch()` and `connect()` while leaving explicit bindings available.

The SDK dispatches calls over [Workers RPC](https://developers.cloudflare.com/agents/tools/codemode/api-reference/#tooldispatcher). A custom loader can likewise expose [specific methods with private per-user context](https://developers.cloudflare.com/dynamic-workers/usage/bindings/). For a read-only trial, the host could authenticate the caller, check cellar access on every method, validate inputs and cap calls, rows and returned data. The sandbox would receive only those methods, with no database binding, credentials or arbitrary URL proxy. Even with the network blocked, any field returned to generated code can appear in the answer.

Neither [MCP wrapper](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/#sandbox-and-authorization-boundary) supplies durable approval for individual operations. If changes require confirmation, a separate direct tool could handle them. Another option is Cloudflare’s [durable runtime](https://developers.cloudflare.com/agents/tools/codemode/durable-runtime/), which can pause before protected methods and stores execution history and pending approvals in a Durable Object facet.

## Cost and limits of running a loader

Cloudflare [opened Dynamic Workers to paid users in beta](https://developers.cloudflare.com/changelog/post/2026-03-24-dynamic-workers-open-beta/). [Dynamic Workers pricing](https://developers.cloudflare.com/dynamic-workers/pricing/) requires [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/), starting at US$5 per account per month. The plan includes 1,000 creations monthly, then US$0.002 per creation. Each distinct ID and code combination counts once per day. Every `load()` counts separately. Requests and CPU share the Workers plan allowances. Cloudflare documents [per-invocation limits](https://developers.cloudflare.com/dynamic-workers/usage/limits/) for CPU and subrequests. Our hosted CPU measurements below conflict with the documented cutoff. These figures concern a directly operated loader. Portal billing and actual workload costs were not verified.

## Hosted guest limits

**Decision for the single-owner cellar.** Keep the 25 ms CPU setting and the one-second fetch timeout as safeguards. Allow occasional overruns. Require evidence that the hosted runtime stops sustained computation and that the next request succeeds. A caller timeout alone cannot demonstrate termination. Keep the existing network, binding, validation, result size and rate restrictions. The [candidate](deployment.md#isolated-candidate-rehearsal) admits new programs from the authorised owner. The standalone probe keeps its fixed list. [Hosted verification](cellar-implementation-plan.md#09-rehearse-a-release-candidate) remains separate.

**Q278, 23 December 2026. Sustained computation.** Used the executor at `4fa34e6` with the same runtime settings and instrumentation as Q277 in a new temporary Worker. Only fixed POST cases were accepted. A wrong credential returned 401 and an unknown case returned 404. The 250 ms timer measured 250 ms with zero reported CPU. The following cases accumulated square roots of integers from zero through 799,999,999 into one sum, returning its integer part only after all passes.

| Passes requested | Guest CPU (ms) | Guest wall (ms) | Client elapsed (ms) | Guest outcome |
| ---------------: | -------------: | --------------: | ------------------: | ------------- |
|                1 |          1,982 |           2,006 |               2,136 | `ok`          |
|                4 |          2,025 |           2,083 |               2,216 | `exceededCpu` |
|      4, repeated |          2,025 |           2,053 |               2,181 | `exceededCpu` |

Both interrupted invocations returned failures to the harness. The 2,400-bottle query matched both counts of 400 before the first case and after each case, using 2–5 ms guest CPU. Stopped at the first interruption and its confirmation. Skipped the 20-pass case. The repeated cutoff is an observation for this configuration. It establishes neither a contractual ceiling nor the reason for the overrun. The hosted probe had no storage or write path.

**Q277, 23 December 2026. Short overruns.** The [executor](../apps/web/worker/cellar-sandbox.ts) at `617108f` requested 25 ms CPU and zero subrequests. It used a fresh Worker with no outbound access, a one-second abort signal on the fetch and an exact list of reviewed functions. A busy guest returned a valid result after both budgets. Adding a second timeout or rejecting the result afterwards cannot recover consumed CPU.

Use a separately authorised disposable Worker with synthetic inputs only. This run used Wrangler 4.175.0, compatibility date `2026-12-10`, a random name and rate namespace, a 15-minute expiry and a disposable bearer credential. Only fixed POST cases were accepted. No storage, Clerk, application routes, active schedules or persisted logs. Attach a [Tail Worker](https://developers.cloudflare.com/dynamic-workers/usage/observability/) to the dynamic module via `tails`. Correlate each input with its event using a host-generated ID. Stream only CPU, wall time, outcome, truncation and diagnostic counts and marker flags. Check the client clock separately. The [Worker clock](https://developers.cloudflare.com/workers/runtime-apis/performance/) advanced just 6 ms during the longest case. Local guest traces had reported zero for both clocks.

| Fixed workload                                         | Guest CPU (ms) | Guest wall (ms) | Observed result                                                        |
| ------------------------------------------------------ | -------------: | --------------: | ---------------------------------------------------------------------- |
| 300 ms timer                                           |              0 |             300 | Completed                                                              |
| 1,500 ms timer                                         |              0 |             991 | Canceled, host returned `wallTime` at 1,000 ms, next request succeeded |
| Drinking-window query on 2,400 bottles                 |            2–3 |             2–3 | 400 placed and 400 unplaced                                            |
| Sum 4 million square roots                             |             10 |              11 | Completed                                                              |
| Sum 150 million square roots, two runs                 |        369–376 |         370–376 | Both completed                                                         |
| Same work with limits also on `getEntrypoint`          |        373–377 |         374–378 | Both completed                                                         |
| Same work via `get` with a fresh random ID             |            375 |             375 | Completed                                                              |
| Eight groups of 4 million with a 1 ms timer after each |             95 |             103 | Completed                                                              |
| Sum 480 million square roots                           |          1,202 |           1,218 | Completed in 1,242 ms on the client, next request succeeded            |

For each sum, accumulate `Math.sqrt(i)` from zero to the fixed count exclusive and return whether the sum is positive. A final trial setting the outer Worker's `limits.cpu_ms` to 50 still returned success with 374 ms guest CPU for both 150-million cases. The measurements establish the behaviour of these configurations. They do not establish its cause or a safe alternative cutoff.

An unsuppressed control produced one marked guest log. With the standard executor, the marked console call and thrown error produced no guest logs, exceptions, diagnostics or visible markers in the sampled traces. Unavailable traces prove nothing. Fetch and TCP reported policy denial, a fresh guest saw no previous global, and a 16,500-byte string exceeded the 8 KiB output cap. A wrong credential received 401 and an unknown case received 404. With an [approximate limit](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) of 20 per minute, a sequence of 36 short calls admitted 21 then refused 15. Both a subsequent short call and the full query were rejected before loading. Rate limiting alone cannot bound a single program.
