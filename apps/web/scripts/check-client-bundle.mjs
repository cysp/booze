/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access -- Node executes this dependency-free bundle check directly. */
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { env } from "node:process";
import { gzipSync } from "node:zlib";

export function measureClientBundle(clientDirectory) {
  const assetsDirectory = path.join(clientDirectory, "assets");
  const assetNames = readdirSync(assetsDirectory);
  const assetMeasurements = assetNames.map((file) => {
    const filePath = path.join(assetsDirectory, file);
    const contents = readFileSync(filePath);
    return {
      bytes: contents.byteLength,
      file,
      gzipBytes: gzipSync(contents).byteLength,
    };
  });
  const javaScriptFiles = assetMeasurements.filter(({ file }) => file.endsWith(".js"));
  const indexHtml = readFileSync(path.join(clientDirectory, "index.html"), "utf8");
  const initialSources = new Set([
    ...[...indexHtml.matchAll(/<script[^>]+src="\/assets\/([^" ]+\.js)"/gu)].map(
      (match) => match[1],
    ),
    ...[
      ...indexHtml.matchAll(
        /<link\b(?=[^>]*\brel="modulepreload")[^>]*\bhref="\/assets\/([^" ]+\.js)"/gu,
      ),
    ].map((match) => match[1]),
  ]);
  if (initialSources.size === 0) {
    throw new Error("Could not identify initial JavaScript assets from index.html.");
  }
  const initialFiles = javaScriptFiles.filter(({ file }) => initialSources.has(file));
  if (initialFiles.length !== initialSources.size) {
    throw new Error("An initial JavaScript asset referenced by index.html is missing.");
  }
  const initial = {
    bytes: initialFiles.reduce((total, file) => total + file.bytes, 0),
    gzipBytes: initialFiles.reduce((total, file) => total + file.gzipBytes, 0),
  };
  const largest = javaScriptFiles.toSorted((left, right) => right.bytes - left.bytes)[0];
  if (largest === undefined) {
    throw new Error("No client JavaScript assets were built.");
  }
  const initialCssSources = new Set(
    Array.from(
      indexHtml.matchAll(/<link[^>]+href="\/assets\/([^"]+\.css)"[^>]*>/gu),
      (match) => match[1],
    ),
  );
  const initialCssFiles = assetMeasurements.filter(({ file }) => initialCssSources.has(file));
  if (initialCssSources.size === 0) {
    throw new Error("Could not identify initial CSS assets from index.html.");
  }
  if (initialCssFiles.length !== initialCssSources.size) {
    throw new Error("An initial CSS asset referenced by index.html is missing.");
  }
  const initialCss = {
    bytes: initialCssFiles.reduce((total, file) => total + file.bytes, 0),
    gzipBytes: initialCssFiles.reduce((total, file) => total + file.gzipBytes, 0),
  };
  const totalFontBytes = assetMeasurements
    .filter(({ file }) => /\.(?:woff2?|ttf|otf)$/u.test(file))
    .reduce((total, file) => total + file.bytes, 0);
  return {
    initialCss,
    initial,
    largest,
    totalFontBytes,
    totalJavaScriptGzipBytes: javaScriptFiles.reduce((total, file) => total + file.gzipBytes, 0),
  };
}

if (import.meta.main) {
  const clientDirectory = path.resolve(import.meta.dirname, "..", process.argv[2] ?? "dist/client");
  const { initial, initialCss, largest, totalFontBytes, totalJavaScriptGzipBytes } =
    measureClientBundle(clientDirectory);
  const summary = env["GITHUB_STEP_SUMMARY"] ?? "";
  const hasKey =
    Boolean(env["VITE_CLERK_PUBLISHABLE_KEY"]) || Boolean(env["CLERK_PUBLISHABLE_KEY"]);
  const mode = hasKey ? "with browser key" : "without browser key";
  const label =
    process.argv[2] === undefined ? "Client bundle" : `Client bundle in ${process.argv[2]}`;
  const report = `### ${label}${summary === "" ? "" : ` (${mode})`}

| Assets | Bytes | Gzip bytes |
| --- | ---: | ---: |
| Entry and preloaded JavaScript | ${initial.bytes} | ${initial.gzipBytes} |
| Initial CSS | ${initialCss.bytes} | ${initialCss.gzipBytes} |
| Largest JavaScript chunk | ${largest.bytes} | ${largest.gzipBytes} |
| All JavaScript including lazy chunks | — | ${totalJavaScriptGzipBytes} |
| All fonts | ${totalFontBytes} | — |

`;
  process.stdout.write(report);
  if (summary !== "") {
    appendFileSync(summary, report);
  }
}
