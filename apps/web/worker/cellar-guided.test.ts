// oxlint-disable import/max-dependencies -- Cross-client trial covers media, catalogue, review and stock.
import { captureReview } from "./cellar-review.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { fixture, files } from "./cellar-media-support.ts";
import { decidePhoto, stagePhotos } from "./cellar-media.ts";
import {
  submitDraft,
  fresh,
  group,
  snapshot,
  reopen,
  resumed,
  manualSelection,
} from "../src/cellar-intake.ts";
import { writeChange } from "./cellar-writer.ts";
import { guidance } from "../shared/cellar-match.ts";

await test("two owner-entered releases guide the next front without seeding an ideal catalogue", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const draft = fresh();
  Object.assign(draft, await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1)));
  draft.groups = ["2020", "2021"].map((vintage) => ({
    ...group(),
    bottles: [{ quantity: "3", size: "", selected: [] }],
    beverage: "new",
    name: "Farm Red",
    vintage,
  }));
  const workspace = snapshot.parse({
    scope: "test",
    ...(await read([
      "bottles",
      "locations",
      "beverages",
      "annotations",
      "assessments",
      "evidence",
      "readings",
    ])),
  });
  const writer = { ...ctx, run: async () => assert.fail() };
  const request = submitDraft(draft, workspace, false);
  const ack = await writeChange(writer, request);
  assert.deepEqual(await writeChange(writer, request), ack);
  assert.equal(ack.created.filter((c) => c.type === "bottle").length, 6);
  assert.deepEqual(
    raw
      .prepare(
        "select json_extract(v.details_json,'$.vintage') year,count(*) n from cellar_beverages v join cellar_bottles b on b.beverage_id=v.id where v.name='Farm Red' group by year order by year",
      )
      .all()
      .map((r) => ({ ...r })),
    [
      { year: 2020, n: 3 },
      { year: 2021, n: 3 },
    ],
  );
  const { data } = await read(["beverages"]);
  const front = { name: "Farm Red", regions: [{ image_index: 1 }], uncertainties: [] };
  const label = {
    warnings: [],
    raw_text_by_image: [{ image_index: 1, text: front.name, notes: [] }],
  };
  const decision = guidance(front, label, data.beverages ?? []);
  assert.equal(decision.field, "vintage");
  assert.deepEqual(decision.options.map((o) => o.value).toSorted(), ["2020", "2021"]);
  assert.equal(decision.repeat, undefined);
});

import { launchPending, publishReading, reviewReading, requestReading } from "./cellar-reading.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import { lookupId } from "../shared/cellar-capture.ts";
import { expireUploads } from "./cellar-media.ts";

const first = { mode: "read", append: false, version: null } as const;
await test("a catalogue limit cannot turn a repeat into a claim that the release is absent", async (t) => {
  const { ctx, raw } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    first,
  );
  const id = selection?.readingId;
  assert.ok(id !== null && id !== undefined);
  const name = "Producer Reserve 2020";
  const region = { image_index: 1, x: 0, y: 0, width: 90, height: 90 };
  await publishReading(ctx, id, async () => ({
    model: "fixture",
    extractorId: "test",
    result: {
      ...labelExtractionFixture(),
      raw_text_by_image: [{ image_index: 1, text: name, notes: [] }],
      subjects: [{ name, regions: [region], uncertainties: [] }],
    },
  }));
  raw
    .prepare(
      "insert into cellar_beverages(site_id,id,name,details_json) values('personal','a',?,?)",
    )
    .run("Producer Reserve", JSON.stringify({ vintage: 2020 }));
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { reading: { choices: [{ repeat: "a" }] } },
  });
  raw.exec(`with recursive seq(n) as (values(1) union all select n+1 from seq where n<4095)
    insert into cellar_beverages(site_id,id,name) select 'personal','b'||n,'Estate '||n from seq`);
  const { result } = await captureReview(ctx, { captureId });
  assert.ok("reading" in result && result.reading && "choices" in result.reading);
  assert.equal(result.reading?.catalogueComplete, false);
  assert.equal(result.reading?.choices?.[0]?.name, name);
  assert.equal(result.reading?.choices?.[0]?.repeat, undefined);
  // A settled choice needs no catalogue scan, even on the oversized fixture.
  await writeChange(
    { ...ctx, run: async () => assert.fail() },
    {
      requestId: crypto.randomUUID(),
      expectedRevision: "r1",
      intake: {
        captureId,
        saveForLater: true,
        proposal: {
          intent: "add",
          locationId: null,
          groups: [{ beverage: "a", bottles: [{ quantity: 6 }] }],
        },
      },
    },
  );
  const settled = (await captureReview(ctx, { captureId })).result;
  assert.ok("reading" in settled && settled.reading && "choices" in settled.reading);
  assert.equal(settled.reading.catalogueComplete, undefined);
  assert.equal(settled.reading.choices?.[0]?.name, name);
});

await test("publish once, read selected views together and never dispatch after a keep-only retake", async (t) => {
  const { ctx, read } = fixture(t);
  const key = crypto.randomUUID();
  const a = await stagePhotos(ctx, key, files.slice(0, 1), null, "retain", first);
  assert.deepEqual(await stagePhotos(ctx, key, files.slice(0, 1), null, "retain", first), a);
  const id = a.selection?.readingId;
  assert.ok(id !== null && id !== undefined);
  const counts: number[] = [];
  const reader = async (images: unknown[]) => {
    counts.push(images.length);
    return {
      model: "fixture",
      extractorId: "test",
      result: {
        ...labelExtractionFixture(),
        raw_text_by_image: images.map((_, i) => ({
          image_index: i + 1,
          text: "Producer Reserve 2020",
          notes: [],
        })),
        subjects: [
          {
            name: "Producer Reserve 2020",
            regions: [{ image_index: 1, x: 1, y: 1, width: 90, height: 90 }],
            uncertainties: [],
          },
        ],
      },
    };
  };
  assert.ok(await publishReading(ctx, id, reader));
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId: a.captureId }), {
    result: { reading: { id, status: "ready" } },
  });
  const angle = { mode: "read", append: true, version: a.evidenceIds[0] ?? null } as const;
  const b = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(1),
    a.captureId,
    "retain",
    angle,
  );
  assert.deepEqual(b.selection?.ids, [...a.evidenceIds, ...b.evidenceIds]);
  await assert.rejects(
    stagePhotos(ctx, crypto.randomUUID(), files.slice(1), a.captureId, "retain", angle),
    /stale/u,
  );
  const second = b.selection?.readingId;
  assert.ok(second !== null && second !== undefined);
  assert.ok(await publishReading(ctx, second, reader));
  assert.deepEqual(counts, [1, 2]);
  assert.partialDeepStrictEqual(await reviewReading(ctx, id), { current: false });
  const workflow = { createBatch: async () => assert.fail("obsolete attempt launched") };
  await assert.rejects(
    requestReading(ctx, workflow, {
      requestId: crypto.randomUUID(),
      recogniseLabels: true,
      evidenceIds: b.evidenceIds,
    }),
    /stale/u,
  );
  const c = await stagePhotos(ctx, crypto.randomUUID(), files, a.captureId, "retain", {
    ...first,
    version: b.evidenceIds[0] ?? null,
  });
  const pending = c.selection?.readingId;
  assert.ok(pending !== null && pending !== undefined);
  await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), a.captureId, "retain", {
    ...first,
    mode: "keep",
    version: c.evidenceIds[0] ?? null,
  });
  await launchPending(ctx, workflow);
  assert.equal(await publishReading(ctx, pending, reader), false);
  assert.deepEqual(counts, [1, 2]);
  assert.equal(
    (await read(["readings"])).data.readings?.some((r) => r.current),
    false,
  );
});
await test("temporary replay cannot recreate a lookup after cleanup", async (t) => {
  const { ctx, storage } = fixture(t);
  const time = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: time });
  const key = lookupId();
  await stagePhotos(ctx, key, files, null, "find", first);
  await expireUploads(ctx, "2099-01-01");
  t.mock.timers.tick(86400000);
  await assert.rejects(stagePhotos(ctx, key, files, null, "find", first), /unavailable/u);
  assert.equal(storage.objects.size, 0);
});

import { checkpoint } from "./cellar-intake.ts";
import { previewChange } from "./cellar-writer.ts";
import { guidedWrite } from "../shared/cellar-change.ts";

await test("deferral costs no stock action and Codex instructions always bind a preview", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail(), client: "mcp" } as const;
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const request = guidedWrite.parse({
    expectedRevision: "r1",
    requestId: crypto.randomUUID(),
    intake: {
      captureId,
      saveForLater: true,
      proposal: {
        intent: "add",
        locationId: null,
        groups: [
          { bottles: [{ quantity: 31 }], beverage: { name: "Red", details: { vintage: 2019 } } },
        ],
      },
      instruction: "Check the year",
    },
  });
  await assert.rejects(writeChange(writer, request), /reviewRequired/u);
  const preview = await previewChange(writer, request);
  const saved = await writeChange(writer, {
    ...request,
    expectedEffects: preview.result.effectsKey,
  });
  assert.equal(raw.prepare("select count(*) n from cellar_bottles").get()?.["n"], 7);
  const review = await checkpoint(ctx, captureId, false);
  assert.deepEqual(review?.proposal, request.intake.proposal);
  const add = guidedWrite.parse({
    expectedRevision: saved.revision,
    requestId: crypto.randomUUID(),
    intake: { captureId, baseReviewId: review?.id, proposal: review?.proposal },
  });
  const changes = await previewChange(writer, add);
  assert.ok(JSON.stringify(changes).length < 8192);
  const ack = await writeChange(writer, add);
  assert.equal(ack.created.length, 32);
  assert.equal(await checkpoint(ctx, captureId, true), null);
  assert.deepEqual(await writeChange(writer, add), ack);
  await assert.rejects(
    writeChange(writer, { ...add, requestId: crypto.randomUUID() }),
    /captureClaimed/u,
  );
});

import { authorise, transferApproved } from "./cellar-upload.ts";
import { prepareUpload } from "../scripts/cellar-upload.ts";
import { receipt } from "./cellar-review.ts";
await test("approval is opt-in, exact, scoped, expiring and single use with independent receipt recovery", async (t) => {
  const { ctx, raw } = fixture(t);
  const access = {
    ...ctx,
    enabled: true,
    origin: "https://booze.chikachow.org",
    client: "test",
    workflow: undefined,
  };
  const options = { purpose: "retain", plan: { ...first, mode: "keep" }, captureId: null } as const;
  const { prepare, send } = await prepareUpload(options, files);
  const { requestId } = prepare;
  await assert.rejects(authorise({ ...access, enabled: false }, { prepare }), /unavailable/u);
  const grant = await authorise(access, { prepare });
  assert.deepEqual(await authorise(access, { prepare }), grant);
  await assert.rejects(authorise({ ...access, client: "another" }, { prepare }), /retryConflict/u);
  await assert.rejects(
    authorise(access, { prepare: { ...prepare, files: prepare.files.toReversed() } }),
    /retryConflict/u,
  );
  assert.deepEqual(await receipt(ctx, requestId), { status: "pending" });
  const transfer = async (request: Request, clients = ["test"]) =>
    transferApproved(access, request, clients);
  const response = await send(grant, async (url, init) => {
    assert.equal(init?.redirect, "error");
    await assert.rejects(transfer(new Request("https://other.invalid", init)), /unavailable/u);
    await assert.rejects(transfer(new Request(url, init), ["other"]), /unavailable/u);
    const wrong = new Request(url, init);
    wrong.headers.set("x-cellar-proof", "0".repeat(64));
    await assert.rejects(transfer(wrong), /unavailable/u);
    const body = new FormData();
    for (const f of files.toReversed()) body.append("files", f);
    await assert.rejects(transfer(new Request(url, { ...init, body })), /retryConflict/u);
    assert.deepEqual(await receipt(ctx, requestId), { status: "pending" });
    const result = await transfer(new Request(url, init));
    await assert.rejects(transfer(new Request(url, init)), /unavailable/u);
    return Response.json(result);
  });
  assert.equal(response.selection?.origin, "codex");
  assert.deepEqual(await receipt(ctx, requestId), { status: "published", ...response });
  assert.equal(
    raw
      .prepare(
        "select count(*) n from cellar_evidence where source='reading' or json_type(details_json,'$.grant') is not null",
      )
      .get()?.["n"],
    0,
  );
  const expired = await prepareUpload(options, files);
  const old = await authorise(access, { prepare: expired.prepare });
  raw.exec(
    "update cellar_evidence set details_json=json_set(details_json,'$.grant.expires',0) where ready_at is null and ordinal=0",
  );
  await assert.rejects(
    expired.send(old, async (url, init) =>
      Response.json(await transferApproved(access, new Request(url, init), ["test"])),
    ),
    /unavailable/u,
  );
  await assert.rejects(authorise(access, { prepare: expired.prepare }), /retryConflict/u);
  const renewed = await prepareUpload({ ...options, requestId: expired.prepare.requestId }, files);
  await authorise(access, { prepare: renewed.prepare });
});

await test("one saved Identify resolves five of six, replacing the review cannot revive a completed target", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = { ...ctx, client: "mcp", run: async () => assert.fail() } as const;
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", {
    ...first,
    mode: "keep",
  });
  const add = guidedWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    intake: {
      captureId,
      proposal: {
        intent: "add",
        locationId: null,
        groups: [{ bottles: [{ quantity: 6 }], beverage: null }],
      },
    },
  });
  const ack = await writeChange(writer, add);
  const ids = ack.created.map((c) => c.id);
  const identify = (
    selection: string[],
    revision: string,
    baseReviewId?: string,
    saveForLater?: true,
    baseProgress?: number,
  ) =>
    guidedWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      intake: {
        captureId,
        baseReviewId,
        baseProgress,
        saveForLater,
        proposal: {
          intent: "identify",
          groups: [{ beverage: "wine", bottles: [{ bottleIds: selection }] }],
        },
      },
    });
  const saved = await writeChange(writer, identify(ids, ack.revision, undefined, true));
  const base = await checkpoint(ctx, captureId, true);
  assert.ok(base);
  const changed = await writeChange(writer, identify(ids, saved.revision, base.id, true));
  const updated = await checkpoint(ctx, captureId, true);
  assert.ok(updated);
  assert.notEqual(base.id, updated.id);
  const five = await writeChange(writer, identify(ids.slice(0, 5), changed.revision, updated.id));
  assert.equal(five.changed, 5);
  const remaining = await checkpoint(ctx, captureId, true);
  assert.deepEqual(remaining?.proposal.groups, [
    { beverage: "wine", bottles: [{ bottleIds: ids.slice(5) }] },
  ]);
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    1,
  );
  const last = await writeChange(
    writer,
    identify(ids.slice(5), five.revision, updated.id, undefined, remaining?.progress),
  );
  assert.equal(await checkpoint(ctx, captureId, true), null);
  await writeChange(writer, {
    requestId: crypto.randomUUID(),
    expectedRevision: last.revision,
    actions: [{ type: "bottle", kind: "update", id: ids[5] ?? "", fields: { beverageId: null } }],
  });
  assert.equal(await checkpoint(ctx, captureId, true), null);
  assert.deepEqual(await writeChange(writer, add), ack);
});

await test("a lost dispatch recovers once; a later reading invalidates citations but leaves the count usable", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail() };
  const upload = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    first,
  );
  const { captureId, evidenceIds } = upload;
  const id = upload.selection?.readingId;
  assert.ok(id !== undefined && id !== null);
  const launched: string[] = [];
  const workflow = {
    createBatch: async ({ instances }: { instances: { id: string }[] }) => {
      launched.push(...instances.map((r) => r.id));
      return { created: instances, errors: [] };
    },
  };
  await launchPending(ctx, workflow);
  await launchPending(ctx, workflow);
  assert.deepEqual(launched, [id]);
  const region = { image_index: 1, x: 0, y: 1, width: 60, height: 70 };
  const result = {
    ...labelExtractionFixture(),
    raw_text_by_image: [{ image_index: 1, text: "Producer Reserve 2020", notes: [] }],
    subjects: [{ name: "Producer Reserve 2020", regions: [region], uncertainties: [] }],
  };
  const wait = captureReview(ctx, { captureId, waitFor: id });
  await publishReading(ctx, id, async () => ({ result, model: "fixture", extractorId: "test" }));
  assert.partialDeepStrictEqual(await wait, { result: { reading: { status: "ready", id } } });
  const cited = guidedWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    intake: {
      captureId,
      proposal: {
        intent: "add",
        locationId: null,
        groups: [
          { beverage: "wine", bottles: [{ quantity: 6, source: { readingId: id, region } }] },
        ],
      },
    },
  });
  const preview = await previewChange(writer, cited);
  await requestReading(ctx, workflow, {
    requestId: crypto.randomUUID(),
    recogniseLabels: true,
    evidenceIds,
    predecessor: id,
    version: evidenceIds[0],
  });
  await assert.rejects(
    writeChange(writer, { ...cited, expectedEffects: preview.result.effectsKey }),
    /unavailable/u,
  );
  await assert.rejects(
    writeChange(writer, { ...cited, intake: { ...cited.intake, saveForLater: true } }),
    /unavailable/u,
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    0,
  );
  const count = guidedWrite.parse({
    ...cited,
    requestId: crypto.randomUUID(),
    intake: {
      captureId,
      proposal: {
        intent: "add",
        locationId: null,
        groups: [{ bottles: [{ quantity: 6 }], beverage: null }],
      },
    },
  });
  assert.equal((await writeChange(writer, count)).created.length, 6);
});

await test("different sizes share only an explicit release, and a saved proposal leaves all 32 actions available", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail() };
  let revision = "r1";
  for (const deferred of [false, true]) {
    const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", {
      ...first,
      mode: "keep",
    });
    const proposal = {
      intent: "add",
      locationId: null,
      groups: deferred
        ? [{ beverage: "wine", bottles: [{ quantity: 32 }] }]
        : [
            {
              beverage: { name: "Domaine", details: { vintage: "NV" } },
              bottles: [
                { quantity: 15, volumeMl: 375 },
                { quantity: 16, volumeMl: 750 },
              ],
            },
          ],
    };
    const request = (expectedRevision: string, later: boolean, baseReviewId?: string) =>
      guidedWrite.parse({
        requestId: crypto.randomUUID(),
        expectedRevision,
        intake: { captureId, saveForLater: later || undefined, baseReviewId, proposal },
      });
    const invalid = request(revision, false);
    invalid.intake.proposal = {
      intent: "add",
      locationId: null,
      groups: [{ bottles: [{ quantity: 1 }] }],
    };
    await assert.rejects(writeChange(writer, invalid), /invalid/u);
    if (deferred) revision = (await writeChange(writer, request(revision, true))).revision;
    const add = request(revision, false, (await checkpoint(ctx, captureId, false))?.id);
    const preview = await previewChange(writer, add);
    assert.ok(JSON.stringify(preview).length <= 8192);
    const ack = await writeChange(writer, { ...add, expectedEffects: preview.result.effectsKey });
    assert.equal(ack.created.length, 32);
    revision = ack.revision;
  }
  const sizes = raw
    .prepare(
      "select b.volume_ml size,count(*) n,count(distinct v.id) releases from cellar_bottles b join cellar_beverages v on b.beverage_id=v.id where v.name='Domaine' group by b.volume_ml order by size",
    )
    .all();
  assert.deepEqual(
    sizes.map((r) => ({ ...r })),
    [
      { size: 375, n: 15, releases: 1 },
      { size: 750, n: 16, releases: 1 },
    ],
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_beverages where name='Domaine'").get()?.["n"],
    1,
  );
});

const groupFor = (name: string, ...parts: string[][]) => ({
  beverage: { name },
  bottles: parts.map((bottleIds) => ({ bottleIds })),
});
for (const scenario of ["linked", "independent", "mixed"] as const) {
  await test("partial Identify preserves the saved decision · " + scenario, async (t) => {
    const { ctx, raw } = fixture(t);
    const writer = { ...ctx, run: async () => assert.fail() };
    const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", {
      ...first,
      mode: "keep",
    });
    let expectedRevision = "r1";
    async function apply(
      proposal: unknown,
      baseReviewId?: string,
      saveForLater?: true,
      baseProgress?: number,
    ) {
      const write = guidedWrite.parse({
        requestId: crypto.randomUUID(),
        expectedRevision,
        intake: { captureId, proposal, baseReviewId, saveForLater, baseProgress },
      });
      const ack = await writeChange(writer, write);
      assert.deepEqual(await writeChange(writer, write), ack);
      expectedRevision = ack.revision;
      return ack.created;
    }
    const ids = (
      await apply({
        intent: "add",
        locationId: null,
        groups: [{ beverage: null, bottles: [{ quantity: 6 }] }],
      })
    ).map((c) => c.id);
    const mixed = scenario === "mixed";
    const groups = mixed
      ? [
          groupFor("A", ids.slice(0, 1)),
          groupFor("B", ids.slice(1, 3), ids.slice(4)),
          groupFor("C", ids.slice(3, 4)),
        ]
      : [groupFor("X", ids)];
    await apply({ intent: "identify", groups }, undefined, true);
    const base = await checkpoint(ctx, captureId, true);
    assert.ok(base);
    if (scenario === "independent") {
      const ack = await writeChange(writer, {
        requestId: crypto.randomUUID(),
        expectedRevision,
        actions: [
          { type: "beverage", kind: "create", fields: { name: "X" } },
          {
            type: "bottle",
            kind: "update",
            id: ids[0] ?? "",
            selection: "identified",
            fields: { beverageId: { created: 0 } },
          },
        ],
      });
      expectedRevision = ack.revision;
    } else
      await apply(
        { intent: "identify", groups: [mixed ? groups[0] : groupFor("X", ids.slice(0, 5))] },
        base.id,
      );
    const rest = await checkpoint(ctx, captureId, true);
    assert.ok(rest);
    if (scenario === "independent") {
      assert.deepEqual(rest.proposal.groups, [{ bottles: [{ bottleIds: ids.slice(1) }] }]);
      await assert.rejects(apply(rest.proposal, base.id, undefined, rest.progress), /invalid/u);
      return;
    }
    if (!mixed)
      await assert.rejects(
        apply({ intent: "identify", groups: [groupFor("X", ids.slice(5))] }, base.id),
        /stale/u,
      );
    await apply(rest.proposal, base.id, undefined, rest.progress);
    assert.equal(await checkpoint(ctx, captureId, true), null);
    const rows = raw
      .prepare(
        "select v.name as name,v.id beverage from json_each(?) i join cellar_bottles b on b.id=i.value join cellar_beverages v on b.beverage_id=v.id order by i.key",
      )
      .all(JSON.stringify(ids));
    assert.deepEqual(
      rows.map((r) => r["name"]),
      mixed ? ["A", "B", "B", "C", "B", "B"] : Array.from({ length: 6 }, () => "X"),
    );
    assert.equal(new Set(rows.map((r) => r["beverage"])).size, mixed ? 3 : 1);
  });
}
await test("withdrawal of a front retires a pending joint reading before dispatch", async (t) => {
  const { ctx } = fixture(t);
  const a = await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), null, "retain", {
    ...first,
    mode: "keep",
  });
  const photoId = a.evidenceIds[0];
  assert.ok(photoId !== undefined);
  const b = await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), a.captureId, "retain", {
    ...first,
    append: true,
    version: photoId,
  });
  const id = b.selection?.readingId;
  assert.ok(id !== undefined && id !== null);
  await decidePhoto(ctx, { photoId, readingIds: [id], action: "withdraw" });
  await launchPending(ctx, { createBatch: async () => assert.fail("withdrawn input relaunched") });
  assert.equal(
    await publishReading(ctx, id, async () => assert.fail("withdrawn input inferred")),
    false,
  );
  const { result } = await captureReview(ctx, { captureId: a.captureId });
  assert.partialDeepStrictEqual(result, {
    reading: null,
    requiresSelection: true,
    evidenceIds: b.evidenceIds,
  });
});

await test("an unchanged pending reading cannot be superseded by a second launch", async (t) => {
  const { ctx, raw } = fixture(t);
  const { evidenceIds, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    first,
  );
  const predecessor = selection?.readingId;
  assert.ok(predecessor !== undefined && predecessor !== null);
  const workflow = { createBatch: async () => assert.fail("duplicate launch") };
  await assert.rejects(
    requestReading(ctx, workflow, {
      requestId: crypto.randomUUID(),
      recogniseLabels: true,
      evidenceIds,
      predecessor,
      version: evidenceIds[0],
    }),
    /stale/u,
  );
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    1,
  );
});

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { cellarServer } from "./mcp/cellar-read.ts";
await test("MCP resumes and previews 32 different identities with exact UUIDs", async (t) => {
  const { ctx } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail() };
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files, null, "retain", {
    ...first,
    mode: "keep",
  });
  const catalogue = await writeChange(writer, {
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    actions: Array.from({ length: 32 }, (_, i) => ({
      kind: "create",
      type: "beverage",
      fields: { name: "Release " + i },
    })),
  });
  const stock = await writeChange(writer, {
    requestId: crypto.randomUUID(),
    expectedRevision: catalogue.revision,
    intake: {
      captureId,
      proposal: {
        intent: "add",
        locationId: null,
        groups: [{ beverage: null, bottles: [{ quantity: 32 }] }],
      },
    },
  });
  const groups = stock.created.map(({ id }, i) => ({
    beverage: catalogue.created[i]?.id,
    bottles: [{ bottleIds: [id] }],
  }));
  const proposal = { intent: "identify" as const, groups };
  const saved = await writeChange(
    writer,
    guidedWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: stock.revision,
      intake: { captureId, proposal, saveForLater: true },
    }),
  );
  const server = cellarServer(writer, "open", {
    ...ctx,
    client: "test",
    origin: "http://localhost",
    enabled: false,
    workflow: undefined,
  });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(a);
  await client.connect(b);
  async function read(args: Record<string, unknown>) {
    const result = await client.callTool({ name: "cellar.read", arguments: args });
    assert.ok(result.isError !== true, JSON.stringify(result.content));
    assert.ok(new TextEncoder().encode(JSON.stringify(result.structuredContent)).length <= 8192);
    return result.structuredContent;
  }
  const baseReviewId = saved.created[0]?.id;
  assert.partialDeepStrictEqual(await read({ review: { captureId } }), {
    result: {
      saved: { id: baseReviewId, proposal },
      bottles: stock.created.map(({ id }) => ({ id })),
    },
  });
  const preview = {
    requestId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    intake: { captureId, proposal, baseReviewId },
  };
  assert.partialDeepStrictEqual(await read({ preview }), {
    result: {
      effects: stock.created.map(({ id }, index) => ({
        id,
        index,
        before: { beverageId: null },
        after: { beverageId: catalogue.created[index]?.id },
      })),
    },
  });
  // Long names can exceed the reply budget even with only twelve decisions.
  const large = {
    intent: "identify",
    groups: stock.created.slice(0, 12).map(({ id }, i) => ({
      beverage: { name: "PRIVATE " + i + "é".repeat(360) },
      bottles: [{ bottleIds: [id] }],
    })),
  };
  const largePreview = { ...preview, intake: { ...preview.intake, proposal: large } };
  async function handoff(args: Record<string, unknown>) {
    const r = await client.callTool({ name: "cellar.read", arguments: args });
    assert.equal(r.isError, true);
    const text = JSON.stringify(r.content);
    assert.ok(text.includes("http://localhost/?captureId=" + captureId), text.slice(0, 140));
    assert.doesNotMatch(text, /PRIVATE|effectsKey|bottleIds/u);
  }
  await handoff({ preview: largePreview });
  const stored = await writeChange(
    writer,
    guidedWrite.parse({ ...largePreview, intake: { ...largePreview.intake, saveForLater: true } }),
  );
  await handoff({ review: { captureId } });
  const browser = await captureReview(ctx, { captureId }, undefined, true);
  assert.partialDeepStrictEqual(browser, {
    revision: stored.revision,
    result: { saved: { proposal: large } },
  });
});

await test("manual identity binds the reviewed selection through preview, save and commit", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail() };
  const keep = { ...first, mode: "keep" as const };
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    keep,
  );
  const selectionVersion = evidenceIds[0];
  assert.ok(selectionVersion !== undefined);
  const change = (version?: string) =>
    guidedWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "r1",
      intake: {
        captureId,
        proposal: {
          intent: "add",
          locationId: null,
          groups: [{ beverage: "wine", selectionVersion: version, bottles: [{ quantity: 6 }] }],
        },
      },
    });
  const original = change(selectionVersion);
  const preview = await previewChange(writer, original);
  await assert.rejects(
    writeChange(writer, {
      ...change(),
      requestId: original.requestId,
      expectedEffects: preview.result.effectsKey,
    }),
    /reviewChanged/u,
  );
  const retake = await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), captureId, "retain", {
    ...keep,
    version: selectionVersion,
  });
  await assert.rejects(writeChange(writer, original), /unavailable/u);
  await assert.rejects(
    writeChange(writer, { ...original, intake: { ...original.intake, saveForLater: true } }),
    /unavailable/u,
  );
  const freshChoice = change(retake.evidenceIds[0]);
  assert.equal((await writeChange(writer, freshChoice)).created.length, 6);
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    1,
  );
});
await test("withdrawing an input invalidates its manual choice but leaves independent entry available", async (t) => {
  const { ctx } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail() };
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    { ...first, mode: "keep" },
  );
  const [version, second] = evidenceIds;
  assert.ok(version !== undefined && second !== undefined);
  const addition = (selectionVersion?: string) =>
    guidedWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "r1",
      intake: {
        captureId,
        proposal: {
          intent: "add",
          locationId: null,
          groups: [{ beverage: "wine", selectionVersion, bottles: [{ quantity: 1 }] }],
        },
      },
    });
  // Withdraw after the preflight check but before the commit batch.
  const batch = ctx.db.batch.bind(ctx.db);
  let calls = 0;
  const race = t.mock.method(ctx.db, "batch", async (statements: Parameters<typeof batch>[0]) => {
    calls += 1;
    if (calls === 2)
      await decidePhoto(ctx, { photoId: second, action: "withdraw", readingIds: [] });
    return batch(statements);
  });
  await assert.rejects(writeChange(writer, addition(version)), /stale/u);
  race.mock.restore();
  await assert.rejects(writeChange(writer, addition(version)), /unavailable/u);
  assert.equal((await writeChange(writer, addition())).created.length, 1);
});

await test("a legacy browser cannot claim a capture after a managed retake", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = { ...ctx, client: "http" as const, run: async () => assert.fail() };
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const request = {
    captureId,
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    actions: [
      {
        kind: "create" as const,
        type: "bottle" as const,
        fields: { beverageId: "wine", locationId: null },
      },
    ],
  };
  const batch = ctx.db.batch.bind(ctx.db);
  let calls = 0;
  const race = t.mock.method(ctx.db, "batch", async (statements: Parameters<typeof batch>[0]) => {
    calls += 1;
    if (calls === 2)
      await stagePhotos(ctx, crypto.randomUUID(), files, captureId, "retain", {
        ...first,
        mode: "keep",
      });
    return batch(statements);
  });
  await assert.rejects(writeChange(writer, request), /stale/u);
  race.mock.restore();
  await assert.rejects(writeChange(writer, request), /unavailable/u);
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id=?").get(captureId)?.[
      "n"
    ],
    0,
  );
});
await test("a claimed capture can replace all withdrawn photos without reviving or reading them", async (t) => {
  const { ctx } = fixture(t);
  const plan = { ...first, mode: "keep" } as const;
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    plan,
  );
  await writeChange(
    { ...ctx, run: async () => assert.fail() },
    guidedWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "r1",
      intake: {
        captureId,
        proposal: {
          intent: "add",
          locationId: null,
          groups: [{ beverage: null, bottles: [{ quantity: 2 }] }],
        },
      },
    }),
  );
  for (const photoId of evidenceIds)
    await decidePhoto(ctx, { photoId, action: "withdraw", readingIds: [] });
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { requiresSelection: true, evidenceIds: [] },
  });
  const again = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    captureId,
    "retain",
    { ...plan, version: evidenceIds[0] ?? null },
  );
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { requiresSelection: false, evidenceIds: again.evidenceIds, reading: null },
  });
});
await test("old receipts survive migration while fresh unmarked corrections require refresh", async (t) => {
  const { ctx } = fixture(t);
  const writer = { ...ctx, client: "http" as const, run: async () => assert.fail() };
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const add = {
    captureId,
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    actions: [
      {
        kind: "create" as const,
        type: "bottle" as const,
        fields: { beverageId: null, locationId: null },
      },
    ],
  };
  const ack = await writeChange(writer, add);
  const id = ack.created[0]?.id;
  assert.ok(id !== undefined);
  await stagePhotos(ctx, crypto.randomUUID(), files, captureId, "retain", {
    ...first,
    mode: "keep",
  });
  assert.deepEqual(await writeChange(writer, add), ack);
  const update = {
    kind: "update" as const,
    type: "bottle" as const,
    id,
    fields: { beverageId: "wine" },
  };
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: ack.revision,
    actions: [update],
  };
  await assert.rejects(previewChange(writer, request), /unavailable/u);
  await assert.rejects(writeChange(writer, request), /unavailable/u);
  await assert.rejects(
    writeChange(writer, {
      ...request,
      actions: [{ kind: "create", type: "note", fields: { text: "old", evidence: { captureId } } }],
    }),
    /unavailable/u,
  );
  assert.equal(
    (await writeChange(writer, { ...request, actions: [{ ...update, selection: "identified" }] }))
      .revision,
    "r3",
  );
});

const turn = async () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
await test("waiting checks the deadline once, returns compact pending status and stops on cancellation", async (t) => {
  const { ctx } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    first,
  );
  const waitFor = selection?.readingId;
  assert.ok(typeof waitFor === "string");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const waiting = captureReview(ctx, { captureId, waitFor });
  await turn();
  t.mock.timers.tick(5000);
  await turn();
  assert.deepEqual((await waiting).result, {
    captureId,
    reading: { id: waitFor, status: "pending" },
  });
  const controller = new AbortController();
  const stopped = captureReview(ctx, { captureId, waitFor }, controller.signal);
  await turn();
  const rejected = assert.rejects(stopped, { name: "AbortError" });
  controller.abort();
  await rejected;
  const delayed = captureReview(ctx, { captureId, waitFor });
  await turn();
  await publishReading(ctx, waitFor, async () => ({
    result: labelExtractionFixture(),
    model: "fixture",
    extractorId: "test",
  }));
  t.mock.timers.tick(1200);
  assert.partialDeepStrictEqual(await delayed, {
    result: { reading: { status: "ready", id: waitFor } },
  });
});

await test("a legacy front cannot support a new choice after a later upload", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail() };
  const { captureId, evidenceIds } = await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1));
  const { readingId } = await requestReading(
    ctx,
    { createBatch: async ({ instances }) => ({ created: instances, errors: [] }) },
    { requestId: crypto.randomUUID(), recogniseLabels: true, evidenceIds },
  );
  const region = { image_index: 1, x: 0, y: 1, width: 92, height: 87 };
  const name = "Farm Red 2020";
  raw
    .prepare("update cellar_beverages set name='Farm Red',details_json=? where id='wine'")
    .run(JSON.stringify({ vintage: 2020 }));
  await publishReading(ctx, readingId, async () => ({
    result: {
      ...labelExtractionFixture(),
      raw_text_by_image: [{ image_index: 1, text: name, notes: [] }],
      subjects: [{ name, regions: [region], uncertainties: [] }],
    },
    model: "fixture",
    extractorId: "test",
  }));
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { reading: { choices: [{ repeat: "wine" }] } },
  });
  const request = guidedWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    intake: {
      captureId,
      proposal: {
        intent: "add",
        locationId: null,
        groups: [{ beverage: "wine", bottles: [{ quantity: 1, source: { readingId, region } }] }],
      },
    },
  });
  await previewChange(writer, request);
  await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), captureId);
  for (const browser of [true, false])
    assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }, undefined, browser), {
      result: { requiresSelection: true, evidenceIds: [], reading: null },
    });
  assert.equal((await reviewReading(ctx, readingId)).current, false);
  await assert.rejects(writeChange(writer, request), /unavailable/u);
});

await test("a guided decision on a legacy upload is pinned across migration", async (t) => {
  const { ctx, read } = fixture(t);
  const writer = { ...ctx, run: async () => assert.fail() };
  const { captureId } = await stagePhotos(ctx, crypto.randomUUID(), files);
  const { result } = await captureReview(ctx, { captureId }, undefined, true);
  const draft = reopen(fresh(), resumed.parse(result)).draft;
  draft.groups = [
    { ...group(), beverage: "wine", selectionVersion: manualSelection(draft, "wine") },
  ];
  const workspace = snapshot.parse({
    scope: "test",
    ...(await read([
      "bottles",
      "locations",
      "beverages",
      "annotations",
      "assessments",
      "evidence",
      "readings",
    ])),
  });
  const request = submitDraft(draft, workspace, false);
  await previewChange(writer, request);
  await stagePhotos(ctx, crypto.randomUUID(), files, captureId, "retain", {
    ...first,
    mode: "keep",
  });
  await assert.rejects(writeChange(writer, request), /unavailable/u);
});

for (const field of ["note", "instruction"] as const)
  await test("resuming a correction suppresses the named shortcut: " + field, async (t) => {
    const { ctx, raw } = fixture(t);
    const { captureId, selection } = await stagePhotos(
      ctx,
      crypto.randomUUID(),
      files,
      null,
      "retain",
      first,
    );
    const id = selection?.readingId;
    assert.ok(typeof id === "string");
    const region = { image_index: 1, x: 0, y: 1, width: 92, height: 87 };
    const name = "Farm Red 2020";
    raw
      .prepare("update cellar_beverages set name='Farm Red',details_json=? where id='wine'")
      .run(JSON.stringify({ vintage: 2020 }));
    await publishReading(ctx, id, async () => ({
      result: {
        ...labelExtractionFixture(),
        raw_text_by_image: [{ image_index: 1, text: name, notes: [] }],
        subjects: [{ name, regions: [region], uncertainties: [] }],
      },
      model: "fixture",
      extractorId: "test",
    }));
    const text = "Actually 2021";
    await writeChange(
      { ...ctx, run: async () => assert.fail() },
      guidedWrite.parse({
        requestId: crypto.randomUUID(),
        expectedRevision: "r1",
        intake: {
          captureId,
          saveForLater: true,
          [field]: text,
          proposal: { intent: "add", locationId: null, groups: [{ bottles: [{ quantity: 6 }] }] },
        },
      }),
    );
    const { result } = await captureReview(ctx, { captureId });
    assert.ok("reading" in result && result.reading && "choices" in result.reading);
    assert.equal(result.reading.choices?.[0]?.repeat, undefined);
    assert.partialDeepStrictEqual(result, {
      [field === "note" ? "corrections" : "instructions"]: [{ text }],
      [field === "note" ? "instructions" : "corrections"]: [],
    });
  });
