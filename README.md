# Booze

A personal beverage cellar with one inventory shared by Codex and the browser. Each bottle has a stable identity, even before you know what it is. Add it without a purchase record or a photo. Keep the original label and correct a reading later without adding stock twice.

## Using the cellar

- **Codex** connects to the deployed `/mcp` endpoint with Clerk OAuth. Use the registered resource `https://booze.chikachow.org/mcp`. See [connecting ChatGPT and Codex](docs/deployment.md#codex-sign-in) for setup and refresh. Ask for an inventory count or the latest retained labels. [MCP tools](docs/cellar-mcp-design.md#mcp-tools) let Codex analyse the cellar, review and save changes, import selected chat photos, inspect retained photos and request an authorised label reading. Code runs in Booze.
- **Browser** supports manual intake, camera and file upload, label recognition, review and stock changes independently. Use the picker if your chat client cannot send files. A reading alone never adds a bottle.
- **Access** requires one configured subject and existing site with sole ownership. Neither sign-in nor a tool call provisions a cellar.

For a six-pack, start with one front label. Set the quantity and location while Booze reads it. Answer a question about the release or add another angle. If you pause, return to the same tab to continue editing. Codex can reopen the [retained photos and reading](docs/guided-intake.md), but unfinished choices stay in the tab. In chat, ask “Keep this front label in Booze” to import the selected photo. If the visible facts are enough, you can also add the bottles without transferring a photo. Import alone never starts recognition or adds stock.

See the [design](docs/cellar-mcp-design.md), [implementation checklist](docs/cellar-implementation-plan.md) and [release and recovery instructions](docs/deployment.md).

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
