// oxlint-disable import/max-dependencies -- Exercise temporary and retained HTTP, MCP and storage paths.
import { lookupId, uploadReceipt } from "../shared/cellar-capture.ts";
import { browserWrite, programWrite } from "../shared/cellar-change.ts";
import { writeChange, previewChange } from "./cellar-writer.ts";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { stagePhotos, loadPhoto, expireUploads } from "./cellar-media.ts";
import { cellarRoutes } from "./routes/cellar.ts";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ReadingWorkflow } from "./cellar-reading.ts";
import { files, fixture, pngs } from "./cellar-media-support.ts";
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
  const base = { expectedRevision: "r1", captureId };
  const browser = browserWrite.parse({ ...base, actions: [stock], requestId: crypto.randomUUID() });
  const codex = programWrite.parse({
    ...base,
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
  const writer = { ...ctx, run: async () => [] };
  const request = browserWrite.parse({
    captureId: a.captureId,
    expectedRevision: "r1",
    requestId: crypto.randomUUID(),
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  });
  const { result } = await previewChange(writer, request);
  const reviewed = { ...request, expectedEffects: result.effectsKey };
  await assert.rejects(writeChange(writer, { ...reviewed, captureId: b.captureId }), {
    message: "reviewChanged",
  });
  await assert.rejects(writeChange(writer, { ...reviewed, captureId: crypto.randomUUID() }), {
    message: "unavailable",
  });
  raw.exec(
    "CREATE TRIGGER fail_photo BEFORE INSERT ON cellar_bottles BEGIN SELECT RAISE(ABORT,'failed');END",
  );
  await assert.rejects(writeChange(writer, reviewed));
  raw.exec("DROP TRIGGER fail_photo");
  assert.equal((await writeChange(writer, reviewed)).changed, 1);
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
  assert.equal((await request("")).status, 400);
  assert.equal((await request("find", false)).status, 400);
  assert.equal((await request("find")).status, 200);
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

await test("default release allows browser to MCP intake while direct file transfer stays off", async (t) => {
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
  assert.equal(transfer.status, 404);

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

await test("MCP reads a browser selection once and keeps it only on request with transfers off", async (t) => {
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
