import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { WorkflowStep } from "cloudflare:workers";
import { files, fixture } from "./cellar-media-support.ts";
import { stagePhotos } from "./cellar-media.ts";
import { requestReading } from "./cellar-reading.ts";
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
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files, null, "find");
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
    mcpRequest("tools/call", { name: "cellar.write", arguments: { media: { retain: captureId } } }),
    bindings,
  );
  assert.equal(kept.status, 200);
  assert.partialDeepStrictEqual(await kept.json(), {
    result: { structuredContent: { media: { captureId }, changed: 0 } },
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
    { mode: "keep", append: false, version: null },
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
      mcpRequest("tools/call", {
        name: "cellar.recognise",
        arguments: {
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
    result: { structuredContent: { captureId, readingId: started[0] } },
  });
});
await test("scheduled expiry recovers after lookup object deletion and a failed database commit", async (t) => {
  const { ctx, env, raw, storage } = fixture(t);
  const started: string[] = [];
  const bindings = workerBindings(env, started);
  const single = files.slice(0, 1);
  const retained = await stagePhotos(ctx, crypto.randomUUID(), single);
  const lookup = await stagePhotos(ctx, crypto.randomUUID(), single, null, "find");
  const intent = {
    evidenceIds: lookup.evidenceIds,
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
    UPDATE cellar_evidence SET recorded_at='2026-12-20 03:04:05';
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
  await assert.rejects(worker.scheduled(expired, bindings), /interrupted cleanup/u);
  assert.equal(storage.objects.has(temporary), false);
  assert.equal(rows(), 2);
  raw.exec("DROP TRIGGER interrupt");
  await ctx.bucket.put(maintenanceKey, new ArrayBuffer(0));
  await worker.scheduled(expired, bindings);
  assert.equal(rows(), 2);
  await ctx.bucket.delete(maintenanceKey);
  await worker.scheduled(expired, bindings);
  await worker.scheduled(expired, bindings);
  assert.equal(rows(), 0);
  assert.deepEqual([...storage.objects.keys()], [original]);
  assert.equal(started.length, 1);
});

await test("closure stops token verification, scheduled reconciliation and reading failure writes across retries", async (t) => {
  const { ctx, env, read } = fixture(t);
  const started: string[] = [];
  const bindings = workerBindings(env, started);
  const { evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const intent = { evidenceIds, recogniseLabels: true as const, requestId: crypto.randomUUID() };
  const accepted = await requestReading(
    ctx,
    {
      async createBatch() {
        throw new Error("offline");
      },
    },
    intent,
  );
  const readingId = (await read(["readings"])).data.readings?.[0]?.id;
  assert.equal(readingId, accepted.readingId);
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
  // Transparent step runner, with the same invocation shape as the legacy workflow test.
  // oxlint-disable typescript/no-unsafe-type-assertion -- Only the env and two-argument do method are used.
  const workflow = new CellarReadingWorkflow({} as ExecutionContext, env);
  const step = {
    async do(_name: string, run: () => Promise<unknown>) {
      return run();
    },
  } as unknown as WorkflowStep;
  // oxlint-enable typescript/no-unsafe-type-assertion
  const run = async () =>
    workflow.run(
      {
        instanceId: readingId,
        payload: { readingId },
        timestamp: new Date(),
        workflowName: "trial",
      },
      step,
    );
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
  const { evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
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
  const tools = await (await list()).text();
  assert.match(tools, /"name":"cellar.read"/u);
  assert.match(tools, /"name":"cellar.view_photo"/u);
  assert.doesNotMatch(
    tools,
    /"name":"cellar.import_photos"|"name":"cellar.recognise"|"name":"cellar.write"|"preview":/u,
  );
  const read = await call("cellar.read", { dataset: "locations", id: "garage" });
  assert.match(await read.text(), /Garage/u);
  const workspace = await browser("?workspace=1");
  assert.equal(workspace.status, 200);
  const data = await workspace.text();
  assert.match(data, /"readOnly":true/u);
  assert.match(data, /Garage/u);
  assert.doesNotMatch(data, /PRIVATE foreign/u);
  const [original] = files;
  assert.ok(original);
  for (const size of ["preview", "original"]) {
    const photo = await browser("/media?evidenceId=" + evidenceIds[0] + "&size=" + size);
    assert.deepEqual(await photo.arrayBuffer(), await original.arrayBuffer());
    const reply = await call("cellar.view_photo", { evidenceId: evidenceIds[0], size });
    assert.match(await reply.text(), /"type":"image"/u);
  }
  const write = { requestId: crypto.randomUUID(), expectedRevision: "r1" };
  assert.match(await (await call("cellar.import_photos", {})).text(), /not found/iu);
  const blocked = await call("cellar.write", { ...write, datasets: [], code: "() => []" });
  assert.match(await blocked.text(), /not found/iu);
  const save = async () =>
    browser("", {
      method: "POST",
      body: JSON.stringify({
        ...write,
        actions: [{ kind: "create", type: "bottle", fields: {} }],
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
  assert.equal((await list()).status, 503);
  await ctx.bucket.delete(maintenanceKey);
  assert.match(await (await list()).text(), /"name":"cellar.write"/u);
  assert.doesNotMatch(await (await browser("?workspace=1")).text(), /"readOnly"/u);
  assert.equal((await save()).status, 200);
  assert.equal((await upload()).status, 200);
  t.mock.method(ctx.bucket, "head", async () => {
    throw new Error("R2 offline");
  });
  assert.equal((await list()).status, 503);
  assert.equal((await browser("?workspace=1")).status, 503);
  assert.equal((await send(new Request(new URL("/healthz", url)))).status, 200);
});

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
