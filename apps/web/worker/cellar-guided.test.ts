// oxlint-disable import/max-dependencies -- Cross-client trial covers media, catalogue, review and stock.
import { captureReview } from "./cellar-review.ts";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { cleanup, fixture, files, pngs, skipReading } from "./cellar-media-support.ts";
import { decidePhoto, stagePhotos } from "./cellar-media.ts";
import { submitDraft, fresh, group, newBeverage, snapshot } from "../src/cellar-intake.ts";
import { createdIds } from "./d1-support.ts";
import { ChangeError, executeCommand, writeChange } from "./cellar-writer.ts";
import { guidance } from "../shared/cellar-match.ts";
import { browserPhotoLinks, browserWorkspace } from "./cellar-reader.ts";

await test("two owner-entered releases guide the next front without seeding an ideal catalogue", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const draft = fresh();
  Object.assign(
    draft,
    await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), null, "retain", skipReading),
  );
  draft.groups = ["2020", "2021"].map((vintage) => ({
    ...group(),
    bottles: [{ quantity: "3", size: "", location: "" }],
    beverage: newBeverage,
    name: "Farm Red",
    vintage,
  }));
  const workspace = snapshot.parse(await browserWorkspace(ctx.db, ctx.scope, "current", true));
  const writer = ctx;
  const request = submitDraft(draft, workspace);
  const ack = await executeCommand(writer, request);
  assert.deepEqual(await executeCommand(writer, request), ack);
  assert.deepEqual(
    ack.results.flatMap((r) => [r.beverageIds?.length, r.bottleIds?.length]),
    [1, 3, 1, 3],
  );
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
  assert.deepEqual(
    decision.alternatives
      .map((o) => String(o.details?.vintage))
      .toSorted((a, b) => a.localeCompare(b)),
    ["2020", "2021"],
  );
  assert.equal(decision.repeat, undefined);
});

import {
  failReading,
  launchPending,
  publishReading,
  reviewReading,
  requestReading,
  type ReadingWorkflow,
} from "./cellar-reading.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import { lookupId, uploadReceipt } from "../shared/cellar-capture.ts";

const first = { mode: "read", append: false, version: null } as const;
await test("a large vintage comparison prompts for the year without sending every release", async (t) => {
  const { ctx, raw } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    lookupId(),
    files.slice(0, 1),
    null,
    "find",
    first,
  );
  const id = selection.readingId;
  assert.ok(id !== null);
  const insert = raw.prepare(
    "insert into cellar_beverages(site_id,id,name,details_json) values ('personal',?,'Farm Red',?)",
  );
  for (const vintage of [2018, 2019, 2020, 2021])
    insert.run(String(vintage), JSON.stringify({ vintage }));
  const result = labelExtractionFixture();
  result.fields.vintage.value = null;
  result.canonical_label_text_lines = ["Farm Red"];
  result.raw_text_by_image = [{ image_index: 1, text: "Farm Red", notes: [] }];
  result.subjects = [
    {
      name: "Farm Red",
      regions: [{ image_index: 1, x: 0, y: 0, width: 90, height: 90 }],
      uncertainties: [],
    },
  ];
  await publishReading(ctx, id, async () => ({ model: "fixture", extractorId: "test", result }));
  const review = await captureReview(ctx, { captureId });
  assert.ok(
    "reading" in review.result && review.result.reading && "choices" in review.result.reading,
  );
  const choice = review.result.reading.choices?.[0];
  assert.equal(choice?.askForVintage, true);
  assert.deepEqual(choice?.alternatives, []);
});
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
  const id = selection.readingId;
  assert.ok(id !== null);
  const name = "Producer Reserve 2020";
  const region = { image_index: 1, x: 0, y: 0, width: 90, height: 90 };
  await publishReading(ctx, id, async () => ({
    model: "fixture",
    extractorId: "test",
    result: {
      ...labelExtractionFixture(),
      raw_text_by_image: [{ image_index: 1, text: name, notes: ["Front label visible."] }],
      subjects: [{ name, regions: [region], uncertainties: [] }],
    },
  }));
  raw
    .prepare(
      "insert into cellar_beverages(site_id,id,name,details_json) values('personal','a',?,?)",
    )
    .run("Producer Reserve", JSON.stringify({ vintage: 2020 }));
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: {
      reading: {
        suggestion: { name: "Producer Reserve", vintage: 2020 },
        choices: [{ repeat: "a" }],
      },
    },
  });
  raw.exec(`with recursive seq(n) as (values(1) union all select n+1 from seq where n<4095)
    insert into cellar_beverages(site_id,id,name) select 'personal','b'||n,'Estate '||n from seq`);
  const { result } = await captureReview(ctx, { captureId });
  assert.ok("reading" in result && result.reading && "choices" in result.reading);
  assert.equal(result.reading?.catalogueComplete, false);
  assert.equal(result.reading?.choices?.[0]?.name, name);
  assert.equal(result.reading?.choices?.[0]?.repeat, undefined);
});

for (const [label, views, comparison, region] of [
  ["one label", ["Reserve\nProducer\nRed 2020"], "wine", 1],
  ["a back then front", ["Bottled on site", "Reserve\nProducer\nRed 2020"], "wine", 2],
  ["a front and back", ["Reserve\nProducer", "Red\n20\n20"], undefined, 1],
] as const) {
  await test(`MCP separates the vintage from ${label} but compares only a product on one view`, async (t) => {
    const { ctx, raw } = fixture(t);
    const { captureId, selection } = await stagePhotos(
      ctx,
      crypto.randomUUID(),
      files.slice(0, views.length),
      null,
      "retain",
      first,
    );
    const id = selection.readingId;
    assert.ok(id !== null);
    raw
      .prepare("update cellar_beverages set name='Reserve Red',details_json=? where id='wine'")
      .run(JSON.stringify({ vintage: 2020 }));
    await publishReading(ctx, id, async () => ({
      model: "fixture",
      extractorId: "test",
      result: {
        ...labelExtractionFixture(),
        raw_text_by_image: views.map((text, i) => ({ image_index: i + 1, text, notes: [] })),
        subjects: [
          {
            name: "Producer Reserve Red 2020",
            uncertainties: [],
            regions: views.map((_, i) => ({
              image_index: i + 1,
              x: 0,
              y: 0,
              width: 90,
              height: 90,
            })),
          },
        ],
      },
    }));
    const { result } = await captureReview(ctx, { captureId });
    assert.ok("reading" in result && result.reading && "choices" in result.reading);
    assert.equal(result.reading.choices?.[0]?.compare?.id, comparison);
    assert.equal(result.reading.choices?.[0]?.region?.image_index, region);
    assert.equal(result.reading.choices?.[0]?.repeat, undefined);
    assert.deepEqual(result.reading.suggestion, { name: "Producer Reserve Red", vintage: 2020 });
  });
}
await test("MCP withholds a generic comparison when the same search finds another release", async (t) => {
  const { ctx, raw } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    first,
  );
  const id = selection.readingId;
  assert.ok(id !== null);
  const name = "Valley Chardonnay 2020";
  raw
    .prepare("update cellar_beverages set name='Chardonnay',details_json=? where id='wine'")
    .run(JSON.stringify({ vintage: 2020 }));
  await publishReading(ctx, id, async () => ({
    model: "fixture",
    extractorId: "test",
    result: {
      ...labelExtractionFixture(),
      raw_text_by_image: [{ image_index: 1, text: name, notes: [] }],
      subjects: [
        {
          name,
          uncertainties: [],
          regions: [{ image_index: 1, x: 0, y: 0, width: 80, height: 90 }],
        },
      ],
    },
  }));
  async function readChoice() {
    const { result } = await captureReview(ctx, { captureId });
    assert.ok("reading" in result && result.reading && "choices" in result.reading);
    assert.equal(result.reading.catalogueComplete, true);
    assert.equal(result.reading.choices?.[0]?.repeat, undefined);
    return result.reading.choices?.[0];
  }
  assert.equal((await readChoice())?.compare?.id, "wine");
  // This more specific release has no remaining stock.
  raw
    .prepare(
      "insert into cellar_beverages(site_id,id,name,details_json) values('personal','reserve','Valley Chardonnay Reserve',?)",
    )
    .run(JSON.stringify({ vintage: 2020 }));
  const choice = await readChoice();
  assert.equal(choice?.compare, undefined);
  assert.equal(choice?.name, name);
});

await test("a managed reading must match the ordered selection before dispatch or review", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const { captureId, selection, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    first,
  );
  const id = selection.readingId;
  assert.ok(id !== null);
  const setInputs = raw.prepare(
    "update cellar_evidence set details_json=json_set(details_json,'$.evidenceIds',json(?)) where id=?",
  );
  setInputs.run(JSON.stringify(evidenceIds.toReversed()), id);
  assert.partialDeepStrictEqual(await reviewReading(ctx, id), { current: false });
  assert.equal((await read(["readings"])).data.readings?.[0]?.current, false);
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { reading: null },
  });
  await launchPending(ctx, {
    createBatch: async () => assert.fail("mismatched selection launched"),
  });
  setInputs.run(JSON.stringify(evidenceIds), id);
  assert.partialDeepStrictEqual(await reviewReading(ctx, id), { current: true });
});

await test("publish once, read selected views together and never dispatch after a keep-only retake", async (t) => {
  const { ctx, read } = fixture(t);
  const key = crypto.randomUUID();
  const a = await stagePhotos(ctx, key, files.slice(0, 1), null, "retain", first);
  assert.deepEqual(await stagePhotos(ctx, key, files.slice(0, 1), null, "retain", first), a);
  const id = a.selection.readingId;
  assert.ok(id !== null);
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
  assert.deepEqual(b.selection.ids, [...a.evidenceIds, ...b.evidenceIds]);
  await assert.rejects(
    stagePhotos(ctx, crypto.randomUUID(), files.slice(1), a.captureId, "retain", angle),
    /stale/u,
  );
  const second = b.selection.readingId;
  assert.ok(second !== null);
  assert.ok(await publishReading(ctx, second, reader));
  assert.deepEqual(counts, [1, 2]);
  assert.partialDeepStrictEqual(await reviewReading(ctx, id), { current: false });
  const workflow = { createBatch: async () => assert.fail("obsolete attempt launched") };
  const version = b.evidenceIds[0];
  assert.ok(version !== undefined);
  await assert.rejects(
    requestReading(ctx, workflow, {
      requestId: crypto.randomUUID(),
      recogniseLabels: true,
      captureId: b.captureId,
      evidenceIds: b.evidenceIds,
      version,
      predecessor: second,
    }),
    /stale/u,
  );
  const c = await stagePhotos(ctx, lookupId(), files, a.captureId, "find", { ...first, version });
  const pending = c.selection.readingId;
  assert.ok(pending !== null);
  await stagePhotos(ctx, crypto.randomUUID(), files.slice(0, 1), a.captureId, "retain", {
    ...skipReading,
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
  await cleanup(ctx, "2099-01-01");
  t.mock.timers.tick(86400000);
  await assert.rejects(stagePhotos(ctx, key, files, null, "find", first), /unavailable/u);
  assert.equal(storage.objects.size, 0);
});

import { cellarWrite, type CellarChange } from "../shared/cellar-change.ts";

function identify(ids: string[]) {
  return {
    kind: "update",
    type: "bottle",
    ids,
    selection: "identified",
    fields: { beverageId: "wine", expectedBeverageId: null },
  } as const;
}
function add(quantity: number) {
  return { kind: "create", type: "bottle", quantity, fields: { beverageId: null } } as const;
}
await test("Identify losing to Add learns the committed IDs without blocking later Identify", async (t) => {
  const { ctx } = fixture(t);
  const { captureId } = await stagePhotos(ctx, lookupId(), files, null, "find", skipReading);
  const request: CellarChange = {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    captureId,
    actions: [identify(["two"])],
  };
  // Let Identify finish planning against the original stock, then commit
  // Add just before Identify attempts to commit its own batch.
  const batch = ctx.db.batch.bind(ctx.db);
  let added: Awaited<ReturnType<typeof writeChange>> | undefined;
  let batches = 0;
  const race = t.mock.method(ctx.db, "batch", async (statements: Parameters<typeof batch>[0]) => {
    batches += 1;
    if (batches === 2) {
      race.mock.restore();
      added = await writeChange(ctx, {
        ...request,
        requestId: crypto.randomUUID(),
        actions: [add(2)],
      });
    }
    return batch(statements);
  });
  await assert.rejects(writeChange(ctx, request), (error) => {
    assert.ok(added);
    assert.ok(error instanceof ChangeError);
    assert.equal(error.message, "captureClaimed");
    assert.deepEqual(error.winner, {
      operationId: added.revision,
      createdCount: 2,
      bottleIds: createdIds(added),
    });
    return true;
  });
  assert.ok(added);
  const next = { ...request, requestId: crypto.randomUUID(), expectedRevision: added.revision };
  const later = await writeChange(ctx, next);
  assert.deepEqual(later.results, [{ updated: [0] }]);
  await assert.rejects(writeChange(ctx, { ...next, requestId: crypto.randomUUID() }), /stale/u);
});
await test("Stock and review link all later identifications once", async (t) => {
  const { ctx, read } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  let expectedRevision: string | null = "change";
  for (const id of ["two", "three"]) {
    const receipt = await writeChange(ctx, {
      requestId: crypto.randomUUID(),
      expectedRevision,
      captureId,
      actions: [identify([id])],
    });
    expectedRevision = receipt.revision;
  }
  // Reusing the same scan after a correction must neither duplicate nor
  // reorder the original bottle.
  const correction = await writeChange(ctx, {
    requestId: crypto.randomUUID(),
    expectedRevision,
    actions: [{ ...identify(["two"]), fields: { beverageId: null, expectedBeverageId: "wine" } }],
  });
  await writeChange(ctx, {
    requestId: crypto.randomUUID(),
    expectedRevision: correction.revision,
    captureId,
    actions: [identify(["two"])],
  });
  const links = evidenceIds.map((id) => ({ id, bottleIds: ["two", "three"] }));
  for (const lookup of [undefined, evidenceIds[0]]) {
    const { data } = await read(["evidence"], lookup);
    assert.deepEqual(
      data.evidence?.map(({ id, bottleIds }) => ({ id, bottleIds })),
      lookup === undefined ? links : links.slice(0, 1),
    );
  }
  for (const grouped of [false, true]) {
    const photos = await browserPhotoLinks(ctx.db, ctx.scope, "three", grouped);
    assert.deepEqual(
      photos.data.evidence,
      evidenceIds.map((id) => ({ id, bottleIds: ["three", "two"] })),
    );
  }
  const { result } = await captureReview(ctx, { captureId });
  assert.ok("bottles" in result);
  assert.deepEqual(
    result.bottles.map((b) => b.id),
    ["two", "three"],
  );
});

await test("legacy claims and their original replies survive expiry", async (t) => {
  const { ctx, raw } = fixture(t);
  let revision: string | null = "change";
  for (const [index, id] of ["two", "four"].entries()) {
    const { captureId } = await stagePhotos(ctx, lookupId(), files, null, "find", skipReading);
    const original: CellarChange = {
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      captureId,
      actions: [identify([id]), ...(index ? [add(2)] : [])],
    };
    const ack = await writeChange(ctx, original);
    const added = createdIds(ack);
    assert.deepEqual(ack.results, [{ updated: [0] }, ...(index ? [{ created: added }] : [])]);
    assert.equal(added.length, index * 2);
    const winner = {
      operationId: ack.revision,
      createdCount: index * 2,
      bottleIds: [id, ...added],
    };
    const later = await writeChange(
      { ...ctx, client: "mcp" },
      {
        requestId: crypto.randomUUID(),
        expectedRevision: ack.revision,
        captureId,
        actions: [identify([index ? "five" : "three"])],
      },
    );
    revision = later.revision;
    await cleanup(ctx, "2099-01-01");
    assert.deepEqual(await writeChange(ctx, original), ack);
    await assert.rejects(
      writeChange(ctx, {
        requestId: crypto.randomUUID(),
        expectedRevision: revision,
        captureId,
        actions: [add(6)],
      }),
      { message: "captureClaimed", winner },
    );
    assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
      result: {
        operationId: ack.revision,
        bottles: winner.bottleIds.map((target) => ({ id: target })),
        evidenceIds: [],
      },
    });
    assert.equal(
      raw.prepare("select count(*) n from cellar_operations where capture_id=?").get(captureId)?.[
        "n"
      ],
      1,
    );
  }
  assert.equal(
    raw.prepare("select count(*) n from cellar_bottles where site_id='personal'").get()?.["n"],
    7,
  );
});

await test("Identify changes only explicit outstanding IDs and never repeats the original addition", async (t) => {
  const { ctx, raw } = fixture(t);
  const { captureId } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    captureId,
    actions: [add(6)],
  };
  const ack = await writeChange(ctx, request);
  const ids = createdIds(ack);
  const assign = async (selection: string[], expectedRevision: string | null) =>
    writeChange(ctx, {
      requestId: crypto.randomUUID(),
      expectedRevision,
      captureId,
      actions: [identify(selection)],
    });
  await assert.rejects(assign([...ids, ...ids], ack.revision), /duplicate/u);
  const five = await assign(ids.slice(0, 5), ack.revision);
  assert.deepEqual(five.results, [{ updated: [0, 1, 2, 3, 4] }]);
  await assert.rejects(assign(ids, five.revision), /stale/u);
  const remaining = (await captureReview(ctx, { captureId })).result;
  assert.ok("bottles" in remaining);
  assert.deepEqual(
    remaining.bottles.filter((b) => b.beverageId === null).map((b) => b.id),
    ids.slice(5),
  );
  const last = await assign(ids.slice(5), five.revision);
  assert.deepEqual(last.results, [{ updated: [0] }]);
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    1,
  );
  assert.deepEqual(await writeChange(ctx, request), ack);
});

await test("a lost dispatch recovers once; a later reading invalidates citations but leaves the count usable", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = ctx;
  const upload = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    first,
  );
  const { captureId, evidenceIds } = upload;
  const id = upload.selection.readingId;
  const version = evidenceIds[0];
  assert.ok(id !== null && version !== undefined);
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
  const cited = cellarWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    captureId,
    actions: [
      {
        kind: "create",
        type: "bottle",
        quantity: 6,
        selectionVersion: evidenceIds[0],
        fields: { beverageId: "wine", readingId: id, region },
      },
    ],
  });
  assert.deepEqual(
    await requestReading(ctx, workflow, {
      requestId: crypto.randomUUID(),
      recogniseLabels: true,
      captureId,
      evidenceIds,
      predecessor: id,
      version,
    }),
    { captureId, readingId: id },
  );
  assert.deepEqual(launched, [id]);
  await stagePhotos(ctx, lookupId(), files.slice(1), captureId, "find", {
    ...first,
    version: evidenceIds[0] ?? null,
  });
  await assert.rejects(writeChange(writer, cited), /stale/u);
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    0,
  );
  const count = { ...cited, requestId: crypto.randomUUID(), actions: [add(6)] };
  assert.equal(createdIds(await writeChange(writer, count)).length, 6);
});

await test("different sizes share one explicit release and both saves fit all 32 expanded actions", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = ctx;
  let revision: string | null = "change";
  for (const existing of [false, true]) {
    const { captureId } = await stagePhotos(
      ctx,
      crypto.randomUUID(),
      files,
      null,
      "retain",
      skipReading,
    );
    const ack = await writeChange(writer, {
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      captureId,
      actions: existing
        ? [{ ...add(32), fields: { beverageId: "wine" } }]
        : [
            {
              kind: "create",
              type: "beverage",
              fields: { name: "Domaine", details: { vintage: "NV" } },
            },
            {
              ...add(15),
              fields: { beverageId: { created: 0 }, netContent: { value: 375, unitCode: "MLT" } },
            },
            {
              ...add(16),
              fields: { beverageId: { created: 0 }, netContent: { value: 750, unitCode: "MLT" } },
            },
          ],
    });
    assert.equal(createdIds(ack).length, 32);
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

await test("removal of a front retires a pending joint reading before dispatch", async (t) => {
  const { ctx, raw, storage } = fixture(t);
  const a = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    skipReading,
  );
  const photoId = a.evidenceIds[0];
  assert.ok(photoId !== undefined);
  const b = await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), a.captureId, "retain", {
    ...first,
    append: true,
    version: photoId,
  });
  const id = b.selection.readingId;
  assert.ok(id !== null);
  await decidePhoto(ctx, { photoId, readingIds: [id], action: "removeWithReadings" });
  await assert.rejects(
    stagePhotos(ctx, crypto.randomUUID(), files.slice(1), a.captureId, "retain", {
      ...first,
      append: true,
      version: b.evidenceIds[0] ?? null,
    }),
    /stale/u,
  );
  assert.equal(storage.counts.created, 2);
  assert.equal(
    raw
      .prepare(
        "select count(*) n from cellar_evidence where source='photo' and ready_at is null and withdrawn_at is null",
      )
      .get()?.["n"],
    0,
  );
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

await test("recognition reuses pending work and retries only a deliberately named failure", async (t) => {
  const { ctx, raw } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const launches: string[] = [];
  const workflow: ReadingWorkflow = {
    async createBatch({ instances }) {
      launches.push(...instances.map(({ id }) => id));
      return { created: instances, errors: [] };
    },
  };
  const request = {
    requestId: crypto.randomUUID(),
    recogniseLabels: true,
    captureId,
    evidenceIds: selection.ids,
    predecessor: null,
    version: selection.version,
  } as const;
  const pending = await requestReading(ctx, workflow, request);
  const predecessor = pending.readingId;
  assert.deepEqual(
    await requestReading(ctx, workflow, {
      ...request,
      requestId: crypto.randomUUID(),
      predecessor,
    }),
    pending,
  );
  await failReading(ctx, predecessor);
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { reading: { id: predecessor, status: "failed" } },
  });
  assert.deepEqual(await requestReading(ctx, workflow, request), pending);
  await assert.rejects(
    requestReading(ctx, workflow, { ...request, requestId: crypto.randomUUID() }),
    /stale/u,
  );
  assert.deepEqual(launches, [predecessor]);
  assert.equal(
    raw.prepare("select count(*) n from cellar_evidence where source='reading'").get()?.["n"],
    1,
  );
  const retry = { ...request, requestId: crypto.randomUUID(), predecessor };
  const next = await requestReading(ctx, workflow, retry);
  assert.notEqual(next.readingId, predecessor);
  assert.deepEqual(await requestReading(ctx, workflow, retry), next);
  assert.deepEqual(launches, [predecessor, next.readingId]);
});

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { cellarServer } from "./mcp/cellar-read.ts";
import { registerPhotoImport } from "./mcp/cellar-import.ts";
import { z } from "zod";

async function mediaClient(
  t: TestContext,
  ctx: ReturnType<typeof fixture>["ctx"],
  workflow?: ReadingWorkflow,
) {
  const server = cellarServer(
    { ...ctx, run: async () => assert.fail("Unexpected program") },
    "open",
    { ...ctx, origin: "http://localhost", workflow },
  );
  registerPhotoImport(server, ctx);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(a);
  await client.connect(b);
  return client;
}

for (const reviewFirst of [true, false]) {
  await test(`MCP recognises an imported angle with the front ${reviewFirst ? "after review" : "directly"}`, async (t) => {
    const { ctx, env } = fixture(t);
    const front = await stagePhotos(
      ctx,
      crypto.randomUUID(),
      files.slice(0, 1),
      null,
      "retain",
      skipReading,
    );
    const fetches = t.mock.method(globalThis, "fetch", async () => new Response(files[1]));
    const attempts: string[][] = [];
    const client = await mediaClient(t, ctx, {
      async createBatch({ instances }) {
        for (const { id } of instances)
          await publishReading(ctx, id, async (images) => {
            attempts.push(images.map((image) => image.image_url.url));
            return { model: "fixture", extractorId: "test", result: labelExtractionFixture() };
          });
        return { created: instances, errors: [] };
      },
    });
    const prepared = t.mock.method(env.DB, "prepare");
    const calls = t.mock.method(client, "callTool");
    const receipt = await client.callTool({
      name: "cellar.import_photos",
      arguments: {
        requestId: crypto.randomUUID(),
        purpose: "retain",
        target: { captureId: front.captureId, version: front.selection.version, action: "append" },
        photos: [{ file_id: "angle", download_url: "https://sdmntprfixture.oaiusercontent.com/1" }],
      },
    });
    assert.ok(receipt.isError !== true, JSON.stringify(receipt.content));
    const { captureId, evidenceIds, selection } = uploadReceipt.parse(receipt.structuredContent);
    assert.equal(captureId, front.captureId);
    assert.equal(evidenceIds.length, 1);
    assert.ok(selection && selection.readingId === null);
    assert.deepEqual(selection.ids, [...front.evidenceIds, ...evidenceIds]);
    assert.equal(fetches.mock.callCount(), 1);
    assert.deepEqual(attempts, []);
    if (reviewFirst) {
      const review = await client.callTool({
        name: "cellar.read",
        arguments: { review: { captureId } },
      });
      assert.partialDeepStrictEqual(review.structuredContent, {
        result: {
          version: selection.version,
          evidenceIds: selection.ids,
          requiresSelection: false,
          reading: null,
        },
      });
    }
    const request = {
      requestId: crypto.randomUUID(),
      captureId,
      version: selection.version,
      evidenceIds: selection.ids,
      predecessor: null,
    };
    const recognise = async () => client.callTool({ name: "cellar.recognise", arguments: request });
    const result = await recognise();
    assert.ok(result.isError !== true, JSON.stringify(result.content));
    const reading = z
      .object({ readingId: z.uuid(), result: z.unknown() })
      .parse(result.structuredContent);
    assert.partialDeepStrictEqual(result.structuredContent, {
      captureId,
      result: { reading: { id: reading.readingId, status: "ready", inputs: selection.ids } },
    });
    assert.equal(calls.mock.callCount(), reviewFirst ? 3 : 2);
    t.diagnostic(`${calls.mock.callCount()} MCP calls, ${prepared.mock.callCount()} D1 prepares`);
    const replay = await recognise();
    assert.partialDeepStrictEqual(replay.structuredContent, { captureId, ...reading });
    for (const incomplete of [
      { version: selection.version, evidenceIds },
      { version: front.selection.version, evidenceIds: front.selection.ids },
    ]) {
      const rejected = await client.callTool({
        name: "cellar.recognise",
        arguments: { ...request, ...incomplete, requestId: crypto.randomUUID() },
      });
      assert.equal(rejected.isError, true);
      assert.match(JSON.stringify(rejected.content), /stale/u);
    }
    assert.deepEqual(attempts, [pngs.map((png) => "data:image/png;base64," + png)]);
  });
}

await test("MCP resumes and saves 32 different identities with exact UUIDs", async (t) => {
  const { ctx } = fixture(t);
  const writer = ctx;
  const { captureId } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const catalogue = await writeChange(writer, {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    actions: Array.from({ length: 32 }, (_, i) => ({
      kind: "create",
      type: "beverage",
      fields: { name: "Release " + i },
    })),
  });
  const stock = await writeChange(writer, {
    requestId: crypto.randomUUID(),
    expectedRevision: catalogue.revision,
    captureId,
    actions: [add(32)],
  });
  const bottleIds = createdIds(stock);
  const beverageIds = createdIds(catalogue);
  const client = await mediaClient(t, ctx);
  async function read(args: Record<string, unknown>) {
    const result = await client.callTool({ name: "cellar.read", arguments: args });
    assert.ok(result.isError !== true, JSON.stringify(result.content));
    assert.ok(new TextEncoder().encode(JSON.stringify(result.structuredContent)).length <= 8192);
    return result.structuredContent;
  }
  assert.partialDeepStrictEqual(await read({ review: { captureId } }), {
    result: {
      bottles: bottleIds.map((id) => ({ id })),
    },
  });
  const change = {
    requestId: crypto.randomUUID(),
    expectedRevision: stock.revision,
    entries: bottleIds.map((id, i) => ({
      beverage: { id: beverageIds[i] },
      action: { identify: { bottleIds: [id] } },
    })),
  };
  const ack = await client.callTool({ name: "cellar.register_bottles", arguments: change });
  assert.ok(ack.isError !== true, JSON.stringify(ack.content));
  const { revision } = z.object({ revision: z.uuid() }).parse(ack.structuredContent);
  assert.deepEqual(ack.structuredContent, {
    revision,
    command: "register_bottles",
    requestId: change.requestId,
    results: bottleIds.map((id) => ({ selection: "exact", bottleIds: [id] })),
  });
  assert.partialDeepStrictEqual(await read({ review: { captureId } }), {
    result: {
      bottles: bottleIds.map((id, i) => ({ id, beverageId: beverageIds[i] })),
    },
  });
  const extra = await writeChange(ctx, {
    expectedRevision: revision,
    requestId: crypto.randomUUID(),
    actions: [
      {
        kind: "create",
        type: "note",
        fields: { text: "PRIVATE " + "é".repeat(3500), evidence: { captureId } },
      },
    ],
  });
  assert.equal(createdIds(extra).length, 1);
  const long = await client.callTool({ name: "cellar.read", arguments: { review: { captureId } } });
  assert.notEqual(long.isError, true);
  assert.partialDeepStrictEqual(long.structuredContent, {
    result: { hasLinkedNotes: true, bottles: bottleIds.map((id) => ({ id })) },
  });
  assert.doesNotMatch(JSON.stringify(long), /PRIVATE|corrections/u);
});

await test("manual identity binds only the reviewed selection at commit", async (t) => {
  const { ctx, raw } = fixture(t);
  const writer = ctx;
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const selectionVersion = evidenceIds[0];
  assert.ok(selectionVersion !== undefined);
  const change = (version?: string) =>
    cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "change",
      captureId,
      actions: [{ ...add(6), selectionVersion: version, fields: { beverageId: "wine" } }],
    });
  const original = change(selectionVersion);
  const retake = await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), captureId, "retain", {
    ...skipReading,
    version: selectionVersion,
  });
  await assert.rejects(writeChange(writer, original), /stale/u);
  const freshChoice = change(retake.evidenceIds[0]);
  assert.equal(createdIds(await writeChange(writer, freshChoice)).length, 6);
  assert.equal(
    raw.prepare("select count(*) n from cellar_operations where capture_id is not null").get()?.[
      "n"
    ],
    1,
  );
});
await test("removing an input invalidates its manual choice but leaves independent entry available", async (t) => {
  const { ctx } = fixture(t);
  const writer = ctx;
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const [version, second] = evidenceIds;
  assert.ok(version !== undefined && second !== undefined);
  const addition = (selectionVersion?: string) =>
    cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "change",
      captureId,
      actions: [{ ...add(1), selectionVersion, fields: { beverageId: "wine" } }],
    });
  // Withdraw after the preflight check but before the commit batch.
  const batch = ctx.db.batch.bind(ctx.db);
  let calls = 0;
  const race = t.mock.method(ctx.db, "batch", async (statements: Parameters<typeof batch>[0]) => {
    calls += 1;
    if (calls === 2)
      await decidePhoto(ctx, { photoId: second, action: "removeWithReadings", readingIds: [] });
    return batch(statements);
  });
  await assert.rejects(writeChange(writer, addition(version)), /stale/u);
  race.mock.restore();
  await assert.rejects(writeChange(writer, addition(version)), /stale/u);
  assert.equal(createdIds(await writeChange(writer, addition())).length, 1);
});

await test("a claimed capture can replace all removed photos without reviving or reading them", async (t) => {
  const { ctx } = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  await writeChange(ctx, {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    captureId,
    actions: [add(2)],
  });
  for (const photoId of evidenceIds)
    await decidePhoto(ctx, { photoId, action: "removeWithReadings", readingIds: [] });
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { requiresSelection: true, evidenceIds: [] },
  });
  const again = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    captureId,
    "retain",
    { ...skipReading, version: evidenceIds[0] ?? null },
  );
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }), {
    result: { requiresSelection: false, evidenceIds: again.evidenceIds, reading: null },
  });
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
  const waitFor = selection.readingId;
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

await test("a correction keeps the label and note but withdraws the suggested ID when the review reopens", async (t) => {
  const { ctx, raw } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    first,
  );
  const id = selection.readingId;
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
  await writeChange(ctx, {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    captureId,
    actions: [add(6), { kind: "create", type: "note", fields: { text, evidence: { captureId } } }],
  });
  const { result } = await captureReview(ctx, { captureId });
  assert.ok("reading" in result && result.reading && "choices" in result.reading);
  assert.equal(result.reading.choices?.[0]?.repeat, undefined);
  assert.equal(result.reading.choices?.[0]?.compare, undefined);
  assert.equal(result.reading.choices?.[0]?.name, name);
  assert.equal(result.reading.suggestion, undefined);
  assert.partialDeepStrictEqual(result, { hasLinkedNotes: true });
  assert.equal("corrections" in result, false);
  assert.partialDeepStrictEqual(await captureReview(ctx, { captureId }, undefined, true), {
    result: { corrections: [{ text }] },
  });
  assert.equal("instructions" in result, false);
});

await test("removal during an append leaves the prior version incomplete and reports a stale selection", async (t) => {
  let withdraw: (() => Promise<void>) | undefined;
  const { ctx } = fixture(t, { afterComplete: async () => withdraw?.() });
  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const [version, photoId] = evidenceIds;
  assert.ok(version !== undefined && photoId !== undefined);
  withdraw = async () => {
    await decidePhoto(ctx, { photoId, readingIds: [], action: "removeWithReadings" });
  };
  await assert.rejects(
    stagePhotos(ctx, crypto.randomUUID(), files.slice(1), captureId, "retain", {
      ...skipReading,
      version,
      append: true,
    }),
    /stale/u,
  );
  const { result } = await captureReview(ctx, { captureId });
  assert.partialDeepStrictEqual(result, {
    version,
    requiresSelection: true,
    evidenceIds: [version],
  });
});
