# Booze

A private wine-cellar catalogue for finding, adding, moving, and consuming physical bottles from a phone. Wine vintages hold shared facts; bottles hold individual facts and positions. Photo capture prepares a draft for human confirmation.

## Development

Use Node 24 and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm --filter @chikachow/booze-web exec wrangler d1 migrations apply booze --local
pnpm --filter @chikachow/booze-web dev --host 127.0.0.1
```

Local D1 and R2 state lives in `apps/web/.wrangler`. Keep it when restarting development. Local authentication works only on `localhost` or `127.0.0.1` when `CLERK_SECRET_KEY` is absent. Photo extraction requires the configured AI gateway and its credential; manual bottle entry works without them.

For Clerk development, configure `VITE_CLERK_PUBLISHABLE_KEY` in `apps/web/.env.local` and Worker secrets in `apps/web/.dev.vars`. These files are ignored by Git. Production setup and data recovery are described in [deployment](docs/deployment.md).

```sh
pnpm check
pnpm --filter @chikachow/booze-web build
```

`check` first validates the frozen lockfile, declared peer requirements, and
lockfile deduplication. The required CI dependency job runs the same gates and
rejects lockfile changes. Dependency resolution permits intermediate peer
conflicts; peer validation checks the committed lockfile without installing packages
or running lifecycle scripts.
Run `pnpm dedupe --ignore-scripts` to fix avoidable duplication, then review the
lockfile and repeat the checks. Node declarations stay on the Node 24 runtime
major; Dependabot leaves major upgrades for a runtime change.

Fetch current `origin/main` before running checks: the local D1 migration test uses it as the accepted upgrade history. See [migration authoring](docs/drizzle-migrations.md) for generation and parallel edits.

The checks include migrated SQLite and D1 upgrade tests, React interaction tests, generated-theme validation, and Chrome browser tests in light and dark modes. Browser tests require Google Chrome and reserve port 4174. Playwright keeps screenshots and failure traces in the current checkout’s ignored `apps/web/test-results/` directory until the next browser run. Their server creates and migrates temporary local D1/R2 state, excludes hosted credentials and remote bindings, and removes its state on shutdown. Its D1 and R2 data are separate from `apps/web/.wrangler`. Most browser tests isolate interaction behavior with response fixtures; a small real-Worker suite verifies persisted additions, physical-bottle movement, consumption/restoration, and retries after a lost acknowledgement. The [production build](docs/deployment.md#client-bundle-checks) checks asset references and reports bundle sizes.

CI runs Chrome on a separate runner from the database and web core tests. Locally, `pnpm check` still runs both groups in sequence. To run the Worker, recovery, React and theme checks without Chrome, use `pnpm --filter @chikachow/booze-web test:core`.

The following command runs only the real browser-to-Worker scenarios.

```sh
pnpm --filter @chikachow/booze-web test:browser catalogue-real.spec.ts
```

## Project layout

| Location                                               | Responsibility                                             |
| ------------------------------------------------------ | ---------------------------------------------------------- |
| `apps/web/src`                                         | React user flows, drafts, and active-page reads            |
| `apps/web/shared`                                      | Canonical resources, input contracts, and domain values    |
| `apps/web/worker/routes`                               | HTTP authentication, input validation, and responses       |
| `apps/web/worker/*-operations.ts`                      | Complete catalogue changes, permission guards, and audit   |
| `apps/web/worker/api`                                  | Scoped queries, domain preparation, and request boundaries |
| `apps/web/worker/mcp`                                  | Bounded, site-authorised adapters to shared operations     |
| `apps/web/worker/bottle-*`, `capture-*`, `deletion.ts` | Durable capture processing and image lifecycle             |
| `packages/db`                                          | Drizzle schema and append-only D1 migrations               |

D1 is the source of truth. R2 stores images and extraction artifacts. Cloudflare Workflows coordinates extraction retries. The browser and MCP use the same site roles: owner, editor, and viewer.

See [product intent](docs/product.md) for domain contracts, [implementation status](docs/status.md) for current capabilities, the [delivery backlog](docs/backlog.md) for priorities and acceptance criteria, and the [historical project audit](docs/audit.md) for earlier findings and evidence.
