import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { cellarWrite } from "../shared/cellar-change.ts";
import { bottleHistory } from "../shared/cellar-history.ts";
import { requirePersonalCellar } from "./api/auth.ts";
import { writeChange } from "./cellar-writer.ts";
import { cellarReader, readBottleHistory } from "./cellar-reader.ts";
import { asD1, seededCellar, createdIds } from "./d1-support.ts";

const create = { kind: "create", type: "location", fields: { name: "Fridge" } };
const add = { kind: "create", type: "bottle", fields: { locationId: { created: 0 } } };
const move = {
  kind: "update",
  type: "bottle",
  ids: ["two"],
  fields: { locationId: { created: 0 } },
};

const browser = (actions: object[], expectedRevision: string | null = "change") =>
  cellarWrite.parse({ requestId: crypto.randomUUID(), expectedRevision, actions });
async function fixture(t: TestContext) {
  const db = seededCellar(t);
  const adapter = asD1(db);
  const client = createD1Client(adapter);
  const scope = await requirePersonalCellar(client, "dev:Alice", {
    CELLAR_SITE_ID: "personal",
    CELLAR_OWNER_SUBJECT: "dev:Alice",
  });
  const context = { db: client, scope };
  const counts = () =>
    db
      .prepare(
        `select (select count(*) from cellar_operations) as receipts,(select count(*) from cellar_locations) as locations,(select count(*) from cellar_bottles) as bottles`,
      )
      .get();
  function afterBatch(sql: string, inventory = true) {
    const batch = adapter.batch.bind(adapter);
    t.mock.method(
      adapter,
      "batch",
      async (statements: D1PreparedStatement[]) => {
        const rows = await batch(statements);
        if (sql.length > 0) db.exec(sql);
        if (inventory)
          db.exec(
            "INSERT INTO cellar_operations(site_id,user_id,id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json) VALUES ('personal','person','later','http','later','later',1,2,'[{}]')",
          );
        return rows;
      },
      { times: 1 },
    );
  }
  function at(n: number) {
    const id = db
      .prepare("select id from cellar_operations where site_id='personal' and revision=?")
      .get(n)?.["id"];
    assert.ok(typeof id === "string");
    return id;
  }
  return { db, context, counts, afterBatch, at };
}

const bottleNote = (created: number) => ({
  kind: "create",
  type: "note",
  fields: { text: "Only the half bottle", subject: { type: "bottle", id: { created } } },
});
await test("a known six-pack reads only the revision, beverage and destination before commit", async (t) => {
  const { context } = await fixture(t);
  const batches = t.mock.method(context.db, "batch");
  const receipt = await writeChange(
    context,
    browser([
      {
        kind: "create",
        type: "bottle",
        quantity: 6,
        fields: { locationId: "garage", beverageId: "wine" },
      },
    ]),
  );
  assert.equal(createdIds(receipt).length, 6);
  assert.equal(batches.mock.calls[0]?.arguments[0].length, 3);
});

await test("quantities preserve submitted reference positions and stable physical IDs", async (t) => {
  const { context, db, counts } = await fixture(t);
  const multiple = {
    kind: "create",
    type: "bottle",
    quantity: 6,
    fields: { locationId: "garage" },
  };
  const initial = counts();
  for (const actions of [
    [multiple, bottleNote(0)],
    [{ ...multiple, fields: { bottleNumber: "123" } }],
    [
      {
        ...multiple,
        fields: {
          details: { identifiers: [{ scope: "instance", scheme: "serial", value: "123" }] },
        },
      },
    ],
  ])
    await assert.rejects(writeChange(context, browser(actions)), { message: "invalid" });
  await assert.rejects(writeChange(context, browser([{ ...multiple, quantity: 9999999 }])), {
    message: "limit",
  });
  assert.deepEqual(counts(), initial);
  const request = browser([
    multiple,
    { kind: "create", type: "bottle", fields: { netContent: { value: 375, unitCode: "MLT" } } },
    bottleNote(1),
  ]);
  const saved = await writeChange(context, request);
  assert.deepEqual(await writeChange(context, request), saved);
  const pack = createdIds(saved).slice(0, 6);
  assert.equal(pack.length, 6);
  assert.equal(new Set(pack).size, 6);
  const targets = db
    .prepare(
      "select b.volume_ml from cellar_annotation_targets t join cellar_bottles b on b.site_id=t.site_id and b.id=t.bottle_id where t.annotation_id=?",
    )
    .all(createdIds(saved)[7] ?? "");
  assert.deepEqual(
    targets.map((row) => row["volume_ml"]),
    [375],
  );
});

await test("exact replay survives later changes and still checks authority", async (t) => {
  const { context, db, at } = await fixture(t);
  const request = browser([create, move, add]);
  const result = await writeChange(context, request);
  assert.equal(result.results.length, 3);
  assert.equal(result.revision, at(2));
  assert.deepEqual(
    result.results.flatMap((r, i) => ("created" in r ? [i] : [])),
    [0, 2],
  );
  const rack = createdIds(result)[0];
  assert.ok(rack !== undefined);
  const newId = createdIds(result)[1];
  assert.ok(newId !== undefined);
  assert.notEqual(newId, request.requestId);
  assert.deepEqual(
    db
      .prepare("select id from cellar_bottles where location_id=? order by id")
      .all(rack)
      .map((r) => r["id"]),
    [newId, "two"].toSorted(),
  );
  assert.equal(
    db
      .prepare("select count(*) as n from cellar_operations where id=?")
      .get(result.revision ?? "")?.["n"],
    1,
  );
  await writeChange(context, browser([create], at(2)));
  assert.deepEqual(await writeChange(context, request), result);
  await assert.rejects(writeChange(context, { ...request, actions: [] }), /retryConflict/u);
  db.exec("DELETE FROM site_memberships WHERE site_id='personal'");
  await assert.rejects(writeChange(context, request), { status: 403 });
});

await test("a successful empty decision settles its key and stays out of history after stock changes", async (t) => {
  const { context, db } = await fixture(t);
  const request = browser([]);
  const receipt = await writeChange(context, request);
  assert.deepEqual(receipt, {
    results: [],
    revision: "change",
  });
  assert.deepEqual(await writeChange(context, request), receipt);

  await writeChange(context, browser([create]));
  assert.deepEqual(await writeChange(context, request), receipt);

  assert.equal(
    db
      .prepare("SELECT count(revision) AS n FROM cellar_operations WHERE site_id='personal'")
      .get()?.["n"],
    2,
  );
  await assert.rejects(writeChange(context, { ...request, expectedRevision: "other" }), {
    message: "retryConflict",
  });
});

await test("the commit checks current access, revision and actual targets after evaluation", async (t) => {
  for (const [sql, reason] of [
    ["DELETE FROM site_memberships WHERE site_id='personal'", "permission"],
    [
      "UPDATE cellar_bottles SET reserved_for='second' WHERE site_id='personal' AND id='two'",
      "stale",
    ],
    [
      "DELETE FROM cellar_annotation_targets WHERE site_id='personal' AND bottle_id='two'; DELETE FROM cellar_bottles WHERE site_id='personal' AND id='two'",
      "stale",
    ],
    ["", "stale"],
  ] as const) {
    const { context, counts, afterBatch } = await fixture(t);
    const initial = counts();
    // Change the underlying state after taking the validation snapshot, before commit.
    afterBatch(sql, reason === "stale");
    await assert.rejects(
      writeChange(context, browser([create, move])),
      reason === "permission" ? { status: 403 } : { message: reason },
    );
    assert.equal(counts()?.["locations"], initial?.["locations"]);
  }
});

await test("a last-statement fault rolls back earlier changes and the receipt, permitting retry", async (t) => {
  const { db, context, counts } = await fixture(t);
  const initial = counts();
  db.exec(
    "CREATE TRIGGER fail_last BEFORE INSERT ON cellar_bottles BEGIN SELECT RAISE(ABORT,'last action'); END",
  );
  const request = browser([create, move, add]);
  await assert.rejects(writeChange(context, request), /last action/u);
  assert.deepEqual(counts(), initial);
  assert.equal(
    db.prepare("select location_id from cellar_bottles where id='two'").get()?.["location_id"],
    " garage/棚 ",
  );
  db.exec("DROP TRIGGER fail_last");
  assert.equal((await writeChange(context, request)).results.length, 3);
});

await test("bounded changes reject excessive actions, multibyte payloads without splitting", async (t) => {
  const { context, counts } = await fixture(t);
  const initial = counts();
  const huge = browser([{ ...create, fields: { name: "棚".repeat(23000) } }]);

  await assert.rejects(writeChange(context, huge), { message: "limit" });
  await assert.rejects(writeChange(context, browser(Array.from({ length: 33 }, () => create))), {
    message: "limit",
  });
  assert.deepEqual(counts(), initial);
  assert.equal(
    (await writeChange(context, browser(Array.from({ length: 32 }, () => create)))).results.length,
    32,
  );
});

await test("concurrent identical submissions return the original IDs, including after revision advance", async (t) => {
  const { context, counts } = await fixture(t);
  const initial = counts();
  const request = browser([create, add]);
  const [first, second] = await Promise.all([
    writeChange(context, request),
    writeChange(context, request),
  ]);
  assert.deepEqual(first, second);
  assert.equal(createdIds(first).length, 2);
  assert.equal(Number(counts()?.["bottles"]), Number(initial?.["bottles"]) + 1);
  assert.equal(Number(counts()?.["locations"]), Number(initial?.["locations"]) + 1);
  assert.equal(Number(counts()?.["receipts"]), Number(initial?.["receipts"]) + 1);
});

await test("batch budget includes SQL and effects even for a single action", async (t) => {
  const { context, counts } = await fixture(t);
  const initial = counts();
  const save = async (length: number) =>
    writeChange(context, browser([{ ...create, fields: { name: "x".repeat(length) } }]));
  await assert.rejects(save(65250), { message: "limit", limit: "batchBytes" });
  assert.deepEqual(counts(), initial);
  assert.equal((await save(48000)).results.length, 1);
});

await test("unrelated private records cannot exhaust the writer or guest selection budget", async (t) => {
  const { db, context, at } = await fixture(t);
  // Ordinary reads and the requested move fit, but the complete private dataset does not.
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<16)
INSERT INTO cellar_bottles(site_id,id,reserved_for)
SELECT 'personal','private-'||i,'PRIVATE'||printf('%035000d',i) FROM n`);
  assert.equal((await writeChange(context, browser([create, move]))).results.length, 2);
  const release = browser(
    [{ kind: "update", type: "bottle", ids: ["private-1"], fields: { reservedFor: null } }],
    at(2),
  );
  assert.equal((await writeChange(context, release)).results.length, 1);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM cellar_bottles WHERE id LIKE 'private-%' AND reserved_for IS NOT NULL",
      )
      .get()?.["n"],
    15,
  );
});

await test("a stale decision cannot move even an unchanged target", async (t) => {
  const { context } = await fixture(t);
  await writeChange(context, browser([create]));
  await assert.rejects(writeChange(context, browser([create, move])), /stale/u);
});

const edit = (id: string, fields: object) => ({
  kind: "update",
  type: "bottle",
  ids: [id],
  fields,
});
const stock = (fields: object) => ({ kind: "create", type: "bottle", fields });
const drink = { removal: { outcome: "consumed", occurredOn: "2026-12-24" } };
const correction = (corrects: string | null) => ({ corrects, reason: "Wrong bottle" });

await test("shared release edits, individual reassignment and private unit costs remain distinct", async (t) => {
  const { context, db, at } = await fixture(t);
  const release = {
    kind: "create",
    type: "beverage",
    fields: {
      name: "Chardonnay",
      details: { vintage: 2023, parties: [{ name: "RIKARD", role: "producer" }] },
    },
  };
  const units = [180, 720].map((value) =>
    stock({
      beverageId: { created: 0 },
      netContent: { value, unitCode: "MLT" },
      purchase: { seller: "PRIVATE seller", unitPrice: { value: "33.40", currency: "AUD" } },
    }),
  );
  const request = browser([
    release,
    ...units,
    { ...release, fields: { name: "Black Label Chardonnay" } },
  ]);
  const receipt = await writeChange(context, request);
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE|33\.40/u);
  const [wine, a, b, other] = createdIds(receipt);
  assert.ok(wine !== undefined && a !== undefined && b !== undefined && other !== undefined);
  assert.deepEqual(
    db
      .prepare("SELECT id,volume_ml FROM cellar_bottles WHERE beverage_id=? ORDER BY volume_ml")
      .all(wine)
      .map((r) => [r["id"], r["volume_ml"]]),
    [
      [a, 180],
      [b, 720],
    ],
  );
  await writeChange(context, browser([edit(b, drink)], at(2)));
  const revise = browser(
    [
      {
        kind: "update",
        type: "beverage",
        id: wine,
        fields: { details: { vintage: 2022, parties: release.fields.details.parties } },
      },
    ],
    at(3),
  );

  await writeChange(context, revise);
  await writeChange(
    context,
    browser([edit(a, { expectedBeverageId: wine, beverageId: other })], at(4)),
  );
  assert.equal(
    db.prepare("SELECT beverage_id FROM cellar_bottles WHERE id=?").get(a)?.["beverage_id"],
    other,
  );
  assert.equal(
    db.prepare("SELECT beverage_id FROM cellar_bottles WHERE id=?").get(b)?.["beverage_id"],
    wine,
  );
  for (const value of ["foreign", { created: 1 }, { created: 0 }]) {
    await assert.rejects(
      writeChange(context, browser([create, stock({ beverageId: value })], at(5))),
      { name: "ChangeError" },
    );
  }
});

await test("a protected gift needs explicit release and restores original placement while preserving a later edit", async (t) => {
  const { db, context, at } = await fixture(t);
  const gift = { removal: { outcome: "gift" } };
  await assert.rejects(writeChange(context, browser([edit("one", gift)])), { message: "invalid" });
  await assert.rejects(
    writeChange(
      context,
      browser([{ ...edit("one", { ...gift, reservedFor: null }), selection: "allocated" }]),
    ),
    { message: "invalid" },
  );
  const removed = await writeChange(
    context,
    browser([edit("one", { ...gift, reservedFor: null })]),
  );
  const facts = () => ({
    ...db
      .prepare(
        "SELECT status,location_id,reserved_for,bottle_number FROM cellar_bottles WHERE id='one' AND site_id='personal'",
      )
      .get(),
  });
  assert.deepEqual(facts(), {
    status: "removed",
    location_id: null,
    reserved_for: null,
    bottle_number: null,
  });
  await writeChange(context, browser([edit("one", { bottleNumber: "9" })], at(2)));
  const restore = { restore: correction(removed.revision) };
  await writeChange(context, browser([edit("one", restore)], at(3)));
  assert.deepEqual(facts(), {
    status: "inStock",
    location_id: "garage",
    reserved_for: "PRIVATE dinner",
    bottle_number: "9",
  });
  const repeated = await writeChange(
    context,
    browser([edit("one", { ...gift, reservedFor: null })], at(4)),
  );
  await assert.rejects(writeChange(context, browser([edit("one", restore)], at(5))), {
    message: "invalid",
  });
  db.exec("DELETE FROM cellar_locations WHERE site_id='personal' AND id='garage'");
  const correct = { restore: correction(repeated.revision) };
  await assert.rejects(writeChange(context, browser([edit("one", correct)], at(5))), {
    message: "unavailable",
  });
  await writeChange(context, browser([edit("one", { ...correct, locationId: null })], at(5)));
  assert.equal(facts()["location_id"], null);
  assert.equal(facts()["reserved_for"], "PRIVATE dinner");
});

await test("a mistaken consumption changes both IDs atomically and a pinned void requires the registration", async (t) => {
  const { context, db, at } = await fixture(t);
  const receipt = await writeChange(
    context,
    browser(Array.from({ length: 12 }, () => stock({ details: { arrivedOn: "2026-12-20" } }))),
  );
  const ids = createdIds(receipt);
  const wrong = ids[5];
  const right = ids[8];
  assert.ok(wrong !== undefined && right !== undefined);
  const drank = await writeChange(context, browser([edit(wrong, drink)], at(2)));
  const restore = edit(wrong, { restore: correction(drank.revision) });
  await assert.rejects(writeChange(context, browser([restore, edit("foreign", drink)], at(3))), {
    message: "unavailable",
  });
  const consumed = () =>
    db
      .prepare("SELECT id FROM cellar_bottles WHERE status='consumed'")
      .all()
      .map((r) => r["id"]);
  assert.deepEqual(consumed(), [wrong]);
  await writeChange(context, browser([restore, edit(right, drink)], at(3)));
  assert.deepEqual(consumed(), [right]);
  const extra = (id: string) => edit(id, { void: correction(receipt.revision) });
  await assert.rejects(
    writeChange(context, browser([edit(right, { void: correction(drank.revision) })], at(4))),
    {
      message: "invalid",
    },
  );
  const excess = [...ids.slice(0, 5), ...ids.slice(6, 7)];
  const result = await writeChange(
    context,
    browser(
      excess.map((id) => extra(id)),
      at(4),
    ),
  );
  assert.equal(result.results.length, 6);
  assert.deepEqual(
    db
      .prepare("SELECT id FROM cellar_bottles WHERE status='void' ORDER BY id")
      .all()
      .map((r) => r["id"]),
    excess.toSorted(),
  );
  assert.deepEqual(consumed(), [right]);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM cellar_bottles WHERE status='inStock' AND details_json IS NOT NULL",
      )
      .get()?.["n"],
    5,
  );
});

const annotation = (type: string, fields: object) => ({ kind: "create", type, fields });
const subject = { type: "bottle", id: "two" };
const withdraw = (type: string, id: string | undefined, corrects: string | null) => ({
  kind: "update",
  type,
  id,
  fields: { withdraw: correction(corrects) },
});

await test("an initial historical tasting has no arrival or placement, even if the departure is reversed", async (t) => {
  const { context, db, at } = await fixture(t);
  const request = browser([
    stock({ removal: { outcome: "consumed" } }),
    annotation("assessment", {
      subject: { type: "bottle", id: { created: 0 } },
      text: "PRIVATE tasting",
      rating: { value: "A+", scale: "letter" },
      reviewer: "Guest",
    }),
  ]);
  const receipt = await writeChange(context, request);
  assert.deepEqual(await writeChange(context, request), receipt);
  assert.equal(receipt.results.length, 2);
  const [bottle, tasting] = createdIds(receipt);
  assert.ok(bottle !== undefined && tasting !== undefined);
  assert.deepEqual(
    {
      ...db
        .prepare(
          "SELECT status,location_id,details_json,purchase_json FROM cellar_bottles WHERE id=?",
        )
        .get(bottle),
    },
    { status: "consumed", location_id: null, details_json: null, purchase_json: null },
  );
  assert.deepEqual(
    {
      ...db
        .prepare(
          "SELECT author,bottle_id,json_extract(body_json,'$.rating.value') rating FROM cellar_annotations a JOIN cellar_annotation_targets t ON a.id=t.annotation_id WHERE a.id=?",
        )
        .get(tasting),
    },
    { author: "person", bottle_id: bottle, rating: "A+" },
  );
  await writeChange(
    context,
    browser([edit(bottle, { restore: correction(receipt.revision) })], at(2)),
  );
  assert.deepEqual(
    {
      ...db
        .prepare("select status,location_id, removal_json from cellar_bottles where id=?")
        .get(bottle),
    },
    { status: "inStock", location_id: null, removal_json: null },
  );
});

await test("an opening and a zero count can be withdrawn independently from a remaining estimate", async (t) => {
  const { db, context, at } = await fixture(t);
  const quantities = () =>
    db
      .prepare("SELECT id,status,volume_ml,location_id FROM cellar_bottles ORDER BY site_id,id")
      .all();
  const original = quantities();
  const opened = await writeChange(
    context,
    browser([
      annotation("observation", { subject, opened: true }),
      annotation("observation", { subject: { type: "location", id: "empty" }, count: 0 }),
    ]),
  );
  const estimate = await writeChange(
    context,
    browser([annotation("observation", { subject, remainingMl: 300 })], at(2)),
  );
  await assert.rejects(
    writeChange(context, browser([{ ...edit("two", drink), selection: "allocated" }], at(3))),
    { message: "invalid" },
  );
  const opening = withdraw("observation", createdIds(opened)[0], opened.revision);
  await assert.rejects(
    writeChange(context, browser([withdraw("observation", opening.id, estimate.revision)], at(3))),
    { message: "stale" },
  );
  await writeChange(
    context,
    browser([opening, withdraw("observation", createdIds(opened)[1], opened.revision)], at(3)),
  );
  assert.deepEqual(
    db
      .prepare(
        "SELECT id FROM cellar_annotations WHERE kind='observation' AND withdrawn_at IS NULL ORDER BY id",
      )
      .all()
      .map((row) => row["id"]),
    [createdIds(estimate)[0], "opening"],
  );
  assert.deepEqual(quantities(), original);
});

await test("a shared note has ordered subjects, one current version and no imported authority", async (t) => {
  const { db, context, at } = await fixture(t);
  const linked = annotation("note", {
    subjects: [subject, { type: "location", id: "garage" }],
    text: "PRIVATE label",
  });
  const note = await writeChange(context, browser([linked]));
  const id = createdIds(note)[0];
  assert.ok(id !== undefined);
  assert.deepEqual(
    db
      .prepare(
        "SELECT coalesce(bottle_id,location_id) target FROM cellar_annotation_targets WHERE annotation_id=? ORDER BY ordinal",
      )
      .all(id)
      .map((row) => row["target"]),
    ["two", "garage"],
  );
  const update = {
    kind: "update",
    type: "note",
    id,
    fields: { corrects: note.revision, text: "PRIVATE revised" },
  };
  const changed = await writeChange(context, browser([update], at(2)));
  await assert.rejects(
    writeChange(context, browser([withdraw("note", id, note.revision)], at(3))),
    { message: "stale" },
  );
  await assert.rejects(
    writeChange(context, browser([withdraw("observation", id, changed.revision)], at(3))),
    { message: "unavailable" },
  );
  await writeChange(context, browser([withdraw("note", id, changed.revision)], at(3)));
  assert.equal(
    db
      .prepare(
        "SELECT json_extract(body_json,'$.text') t FROM cellar_annotations WHERE id=? AND withdrawn_at IS NOT NULL",
      )
      .get(id)?.["t"],
    "PRIVATE revised",
  );
});

await test("standing instructions cannot be submitted", () => {
  assert.throws(() => browser([annotation("note", { instruction: true, text: "PRIVATE" })]));
});

await test("lookalike releases, editions, package sizes and serialised bottles retain independent identities", async (t) => {
  const { context, at } = await fixture(t);
  const wine = {
    parties: [{ name: "RIKARD Wines", role: "producer" }],
    vintage: 2023,
    composition: [{ variety: "Chardonnay" }],
    source: "Front label",
    identifiers: [{ scope: "product", scheme: "LWIN-7", value: "1234567" }],
  };
  const sake = { classifications: [{ vocabulary: "NTA", term: "Junmai Daiginjo" }] };
  const labels = [
    { name: "RIKARD Chardonnay", details: wine },
    { name: "RIKARD Chardonnay", details: { ...wine, designation: "Black Label" } },
    { name: "Kilchoman 15 Year Old Single Cask", details: { edition: "Cask 10/801" } },
    { name: "Rare Dry Gin", details: { brand: "Four Pillars" } },
    {
      name: "Navy Strength Gin",
      details: { brand: "Four Pillars", percentageOfAlcoholByVolume: 58.8 },
    },
    { name: "DASSAI 23", details: sake },
    { name: "DASSAI 39", details: sake },
    { name: "Celebration Fresh Hop IPA", details: { edition: "2025" } },
    { name: "Celebration Fresh Hop IPA", details: null },
    { name: "Sparkling", details: { vintage: "NV" } },
    { name: "Sparkling", details: null },
  ];
  const trade = { scope: "tradeItem", scheme: "GTIN", value: "01234567890128" };
  const packages = [
    { release: 2, bottleNumber: "9" },
    { release: 5, netContent: { value: 180, unitCode: "MLT" } },
    { release: 5, netContent: { value: 720, unitCode: "MLT" } },
    { release: 6, netContent: { value: 720, unitCode: "MLT" } },
    { release: 8, details: { lot: "L2025", identifiers: [trade] } },
    { release: 8, details: { lot: "L2025", identifiers: [trade] } },
    {
      release: 8,
      details: { identifiers: [trade, { scope: "instance", scheme: "serial", value: "001" }] },
    },
  ];
  const request = browser([
    ...labels.map((fields) => ({ kind: "create", type: "beverage", fields })),
    ...packages.map(({ release, ...fields }) =>
      stock({ ...fields, beverageId: { created: release } }),
    ),
  ]);
  const receipt = await writeChange(context, request);
  const ids = createdIds(receipt);
  assert.equal(new Set(ids).size, labels.length + packages.length);
  const { data } = await cellarReader(
    context.db,
    context.scope,
  )(["beverages", "bottles", "purchases"]);
  const packageIds = ids.slice(labels.length);
  for (const [i, label] of labels.entries()) {
    const bottleIds = packageIds.filter((_, j) => packages[j]?.release === i).toSorted();
    assert.deepEqual(
      data.beverages?.find((b) => b.id === ids[i]),
      { ...label, id: ids[i] },
    );
    assert.deepEqual(
      data.bottles
        ?.filter((b) => b.beverageId === ids[i])
        .map((b) => b.id)
        .toSorted(),
      bottleIds,
    );
  }
  const bottles = packageIds.map((id) => data.bottles?.find((b) => b.id === id));
  assert.deepEqual(
    bottles.map((b) => b?.eligibleForAllocation),
    [false, true, true, true, true, true, false],
  );
  assert.deepEqual(
    bottles.map((b) => b?.volumeMl),
    [null, 180, 720, 720, null, null, null],
  );
  assert.equal(bottles[0]?.bottleNumber, "9");
  assert.equal(bottles[4]?.details?.lot, "L2025");
  assert.equal(
    data.purchases?.some((p) => ids.includes(p.id)),
    false,
  );
  const serial = bottles.at(-1);
  assert.ok(serial);
  await assert.rejects(
    writeChange(context, browser([{ ...edit(serial.id, drink), selection: "allocated" }], at(2))),
    { message: "invalid" },
  );
});

await test("rejects misplaced identifiers, malformed acquisition facts and conflicting dates", async (t) => {
  const { context, counts } = await fixture(t);
  const before = counts();
  const code = { scheme: "code", value: "001" };
  for (const action of [
    stock({ details: { identifiers: [{ ...code, scope: "product" }] } }),
    {
      kind: "create",
      type: "beverage",
      fields: { name: "IPA", details: { identifiers: [{ ...code, scope: "lot" }] } },
    },
    stock({ purchase: { unitPrice: { value: "1e3", currency: "AUD" } } }),
    stock({ purchase: { purchasedOn: "2026-02-30" } }),
    annotation("assessment", { subject, drinkingWindow: { fromYear: 2027, toYear: 2025 } }),
  ])
    assert.throws(() => browser([action]), { name: "ZodError" });
  await assert.rejects(
    writeChange(context, browser([stock({ ...drink, details: { arrivedOn: "2026-12-25" } })])),
    { message: "invalid" },
  );
  assert.deepEqual(counts(), before);
});

await test("voiding an extra bottle cannot strand an individual observation in either action order", async (t) => {
  const { context, counts, at } = await fixture(t);
  const receipt = await writeChange(context, browser([stock({})]));
  const id = createdIds(receipt)[0];
  assert.ok(id !== undefined);
  const extra = edit(id, { void: correction(receipt.revision) });
  const opening = annotation("observation", { subject: { type: "bottle", id }, opened: true });
  const initial = counts();
  for (const actions of [
    [extra, opening],
    [opening, extra],
  ]) {
    await assert.rejects(writeChange(context, browser(actions, at(2))), { message: "invalid" });
    assert.deepEqual(counts(), initial);
  }
  const voided = await writeChange(context, browser([extra], at(2)));
  await assert.rejects(writeChange(context, browser([opening], at(3))), { message: "invalid" });
  const restored = await writeChange(
    context,
    browser([opening, edit(id, { restore: correction(voided.revision) })], at(3)),
  );
  assert.equal(restored.results.length, 2);
  const again = await writeChange(context, browser([extra], at(4)));
  const read = cellarReader(context.db, context.scope);
  assert.equal(
    (await read(["annotations"])).data.annotations?.some((n) => n.id === createdIds(restored)[0]),
    false,
  );
  await writeChange(context, browser([edit(id, { restore: {} })], again.revision));
  assert.equal(
    (await read(["annotations"])).data.annotations?.some((n) => n.id === createdIds(restored)[0]),
    true,
  );
});

const deleteBeverage = (id: string) => ({
  kind: "update",
  type: "beverage",
  id,
  fields: { delete: true },
});
const merge = (...ids: string[]) => ({
  kind: "update",
  type: "beverage",
  ids,
  fields: { mergeInto: "wine" },
});

await test("a merge changes only assignment and ordered links, preserving even withdrawn and void facts", async (t) => {
  const { context, db } = await fixture(t);
  const source = { type: "beverage", id: { created: 0 } };
  const survivor = { type: "beverage", id: "wine" };
  const setup = await writeChange(
    context,
    browser([
      { kind: "create", type: "beverage", fields: { name: "Duplicate" } },
      { kind: "create", type: "beverage", fields: { name: "Isolated" } },
      stock({ beverageId: source.id, purchase: { seller: "PRIVATE" } }),
      stock({ beverageId: source.id, removal: { outcome: "gift" } }),
      stock({ beverageId: source.id, bottleNumber: "17" }),
      annotation("note", {
        text: "PRIVATE",
        subjects: [source, { type: "bottle", id: "one" }, survivor],
      }),
      annotation("assessment", { subject: source, drinkingWindow: { toYear: 2030 } }),
      annotation("observation", { subject: source, count: 2 }),
    ]),
  );
  const [id, second, first, gift, extra, note] = createdIds(setup);
  assert.ok(
    id !== undefined &&
      second !== undefined &&
      first !== undefined &&
      gift !== undefined &&
      extra !== undefined &&
      note !== undefined,
  );
  const next = await writeChange(
    context,
    browser(
      [
        edit(extra, { void: {} }),
        { kind: "update", type: "note", id: note, fields: { withdraw: {} } },
      ],
      setup.revision,
    ),
  );
  const snapshot = () => ({
    bottles: db.prepare("SELECT * FROM cellar_bottles ORDER BY site_id,id").all(),
    notes: db.prepare("SELECT * FROM cellar_annotations ORDER BY site_id,id").all(),
    links: db
      .prepare("SELECT * FROM cellar_annotation_targets ORDER BY site_id,annotation_id,ordinal")
      .all(),
    operations: db.prepare("SELECT * FROM cellar_operations ORDER BY revision").all(),
  });
  const before = snapshot();
  const rename = { kind: "update", type: "beverage", id: "wine", fields: { name: "Accurate" } };
  const request = browser([merge(id, second), rename], next.revision);
  db.exec(
    "CREATE TRIGGER stop_merge BEFORE DELETE ON cellar_beverages BEGIN SELECT RAISE(ABORT,'stop'); END",
  );
  await assert.rejects(writeChange(context, request), /stop/u);
  assert.deepEqual(snapshot(), before);
  db.exec("DROP TRIGGER stop_merge");
  const receipt = await writeChange(context, request);
  assert.deepEqual(receipt.results, [{ updated: [0, 1] }, { updated: [0] }]);
  assert.deepEqual(await writeChange(context, request), receipt);
  const after = snapshot();
  assert.deepEqual(after.notes, before.notes);
  assert.deepEqual(after.operations.slice(0, -1), before.operations);
  assert.doesNotMatch(JSON.stringify(after.operations.at(-1)), /PRIVATE/u);
  assert.deepEqual(
    after.bottles.map((r) => ({ ...r })),
    before.bottles.map((r) => ({
      ...r,
      beverage_id: r["beverage_id"] === id ? "wine" : r["beverage_id"],
    })),
  );
  assert.deepEqual(
    after.links.map((r) => ({ ...r })),
    before.links
      .filter((r) => r["annotation_id"] !== note || r["ordinal"] !== 2)
      .map((r) => ({ ...r, beverage_id: r["beverage_id"] === id ? "wine" : r["beverage_id"] })),
  );
  const { data } = await cellarReader(context.db, context.scope)(["operations", "beverages"]);
  assert.equal(data.beverages?.find((b) => b.id === "wine")?.name, "Accurate");
  assert.deepEqual(
    data.operations
      ?.at(-1)
      ?.changes.filter((c) => c.type === "beverage" && c.after === null)
      .map((c) => c.id),
    [id, second],
  );
  assert.partialDeepStrictEqual(
    data.operations?.at(-1)?.changes.find((c) => c.id === id),
    { mergeInto: "wine", before: { name: "Duplicate" } },
  );
  assert.match(JSON.stringify(bottleHistory(data.operations ?? [], first)), /Duplicate/u);
  const timeline = await readBottleHistory(context.db, context.scope, "one");
  assert.ok(timeline);
  const relinked = timeline.entries.filter((e) => "id" in e && e.id === receipt.revision);
  for (const [kind, current] of [
    ["note", false],
    ["assessment", true],
    ["observation", true],
  ] as const) {
    assert.partialDeepStrictEqual(relinked, [
      { change: { type: "annotation", kind, current, event: "retargeted" } },
    ]);
  }
  assert.deepEqual(db.prepare("pragma foreign_key_check").all(), []);
});

await test("all bottle statuses and protected annotations block catalogue deletion", async (t) => {
  const { context, db } = await fixture(t);
  const request = browser([deleteBeverage("wine")]);
  db.exec(
    "DELETE FROM cellar_annotation_targets WHERE annotation_id='window'; UPDATE cellar_bottles SET location_id=NULL,reserved_for=NULL WHERE site_id='personal' AND id='one'",
  );
  for (const status of ["inStock", "consumed", "removed", "void"]) {
    db.prepare("UPDATE cellar_bottles SET status=? WHERE site_id='personal' AND id='one'").run(
      status,
    );
    await assert.rejects(writeChange(context, request), /invalid/u);
  }
  db.exec("UPDATE cellar_bottles SET beverage_id=NULL WHERE site_id='personal'");

  db.exec(
    "INSERT INTO cellar_annotation_targets (site_id,annotation_id,ordinal,beverage_id) VALUES ('personal','window',0,'wine')",
  );
  for (const [kind, body] of [
    ["assessment", { text: "Review" }],
    ["observation", { count: 0 }],
    ["note", { text: "Owner preference", instruction: true }],
  ] as const) {
    db.prepare("UPDATE cellar_annotations SET kind=?,body_json=? WHERE id='window'").run(
      kind,
      JSON.stringify(body),
    );
    await assert.rejects(writeChange(context, browser([deleteBeverage("wine")])), /invalid/u);
  }
  db.exec(
    "UPDATE cellar_annotations SET kind='assessment',body_json='{\"text\":\"Review\"}',withdrawn_at=CURRENT_TIMESTAMP WHERE id='window'",
  );
  await assert.rejects(writeChange(context, request), /invalid/u);
  assert.equal(db.prepare("select count(*) n from cellar_beverages").get()?.["n"], 1);
});

await test("removing two duplicates rechecks shared note subjects within the owner's site", async (t) => {
  const { context, db, afterBatch } = await fixture(t);
  db.exec(`
    INSERT INTO cellar_beverages(site_id,id,name) VALUES
      ('personal','a','Duplicate A'),('personal','b','Duplicate B'),('other','a','Foreign');
    INSERT INTO cellar_annotations(site_id,id,kind,author,body_json) VALUES
      ('personal','link','note','Alice','{"text":"same release"}'),
      ('other','link','note','Bob','{"text":"PRIVATE foreign"}');
    INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,beverage_id) VALUES
      ('personal','link',0,'a'), ('personal','link',1,'b'), ('personal','link',2,'wine'),
      ('other','link',0,'a');`);
  const cleanup = browser([merge("a", "b")]);
  for (const actions of [
    [merge("a", "a")],
    [merge("a", "wine")],
    [merge("a"), merge("b")],
    [merge("a"), create],
    [merge("missing")],
    [merge("b"), deleteBeverage("wine")],
  ]) {
    await assert.rejects(writeChange(context, browser(actions)), /duplicate|invalid|unavailable/u);
  }
  afterBatch(
    "DELETE FROM cellar_annotation_targets WHERE site_id='personal' AND annotation_id='link' AND ordinal=2",
  );
  await assert.rejects(writeChange(context, cleanup), /stale/u);
  const receipt = await writeChange(context, { ...cleanup, expectedRevision: "later" });
  assert.deepEqual(receipt.results, [{ updated: [0, 1] }]);
  assert.deepEqual(
    db
      .prepare(
        "SELECT site_id,beverage_id FROM cellar_annotation_targets WHERE annotation_id='link' ORDER BY site_id",
      )
      .all()
      .map((r) => [r["site_id"], r["beverage_id"]]),
    [
      ["other", "a"],
      ["personal", "wine"],
    ],
  );
});

await test("a merge never splits the 33rd mutation and deletion requires zero links", async (t) => {
  const { context, db } = await fixture(t);
  db.exec(`INSERT INTO cellar_beverages(site_id,id,name) VALUES ('personal','dup','Duplicate'),('personal','unused','Unused');
    with recursive n(i) as (select 1 union all select i+1 from n where i<32)
    insert into cellar_bottles(site_id,id,beverage_id,status) select 'personal','duplicate-'||i,'dup','inStock' from n`);
  const request = browser([merge("dup")]);
  await assert.rejects(writeChange(context, request), /limit/u);
  assert.equal(
    db.prepare("select count(*) n from cellar_bottles where beverage_id='dup'").get()?.["n"],
    32,
  );
  db.exec("delete from cellar_bottles where id='duplicate-32'");
  const result = await writeChange(context, request);
  assert.deepEqual(result.results, [{ updated: [0] }]);
  await writeChange(context, browser([deleteBeverage("unused")], result.revision));
  assert.equal(
    db.prepare("select count(*) n from cellar_beverages where id in ('dup','unused')").get()?.["n"],
    0,
  );
});

await test("one field patch preserves distinct private purchases, serials and arrivals on both bottles", async (t) => {
  const { db, context, at } = await fixture(t);
  const original = ["1", "2"].map((n) => ({
    details: {
      arrivedOn: "2026-12-0" + n,
      identifiers: [{ scope: "instance", scheme: "serial", value: n }],
    },
    purchase: { seller: "Private " + n, unitPrice: { value: "1" + n, currency: "AUD" } },
  }));
  const added = await writeChange(context, browser(original.map((item) => stock(item))));
  const ids = createdIds(added);
  const request = (fields: object) =>
    browser([{ kind: "update", type: "bottle", ids, fields }], at(2));
  for (const fields of [
    { bottleNumber: "123" },
    { details: { identifiers: original[0]?.details.identifiers } },
  ])
    await assert.rejects(writeChange(context, request(fields)), /invalid/u);
  const changed = await writeChange(
    context,
    request({ details: { lot: "L" }, purchase: { unitPrice: null } }),
  );
  assert.deepEqual(changed.results, [{ updated: [0, 1] }]);
  assert.doesNotMatch(JSON.stringify(changed), /Private/u);
  const lookup = db.prepare("SELECT details_json, purchase_json from cellar_bottles where id=?");
  for (const [index, id] of ids.entries()) {
    const row = lookup.get(id);
    assert.deepEqual(JSON.parse(String(row?.["details_json"])), {
      ...original[index]?.details,
      lot: "L",
    });
    assert.deepEqual(JSON.parse(String(row?.["purchase_json"])), {
      seller: original[index]?.purchase.seller,
    });
  }
});

await test("members describe exactly who moved, including named protected stock and unchanged targets", async (t) => {
  const { db, context, counts, at } = await fixture(t);
  const fields = { locationId: "garage" };
  const update = (...ids: string[]) => ({ kind: "update", type: "bottle", ids, fields });
  const initial = counts();
  await assert.rejects(writeChange(context, browser([update("one"), update("four", "one")])), {
    message: "duplicate",
    index: 1,
    member: 1,
  });
  await assert.rejects(writeChange(context, browser([update("four", "five", "other")])), {
    message: "unavailable",
    index: 0,
    member: 2,
  });
  assert.deepEqual(counts(), initial);
  const ids = ["one", "four", "five"];
  const moveAll = browser([update(...ids)]);
  const receipt = await writeChange(context, moveAll);
  assert.deepEqual(receipt.results, [{ updated: [1, 2] }]);
  const settled = browser([update(...ids)], receipt.revision);
  const noop = await writeChange(context, settled);
  assert.deepEqual(noop, {
    revision: receipt.revision,
    results: [{ updated: [] }],
  });
  await writeChange(context, browser([create], at(2)));
  assert.deepEqual(await writeChange(context, moveAll), receipt);
  assert.deepEqual(await writeChange(context, settled), noop);
  assert.deepEqual(
    db
      .prepare(
        "SELECT id,position,reserved_for,bottle_number from cellar_bottles where site_id='personal' and location_id='garage' order by id",
      )
      .all()
      .map((row) => Object.values(row)),
    [
      ["five", null, null, "17"],
      ["four", null, null, null],
      ["one", null, "PRIVATE dinner", null],
    ],
  );
});

await test("a mistaken historical count can be corrected without inventing stock or changing history", async (t) => {
  const { context, db, at } = await fixture(t);
  const original = browser([{ ...stock(drink), quantity: 6 }]);
  const result = await writeChange(context, original);
  const ids = createdIds(result);
  const sixth = ids[5];
  assert.ok(sixth !== undefined);
  const fields = { void: correction(result.revision) };
  const voided = await writeChange(context, browser([edit(sixth, fields)], result.revision));
  await assert.rejects(writeChange(context, browser([edit(sixth, fields)], at(3))), /invalid/u);
  assert.deepEqual(await writeChange(context, original), result);
  const rows = db
    .prepare(
      "select status, count(*) n from cellar_bottles where id in(select value from json_each(?)) group by status order by status",
    )
    .all(JSON.stringify(ids));
  assert.deepEqual(
    rows.map((row) => Object.values(row)),
    [
      ["consumed", 5],
      ["void", 1],
    ],
  );
  await writeChange(
    context,
    browser([edit(sixth, { restore: correction(voided.revision) })], at(3)),
  );
  assert.equal(
    db.prepare("SELECT status FROM cellar_bottles where id=?").get(sixth)?.["status"],
    "consumed",
  );
});

await test("historical guidance remains private data without granting edits", async (t) => {
  const { context, db, at } = await fixture(t);
  const note = await writeChange(
    context,
    browser([annotation("note", { text: "Owner preference" })]),
  );
  const id = createdIds(note)[0];
  assert.ok(id !== undefined);
  db.prepare(
    "update cellar_annotations set body_json=json_set(body_json,'$.instruction',json('true')) where id=?",
  ).run(id);
  const revise = {
    kind: "update",
    type: "note",
    id,
    fields: { text: "Wrong", corrects: note.revision },
  };
  for (const action of [revise, withdraw("note", id, note.revision)])
    await assert.rejects(writeChange(context, browser([action], at(2))), /invalid/u);
  assert.match(
    String(
      db.prepare("select body_json from cellar_annotations where id=?").get(id)?.["body_json"],
    ),
    /Owner preference/u,
  );
});

await test("a lost race reports only the scan's bottles, never an unrelated move or reassignment", async (t) => {
  const { context, db } = await fixture(t);
  const captureId = crypto.randomUUID();
  db.prepare(
    "insert into cellar_evidence(site_id,id,capture_id,source,ready_at) values('personal',?,?,'photo',CURRENT_TIMESTAMP)",
  ).run(crypto.randomUUID(), captureId);
  const reassign = [
    { kind: "create", type: "beverage", fields: { name: "Another wine" } },
    edit("one", { expectedBeverageId: "wine", beverageId: { created: 0 } }),
  ];
  await assert.rejects(writeChange(context, { ...browser(reassign), captureId }), /invalid/u);
  const request = {
    ...browser([...reassign, stock({}), edit("two", { locationId: "garage" })]),
    captureId,
  };
  const receipt = await writeChange(context, request);
  await assert.rejects(writeChange(context, { ...request, requestId: crypto.randomUUID() }), {
    message: "captureClaimed",
    winner: {
      bottleIds: [createdIds(receipt).at(-1)],
      operationId: receipt.revision,
      createdCount: 1,
    },
  });
});

await test("the commit rechecks unchanged members of a partial move", async (t) => {
  const { context, afterBatch, counts } = await fixture(t);
  const before = counts();
  afterBatch("UPDATE cellar_bottles SET location_id=null WHERE id='one' AND site_id='personal'");
  await assert.rejects(
    writeChange(
      context,
      browser([{ ...move, ids: ["one", "two"], fields: { locationId: "garage" } }]),
    ),
    /stale/u,
  );
  assert.equal(counts()?.["receipts"], Number(before?.["receipts"]) + 1);
});

await test("moving 32 bottles neither reads nor duplicates their private purchases", async (t) => {
  const { db, context } = await fixture(t);
  db.exec(`with recursive seq(n) as (select 1 union all select n+1 from seq where n<32)
 insert into cellar_bottles(site_id,id,purchase_json) select 'personal','unit-'||n,json_object('seller','PRIVATE'||printf('%080000d',n)) from seq`);
  const ids = Array.from({ length: 32 }, (_, i) => "unit-" + (i + 1));
  const result = await writeChange(
    context,
    browser([{ ...move, ids, fields: { locationId: "garage" } }]),
  );
  assert.deepEqual(result.results, [{ updated: ids.map((_, i) => i) }]);
  const effects = db
    .prepare("select effects_json from cellar_operations where id=?")
    .get(result.revision)?.["effects_json"];
  assert.ok(typeof effects === "string");
  assert.doesNotMatch(effects, /purchase|PRIVATE|reservedFor|details/u);
  assert.equal(
    db
      .prepare(
        "select count(*) n from cellar_bottles where location_id='garage' and length(purchase_json)>80000",
      )
      .get()?.["n"],
    32,
  );
});
