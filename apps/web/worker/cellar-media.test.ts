// oxlint-disable import/max-dependencies -- Exercise temporary and retained HTTP, MCP and storage paths.
import { lookupId, uploadReceipt } from "../shared/cellar-capture.ts";
import { programWrite } from "../shared/cellar-change.ts";
import { writeChange, previewChange } from "./cellar-writer.ts";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { stagePhotos, loadPhoto, expireUploads } from "./cellar-media.ts";
import { cellarRoutes } from "./routes/cellar.ts";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ReadingWorkflow } from "./cellar-reading.ts";
import { bottleClaim, files, fixture, pngs } from "./cellar-media-support.ts";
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
  await assert.rejects(stagePhotos(ctx, id, files), /lost/u);
  assert.deepEqual((await read(["evidence"])).data.evidence, []);
  const saved = await stagePhotos(
    ctx,
    id,
    files.map((f) => new File([f], "renamed.png", { type: f.type })),
  );
  assert.deepEqual(await stagePhotos(ctx, id, files), saved);
  assert.equal(storage.counts.completed, 2);
  await assert.rejects(stagePhotos(ctx, id, files.toReversed()), { message: "retryConflict" });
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
    await stagePhotos(ctx, crypto.randomUUID(), files),
    await stagePhotos(ctx, crypto.randomUUID(), files),
  ].toSorted((a, b) => (a.captureId < b.captureId ? -1 : 1));
  const [first, second] = captures;
  assert.ok(first && second);
  const extra = await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), second.captureId);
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
  const { evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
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
      if (expire) await expireUploads(ctx, "2099-01-01");
    },
  });
  const saved = await stagePhotos(ctx, crypto.randomUUID(), files);
  expire = true;
  await assert.rejects(stagePhotos(ctx, crypto.randomUUID(), files));
  await expireUploads(ctx, "2099-01-01");
  assert.equal(storage.objects.size, 2);
  assert.deepEqual(
    (await read(["evidence"])).data.evidence?.map((r) => r.id),
    saved.evidenceIds,
  );
});
await test("browser upload requires explicit multipart bytes and owner authority", async (t) => {
  const { env, storage } = fixture(t);
  const app = cellarRoutes(async () => []);
  const post = async (file: File | string, user = "Alice") => {
    const body = new FormData();
    body.append("files", file);
    return app.request(
      "http://localhost/api/cellar/media",
      {
        method: "POST",
        headers: {
          "x-dev-user": user,
          "x-cellar-purpose": "retain",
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
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const stock = { kind: "create", type: "bottle", fields: {} };
  const location = { kind: "create", type: "location", fields: { name: "New" } };
  const writer = { ...ctx, run: async () => [stock, stock, location] };
  const browser = bottleClaim(captureId);
  const codex = programWrite.parse({
    expectedRevision: "r1",
    captureId,
    datasets: [],
    code: "reviewed",
    requestId: crypto.randomUUID(),
  });
  const [first, second] = await Promise.allSettled([
    writeChange(writer, browser),
    writeChange(writer, codex),
  ]);
  const won = first.status === "fulfilled" ? first : second;
  const lost = first.status === "fulfilled" ? second : first;
  assert.equal(won.status, "fulfilled");
  assert.equal(lost.status, "rejected");
  const winner = won.value;
  const bottleIds = winner.created.filter((e) => e.type === "bottle").map((e) => e.id);
  const conflict = {
    message: "captureClaimed",
    winner: { operationId: winner.operationId, bottleIds },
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
  await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), captureId);
  assert.deepEqual(
    await writeChange(writer, first.status === "fulfilled" ? browser : codex),
    winner,
  );
  await assert.rejects(
    writeChange(writer, { ...browser, requestId: crypto.randomUUID(), expectedRevision: "r2" }),
    conflict,
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id=?").get(captureId)?.[
      "n"
    ],
    1,
  );
});

await test("review binds the exact capture and a failed final action cannot consume it", async (t) => {
  const { ctx, raw } = fixture(t);
  const a = await stagePhotos(ctx, crypto.randomUUID(), files);
  const b = await stagePhotos(ctx, crypto.randomUUID(), files);
  const request = bottleClaim(a.captureId);
  const { result } = await previewChange(ctx, request);
  const reviewed = { ...request, expectedEffects: result.effectsKey };
  await assert.rejects(writeChange(ctx, { ...reviewed, captureId: b.captureId }), {
    message: "reviewChanged",
  });
  await assert.rejects(writeChange(ctx, { ...reviewed, captureId: crypto.randomUUID() }), {
    message: "unavailable",
  });
  raw.exec(
    "CREATE TRIGGER fail_photo BEFORE INSERT ON cellar_bottles BEGIN SELECT RAISE(ABORT,'failed');END",
  );
  await assert.rejects(writeChange(ctx, reviewed));
  raw.exec("DROP TRIGGER fail_photo");
  assert.equal((await writeChange(ctx, reviewed)).changed, 1);
});

await test("revoking membership during multipart completion prevents publication and leaves recoverable ownership", async (t) => {
  const { ctx, raw, storage } = fixture(t, {
    afterComplete() {
      raw.exec("DELETE FROM site_memberships WHERE site_id='personal'");
    },
  });
  const id = crypto.randomUUID();
  await assert.rejects(stagePhotos(ctx, id, files.slice(0, 1)), { message: "unavailable" });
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
  const result = await stagePhotos(ctx, id, files.slice(0, 1));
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
          ...(planned
            ? { "x-cellar-plan": JSON.stringify({ mode: "keep", append: false, version: null }) }
            : {}),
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
  await expireUploads(ctx, "2099-01-01");
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 0);
});

function mediaClient(env: ReturnType<typeof fixture>["env"], workflow?: ReadingWorkflow) {
  const guest = mock.fn(async () => assert.fail("media does not run guest code"));
  const app = cellarRoutes(guest);
  async function rpc(method: string, params: object) {
    const reply = await app.request(
      "http://localhost/mcp",
      {
        method: "POST",
        headers: {
          "x-dev-user": "Alice",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      },
      workflow ? { ...env, CELLAR_READING_WORKFLOW: workflow } : env,
    );
    return z.object({ result: z.unknown() }).parse(await reply.json()).result;
  }
  const call = async (name: string, args: object) =>
    CallToolResultSchema.parse(await rpc("tools/call", { name, arguments: args }));
  return {
    app,
    call,
    guest,
    list: async () => ListToolsResultSchema.parse(await rpc("tools/list", {})),
  };
}

await test("retired draft requests cannot mutate stock or notes through HTTP or MCP", async (t) => {
  const { ctx, env, raw } = fixture(t);
  const { app, call, list } = mediaClient(env);
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files);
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
    expectedRevision: "r1",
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
    assert.equal((await call("cellar.write", request)).isError, true);
    assert.equal(count(), before);
  }
  assert.doesNotMatch(
    JSON.stringify((await list()).tools),
    /saveForLater|baseReviewId|baseProgress/u,
  );
  const response = await send(original);
  assert.equal(response.status, 200);
  const ack = await response.json();
  assert.partialDeepStrictEqual(ack, { changed: 6 });
  assert.deepEqual(await (await send(original)).json(), ack);
  assert.equal(
    (await send({ ...original, intake: { captureId, proposal, note: "changed" } })).status,
    409,
  );
  assert.equal(count(), Number(before) + 1);
});

await test("browser to MCP intake works without a reader and the old transfer endpoint is retired", async (t) => {
  const { env, raw } = fixture(t);
  const { app, call, list } = mediaClient(env);
  const { tools } = await list();
  const write = tools.find((tool) => tool.name === "cellar.write");
  assert.ok(write?.inputSchema.properties?.["intake"]);
  assert.ok(write.inputSchema.properties["media"]);
  assert.match(JSON.stringify(write.inputSchema.properties["media"]), /retain/u);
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
        "x-cellar-plan": JSON.stringify({ mode: "keep", append: false, version: null }),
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
    intake: {
      captureId,
      proposal: {
        intent: "add",
        locationId: null,
        groups: [{ selectionVersion: version, beverage: "wine", bottles: [{ quantity: 6 }] }],
      },
    },
  };
  const saved = await call("cellar.write", request);
  assert.partialDeepStrictEqual(saved.structuredContent, { changed: 6 });
  assert.deepEqual(await call("cellar.write", request), saved);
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
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id=?").get(captureId)?.[
      "n"
    ],
    1,
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    0,
  );
});

await test("MCP reads a browser selection once and keeps it only on request", async (t) => {
  const { env, ctx, storage, raw } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(ctx, lookupId(), files, null, "find", {
    mode: "keep",
    append: false,
    version: null,
  });
  const originals = new Map(storage.objects);
  const launched: string[] = [];
  const { call, list, guest } = mediaClient(env, {
    async createBatch({ instances }) {
      launched.push(...instances.map((r) => r.id));
      return { created: instances, errors: [] };
    },
  });
  const { tools } = await list();
  const write = tools.find((entry) => entry.name === "cellar.write");
  assert.equal(write?.annotations?.openWorldHint, false);
  assert.doesNotMatch(JSON.stringify(write.inputSchema), /prepare|challenge|recogniseLabels/u);
  const recognition = tools.find((entry) => entry.name === "cellar.recognise");
  assert.equal(recognition?.annotations?.openWorldHint, true);
  assert.match(recognition.description ?? "", /Gemini.*Cloudflare.*OpenRouter/u);
  assert.deepEqual(recognition.inputSchema.required?.toSorted(), [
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
  assert.equal((await call("cellar.write", mixed)).isError, true);
  assert.equal((await offline.call("cellar.recognise", media)).isError, true);
  assert.equal(
    (await call("cellar.write", { media: { ...media, recogniseLabels: true } })).isError,
    true,
  );
  for (const invalid of [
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
  assert.deepEqual(receipt.structuredContent, { captureId, readingId });
  assert.deepEqual(await call("cellar.recognise", media), receipt);
  assert.equal(
    (await call("cellar.recognise", { ...media, requestId: crypto.randomUUID() })).isError,
    true,
  );
  const pending = { evidenceIds, reading: { id: readingId, status: "pending" }, bottles: [] };
  assert.partialDeepStrictEqual(await review(), { result: { ...pending, temporary: true } });
  const photo = { evidenceId: evidenceIds[0], size: "original" };
  assert.equal((await call("cellar.view_photo", photo)).isError, true);
  const keep = async () => offline.call("cellar.write", { media: { retain: captureId } });
  const kept = await keep();
  assert.partialDeepStrictEqual(kept.structuredContent, {
    media: { captureId },
    revision,
    changed: 0,
  });
  assert.deepEqual(await keep(), kept);
  assert.partialDeepStrictEqual(await review(), { result: { ...pending, temporary: false } });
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

await test("MCP photo viewing exposes only retained bytes and never starts recognition", async (t) => {
  const { ctx, env, read } = fixture(t);
  const { evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const lookup = await stagePhotos(ctx, crypto.randomUUID(), files, null, "find");
  const launch = t.mock.fn(async () => assert.fail("Unexpected reader"));
  const { call, list } = mediaClient(env, { createBatch: launch });
  const { tools } = await list();
  assert.deepEqual(tools.map((entry) => entry.name).toSorted(), [
    "cellar.import_photos",
    "cellar.read",
    "cellar.recognise",
    "cellar.view_photo",
    "cellar.write",
  ]);
  const tool = tools.find((entry) => entry.name === "cellar.view_photo");
  assert.equal(tool?.annotations?.readOnlyHint, true);
  const output = tool?.outputSchema;
  assert.ok(output);
  assert.equal(output["additionalProperties"], false);
  const keys = ["contentType", "evidenceId", "size", "sizeBytes"];
  assert.deepEqual(output.required?.toSorted(), keys);
  assert.deepEqual(Object.keys(output.properties ?? {}).toSorted(), keys);
  assert.partialDeepStrictEqual(output.properties, {
    evidenceId: { format: "uuid" },
    size: { enum: ["original", "preview"] },
    contentType: { type: "string" },
    sizeBytes: { type: "integer" },
  });
  const stale = await call("cellar.attach", {
    evidenceIds,
    requestId: crypto.randomUUID(),
    recogniseLabels: true,
  });
  assert.equal(stale.isError, true);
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
      assert.equal((await send(false, "keep")).status, 409);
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
  assert.deepEqual(tool.inputSchema.required?.toSorted(), ["photos", "purpose", "requestId"]);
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
  assert.deepEqual(saved.selection, { ids: saved.evidenceIds, origin: "codex", readingId: null });
  const recovery = await call("cellar.read", { review: { uploadId: requestId } });
  assert.deepEqual(recovery.structuredContent?.["result"], { status: "published", ...saved });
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
        purpose: "find",
        photos: nativePhotos.slice(0, 1),
      })
    ).structuredContent,
  );
  const { captureId, evidenceIds } = saved;
  const view = { evidenceId: evidenceIds[0], size: "original" };
  assert.equal((await call("cellar.view_photo", view)).isError, true);
  assert.equal(
    (await call("cellar.write", { media: { retain: captureId } })).structuredContent?.["changed"],
    0,
  );
  const target = { captureId, version: evidenceIds[0], action: "append" };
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
  assert.deepEqual(added.selection?.ids, [...evidenceIds, ...added.evidenceIds]);
  assert.equal(fetched.mock.callCount(), 2);
  assert.equal(storage.counts.completed, 2);
  for (const [change, reason] of [
    [{}, /stale/u],
    [
      {
        target: { ...target, version: added.evidenceIds[0] },
        photos: [...nativePhotos, { ...nativePhotos[1], file_id: "third" }],
      },
      /invalid/u,
    ],
  ] as const) {
    const requestId = crypto.randomUUID();
    const rejected = await call("cellar.import_photos", { ...request, ...change, requestId });
    assert.match(JSON.stringify(rejected.content), reason);
    const lookup = await call("cellar.read", { review: { uploadId: requestId } });
    assert.deepEqual(lookup.structuredContent?.["result"], { status: "unknown" });
  }
  assert.equal(storage.counts.created, 2);
  assert.deepEqual((await call("cellar.import_photos", request)).structuredContent, added);
  const review = await call("cellar.read", { review: { captureId } });
  assert.partialDeepStrictEqual(review.structuredContent, {
    result: { temporary: false, evidenceIds: added.selection?.ids, reading: null },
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
      target: { action: "replace", version: null, captureId: crypto.randomUUID() },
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
  await assert.rejects(
    stagePhotos(ctx, lookupId(), files, null, "find", {
      mode: "keep",
      append: false,
      version: null,
    }),
  );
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
