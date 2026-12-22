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
const { default: worker, CellarReadingWorkflow } = await import("./index.ts");
hooks.deregister();

function workerBindings(env: ReturnType<typeof fixture>["env"], started: string[]): CellarBindings {
  return {
    ...env,
    CLERK_SECRET_KEY: "fixture",
    CLERK_OAUTH_ISSUER: "https://issuer.example",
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

const url = "https://cellar.example/mcp";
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
  t.mock.method(globalThis, "fetch", async () => Response.json({ subject, aud: [url] }));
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
  await assert.rejects(
    requestReading(
      ctx,
      {
        async createBatch() {
          throw new Error("offline");
        },
      },
      intent,
    ),
    /offline/u,
  );
  const readingId = (await read(["readings"])).data.readings?.[0]?.id;
  assert.ok(readingId !== undefined);
  const call = async () => worker.fetch(mcpRequest("tools/list", {}), bindings);
  let subject = ctx.scope.subject;
  const verify = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ subject, aud: [url] }),
  );
  const tick = scheduledTick(Date.now());
  await ctx.bucket.put(maintenanceKey, new ArrayBuffer(0));
  assert.equal((await call()).status, 503);
  assert.equal(verify.mock.callCount(), 0);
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
    Response.json({ subject: ctx.scope.subject, aud: [url] }),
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
