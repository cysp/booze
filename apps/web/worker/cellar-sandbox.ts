import type { SelectedDatasets } from "../shared/cellar.ts";
import {
  maximumSnapshotBytes,
  maximumProgramRows,
  maximumDatasetBytes,
  maximumResultBytes,
  ProgramLimit,
} from "./cellar-reader.ts";

export type ProgramBindings = {
  CELLAR_LOADER: WorkerLoader;
  PROGRAMS: RateLimit;
};

const encoder = new TextEncoder();
const main = `
import "./quiet.js";
import query from "./query.js";
export default {
  async fetch(request) {
    try {
      const data = request.headers.has("x-gzip")
        ? await new Response(request.body.pipeThrough(new DecompressionStream("gzip"))).json()
        : await request.json();
      const result = await query(data);
      const body = JSON.stringify(result, (_, value) => {
        if (typeof value === "number" && !Number.isFinite(value)) throw Error();
        if (["undefined", "function", "symbol"].includes(typeof value)) throw Error();
        if (value && typeof value === "object" && !Array.isArray(value) &&
            Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw Error();
        return value;
      });
      return new Response(body);
    } catch {
      return new Response(null, {status:400});
    }
  }
};`;

// Compress only a validated server snapshot, never caller-supplied compressed bytes.
export async function programInput(
  data: SelectedDatasets,
): Promise<{ body: Uint8Array<ArrayBuffer>; headers: Record<string, string> }> {
  if (Object.values(data).some((rows) => (rows?.length ?? 0) > maximumProgramRows))
    throw new ProgramLimit("datasetRows");
  const plain = encoder.encode(JSON.stringify(data));
  if (plain.length <= maximumDatasetBytes) return { body: plain, headers: {} };
  if (plain.length > maximumSnapshotBytes) throw new ProgramLimit("datasetBytes");
  const gzip = new Blob([plain]).stream().pipeThrough(new CompressionStream("gzip"));
  const body = new Uint8Array(await new Response(gzip).arrayBuffer());
  if (body.length > maximumDatasetBytes) throw new ProgramLimit("datasetBytes");
  return { body, headers: { "x-gzip": "1" } };
}

export async function runProgram(
  env: ProgramBindings,
  code: string,
  data: SelectedDatasets,
): Promise<unknown> {
  if (encoder.encode(code).length > 8192) throw new ProgramLimit("sourceBytes");
  if (!(await env.PROGRAMS.limit({ key: "cellar" })).success) throw new ProgramLimit("rate");
  const input = await programInput(data);
  // Fresh isolate per call. Only the selected JSON crosses into the guest.
  const worker = env.CELLAR_LOADER.load({
    compatibilityDate: "2026-12-10",
    globalOutbound: null,
    // Busy guests can exceed the requested CPU and fetch timeout before termination (Q278).
    limits: { cpuMs: 25, subRequests: 0 },
    mainModule: "main.js",
    modules: {
      "main.js": main,
      "quiet.js":
        'Object.defineProperty(globalThis, "console", {value: new Proxy({}, {get: () => () => {}})});',
      "query.js": `export default (\n${code}\n);`,
    },
  });
  const signal = AbortSignal.timeout(1000);
  try {
    const response = await worker.getEntrypoint().fetch("https://query.invalid/", {
      method: "POST",
      ...input,
      signal,
    });
    return await readOutput(response);
  } catch (error) {
    if (signal.aborted) throw new ProgramLimit("wallTime");
    throw error;
  }
}

async function readOutput(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error("Query failed");
  const reader = response.body.getReader();
  const output = new Uint8Array(maximumResultBytes);
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    const chunk: unknown = part.value;
    if (!(chunk instanceof Uint8Array)) throw new TypeError("Invalid response");
    if (length + chunk.length > output.length) {
      void reader.cancel();
      throw new ProgramLimit("resultBytes");
    }
    output.set(chunk, length);
    length += chunk.length;
  }
  const result: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(output.subarray(0, length)),
  );
  return result;
}
