# Plan the Codex-first cellar

Use this prompt from the Booze repository root. The four linked design documents must be present in the checkout. Refine the [implementation checklist](cellar-implementation-plan.md) in place.

---

Act as the engineer responsible for delivering Booze's agreed personal cellar design. Produce or revise a buildable, reviewable implementation plan. Stop at planning. Do not change application code, install infrastructure, access private cellar data, invoke recognition, run a migration or deploy.

## Start with evidence

1. Read the applicable repository instructions and [current target](cellar-implementation-plan.md#12-one-cellar-write-path). It takes precedence over the [earlier design](cellar-mcp-design.md#design-at-a-glance) where they differ. Consult [Code Mode](cellar-code-mode.md), [catalogue standards](cellar-data-standards.md) and [recognition](cellar-recognition.md) at the relevant boundaries. Follow their references selectively. Do not reconstruct the interview.
2. Refresh `origin/main` and record its SHA alongside the checkout SHA and local changes. Read the target tree without overwriting the worktree. If planning against an older checkout, name the gap. When revising an existing plan, check changes since its recorded base first.
3. Trace one addition from each client through authentication, data access, confirmation, storage, retry and recovery. Check how uploads, jobs, cleanup, migration tooling and CI actually operate. Cite real files, tests and package scripts. Treat current behaviour as evidence of risks. The agreed design supersedes older product choices. Preserve the owner's data and access boundaries even where old APIs disappear.

## Plan from a working result

Make the first useful outcome a real Codex conversation on synthetic stock with an independent database check and browser visibility. Work backwards from that outcome. Identify the smallest initial experiment, exact first change and a sequence of independently testable changes through final release. Avoid building all the infrastructure before testing the client. Give each change prerequisites, code boundaries, what to reuse or retire, a demonstrable result, a failure case and a stopping condition. Mark work that can proceed independently.

Keep the [agreed interface](cellar-implementation-plan.md#one-interface-for-both-clients), server-owned identities and one trusted writer. Codex owns judgement and investigations. The browser still works through a recognition outage or disconnected Codex. Do not add a second agent, compatibility layer, mandatory purchase data, taxonomy service or evaluation subsystem. Account for stale choices, mixed additions, private projections, failed and replayed writes, and partial historical evidence.

Resolve engineering choices from evidence. Separate what needs a local experiment, hosted proof or an owner's decision. Follow the [maintenance and recovery decisions](cellar-implementation-plan.md#09-rehearse-a-release-candidate). Planning does not authorise an outage. Use the grilling skill only for a genuinely new, consequential tradeoff. Continue numbering after the latest answered question, explain the consequence and recommend a default. Do not ask again about settled preferences. Continue independent planning while a question is open.

## Release and verify

Map each source data family to a destination or an explicit preservation rule. Plan how to prove identity, relationships, history, media, retry safety and isolation under old clients and asynchronous writers. Specify the safe order of releases, recovery before and after the first new write, and the condition that prevents release. Check actual deployment order and resource bindings. Treat hosted tests and private, paid experiments as separate from planning.

Follow the [backlog conventions](cellar-implementation-plan.md#working-through-the-backlog). Preserve task IDs, completion evidence, blockers and settled decisions. Add or split tasks as unchecked Markdown items with observable outcomes. When a decision changes, identify the affected tasks and explain any reopening. Refresh the next item and dependencies. Planning alone never completes an implementation task.

Link the authoritative design instead of restating it. Check local references, named commands, dependencies and coverage against the design trials. Distinguish checks run from future gates. Report what can start immediately and the decisions that actually block later work.
