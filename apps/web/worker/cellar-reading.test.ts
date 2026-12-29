// oxlint-disable import/max-dependencies -- Follow photo retention through readings, capture review and writer recovery.
import { extractBottleLabelEvidence } from "./bottle-ocr.ts";
import { lookupId } from "../shared/cellar-capture.ts";
import { captureReview } from "./cellar-review.ts";
import { cellarWrite } from "../shared/cellar-change.ts";
import { createdIds } from "./d1-support.ts";
import { writeChange } from "./cellar-writer.ts";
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
import { cleanup, bottleClaim, files, fixture, pngs, skipReading } from "./cellar-media-support.ts";
import {
  decidePhoto,
  removalImpact,
  stagePhotos,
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
const first = { mode: "read", append: false, version: null } as const;
const recognise = (
  captureId: string,
  evidenceIds: string[],
  predecessor: string | null = null,
  version = evidenceIds[0],
) =>
  readingRequest.parse({
    captureId,
    evidenceIds,
    version,
    predecessor,
    requestId: crypto.randomUUID(),
    recogniseLabels: true,
  });

await test("a new reading must name its version and predecessor", () => {
  const input = {
    captureId: crypto.randomUUID(),
    evidenceIds: [crypto.randomUUID()],
    recogniseLabels: true,
    requestId: crypto.randomUUID(),
  };
  assert.equal(readingRequest.safeParse({ ...input, predecessor: null }).success, false);
  assert.equal(readingRequest.safeParse({ ...input, version: crypto.randomUUID() }).success, false);
});
await test("explicit recognition resumes a lost launch and retains immutable ordered readings without stock", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { workflow, started, interrupt } = launches();
  const { evidenceIds, captureId } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.toReversed(),
    null,
    "retain",
    skipReading,
  );
  const input = recognise(captureId, evidenceIds);
  assert.deepEqual((await read(["readings"])).data.readings, []);
  interrupt();
  const reply = await requestReading(ctx, workflow, input);
  assert.deepEqual(await requestReading(ctx, workflow, input), reply);
  assert.deepEqual([...started], [reply.readingId]);
  assert.equal(reply.captureId, captureId);
  await assert.rejects(
    requestReading(ctx, workflow, { ...input, evidenceIds: evidenceIds.toReversed() }),
    {
      message: "retryConflict",
    },
  );
  assert.deepEqual((await read(["readings"])).data.readings, []);
  await retainLookup(ctx, { ...reply, version: input.version, evidenceIds });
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
  assert.equal(snapshot.revision, "change");
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    0,
  );
  const another = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    skipReading,
  );
  await assert.rejects(
    requestReading(ctx, workflow, recognise(captureId, [...evidenceIds, ...another.evidenceIds])),
    { message: "stale" },
  );
  await assert.rejects(requestReading(ctx, workflow, recognise(captureId, [crypto.randomUUID()])), {
    message: "stale",
  });
  await assert.rejects(
    requestReading(ctx, workflow, { ...input, captureId: another.captureId }),
    /retryConflict/u,
  );
});

await test("late readings cannot publish over a newer request, after access loss or after withdrawal", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const old = chosen(await stagePhotos(ctx, lookupId(), files, null, "find", first));
  let next: ReturnType<typeof chosen> | undefined;
  assert.equal(
    await publishReading(ctx, old.readingId, async () => {
      next = chosen(
        await stagePhotos(ctx, crypto.randomUUID(), files, old.captureId, "retain", {
          ...first,
          version: old.version,
        }),
      );
      return extraction();
    }),
    false,
  );
  await assert.rejects(reviewReading(ctx, old.readingId), /unavailable/u);
  assert.ok(next);
  assert.equal(await publishReading(ctx, next.readingId, async () => extraction()), true);
  assert.deepEqual(
    (await read(["readings"])).data.readings?.map((r) => [r.id, r.current, r.ready]),
    [[next.readingId, true, true]],
  );
  const last = chosen(
    await stagePhotos(ctx, crypto.randomUUID(), files, next.captureId, "retain", {
      ...first,
      version: next.version,
    }),
  );
  assert.equal(
    await publishReading(ctx, last.readingId, async () => {
      raw
        .prepare("update cellar_evidence set withdrawn_at=CURRENT_TIMESTAMP where id=?")
        .run(last.version);
      return extraction();
    }),
    false,
  );
  const other = chosen(
    await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), null, "retain", first),
  );
  assert.equal(
    await publishReading(ctx, other.readingId, async () => {
      raw.exec("delete from site_memberships where site_id='personal'");
      return extraction();
    }),
    false,
  );
});

await test("withdrawing one view makes a joint reading historical even without a replacement", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const earlier = chosen(
    await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), null, "retain", first),
  );
  await publishReading(ctx, earlier.readingId, async () => extraction());
  const {
    captureId,
    version: photoId,
    readingId,
  } = chosen(
    await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), earlier.captureId, "retain", {
      ...first,
      append: true,
      version: earlier.version,
    }),
  );
  await publishReading(ctx, readingId, async () => extraction());
  const cite = async (id: string) => writeChange(ctx, bottleClaim(captureId, id));
  // A historical withdrawal left both original and result in place.
  raw.prepare("update cellar_evidence set withdrawn_at=CURRENT_TIMESTAMP where id=?").run(photoId);
  assert.partialDeepStrictEqual(await reviewReading(ctx, readingId), {
    current: false,
    result: { canonical_label_text_lines: ["Producer", "Reserve", "2020"] },
  });
  assert.partialDeepStrictEqual((await read(["readings"])).data.readings, [
    { id: earlier.readingId, current: false, ready: true },
    { id: readingId, current: false, ready: true },
  ]);
  assert.partialDeepStrictEqual(await reviewReading(ctx, earlier.readingId), { current: false });
  await assert.rejects(cite(earlier.readingId), { message: "stale" });
  await assert.rejects(cite(readingId), { message: "stale" });
});

await test("a reading requires its own site's photos from the original capture", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const {
    captureId,
    version: photoId,
    readingId,
  } = chosen(await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", first));
  await publishReading(ctx, readingId, async () => extraction());
  const check = async (current: boolean) => {
    const { data } = await read(["readings"]);
    if (current) {
      assert.equal(data.readings?.[0]?.current, true);
      assert.partialDeepStrictEqual(await reviewReading(ctx, readingId), { current });
    } else {
      assert.deepEqual(data.readings, []);
      await assert.rejects(reviewReading(ctx, readingId), /unavailable/u);
      await assert.rejects(writeChange(ctx, bottleClaim(captureId, readingId)), {
        message: "stale",
      });
    }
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
  const upload = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading);
  let version = upload.evidenceIds[0] ?? null;
  const addition = await writeChange(ctx, bottleClaim(upload.captureId));
  const [id] = createdIds(addition);
  assert.ok(id !== undefined);
  const begin = async () => {
    const next = chosen(
      await stagePhotos(ctx, crypto.randomUUID(), files, upload.captureId, "retain", {
        ...first,
        version,
      }),
    );
    version = next.version;
    assert.equal(await publishReading(ctx, next.readingId, async () => extraction()), true);
    return next.readingId;
  };
  const readingId = await begin();
  const identify = (target: string, source = readingId) =>
    cellarWrite.parse({
      expectedRevision: addition.revision,
      requestId: crypto.randomUUID(),
      captureId: upload.captureId,
      actions: [
        {
          kind: "update",
          type: "bottle",
          ids: [target],
          fields: { expectedBeverageId: null, beverageId: "wine", readingId: source },
        },
      ],
    });
  const request = identify(id);
  const move = cellarWrite.parse({
    expectedRevision: addition.revision,
    requestId: crypto.randomUUID(),
    actions: [{ kind: "update", type: "bottle", ids: ["two"], fields: { locationId: "empty" } }],
  });
  const batch = env.DB.batch.bind(env.DB);
  let next = "";
  let calls = 0;
  t.mock.method(env.DB, "batch", async (statements: D1PreparedStatement[]) => {
    calls += 1;
    // The second batch is the guarded commit following the validation snapshot.
    if (calls === 2) next = await begin();
    return batch(statements);
  });
  await assert.rejects(writeChange(ctx, request), { message: "stale" });
  assert.notEqual(next, "");
  assert.equal(
    raw.prepare("SELECT beverage_id FROM cellar_bottles WHERE id=?").get(id)?.["beverage_id"],
    null,
  );
  await assert.rejects(writeChange(ctx, request), { message: "stale" });
  const moved = await writeChange(ctx, move);
  const result = await writeChange(ctx, {
    ...identify(id, next),
    expectedRevision: moved.revision,
  });
  const snapshot = await read(["operations", "readings"]);
  const change = snapshot.data.operations?.find((h) => h.id === result.revision)?.changes[0];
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
  const a = chosen(await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", first));
  const b = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", skipReading);
  const { readingId } = a;
  const add = async (captureId?: string) => writeChange(ctx, bottleClaim(captureId, readingId));
  await assert.rejects(add(a.captureId), { message: "stale" });
  await publishReading(ctx, readingId, async () => extraction());
  await assert.rejects(add(b.captureId), { message: "stale" });
  await assert.rejects(add(), { message: "invalid" });
  assert.equal(createdIds(await add(a.captureId)).length, 1);
});

function chosen(upload: Awaited<ReturnType<typeof stagePhotos>>) {
  const { version, readingId } = upload.selection;
  assert.ok(readingId !== null);
  return { captureId: upload.captureId, version, evidenceIds: upload.selection.ids, readingId };
}

await test("cleanup winning a lookup prevents Keep and late publication without losing a committed claim", async (t) => {
  let keep: ReturnType<typeof chosen>;
  const { ctx, storage, raw } = fixture(t, {
    async beforeDelete() {
      await assert.rejects(retainLookup(ctx, keep), { message: "stale" });
    },
  });
  keep = chosen(await stagePhotos(ctx, lookupId(), files, null, "find", first));
  const claim = bottleClaim(keep.captureId);
  const saved = await writeChange(ctx, claim);
  assert.equal(
    await publishReading(ctx, keep.readingId, async () => {
      await cleanup(ctx, "2099-01-01");
      return extraction();
    }),
    false,
  );
  assert.equal(storage.objects.size, 0);
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 0);
  assert.deepEqual(await writeChange(ctx, claim), saved);
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId: keep.captureId }), {
    result: {
      operationId: saved.revision,
      bottles: [{ id: createdIds(saved)[0] }],
      evidenceIds: [],
    },
  });
});

await test("a stored unversioned job can still launch and publish its original views", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  raw.exec(
    "update cellar_evidence set details_json=json_remove(details_json,'$.selection','$.keptReading','$.guide','$.origin') where source='photo'",
  );
  const readingId = crypto.randomUUID();
  raw
    .prepare(
      "insert into cellar_evidence(site_id,id,source,capture_id,sequence,ordinal,details_json) values('personal',?,'reading',?,2,0,?)",
    )
    .run(
      readingId,
      captureId,
      JSON.stringify({ ownerId: ctx.scope.userId, evidenceIds: evidenceIds.toReversed() }),
    );
  const { workflow, started } = launches();
  await launchPending(ctx, workflow);
  assert.deepEqual([...started], [readingId]);
  assert.equal(
    await publishReading(ctx, readingId, async (images) => {
      assert.equal(images[0]?.image_url.url, "data:image/png;base64," + pngs[1]);
      return extraction();
    }),
    true,
  );
  assert.partialDeepStrictEqual((await read(["readings"])).data.readings, [
    { id: readingId, current: true, ready: true },
  ]);
  await assert.rejects(requestReading(ctx, workflow, recognise(captureId, evidenceIds)), /stale/u);
  assert.deepEqual([...started], [readingId]);
});

await test("maintenance recovers a committed launch intent with no client retry and stops after acknowledgement", async (t) => {
  const { ctx, raw } = fixture(t);
  const { workflow, started } = launches();
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const input = recognise(captureId, evidenceIds);
  const accepted = await requestReading(
    ctx,
    {
      async createBatch() {
        throw new Error("offline");
      },
    },
    input,
  );
  const stored = raw.prepare("select id from cellar_evidence where source='reading'").get()?.["id"];
  assert.equal(accepted.readingId, stored);
  assert.equal(started.size, 0);
  await launchPending(ctx, workflow);
  assert.deepEqual([...started], [stored]);
  const noLaunch = { createBatch: t.mock.fn(async () => assert.fail("already launched")) };
  await launchPending(ctx, noLaunch);
  assert.equal((await requestReading(ctx, noLaunch, input)).readingId, stored);
  assert.equal(noLaunch.createBatch.mock.callCount(), 0);
});

await test("terminal reader failure is visible without diagnostics and a fresh request reuses the original", async (t) => {
  const { ctx, read, storage } = fixture(t);
  const { workflow, started } = launches();
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const input = recognise(captureId, evidenceIds);
  const { readingId } = await requestReading(ctx, workflow, input);
  await retainLookup(ctx, { captureId, readingId, evidenceIds, version: input.version });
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
  const retry = await requestReading(ctx, workflow, recognise(captureId, evidenceIds, readingId));
  await retainLookup(ctx, { ...retry, evidenceIds, version: input.version });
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
  const upload = chosen(await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", first));
  const region = { image_index: 1, x: 20, y: 10, width: 25, height: 60 };
  const other = { ...region, image_index: 2 };
  const subjects = [
    { name: "North 2018", regions: [region], uncertainties: ["glare"] },
    { name: "South", regions: [other], uncertainties: [] },
  ];
  const { readingId } = upload;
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
    model: "google/gemini-3.5-flash-lite",
    extractorId: "google-gemini-3.5-flash-lite/cellar-v1",
    promptVersion: "cellar-labels-v3",
    schemaVersion: "cellar-v1",
    evidenceIds: upload.evidenceIds,
    result: answer,
  });
  const review = (x: number) =>
    cellarWrite.parse({
      expectedRevision: "change",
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
  await assert.rejects(writeChange(ctx, review(21)), { message: "stale" });
  const creation = await writeChange(ctx, review(20));
  const stock = (x: number) =>
    cellarWrite.parse({
      expectedRevision: creation.revision,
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
  await assert.rejects(writeChange(ctx, stock(21)), { message: "stale" });
  const n = () => raw.prepare("select count(*) n from cellar_bottles").get()?.["n"];
  const initial = n();
  const added = await writeChange(ctx, stock(20));
  const { readingId: replacement } = chosen(
    await stagePhotos(ctx, crypto.randomUUID(), files.toReversed(), upload.captureId, "retain", {
      ...first,
      version: upload.version,
    }),
  );
  await publish(
    replacement,
    subjects.toReversed().map((s) => ({
      ...s,
      regions: s.regions.map((r) => ({ ...r, image_index: 3 - r.image_index })),
    })),
  );
  assert.equal(n(), Number(initial) + 1);
  const { data } = await read(["annotations", "operations", "readings"]);
  const note = data.annotations?.find((r) => r.kind === "note" && r.body.text === "North is 2019");
  assert.ok(note?.kind === "note");
  assert.deepEqual(note.body.evidence, { captureId: upload.captureId, readingId, region });

  const revise = async (expectedRevision: string | null, fields: object) =>
    writeChange(
      ctx,
      cellarWrite.parse({
        expectedRevision,
        requestId: crypto.randomUUID(),
        actions: [{ kind: "update", type: "note", id: note.id, fields }],
      }),
    );
  const edit = await revise(added.revision, { text: "PRIVATE edit", corrects: creation.revision });
  await revise(edit.revision, { withdraw: { reason: "PRIVATE reason", corrects: edit.revision } });
  const {
    data: { operations: history },
  } = await read(["operations"]);
  const events = history?.flatMap((op) => op.changes.filter((c) => c.id === note.id));
  assert.deepEqual(
    events?.map((c) => c.type === "annotation" && c.evidence),
    [note.body.evidence, note.body.evidence, note.body.evidence],
  );
  assert.doesNotMatch(JSON.stringify(history), /North is 2019|PRIVATE/u);
  const addition = data.operations?.at(-1)?.changes.at(-1);
  assert.ok(addition?.type === "bottle");
  assert.deepEqual(addition.region, region);
  assert.equal(addition.readingId, readingId);
  assert.equal(data.readings?.find((r) => r.id === readingId)?.subjects?.[0]?.name, "North 2018");
});
await test("one confirmed removal erases joint results, checks the reviewed set and retries R2 without reopening stock", async (t) => {
  let fail = true;
  const { ctx, read, raw, storage } = fixture(t, {
    beforeDelete: () => {
      if (fail) throw new Error("offline");
    },
  });
  const {
    captureId,
    version: photoId,
    readingId,
  } = chosen(await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), null, "retain", first));
  await publishReading(ctx, readingId, async () => extraction());
  const pending = chosen(
    await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), captureId, "retain", {
      ...first,
      append: true,
      version: photoId,
    }),
  );
  const second = pending.version;
  const input = bottleClaim(captureId);
  const receipt = await writeChange(ctx, input);
  await assert.rejects(
    decidePhoto(ctx, { photoId, action: "removeWithReadings", readingIds: [readingId] }),
    { message: "reviewChanged" },
  );
  await loadPhoto(ctx, photoId);
  const reviewed = { photoId, readingIds: [readingId, pending.readingId] };
  assert.deepEqual(await removalImpact(ctx, photoId), reviewed);
  await assert.rejects(decidePhoto(ctx, { ...reviewed, action: "removeWithReadings" }), /offline/u);
  assert.equal(storage.objects.size, 2);
  await assert.rejects(loadPhoto(ctx, photoId));
  assert.equal(
    await publishReading(ctx, pending.readingId, async () => assert.fail("withdrawn")),
    false,
  );
  assert.equal((await read(["evidence"])).data.evidence?.[0]?.removal, "pending");
  fail = false;
  await cleanup(ctx, "2000-01-01");
  assert.equal(storage.objects.size, 1);
  await loadPhoto(ctx, second);
  assert.doesNotMatch(JSON.stringify(await read(["readings"])), /Reserve/u);
  await decidePhoto(ctx, { ...reviewed, action: "removeWithReadings" });
  await assert.rejects(reviewReading(ctx, readingId));
  assert.doesNotMatch(JSON.stringify(await read(["readings"])), /Reserve/u);
  assert.doesNotMatch(
    JSON.stringify(raw.prepare("select * from cellar_evidence").all()),
    /Reserve/u,
  );
  assert.equal((await read(["evidence"])).data.evidence?.[0]?.removal, "removed");
  await decidePhoto(ctx, {
    readingIds: [pending.readingId],
    photoId: second,
    action: "removeWithReadings",
  });
  assert.equal(storage.objects.size, 0);
  assert.deepEqual(await writeChange(ctx, input), receipt);
  await assert.rejects(writeChange(ctx, { ...input, requestId: crypto.randomUUID() }), {
    message: "captureClaimed",
  });
});

await test("an exact Keep can overtake a running reading and a later temporary edit cannot displace it", async (t) => {
  const { ctx, storage, read, raw } = fixture(t);
  const upload = await stagePhotos(ctx, lookupId(), files.slice(0, 1), null, "find", first);
  const keep = chosen(upload);
  const { captureId, version } = keep;
  const append = { ...first, version, append: true };
  const followup = async () =>
    stagePhotos(ctx, lookupId(), files.slice(1), captureId, "find", append);
  let joint: ReturnType<typeof chosen> | undefined;
  const published = await publishReading(ctx, keep.readingId, async () => {
    await assert.rejects(retainLookup(ctx, { ...keep, readingId: null }), /stale/u);
    await retainLookup(ctx, keep);
    await retainLookup(ctx, keep);
    assert.equal(storage.counts.completed, 1);
    joint = chosen(await followup());
    await assert.rejects(retainLookup(ctx, keep), /stale/u);
    return extraction();
  });
  assert.equal(published, true);
  assert.ok(joint);
  assert.equal(await publishReading(ctx, joint.readingId, async () => extraction()), true);
  const { data, revision } = await read(["evidence", "readings"]);
  assert.equal(revision, "change");
  assert.deepEqual(
    data.evidence?.map((p) => p.id),
    [version],
  );
  assert.deepEqual(
    data.readings?.map((r) => [r.id, r.ready, r.current]),
    [[keep.readingId, true, false]],
  );
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { temporary: true, evidenceIds: joint.evidenceIds, reading: { id: joint.readingId } },
  });
  await cleanup(ctx, "2099-01-01");
  assert.equal(storage.objects.size, 1);
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 2);
  assert.partialDeepStrictEqual(await reviewReading(ctx, keep.readingId), {
    current: false,
    model: "fixture",
  });
  await assert.rejects(reviewReading(ctx, joint.readingId), /unavailable/u);
  await assert.rejects(retainLookup(ctx, keep), /stale/u);
  await assert.rejects(followup(), /stale/u);
  const { result } = await captureReview(ctx, { captureId });
  assert.ok("version" in result && result.version !== undefined && result.version !== version);
  assert.partialDeepStrictEqual(result, {
    temporary: false,
    evidenceIds: [version],
    reading: null,
  });
  const next = await stagePhotos(ctx, lookupId(), files.slice(1), captureId, "find", {
    ...append,
    version: result.version,
  });
  assert.deepEqual(next.selection.ids, [version, ...next.evidenceIds]);
});

await test("retaking one temporary angle preserves the other positions and keeps only the chosen reading", async (t) => {
  const { ctx, storage, read, raw } = fixture(t);
  const prior = chosen(await stagePhotos(ctx, lookupId(), files, null, "find", first));
  await publishReading(ctx, prior.readingId, async () => extraction());
  const { captureId, version } = prior;
  const replace = { ...first, version, replaceId: prior.evidenceIds[1] };
  const requestId = lookupId();
  const retake = async () =>
    stagePhotos(ctx, requestId, files.slice(1), captureId, "find", replace);
  const current = chosen(await retake());
  assert.deepEqual(current.evidenceIds, [version, current.version]);
  for (const invalid of [
    prior,
    { ...current, readingId: prior.readingId },
    { ...current, evidenceIds: current.evidenceIds.toReversed() },
  ])
    await assert.rejects(retainLookup(ctx, invalid), /stale/u);
  assert.deepEqual((await read(["evidence", "readings"])).data, { evidence: [], readings: [] });
  await retainLookup(ctx, current);
  assert.deepEqual(chosen(await retake()), current);
  assert.equal(storage.counts.completed, 3);
  const { workflow, started } = launches();
  await launchPending(ctx, workflow);
  assert.deepEqual([...started], [current.readingId]);
  await cleanup(ctx, "2099-01-01");
  assert.equal(storage.objects.size, 2);
  assert.equal(await publishReading(ctx, current.readingId, async () => extraction()), true);
  const { data } = await read(["evidence", "readings"]);
  assert.deepEqual(
    data.evidence?.map((p) => p.id),
    current.evidenceIds,
  );
  assert.equal(data.evidence?.[0]?.selection, undefined);
  assert.deepEqual(data.evidence?.[1]?.selection?.ids, current.evidenceIds);
  assert.deepEqual(
    data.readings?.map((r) => r.id),
    [current.readingId],
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where id=?").get(prior.readingId)?.["n"],
    0,
  );
});

await test("only newly published photos extend temporary lifetime, including during a lost reply", async (t) => {
  const { ctx, raw, storage } = fixture(t);
  const front = chosen(await stagePhotos(ctx, lookupId(), files.slice(0, 1), null, "find", first));
  const { captureId, version } = front;
  raw.exec(
    "update cellar_evidence set recorded_at='2000-01-01', ready_at='2000-01-01' where source='lookup'",
  );
  const requestId = lookupId();
  const append = async () =>
    stagePhotos(ctx, requestId, files.slice(1), captureId, "find", {
      ...first,
      version,
      append: true,
    });
  const next = chosen(await append());
  await cleanup(ctx, "2001-01-01");
  assert.equal(storage.objects.size, 2);
  raw.exec(
    "update cellar_evidence set recorded_at='2002-01-01',ready_at='2002-01-01' where source='lookup' and ready_at>'2001-01-01'",
  );
  assert.deepEqual(chosen(await append()), next);
  await captureReview(ctx, { captureId });
  await publishReading(ctx, next.readingId, async () => extraction());
  await cleanup(ctx, "2003-01-01");
  assert.equal(storage.objects.size, 0);
  assert.equal(raw.prepare("select count(*) n from cellar_evidence").get()?.["n"], 0);
});

await test("a confirmed reservation can acknowledge its reading without a second lookup", async (t) => {
  const { ctx, env, raw } = fixture(t);
  const { workflow, started } = launches();
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const request = recognise(captureId, evidenceIds);
  const prepare = env.DB.prepare.bind(env.DB);
  const offline = t.mock.method(env.DB, "prepare", (query: string) => {
    if (raw.prepare("select 1 from cellar_evidence where source='reading'").get())
      throw new Error("Offline after the commit");
    return prepare(query);
  });
  const accepted = await requestReading(ctx, workflow, request);
  offline.mock.restore();
  assert.equal(started.size, 0);
  await launchPending(ctx, workflow);
  assert.deepEqual(await requestReading(ctx, workflow, request), accepted);
  assert.deepEqual([...started], [accepted.readingId]);
});

await test("a joined request stays with the accepted attempt across failure and replacement", async (t) => {
  const { ctx, raw } = fixture(t);
  const { workflow, started } = launches();
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const original = recognise(captureId, evidenceIds);
  const submit = async (request: typeof original) => requestReading(ctx, workflow, request);
  const accepted = await submit(original);
  const joined = recognise(captureId, evidenceIds);
  const resumed = recognise(captureId, evidenceIds, accepted.readingId);
  assert.deepEqual(await submit(joined), accepted);
  assert.deepEqual(await submit(resumed), accepted);
  await failReading(ctx, accepted.readingId);
  // This request named the then pending reading. Losing its reply must
  // never turn the same request into authority for another provider call.
  assert.deepEqual(await submit(resumed), accepted);
  assert.deepEqual([...started], [accepted.readingId]);
  const retry = await submit({ ...resumed, requestId: crypto.randomUUID() });
  assert.equal(await publishReading(ctx, retry.readingId, async () => extraction()), true);
  for (const request of [joined, resumed, original])
    assert.deepEqual(await submit(request), accepted);
  await assert.rejects(submit({ ...joined, predecessor: accepted.readingId }), /retryConflict/u);
  await assert.rejects(
    submit({ ...joined, evidenceIds: evidenceIds.toReversed() }),
    /retryConflict/u,
  );
  assert.deepEqual([...started], [accepted.readingId, retry.readingId]);
  await retainLookup(ctx, { ...retry, version: original.version, evidenceIds });
  await cleanup(ctx, "2099-01-01");
  assert.equal(raw.prepare("select count(*) n from cellar_reading_joins").get()?.["n"], 0);
  for (const expired of [original, joined, resumed])
    await assert.rejects(submit(expired), /stale/u);
  assert.equal((await reviewReading(ctx, retry.readingId)).current, true);
});

await test("a joined request cannot be claimed for a new upload or replayed after photo removal", async (t) => {
  const { ctx, storage } = fixture(t);
  const { workflow, started } = launches();
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const original = recognise(captureId, evidenceIds);
  const joined = recognise(captureId, evidenceIds);
  const accepted = await requestReading(ctx, workflow, original);
  assert.deepEqual(await requestReading(ctx, workflow, joined), accepted);
  await assert.rejects(
    stagePhotos(ctx, joined.requestId, files, null, "retain", skipReading),
    /retryConflict/u,
  );
  assert.equal(storage.counts.completed, files.length);
  const [photoId] = evidenceIds;
  assert.ok(photoId !== undefined);
  await decidePhoto(ctx, {
    photoId,
    action: "removeWithReadings",
    readingIds: [accepted.readingId],
  });
  for (const request of [original, joined])
    await assert.rejects(requestReading(ctx, workflow, request), /unavailable/u);
  assert.deepEqual([...started], [accepted.readingId]);
});

await test("recognition reuses pending and ready attempts, only a failed attempt can be retried", async (t) => {
  const { ctx, read, raw } = fixture(t);
  const { workflow, started } = launches();
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const version = evidenceIds[0];
  assert.ok(version !== undefined);
  const request = async (predecessor: string | null) =>
    requestReading(ctx, workflow, recognise(captureId, evidenceIds, predecessor, version));
  const pending = await request(null);
  assert.deepEqual(await request(null), pending);
  assert.deepEqual(await request(pending.readingId), pending);
  await failReading(ctx, pending.readingId);
  await assert.rejects(request(null), /stale/u);
  const ready = await request(pending.readingId);
  assert.equal(await publishReading(ctx, ready.readingId, async () => extraction()), true);
  assert.deepEqual(await request(ready.readingId), ready);
  assert.deepEqual([...started], [pending.readingId, ready.readingId]);
  assert.deepEqual((await read(["readings"])).data.readings, []);
  await assert.rejects(retainLookup(ctx, { ...pending, version, evidenceIds }), /stale/u);
  await retainLookup(ctx, { ...ready, version, evidenceIds });
  await cleanup(ctx, "2099-01-01");
  assert.deepEqual(
    (await read(["readings"])).data.readings?.map((r) => r.id),
    [ready.readingId],
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    1,
  );
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { temporary: false, reading: { id: ready.readingId } },
  });
});

await test("expiry of a retry never revives a superseded failed reading", async (t) => {
  const { ctx, read } = fixture(t);
  const initial = chosen(await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", first));
  const { captureId, version, evidenceIds } = initial;
  await failReading(ctx, initial.readingId);
  const { workflow } = launches();
  const next = await requestReading(
    ctx,
    workflow,
    recognise(captureId, evidenceIds, initial.readingId, version),
  );
  assert.equal(await publishReading(ctx, next.readingId, async () => extraction()), true);
  await cleanup(ctx, "2099-01-01");
  await assert.rejects(retainLookup(ctx, initial), /stale/u);
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { temporary: false, reading: null },
  });
  assert.deepEqual(
    (await read(["readings"])).data.readings?.map((r) => [r.id, r.current]),
    [[initial.readingId, false]],
  );
});

await test("keeping an extra angle of a pre-upgrade lookup never keeps its old machine result", async (t) => {
  const { ctx, read, raw } = fixture(t);
  const old = chosen(await stagePhotos(ctx, lookupId(), files.slice(0, 1), null, "find", first));
  await publishReading(ctx, old.readingId, async () => extraction());
  raw.exec("update cellar_evidence set details_json=json_remove(details_json,'$.temporary')");
  const current = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(1),
    old.captureId,
    "retain",
    {
      mode: "skip",
      version: old.version,
      append: true,
    },
  );
  const data = (await read(["readings", "evidence"])).data;
  assert.deepEqual(data.readings, []);
  assert.equal(data.evidence?.[0]?.selection, undefined);
  assert.deepEqual(data.evidence?.[1]?.selection, {
    ids: current.selection.ids,
    origin: "browser",
    readingId: null,
  });
  await cleanup(ctx, "2099-01-01");
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    0,
  );
});

await test("a new reading of old kept photos gets a day from the first request and a retry cannot extend it", async (t) => {
  const { ctx, raw, storage } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const version = evidenceIds[0];
  assert.ok(version !== undefined);
  raw.exec(
    "update cellar_evidence set recorded_at='2000-01-01',ready_at='2000-01-01' where source='photo'",
  );
  const { workflow } = launches();
  const request = async (predecessor: string | null) =>
    requestReading(ctx, workflow, recognise(captureId, evidenceIds, predecessor, version));
  const initial = await request(null);
  await cleanup(ctx, "2001-01-01");
  assert.partialDeepStrictEqual(await reviewReading(ctx, initial.readingId), {
    current: true,
    failed: false,
  });
  await failReading(ctx, initial.readingId);
  // Move the first request into the past. The retry and its result are new.
  raw.exec(
    "update cellar_evidence set recorded_at='2002-01-01',details_json=json_set(details_json,'$.temporarySince','2002-01-01') where source='reading'",
  );
  const retry = await request(initial.readingId);
  assert.equal(await publishReading(ctx, retry.readingId, async () => extraction()), true);
  await cleanup(ctx, "2002-01-01");
  assert.partialDeepStrictEqual(await reviewReading(ctx, retry.readingId), {
    current: true,
    model: "fixture",
  });
  await cleanup(ctx, "2002-01-02");
  await assert.rejects(reviewReading(ctx, retry.readingId), /unavailable/u);
  assert.equal(storage.objects.size, 2);
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    0,
  );
});

await test("expired recognition of kept photos cannot be restarted by replaying either client's old request", async (t) => {
  const { ctx, raw, storage } = fixture(t);
  const uploadId = crypto.randomUUID();
  const uploaded = await stagePhotos(ctx, uploadId, files, null, "retain", skipReading);
  const {
    captureId,
    evidenceIds,
    selection: { version },
  } = uploaded;
  const original = recognise(captureId, evidenceIds, null, version);
  const joined = { ...original, requestId: crypto.randomUUID() };
  const { workflow, started } = launches();
  const accepted = await requestReading(ctx, workflow, original);
  assert.deepEqual(await requestReading(ctx, workflow, joined), accepted);
  assert.equal(await publishReading(ctx, accepted.readingId, async () => extraction()), true);
  await cleanup(ctx, "2099-01-01");
  for (const stale of [original, joined]) {
    await assert.rejects(requestReading(ctx, workflow, stale), /stale/u);
  }
  assert.deepEqual([...started], [accepted.readingId]);
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    0,
  );
  const { result } = await captureReview(ctx, { captureId });
  assert.partialDeepStrictEqual(result, { evidenceIds, temporary: false, reading: null });
  assert.ok("version" in result && result.version !== undefined && result.version !== version);
  assert.deepEqual((await captureReview(ctx, { uploadId })).result, {
    status: "published",
    ...uploaded,
  });
  const fresh = recognise(captureId, evidenceIds, null, result.version);
  const second = await requestReading(ctx, workflow, fresh);
  assert.deepEqual([...started], [accepted.readingId, second.readingId]);
  assert.equal(storage.counts.completed, evidenceIds.length);
});

await test("a temporary back cannot extend a standalone reading of a kept front", async (t) => {
  const { ctx, raw, storage } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    skipReading,
  );
  const version = evidenceIds[0];
  assert.ok(version !== undefined);
  raw.exec(
    "update cellar_evidence set recorded_at='2000-01-01',ready_at='2000-01-01' where source='photo'",
  );
  const request = recognise(captureId, evidenceIds, null, version);
  const { workflow } = launches();
  const single = await requestReading(ctx, workflow, request);
  assert.equal(await publishReading(ctx, single.readingId, async () => extraction()), true);
  raw.exec(
    "update cellar_evidence set recorded_at='2001-01-01',details_json=json_set(details_json,'$.temporarySince','2001-01-01') where source='reading'",
  );
  const joint = chosen(
    await stagePhotos(ctx, lookupId(), files.slice(1), captureId, "find", {
      ...first,
      append: true,
      version,
    }),
  );
  await cleanup(ctx, "2002-01-01");
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where id=?").get(single.readingId)?.["n"],
    0,
  );
  await assert.rejects(requestReading(ctx, workflow, request), /stale/u);
  assert.equal(storage.objects.size, 2);
  assert.equal(await publishReading(ctx, joint.readingId, async () => extraction()), true);
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: {
      temporary: true,
      version: joint.version,
      reading: { id: joint.readingId, status: "ready" },
    },
  });
});

await test("a size accepted before identification depends on its reading until deliberately edited", async (t) => {
  const { ctx, raw, read } = fixture(t);
  for (const retake of [true, false]) {
    const { captureId, selection } = await stagePhotos(
      ctx,
      crypto.randomUUID(),
      files.slice(0, 1),
      null,
      "retain",
      first,
    );
    const { readingId, version } = selection;
    assert.ok(readingId !== null);
    const data = extraction();
    data.result.fields.bottleVolumeMl.value = "750";
    assert.ok(await publishReading(ctx, readingId, async () => data));
    const expectedRevision = (await read([])).revision;
    const save = (dependent: boolean) =>
      cellarWrite.parse({
        requestId: crypto.randomUUID(),
        captureId,
        expectedRevision,
        actions: [
          {
            kind: "create",
            type: "bottle",
            selectionVersion: dependent ? version : undefined,
            fields: {
              beverageId: null,
              netContent: { value: 750, unitCode: "MLT" },
              readingId: dependent ? readingId : undefined,
            },
          },
        ],
      });
    if (retake) {
      await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), captureId, "retain", {
        ...skipReading,
        version,
      });
      await assert.rejects(writeChange(ctx, save(true)), /stale/u);
      assert.equal((await read([])).revision, expectedRevision);
    }
    const result = await writeChange(ctx, save(!retake));
    const [id] = createdIds(result);
    assert.ok(id !== undefined);
    assert.partialDeepStrictEqual(raw.prepare("select * from cellar_bottles where id=?").get(id), {
      volume_ml: 750,
      beverage_id: null,
    });
    assert.equal(
      raw
        .prepare(
          "select effects_json->>'$[0].readingId' as source from cellar_operations where id=?",
        )
        .get(result.revision)?.["source"],
      retake ? null : readingId,
    );
  }
});

await test("an ineffective identity edit cannot hide an invalid evidence dependency in a mixed save", async (t) => {
  const { ctx, read } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  for (const cite of [true, false]) {
    const input = cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "change",
      captureId,
      actions: [
        { kind: "create", type: "bottle", fields: {} },
        {
          kind: "update",
          type: "bottle",
          ids: ["one"],
          selectionVersion: cite ? undefined : selection.version,
          fields: {
            expectedBeverageId: "wine",
            beverageId: "wine",
            readingId: cite ? crypto.randomUUID() : undefined,
          },
        },
      ],
    });
    await assert.rejects(writeChange(ctx, input), /invalid/u);
    assert.equal((await read([])).revision, "change");
  }
});
