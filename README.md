# Booze

A personal beverage cellar with one inventory shared by Codex and the browser. Each bottle has a stable identity, even before you know what it is. Add it without a purchase record or a photo. Keep the original label if you want to revisit it. Identify bottles later without adding them twice.

## Using the cellar

- **Codex** connects to the deployed `/mcp` endpoint with Clerk OAuth. Use the registered resource `https://booze.chikachow.org/mcp`. See [connecting ChatGPT and Codex](docs/deployment.md#codex-sign-in) for setup and refresh. Ask for an inventory count or the latest retained labels. [MCP tools](docs/cellar-mcp-design.md#mcp-tools) let Codex query the cellar, save agreed changes, import selected chat photos, keep or inspect photos and request an authorised reading. Only queries run code.
- **Browser** supports manual intake, camera and file upload, label recognition, review and stock changes independently. Use the picker if your chat client cannot send files. A reading alone never adds a bottle.
- **[Tonight](docs/cellar-mcp-design.md#choosing-a-bottle)** suggests up to three beverages and shows where to find each bottle. Ask in chat or open Tonight beside Stock. Follow **View in Booze** to check the original bottles against today’s cellar.
- **Access** requires one configured subject and existing site with sole ownership. Neither sign-in nor a tool call provisions a cellar.

For a six-pack, tell Codex “Add six of these to Garage” or select the drink, quantity and location in the browser. You can register unknown bottles and identify them later. To register a shelf, add each group as you go. There’s no need to count the whole shelf first.

If the label is enough in chat, skip the upload. Otherwise [use one front photo](docs/guided-intake.md) and add a specific angle if needed. You can set quantity and location while Booze reads. Photos are temporary by default. Choose Keep to retain them. Both clients can reopen the photos and reading while available. Unfinished edits stay in the tab or chat. Import alone never starts recognition or adds stock.

See the [design](docs/cellar-mcp-design.md), [command examples and receipts](docs/cellar-mcp-command-design.md), [implementation checklist](docs/cellar-implementation-plan.md) and [release and recovery instructions](docs/deployment.md).

## Development

Use Node 24, the pinned pnpm and Google Chrome. Fetch current `origin/main` for the populated D1 upgrade test. The tests use synthetic fixtures, temporary local D1 and R2 storage, loopback Workers and a fixture reader. They require no Codex login or provider account.

```sh
pnpm install --frozen-lockfile
pnpm check
```

From `apps/web`, use `pnpm run test:core` for the Worker, recovery and React suites, or `pnpm run test:browser` for Chrome and MCP integration. Narrow the latter to `node scripts/cellar-move.ts --browser` for intake or append `--without-reader` for manual recovery. The MCP client uses the SDK directly. This suite does not measure model quality, hosted guest limits or phone camera behaviour.

The [single build](docs/deployment.md#build-the-worker-and-browser) requires a Clerk publishable key and the approved OAuth client IDs in the shell. Follow the [Clerk migration checklist](docs/clerk-migration.md) before the first production release. For interactive development with Clerk use separate local bindings, the matching owner and a seeded local database. Never use a hosted deployment as a test fixture.

## Where to work

| Location                           | Responsibility                                                          |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `apps/web/src`                     | Browser intake, photos, history and inventory                           |
| `apps/web/shared`                  | Domain values, datasets and changes                                     |
| `apps/web/worker/index.ts`         | Worker entry, maintenance gate and scheduled recovery                   |
| `apps/web/worker/routes/cellar.ts` | Browser API and MCP composition                                         |
| `apps/web/worker/mcp`              | OAuth transport and Code Mode tools                                     |
| `apps/web/worker/cellar-*.ts`      | Reader, writer, media and recognition                                   |
| `apps/web/scripts/cellar-transfer` | Private owner export and archive verification                           |
| `packages/db`                      | Drizzle schema and [append-only D1 history](docs/drizzle-migrations.md) |
