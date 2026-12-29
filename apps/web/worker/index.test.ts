// oxlint-disable import/max-dependencies -- Exercise MCP, maintenance, media and workflows at the Worker entrypoint.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { modernPost } from "../test/mcp.ts";
import { files, fixture, skipReading } from "./cellar-media-support.ts";
import { lookupId } from "../shared/cellar-capture.ts";
import { decidePhoto, stagePhotos } from "./cellar-media.ts";
import { requestReading, reviewReading } from "./cellar-reading.ts";
import { maintenanceKey } from "./maintenance.ts";
import type { CellarBindings } from "./index.ts";

// The entrypoint shim provides only the instance environment. Use the actual
// worker schedule, reading callbacks, MCP transport and SQLite updates.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers")
      return {
        shortCircuit: true,
        url: "data:text/javascript,export class WorkflowEntrypoint {constructor(ctx,env){this.env=env;}}",
      };
    return next(specifier, context);
  },
});
const { default: worker, CellarReadingWorkflow, serveCellar } = await import("./index.ts");
hooks.deregister();

function workerBindings(env: ReturnType<typeof fixture>["env"], started: string[]): CellarBindings {
  return {
    ...env,
    CLERK_SECRET_KEY: "sk_live_fixture",
    CLERK_PUBLISHABLE_KEY: "pk_live_" + btoa("clerk.booze.chikachow.org$"),
    CLERK_OAUTH_CLIENT_IDS: ["chatgpt", "codex"],
    CLERK_OAUTH_ISSUER: "https://clerk.booze.chikachow.org",
    PROGRAMS: { limit: async () => assert.fail("No program") },
    CELLAR_LOADER: {
      get: () => assert.fail("No cache"),
      load: () => assert.fail("No program"),
    },
    CELLAR_READING_WORKFLOW: {
      async createBatch({ instances }) {
        started.push(...instances.map((i) => i.id));
        return { created: instances, errors: [] };
      },
    },
  };
}

function scheduledTick(scheduledTime: number): ScheduledController {
  return {
    scheduledTime,
    cron: "* * * * *",
    noRetry() {
      assert.fail("Unexpected change to retry policy");
    },
  };
}

const url = "https://booze.chikachow.org/mcp";
function mcpRequest(method: string, params: object) {
  return new Request(url, {
    method: "POST",
    headers: {
      authorization: "Bearer fixture",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

function modernRequest(method: string, params: object) {
  return new Request(url, modernPost(method, params, { authorization: "Bearer fixture" }));
}

await test("the connector can discover and read in two authenticated POSTs without initialize", async (t) => {
  const { ctx, env } = fixture(t);
  const bindings = workerBindings(env, []);
  let subject = ctx.scope.subject;
  const verify = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ client_id: "chatgpt", expired: false, revoked: false, subject, aud: [url] }),
  );
  const discover = async () => worker.fetch(modernRequest("server/discover", {}), bindings);
  const read = async () =>
    worker.fetch(
      modernRequest("tools/call", {
        name: "cellar.read",
        arguments: { meta: true },
      }),
      bindings,
    );

  const info = await discover();
  assert.equal(info.status, 200);
  assert.partialDeepStrictEqual(await info.json(), {
    result: { supportedVersions: ["2026-07-28"], capabilities: { tools: { listChanged: false } } },
  });
  const response = await read();
  assert.equal(response.status, 200);
  assert.partialDeepStrictEqual(await response.json(), {
    result: { structuredContent: { revision: "change", result: null } },
  });
  assert.equal(verify.mock.callCount(), 2);
  subject = "other";
  assert.equal((await read()).status, 403);
  assert.equal((await discover()).status, 403);
});

await test("invalid envelopes, corrupt text and prior cancellation prevent a save", async (t) => {
  const { ctx, env, raw } = fixture(t);
  const bindings = workerBindings(env, []);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      client_id: "codex",
      expired: false,
      revoked: false,
      subject: ctx.scope.subject,
      aud: [url],
    }),
  );
  const params = {
    name: "cellar.edit_locations",
    arguments: {
      requestId: crypto.randomUUID(),
      expectedRevision: "change",
      changes: [{ create: { name: "Room#1" } }],
    },
  };
  const changes = () => raw.prepare("SELECT total_changes() AS n").get()?.["n"];
  const before = changes();
  const missing = mcpRequest("tools/call", params);
  missing.headers.set("Mcp-Protocol-Version", "2026-07-28");
  const mismatch = modernRequest("tools/call", params);
  mismatch.headers.set("Mcp-Name", "cellar.read");
  const original = modernRequest("tools/call", params);
  const bytes = new Uint8Array(await original.arrayBuffer());
  // Corrupt the # inside the location name, leaving the JSON syntax intact.
  bytes[bytes.indexOf(0x23)] = 0xff;
  const corrupt = new Request(url, { method: "POST", headers: original.headers, body: bytes });
  for (const [request, code] of [
    [missing, -32602],
    [mismatch, -32020],
    [corrupt, -32700],
  ] as const) {
    const reply = await worker.fetch(request, bindings);
    assert.equal(reply.status, 400);
    assert.partialDeepStrictEqual(await reply.json(), { error: { code } });
    assert.equal(changes(), before);
  }
  const cancelled = new Request(mcpRequest("tools/call", params), { signal: AbortSignal.abort() });
  assert.equal((await worker.fetch(cancelled, bindings)).status, 499);
  assert.equal(changes(), before);
  const valid = await worker.fetch(modernRequest("tools/call", params), bindings);
  assert.partialDeepStrictEqual(await valid.json(), {
    result: { structuredContent: { requestId: params.arguments.requestId } },
  });
  assert.notEqual(changes(), before);
});

await test("the stateless MCP endpoint bounds and validates POST bodies before dispatch", async (t) => {
  const { ctx, env } = fixture(t);
  const bindings = workerBindings(env, []);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      client_id: "codex",
      expired: false,
      revoked: false,
      subject: ctx.scope.subject,
      aud: [url],
    }),
  );
  const { headers } = modernRequest("server/discover", {});
  const send = async (body: string) =>
    worker.fetch(new Request(url, { method: "POST", headers, body }), bindings);
  const get = await worker.fetch(new Request(url, { headers }), bindings);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST, OPTIONS");
  assert.equal((await send(" ".repeat(512 * 1024 + 1))).status, 413);
  const malformed = await send("{");
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32700, message: "Parse error: Invalid JSON" },
  });
  headers.set("content-type", "text/plain");
  assert.equal((await send("{")).status, 415);
});

await test("only the authorised owner can submit fresh code to the worker limiter", async (t) => {
  const { env, ctx } = fixture(t);
  const bindings = workerBindings(env, []);
  const limit = t.mock.fn(async () => ({ success: false }));
  bindings.PROGRAMS = { limit };
  let subject = "other";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ client_id: "chatgpt", expired: false, revoked: false, subject, aud: [url] }),
  );
  const call = async () =>
    worker.fetch(
      mcpRequest("tools/call", {
        name: "cellar.read",
        arguments: { datasets: [], code: `() => "${crypto.randomUUID()}"` },
      }),
      bindings,
    );
  assert.equal((await call()).status, 403);
  assert.equal(limit.mock.callCount(), 0);
  subject = ctx.scope.subject;
  assert.match(await (await call()).text(), /rate/u);
  assert.equal(limit.mock.callCount(), 1);
  for (const binding of ["CELLAR_LOADER", "PROGRAMS"] as const) {
    const missing = workerBindings(env, []);
    Reflect.deleteProperty(missing, binding);
    assert.equal((await worker.fetch(new Request(url), missing)).status, 404);
  }
});

await test("Keep works at the authenticated Worker entrypoint during a reader outage", async (t) => {
  const { ctx, env } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    lookupId(),
    files,
    null,
    "find",
    skipReading,
  );
  const bindings = workerBindings(env, []);
  delete bindings.CELLAR_READING_WORKFLOW;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      client_id: "codex",
      expired: false,
      revoked: false,
      subject: ctx.scope.subject,
      aud: [url],
    }),
  );
  const list = await worker.fetch(mcpRequest("tools/list", {}), bindings);
  assert.equal(list.status, 200);
  assert.doesNotMatch(await list.text(), /cellar.recognise/u);
  const kept = await worker.fetch(
    modernRequest("tools/call", {
      name: "cellar.keep_photos",
      arguments: { captureId, evidenceIds, version: evidenceIds[0], readingId: null },
    }),
    bindings,
  );
  assert.equal(kept.status, 200);
  assert.partialDeepStrictEqual(await kept.json(), {
    result: {
      structuredContent: { captureId, evidenceIds, version: evidenceIds[0], readingId: null },
    },
  });
});

await test("MCP returns an accepted reading before dispatch and recovers its ID after a failed launch", async (t) => {
  const { ctx, env } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const started: string[] = [];
  const bindings = workerBindings(env, started);
  const workflow = bindings.CELLAR_READING_WORKFLOW;
  const gate = Promise.withResolvers<null>();
  bindings.CELLAR_READING_WORKFLOW = {
    async createBatch() {
      await gate.promise;
      throw new Error("offline");
    },
  };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      client_id: "codex",
      expired: false,
      revoked: false,
      subject: ctx.scope.subject,
      aud: [url],
    }),
  );
  const tasks: Promise<unknown>[] = [];
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The Worker only uses waitUntil.
  const execution = {
    waitUntil(task: Promise<unknown>) {
      tasks.push(task);
    },
  } as ExecutionContext;
  const call = async () =>
    worker.fetch(
      modernRequest("tools/call", {
        name: "cellar.recognise",
        arguments: {
          captureId,
          requestId: crypto.randomUUID(),
          evidenceIds,
          version: evidenceIds[0],
          predecessor: null,
        },
      }),
      bindings,
      execution,
    );
  const response = await call();
  assert.equal(tasks.length, 1);
  gate.resolve(null);
  await Promise.all(tasks);
  assert.ok(workflow);
  bindings.CELLAR_READING_WORKFLOW = workflow;
  await worker.scheduled(scheduledTick(Date.now()), bindings);
  await worker.scheduled(scheduledTick(Date.now()), bindings);
  assert.equal(started.length, 1);
  assert.partialDeepStrictEqual(await response.json(), {
    result: {
      structuredContent: {
        accepted: true,
        captureId,
        readingId: started[0],
        result: { captureId, reading: { id: started[0], status: "pending" } },
      },
    },
  });
});
await test("scheduled expiry recovers after lookup object deletion and a failed database commit", async (t) => {
  const { ctx, env, raw, storage } = fixture(t);
  const started: string[] = [];
  const bindings = workerBindings(env, started);
  const single = files.slice(0, 1);
  const retained = await stagePhotos(ctx, crypto.randomUUID(), single, null, "retain", skipReading);
  const lookup = await stagePhotos(ctx, lookupId(), single, null, "find", skipReading);
  const version = lookup.evidenceIds[0];
  assert.ok(version !== undefined);
  const intent = {
    captureId: lookup.captureId,
    evidenceIds: lookup.evidenceIds,
    version,
    predecessor: null,
    recogniseLabels: true as const,
    requestId: crypto.randomUUID(),
  };
  assert.ok(bindings.CELLAR_READING_WORKFLOW);
  await requestReading(ctx, bindings.CELLAR_READING_WORKFLOW, intent);
  assert.equal(started.length, 1);
  const original = "sites/personal/cellar/" + retained.evidenceIds[0];
  const temporary = "sites/personal/cellar/" + lookup.evidenceIds[0];
  const rows = () =>
    raw
      .prepare("SELECT count(*) n FROM cellar_evidence WHERE capture_id=?")
      .get(lookup.captureId)?.["n"];
  raw.exec(`
    UPDATE cellar_evidence SET ready_at='2026-12-20 03:04:05' WHERE source='lookup';
    CREATE TRIGGER interrupt BEFORE DELETE ON cellar_evidence WHEN old.source='lookup'
      BEGIN SELECT RAISE(ABORT, 'interrupted cleanup'); END;
  `);
  const tick = scheduledTick(Date.parse("2026-12-21T03:04:04Z"));
  await worker.scheduled(tick, bindings);
  assert.ok(storage.objects.has(temporary));
  const expired = scheduledTick(tick.scheduledTime + 2000);
  await verifyOnly(ctx.bucket);
  await worker.scheduled(expired, bindings);
  assert.ok(storage.objects.has(temporary));
  await ctx.bucket.delete(maintenanceKey);
  await assert.rejects(
    worker.scheduled(expired, bindings),
    (error: unknown) =>
      error instanceof Error &&
      error.cause instanceof Error &&
      error.cause.message === "interrupted cleanup",
  );
  assert.equal(storage.objects.has(temporary), false);
  assert.equal(rows(), 1);
  raw.exec("DROP TRIGGER interrupt");
  await ctx.bucket.put(maintenanceKey, new ArrayBuffer(0));
  await worker.scheduled(expired, bindings);
  assert.equal(rows(), 1);
  await ctx.bucket.delete(maintenanceKey);
  await worker.scheduled(expired, bindings);
  await worker.scheduled(expired, bindings);
  assert.equal(rows(), 0);
  assert.deepEqual([...storage.objects.keys()], [original]);
  assert.equal(started.length, 1);
});

async function runReading(
  env: ConstructorParameters<typeof CellarReadingWorkflow>[1],
  readingId: string,
) {
  type Action = () => Promise<unknown>;
  // Exercise the first automatic retry of a failed step unless it opts out.
  // oxlint-disable typescript/no-unsafe-type-assertion -- Only the env and WorkflowStep.do are used.
  const workflow = new CellarReadingWorkflow({} as ExecutionContext, env);
  const step = {
    async do(_name: string, config: WorkflowStepConfig | Action, action?: Action) {
      const run = typeof config === "function" ? config : action;
      assert.ok(run);
      try {
        return await run();
      } catch (error) {
        if (typeof config !== "function" && config.retries?.limit === 0) throw error;
        return run();
      }
    },
  } as unknown as WorkflowStep;
  // oxlint-enable typescript/no-unsafe-type-assertion
  return workflow.run(
    { instanceId: readingId, payload: { readingId }, timestamp: new Date(), workflowName: "trial" },
    step,
  );
}

await test("a provider outage marks the reading failed without resending the photos", async (t) => {
  const { ctx, env } = fixture(t);
  const { selection } = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", {
    ...skipReading,
    mode: "read",
  });
  const { readingId } = selection;
  assert.ok(readingId !== null);
  const reader = { ...env, CF_AIG_TOKEN: "fixture", AI_GATEWAY_URL: "https://ocr.invalid" };
  const gateway = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 503 }),
  );
  assert.equal(await runReading(reader, readingId), false);
  assert.equal(gateway.mock.callCount(), 1);
  assert.equal((await reviewReading(ctx, readingId)).failed, true);
  assert.equal(await runReading(reader, readingId), false);
  assert.equal(gateway.mock.callCount(), 1);
});

await test("closure stops token verification, scheduled reconciliation and reading failure writes across retries", async (t) => {
  const { ctx, env, read } = fixture(t);
  const started: string[] = [];
  const bindings = workerBindings(env, started);
  const { selection } = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", {
    mode: "read",
    append: false,
    version: null,
  });
  const { readingId } = selection;
  assert.ok(readingId !== null);
  assert.equal((await read(["readings"])).data.readings?.[0]?.id, readingId);
  const call = async () => worker.fetch(mcpRequest("tools/list", {}), bindings);
  let subject = ctx.scope.subject;
  const verify = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ client_id: "chatgpt", expired: false, revoked: false, subject, aud: [url] }),
  );
  const tick = scheduledTick(Date.now());
  await ctx.bucket.put(maintenanceKey, new ArrayBuffer(0));
  assert.equal((await call()).status, 503);
  assert.equal(verify.mock.callCount(), 0);
  await worker.scheduled(tick, bindings);
  await verifyOnly(ctx.bucket);
  await worker.scheduled(tick, bindings);
  assert.deepEqual(started, []);
  await ctx.bucket.delete(maintenanceKey);
  for (const status of [200, 403]) {
    assert.equal((await call()).status, status);
    subject = "other";
  }
  assert.equal(verify.mock.callCount(), 2);
  await worker.scheduled(tick, bindings);
  await worker.scheduled(tick, bindings);
  assert.deepEqual(started, [readingId]);
  const run = async () => runReading(env, readingId);
  await ctx.bucket.put(maintenanceKey, new ArrayBuffer(0));
  await assert.rejects(run(), /maintenance/iu);
  await verifyOnly(ctx.bucket);
  await assert.rejects(run(), /maintenance/iu);
  const state = async () => (await read(["readings"])).data.readings?.[0]?.failed;
  assert.equal(await state(), false);
  await ctx.bucket.delete(maintenanceKey);
  // Without a configured provider a deliberate retry now settles as failed.
  assert.equal(await run(), false);
  assert.equal(await state(), true);
  assert.equal(verify.mock.callCount(), 2);
});

await test("a stale browser and a cached MCP tool cannot add stock", async (t) => {
  const { env, ctx, raw } = fixture(t);
  const bindings = workerBindings(env, []);
  const stock = () => raw.prepare("select * from cellar_bottles order by id").all();
  const before = stock();
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      client_id: "chatgpt",
      expired: false,
      revoked: false,
      subject: ctx.scope.subject,
      aud: [url],
    }),
  );
  const obsolete = await worker.fetch(
    new Request(new URL("/api/bottles", url), { method: "POST", body: "{}" }),
    bindings,
  );
  assert.equal(obsolete.status, 410);
  const cached = await worker.fetch(
    mcpRequest("tools/call", { name: "cellar.add_bottles", arguments: {} }),
    bindings,
  );
  assert.match(await cached.text(), /not found/iu);
  assert.deepEqual(stock(), before);
});

async function verifyOnly(bucket: R2Bucket) {
  await bucket.put(maintenanceKey, new ArrayBuffer(0), { customMetadata: { mode: "verify" } });
}

await test("verification admits owner reads and photos, blocks cached writes and can close or reopen", async (t) => {
  const { ctx, env, raw, storage } = fixture(t);
  const { evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const bindings = workerBindings(env, []);
  const send = async (request: Request) => worker.fetch(request, bindings);
  const list = async () => send(mcpRequest("tools/list", {}));
  const call = async (name: string, args: object) =>
    send(mcpRequest("tools/call", { name, arguments: args }));
  let subject = ctx.scope.subject;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ client_id: "codex", expired: false, revoked: false, subject, aud: [url] }),
  );
  const local = { ...env, PROGRAMS: bindings.PROGRAMS, CELLAR_LOADER: bindings.CELLAR_LOADER };
  const browser = async (path: string, init: RequestInit = {}) =>
    serveCellar(
      new Request("http://127.0.0.1/api/cellar" + path, {
        headers: { "x-dev-user": "Alice", "content-type": "application/json" },
        ...init,
      }),
      local,
    );
  const discovery = new URL("/.well-known/oauth-protected-resource", url);
  const changes = () => raw.prepare("SELECT total_changes() AS n").get()?.["n"];
  const before = changes();
  await ctx.bucket.put(maintenanceKey, new ArrayBuffer(0), { customMetadata: { mode: "unknown" } });
  assert.equal((await list()).status, 503);
  assert.equal((await browser("?workspace=1")).status, 503);
  await verifyOnly(ctx.bucket);
  assert.equal((await send(new Request(discovery))).status, 200);
  assert.equal((await send(new Request(url))).status, 401);
  subject = "other";
  assert.equal((await list()).status, 403);
  subject = ctx.scope.subject;
  for (const response of [await list(), await send(modernRequest("tools/list", {}))]) {
    const tools = await response.text();
    assert.match(tools, /"name":"cellar.read"/u);
    assert.match(tools, /"name":"cellar.view_photo"/u);
    assert.doesNotMatch(tools, /capture review|review:\{captureId/u);
    assert.doesNotMatch(
      tools,
      /"name":"cellar.import_photos"|"name":"cellar.recognise"|"name":"cellar.register_bottles"|"name":"cellar.keep_photos"|"preview":/u,
    );
  }
  const read = await call("cellar.read", { dataset: "locations", id: "garage" });
  assert.match(await read.text(), /Garage/u);
  const workspace = await browser("?workspace=1");
  assert.equal(workspace.status, 200);
  assert.equal(workspace.headers.get("cache-control"), "private, no-store");
  const data = await workspace.text();
  assert.match(data, /"readOnly":true/u);
  assert.match(data, /Garage/u);
  assert.doesNotMatch(data, /PRIVATE foreign/u);
  const [original] = files;
  assert.ok(original);
  const media = await browser("/media");
  assert.equal(media.status, 200);
  assert.equal(media.headers.get("cache-control"), "private, no-store");
  for (const size of ["preview", "original"]) {
    const photo = await browser("/media?evidenceId=" + evidenceIds[0] + "&size=" + size);
    assert.equal(photo.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await photo.arrayBuffer(), await original.arrayBuffer());
    const reply = await call("cellar.view_photo", { evidenceId: evidenceIds[0], size });
    assert.match(await reply.text(), /"type":"image"/u);
  }
  const write = { requestId: crypto.randomUUID(), expectedRevision: "change" };
  assert.match(await (await call("cellar.import_photos", {})).text(), /not found/iu);
  assert.match(await (await call("cellar.keep_photos", {})).text(), /not found/iu);
  const blocked = await call("cellar.register_bottles", {
    ...write,
    datasets: [],
    code: "() => []",
  });
  assert.match(await blocked.text(), /not found/iu);
  const save = async () =>
    browser("", {
      method: "POST",
      body: JSON.stringify({
        command: "register_bottles",
        arguments: { ...write, entries: [{ beverage: null, action: { add: { quantity: 1 } } }] },
      }),
    });
  const body = new FormData();
  body.append("files", original);
  const upload = async () =>
    browser("/media", {
      method: "POST",
      body,
      headers: {
        "x-dev-user": "Alice",
        "x-cellar-purpose": "retain",
        "x-cellar-plan": JSON.stringify(skipReading),
        "x-cellar-request-id": crypto.randomUUID(),
      },
    });
  const created = storage.counts.created;
  assert.equal((await save()).status, 503);
  assert.equal((await upload()).status, 503);
  assert.equal(storage.counts.created, created);
  assert.equal(changes(), before);
  assert.equal(storage.counts.deletes, 0);
  await ctx.bucket.put(maintenanceKey, new ArrayBuffer(0));
  assert.equal((await send(new Request(discovery))).status, 503);
  assert.equal((await send(modernRequest("server/discover", {}))).status, 503);
  assert.equal((await list()).status, 503);
  await ctx.bucket.delete(maintenanceKey);
  assert.match(await (await list()).text(), /"name":"cellar.register_bottles"/u);
  assert.doesNotMatch(await (await browser("?workspace=1")).text(), /"readOnly"/u);
  assert.equal((await save()).status, 200);
  const receipt = await upload();
  assert.equal(receipt.status, 200);
  assert.equal(receipt.headers.get("cache-control"), "private, no-store");
  t.mock.method(ctx.bucket, "head", async () => {
    throw new Error("R2 offline");
  });
  assert.equal((await list()).status, 503);
  assert.equal((await browser("?workspace=1")).status, 503);
  assert.equal((await send(new Request(new URL("/healthz", url)))).status, 200);
});

for (const version of ["2025-11-25", "2026-07-28"]) {
  await test(`MCP ${version} cancels a photo download on disconnect`, async (t) => {
    const { ctx, env } = fixture(t);
    const bindings = workerBindings(env, []);
    bindings.PROGRAMS = { limit: async () => ({ success: true }) };
    const controller = new AbortController();
    const request = version === "2025-11-25" ? mcpRequest : modernRequest;
    const rpc = request("tools/call", {
      name: "cellar.import_photos",
      arguments: {
        requestId: crypto.randomUUID(),
        purpose: "retain",
        photos: [{ file_id: "file", download_url: "https://sdmntprfixture.oaiusercontent.com/0" }],
      },
    });
    rpc.headers.set("Mcp-Protocol-Version", version);
    let cancelled = false;
    t.mock.method(globalThis, "fetch", async (input: URL | string, init: RequestInit) => {
      if (input instanceof URL) {
        controller.abort();
        cancelled = init.signal?.aborted === true;
        return new Response(files[0]);
      }
      return Response.json({
        client_id: "codex",
        expired: false,
        revoked: false,
        subject: ctx.scope.subject,
        aud: [url],
      });
    });
    const response = await worker.fetch(new Request(rpc, { signal: controller.signal }), bindings);
    // A legacy stream can start before the handler runs. Wait for the
    // disconnect to close it before checking the download's signal.
    await response.text();
    assert.equal(cancelled, true);
  });
}

await test("native file requests require current OAuth owner, rate allowance and open storage", async (t) => {
  const { ctx, env, storage } = fixture(t);
  const started: string[] = [];
  const bindings = workerBindings(env, started);
  const link = "https://sdmntpraustraliaeast.oaiusercontent.com/photo?sig=PRIVATE";
  const args = {
    requestId: crypto.randomUUID(),
    purpose: "retain",
    photos: [{ file_id: "file-private", download_url: link }],
  };
  const call = async () =>
    worker.fetch(
      mcpRequest("tools/call", { name: "cellar.import_photos", arguments: args }),
      bindings,
    );
  let subject = "other";
  let revoked = false;
  let allow = false;
  let closing = true;
  const limit = t.mock.fn(async ({ key }: { key: string }) => {
    assert.equal(key, "cellar-import");
    return { success: allow };
  });
  bindings.PROGRAMS = { limit };
  const downloads: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL | string, init: RequestInit) => {
    if (input instanceof URL) {
      downloads.push(input.href);
      assert.equal(init.headers, undefined);
      if (closing) storage.objects.set(maintenanceKey, new ArrayBuffer(0));
      return new Response(files[0]);
    }
    assert.equal(input, "https://api.clerk.com/v1/oauth_applications/access_tokens/verify");
    return Response.json({ client_id: "codex", expired: false, revoked, subject, aud: [url] });
  });
  assert.equal((await call()).status, 403);
  subject = ctx.scope.subject;
  revoked = true;
  assert.equal((await call()).status, 401);
  assert.equal(limit.mock.callCount(), 0);
  revoked = false;
  assert.match(await (await call()).text(), /limit/u);
  assert.deepEqual(downloads, []);
  allow = true;
  assert.match(await (await call()).text(), /unavailable/u);
  assert.deepEqual(downloads, [link]);
  assert.equal(storage.counts.created, 0);
  storage.objects.delete(maintenanceKey);
  closing = false;
  assert.match(await (await call()).text(), /evidenceIds/u);
  assert.equal(storage.counts.created, 1);
  assert.deepEqual(started, []);
});

await test("a stuck removal cannot prevent expiry, other deletions or pending launches", async (t) => {
  const { ctx, env, raw, storage } = fixture(t);
  const first = files.slice(0, 1);
  const stuck = await stagePhotos(ctx, crypto.randomUUID(), first, null, "retain", skipReading);
  const [photoId] = stuck.evidenceIds;
  assert.ok(photoId !== undefined);
  const key = "sites/personal/cellar/" + photoId;
  const remove = ctx.bucket.delete.bind(ctx.bucket);
  t.mock.method(ctx.bucket, "delete", async (keys: string | string[]) => {
    if (keys === key) throw new Error("R2 unavailable");
    await remove(keys);
  });
  await assert.rejects(
    decidePhoto(ctx, { action: "removeWithReadings", photoId, readingIds: [] }),
    /R2 unavailable/u,
  );
  const plan = { ...skipReading, mode: "read" as const };
  const expired = await stagePhotos(ctx, lookupId(), first, null, "find", plan);
  raw.exec("update cellar_evidence set ready_at='2000-01-01' where source='lookup'");
  const pending = await stagePhotos(ctx, crypto.randomUUID(), first, null, "retain", plan);
  const started: string[] = [];
  await assert.rejects(
    worker.scheduled(scheduledTick(Date.now()), workerBindings(env, started)),
    /R2 unavailable/u,
  );
  assert.equal(
    raw
      .prepare("select count(*) n from cellar_evidence where capture_id=?")
      .get(expired.captureId)?.["n"],
    0,
  );
  assert.equal(storage.objects.has(key), true);
  assert.equal(storage.objects.has("sites/personal/cellar/" + expired.evidenceIds[0]), false);
  assert.deepEqual(started, [pending.selection.readingId]);
});
