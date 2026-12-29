# Cloudflare Code Mode for a private cellar

## Where the code runs

Only requests carrying `code` run JavaScript. [`cellar.read`](cellar-mcp-design.md#what-codex-sees) passes a single object to a fresh Dynamic Worker inside Booze. The caller receives the answer, revision and observation time. In the [local client comparison](cellar-implementation-plan.md#local-phase-01-evidence), even a 600-bottle projection could exceed the model's visible input. Returning a count keeps the underlying records inside Booze.

### Why separate tools

The [MCP server](../apps/web/worker/mcp/cellar-read.ts) exposes different permissions and effects for reading, writing, importing, viewing, keeping and sending images to a reader. For the [Code Mode pattern](https://developers.cloudflare.com/agents/tools/codemode/#choose-between-code-mode-and-direct-tool-calls), a function can join, group and filter data in one call. Use direct calls for types, revision, photo review and every change. Exact lookup and bottle history run code only when requested. The guest has no callable methods. The host verifies access on each request, regardless of [client confirmation](https://developers.openai.com/plugins/plan/tools).

### Why name the datasets

The [reader](../apps/web/worker/cellar-reader.ts) checks the owner and reads the revision, time and requested records in [one D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch). Explicit names let the host bound the complete input and keep unrelated private data out of the guest. Separate requests can observe different readings even at the same stock revision.

If needed, discover the array types with `{"schema":["currentStock"]}`. With `read` bound to the discovered tool, this query counts physical stock, including opened and reserved bottles.

```js
const query = ({ currentStock }) => currentStock.length;
const reply = await read({ datasets: ["currentStock"], code: query.toString() });
```

Choose the smallest complete input that answers the question.

| Form                                      | Argument to the function                                                                                                                                        |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `datasets: ["currentStock", "pastStock"]` | Both arrays at the same revision. Each lifecycle is selected before applying limits.                                                                            |
| `dataset: "bottles", id: "b7"`            | `{bottles: [bottle]}` for this ID, even if void. A missing record fails before execution. The same form works with `dataset: "operations"` and an operation ID. |
| `bottleHistory: "b7"`                     | `{entries}` for one bottle, including relevant shared changes. Unrelated operations do not count towards the input limit.                                       |

Send a self-contained function. Its local closure stays in the client. Return compact JSON with finite numbers and no `undefined` values. Compute any counts you need inside the query. Check for a tool error before interpreting the result. An [exact lookup](../apps/web/worker/cellar-projection.test.ts) can succeed when a full scan exceeds the row budget.

### From a query to a change

Use a query to identify the targets and consequences the owner needs to consider. Send [a command](cellar-mcp-design.md#how-changes-work) once the instruction is clear. Commands accept no code. Booze resolves constrained matches, checks exact IDs and calculates effects at the inspected revision. A read confers no authority to act. The browser can save without a working sandbox.

### Retrying a successful empty selection

A complete query returning zero can answer the question immediately. If a submitted write changes nothing, the [receipt](cellar-mcp-design.md#one-write-and-its-recovery) settles the request at its original revision. Retry that request unchanged. Running the selection again could pick up later arrivals.

## What generated code can do

The [executor](../apps/web/worker/cellar-sandbox.ts) loads a fresh [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/api-reference/) for each program. It sets [`globalOutbound: null`](https://developers.cloudflare.com/dynamic-workers/usage/egress-control/), passes no bindings and requests zero subrequests. Code and data travel separately. It suppresses console output, rejects invalid results and caps the response while streaming. Any selected field can appear in the answer. Select private datasets deliberately and filter them inside the query.

| Resource                                | Limit                                 |
| --------------------------------------- | ------------------------------------- |
| Source                                  | 8 KiB                                 |
| Rows per input array                    | 4,096                                 |
| Validated snapshot                      | 2 MiB total, 512 KiB for exact lookup |
| Transport to guest                      | 512 KiB, using gzip when needed       |
| Guest output and structured read result | 8 KiB each                            |

The host rate-limits program execution. A limit error leaves the cellar unchanged. Narrow the selection or return a smaller answer. Never infer a zero from a failed query or silently combine partial snapshots.

## Hosted guest limits

The 25 ms CPU setting and one-second fetch timeout are safeguards. A caller timeout alone cannot demonstrate termination. The hosted measurements below used fixed workloads on temporary Workers in December 2026. They document overruns and recovery on those builds. Local MCP SDK tests cannot establish hosted enforcement. See the [candidate rehearsal](deployment.md#isolated-candidate-rehearsal) and [release evidence](cellar-implementation-plan.md#09-rehearse-a-release-candidate) for separate application checks.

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
