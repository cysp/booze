// oxlint-disable import/max-dependencies -- Exercise temporary and retained HTTP, MCP and storage paths.
import { lookupId, uploadReceipt } from "../shared/cellar-capture.ts";
import { cellarWrite } from "../shared/cellar-change.ts";
import { commandReceipt } from "../shared/cellar-command.ts";
import { createdIds } from "./d1-support.ts";
import { writeChange } from "./cellar-writer.ts";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { stagePhotos, loadPhoto, decidePhoto } from "./cellar-media.ts";
import { cellarRoutes } from "./routes/cellar.ts";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/core";
import { z } from "zod";
import { modernPost } from "../test/mcp.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import { failReading, publishReading, type ReadingWorkflow } from "./cellar-reading.ts";
import { cleanup, bottleClaim, files, fixture, pngs, skipReading } from "./cellar-media-support.ts";
await test("a pre-cutover skip-reading upload can finish once and still serve its original", async (t) => {
  let offline = true;
  const { ctx, raw, storage } = fixture(t, {
    beforePart() {
      if (offline) throw new Error("offline");
    },
  });
  const id = crypto.randomUUID();
  const send = async () => stagePhotos(ctx, id, files, null, "retain", skipReading);
  await assert.rejects(send(), /offline/u);
  raw.exec("update cellar_evidence set details_json=json_set(details_json,'$.guide.mode','keep')");
  offline = false;
  const saved = await send();
  assert.equal(saved.selection.readingId, null);
  assert.deepEqual(await send(), saved);
  for (const [i, key] of saved.evidenceIds.entries()) {
    assert.deepEqual((await loadPhoto(ctx, key)).bytes, await files[i]?.arrayBuffer());
  }
  assert.equal(storage.counts.completed, files.length);
});

await test("a lost completion hides both photos until retry and keeps ordered identity across filename changes", async (t) => {
  let lose = true;
  const { ctx, raw, storage, read } = fixture(t, {
    afterComplete() {
      if (lose) {
        lose = false;
        throw new Error("lost");
      }
    },
  });
  const id = crypto.randomUUID();
  await assert.rejects(stagePhotos(ctx, id, files, null, "retain", skipReading), /lost/u);
  assert.deepEqual((await read(["evidence"])).data.evidence, []);
  const saved = await stagePhotos(
    ctx,
    id,
    files.map((f) => new File([f], "renamed.png", { type: f.type })),
    null,
    "retain",
    skipReading,
  );
  assert.deepEqual(await stagePhotos(ctx, id, files, null, "retain", skipReading), saved);
  assert.equal(storage.counts.completed, 2);
  await assert.rejects(stagePhotos(ctx, id, files.toReversed(), null, "retain", skipReading), {
    message: "retryConflict",
  });
  const { data } = await read(["evidence"]);
  assert.deepEqual(
    data.evidence?.map((r) => r.id),
    saved.evidenceIds,
  );
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|digest|sites\/|uploadId|requestFingerprint/u);
  for (const [i, key] of saved.evidenceIds.entries()) {
    assert.deepEqual((await loadPhoto(ctx, key)).bytes, await files[i]?.arrayBuffer());
  }
  assert.equal(raw.prepare("SELECT count(*) n FROM cellar_operations").get()?.["n"], 3);
});
await test("the newest photo brings its submission first without reordering views or guessing ties", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const captures = [
    await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading),
    await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading),
  ].toSorted((a, b) => (a.captureId < b.captureId ? -1 : 1));
  const [first, second] = captures;
  assert.ok(first && second);
  const extra = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    second.captureId,
    "retain",
    { ...skipReading, append: true, version: second.evidenceIds[0] ?? null },
  );
  const time = raw.prepare("UPDATE cellar_evidence SET recorded_at=? WHERE capture_id=?");
  time.run("2026-12-22 10:30:00", first.captureId);
  time.run("2026-12-21 08:00:00", second.captureId);
  assert.ok(extra.evidenceIds[0] !== undefined);
  raw
    .prepare("UPDATE cellar_evidence SET recorded_at=? WHERE id=?")
    .run("2026-12-22T12:30:00.123+02:00", extra.evidenceIds[0]);
  const ids = [...second.evidenceIds, ...extra.evidenceIds, ...first.evidenceIds];
  const photos = (await read(["evidence"])).data.evidence;
  assert.deepEqual(
    photos?.map((p) => p.id),
    ids,
  );
  assert.deepEqual(
    photos?.map((p) => p.recordedAt),
    [
      "2026-12-21T08:00:00.000Z",
      "2026-12-21T08:00:00.000Z",
      "2026-12-22T10:30:00.123Z",
      "2026-12-22T10:30:00.000Z",
      "2026-12-22T10:30:00.000Z",
    ],
  );
  time.run("2026-12-22 10:30:00.123", first.captureId);
  const tied = (await read(["evidence"])).data.evidence;
  assert.deepEqual(
    tied?.map((p) => p.id),
    [...first.evidenceIds, ...second.evidenceIds, ...extra.evidenceIds],
  );
});
await test("missing, altered and revoked originals cannot be served", async (t) => {
  const { ctx, raw, storage } = fixture(t);
  const { evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const [a, b] = evidenceIds;
  assert.ok(a !== undefined && b !== undefined);
  const key = "sites/personal/cellar/" + a;
  const bytes = storage.objects.get(key);
  assert.ok(bytes);
  new Uint8Array(bytes).fill(0);
  await assert.rejects(loadPhoto(ctx, a), { message: "unavailable" });
  storage.objects.delete(key);
  await assert.rejects(loadPhoto(ctx, a), { message: "unavailable" });
  raw.exec("DELETE FROM site_memberships WHERE site_id='personal'");
  await assert.rejects(loadPhoto(ctx, b), { message: "unavailable" });
});
await test("expiry fences in-flight completion and cannot remove a published original", async (t) => {
  let expire = false;
  const { ctx, storage, read } = fixture(t, {
    async beforeComplete() {
      if (expire) await cleanup(ctx, "2099-01-01");
    },
  });
  const saved = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading);
  expire = true;
  await assert.rejects(stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading));
  await cleanup(ctx, "2099-01-01");
  assert.equal(storage.objects.size, 2);
  assert.deepEqual(
    (await read(["evidence"])).data.evidence?.map((r) => r.id),
    saved.evidenceIds,
  );
});
await test("browser upload requires explicit multipart bytes and owner authority", async (t) => {
  const { env, storage } = fixture(t);
  const app = cellarRoutes(async () => []);
  const post = async (file: File | string, user = "Alice", mode = "skip") => {
    const body = new FormData();
    body.append("files", file);
    return app.request(
      "http://localhost/api/cellar/media",
      {
        method: "POST",
        headers: {
          "x-dev-user": user,
          "x-cellar-purpose": "retain",
          "x-cellar-plan": JSON.stringify({ mode, append: false, version: null }),
          "x-cellar-request-id": crypto.randomUUID(),
        },
        body,
      },
      env,
    );
  };
  const first = files[0];
  assert.ok(first);
  assert.equal((await post(first, "Bob")).status, 403);
  assert.equal((await post(first, "Alice", "keep")).status, 400);
  assert.equal((await post("https://example.invalid/x")).status, 400);
  assert.equal(
    (await post(new File(["not an image"], "x.png", { type: "image/png" }))).status,
    415,
  );
  assert.equal(storage.counts.created, 0);
  assert.equal((await post(first)).status, 200);
});

await test("browser and Codex claim a submission once across keys, quantity differences and further angles", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const stock = { kind: "create", type: "bottle", fields: {} };
  const location = { kind: "create", type: "location", fields: { name: "New" } };
  const writer = { ...ctx, client: "mcp" as const };
  const browser = bottleClaim(captureId);
  const codex = cellarWrite.parse({
    expectedRevision: "change",
    captureId,
    actions: [{ ...stock, quantity: 2 }, location],
    requestId: crypto.randomUUID(),
  });
  const [first, second] = await Promise.allSettled([
    writeChange(ctx, browser),
    writeChange(writer, codex),
  ]);
  const won = first.status === "fulfilled" ? first : second;
  const lost = first.status === "fulfilled" ? second : first;
  assert.equal(won.status, "fulfilled");
  assert.equal(lost.status, "rejected");
  const winner = won.value;
  const [addition] = winner.results;
  assert.ok(addition && "created" in addition);
  const bottleIds = addition.created;
  assert.equal(bottleIds.length, first.status === "fulfilled" ? 1 : 2);
  const conflict = {
    message: "captureClaimed",
    winner: { operationId: winner.revision, bottleIds, createdCount: bottleIds.length },
  };
  assert.ok(lost.reason instanceof Error);
  assert.equal(lost.reason.message, conflict.message);
  assert.deepEqual(
    (await read(["evidence"])).data.evidence?.map((e) => e.bottleIds),
    [bottleIds, bottleIds],
  );
  assert.deepEqual(
    raw
      .prepare(
        "select id from cellar_bottles where site_id='personal' and length(id)=36 order by id",
      )
      .all()
      .map((r) => r["id"]),
    bottleIds.toSorted(),
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_locations where name='New'").get()?.["n"],
    bottleIds.length === 2 ? 1 : 0,
  );
  await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), captureId, "retain", {
    ...skipReading,
    append: true,
    version: evidenceIds[0] ?? null,
  });
  assert.deepEqual(
    await writeChange(writer, first.status === "fulfilled" ? browser : codex),
    winner,
  );
  await assert.rejects(
    writeChange(writer, {
      ...browser,
      requestId: crypto.randomUUID(),
      expectedRevision: winner.revision,
    }),
    conflict,
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id=?").get(captureId)?.[
      "n"
    ],
    1,
  );
});

await test("a failed final action cannot consume a capture and a settled key pins it", async (t) => {
  const { ctx, raw } = fixture(t);
  const a = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading);
  const b = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading);
  const request = bottleClaim(a.captureId);
  await assert.rejects(writeChange(ctx, { ...request, captureId: crypto.randomUUID() }), {
    message: "stale",
  });
  raw.exec(
    "CREATE TRIGGER fail_photo BEFORE INSERT ON cellar_bottles BEGIN SELECT RAISE(ABORT,'failed');END",
  );
  await assert.rejects(writeChange(ctx, request));
  raw.exec("DROP TRIGGER fail_photo");
  assert.equal(createdIds(await writeChange(ctx, request)).length, 1);
  await assert.rejects(writeChange(ctx, { ...request, captureId: b.captureId }), {
    message: "retryConflict",
  });
});

await test("revoking membership during multipart completion prevents publication and leaves recoverable ownership", async (t) => {
  const { ctx, raw, storage } = fixture(t, {
    afterComplete() {
      raw.exec("DELETE FROM site_memberships WHERE site_id='personal'");
    },
  });
  const id = crypto.randomUUID();
  await assert.rejects(stagePhotos(ctx, id, files.slice(0, 1), null, "retain", skipReading), {
    message: "unavailable",
  });
  assert.equal(
    raw
      .prepare(
        "SELECT count(*) n FROM cellar_evidence WHERE upload_id IS NOT NULL AND ready_at IS NULL",
      )
      .get()?.["n"],
    1,
  );
  raw.exec(
    "INSERT INTO site_memberships(site_id,user_id,role) VALUES('personal','person','owner')",
  );
  const result = await stagePhotos(ctx, id, files.slice(0, 1), null, "retain", skipReading);
  assert.equal(result.evidenceIds.length, 1);
  assert.equal(storage.counts.completed, 1);
});

await test("the HTTP Find path requires an explicit intent and cannot silently create stock", async (t) => {
  const { ctx, env, raw } = fixture(t);
  const app = cellarRoutes(async () => []);
  const request = async (purpose: string, planned = true) => {
    const body = new FormData();
    for (const file of files) body.append("files", file);
    return app.request(
      "http://localhost/api/cellar/media",
      {
        method: "POST",
        headers: {
          "x-dev-user": "Alice",
          "x-cellar-request-id": planned ? lookupId() : crypto.randomUUID(),
          ...(planned ? { "x-cellar-plan": JSON.stringify(skipReading) } : {}),
          "x-cellar-purpose": purpose,
        },
        body,
      },
      env,
    );
  };
  const stock = () => ({
    bottles: raw.prepare("select site_id,id from cellar_bottles order by site_id,id").all(),
    operations: raw.prepare("select site_id,id from cellar_operations order by site_id,id").all(),
  });
  const initial = stock();
  assert.equal((await request("")).status, 400);
  assert.equal((await request("find", false)).status, 400);
  assert.equal((await request("find")).status, 200);
  assert.deepEqual(stock(), initial);
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='lookup'").get()?.["n"],
    2,
  );
  await cleanup(ctx, "2099-01-01");
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 0);
});

const resultEnvelope = z.object({ result: z.unknown() });
const outputFields = z.object({
  required: z.array(z.string()),
  properties: z.record(z.string(), z.unknown()),
  additionalProperties: z.literal(false),
});

function mediaClient(env: ReturnType<typeof fixture>["env"], workflow?: ReadingWorkflow) {
  const guest = mock.fn(async () => assert.fail("media does not run guest code"));
  const app = cellarRoutes(guest);
  async function rpc(method: string, params: object) {
    const reply = await app.request(
      "http://localhost/mcp",
      modernPost(method, params, { "x-dev-user": "Alice" }),
      workflow ? { ...env, CELLAR_READING_WORKFLOW: workflow } : env,
    );
    return reply.json();
  }
  async function rpcResult(method: string, params: object) {
    return resultEnvelope.parse(await rpc(method, params)).result;
  }
  const call = async (name: string, args: object) =>
    CallToolResultSchema.parse(await rpcResult("tools/call", { name, arguments: args }));
  return {
    app,
    call,
    guest,
    missingTool: async (name: string, args: object) => {
      assert.partialDeepStrictEqual(await rpc("tools/call", { name, arguments: args }), {
        id: 1,
        error: { code: -32602, message: `Tool ${name} not found` },
      });
    },
    list: async () => ListToolsResultSchema.parse(await rpcResult("tools/list", {})),
  };
}

const sixBottleReceipt = z.strictObject({
  command: z.literal("register_bottles"),
  requestId: z.uuid(),
  revision: z.uuid(),
  results: z.tuple([z.strictObject({ bottleIds: z.array(z.uuid()).length(6) })]),
});

const linkedSixBottleReceipt = sixBottleReceipt
  .extend({ viewUrl: z.url() })
  .refine(
    (ack) =>
      ack.viewUrl ===
      "http://localhost/?bottles=" + encodeURIComponent(JSON.stringify(ack.results[0].bottleIds)),
  );

await test("retired draft requests cannot mutate stock or notes through HTTP or MCP", async (t) => {
  const { ctx, env, raw } = fixture(t);
  const { app, call, list } = mediaClient(env);
  const { captureId } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const proposal = {
    intent: "add",
    locationId: null,
    groups: [{ beverage: "wine", bottles: [{ quantity: 6 }] }],
  };
  const send = async (body: object) =>
    app.request(
      "http://localhost/api/cellar",
      {
        method: "POST",
        headers: { "x-dev-user": "Alice", "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
  const original = {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    intake: { captureId, proposal },
  };
  const count = () => raw.prepare("select count(*) n from cellar_operations").get()?.["n"];
  const before = count();
  for (const fields of [
    { saveForLater: true },
    { baseProgress: 1 },
    { baseReviewId: null },
    { baseReviewId: crypto.randomUUID() },
    { proposal: { ...proposal, groups: [{ bottles: [{ quantity: 6 }] }] } },
  ]) {
    const request = { ...original, intake: { ...original.intake, ...fields } };
    assert.equal((await send(request)).status, 400);
    assert.equal((await call("cellar.register_bottles", request)).isError, true);
    assert.equal(count(), before);
  }
  assert.doesNotMatch(
    JSON.stringify((await list()).tools),
    /saveForLater|baseReviewId|baseProgress/u,
  );
  assert.equal((await send(original)).status, 400);
  assert.equal((await call("cellar.register_bottles", original)).isError, true);
  const direct = {
    command: "register_bottles",
    arguments: {
      requestId: original.requestId,
      expectedRevision: "change",
      entries: [{ beverage: { id: "wine" }, action: { add: { quantity: 6 } } }],
    },
  };
  const response = await send(direct);
  assert.equal(response.status, 200);
  const ack = sixBottleReceipt.parse(await response.json());
  assert.deepEqual(await (await send(direct)).json(), ack);
  assert.equal(
    (
      await send({
        ...direct,
        arguments: {
          ...direct.arguments,
          entries: [{ beverage: null, action: { add: { quantity: 1 } } }],
        },
      })
    ).status,
    409,
  );
  assert.equal(count(), Number(before) + 1);
});

await test("browser to MCP intake works without a reader and the old transfer endpoint is retired", async (t) => {
  const { env, raw } = fixture(t);
  const { app, call, list } = mediaClient(env);
  const { tools } = await list();
  const write = tools.find((tool) => tool.name === "cellar.register_bottles");
  assert.ok(write?.inputSchema.properties?.["entries"] !== undefined);
  assert.doesNotMatch(JSON.stringify(write.inputSchema), /intake|media|retain/u);
  assert.doesNotMatch(JSON.stringify(write.inputSchema), /prepare|recogniseLabels/u);
  assert.equal(write.annotations?.openWorldHint, false);
  const transfer = await app.request(
    "http://localhost/api/cellar/transfer",
    { method: "POST" },
    env,
  );
  assert.equal(transfer.status, 410);

  const body = new FormData();
  for (const file of files) body.append("files", file);
  const upload = await app.request(
    "http://localhost/api/cellar/media",
    {
      method: "POST",
      body,
      headers: {
        "x-dev-user": "Alice",
        "x-cellar-purpose": "retain",
        "x-cellar-request-id": crypto.randomUUID(),
        "x-cellar-plan": JSON.stringify(skipReading),
      },
    },
    env,
  );
  assert.equal(upload.status, 200);
  const { captureId, evidenceIds } = uploadReceipt.parse(await upload.json());
  const review = async () =>
    (await call("cellar.read", { review: { captureId } })).structuredContent;
  const first = await review();
  assert.partialDeepStrictEqual(first, {
    result: { origin: "browser", evidenceIds, reading: null, bottles: [] },
  });
  const {
    revision,
    result: { version },
  } = z.object({ revision: z.string(), result: z.object({ version: z.uuid() }) }).parse(first);
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: revision,
    entries: [
      {
        beverage: { id: "wine" },
        action: { add: { quantity: 6 } },
        evidence: { captureId, selectionVersion: version },
      },
    ],
  };
  const saved = await call("cellar.register_bottles", request);
  const ack = linkedSixBottleReceipt.parse(saved.structuredContent);
  assert.deepEqual(await call("cellar.register_bottles", request), saved);
  const {
    result: { bottles },
  } = z
    .object({
      result: z.object({
        bottles: z.array(z.object({ id: z.uuid(), beverageId: z.literal("wine") })).length(6),
      }),
    })
    .parse(await review());
  assert.equal(new Set(bottles.map((b) => b.id)).size, 6);
  assert.deepEqual(
    ack.results[0].bottleIds,
    bottles.map((b) => b.id),
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id=?").get(captureId)?.[
      "n"
    ],
    0,
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    0,
  );
});

function recognitionClient(
  { ctx, env }: ReturnType<typeof fixture>,
  result = labelExtractionFixture(),
) {
  const launched: string[] = [];
  const client = mediaClient(env, {
    async createBatch({ instances }) {
      launched.push(...instances.map((r) => r.id));
      for (const { id } of instances)
        await publishReading(ctx, id, async () => ({
          model: "fixture",
          extractorId: "fixture-v1",
          result,
        }));
      return { created: instances, errors: [] };
    },
  });
  return { ...client, launched };
}

const region = { image_index: 1, x: 0, y: 0, width: 90, height: 90 };
const reserveLabel = {
  ...labelExtractionFixture(),
  raw_text_by_image: [{ image_index: 1, text: "Producer Reserve 2020", notes: [] }],
  subjects: [{ name: "Producer Reserve 2020", regions: [region], uncertainties: [] }],
};

async function recognitionRequest({ ctx }: ReturnType<typeof fixture>) {
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  return {
    requestId: crypto.randomUUID(),
    captureId,
    version: selection.version,
    evidenceIds: selection.ids,
    predecessor: null,
  };
}

await test("MCP flags linked notes without including their contents in recognition or review", async (t) => {
  const setup = fixture(t);
  const request = await recognitionRequest(setup);
  const { captureId } = request;
  const { call, launched } = recognitionClient(setup, reserveLabel);
  const text = "Private dinner plans";
  const note = await call("cellar.annotate", {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    entries: [{ note: { text, evidence: { captureId } } }],
  });
  const { revision, results } = commandReceipt.parse(note.structuredContent);
  const id = results[0]?.annotationIds?.[0];
  assert.ok(id !== undefined);
  const review = async () => call("cellar.read", { review: { captureId } });
  for (const response of [await call("cellar.recognise", request), await review()]) {
    assert.doesNotMatch(JSON.stringify(response), /Private dinner|corrections|suggestion/u);
    assert.partialDeepStrictEqual(response.structuredContent, {
      result: { hasLinkedNotes: true, reading: { status: "ready" } },
    });
  }
  const explicit = await call("cellar.read", { dataset: "annotations", id });
  assert.partialDeepStrictEqual(explicit.structuredContent, { result: { id, body: { text } } });
  const withdrawal = await call("cellar.annotate", {
    requestId: crypto.randomUUID(),
    expectedRevision: revision,
    entries: [{ withdraw: { type: "note", id } }],
  });
  assert.notEqual(withdrawal.isError, true);
  const restored = await review();
  assert.partialDeepStrictEqual(restored.structuredContent, {
    result: { hasLinkedNotes: false, reading: { suggestion: { vintage: 2020 } } },
  });
  assert.equal(launched.length, 1);
});

await test("oversized reviews acknowledge a ready reading and hand off without another launch", async (t) => {
  const setup = fixture(t);
  const request = await recognitionRequest(setup);
  const { captureId } = request;
  const { call, launched } = recognitionClient(setup, {
    ...reserveLabel,
    warnings: ["Private " + "é".repeat(4200)],
  });
  const recognise = async () => call("cellar.recognise", request);
  const receipt = await recognise();
  const [readingId] = launched;
  assert.ok(readingId !== undefined);
  const reviewUrl = "http://localhost/?captureId=" + captureId;
  for (const response of [receipt, await recognise()]) {
    assert.notEqual(response.isError, true);
    assert.deepEqual(response.structuredContent, {
      accepted: true,
      captureId,
      readingId,
      reviewError: "resultBytes",
      reviewUrl,
      result: { captureId, hasLinkedNotes: false, reading: { id: readingId, status: "ready" } },
    });
    const text = JSON.stringify(response.structuredContent);
    assert.ok(Buffer.byteLength(text) <= 8192);
    assert.deepEqual(response.content, [{ type: "text", text }]);
  }
  const review = await call("cellar.read", { review: { captureId, waitFor: readingId } });
  assert.equal(review.isError, true);
  const problem = JSON.stringify(review.content);
  assert.ok(problem.includes(reviewUrl));
  assert.match(problem, /resultBytes/u);
  assert.doesNotMatch(problem, /Private|accepted/u);
  assert.equal((await setup.read([])).revision, "change");
  await cleanup(setup.ctx, "2099-01-01");
  assert.equal((await recognise()).isError, true);
  assert.deepEqual(launched, [readingId]);
});

for (const reviewError of ["unavailable", "stale"]) {
  await test(`recognition remains accepted when its review becomes ${reviewError}`, async (t) => {
    const setup = fixture(t);
    const request = await recognitionRequest(setup);
    const { captureId } = request;
    const { call, launched } = recognitionClient(setup);
    const { DB } = setup.env;
    const batch = DB.batch.bind(DB);
    // Interrupt the review after dispatch, or commit a concurrent edit
    // between the initial snapshot and the review's revision check.
    const race = t.mock.method(DB, "batch", async (statements: D1PreparedStatement[]) => {
      const rows = await batch(statements);
      if (launched.length > 0) {
        race.mock.restore();
        if (reviewError === "unavailable") throw new Error("Private database error");
        await writeChange(setup.ctx, {
          expectedRevision: "change",
          requestId: crypto.randomUUID(),
          actions: [{ kind: "create", type: "location", fields: { name: "Garage" } }],
        });
      }
      return rows;
    });
    const receipt = await call("cellar.recognise", request);
    const [readingId] = launched;
    assert.ok(readingId !== undefined);
    assert.notEqual(receipt.isError, true);
    assert.deepEqual(receipt.structuredContent, {
      accepted: true,
      captureId,
      readingId,
      reviewError,
      result: { captureId, reading: { id: readingId, status: "unknown" } },
    });
    assert.doesNotMatch(JSON.stringify(receipt.content), /Private|revision|asOf/u);
    const replay = await call("cellar.recognise", request);
    assert.partialDeepStrictEqual(replay.structuredContent, {
      accepted: true,
      captureId,
      readingId,
      result: { reading: { id: readingId, status: "ready" } },
    });
    assert.deepEqual(launched, [readingId]);
  });
}

await test("an accepted reading can fail without a review error or an automatic retry", async (t) => {
  const setup = fixture(t);
  const request = await recognitionRequest(setup);
  const { call } = mediaClient(setup.env, {
    async createBatch({ instances }) {
      for (const { id } of instances) await failReading(setup.ctx, id);
      return { created: instances, errors: [] };
    },
  });
  const first = await call("cellar.recognise", request);
  const { readingId } = z.object({ readingId: z.uuid() }).parse(first.structuredContent);
  for (const response of [first, await call("cellar.recognise", request)]) {
    assert.partialDeepStrictEqual(response.structuredContent, {
      accepted: true,
      readingId,
      result: { reading: { id: readingId, status: "failed" } },
    });
    assert.doesNotMatch(JSON.stringify(response.content), /reviewError/u);
  }
});

await test("a kept remainder does not confirm retention of the reviewed selection", async (t) => {
  const setup = fixture(t);
  const { captureId, selection } = await stagePhotos(
    setup.ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const [first, second] = selection.ids;
  assert.ok(second !== undefined);
  await decidePhoto(setup.ctx, { photoId: second, action: "removeWithReadings", readingIds: [] });
  const { call } = recognitionClient(setup);
  const review = await call("cellar.read", { review: { captureId } });
  assert.partialDeepStrictEqual(review.structuredContent, {
    result: {
      version: selection.version,
      temporary: false,
      requiresSelection: true,
      evidenceIds: [first],
    },
  });
  const keep = await call("cellar.keep_photos", {
    captureId,
    version: selection.version,
    evidenceIds: [first],
    readingId: null,
  });
  assert.equal(keep.isError, true);
  assert.deepEqual(keep.content, [{ type: "text", text: JSON.stringify({ error: "stale" }) }]);
});

await test("a reading of a kept photo must itself be kept before a lasting registration citation", async (t) => {
  const setup = fixture(t);
  const { captureId, selection } = await stagePhotos(
    setup.ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    skipReading,
  );
  const { call } = recognitionClient(setup, reserveLabel);
  const views = { captureId, version: selection.version, evidenceIds: selection.ids };
  const recognised = await call("cellar.recognise", {
    ...views,
    requestId: crypto.randomUUID(),
    predecessor: null,
  });
  const { readingId } = z.object({ readingId: z.uuid() }).parse(recognised.structuredContent);
  assert.partialDeepStrictEqual(recognised.structuredContent, {
    result: { temporary: true, reading: { status: "ready" } },
  });
  const photo = await call("cellar.read", { dataset: "evidence", id: selection.ids[0] });
  assert.partialDeepStrictEqual(photo.structuredContent, {
    result: { id: selection.ids[0], withdrawn: false },
  });
  async function register(expectedRevision: string) {
    const saved = await call("cellar.register_bottles", {
      requestId: crypto.randomUUID(),
      expectedRevision,
      entries: [
        {
          beverage: null,
          action: { add: { quantity: 1 } },
          evidence: { captureId, selectionVersion: selection.version, readingId, region },
        },
      ],
    });
    return z.object({ revision: z.uuid() }).parse(saved.structuredContent).revision;
  }
  const before = await register("change");
  const keep = { ...views, readingId };
  assert.deepEqual((await call("cellar.keep_photos", keep)).structuredContent, keep);
  const after = await register(before);
  const { data } = await setup.read(["operations"]);
  const [first, second] = data.operations?.slice(-2) ?? [];
  assert.equal(first?.id, before);
  assert.equal(second?.id, after);
  assert.partialDeepStrictEqual(first?.changes, [{ evidenceIds: selection.ids }]);
  assert.doesNotMatch(JSON.stringify(first?.changes), /readingId|region/u);
  assert.partialDeepStrictEqual(second?.changes, [
    { evidenceIds: selection.ids, readingId, region },
  ]);
});

await test("MCP reads a browser selection once and keeps it only on request", async (t) => {
  const setup = fixture(t);
  const { env, ctx, storage, raw } = setup;
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    lookupId(),
    files,
    null,
    "find",
    skipReading,
  );
  const originals = new Map(storage.objects);
  const { call, list, guest, launched } = recognitionClient(setup);
  const { tools } = await list();
  const write = tools.find((entry) => entry.name === "cellar.register_bottles");
  assert.equal(write?.annotations?.openWorldHint, false);
  assert.match(write.description ?? "", /keep_photos before registering.*pause/iu);
  const upload = tools.find((entry) => entry.name === "cellar.import_photos");
  assert.match(
    upload?.description ?? "",
    /review:\{uploadId:requestId\}.*pending.*unknown.*withdrawn/iu,
  );
  assert.match(upload?.description ?? "", /retain.*whole selection.*selection\.ids.*evidenceIds/u);
  const retention = tools.find((entry) => entry.name === "cellar.keep_photos");
  assert.ok(retention?.description !== undefined);
  assert.match(retention.title ?? "", /photos and current reading/iu);
  assert.match(retention.description, /current reading.*pending/iu);
  assert.match(retention.description, /readingId:null.*no current reading/u);
  assert.match(
    retention.description,
    /only photos.*current reading is temporary.*skip Keep.*expir/iu,
  );
  assert.match(
    retention.description,
    /requiresSelection=false.*reading ID.*result\.temporary=false.*stale/iu,
  );
  assert.doesNotMatch(JSON.stringify(write.inputSchema), /prepare|challenge|recogniseLabels/u);
  const recognition = tools.find((entry) => entry.name === "cellar.recognise");
  assert.equal(recognition?.annotations?.openWorldHint, true);
  assert.deepEqual(outputFields.parse(recognition.outputSchema).required.toSorted(), [
    "accepted",
    "captureId",
    "readingId",
    "result",
  ]);
  assert.match(recognition.description ?? "", /Gemini.*Cloudflare.*OpenRouter/u);
  assert.deepEqual(recognition.inputSchema.required?.toSorted(), [
    "captureId",
    "evidenceIds",
    "predecessor",
    "requestId",
    "version",
  ]);
  const review = async () =>
    (await call("cellar.read", { review: { captureId } })).structuredContent;
  const first = await review();
  const {
    result: { version },
    revision,
  } = z
    .object({
      result: z.object({ version: z.uuid(), temporary: z.literal(true), reading: z.null() }),
      revision: z.string(),
    })
    .parse(first);
  const media = {
    captureId,
    requestId: crypto.randomUUID(),
    evidenceIds,
    version,
    predecessor: null,
  };
  const offline = mediaClient(env);
  const mixed = {
    media: { retain: captureId },
    requestId: crypto.randomUUID(),
    expectedRevision: revision,
    datasets: [],
    code: "() => []",
  };
  assert.equal((await call("cellar.register_bottles", mixed)).isError, true);
  await offline.missingTool("cellar.recognise", media);
  assert.equal(
    (await call("cellar.register_bottles", { media: { ...media, recogniseLabels: true } })).isError,
    true,
  );
  for (const invalid of [
    { ...media, captureId: crypto.randomUUID() },
    { ...media, evidenceIds: evidenceIds.toReversed() },
    { ...media, version: crypto.randomUUID() },
    { ...media, predecessor: undefined },
    { ...media, retain: captureId },
  ]) {
    assert.equal((await call("cellar.recognise", invalid)).isError, true);
  }
  assert.deepEqual(launched, []);
  const receipt = await call("cellar.recognise", media);
  const { readingId } = z.object({ readingId: z.uuid() }).parse(receipt.structuredContent);
  assert.partialDeepStrictEqual(receipt.structuredContent, {
    accepted: true,
    captureId,
    readingId,
    revision,
    result: { reading: { id: readingId, status: "ready" } },
  });
  z.object({ asOf: z.iso.datetime() }).parse(receipt.structuredContent);
  for (const args of [media, { ...media, requestId: crypto.randomUUID() }])
    assert.partialDeepStrictEqual((await call("cellar.recognise", args)).structuredContent, {
      captureId,
      readingId,
      result: { reading: { id: readingId, status: "ready" } },
    });
  const ready = { evidenceIds, reading: { id: readingId, status: "ready" }, bottles: [] };
  assert.partialDeepStrictEqual(await review(), { result: { ...ready, temporary: true } });
  const photo = { evidenceId: evidenceIds[0], size: "original" };
  assert.equal((await call("cellar.view_photo", photo)).isError, true);
  const params = { captureId, version, evidenceIds, readingId };
  const stale = await offline.call("cellar.keep_photos", { ...params, readingId: null });
  assert.equal(stale.isError, true);
  assert.deepEqual(stale.content, [{ type: "text", text: JSON.stringify({ error: "stale" }) }]);
  assert.partialDeepStrictEqual(await review(), { result: { ...ready, temporary: true } });
  assert.equal((await call("cellar.view_photo", photo)).isError, true);
  const keep = async () => offline.call("cellar.keep_photos", params);
  const kept = await keep();
  assert.deepEqual(kept.structuredContent, params);
  assert.deepEqual(await keep(), kept);
  assert.partialDeepStrictEqual(await review(), {
    revision,
    result: { ...ready, temporary: false },
  });
  assert.partialDeepStrictEqual((await call("cellar.view_photo", photo)).structuredContent, photo);
  assert.deepEqual(launched, [readingId]);
  assert.equal(guest.mock.callCount(), 0);
  assert.deepEqual(storage.objects, originals);
  assert.equal(storage.counts.completed, files.length);
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    1,
  );
});

await test("a retake during dispatch supersedes a pending reading even on exact replay", async (t) => {
  const setup = fixture(t);
  const request = await recognitionRequest(setup);
  const { captureId } = request;
  const launched: string[] = [];
  const { call } = mediaClient(setup.env, {
    async createBatch({ instances }) {
      launched.push(...instances.map(({ id }) => id));
      await stagePhotos(setup.ctx, lookupId(), files.slice(1), captureId, "find", {
        ...skipReading,
        version: request.version,
      });
      return { created: instances, errors: [] };
    },
  });
  const recognise = async () => call("cellar.recognise", request);
  const first = await recognise();
  const [readingId] = launched;
  assert.ok(readingId !== undefined);
  for (const response of [first, await recognise()]) {
    assert.partialDeepStrictEqual(response.structuredContent, {
      accepted: true,
      captureId,
      readingId,
      result: { captureId, reading: { id: readingId, status: "superseded" } },
    });
  }
  assert.deepEqual(launched, [readingId]);
});

await test("an exact recognition retry never pairs the original ID with a retake", async (t) => {
  const setup = fixture(t);
  const { ctx } = setup;
  const { call, launched } = recognitionClient(setup);
  const front = await stagePhotos(ctx, lookupId(), files.slice(0, 1), null, "find", skipReading);
  const { captureId } = front;
  const request = ({ selection }: typeof front) => ({
    requestId: crypto.randomUUID(),
    captureId,
    version: selection.version,
    evidenceIds: selection.ids,
    predecessor: null,
  });
  const original = request(front);
  const first = await call("cellar.recognise", original);
  const { readingId } = z.object({ readingId: z.uuid() }).parse(first.structuredContent);
  const kept = await call("cellar.keep_photos", {
    captureId,
    version: original.version,
    evidenceIds: original.evidenceIds,
    readingId,
  });
  assert.notEqual(kept.isError, true);
  const retake = await stagePhotos(ctx, lookupId(), files.slice(1), captureId, "find", {
    ...skipReading,
    version: original.version,
  });
  const retry = async () => {
    const replay = await call("cellar.recognise", original);
    const receipt = z
      .object({
        accepted: z.literal(true),
        captureId: z.uuid(),
        readingId: z.uuid(),
        result: z.unknown(),
      })
      .parse(replay.structuredContent);
    assert.equal(receipt.captureId, captureId);
    assert.equal(receipt.readingId, readingId);
    assert.deepEqual(receipt.result, {
      captureId,
      reading: { id: readingId, status: "superseded" },
    });
  };
  await retry();
  const next = await call("cellar.recognise", request(retake));
  const current = z.object({ readingId: z.uuid() }).parse(next.structuredContent);
  assert.notEqual(current.readingId, readingId);
  await retry();
  const review = await call("cellar.read", { review: { captureId, waitFor: readingId } });
  assert.partialDeepStrictEqual(review.structuredContent, {
    result: { reading: { id: current.readingId, inputs: retake.selection.ids } },
  });
  assert.deepEqual(launched, [readingId, current.readingId]);
});

await test("MCP photo viewing exposes only retained bytes and never starts recognition", async (t) => {
  const { ctx, env, read } = fixture(t);
  const { evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const lookup = await stagePhotos(ctx, lookupId(), files, null, "find", skipReading);
  const launch = t.mock.fn(async () => assert.fail("Unexpected reader"));
  const { call, list, missingTool } = mediaClient(env, { createBatch: launch });
  const { tools } = await list();
  assert.deepEqual(tools.map((entry) => entry.name).toSorted(), [
    "cellar.annotate",
    "cellar.change_bottles",
    "cellar.edit_beverages",
    "cellar.edit_locations",
    "cellar.import_photos",
    "cellar.keep_photos",
    "cellar.read",
    "cellar.recognise",
    "cellar.register_bottles",
    "cellar.repair_beverages",
    "cellar.view_photo",
  ]);
  const tool = tools.find((entry) => entry.name === "cellar.view_photo");
  const keep = tools.find((entry) => entry.name === "cellar.keep_photos");
  assert.ok(keep);
  assert.deepEqual(outputFields.parse(keep.outputSchema).required.toSorted(), [
    "captureId",
    "evidenceIds",
    "readingId",
    "version",
  ]);
  assert.equal(tool?.annotations?.readOnlyHint, true);
  const output = outputFields.parse(tool.outputSchema);
  const keys = ["contentType", "evidenceId", "size", "sizeBytes"];
  assert.deepEqual(output.required.toSorted(), keys);
  assert.deepEqual(Object.keys(output.properties).toSorted(), keys);
  assert.partialDeepStrictEqual(output.properties, {
    evidenceId: { format: "uuid" },
    size: { enum: ["original", "preview"] },
    contentType: { type: "string" },
    sizeBytes: { type: "integer" },
  });
  await missingTool("cellar.attach", {
    evidenceIds,
    requestId: crypto.randomUUID(),
    recogniseLabels: true,
  });
  assert.deepEqual((await read(["readings"])).data.readings, []);
  for (const size of ["original", "preview"]) {
    const args = { evidenceId: evidenceIds[0], size };
    const result = await call("cellar.view_photo", args);
    const metadata = { ...args, contentType: "image/png", sizeBytes: files[0]?.size };
    assert.deepEqual(result.structuredContent, metadata);
    assert.deepEqual(result.content, [
      { type: "image", mimeType: "image/png", data: pngs[0] },
      { type: "text", text: JSON.stringify(metadata) },
    ]);
  }
  const missing = await call("cellar.view_photo", {
    evidenceId: crypto.randomUUID(),
    size: "preview",
  });
  assert.equal(missing.isError, true);
  assert.equal(missing.structuredContent, undefined);
  assert.deepEqual(
    await call("cellar.view_photo", { evidenceId: lookup.evidenceIds[0], size: "preview" }),
    missing,
  );
  assert.equal(launch.mock.callCount(), 0);
  assert.deepEqual((await read(["readings"])).data.readings, []);
});

for (const restored of [true, false]) {
  await test(
    "interrupted upload preserves the request when the reader is " +
      (restored ? "restored" : "lost"),
    async (t) => {
      let interrupted = true;
      const { env, storage } = fixture(t, {
        beforePart() {
          if (interrupted) {
            interrupted = false;
            throw new Error("interrupted");
          }
        },
      });
      const { app } = mediaClient(env);
      const requestId = crypto.randomUUID();
      const launched: string[] = [];
      const workflow: ReadingWorkflow = {
        async createBatch({ instances }) {
          launched.push(...instances.map((i) => i.id));
          return { created: instances, errors: [] };
        },
      };
      const send = async (online: boolean, mode = "read") => {
        const body = new FormData();
        for (const file of files) body.append("files", file);
        return app.request(
          "http://localhost/api/cellar/media",
          {
            method: "POST",
            body,
            headers: {
              "x-dev-user": "Alice",
              "x-cellar-purpose": "retain",
              "x-cellar-request-id": requestId,
              "x-cellar-plan": JSON.stringify({ mode, append: false, version: null }),
            },
          },
          online ? { ...env, CELLAR_READING_WORKFLOW: workflow } : env,
        );
      };
      assert.equal((await send(!restored)).ok, false);
      const retry = await send(restored);
      assert.equal(retry.status, 200);
      const receipt = uploadReceipt.parse(await retry.json());
      assert.ok(receipt.selection);
      assert.equal(receipt.selection.readingId !== null, restored);
      assert.deepEqual(await (await send(!restored)).json(), receipt);
      assert.equal((await send(false, "skip")).status, 409);
      assert.deepEqual(launched, restored ? [receipt.selection.readingId] : []);
      assert.equal(storage.objects.size, files.length);
    },
  );
}

const nativePhotos = files.map((_, i) => ({
  file_id: "PRIVATE-file-" + i,
  download_url: "https://sdmntprwestus3x01.oaiusercontent.com/" + i + "?sig=PRIVATE",
}));

await test("native MCP import pins ordered bytes, isolates the photo action and recovers without links", async (t) => {
  const { env, storage, raw, ctx } = fixture(t);
  const { call, list, guest } = mediaClient(env);
  const tool = (await list()).tools.find((entry) => entry.name === "cellar.import_photos");
  assert.partialDeepStrictEqual(tool, { _meta: { "openai/fileParams": ["photos"] } });
  assert.equal(tool?.annotations?.readOnlyHint, false);
  assert.equal(tool.annotations.openWorldHint, true);
  assert.deepEqual(tool.inputSchema.required?.toSorted(), ["photos", "requestId"]);
  assert.partialDeepStrictEqual(tool.inputSchema.properties?.["photos"], {
    type: "array",
    minItems: 1,
    maxItems: 4,
    items: {
      type: "object",
      required: ["file_id", "download_url"],
      properties: { file_name: { type: "string" }, mime_type: { type: "string" } },
    },
  });
  const fetches = t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers, undefined);
    assert.equal(init.body, undefined);
    const file = files[Number(url.pathname.slice(1))];
    assert.ok(file);
    return new Response(file);
  });
  const requestId = crypto.randomUUID();
  const request = { requestId, purpose: "retain", photos: nativePhotos };
  const response = await call("cellar.import_photos", request);
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE|oaiusercontent/u);
  const saved = uploadReceipt.parse(response.structuredContent);
  assert.deepEqual(saved.selection, {
    version: saved.evidenceIds[0],
    ids: saved.evidenceIds,
    origin: "codex",
    readingId: null,
  });
  const recovery = await call("cellar.read", { review: { uploadId: requestId } });
  assert.partialDeepStrictEqual(
    (await call("cellar.read", { receipt: requestId })).structuredContent,
    {
      result: null,
    },
  );
  assert.deepEqual(resultEnvelope.parse(recovery.structuredContent).result, {
    status: "published",
    ...saved,
  });
  assert.equal(fetches.mock.callCount(), 2);
  const renewed = nativePhotos.map((p) => ({
    ...p,
    download_url: p.download_url + "2",
    file_name: "PRIVATE.png",
    mime_type: "application/octet-stream",
  }));
  assert.deepEqual(await call("cellar.import_photos", { ...request, photos: renewed }), response);
  for (const changed of [
    { photos: renewed.toReversed() },
    { target: { captureId: saved.captureId, version: saved.evidenceIds[0], action: "replace" } },
  ]) {
    const conflict = await call("cellar.import_photos", { ...request, ...changed });
    assert.match(JSON.stringify(conflict.content), /retryConflict/u);
  }
  for (const [i, id] of saved.evidenceIds.entries())
    assert.deepEqual((await loadPhoto(ctx, id)).bytes, await files[i]?.arrayBuffer());
  assert.equal(storage.counts.completed, 2);
  assert.equal(guest.mock.callCount(), 0);
  assert.equal(raw.prepare("select count(*) n from cellar_operations").get()?.["n"], 3);
  assert.doesNotMatch(
    JSON.stringify(raw.prepare("select * from cellar_evidence").all()),
    /PRIVATE|oaiusercontent/u,
  );
});

await test("temporary native views can be kept then extended with one angle without sending the front again", async (t) => {
  const { env, storage } = fixture(t);
  const launch = t.mock.fn(async () => assert.fail("Unexpected reader"));
  const { call } = mediaClient(env, { createBatch: launch });
  const fetched = t.mock.method(
    globalThis,
    "fetch",
    async (url: URL) => new Response(files[Number(url.pathname.slice(1))]),
  );
  const saved = uploadReceipt.parse(
    (
      await call("cellar.import_photos", {
        requestId: lookupId(),
        photos: nativePhotos.slice(0, 1),
      })
    ).structuredContent,
  );
  const { captureId, evidenceIds } = saved;
  const view = { evidenceId: evidenceIds[0], size: "original" };
  assert.equal((await call("cellar.view_photo", view)).isError, true);
  assert.ok(saved.selection);
  const keep = { captureId, version: saved.selection.version, evidenceIds, readingId: null };
  assert.deepEqual((await call("cellar.keep_photos", keep)).structuredContent, keep);
  const target = { captureId, version: saved.selection.version, action: "append" };
  const request = {
    requestId: crypto.randomUUID(),
    purpose: "retain",
    photos: nativePhotos.slice(1),
    target,
  };
  const added = uploadReceipt.parse(
    (await call("cellar.import_photos", request)).structuredContent,
  );
  assert.equal(added.captureId, captureId);
  assert.ok(added.selection);
  assert.deepEqual(added.selection.ids, [...evidenceIds, ...added.evidenceIds]);
  assert.notEqual(added.selection.version, saved.selection.version);
  assert.equal(fetched.mock.callCount(), 2);
  assert.equal(storage.counts.completed, 2);
  for (const [change, reason] of [
    [{}, /stale/u],
    [
      {
        target: { ...target, version: added.selection.version },
        photos: [...nativePhotos, { ...nativePhotos[1], file_id: "third" }],
      },
      /invalid/u,
    ],
  ] as const) {
    const requestId = crypto.randomUUID();
    const rejected = await call("cellar.import_photos", { ...request, ...change, requestId });
    assert.match(JSON.stringify(rejected.content), reason);
    const lookup = await call("cellar.read", { review: { uploadId: requestId } });
    assert.deepEqual(resultEnvelope.parse(lookup.structuredContent).result, { status: "unknown" });
  }
  assert.equal(storage.counts.created, 2);
  assert.deepEqual((await call("cellar.import_photos", request)).structuredContent, added);
  const add = (selectionVersion: string) => ({
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    entries: [
      {
        beverage: { id: "wine" },
        action: { add: { quantity: 6, locationId: "garage", volumeMl: 750 } },
        evidence: { captureId, selectionVersion },
      },
    ],
  });
  const stale = await call("cellar.register_bottles", add(saved.selection.version));
  assert.match(JSON.stringify(stale.content), /stale/u);
  const change = add(added.selection.version);
  const receipt = await call("cellar.register_bottles", change);
  const ack = linkedSixBottleReceipt.parse(receipt.structuredContent);
  assert.deepEqual(await call("cellar.register_bottles", change), receipt);
  const review = await call("cellar.read", { review: { captureId } });
  assert.partialDeepStrictEqual(review.structuredContent, {
    revision: ack.revision,
    result: {
      bottles: ack.results[0].bottleIds.map((id) => ({ id })),
      version: added.selection.version,
      temporary: false,
      evidenceIds: added.selection.ids,
      reading: null,
    },
  });
  assert.equal(launch.mock.callCount(), 0);
});

await test("native import rejects unsafe batches before fetching and never echoes download credentials", async (t) => {
  const { env, storage, raw } = fixture(t);
  const { call } = mediaClient(env);
  const fetches = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("PRIVATE");
  });
  const request = { requestId: crypto.randomUUID(), purpose: "retain", photos: nativePhotos };
  const denied = async (change: object, guidance?: RegExp) => {
    const result = await call("cellar.import_photos", { ...request, ...change });
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|oaiusercontent/u);
    if (guidance) assert.match(JSON.stringify(result.content), guidance);
  };
  for (const download_url of [
    "file:///PRIVATE",
    "http://sdmntprwestus.oaiusercontent.com/",
    "https://localhost/",
    "https://sdmntprwestus.oaiusercontent.com.evil.invalid/",
    "https://PRIVATE@sdmntprwestus.oaiusercontent.com/",
    "https://sdmntprwestus.oaiusercontent.com:8080/",
    "https://elsewhere.oaiusercontent.com/",
  ]) {
    await denied(
      { photos: [nativePhotos[0], { file_id: "file-other", download_url }] },
      /browser picker/u,
    );
  }
  for (const change of [
    { photos: [] },
    { photos: Array.from({ length: 5 }, (_, i) => ({ ...nativePhotos[0], file_id: "f" + i })) },
    { photos: [nativePhotos[0], nativePhotos[0]] },

    {
      purpose: "find",
      requestId: lookupId(),
      target: { action: "append", version: null, captureId: crypto.randomUUID() },
    },
    { recogniseLabels: true },
    { code: "()=>[]" },
  ])
    await denied(change);
  await denied({ purpose: "find", requestId: lookupId(Date.now() - 1000000) }, /clock/u);
  assert.equal(fetches.mock.callCount(), 0);
  await denied({});
  assert.equal(fetches.mock.callCount(), 2);
  assert.equal(storage.objects.size, 0);
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 0);
});

await test("a redirect, invalid body or excess bytes in one photo prevents the entire batch", async (t) => {
  const { env, storage, raw } = fixture(t);
  const { call } = mediaClient(env);
  let response: Response;
  let cancelled = false;
  const overflow = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(8 * 1024 * 1024));
        controller.enqueue(new Uint8Array(1));
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { "content-length": "1" } },
  );
  t.mock.method(globalThis, "fetch", async (url: URL) =>
    url.pathname === "/0" ? new Response(files[0]) : response,
  );
  for (response of [
    Response.redirect("https://elsewhere.invalid/PRIVATE"),
    new Response("PRIVATE", { status: 403 }),
    new Response("html", { headers: { "content-type": "image/png" } }),
    new Response(files[1], { headers: { "content-length": "8388609" } }),
    overflow,
  ]) {
    const result = await call("cellar.import_photos", {
      requestId: crypto.randomUUID(),
      purpose: "retain",
      photos: nativePhotos,
    });
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|oaiusercontent/u);
  }
  assert.ok(cancelled);
  assert.equal(storage.counts.created, 0);
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 0);
});

await test("native HEIF uses the container brand even when the file metadata disagrees", async (t) => {
  const { env, ctx } = fixture(t);
  const { call } = mediaClient(env);
  t.mock.method(
    globalThis,
    "fetch",
    async (url: URL) =>
      new Response("0000ftyp" + (url.pathname === "/0" ? "mif1" : "heic") + "0000"),
  );
  const result = await call("cellar.import_photos", {
    requestId: crypto.randomUUID(),
    purpose: "retain",
    photos: nativePhotos.map((p) => ({ ...p, mime_type: "image/png" })),
  });
  const { evidenceIds } = uploadReceipt.parse(result.structuredContent);
  assert.deepEqual(
    await Promise.all(evidenceIds.map(async (id) => (await loadPhoto(ctx, id)).contentType)),
    ["image/heif", "image/heic"],
  );
});
await test("Find also rejects future request IDs against the database clock at publication", async (t) => {
  const { ctx, raw } = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 120000 });
  await assert.rejects(stagePhotos(ctx, lookupId(), files, null, "find", skipReading));
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where ready_at is not null").get()?.["n"],
    0,
  );
});

await test("one failed native download aborts an outstanding sibling before storage", async (t) => {
  const { env, storage, raw } = fixture(t);
  const { call } = mediaClient(env);
  let aborted = false;
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname === "/0") return new Response(null, { status: 403 });
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("PRIVATE"));
      });
    });
  });
  const result = await call("cellar.import_photos", {
    requestId: crypto.randomUUID(),
    purpose: "retain",
    photos: nativePhotos,
  });
  assert.equal(result.isError, true);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|oaiusercontent/u);
  assert.ok(aborted);
  assert.equal(storage.counts.created, 0);
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 0);
});

await test("a native temporary follow-up and one-angle retake keep only the chosen files and never return a partial receipt", async (t) => {
  const { env, ctx, storage, read } = fixture(t);
  const { call } = mediaClient(env);
  const fetched = t.mock.method(
    globalThis,
    "fetch",
    async (url: URL) => new Response(files[Number(url.pathname.slice(1))]),
  );
  const uploadId = lookupId();
  const original = uploadReceipt.parse(
    (
      await call("cellar.import_photos", {
        requestId: uploadId,
        photos: nativePhotos,
      })
    ).structuredContent,
  );
  const { captureId, evidenceIds } = original;
  const target = {
    captureId,
    version: evidenceIds[0],
    action: "replace",
    replaceId: evidenceIds[0],
  };
  const retake = uploadReceipt.parse(
    (
      await call("cellar.import_photos", {
        requestId: lookupId(),
        photos: nativePhotos.slice(0, 1),
        target,
      })
    ).structuredContent,
  );
  assert.equal(fetched.mock.callCount(), 3);
  assert.deepEqual(retake.selection?.ids, [retake.evidenceIds[0], evidenceIds[1]]);
  assert.deepEqual((await read(["evidence"])).data.evidence, []);
  const more = uploadReceipt.parse(
    (
      await call("cellar.import_photos", {
        requestId: lookupId(),
        photos: nativePhotos.slice(1),
        purpose: "retain",
        target: { captureId, version: retake.evidenceIds[0], action: "append" },
      })
    ).structuredContent,
  );
  assert.equal(fetched.mock.callCount(), 4);
  assert.equal(storage.counts.completed, 4);
  await cleanup(ctx, "2999-01-01");
  const recovered = await call("cellar.read", { review: { uploadId } });
  assert.deepEqual(resultEnvelope.parse(recovered.structuredContent).result, {
    status: "withdrawn",
  });
  assert.equal(fetched.mock.callCount(), 4);
  assert.equal(storage.objects.size, 3);
  assert.deepEqual(more.selection?.ids, [
    retake.evidenceIds[0],
    evidenceIds[1],
    more.evidenceIds[0],
  ]);
  assert.deepEqual(
    (await read(["evidence"])).data.evidence?.map((p) => p.id).toSorted(),
    more.selection?.ids.toSorted(),
  );
});
