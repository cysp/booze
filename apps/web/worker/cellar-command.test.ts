import assert from "node:assert/strict";
import test from "node:test";
import { cellarCommand, type CellarCommand } from "../shared/cellar-command.ts";
import { executeCommand, readReceipt, replayChange, writeChange } from "./cellar-writer.ts";
import { fixture, files, skipReading } from "./cellar-media-support.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import { publishReading } from "./cellar-reading.ts";
import { browserPhotoLinks } from "./cellar-reader.ts";
import { decidePhoto, stagePhotos } from "./cellar-media.ts";

function command(name: CellarCommand["command"], expectedRevision: string | null, args: object) {
  return cellarCommand.parse({
    command: name,
    arguments: { requestId: crypto.randomUUID(), expectedRevision, ...args },
  });
}
const entry = {
  beverage: { id: "wine" },
  action: { add: { quantity: 1, volumeMl: 750, locationId: "garage" } },
};
const move = (quantity: number, match: object = {}) => ({
  target: { quantity, match: { beverageId: "wine", ...match } },
  action: { set: { locationId: "empty" } },
});

await test("selection ignores entry boundaries and purchases and honours an explicit subset", async (t) => {
  for (const together of [true, false]) {
    const { ctx, raw } = fixture(t);
    let revision: string | null = "change";
    for (let i = 0; i < (together ? 1 : 6); i += 1) {
      const saved = await executeCommand(
        ctx,
        command("register_bottles", revision, {
          entries: [
            { ...entry, action: { add: { ...entry.action.add, quantity: together ? 6 : 1 } } },
          ],
        }),
      );
      revision = saved.revision;
    }
    const eligible = raw
      .prepare(
        "select id from cellar_bottles where site_id='personal' and beverage_id='wine' and reserved_for is null order by id",
      )
      .all()
      .map((r) => String(r["id"]));
    assert.equal(eligible.length, 6);
    raw
      .prepare(`update cellar_bottles set purchase_json='{"seller":"PRIVATE"}' where id=?`)
      .run(eligible[1] ?? null);
    const subset = eligible.slice(1).toReversed();
    const request = command("change_bottles", revision, {
      changes: [move(2, { withinBottleIds: subset })],
    });
    const receipt = await executeCommand(ctx, request);
    assert.deepEqual(receipt.results, [
      { selection: "allocated", bottleIds: eligible.slice(1, 3) },
    ]);
    assert.deepEqual(
      raw
        .prepare("select id from cellar_bottles where location_id='empty' order by id")
        .all()
        .map((r) => r["id"]),
      eligible.slice(1, 3),
    );
    assert.deepEqual(await executeCommand({ ...ctx, client: "mcp" }, request), receipt);
    assert.deepEqual((await readReceipt(ctx, request.arguments.requestId)).result, receipt);
    await assert.rejects(
      executeCommand(
        ctx,
        command("change_bottles", receipt.revision, {
          changes: [move(4, { locationId: "garage", withinBottleIds: subset })],
        }),
      ),
      /unavailable/u,
    );
  }
});
await test("match checks all candidates, protected stock and overlapping requests before committing", async (t) => {
  const { ctx, raw } = fixture(t);
  raw.exec(`update cellar_bottles set beverage_id='wine',location_id='garage',volume_ml=750 where site_id='personal';
 insert into cellar_bottles(site_id,id,beverage_id,location_id,volume_ml,details_json) values
 ('personal','serial','wine','garage',750,'{"identifiers":[{"scope":"instance","scheme":"label","value":"7"}]}'),
 ('personal','zzz','wine','garage',750,'{"lot":"B"}')`);
  const change = async (...changes: object[]) =>
    executeCommand(ctx, command("change_bottles", "change", { changes }));
  await assert.rejects(change(move(1)), /ambiguous/u);
  await assert.rejects(change(move(2, { lot: null })), /unavailable/u);
  await assert.rejects(change(move(1, { volumeMl: 375 })), /unavailable/u);
  await assert.rejects(change(move(1, { lot: "B" }), move(1, { lot: "B" })), /ambiguous/u);
  await assert.rejects(
    change({ ...move(1, { lot: null }), action: { set: { purchase: { seller: "owner" } } } }),
    /invalid/u,
  );
  const receipt = await change(move(1, { lot: null, volumeMl: 750 }), move(1, { lot: "B" }));
  assert.deepEqual(
    receipt.results.map((r) => r.bottleIds),
    [["two"], ["zzz"]],
  );
});
await test("inline registration rolls back as one entry and maps errors to the public position", async (t) => {
  const { ctx, raw } = fixture(t);
  const request = command("register_bottles", "change", {
    entries: [
      { ...entry, beverage: { create: { name: "Red" } } },
      { beverage: { id: "wine" }, action: { identify: { bottleIds: ["one"] } } },
    ],
  });
  await assert.rejects(executeCommand(ctx, request), { index: 1, member: 0, message: "stale" });
  assert.equal(
    raw.prepare("select count(*) n from cellar_beverages where name='Red'").get()?.["n"],
    0,
  );
  await assert.rejects(
    executeCommand(
      ctx,
      command("register_bottles", "change", {
        entries: [{ beverage: null, action: { identify: { bottleIds: ["two"] } } }],
      }),
    ),
    /invalid/u,
  );
  const saved = await executeCommand(
    ctx,
    command("register_bottles", "change", {
      entries: [
        { ...entry, beverage: { create: { name: "Red" } } },
        { beverage: { id: "wine" }, action: { identify: { bottleIds: ["two"] } } },
      ],
    }),
  );
  assert.equal(saved.results[0]?.beverageIds?.length, 1);
  assert.equal(saved.results[0]?.bottleIds?.length, 1);
  assert.deepEqual(saved.results[1], { selection: "exact", bottleIds: ["two"] });
});
await test("a move receipt omits unchanged targets even when the next note concerns both bottles", async (t) => {
  const { ctx, read } = fixture(t);
  const bottleIds = ["one", "two"];
  const moved = await executeCommand(
    ctx,
    command("change_bottles", "change", {
      changes: [{ target: { bottleIds }, action: { set: { locationId: "garage" } } }],
    }),
  );
  assert.deepEqual(moved.results, [{ selection: "exact", bottleIds: ["two"] }]);
  const subjects = bottleIds.map((id) => ({ type: "bottle", id }));
  const note = await executeCommand(
    ctx,
    command("annotate", moved.revision, {
      entries: [{ note: { text: "Both checked", subjects } }],
    }),
  );
  const { data } = await read(["annotations"]);
  assert.deepEqual(
    data.annotations?.find((a) => a.id === note.results[0]?.annotationIds?.[0])?.subjects,
    subjects,
  );
});
await test("request lookup preserves empty entries, historical revision, owner scope and command identity", async (t) => {
  const { ctx } = fixture(t);
  const request = command("edit_locations", "change", {
    changes: [{ rename: { id: "garage", name: "Garage" } }],
  });
  const { requestId } = request.arguments;
  assert.equal((await readReceipt(ctx, requestId)).result, null);
  const noop = await executeCommand(ctx, request);
  assert.deepEqual(noop.results, [{ locationIds: [] }]);
  assert.equal(noop.revision, "change");
  const other = command("edit_beverages", "change", { changes: [{ create: { name: "Red" } }] });
  const later = await executeCommand(ctx, other);
  const lookup = await readReceipt(ctx, requestId);
  assert.equal(lookup.revision, later.revision);
  assert.deepEqual(lookup.result, noop);
  assert.deepEqual(await executeCommand(ctx, request), noop);
  other.arguments.requestId = requestId;
  await assert.rejects(executeCommand(ctx, other), /retryConflict/u);
  const foreign = { ...ctx, scope: { userId: "foreign", siteId: "other", subject: "dev:alice" } };
  assert.equal((await readReceipt(foreign, requestId)).result, null);
});
await test("evidence is optional, independent per entry, reusable and guarded in the commit", async (t) => {
  const { ctx, raw, read } = fixture(t);
  async function upload() {
    const { captureId, selection } = await stagePhotos(
      ctx,
      crypto.randomUUID(),
      files,
      null,
      "retain",
      skipReading,
    );
    return { captureId, selectionVersion: selection.version };
  }
  const a = await upload(),
    b = await upload();
  const save = (revision: string | null) =>
    command("register_bottles", revision, {
      entries: [{ ...entry, evidence: a }, entry, { ...entry, evidence: b }],
    });
  const first = save("change");
  const one = await executeCommand(ctx, first);
  const two = await executeCommand(ctx, save(one.revision));
  const links = (await read(["evidence"])).data.evidence;
  for (const [i, source] of [a, b].entries()) {
    const at = i * 2;
    assert.deepEqual(links?.find((row) => row.captureId === source.captureId)?.bottleIds, [
      one.results[at]?.bottleIds?.[0],
      two.results[at]?.bottleIds?.[0],
    ]);
  }
  raw
    .prepare("update cellar_evidence set withdrawn_at=CURRENT_TIMESTAMP where capture_id=?")
    .run(b.captureId);
  await assert.rejects(executeCommand(ctx, save(two.revision)), { message: "stale", index: 2 });
  assert.equal((await read([])).revision, two.revision);
  assert.deepEqual(await executeCommand(ctx, first), one);
});
await test("a legacy request can only recover its exact settled result", async (t) => {
  const { ctx } = fixture(t);
  const old = { requestId: crypto.randomUUID(), expectedRevision: "change", actions: [] };
  await assert.rejects(replayChange(ctx, old), /unsettled/u);
  const ack = await writeChange(ctx, old);
  assert.deepEqual(await replayChange(ctx, old), ack);
  await assert.rejects(replayChange(ctx, { ...old, expectedRevision: null }), /retryConflict/u);
  assert.equal((await readReceipt(ctx, old.requestId)).result, null);
});

await test("overlap with an exact target rejects either end of the candidate order", async (t) => {
  const { ctx, raw } = fixture(t);
  raw.exec(
    "update cellar_bottles set beverage_id='wine',reserved_for=null,position=null,volume_ml=750,location_id='garage' where site_id='personal'",
  );
  for (const id of ["two", "one"]) {
    const exact = { target: { bottleIds: [id] }, action: { remove: { outcome: "consumed" } } };
    await assert.rejects(
      executeCommand(ctx, command("change_bottles", "change", { changes: [move(1), exact] })),
      /ambiguous/u,
    );
  }
});
await test("retakes only link the selected originals, even when reusing a capture", async (t) => {
  const { ctx, read } = fixture(t);
  const first = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    skipReading,
  );
  const { captureId } = first;
  const add = async (selectionVersion: string, revision: string | null) =>
    executeCommand(
      ctx,
      command("register_bottles", revision, {
        entries: [{ ...entry, evidence: { captureId, selectionVersion } }],
      }),
    );
  const a = await add(first.selection.version, "change");
  const next = await stagePhotos(ctx, crypto.randomUUID(), files.slice(1, 2), captureId, "retain", {
    ...skipReading,
    version: first.selection.version,
  });
  const b = await add(next.selection.version, a.revision);
  const photos = (await read(["evidence"])).data.evidence;
  for (const [upload, receipt] of [
    [first, a],
    [next, b],
  ] as const) {
    const ids = receipt.results[0]?.bottleIds;
    assert.ok(ids?.[0] !== undefined);
    const [id] = upload.evidenceIds;
    assert.deepEqual(photos?.find((photo) => photo.id === id)?.bottleIds, ids);
    assert.deepEqual((await browserPhotoLinks(ctx.db, ctx.scope, ids[0], false)).data.evidence, [
      { id, bottleIds: ids },
    ]);
  }
});
await test("after withdrawal an existing command link permits only a full replacement", async (t) => {
  const { ctx } = fixture(t);
  const { captureId, selection, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  await executeCommand(
    ctx,
    command("register_bottles", "change", {
      entries: [{ ...entry, evidence: { captureId, selectionVersion: selection.version } }],
    }),
  );
  for (const photoId of evidenceIds)
    await decidePhoto(ctx, { photoId, action: "removeWithReadings", readingIds: [] });
  const replace = async (append: boolean) =>
    stagePhotos(ctx, crypto.randomUUID(), files, captureId, "retain", {
      ...skipReading,
      version: selection.version,
      append,
    });
  await assert.rejects(replace(true), /stale|unavailable/u);
  assert.equal((await replace(false)).captureId, captureId);
});

await test("a region follows the reviewed order after a front retake and links only its own view", async (t) => {
  const { ctx, read } = fixture(t);
  const { captureId, selection } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const replaceId = selection.ids[0];
  assert.ok(replaceId !== undefined);
  const { selection: next } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    captureId,
    "retain",
    { mode: "read", append: false, version: selection.version, replaceId },
  );
  const { readingId } = next;
  assert.ok(readingId !== null);
  const regions = [1, 2].map((image_index) => ({ image_index, x: 1, y: 1, width: 90, height: 90 }));
  assert.ok(
    await publishReading(ctx, readingId, async () => ({
      model: "fixture",
      extractorId: "test",
      result: {
        ...labelExtractionFixture(),
        raw_text_by_image: regions.map(({ image_index }) => ({
          image_index,
          text: "Red",
          notes: [],
        })),
        subjects: regions.map((region) => ({ name: "Red", regions: [region], uncertainties: [] })),
      },
    })),
  );
  const evidence = { captureId, selectionVersion: next.version, readingId };
  const entries = regions.map((region) => ({
    ...entry,
    beverage: null,
    evidence: { ...evidence, region },
  }));
  const save = async (rows: object[]) =>
    executeCommand(ctx, command("register_bottles", "change", { entries: rows }));
  await assert.rejects(
    save([
      entries[0] ?? {},
      { ...entry, evidence: { ...evidence, region: { ...regions[1], width: 80 } } },
    ]),
    { message: "stale", index: 1 },
  );
  const ack = await save([...entries, { ...entry, evidence }]);
  const { data } = await read(["evidence", "operations"]);
  for (const [i, id] of next.ids.entries()) {
    assert.deepEqual(data.evidence?.find((row) => row.id === id)?.bottleIds, [
      ack.results[i]?.bottleIds?.[0],
      ack.results[2]?.bottleIds?.[0],
    ]);
  }
  assert.partialDeepStrictEqual(data.operations?.at(-1)?.changes, [
    { evidenceIds: next.ids.slice(0, 1) },
    { evidenceIds: next.ids.slice(1) },
    { evidenceIds: next.ids },
  ]);
});

await test("a missing retained note citation reports the public entry and rolls back prior notes", async (t) => {
  const { ctx, read } = fixture(t);
  const note = { text: "A choice" };
  const request = command("annotate", "change", {
    entries: [{ note }, { note: { ...note, evidence: { captureId: crypto.randomUUID() } } }],
  });
  await assert.rejects(executeCommand(ctx, request), { message: "stale", index: 1 });
  assert.equal((await read([])).revision, "change");
  assert.equal((await readReceipt(ctx, request.arguments.requestId)).result, null);
});

const exactChange = (id: string, change: object) => ({
  target: { bottleIds: [id] },
  action: change,
});
await test("a paired Drink correction is atomic and cannot supersede a later departure", async (t) => {
  const { ctx, raw, read } = fixture(t);
  const drink = { remove: { outcome: "consumed" } };
  const save = async (revision: string | null, ...changes: object[]) =>
    executeCommand(ctx, command("change_bottles", revision, { changes }));
  const first = await save("change", exactChange("two", drink));
  const undo = exactChange("two", { restore: { corrects: first.revision } });
  await assert.rejects(save(first.revision, undo, exactChange("one", drink)));
  assert.equal(
    raw.prepare("select status from cellar_bottles where id='two'").get()?.["status"],
    "consumed",
  );
  const corrected = await save(
    first.revision,
    undo,
    exactChange("one", { remove: { outcome: "consumed", releaseReservation: true } }),
  );
  assert.deepEqual(corrected.results, [
    { selection: "exact", bottleIds: ["two"] },
    { selection: "exact", bottleIds: ["one"] },
  ]);
  const later = await save(corrected.revision, exactChange("two", drink));
  await assert.rejects(save(later.revision, undo), { message: "invalid", index: 0 });
  const history = (await read(["operations"])).data.operations;
  assert.partialDeepStrictEqual(history?.at(-1)?.changes, [{ selection: "exact", id: "two" }]);
});

await test("a merge without a survivor edit lists only the deleted beverage in beverageIds", async (t) => {
  const { ctx, raw, read } = fixture(t);
  raw.exec(
    "INSERT INTO cellar_beverages(site_id,id,name) VALUES ('personal','duplicate','Test red')",
  );
  const merged = await executeCommand(
    ctx,
    command("repair_beverages", "change", {
      action: { merge: { intoId: "wine", fromIds: ["duplicate"] } },
    }),
  );
  assert.deepEqual(merged.results, [{ beverageIds: ["duplicate"] }]);
  assert.deepEqual(
    (await read(["beverages"])).data.beverages?.map((b) => b.id),
    ["wine"],
  );
});

await test("a merge reports indirect assignments and note subjects, and blocks referenced deletion", async (t) => {
  const { ctx, read } = fixture(t);
  const add = await executeCommand(
    ctx,
    command("register_bottles", "change", {
      entries: [{ ...entry, beverage: { create: { name: "Duplicate" } } }],
    }),
  );
  const id = add.results[0]?.beverageIds?.[0];
  const note = await executeCommand(
    ctx,
    command("annotate", add.revision, {
      entries: [{ note: { text: "Tasting", subjects: [{ type: "beverage", id }] } }],
    }),
  );
  const repair = async (action: object) =>
    executeCommand(ctx, command("repair_beverages", note.revision, { action }));
  await assert.rejects(repair({ delete: { ids: [id] } }));
  const merge = await repair({ merge: { intoId: "wine", fromIds: [id], name: "Merged" } });
  assert.deepEqual(merge.results, [
    {
      beverageIds: [id, "wine"],
      bottleIds: add.results[0]?.bottleIds,
      annotationIds: note.results[0]?.annotationIds,
    },
  ]);
  const { data } = await read(["beverages", "annotations", "bottles"]);
  assert.deepEqual(
    data.beverages?.map((b) => b.name),
    ["Merged"],
  );
  assert.equal(
    data.bottles?.find((b) => b.id === add.results[0]?.bottleIds?.[0])?.beverageId,
    "wine",
  );
  assert.deepEqual(
    data.annotations?.find((a) => a.id === note.results[0]?.annotationIds?.[0])?.subjects,
    [{ type: "beverage", id: "wine" }],
  );
});
