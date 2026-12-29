import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { cellarWrite } from "../shared/cellar-change.ts";
import { requirePersonalCellar } from "./api/auth.ts";
import { cellarReader, readBottleHistory } from "./cellar-reader.ts";
import { writeChange } from "./cellar-writer.ts";
import { asD1, createdIds, seededCellar } from "./d1-support.ts";

const create = (fields: object) => ({ kind: "create", type: "bottle", fields });
const edit = (ids: string[], fields: object) => ({ kind: "update", type: "bottle", ids, fields });
const drink = { removal: { outcome: "consumed", occurredOn: "2026-01-08" } };

async function fixture(t: TestContext) {
  const sql = seededCellar(t);
  const adapter = asD1(sql);
  const db = createD1Client(adapter);
  const scope = await requirePersonalCellar(db, "dev:Alice", {
    CELLAR_SITE_ID: "personal",
    CELLAR_OWNER_SUBJECT: "dev:Alice",
  });
  const head = () =>
    sql
      .prepare(
        "select id from cellar_operations where site_id='personal' and revision is not null order by revision desc limit 1",
      )
      .get()?.["id"];
  const request = (...actions: object[]) =>
    cellarWrite.parse({
      requestId: crypto.randomUUID(),
      expectedRevision: head(),
      actions,
    });
  const send = async (input: ReturnType<typeof request>) => writeChange({ db, scope }, input);
  const save = async (...actions: object[]) => send(request(...actions));
  function row(id: string) {
    const bottle = sql
      .prepare(`select status, location_id, position, reserved_for, bottle_number,
      details_json->>'arrivedOn' as arrival, removal_json as removal
      from cellar_bottles where site_id='personal' and id=?`)
      .get(id);
    assert.ok(bottle);
    const removal: unknown = JSON.parse(String(bottle["removal"]));
    return { ...bottle, removal };
  }
  return {
    sql,
    adapter,
    head,
    request,
    send,
    save,
    row,
    read: cellarReader(db, scope),
    timeline: async (id: string) => readBottleHistory(db, scope, id),
  };
}

await test("editing either date checks the resulting pair, including partial corrections to a historical registration", async (t) => {
  const { save, row, head, read } = await fixture(t);
  const gift = { outcome: "gift", occurredOn: "2026-01-07" };
  const details = { arrivedOn: "2026-01-03" };
  const registration = await save(create({ details, removal: gift }));
  const [id] = createdIds(registration);
  assert.ok(id !== undefined);
  const original = row(id);
  assert.partialDeepStrictEqual(original, {
    status: "removed",
    arrival: details.arrivedOn,
    removal: gift,
  });
  for (const [fields, message] of [
    [{ details: { arrivedOn: "2026-01-08" } }, "invalid"],
    [{ editRemoval: { occurredOn: "2026-01-02" } }, "invalid"],
    [{ removal: { outcome: "sale" } }, "unavailable"],
  ] as const) {
    await assert.rejects(save(edit([id], fields)), { message, member: 0 });
    assert.equal(head(), registration.revision);
    assert.deepEqual(row(id), original);
  }
  const sale = await save(
    edit([id], { editRemoval: { outcome: "sale", reason: "PRIVATE payment" } }),
  );
  const changed = { ...gift, outcome: "sale" };
  assert.deepEqual(row(id), { ...original, removal: changed });
  const operation = (await read(["operations"], sale.revision ?? "")).data.operations?.[0];
  assert.equal(operation?.changes.length, 1);
  assert.deepEqual(operation?.changes[0]?.before, { removal: gift });
  assert.deepEqual(operation?.changes[0]?.after, { removal: changed });
  assert.partialDeepStrictEqual(operation?.changes[0], { editRemoval: {} });
  assert.doesNotMatch(JSON.stringify(operation), /PRIVATE/u);
  await save(edit([id], { editRemoval: { occurredOn: null } }));
  assert.deepEqual(row(id), { ...original, removal: { outcome: "sale" } });
  await save(
    edit([id], {
      details: { arrivedOn: "2026-01-10" },
      editRemoval: { occurredOn: "2026-01-10", outcome: "consumed" },
    }),
  );
  assert.deepEqual(row(id), {
    ...original,
    status: "consumed",
    arrival: "2026-01-10",
    removal: { outcome: "consumed", occurredOn: "2026-01-10" },
  });
  await save(edit([id], { restore: { corrects: registration.revision } }));
  assert.deepEqual(row(id), {
    ...original,
    status: "inStock",
    arrival: "2026-01-10",
    removal: null,
  });
});

await test("restating a gift while correcting volume records only the volume change", async (t) => {
  const { save, read, sql } = await fixture(t);
  const gift = { outcome: "gift", occurredOn: "2026-01-07" };
  const registration = await save(create({ removal: gift }));
  const [id] = createdIds(registration);
  assert.ok(id !== undefined);
  const editRemoval = { ...gift, corrects: registration.revision, reason: "PRIVATE reason" };
  await assert.rejects(save(edit([id], { editRemoval: { ...gift, corrects: "obsolete" } })), {
    message: "invalid",
  });
  assert.deepEqual(await save(edit([id], { editRemoval })), {
    revision: registration.revision,
    results: [{ updated: [] }],
  });
  const update = await save(
    edit([id], { editRemoval, netContent: { value: 750, unitCode: "MLT" } }),
  );
  const operation = (await read(["operations"], update.revision ?? "")).data.operations?.[0];
  assert.deepEqual(operation?.changes, [
    {
      type: "bottle",
      id,
      selection: "identified",
      before: { volumeMl: null },
      after: { volumeMl: 750 },
    },
  ]);
  const audit = sql
    .prepare("select effects_json from cellar_operations where id=?")
    .get(update.revision);
  assert.doesNotMatch(String(audit?.["effects_json"]), /editRemoval|PRIVATE/u);
});

await test("a void preserves a numbered, annotated departure for two distinct reversals", async (t) => {
  const { save, row, sql, timeline, read } = await fixture(t);
  const registration = await save(
    create({
      locationId: "garage",
      position: "upper",
      reservedFor: "PRIVATE dinner",
      bottleNumber: "017",
    }),
    {
      kind: "create",
      type: "note",
      fields: { subject: { type: "bottle", id: { created: 0 } }, text: "PRIVATE first" },
    },
  );
  const [id, note] = createdIds(registration);
  assert.ok(id !== undefined && note !== undefined);
  const original = row(id);
  await assert.rejects(save(edit([id], { void: {} })), { message: "invalid" });
  const drank = await save(edit([id], { ...drink, reservedFor: null }));
  const departed = {
    ...original,
    location_id: null,
    position: null,
    reserved_for: null,
    status: "consumed",
    removal: drink.removal,
  };
  assert.deepEqual(row(id), departed);
  const revised = await save({
    kind: "update",
    type: "note",
    id: note,
    fields: { text: "PRIVATE amended", reason: "PRIVATE edit" },
  });
  await assert.rejects(save(edit([id], { void: { corrects: drank.revision } })), {
    message: "invalid",
  });
  const voided = await save(
    edit([id], { void: { corrects: registration.revision, reason: "PRIVATE duplicate" } }),
  );
  assert.deepEqual(row(id), { ...departed, status: "void", removal: null });
  assert.equal(
    (await read(["annotations"])).data.annotations?.some((a) => a.id === note),
    false,
  );
  await save(edit([id], { restore: { reason: "PRIVATE mistaken void" } }));
  assert.deepEqual(row(id), departed);
  const annotation = (await read(["annotations"])).data.annotations?.find((a) => a.id === note);
  assert.deepEqual(annotation?.subjects, [{ type: "bottle", id }]);
  assert.deepEqual(annotation?.body, { text: "PRIVATE amended" });
  await save(edit([id], { restore: {} }));
  assert.deepEqual(row(id), original);
  await save({
    kind: "update",
    type: "note",
    id: note,
    fields: { withdraw: { reason: "PRIVATE outdated" } },
  });
  const entries = await timeline(id);
  assert.ok(entries);
  const operations = (await read(["operations"])).data.operations;
  assert.doesNotMatch(JSON.stringify([operations, entries]), /PRIVATE|reason|reservedFor/u);
  assert.deepEqual(
    operations?.flatMap((o) =>
      o.changes.flatMap((c) =>
        c.type === "bottle" && c.restore
          ? [c.restore.corrects]
          : c.type === "annotation" && c.corrects !== undefined
            ? [c.corrects]
            : [],
      ),
    ),
    [registration.revision, voided.revision, drank.revision, revised.revision],
  );
  const audit = sql
    .prepare(
      "select effects_json from cellar_operations where site_id='personal' order by revision",
    )
    .all();
  for (const reason of ["edit", "duplicate", "mistaken void", "outdated"])
    assert.ok(JSON.stringify(audit).includes("PRIVATE " + reason));
});

await test("each restore follows its own departure and a second Drink defeats the old Undo", async (t) => {
  const { save, row, read, head } = await fixture(t);
  const ids = ["two", "four"];
  const original = ids.map((id) => row(id));
  const first = await save(edit(["two"], drink));
  const second = await save(edit(["four"], drink));
  await save(edit(["two"], { bottleNumber: "later" }));
  const past = ids.map((id) => row(id));
  await assert.rejects(save(edit(ids, { restore: { corrects: first.revision } })), {
    message: "invalid",
    member: 1,
  });
  assert.deepEqual(
    ids.map((id) => row(id)),
    past,
  );
  const undo = await save(edit(ids, { restore: {} }));
  assert.deepEqual(
    ids.map((id) => row(id)),
    [{ ...original[0], bottle_number: "later" }, original[1]],
  );
  const log = (await read(["operations"], undo.revision ?? "")).data.operations?.[0];
  assert.deepEqual(
    log?.changes.map((c) => c.type === "bottle" && c.restore?.corrects),
    [first.revision, second.revision],
  );
  const latest = await save(edit(["two"], drink));
  await assert.rejects(save(edit(["two"], { restore: { corrects: first.revision } })), {
    message: "invalid",
  });
  assert.equal(head(), latest.revision);
  assert.deepEqual(row("two"), past[0]);
});

await test("correcting a legacy departure never invents an outcome or arrival", async (t) => {
  const { sql, row, save } = await fixture(t);
  sql.exec(`insert into cellar_bottles(site_id,id,status) values
    ('personal','legacy','removed'), ('personal','legacy-consumed','consumed')`);
  const ids = ["legacy", "legacy-consumed"];
  const original = row("legacy");
  const consumed = row("legacy-consumed");
  assert.equal(original.removal, null);
  const unchanged = await save(edit(ids, { editRemoval: { occurredOn: null } }));
  assert.deepEqual(unchanged, { revision: "change", results: [{ updated: [] }] });
  const occurredOn = "2026-01-02";
  await save(edit(ids, { editRemoval: { occurredOn } }));
  assert.deepEqual(row("legacy"), { ...original, removal: { occurredOn } });
  assert.deepEqual(row("legacy-consumed"), { ...consumed, removal: { occurredOn } });
  await save(edit(ids, { editRemoval: { occurredOn: null } }));
  assert.deepEqual(row("legacy"), original);
  assert.deepEqual(row("legacy-consumed"), consumed);
  await save(edit(["legacy"], { editRemoval: { outcome: "loss" } }));
  assert.deepEqual(row("legacy"), { ...original, removal: { outcome: "loss" } });
});

await test("an Undo racing a second Drink cannot mix the old predecessor with a newer inventory", async (t) => {
  for (const stage of ["before snapshot", "before commit"]) {
    const { adapter, save, row, head } = await fixture(t);
    const first = await save(edit(["two"], drink));
    const undo = edit(["two"], { restore: { corrects: first.revision } });
    const batch = adapter.batch.bind(adapter);
    let second: string | null = null;
    t.mock.method(
      adapter,
      "batch",
      async (statements: D1PreparedStatement[]) => {
        const snapshot = stage === "before commit" ? await batch(statements) : undefined;
        await save(undo);
        second = (await save(edit(["two"], drink))).revision;
        return snapshot ?? batch(statements);
      },
      { times: 1 },
    );
    await assert.rejects(save(undo), { message: "stale" });
    assert.notEqual(second, null);
    assert.equal(head(), second);
    assert.partialDeepStrictEqual(row("two"), { status: "consumed", removal: drink.removal });
  }
});

await test("an interrupted multi-bottle correction either rolls back or recovers its single receipt", async (t) => {
  const { sql, adapter, save, request, send, row, head } = await fixture(t);
  const ids = ["two", "four"];
  const original = ids.map((id) => row(id));
  const drank = await save(edit(ids, drink));
  const past = ids.map((id) => row(id));
  const undo = request(edit(ids, { restore: { corrects: drank.revision } }));
  sql.exec(`create trigger interrupt before update on cellar_bottles when old.id='four'
    begin select raise(abort, 'interrupted'); end`);
  await assert.rejects(send(undo), /interrupted/u);
  assert.deepEqual(
    ids.map((id) => row(id)),
    past,
  );
  assert.equal(head(), drank.revision);
  sql.exec("drop trigger interrupt");
  const batch = adapter.batch.bind(adapter);
  let lostReply = false;
  t.mock.method(adapter, "batch", async (statements: D1PreparedStatement[]) => {
    const result = await batch(statements);
    if (!lostReply && head() !== drank.revision) {
      lostReply = true;
      throw new Error("connection lost after commit");
    }
    return result;
  });
  const saved = await send(undo);
  assert.ok(lostReply);
  assert.deepEqual(saved, { revision: head(), results: [{ updated: [0, 1] }] });
  assert.deepEqual(
    ids.map((id) => row(id)),
    original,
  );
  await save(edit(ids, drink));
  assert.deepEqual(await send(undo), saved);
  assert.deepEqual(
    ids.map((id) => row(id)),
    past,
  );
});
