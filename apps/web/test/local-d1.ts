import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { env } from "node:process";
import path from "node:path";
import { cli, migrationArgs } from "../scripts/apply-d1-migrations.ts";

export const localId = "00000000-0000-4000-8000-000000000099";

export function localD1(state: string, args: readonly string[]): string {
  return execFileSync(process.execPath, [cli, "d1", ...args, "--local", "--persist-to", state], {
    cwd: path.dirname(state),
    encoding: "utf8",
    timeout: 60_000,
    env: { ...env, CI: "true" },
    stdio: "pipe",
  });
}

export function migrateLocal(state: string, directory?: string): string {
  return localD1(state, migrationArgs(localId, directory));
}

// Read the persisted database independently of the Worker and CLI responses.
export function databaseFile(state: string): string {
  const folder = path.join(state, "v3", "d1");
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".sqlite") && path.basename(file) !== "metadata.sqlite",
  );
  assert.equal(files.length, 1);
  return path.join(folder, files[0] ?? "");
}
