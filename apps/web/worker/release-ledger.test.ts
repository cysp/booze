import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { applyRelease, releaseHistory } from "../scripts/apply-d1-migrations.ts";

const first = "0000_initial.sql";
const a = "20260602000000_a/migration.sql";
const b = "20260603000000_b/migration.sql";
const c = "20260604000000_c/migration.sql";
// B reached main before the independently authored A.
const history = [[first], [first, b], [first, a, b], [first, a, b, c]];

function response(names: string[]) {
  return JSON.stringify([
    {
      success: true,
      results: names.map((name, index) => ({
        id: index + 1,
        lastId: names.length,
        name,
        applied_at: "2026-06-10",
      })),
    },
  ]);
}

void it("stops before any write on missing, unknown, duplicate, or inexplicably ordered D1 history", () => {
  for (const names of [
    [],
    [a],
    [first, "obsolete.sql"],
    [first, b, b],
    [first, c, b, a],
    [first, c],
  ]) {
    const calls: string[] = [];
    assert.throws(() => {
      applyRelease(history, ([command]) => {
        calls.push(String(command));
        return response(names);
      });
    }, /D1 ledger/u);
    assert.deepEqual(calls, ["execute"]);
  }
});

void it("rejects a reordered baseline before applying pending SQL", () => {
  const calls: string[] = [];
  assert.throws(() => {
    applyRelease(
      [
        [first, a, b],
        [first, a, b, c],
      ],
      ([command]) => {
        calls.push(String(command));
        return response([first, b, a]);
      },
    );
  }, /reordered D1 ledger baseline/u);
  assert.deepEqual(calls, ["execute"]);
});

void it("accepts deployed or skipped intermediate releases, applying only after verification", () => {
  for (const prior of [[first], [first, b], [first, a, b], [first, b, a], [first, a, b, c]]) {
    const pending = [first, a, b, c].filter((name) => !prior.includes(name));
    const calls: string[] = [];
    applyRelease(history, ([command]) => {
      const migrated = calls.includes("migrations");
      calls.push(String(command));
      return response(migrated ? [...prior, ...pending] : prior);
    });
    assert.deepEqual(
      calls,
      pending.length > 0 ? ["execute", "migrations", "execute"] : ["execute"],
    );
  }
});

void it("rejects malformed reads and refuses deployment after a partial apply or a rewritten ledger", () => {
  for (const output of [
    "",
    "[]",
    '{"success":false}',
    response([first, b]),
    response([first, a, b, c]),
    response([first, b, a, c]).replace("2026", "2027"),
  ]) {
    const inputs = [response([first, b]), "", output];
    assert.throws(() => {
      applyRelease(history, () => inputs.shift() ?? "");
    });
  }
});

void it("rejects missing trailing ledger entries before treating them as pending migrations", () => {
  const calls: string[] = [];
  assert.throws(() => {
    applyRelease(history, ([command]) => {
      calls.push(String(command));
      return response([first]).replace('"lastId":1', '"lastId":2');
    });
  }, /D1 ledger/u);
  assert.deepEqual(calls, ["execute"]);
});

void it("accepts an established production sequence that starts above one", () => {
  const names = [first, a, b, c];
  applyRelease(history, ([command]) => {
    assert.equal(command, "execute");
    return JSON.stringify([
      {
        success: true,
        results: names.map((name, index) => ({
          id: index + 10,
          lastId: names.length + 9,
          name,
          applied_at: "2026-06-10",
        })),
      },
    ]);
  });
});

void it("allows corrections within a rebased addition but never rewrites the deployed baseline", () => {
  const root = mkdtempSync(path.join(tmpdir(), "booze-release-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  function commit(name: string, sql: string) {
    const file = path.join(root, "packages/db/migrations", name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, sql);
    git("add", "--", file);
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "fixture",
    );
  }
  try {
    git("init", "-q");
    commit(first, "SELECT 1;");
    const baseline = git("rev-parse", "HEAD");
    commit(b, "SELECT 2;");
    commit(a, "SELECT 3;");
    commit(b, "SELECT 4;");
    // The intermediate B was never releasable with its final contents.
    assert.deepEqual(releaseHistory(root, baseline), [[first], [first, a, b]]);
    commit(first, "SELECT 5;");
    assert.throws(() => releaseHistory(root, baseline), /Accepted migration changed/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
