import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";

import { measureClientBundle } from "./check-client-bundle.mjs";
import { buildCellar } from "./build-cellar.ts";

void it("builds the candidate at the origin root with only a publishable Clerk key", async (context) => {
  const directory = mkdtempSync(path.join(tmpdir(), "booze-cellar-browser-"));
  context.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  for (const invalid of ["", "sk_test_private"]) {
    await assert.rejects(buildCellar(directory, invalid), /publishable key/u);
  }
  const key = "pk_test_YnVuZGxlLWJ1ZGdldC1jaS5jbGVyay5hY2NvdW50cy5kZXYk";
  await buildCellar(directory, key);
  measureClientBundle(directory);
  const assets = path.join(directory, "assets");
  assert.ok(
    readdirSync(assets).some(
      (file) => file.endsWith(".js") && readFileSync(path.join(assets, file), "utf8").includes(key),
    ),
  );
});

void it("reports large assets in the job summary without blocking the build", (context) => {
  const directory = mkdtempSync(path.join(tmpdir(), "booze-bundle-build-"));
  context.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  const script = path.join(directory, "scripts/check-client-bundle.mjs");
  const client = path.join(directory, "dist/client");
  const summary = path.join(directory, "summary.md");
  mkdirSync(path.dirname(script));
  mkdirSync(path.join(client, "assets"), { recursive: true });
  copyFileSync(new URL("./check-client-bundle.mjs", import.meta.url), script);
  writeFileSync(
    path.join(client, "index.html"),
    '<script src="/assets/app.js"></script><link rel="stylesheet" href="/assets/app.css">',
  );
  writeFileSync(path.join(client, "assets/app.js"), "x".repeat(1_000_000));
  writeFileSync(path.join(client, "assets/app.css"), "body {}");
  writeFileSync(summary, "Earlier step\n");
  const output = execFileSync(process.execPath, [script], {
    encoding: "utf8",
    env: { GITHUB_STEP_SUMMARY: summary, VITE_CLERK_PUBLISHABLE_KEY: "fixture-key" },
  });
  assert.match(output, /with browser key/u);
  assert.match(output, /1000000/u);
  assert.doesNotMatch(output, /fixture-key/u);
  assert.equal(readFileSync(summary, "utf8"), `Earlier step\n${output}`);
});

void describe("measureClientBundle", () => {
  void it("counts HTML script and module-preload assets once, excluding lazy chunks from initial bytes", (context) => {
    const directory = mkdtempSync(path.join(tmpdir(), "booze-bundle-test-"));
    context.after(() => {
      rmSync(directory, { recursive: true, force: true });
    });
    mkdirSync(path.join(directory, "assets"));
    const entry = 'import "./shared.js"; console.log("entry");';
    const shared = 'console.log("shared");';
    const other = 'console.log("other preload");';
    const lazy = 'console.log("loaded on demand");';
    const css = "body { color: black; }";
    for (const [name, contents] of Object.entries({
      "entry.js": entry,
      "shared.js": shared,
      "other.js": other,
      "lazy.js": lazy,
      "style.css": css,
    })) {
      writeFileSync(path.join(directory, "assets", name), contents);
    }
    writeFileSync(
      path.join(directory, "index.html"),
      `
      <script type="module" src="/assets/entry.js"></script>
      <link rel="modulepreload" crossorigin href="/assets/shared.js">
      <link href="/assets/other.js" rel="modulepreload" crossorigin>
      <link rel="modulepreload" href="/assets/shared.js">
      <link rel="modulepreload" href="/assets/entry.js">
      <link rel="stylesheet" href="/assets/style.css">
    `,
    );
    const measurement = measureClientBundle(directory);
    assert.deepEqual(measurement.initial, {
      bytes: Buffer.byteLength(entry + shared + other),
      gzipBytes:
        gzipSync(entry).byteLength + gzipSync(shared).byteLength + gzipSync(other).byteLength,
    });
    assert.equal(
      measurement.totalJavaScriptGzipBytes,
      measurement.initial.gzipBytes + gzipSync(lazy).byteLength,
    );
    assert.deepEqual(measurement.initialCss, {
      bytes: Buffer.byteLength(css),
      gzipBytes: gzipSync(css).byteLength,
    });
  });

  void it("rejects missing preloaded JavaScript and a missing second stylesheet", (context) => {
    const directory = mkdtempSync(path.join(tmpdir(), "booze-bundle-test-"));
    context.after(() => {
      rmSync(directory, { recursive: true, force: true });
    });
    mkdirSync(path.join(directory, "assets"));
    writeFileSync(path.join(directory, "assets", "entry.js"), 'console.log("entry");');
    writeFileSync(path.join(directory, "assets", "style.css"), "body {}");
    writeFileSync(
      path.join(directory, "index.html"),
      `
      <script type="module" src="/assets/entry.js"></script>
      <link rel="modulepreload" href="/assets/missing.js">
      <link rel="stylesheet" href="/assets/style.css">
      <link rel="stylesheet" href="/assets/components.css">
    `,
    );
    assert.throws(() => measureClientBundle(directory), /initial JavaScript asset.*missing/u);
    writeFileSync(path.join(directory, "assets", "missing.js"), "export {};");
    assert.throws(() => measureClientBundle(directory), /initial CSS asset.*missing/u);
  });
});
