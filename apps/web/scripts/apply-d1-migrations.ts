import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { z } from "zod";

const web = path.resolve(import.meta.dirname, "..");
const repository = path.resolve(web, "../..");
const folder = "packages/db/migrations/";
// The first release with both durable addition receipts and upload manifests.
// Production must already have this entire lineage before automatic upgrades.
const deployed = "1ebc333b6a5f84aad9196a98ae607ce6b6ac903a";
const ledger = z.tuple([
  z.object({
    success: z.literal(true),
    results: z.array(
      z.object({
        id: z.int().positive(),
        lastId: z.int().positive(),
        name: z.string().min(1),
        applied_at: z.string().min(1),
      }),
    ),
  }),
]);

export function releaseHistory(root = repository, baseline = deployed): string[][] {
  function git(...args: string[]) {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" });
  }

  git("merge-base", "--is-ancestor", baseline, "HEAD");
  const revisions = git(
    "log",
    "--first-parent",
    "--reverse",
    "--format=%H",
    baseline + "..HEAD",
    "--",
    folder,
  )
    .split("\n")
    .filter(Boolean);
  // A rebased PR can contain edits to SQL introduced in that same push.
  // CI checks immutability against the accepted target. Only complete trees
  // whose SQL paths and blob IDs survive can explain an applied batch.
  function tree(revision: string) {
    return git("ls-tree", "-r", "-z", revision, "--", folder)
      .split("\0")
      .filter((entry) => entry.endsWith(".sql"));
  }
  function names(entries: string[]) {
    return entries.map((entry) => entry.slice(entry.indexOf("\t") + 1 + folder.length)).toSorted();
  }
  let previous = tree(baseline);
  const latest = tree("HEAD");
  assert.ok(
    previous.every((entry) => latest.includes(entry)),
    "Accepted migration changed or disappeared",
  );
  const history = [names(previous)];
  for (const revision of revisions) {
    const entries = tree(revision);
    if (
      entries.length <= previous.length ||
      !previous.every((entry) => entries.includes(entry)) ||
      !entries.every((entry) => latest.includes(entry))
    )
      continue;
    history.push(names(entries));
    previous = entries;
  }
  const candidate = history.at(-1);
  assert.deepEqual(candidate, names(latest), "Incomplete migration history");
  const files = readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".sql"))
    .toSorted();
  assert.deepEqual(files, candidate, "Migration files differ from the tested checkout");
  git("diff", "--exit-code", "HEAD", "--", folder);
  return history;
}

type RunD1 = (args: string[]) => string;
export function applyRelease(
  history: readonly (readonly string[])[],
  run: RunD1,
  database = "booze",
): void {
  const readLedger = () => {
    const rows = ledger.parse(
      JSON.parse(
        run([
          "execute",
          database,
          "--command",
          "SELECT id, name, applied_at, (SELECT seq FROM sqlite_sequence WHERE name='d1_migrations') AS lastId FROM d1_migrations ORDER BY id",
          "--json",
        ]),
      ),
    )[0].results;
    // Production's retained rows start above one. Anchor to the sequence
    // high-water mark so deleting the last row cannot make it look pending.
    for (const [index, row] of rows.entries()) {
      assert.equal(row.id + rows.length - index - 1, row.lastId, "Missing entries in D1 ledger");
    }
    return rows.map(({ id, name, applied_at }) => ({ id, name, applied_at }));
  };
  const before = readLedger();
  const applied = before.map((row) => row.name);
  const candidate = history.at(-1);
  const accepted = history[0];
  assert.ok(candidate && accepted && accepted.length > 0);
  assert.deepEqual(
    applied.slice(0, accepted.length),
    accepted,
    "Missing or reordered D1 ledger baseline",
  );
  // Each deployment appends its pending files in filename order. A superseded
  // commit can be skipped, and an earlier filename can arrive in a later push.
  let matched = accepted;
  for (const release of history.slice(1)) {
    const previous = matched;
    const additions = release.filter((name) => !previous.includes(name));
    if (additions.every((name, i) => applied[previous.length + i] === name)) matched = release;
  }
  assert.equal(matched.length, applied.length, "D1 ledger does not match a release from main");
  const pending = candidate.filter((name) => !applied.includes(name));
  if (pending.length === 0) return;
  run(["migrations", "apply", database]);
  const after = readLedger();
  assert.deepEqual(after.slice(0, before.length), before, "Existing D1 ledger rows changed");
  assert.deepEqual(
    after.map((row) => row.name),
    [...applied, ...pending],
    "Unexpected D1 ledger after migration",
  );
}

if (import.meta.main) {
  assert.deepEqual(process.argv.slice(2), ["--remote"]);
  applyRelease(
    releaseHistory(),
    (args) =>
      execFileSync(
        process.execPath,
        [
          path.join(web, "node_modules/wrangler/bin/wrangler.js"),
          "d1",
          ...args,
          "--remote",
          "--config",
          "wrangler.jsonc",
        ],
        {
          cwd: web,
          encoding: "utf8",
          stdio: ["ignore", args[0] === "execute" ? "pipe" : "inherit", "inherit"],
        },
      ) ?? "",
  );
}
