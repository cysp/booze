import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { z } from "zod";
import { mcpCalls } from "./mcp.ts";
const limit = (reason: string) => ({
  isError: true,
  content: [
    { type: "text", text: JSON.stringify({ error: "limit", limit: reason, coverage: {} }) },
  ],
});
export async function checkIsolation(port: number, owner: string): Promise<void> {
  const url = new URL("http://127.0.0.1:" + port + "/mcp");
  async function call(code: string) {
    const [result] = await mcpCalls(url, owner, [
      { tool: "cellar.read", arguments: { code, datasets: [] } },
    ]);
    assert.ok(result);
    return result;
  }
  const mark = "() => { console.log('TRIAL_LOG_SENTINEL'); globalThis.sentinel = 1; return true; }";
  const fresh = "() => globalThis.sentinel ?? null";
  const socket = `async () => {
  const { connect } = await import("cloudflare:sockets");
  try {
    await connect({hostname:"probe.invalid",port:443}).opened;
    return "reachable";
  } catch (error) {
    return error.message;
  }
}`;
  const invalid = [
    "() => undefined",
    "() => NaN",
    "() => new Map()",
    "() => {throw Error('private')}",
  ];
  const largeResult = "() => '棚'.repeat(2800)";
  const longSource = "() => 1 /*" + "棚".repeat(2800) + "*/";
  const slow = "async () => {await new Promise(r => setTimeout(r,1500)); return 1}";
  const failure = { isError: true, content: [{ type: "text", text: "Program failed." }] };

  // A positive control distinguishes denied egress from a dead destination.
  let hits = 0;
  const listener = createServer((_, res) => {
    hits += 1;
    res.end("reachable");
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  try {
    const address = listener.address();
    assert.ok(address !== null && typeof address === "object");
    const target = "http://127.0.0.1:" + address.port;
    assert.equal(await (await fetch(target)).text(), "reachable");
    const probe = `async () => {try {await fetch("${target}"); return "reachable";} catch {return "blocked";}}`;
    assert.partialDeepStrictEqual((await call(mark))["structuredContent"], {
      coverage: {},
      result: true,
    });
    assert.partialDeepStrictEqual((await call(fresh))["structuredContent"], {
      coverage: {},
      result: null,
    });
    for (const code of invalid) assert.deepEqual(await call(code), failure);
    assert.deepEqual(await call(largeResult), limit("resultBytes"));
    assert.deepEqual(await call(longSource), limit("sourceBytes"));
    assert.deepEqual(await call(slow), limit("wallTime"));
    const denied = await call(probe);
    assert.partialDeepStrictEqual(denied["structuredContent"], { coverage: {}, result: "blocked" });
    const connection = await call(socket);
    const reason = z.object({ result: z.string() }).parse(connection["structuredContent"]).result;
    assert.match(reason, /not permitted to access the internet/u);
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const next = await call(fresh);
      if (next["isError"] === true) {
        assert.deepEqual(next, limit("rate"));
        assert.equal(hits, 1);
        return;
      }
    }
    assert.fail("Rate limit was not enforced");
  } finally {
    listener.close();
  }
}
