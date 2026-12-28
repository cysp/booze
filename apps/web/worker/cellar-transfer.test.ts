// oxlint-disable import/max-dependencies -- Integration across offline recovery, D1 and both writer namespaces.
import { backup, DatabaseSync } from "node:sqlite";
import { exportOwner } from "../scripts/cellar-transfer/export.ts";
import { replayExport } from "../scripts/recognition-replay.ts";
import { readExport, manifest, sha } from "../scripts/cellar-transfer/format.ts";
import { publishReading, reviewReading } from "./cellar-reading.ts";

import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { asD1, createdIds, migratedDatabase } from "./d1-support.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import { multipartBucket } from "./multipart-support.ts";
import { cleanup, files, skipReading } from "./cellar-media-support.ts";
import { decidePhoto, loadPhoto, stagePhotos } from "./cellar-media.ts";
import { contentDigest, additionFingerprint } from "../shared/addition-operation.ts";
import { lookupId } from "../shared/cellar-capture.ts";
import { cellarWrite } from "../shared/cellar-change.ts";
import { writeChange } from "./cellar-writer.ts";
import { cellarReader } from "./cellar-reader.ts";
const scope = { siteId: "s", userId: "u", subject: "dev:Owner" };
function fixture(t: TestContext) {
  const raw = migratedDatabase();
  t.after(() => {
    raw.close();
  });
  const storage = multipartBucket();
  const db = createD1Client(asD1(raw));
  const ctx = { db, scope, bucket: storage.bucket };

  raw.exec(`
    insert into users(id,clerk_user_id) values('u','dev:Owner'),('other','dev:owner');
    insert into sites(id,name) values('s','Personal');
    insert into site_memberships(site_id,user_id,role) values('s','u','owner');
  `);
  return { raw, ctx, storage, read: cellarReader(db, scope) };
}

function destination(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "cellar-export-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return path.join(dir, "owner");
}

await test("owner export requires the exact owner, an isolated site and a known schema", async (t) => {
  const a = fixture(t);
  await assert.rejects(
    exportOwner(a.raw, { ...scope, subject: "dev:owner" }, a.ctx.bucket, destination(t)),
    { status: 403 },
  );
  for (const [change, reason] of [
    ["create table unexpected(id text)", /Unmapped/u],
    ["insert into sites(id,name) values('b','Another')", /Isolate/u],
  ] as const) {
    const copy = fixture(t);
    copy.raw.exec(change);
    await assert.rejects(exportOwner(copy.raw, scope, copy.ctx.bucket, destination(t)), reason);
  }
});

// Model the retained records at rest. The current beverage differs from the old receipt.
async function imported(t: TestContext) {
  const a = fixture(t);
  const { raw, ctx } = a;
  const file = files[0];
  assert.ok(file);
  const bytes = await file.arrayBuffer();

  const { captureId, evidenceIds } = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    [file],
    null,
    "retain",
    skipReading,
  );
  // Historical imports predate explicit view order and retention metadata.
  raw.exec(
    "update cellar_evidence set details_json=json_remove(details_json,'$.selection','$.keptReading','$.guide','$.origin') where source='photo'",
  );
  const readingId = crypto.randomUUID();
  const imageText = {
    generatedAt: "2026-02-10T00:00:00Z",
    models: { combiner: "legacy", extractors: { one: "a", two: "b", three: "c" } },
    combined: {
      model_role: "combiner",
      canonical_label_text_lines: ["Saved transcription"],
      canonical_fields: {},
      field_disagreements: [],
      human_review_reasons: [],
      requires_human_review: false,
      overall_confidence: 0.8,
    },
    extractors: {
      one: labelExtractionFixture(),
      two: labelExtractionFixture(),
      three: {
        ...labelExtractionFixture(),
        raw_text_by_image: [{ image_index: 2, text: "PRIVATE invalid position", notes: [] }],
      },
    },
  };

  raw.exec(`
    insert into wine_vintages(id,site_id,base_name,display_name,vintage_status,vintage_label) values('v','s','Red','Red','non_vintage','NV');
    insert into bottles(id,site_id,wine_vintage_id,status) values('2','s','v','in_stock');
    insert into cellar_beverages(site_id,id,name) values('s','v','Red');
    insert into cellar_bottles(site_id,id,beverage_id,purchase_json) values('s','2','v','{"seller":"PRIVATE"}');
    insert into bottle_captures(id,site_id,user_id,status,imported_bottle_ids_json) values('old','s','u','imported','["2"]');
    insert into image_assets(id,site_id,r2_key,content_type,size_bytes,sha256,uploaded_by_user_id) values('asset','s','label','image/png',${bytes.byteLength},'${await contentDigest(bytes)}','u');
    insert into bottle_capture_images(capture_id,image_asset_id,sort_order) values('old','asset',0);
    insert into bottle_capture_runs(id,capture_id,status,import_result_json,import_candidate_json,extractor_version,prompt_version,schema_version,extraction_r2_key,extraction_content_type,extraction_size_bytes)
    values('run','old','imported','{"wineVintageId":"w","bottleIds":["2"]}','{"rawSuggestion":"SECRET"}','legacy','p1','s1','review','application/json',107);
    insert into stock_operations(site_id,user_id,operation_id,request_json,before_json,after_json,undo_of) values('s','u','move','{}','["a"]','["b"]',null),('s','u','undo','{}','["b"]','["a"]','move');
  `);
  raw
    .prepare(
      "insert into cellar_evidence(site_id,id,source,capture_id,details_json) values('s',?,'import',?,?)",
    )
    .run(
      captureId,
      captureId,
      JSON.stringify({
        original: "old",
        images: [{ id: evidenceIds[0], asset: "asset", order: 0 }],
        runs: [{ run: "run", id: readingId, recordedBytes: 107, observedBytes: 100 }],
      }),
    );
  raw
    .prepare(
      "insert into cellar_evidence(site_id,id,source,capture_id,sequence,ordinal,details_json,ready_at) values('s',?,'reading',?,2,0,?,current_timestamp)",
    )
    .run(
      readingId,
      captureId,
      JSON.stringify({
        evidenceIds,
        extractorId: "legacy",
        promptVersion: "p1",
        schemaVersion: "s1",
        result: {
          model_role: "combiner",
          canonical_label_text_lines: imageText.combined.canonical_label_text_lines,
          raw_text_by_image: [],
          warnings: ["Unavailable image"],
          imageText,
        },
      }),
    );
  raw
    .prepare(
      "insert into cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,capture_id,effects_json) values('s','baseline','u','import','first','import',0,1,?,?)",
    )
    .run(
      captureId,
      JSON.stringify([
        {
          type: "bottle",
          id: "2",
          index: 0,
          captureId,
          before: null,
          after: { status: "inStock", beverageId: "v", purchase: { seller: "PRIVATE" } },
        },
      ]),
    );
  return { ...a, bytes };
}

await test("old request IDs and claimed photos cannot create stock again", async (t) => {
  const a = await imported(t);
  const retry = crypto.randomUUID();
  a.raw
    .prepare(
      "insert into cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision) values('s','old','u','legacy',?,'retired',0)",
    )
    .run(await additionFingerprint(retry));
  a.raw
    .prepare(
      "insert into cellar_evidence(site_id,id,source,request_fingerprint,ordinal) values('s','old','legacy-retry',?,0)",
    )
    .run(await additionFingerprint([scope.userId, retry]));
  const { data, revision } = await a.read(["evidence", "operations"]);
  assert.equal(data.operations?.[0]?.imported, true);
  assert.equal(data.operations?.length, 1);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE/u);
  const image = data.evidence?.[0];
  assert.ok(image);
  assert.deepEqual(image.bottleIds, ["2"]);
  assert.deepEqual((await loadPhoto(a.ctx, image.id)).bytes, a.bytes);
  const change = {
    expectedRevision: revision,
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  };
  await assert.rejects(
    writeChange(a.ctx, cellarWrite.parse({ ...change, requestId: retry })),
    /retryConflict/u,
  );
  await assert.rejects(
    stagePhotos(a.ctx, retry, files, null, "retain", skipReading),
    /unavailable/u,
  );
  await assert.rejects(
    writeChange(
      a.ctx,
      cellarWrite.parse({ ...change, requestId: crypto.randomUUID(), captureId: image.captureId }),
    ),
    /captureClaimed/u,
  );

  assert.equal((await a.read(["bottles"])).revision, revision);
});

await test("owner export preserves the original identification, correction, reversal and private purchase", async (t) => {
  const a = await imported(t);
  const directory = destination(t);
  await exportOwner(a.raw, scope, a.ctx.bucket, directory);
  const copy = readExport(directory);
  assert.equal(copy.revision, "baseline");
  assert.equal(copy.effects[0]?.revision, 1);
  assert.equal(copy.data.bottles.find((b) => b.id === "2")?.beverageId, "v");
  assert.equal(
    copy.legacy["bottle_capture_runs"]?.[0]?.["import_result_json"],
    '{"wineVintageId":"w","bottleIds":["2"]}',
  );
  assert.ok(copy.legacy["stock_operations"]?.some((o) => o["undo_of"] === "move") === true);
  assert.equal(copy.data.purchases[0]?.purchase.seller, "PRIVATE");
  assert.equal(copy.provenance[0]?.promptVersion, "p1");

  assert.partialDeepStrictEqual(copy.imports[0]?.details, {
    runs: [{ recordedBytes: 107, observedBytes: 100 }],
  });
  assert.doesNotMatch(
    readFileSync(path.join(directory, "cellar.json"), "utf8"),
    /SECRET|dev:Owner|fingerprint|rawResponse|upload_id/u,
  );
  const photo = copy.data.evidence[0];
  assert.ok(photo);
  writeFileSync(path.join(directory, "originals", photo.id), new Uint8Array(photo.sizeBytes));
  assert.throws(() => readExport(directory), /Damaged original/u);
  a.storage.objects.clear();
  const missing = destination(t);
  await assert.rejects(exportOwner(a.raw, scope, a.ctx.bucket, missing), /Missing retained/u);
  assert.equal(existsSync(path.join(missing, "manifest.json")), false);
});

await test("corroborated combined text is readable without per-image claims or private extractor data", async (t) => {
  const a = await imported(t);
  const { data } = await a.read(["readings"]);
  const r = data.readings?.[0];
  assert.ok(r?.ready === true);
  assert.deepEqual(r.lines, ["Saved transcription"]);
  assert.deepEqual(r.images, []);
  assert.equal(r.subjects, null);
  assert.match(JSON.stringify(r.warnings), /image/iu);
  const review = await reviewReading(a.ctx, r.id);
  assert.partialDeepStrictEqual(review, {
    current: true,
    result: { canonical_label_text_lines: ["Saved transcription"] },
  });
  assert.doesNotMatch(JSON.stringify([data, review]), /PRIVATE|SECRET|imageText/u);
  const dir = destination(t);
  await exportOwner(a.raw, scope, a.ctx.bucket, dir);
  const copy = readExport(dir);
  assert.match(JSON.stringify(copy.provenance), /PRIVATE invalid position/u);
  const [score] = replayExport(dir, {
    catalogue: [],
    earlier: [],
    cases: [
      {
        reading: r.id,
        family: "combined",
        split: "development",
        sample: "ordinary",
        visible: null,
        acceptable: null,
      },
    ],
  });
  assert.equal(score?.excluded, "combined transcription only");
  assert.doesNotMatch(JSON.stringify(copy), /SECRET/u);
});

await test("an orphaned reading or a lost import link must not produce a complete export", async (t) => {
  for (const change of [
    "delete from cellar_evidence where source='photo'",
    "delete from cellar_evidence where source='reading'",
    "delete from cellar_evidence where source='import'",
  ]) {
    const a = await imported(t);
    a.raw.exec(change);
    const out = destination(t);
    await assert.rejects(
      exportOwner(a.raw, scope, a.ctx.bucket, out),
      /Incomplete|Missing|Unresolved/u,
    );
    assert.equal(existsSync(path.join(out, "manifest.json")), false);
  }
});

async function frozenExport(t: TestContext, a: ReturnType<typeof fixture>) {
  const directory = destination(t);
  const file = directory + ".sqlite";
  await backup(a.raw, file);
  const frozen = new DatabaseSync(file, { readOnly: true });
  try {
    await exportOwner(frozen, scope, a.ctx.bucket, directory);
    return directory;
  } finally {
    frozen.close();
  }
}
await test("archive counts and links include void bottles and their private facts", async (t) => {
  const a = fixture(t);
  a.raw.exec(`
    INSERT INTO cellar_beverages(site_id,id,name) VALUES ('s','release','Old');
    INSERT INTO cellar_bottles(site_id,id,status,beverage_id,purchase_json) VALUES
      ('s','visible','inStock','release',null), ('s','hidden','void','release','{"seller":"PRIVATE"}');
    INSERT INTO cellar_annotations(site_id,id,author,kind,body_json) VALUES
      ('s','shared','Owner','note','{"text":"shared"}'), ('s','window','Owner','assessment','{"drinkingWindow":{"fromYear":2021}}');
    INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id) VALUES
      ('s','shared',0,'hidden'), ('s','shared',1,'visible'), ('s','window',0,'hidden');
  `);
  const directory = await frozenExport(t, a);
  const { data } = readExport(directory);
  assert.deepEqual(
    data.bottles.map((b) => [b.id, b.beverageId, b.status]),
    [
      ["hidden", "release", "void"],
      ["visible", "release", "inStock"],
    ],
  );
  assert.deepEqual(
    data.annotations.find((n) => n.id === "shared")?.subjects.map((s) => s.id),
    ["hidden", "visible"],
  );
  assert.deepEqual(data.purchases, [{ id: "hidden", purchase: { seller: "PRIVATE" } }]);
  assert.deepEqual(data.assessments[0]?.subject, { type: "bottle", id: "hidden" });
  const info = manifest.parse(
    JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8")),
  );
  assert.equal(info.revision, null);
  assert.equal(info.format, "booze-owner-v2");
  assert.partialDeepStrictEqual(info.coverage, {
    bottles: 2,
    annotations: 2,
    purchases: 1,
    assessments: 1,
  });
});

await test("reading completion at the same revision, saved regions, pending work and deliberate erasure survive export", async (t) => {
  const a = fixture(t);
  const { captureId, evidenceIds, selection } = await stagePhotos(
    a.ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    { mode: "read", append: false, version: null },
  );
  const { readingId } = selection;
  assert.ok(readingId !== null);
  const pending = await frozenExport(t, a);
  const first = readExport(pending);
  assert.equal(first.data.readings.find((r) => r.id === readingId)?.ready, false);
  const region = { image_index: 2, x: 60, y: 10, width: 30, height: 40 };
  await publishReading(a.ctx, readingId, async () => ({
    extractorId: "fixture",
    model: "fixture",
    result: {
      ...labelExtractionFixture(),
      raw_text_by_image: [{ image_index: 2, text: "Producer Reserve 2020", notes: [] }],
      subjects: [{ name: "Producer Reserve 2020", regions: [region], uncertainties: [] }],
    },
  }));
  const completed = await frozenExport(t, a);
  const second = readExport(completed);
  assert.equal(second.revision, first.revision);
  assert.equal(second.data.readings.find((r) => r.id === readingId)?.ready, true);
  assert.equal(second.provenance.find((r) => r.id === readingId)?.schemaVersion, "cellar-v1");
  const results = replayExport(completed, {
    catalogue: [
      {
        beverage: { id: "repeat", name: "Producer Reserve", details: { vintage: 2020 } },
        derivedFrom: [],
      },
    ],
    earlier: [],
    cases: [
      {
        reading: readingId,
        family: "Reserve",
        split: "development",
        sample: "ordinary",
        visible: "Producer Reserve 2020",
        acceptable: ["repeat"],
      },
    ],
  });
  assert.equal(results[0]?.offer, "correct");
  assert.equal(results[0]?.absent, "withheld");
  await writeChange(
    a.ctx,
    cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: second.revision,
      actions: [
        {
          type: "note",
          kind: "create",
          fields: { text: "saved for review", evidence: { captureId, readingId, region } },
        },
      ],
    }),
  );
  const photoId = evidenceIds[1];
  assert.ok(photoId !== undefined);
  await decidePhoto(a.ctx, { action: "removeWithReadings", photoId, readingIds: [readingId] });
  const out = destination(t);
  await exportOwner(a.raw, scope, a.ctx.bucket, out);
  const copy = readExport(out);
  assert.equal(copy.data.evidence.find((p) => p.id === photoId)?.removal, "removed");
  assert.equal(copy.provenance.find((r) => r.id === readingId)?.result, null);
  assert.ok(
    copy.data.annotations.some(
      (n) => n.kind === "note" && n.body.evidence?.region?.image_index === 2,
    ),
  );
  assert.equal(existsSync(path.join(out, "originals", photoId)), false);
});

const update = (id: string, fields: object) => ({
  kind: "update",
  type: "bottle",
  ids: [id],
  fields,
});

await test("reversing a legacy void recovers only the departure recorded on that registration", async (t) => {
  const a = fixture(t);
  const gift = { outcome: "gift", occurredOn: "2026-04-22" };
  const removed = { status: "removed", locationId: null, position: null, reservedFor: null };
  const consumed = { ...removed, status: "consumed" };
  // Old registrations carry the removal on the effect, never on the state
  // copied into the subsequent void. An imported registration can lack it.
  const registered = [
    { id: "gift", after: removed, removal: gift },
    { id: "unknown", after: removed },
    { id: "tasting", after: consumed, removal: { outcome: "consumed" } },
    { id: "mismatch", after: consumed, removal: gift },
  ].map((e, index) => ({ ...e, index, type: "bottle", before: null }));
  const ids = registered.map((e) => e.id);
  const voided = registered.map(({ id, index, after }) => ({
    id,
    index,
    type: "bottle",
    before: after,
    after: { ...after, status: "void" },
    void: { corrects: "registration", reason: "PRIVATE duplicate" },
  }));
  const record = a.raw.prepare(`insert into cellar_operations
    (site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json)
    values ('s',?,'u','http',?,'legacy',?,?,?)`);
  record.run("registration", "a", 0, 1, JSON.stringify(registered));
  record.run("voided", "b", 1, 2, JSON.stringify(voided));
  for (const id of ids)
    a.raw.prepare("insert into cellar_bottles(site_id,id,status) values('s',?,'void')").run(id);
  await writeChange(
    a.ctx,
    cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "voided",
      actions: [
        { kind: "update", type: "bottle", ids, fields: { restore: { corrects: "voided" } } },
      ],
    }),
  );
  const copy = readExport(await frozenExport(t, a));
  assert.deepEqual(
    copy.data.bottles.map((b) => [b.id, b.status, b.removal]),
    [
      ["gift", "removed", gift],
      ["mismatch", "consumed", null],
      ["tasting", "consumed", { outcome: "consumed" }],
      ["unknown", "removed", null],
    ],
  );
  assert.deepEqual(
    copy.effects.slice(0, 2).map((e) => e.changes),
    [registered, voided],
  );
});

await test("an owner export resolves deleted catalogue IDs through history and keeps the original photo and reviews", async (t) => {
  const a = await imported(t);
  const reading = (await a.read(["readings"])).data.readings?.[0];
  assert.ok(reading);
  const evidence = { captureId: reading.captureId, readingId: reading.id };
  const subject = { type: "beverage", id: { created: 0 } };
  const setup = await writeChange(
    a.ctx,
    cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: "baseline",
      actions: [
        { kind: "create", type: "beverage", fields: { name: "Canonical red" } },
        update("2", { expectedBeverageId: "v", beverageId: subject.id }),
        {
          kind: "create",
          type: "assessment",
          fields: { subject, drinkingWindow: { toYear: 2030 } },
        },
        {
          kind: "create",
          type: "note",
          fields: { subject: { type: "beverage", id: "v" }, text: "PRIVATE extraction", evidence },
        },
      ],
    }),
  );
  const [wine, review, note] = createdIds(setup);
  assert.ok(wine !== undefined && review !== undefined && note !== undefined);
  const original = await a.read(["assessments", "evidence", "readings", "annotations"]);
  const source = original.data.annotations?.find((row) => row.id === note);
  assert.ok(source);
  const deletion = cellarWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: original.revision,
    actions: [
      {
        kind: "update",
        type: "beverage",
        ids: ["v"],
        fields: { mergeInto: wine },
      },
    ],
  });
  const receipt = await writeChange(a.ctx, deletion);
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE extraction/u);
  const out = destination(t);
  await exportOwner(a.raw, scope, a.ctx.bucket, out);
  const bundle = readExport(out);
  const { data, effects } = bundle;
  assert.deepEqual(data.assessments, original.data.assessments);
  assert.deepEqual(data.evidence, original.data.evidence);
  assert.deepEqual(data.readings, original.data.readings);
  assert.equal(data.bottles.find((b) => b.id === "2")?.beverageId, wine);
  assert.deepEqual(data.evidence[0]?.bottleIds, ["2"]);
  assert.ok(!data.beverages.some((v) => v.id === "v"));
  const kept = data.annotations.find((n) => n.id === note);
  assert.deepEqual(kept, { ...source, subjects: [{ type: "beverage", id: wine }] });
  assert.doesNotMatch(JSON.stringify(data.operations), /PRIVATE extraction/u);
  assert.match(JSON.stringify(effects), /PRIVATE extraction/u);

  // Even a correctly checksummed archive must resolve the kept note's citation.
  assert.ok(kept?.kind === "note" && kept.body.evidence);
  kept.body.evidence.readingId = crypto.randomUUID();
  const json = JSON.stringify(bundle);
  const file = path.join(out, "manifest.json");
  const info = manifest.parse(JSON.parse(readFileSync(file, "utf8")));
  writeFileSync(path.join(out, "cellar.json"), json);
  writeFileSync(file, JSON.stringify({ ...info, dataSha256: sha(json) }));
  assert.throws(() => readExport(out), /Missing reading/u);

  // A missing assessment without a recorded deletion still invalidates the export.
  a.raw.exec("PRAGMA query_only=OFF");
  a.raw.prepare("DELETE FROM cellar_annotation_targets WHERE annotation_id=?").run(review);
  a.raw.prepare("DELETE FROM cellar_annotations WHERE id=?").run(review);
  await assert.rejects(
    exportOwner(a.raw, scope, a.ctx.bucket, destination(t)),
    /Missing historical subject/u,
  );
});

await test("reconstruct Christmas from exported revisions and dated evidence alone", async (t) => {
  const { raw: db, ctx } = fixture(t);
  const write = async (expectedRevision: string | null, actions: object[]) =>
    writeChange(
      ctx,
      cellarWrite.parse({ requestId: crypto.randomUUID(), expectedRevision, actions }),
    );
  const stock = { kind: "create", type: "bottle", fields: {} };
  const receipt = await write(
    null,
    Array.from({ length: 12 }, () => stock),
  );
  const ids = createdIds(receipt);
  const correction = { corrects: receipt.revision, reason: "six arrived" };

  const adjusted = await write(
    receipt.revision,
    ids.map((id, i) =>
      update(id, i < 6 ? { details: { arrivedOn: "2026-12-20" } } : { void: correction }),
    ),
  );
  const consumed = ids[0];
  assert.ok(consumed !== undefined);
  const departure = await write(adjusted.revision, [
    update(consumed, { removal: { outcome: "consumed", occurredOn: "2026-12-24" } }),
    stock,
  ]);
  const assessment = await write(departure.revision, [
    {
      kind: "create",
      type: "assessment",
      fields: { text: "PRIVATE tasting", subject: { type: "bottle", id: ids[1] } },
    },
  ]);
  await write(assessment.revision, [
    {
      kind: "update",
      type: "assessment",
      id: createdIds(assessment)[0],
      fields: { withdraw: { corrects: assessment.revision, reason: "wrong bottle" } },
    },
  ]);
  db.exec(
    "update cellar_operations set recorded_at=case revision when 1 then '2026-12-20' else '2027-01-02' end",
  );
  const out = destination(t);
  await exportOwner(db, scope, ctx.bucket, out);
  const { data, effects } = readExport(out);
  const then = new Map<string, string>();
  const removed = new Set<string>();
  const cutoff = "2026-12-25";
  for (const op of data.operations)
    for (const c of op.changes) {
      if (c.type === "bottle") {
        if (op.recordedAt.slice(0, 10) <= cutoff && c.after.status !== undefined)
          then.set(c.id, c.after.status);
        if (c.removal?.occurredOn !== undefined && c.removal.occurredOn <= cutoff)
          removed.add(c.id);
      }
    }
  const possible = data.bottles.filter((b) => b.status !== "void" && !removed.has(b.id));
  assert.equal([...then.values()].filter((status) => status === "inStock").length, 12);
  assert.equal(
    possible.filter((b) => b.details?.arrivedOn !== undefined && b.details.arrivedOn <= cutoff)
      .length,
    5,
  );
  assert.equal(possible.filter((b) => b.details?.arrivedOn === undefined).length, 1);
  assert.equal(data.assessments[0]?.current, false);
  assert.equal(effects[4]?.changes[0]?.["corrects"], effects[3]?.id);
  assert.equal(effects[4]?.changes[0]?.["reason"], "wrong bottle");
  assert.match(JSON.stringify(effects[4]?.changes[0]?.["before"]), /PRIVATE tasting/u);
});

async function looseImage(t: TestContext) {
  const a = fixture(t);
  const file = files[1];
  assert.ok(file);
  const bytes = await file.arrayBuffer();
  const asset = "../separate/棚";
  a.raw
    .prepare(
      "insert into image_assets(id,site_id,r2_key,content_type,size_bytes,sha256,uploaded_by_user_id) values(?,'s','private-object-key','image/png',?,?,'u')",
    )
    .run(asset, bytes.byteLength, await contentDigest(bytes));
  await a.storage.bucket.put("private-object-key", bytes, {
    httpMetadata: { contentType: "image/png" },
  });
  return { ...a, bytes, asset };
}
await test("unassigned originals survive only in the private archive with safe file names", async (t) => {
  const a = await looseImage(t);
  const dir = destination(t);
  await exportOwner(a.raw, scope, a.ctx.bucket, dir);
  const copy = readExport(dir);
  assert.equal(copy.data.evidence.length, 0);
  assert.equal(copy.data.readings.length, 0);
  assert.equal(copy.legacy["image_assets"]?.length, 1);
  assert.doesNotMatch(JSON.stringify(copy.data), /separate/u);
  assert.doesNotMatch(JSON.stringify(copy), /private-object-key/u);
  const filename = path.join(
    dir,
    "originals",
    "unassigned-" + (await contentDigest(new TextEncoder().encode(a.asset).buffer)),
  );
  assert.deepEqual(new Uint8Array(readFileSync(filename)), new Uint8Array(a.bytes));
  writeFileSync(filename, new Uint8Array(a.bytes.byteLength));
  assert.throws(() => readExport(dir), /Damaged original/u);
  const manifestPath = path.join(dir, "manifest.json");
  const info = manifest.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  info.files.pop();
  writeFileSync(manifestPath, JSON.stringify(info));
  assert.throws(() => readExport(dir), /Unassigned original inventory/u);
});
await test("a missing, altered or mistyped unassigned original prevents a complete archive", async (t) => {
  for (const fault of ["missing", "altered", "type", "size", "owner"]) {
    const a = await looseImage(t);
    if (fault === "missing") a.storage.objects.delete("private-object-key");
    if (fault === "altered")
      a.storage.objects.set("private-object-key", new ArrayBuffer(a.bytes.byteLength));
    if (fault === "type") a.raw.exec("update image_assets set content_type='image/jpeg'");
    if (fault === "size") a.raw.exec("update image_assets set size_bytes=size_bytes+1");
    if (fault === "owner") a.raw.exec("update image_assets set uploaded_by_user_id='other'");
    const out = destination(t);
    await assert.rejects(
      exportOwner(a.raw, scope, a.ctx.bucket, out),
      fault === "owner" ? /another user/u : /Missing original|Original mismatch/u,
    );
    assert.equal(existsSync(path.join(out, "manifest.json")), false);
  }
});

await test("export carries ordered selections and committed structured releases, excluding transport authority", async (t) => {
  const scopeFixture = fixture(t);
  const { ctx } = scopeFixture;
  const a = await stagePhotos(
    ctx,
    crypto.randomUUID(),
    files.slice(0, 1),
    null,
    "retain",
    skipReading,
  );
  const b = await stagePhotos(ctx, crypto.randomUUID(), files.slice(1), a.captureId, "retain", {
    mode: "read",
    append: true,
    version: a.evidenceIds[0] ?? null,
  });
  await writeChange(ctx, {
    requestId: crypto.randomUUID(),
    expectedRevision: null,
    captureId: a.captureId,
    actions: [
      {
        type: "beverage",
        kind: "create",
        fields: { name: "Estate", details: { vintage: "NV", edition: "Reserve" } },
      },
      {
        type: "bottle",
        kind: "create",
        quantity: 6,
        selectionVersion: b.evidenceIds[0],
        fields: { beverageId: { created: 0 } },
      },
    ],
  });
  const directory = await frozenExport(t, scopeFixture);
  const bundle = readExport(directory);
  assert.deepEqual(bundle.data.evidence[1]?.selection, {
    origin: "browser",
    ids: [...a.evidenceIds, ...b.evidenceIds],
    readingId: b.selection.readingId,
  });
  assert.partialDeepStrictEqual(
    bundle.data.beverages.find((v) => v.name === "Estate"),
    { details: { vintage: "NV", edition: "Reserve" } },
  );
  assert.doesNotMatch(JSON.stringify(bundle.data), /challenge|proof|uploadId/u);
  const reading = bundle.data.readings[0];
  assert.ok(reading);
  const file = path.join(directory, "manifest.json");
  const info = manifest.parse(JSON.parse(readFileSync(file, "utf8")));
  for (const invalid of [reading.evidenceIds.toReversed(), reading.evidenceIds.slice(1)]) {
    const json = JSON.stringify({
      ...bundle,
      data: { ...bundle.data, readings: [{ ...reading, evidenceIds: invalid }] },
    });
    writeFileSync(path.join(directory, "cellar.json"), json);
    writeFileSync(file, JSON.stringify({ ...info, dataSha256: sha(json) }));
    assert.throws(() => readExport(directory), /Invalid selected reading/u);
  }
});

await test("committed identification survives photo withdrawal", async (t) => {
  const a = fixture(t);
  const { captureId, evidenceIds } = await stagePhotos(
    a.ctx,
    crypto.randomUUID(),
    files,
    null,
    "retain",
    skipReading,
  );
  const [photoId] = evidenceIds;
  assert.ok(photoId !== undefined);
  const stock = await writeChange(a.ctx, {
    requestId: crypto.randomUUID(),
    expectedRevision: null,
    captureId,
    actions: [{ kind: "create", type: "bottle", quantity: 2, fields: {} }],
  });
  const ids = createdIds(stock);
  await writeChange(a.ctx, {
    requestId: crypto.randomUUID(),
    expectedRevision: stock.revision,
    captureId,
    actions: [
      { kind: "create", type: "beverage", fields: { name: "White" } },
      {
        kind: "update",
        type: "bottle",
        ids,
        selectionVersion: photoId,
        fields: { expectedBeverageId: null, beverageId: { created: 0 } },
      },
    ],
  });
  await decidePhoto(a.ctx, { action: "removeWithReadings", photoId, readingIds: [] });
  const { data } = readExport(await frozenExport(t, a));
  const white = data.beverages.find((v) => v.name === "White");
  assert.ok(white);
  assert.deepEqual(
    data.bottles
      .filter((b) => b.beverageId === white.id)
      .map((b) => b.id)
      .toSorted(),
    ids.toSorted(),
  );
  assert.equal(data.evidence[0]?.withdrawn, true);
});

await test("export keeps the committed scan claim without retaining any temporary evidence", async (t) => {
  const a = fixture(t);
  const { captureId } = await stagePhotos(a.ctx, lookupId(), files, null, "find", skipReading);
  const request = cellarWrite.parse({
    captureId,
    expectedRevision: null,
    requestId: crypto.randomUUID(),
    actions: [{ kind: "create", type: "bottle", quantity: 6, fields: {} }],
  });
  const saved = await writeChange(a.ctx, request);
  async function check() {
    const { data } = readExport(await frozenExport(t, a));
    assert.deepEqual(data.evidence, []);
    assert.deepEqual(data.readings, []);
    assert.deepEqual(data.bottles.map((b) => b.id).toSorted(), createdIds(saved).toSorted());
    assert.deepEqual(
      data.operations[0]?.changes.map((c) => c.type === "bottle" && c.captureId),
      Array.from({ length: 6 }, () => captureId),
    );
  }
  await check();
  await cleanup(a.ctx, "2999-01-01");
  assert.equal(a.storage.objects.size, 0);
  await check();
  assert.deepEqual(await writeChange(a.ctx, request), saved);
});
