import { extractBottleLabelEvidence } from "./bottle-ocr.ts";
import { browserWrite } from "../shared/cellar-change.ts";
import { previewChange, writeChange } from "./cellar-writer.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import {
  readingRequest,
  launchPending,
  failReading,
  reviewReading,
  publishReading,
  requestReading,
  type ReadingWorkflow,
} from "./cellar-reading.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { files, fixture, pngs } from "./cellar-media-support.ts";
import {
  decidePhoto,
  stagePhotos,
  expireUploads,
  retainLookup,
  loadPhoto,
} from "./cellar-media.ts";
function launches() {
  const started = new Set<string>();
  let lose = false;
  const workflow: ReadingWorkflow = {
    async createBatch({ instances }) {
      const id = instances[0]?.id;
      assert.ok(id !== undefined);
      if (started.has(id)) return { created: [], errors: [{ id, code: 10405 }] };
      started.add(id);
      if (lose) {
        lose = false;
        throw new Error("lost launch reply");
      }
      return { created: [{ id }], errors: [] };
    },
  };
  return {
    workflow,
    started,
    interrupt: () => {
      lose = true;
    },
  };
}
const extraction = () => ({
  model: "fixture",
  extractorId: "fixture-v1",
  result: labelExtractionFixture(),
});
const recognise = (evidenceIds: string[]) =>
  readingRequest.parse({ evidenceIds, requestId: crypto.randomUUID(), recogniseLabels: true });
const intake = (readingId: string, captureId?: string) =>
  browserWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    captureId,
    actions: [{ kind: "create", type: "bottle", fields: { beverageId: "wine", readingId } }],
  });

await test("explicit recognition resumes a lost launch and retains immutable ordered readings without stock", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { workflow, started, interrupt } = launches();
  const { evidenceIds, captureId } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const input = recognise(evidenceIds.toReversed());
  assert.deepEqual((await read(["readings"])).data.readings, []);
  interrupt();
  await assert.rejects(requestReading(ctx, workflow, input), /lost launch/u);
  const reply = await requestReading(ctx, workflow, input);
  assert.deepEqual([...started], [reply.readingId]);
  assert.equal(reply.captureId, captureId);
  await assert.rejects(requestReading(ctx, workflow, { ...input, evidenceIds }), {
    message: "retryConflict",
  });
  const pending = await read(["readings"]);
  assert.partialDeepStrictEqual(pending.data.readings, [{ current: true, ready: false }]);
  assert.equal(
    await publishReading(ctx, reply.readingId, async (images) => {
      assert.equal(images.length, 2);
      assert.equal(images[0]?.image_url.url, "data:image/png;base64," + pngs[1]);
      return extraction();
    }),
    true,
  );
  assert.equal(
    await publishReading(ctx, reply.readingId, async () => assert.fail("duplicate reading")),
    false,
  );
  assert.deepEqual(await requestReading(ctx, workflow, input), reply);
  const snapshot = await read(["readings"]);
  assert.deepEqual(snapshot.data.readings?.[0]?.lines, ["Producer", "Reserve", "2020"]);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /data:image|site_id|ownerId|detailsJson|rawResponse/u,
  );
  assert.equal(snapshot.revision, "r1");
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    0,
  );
  const another = await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1));
  await assert.rejects(
    requestReading(ctx, workflow, recognise([...evidenceIds, ...another.evidenceIds])),
    { message: "unavailable" },
  );
  await assert.rejects(requestReading(ctx, workflow, recognise([crypto.randomUUID()])), {
    message: "unavailable",
  });
});

await test("late readings cannot publish over a newer request, after access loss or after withdrawal", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { workflow } = launches();
  const { evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const start = async () => requestReading(ctx, workflow, recognise(evidenceIds));
  const first = await start();
  assert.equal(
    await publishReading(ctx, first.readingId, async () => {
      await start();
      return extraction();
    }),
    false,
  );
  const superseded = await reviewReading(ctx, first.readingId);
  assert.ok("current" in superseded && superseded.current === false);
  const next = await start();
  assert.equal(await publishReading(ctx, next.readingId, async () => extraction()), true);
  assert.deepEqual(
    (await read(["readings"])).data.readings?.map((r) => [r.current, r.ready]),
    [
      [false, false],
      [false, false],
      [true, true],
    ],
  );
  const last = await start();
  assert.equal(
    await publishReading(ctx, last.readingId, async () => {
      raw.exec(
        "update cellar_evidence set withdrawn_at=CURRENT_TIMESTAMP where ordinal=0 and source='photo'",
      );
      return extraction();
    }),
    false,
  );
  const other = await requestReading(ctx, workflow, recognise(evidenceIds.slice(1)));
  assert.equal(
    await publishReading(ctx, other.readingId, async () => {
      raw.exec("delete from site_memberships where site_id='personal'");
      return extraction();
    }),
    false,
  );
});

await test("withdrawing one view makes a joint reading historical even without a replacement", async (t) => {
  const { ctx, read } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const [photoId, other] = evidenceIds;
  assert.ok(photoId !== undefined && other !== undefined);
  const earlier = await requestReading(ctx, launches().workflow, recognise([other]));
  await publishReading(ctx, earlier.readingId, async () => extraction());
  const { readingId } = await requestReading(ctx, launches().workflow, recognise(evidenceIds));
  await publishReading(ctx, readingId, async () => extraction());
  const cite = async (id: string) =>
    previewChange({ ...ctx, run: async () => [] }, intake(id, captureId));
  await cite(readingId);
  await decidePhoto(ctx, { photoId, action: "withdraw", readingIds: [readingId] });
  assert.partialDeepStrictEqual(await reviewReading(ctx, readingId), {
    current: false,
    result: { canonical_label_text_lines: ["Producer", "Reserve", "2020"] },
  });
  assert.partialDeepStrictEqual((await read(["readings"])).data.readings, [
    { id: earlier.readingId, current: false, ready: true },
    { id: readingId, current: false, ready: true },
  ]);
  assert.partialDeepStrictEqual(await reviewReading(ctx, earlier.readingId), { current: false });
  await assert.rejects(cite(earlier.readingId), { message: "unavailable" });
  await assert.rejects(cite(readingId), { message: "unavailable" });
});

await test("a reading requires its own site's photos from the original capture", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const [photoId] = evidenceIds;
  assert.ok(photoId !== undefined);
  const { readingId } = await requestReading(ctx, launches().workflow, recognise(evidenceIds));
  await publishReading(ctx, readingId, async () => extraction());
  const check = async (current: boolean) => {
    assert.equal((await read(["readings"])).data.readings?.[0]?.current, current);
    assert.partialDeepStrictEqual(await reviewReading(ctx, readingId), { current });
    const cite = previewChange({ ...ctx, run: async () => [] }, intake(readingId, captureId));
    if (current) await cite;
    else await assert.rejects(cite, { message: "unavailable" });
  };
  raw
    .prepare(
      "insert into cellar_evidence(site_id,id,capture_id,source,ready_at,withdrawn_at) values('other',?,?,'photo',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
    )
    .run(photoId, captureId);
  await check(true);
  raw
    .prepare("update cellar_evidence set withdrawn_at=null where site_id='other' and id=?")
    .run(photoId);
  raw
    .prepare("update cellar_evidence set capture_id='elsewhere' where site_id='personal' and id=?")
    .run(photoId);
  await check(false);
  raw.prepare("delete from cellar_evidence where site_id='personal' and id=?").run(photoId);
  await check(false);
});

await test("a replacement reading races identification without invalidating an unrelated move", async (t) => {
  const { ctx, raw, env, read } = fixture(t);
  const { workflow } = launches();
  const upload = await stagePhotos(ctx, crypto.randomUUID(), files);
  const writer = { ...ctx, run: async () => [] };
  const addition = await writeChange(
    writer,
    browserWrite.parse({
      captureId: upload.captureId,
      expectedRevision: "r1",
      requestId: crypto.randomUUID(),
      actions: [{ kind: "create", type: "bottle", fields: {} }],
    }),
  );
  const id = addition.created[0]?.id;
  assert.ok(id !== undefined);
  const begin = async () => {
    const next = await requestReading(ctx, workflow, recognise(upload.evidenceIds));
    assert.equal(await publishReading(ctx, next.readingId, async () => extraction()), true);
    return next.readingId;
  };
  const readingId = await begin();
  const identify = (target: string, source = readingId) =>
    browserWrite.parse({
      expectedRevision: "r2",
      requestId: crypto.randomUUID(),
      actions: [
        {
          kind: "update",
          type: "bottle",
          id: target,
          fields: { beverageId: "wine", readingId: source },
        },
      ],
    });
  await assert.rejects(previewChange(writer, identify("two")), {
    message: "unavailable",
  });
  const request = identify(id);
  const review = await previewChange(writer, request);
  const move = browserWrite.parse({
    expectedRevision: "r2",
    requestId: crypto.randomUUID(),
    actions: [{ kind: "update", type: "bottle", id: "two", fields: { locationId: "empty" } }],
  });
  const prior = await previewChange(writer, move);
  const batch = env.DB.batch.bind(env.DB);
  let next = "";
  let calls = 0;
  t.mock.method(env.DB, "batch", async (statements: D1PreparedStatement[]) => {
    calls += 1;
    // The second batch is the guarded commit following the validation snapshot.
    if (calls === 2) next = await begin();
    return batch(statements);
  });
  await assert.rejects(
    writeChange(writer, { ...request, expectedEffects: review.result.effectsKey }),
    { message: "stale" },
  );
  assert.notEqual(next, "");
  assert.equal(
    raw.prepare("SELECT beverage_id FROM cellar_bottles WHERE id=?").get(id)?.["beverage_id"],
    null,
  );
  await assert.rejects(writeChange(writer, request), { message: "unavailable" });
  await writeChange(writer, { ...move, expectedEffects: prior.result.effectsKey });
  const result = await writeChange(writer, { ...identify(id, next), expectedRevision: "r3" });
  const snapshot = await read(["history", "readings"]);
  const change = snapshot.data.history?.find((h) => h.id === result.operationId)?.changes[0];
  assert.equal(change?.type === "bottle" && change.readingId, next);
  assert.deepEqual(
    snapshot.data.readings?.map((r) => [r.id, r.ready, r.current]),
    [
      [readingId, true, false],
      [next, true, true],
    ],
  );
});

await test("intake can cite only a ready reading of the same submission", async (t) => {
  const { ctx } = fixture(t);
  const { workflow } = launches();
  const a = await stagePhotos(ctx, crypto.randomUUID(), files);
  const b = await stagePhotos(ctx, crypto.randomUUID(), files);
  const { readingId } = await requestReading(ctx, workflow, recognise(a.evidenceIds));
  const add = async (captureId?: string) =>
    writeChange({ ...ctx, run: async () => [] }, intake(readingId, captureId));
  await assert.rejects(add(a.captureId), { message: "unavailable" });
  await publishReading(ctx, readingId, async () => extraction());
  await assert.rejects(add(b.captureId), { message: "unavailable" });
  await assert.rejects(add(), { message: "unavailable" });
  assert.equal((await add(a.captureId)).changed, 1);
});

await test("Find expires with no scan history, while deliberate retention preserves the same original and reading", async (t) => {
  const { ctx, raw, storage, read } = fixture(t);
  const { workflow, started } = launches();
  const find = async () => {
    const upload = await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), null, "find");
    const input = recognise(upload.evidenceIds);
    const { readingId } = await requestReading(ctx, workflow, input);
    assert.equal(await publishReading(ctx, readingId, async () => extraction()), true);
    const result = await reviewReading(ctx, readingId);
    assert.partialDeepStrictEqual(result, { current: true });
    assert.match(JSON.stringify(result), /Producer/u);
    return { ...upload, readingId, result };
  };
  const dismissed = await find();
  const keep = await find();
  assert.deepEqual((await read(["evidence", "readings"])).data, { evidence: [], readings: [] });
  const writer = { ...ctx, run: async () => [] };
  const claim = browserWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    captureId: keep.captureId,
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  });
  await assert.rejects(writeChange(writer, claim), { message: "unavailable" });
  await retainLookup(ctx, keep.captureId);
  await retainLookup(ctx, keep.captureId);
  await expireUploads(ctx, "2099-01-01");
  assert.equal(storage.objects.size, 1);
  assert.deepEqual(await reviewReading(ctx, keep.readingId), keep.result);
  const key = keep.evidenceIds[0];
  assert.ok(key !== undefined);
  assert.deepEqual((await loadPhoto(ctx, key)).bytes, await files[0]?.arrayBuffer());
  assert.equal(
    raw
      .prepare("select count(*) n from cellar_evidence where capture_id=?")
      .get(dismissed.captureId)?.["n"],
    0,
  );
  await assert.rejects(reviewReading(ctx, dismissed.readingId), { message: "unavailable" });
  await assert.rejects(retainLookup(ctx, dismissed.captureId), { message: "unavailable" });
  assert.equal((await writeChange(writer, claim)).changed, 1);
  assert.equal(started.size, 2);
});

await test("cleanup winning a lookup prevents a late claim and a late reader from recreating it", async (t) => {
  let capture = "";
  const { ctx, storage, raw } = fixture(t, {
    async beforeDelete() {
      await assert.rejects(retainLookup(ctx, capture), { message: "unavailable" });
    },
  });
  const { workflow } = launches();
  const upload = await stagePhotos(ctx, crypto.randomUUID(), files, null, "find");
  capture = upload.captureId;
  const { readingId } = await requestReading(ctx, workflow, recognise(upload.evidenceIds));
  assert.equal(
    await publishReading(ctx, readingId, async () => {
      await expireUploads(ctx, "2099-01-01");
      return extraction();
    }),
    false,
  );
  assert.equal(storage.objects.size, 0);
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where capture_id=?").get(capture)?.["n"],
    0,
  );
});

await test("maintenance recovers a committed launch intent with no client retry and stops after acknowledgement", async (t) => {
  const { ctx, raw } = fixture(t);
  const { workflow, started } = launches();
  const { evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const input = recognise(evidenceIds);
  await assert.rejects(
    requestReading(
      ctx,
      {
        async createBatch() {
          throw new Error("offline");
        },
      },
      input,
    ),
    /offline/u,
  );
  const stored = raw.prepare("select id from cellar_evidence where source='reading'").get()?.["id"];
  assert.equal(started.size, 0);
  await launchPending(ctx, workflow);
  assert.deepEqual([...started], [stored]);
  const noLaunch = {
    async createBatch() {
      return assert.fail("already launched");
    },
  };
  await launchPending(ctx, noLaunch);
  assert.equal((await requestReading(ctx, noLaunch, input)).readingId, stored);
});

await test("terminal reader failure is visible without diagnostics and a fresh request reuses the original", async (t) => {
  const { ctx, read, storage } = fixture(t);
  const { workflow, started } = launches();
  const { evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const input = recognise(evidenceIds);
  const { readingId } = await requestReading(ctx, workflow, input);
  await assert.rejects(
    publishReading(ctx, readingId, async () => {
      throw new Error("PRIVATE diagnostic");
    }),
    /PRIVATE/u,
  );
  await failReading(ctx, readingId);
  assert.partialDeepStrictEqual(await reviewReading(ctx, readingId), {
    current: true,
    failed: true,
  });
  assert.equal(
    await publishReading(ctx, readingId, async () => assert.fail("failed reading restarted")),
    false,
  );
  assert.equal((await requestReading(ctx, workflow, input)).readingId, readingId);
  const retry = await requestReading(ctx, workflow, recognise(evidenceIds));
  await publishReading(ctx, retry.readingId, async () => extraction());
  await failReading(ctx, retry.readingId);
  const snapshot = await read(["readings"]);
  assert.deepEqual(
    snapshot.data.readings?.map((r) => [r.failed, r.ready]),
    [
      [true, false],
      [false, true],
    ],
  );
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/u);
  assert.equal(started.size, 2);
  assert.equal(storage.objects.size, 2);
});

await test("mixed subjects never count stock and a correction stays with its original region across reversed views", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { workflow } = launches();
  const upload = await stagePhotos(ctx, crypto.randomUUID(), files);
  const region = { image_index: 1, x: 20, y: 10, width: 25, height: 60 };
  const other = { ...region, image_index: 2 };
  const subjects = [
    { name: "North 2018", regions: [region], uncertainties: ["glare"] },
    { name: "South", regions: [other], uncertainties: [] },
  ];
  const start = async (ids: string[]) =>
    (await requestReading(ctx, workflow, recognise(ids))).readingId;
  const readingId = await start(upload.evidenceIds);
  const publish = async (id: string, groups: typeof subjects) =>
    publishReading(ctx, id, async () => ({
      ...extraction(),
      result: { ...labelExtractionFixture(), subjects: groups },
    }));
  await assert.rejects(
    publish(readingId, [
      { name: "Wrong image", regions: [{ ...region, image_index: 3 }], uncertainties: [] },
    ]),
  );
  const answer = { ...labelExtractionFixture(), subjects };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      providerDiagnostic: "PRIVATE",
      choices: [{ message: { content: JSON.stringify(answer) } }],
    }),
  );
  assert.equal(
    await publishReading(ctx, readingId, async (imageContent) =>
      extractBottleLabelEvidence({
        gatewayToken: "fixture",
        gatewayUrl: "https://ocr.invalid/chat/completions",
        imageContent,
      }),
    ),
    true,
  );
  t.mock.restoreAll();
  const stored = raw
    .prepare("select details_json from cellar_evidence where id=?")
    .get(readingId)?.["details_json"];
  assert.ok(typeof stored === "string");
  assert.doesNotMatch(stored, /PRIVATE|rawResponse|data:image/u);
  assert.partialDeepStrictEqual(JSON.parse(stored), {
    model: "google/gemini-3.8-flash",
    extractorId: "google-gemini-3.8-flash/cellar-v1",
    promptVersion: "cellar-labels-v1",
    schemaVersion: "cellar-v1",
    evidenceIds: upload.evidenceIds,
    result: answer,
  });
  const writer = { ...ctx, run: async () => assert.fail("No program") };
  const review = (x: number) =>
    browserWrite.parse({
      expectedRevision: "r1",
      requestId: crypto.randomUUID(),
      actions: [
        {
          kind: "create",
          type: "note",
          fields: {
            text: "North is 2019",
            evidence: { captureId: upload.captureId, readingId, region: { ...region, x } },
          },
        },
      ],
    });
  await assert.rejects(writeChange(writer, review(21)), { message: "unavailable" });
  const creation = await writeChange(writer, review(20));
  const stock = (x: number) =>
    browserWrite.parse({
      expectedRevision: "r2",
      requestId: crypto.randomUUID(),
      captureId: upload.captureId,
      actions: [
        { kind: "create", type: "beverage", fields: { name: "North 2019" } },
        {
          kind: "create",
          type: "bottle",
          fields: { beverageId: { created: 0 }, readingId, region: { ...region, x } },
        },
      ],
    });
  await assert.rejects(writeChange(writer, stock(21)), { message: "unavailable" });
  const n = () => raw.prepare("select count(*) n from cellar_bottles").get()?.["n"];
  const initial = n();
  await writeChange(writer, stock(20));
  const replacement = await start(upload.evidenceIds.toReversed());
  await publish(
    replacement,
    subjects.toReversed().map((s) => ({
      ...s,
      regions: s.regions.map((r) => ({ ...r, image_index: 3 - r.image_index })),
    })),
  );
  assert.equal(n(), Number(initial) + 1);
  const { data } = await read(["annotations", "history", "readings"]);
  const note = data.annotations?.find((r) => r.kind === "note" && r.body.text === "North is 2019");
  assert.ok(note?.kind === "note");
  assert.deepEqual(note.body.evidence, { captureId: upload.captureId, readingId, region });

  const revise = async (expectedRevision: string, fields: object) =>
    writeChange(
      writer,
      browserWrite.parse({
        expectedRevision,
        requestId: crypto.randomUUID(),
        actions: [{ kind: "update", type: "note", id: note.id, fields }],
      }),
    );
  const edit = await revise("r3", { text: "PRIVATE edit", corrects: creation.operationId });
  await revise("r4", { withdraw: { reason: "PRIVATE reason", corrects: edit.operationId } });
  const {
    data: { history },
  } = await read(["history"]);
  const events = history?.flatMap((op) => op.changes.filter((c) => c.id === note.id));
  assert.deepEqual(
    events?.map((c) => c.type === "annotation" && c.evidence),
    [note.body.evidence, note.body.evidence, note.body.evidence],
  );
  assert.doesNotMatch(JSON.stringify(history), /North is 2019|PRIVATE/u);
  const addition = data.history?.at(-1)?.changes.at(-1);
  assert.ok(addition?.type === "bottle");
  assert.deepEqual(addition.region, region);
  assert.equal(addition.readingId, readingId);
  assert.equal(data.readings?.find((r) => r.id === readingId)?.subjects?.[0]?.name, "North 2018");
});
await test("withdrawal preserves joint readings, deliberate erasure checks the reviewed set and retries R2 without reopening stock", async (t) => {
  let fail = true;
  const { ctx, read, raw, storage } = fixture(t, {
    beforeDelete: () => {
      if (fail) throw new Error("offline");
    },
  });
  const { workflow } = launches();
  const { captureId, evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const [photoId, second] = evidenceIds;
  assert.ok(photoId !== undefined && second !== undefined);
  const { readingId } = await requestReading(ctx, workflow, recognise(evidenceIds));
  await publishReading(ctx, readingId, async () => extraction());
  const pending = await requestReading(ctx, workflow, recognise(evidenceIds));
  const writer = { ...ctx, run: async () => [] };
  const input = browserWrite.parse({
    captureId,
    expectedRevision: "r1",
    requestId: crypto.randomUUID(),
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  });
  const receipt = await writeChange(writer, input);
  await assert.rejects(
    decidePhoto(ctx, { photoId, action: "removeWithReadings", readingIds: [readingId] }),
    { message: "reviewChanged" },
  );
  await loadPhoto(ctx, photoId);
  const reviewed = { photoId, readingIds: [readingId, pending.readingId] };
  await decidePhoto(ctx, { ...reviewed, action: "withdraw" });
  assert.equal(storage.objects.size, 2);
  await assert.rejects(loadPhoto(ctx, photoId));
  assert.equal(
    await publishReading(ctx, pending.readingId, async () => assert.fail("withdrawn")),
    false,
  );
  await assert.rejects(decidePhoto(ctx, { ...reviewed, action: "remove" }), /offline/u);
  assert.equal((await read(["evidence"])).data.evidence?.[0]?.removal, "pending");
  fail = false;
  await expireUploads(ctx, "2000-01-01");
  assert.equal(storage.objects.size, 1);
  await loadPhoto(ctx, second);
  assert.match(JSON.stringify(await read(["readings"])), /Reserve/u);
  await decidePhoto(ctx, { ...reviewed, action: "removeWithReadings" });
  await assert.rejects(reviewReading(ctx, readingId));
  assert.doesNotMatch(JSON.stringify(await read(["readings"])), /Reserve/u);
  assert.doesNotMatch(
    JSON.stringify(raw.prepare("select * from cellar_evidence").all()),
    /Reserve/u,
  );
  assert.equal((await read(["evidence"])).data.evidence?.[0]?.removal, "removed");
  await decidePhoto(ctx, { ...reviewed, photoId: second, action: "remove" });
  assert.equal(storage.objects.size, 0);
  assert.deepEqual(await writeChange(writer, input), receipt);
  await assert.rejects(writeChange(writer, { ...input, requestId: crypto.randomUUID() }), {
    message: "captureClaimed",
  });
});
