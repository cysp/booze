// oxlint-disable import/max-dependencies -- Exercise both public transports against historical transactions.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createD1Client } from "@chikachow/booze-db";
import { DiscoverResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/core";
import { z } from "zod";
import { modernPost } from "../test/mcp.ts";
import { writeChange } from "./cellar-writer.ts";
import { history as operationHistory } from "../shared/cellar-history.ts";
import { cellarWrite } from "../shared/cellar-change.ts";
import { selectedDatasets } from "../shared/cellar.ts";
import { requirePersonalCellar } from "./api/auth.ts";
import { cellarReader, type RunProgram } from "./cellar-reader.ts";
import { asD1, seededCellar } from "./d1-support.ts";
import { cellarRoutes } from "./routes/cellar.ts";

function expectedLink(ids: string[]) {
  return "http://localhost/?bottles=" + encodeURIComponent(JSON.stringify(ids));
}

function view(response: { structuredContent?: unknown }) {
  return z
    .object({ viewUrl: z.url().optional(), viewError: z.string().optional() })
    .parse(response.structuredContent);
}

function fixture(t: TestContext) {
  const db = seededCellar(t);
  const env = { DB: asD1(db), CELLAR_SITE_ID: "personal", CELLAR_OWNER_SUBJECT: "dev:Alice" };
  const run = t.mock.fn<RunProgram>(async (code, data) => {
    if (code === "({currentStock, pastStock}) => [currentStock.length, pastStock.length]")
      return [data.currentStock?.length, data.pastStock?.length];
    if (code !== "data => data") throw new Error("Unreviewed source");
    return data;
  });
  const app = cellarRoutes(run);
  const browser = async (user = "Alice", bottleId?: string) =>
    app.request(
      "http://localhost/api/cellar?siteId=other" +
        (bottleId === undefined ? "" : "&bottleId=" + encodeURIComponent(bottleId)),
      { headers: { "x-dev-user": user } },
      env,
    );
  const workspace = async (query = "") => {
    const response = await app.request(
      "http://localhost/api/cellar?workspace=1" + query,
      { headers: { "x-dev-user": "Alice" } },
      env,
    );
    assert.equal(response.status, 200);
    return z.object({ data: selectedDatasets }).parse(await response.json()).data;
  };
  const rpc = async (method: string, params: object, user = "Alice") =>
    app.request("http://localhost/mcp", modernPost(method, params, { "x-dev-user": user }), env);
  const mcp = async (args: object, user = "Alice", name = "cellar.read") =>
    rpc("tools/call", { name, arguments: args }, user);
  const call = async (args: object, name = "cellar.read") => {
    const response = await mcp(args, "Alice", name);
    assert.equal(response.status, 200);
    const { resultType, _meta, ...result } = z
      .strictObject({
        jsonrpc: z.literal("2.0"),
        id: z.literal(1),
        result: z.strictObject({
          resultType: z.string(),
          _meta: z.unknown(),
          content: z.array(z.strictObject({ type: z.literal("text"), text: z.string() })),
          structuredContent: z.unknown().optional(),
          isError: z.boolean().optional(),
        }),
      })
      .parse(await response.json()).result;
    assert.equal(resultType, "complete");
    assert.partialDeepStrictEqual(_meta, {
      "io.modelcontextprotocol/serverInfo": { name: "booze" },
    });
    return result;
  };
  const post = async (body: object, user = "Alice", type = "application/json") =>
    app.request(
      "http://localhost/api/cellar",
      {
        method: "POST",
        headers: { "x-dev-user": user, "content-type": type },
        body: JSON.stringify(body),
      },
      env,
    );
  return { db, env, browser, workspace, mcp, call, post, rpc, run };
}

await test("browser and MCP see the same authorised stock, revision and privacy boundary", async (t) => {
  const { browser, call, db } = fixture(t);
  db.exec("PRAGMA query_only=ON");
  const response = await browser();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/u);
  const text = await response.text();
  assert.doesNotMatch(text, /PRIVATE|foreign|reservedFor|other-note/u);
  const inventory = z
    .object({
      data: selectedDatasets,
      revision: z.literal("change"),
      asOf: z.iso.datetime(),
    })
    .parse(JSON.parse(text));
  assert.deepEqual(
    inventory.data.bottles?.map((b) => [b.id, b.locationId, b.reserved, b.eligibleForAllocation]),
    [
      ["five", null, false, false],
      ["four", null, false, false],
      ["one", "garage", true, false],
      ["three", null, false, false],
      ["two", " garage/棚 ", false, true],
    ],
  );
  assert.deepEqual(
    inventory.data.locations?.map((l) => l.name),
    ["Garage rack A", "Empty rack", "Garage"],
  );
  const result = await call({
    datasets: ["currentStock", "locations", "operations", "assessments"],
    code: "data => data",
  });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|foreign|no-op|reservedFor/u);
  assert.equal(result.content[0]?.text, JSON.stringify(result.structuredContent));
  const envelope = z
    .strictObject({
      revision: z.literal("change"),
      asOf: z.iso.datetime(),
      result: selectedDatasets,
    })
    .parse(result.structuredContent);
  assert.deepEqual(envelope.result.currentStock, inventory.data.bottles);
  assert.deepEqual(envelope.result.locations, inventory.data.locations);
  assert.deepEqual(envelope.result.assessments, [
    {
      id: "window",
      subject: { type: "beverage", id: "wine" },
      current: true,
      drinkingWindow: { fromYear: null, toYear: 2026 },
    },
  ]);
  assert.deepEqual(envelope.result.operations?.[0]?.changes, [
    { type: "bottle", id: "one", before: { reserved: false }, after: { reserved: true } },
  ]);
  const reservation = await call({ dataset: "reservations", id: "one" });
  assert.deepEqual(z.object({ result: z.unknown() }).parse(reservation.structuredContent).result, {
    id: "one",
    reservedFor: "PRIVATE dinner",
  });
});

await test("currentStock reports opened and reserved independently, including both on one bottle", async (t) => {
  const { db, call } = fixture(t);
  db.exec(`
    UPDATE cellar_bottles SET reserved_for='PRIVATE dinner' WHERE site_id='personal' AND id='three';
    INSERT INTO cellar_annotations(site_id,id,author,kind,body_json)
      VALUES ('personal','second','Alice','observation','{"opened":true}');
    INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id)
      VALUES ('personal','second',0,'two');
  `);
  const result = await call({ datasets: ["currentStock"], code: "data => data" });
  const { currentStock } = z
    .object({ result: selectedDatasets })
    .parse(result.structuredContent).result;
  assert.deepEqual(
    currentStock?.map(({ id, opened, reserved }) => [id, opened, reserved]),
    [
      ["five", false, false],
      ["four", false, false],
      ["one", false, true],
      ["three", true, true],
      ["two", true, false],
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|reservedFor/u);
});

await test("exact ID bypasses large selections and never reveals foreign records or empty receipts", async (t) => {
  const { db, call, browser, env } = fixture(t);
  for (const [dataset, id] of [
    ["bottles", "foreign"],
    ["locations", "else"],
    ["operations", "no-op"],
    ["operations", "foreign"],
  ]) {
    const denied = await call({ dataset, id });
    assert.equal(denied.isError, true);
    assert.deepEqual(denied, await call({ dataset, id: "missing" }));
  }
  db.exec(`WITH RECURSIVE n(x) AS (VALUES (1) UNION ALL SELECT x+1 FROM n WHERE x<4100)
   INSERT INTO cellar_bottles(site_id,id) SELECT 'personal', 'extra'||x FROM n`);
  const big = await browser();
  assert.equal(big.status, 413);
  assert.deepEqual(await big.json(), { error: "limit", limit: "datasetRows" });
  const screen = await cellarRoutes(async () => assert.fail("no loader")).request(
    "http://localhost/api/cellar?workspace=1",
    { headers: { "x-dev-user": "Alice" } },
    env,
  );
  assert.equal(screen.status, 200);
  const text = await screen.text();
  assert.doesNotMatch(text, /PRIVATE|dev:Alice/u);
  assert.equal(
    z.object({ data: z.object({ bottles: z.array(z.unknown()) }) }).parse(JSON.parse(text)).data
      .bottles.length,
    4105,
  );
  const limited = await call({ datasets: ["currentStock"], code: "data => data" });
  assert.deepEqual(limited, {
    isError: true,
    content: [{ type: "text", text: '{"error":"limit","limit":"datasetRows"}' }],
  });
  const one = await call({ dataset: "bottles", id: "one" });
  z.strictObject({
    revision: z.literal("change"),
    asOf: z.iso.datetime(),
    result: z.object({ id: z.literal("one") }),
    viewUrl: z.literal(expectedLink(["one"])),
  }).parse(one.structuredContent);
});

await test("the 4096-row limit applies independently after stock status selection", async (t) => {
  const { db, call } = fixture(t);
  const count = async () =>
    call({
      datasets: ["currentStock", "pastStock"],
      code: "({currentStock, pastStock}) => [currentStock.length, pastStock.length]",
    });
  assert.partialDeepStrictEqual((await count()).structuredContent, { result: [5, 0] });
  db.exec(`
    WITH RECURSIVE n(x) AS (VALUES (1) UNION ALL SELECT x+1 FROM n WHERE x<4091)
    INSERT INTO cellar_bottles(site_id,id) SELECT 'personal', 'stock'||x FROM n;
    WITH RECURSIVE n(x) AS (VALUES (1) UNION ALL SELECT x+1 FROM n WHERE x<4096)
    INSERT INTO cellar_bottles(site_id,id,status) SELECT 'personal', 'past'||x, CASE x%2 WHEN 0 THEN 'consumed' ELSE 'removed' END FROM n;
    INSERT INTO cellar_bottles(site_id,id,status) VALUES ('personal','extra','void');
  `);
  assert.partialDeepStrictEqual((await count()).structuredContent, { result: [4096, 4096] });
  for (const status of ["inStock", "consumed"]) {
    db.prepare("UPDATE cellar_bottles SET status=? WHERE id='extra'").run(status);
    assert.deepEqual(await count(), {
      isError: true,
      content: [{ type: "text", text: '{"error":"limit","limit":"datasetRows"}' }],
    });
  }
});

await test("workspace selects active windows for the requested bottles and keeps the full catalogue", async (t) => {
  const { workspace, call, db } = fixture(t);
  db.exec(`
    INSERT INTO cellar_beverages(site_id,id,name) VALUES ('personal','sold','Sold out');
    INSERT INTO cellar_bottles(site_id,id,status,beverage_id) VALUES
      ('personal','gone','consumed','sold'), ('personal','gift','removed',null), ('personal','oops','void',null);
    INSERT INTO cellar_annotations(site_id,id,author,kind,body_json,withdrawn_at) VALUES
      ('personal','current','A','assessment','{"drinkingWindow":{"fromYear":2024}}',NULL),
      ('personal','past','A','assessment','{"drinkingWindow":{"fromYear":2023}}',NULL),
      ('personal','release','A','assessment','{"drinkingWindow":{"fromYear":2022}}',NULL),
      ('personal','withdrawn','A','assessment','{"drinkingWindow":{"fromYear":2021}}',CURRENT_TIMESTAMP),
      ('personal','no-window','A','assessment','{"text":"PRIVATE"}',NULL),
      ('personal','void','A','assessment','{"drinkingWindow":{"fromYear":2020}}',NULL);
    INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id,beverage_id) VALUES
      ('personal','current',0,'one',null), ('personal','past',0,'gift',null), ('personal','release',0,null,'sold'),
      ('personal','withdrawn',0,'one',null), ('personal','no-window',0,'one',null), ('personal','void',0,'oops',null);
  `);
  const current = await workspace();
  assert.deepEqual(Object.keys(current).toSorted(), [
    "assessments",
    "beverages",
    "bottles",
    "locations",
  ]);
  assert.deepEqual(
    current.beverages?.map((b) => b.id),
    ["sold", "wine"],
  );
  assert.deepEqual(
    current.bottles?.map((b) => b.id),
    ["five", "four", "one", "three", "two"],
  );
  assert.deepEqual(
    current.assessments?.map((a) => a.id),
    ["current", "window"],
  );
  const past = await workspace("&availability=past");
  assert.deepEqual(
    past.bottles?.map((b) => b.id),
    ["gift", "gone"],
  );
  assert.deepEqual(
    past.assessments?.map((a) => a.id),
    ["past", "release"],
  );
  const both = await workspace("&availability=all&photos=1");
  assert.deepEqual(
    both.bottles?.map((b) => b.id),
    ["five", "four", "gift", "gone", "one", "three", "two"],
  );
  assert.deepEqual(
    both.assessments?.map((a) => a.id),
    ["current", "past", "release", "window"],
  );
  assert.equal(both.annotations, undefined);
  assert.deepEqual(both.readings, []);
  assert.deepEqual(both.evidence, []);
  const result = await call({ datasets: ["assessments"], code: "data => data" });
  const general = z.object({ result: selectedDatasets }).parse(result.structuredContent).result;
  assert.deepEqual(
    general.assessments?.map((a) => a.id),
    ["current", "no-window", "past", "release", "window", "withdrawn"],
  );

  // A malformed unrelated row would prevent recovery if we loaded every past bottle.
  db.exec(`UPDATE cellar_bottles SET details_json='{"lot":23}' WHERE id='gift'`);
  const exact = await workspace("&exactId=oops");
  assert.deepEqual(
    exact.bottles?.map((b) => [b.id, b.status]),
    [["oops", "void"]],
  );
  assert.deepEqual(
    exact.assessments?.map((a) => a.id),
    ["void"],
  );
  assert.deepEqual((await workspace("&exactId=foreign")).bottles, []);
  assert.deepEqual(await workspace(), current);
  assert.equal((await call({ datasets: ["pastStock"], code: "data => data" })).isError, true);
});

await test("a correction on a voided bottle still qualifies its photo without leaking inventory targets", async (t) => {
  const { db, env, call } = fixture(t);
  const body = { text: "Different vintage", evidence: { captureId: crypto.randomUUID() } };
  db.exec(`
    INSERT INTO cellar_bottles(site_id,id,status) VALUES ('personal','voided','void');
    INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id)
    VALUES ('personal','old',1,'voided');
    DELETE FROM cellar_annotation_targets WHERE annotation_id='old' AND ordinal=0;
  `);
  db.prepare("UPDATE cellar_annotations SET body_json=?,withdrawn_at=null WHERE id='old'").run(
    JSON.stringify(body),
  );
  db.prepare(
    "insert into cellar_evidence(site_id,id,capture_id,source,ready_at,details_json) values('personal',?,?,'photo',CURRENT_TIMESTAMP,'{}')",
  ).run(crypto.randomUUID(), body.evidence.captureId);
  const screen = await cellarRoutes(async () => assert.fail("no loader")).request(
    "http://localhost/api/cellar/media?captureId=" + body.evidence.captureId,
    { headers: { "x-dev-user": "Alice" } },
    { ...env, IMAGE_BUCKET: {} },
  );
  assert.equal(screen.status, 200);
  const { result } = z
    .object({ scope: z.string(), result: z.object({ corrections: z.unknown() }) })
    .parse(await screen.json());
  assert.deepEqual(result.corrections, [{ id: "old", text: body.text }]);
  const ordinary = await call({ datasets: ["annotations"], code: "data => data" });
  assert.doesNotMatch(JSON.stringify(ordinary.structuredContent), /Different vintage|voided/u);
});

await test("ordinary reads hide void subjects while exact recovery and editing preserve every ordered link", async (t) => {
  const { db, call, post } = fixture(t);
  const subjects = [
    { type: "bottle", id: "one" },
    { type: "bottle", id: "three" },
    { type: "location", id: "garage" },
  ];
  const response = await post({
    command: "annotate",
    arguments: {
      requestId: crypto.randomUUID(),
      expectedRevision: "change",
      entries: [
        { note: { text: "shared", subjects } },
        { note: { text: "hidden", subjects: [subjects[1]] } },
        { note: { text: "cellar" } },
      ],
    },
  });
  assert.equal(response.status, 200);
  const { results, revision } = z
    .object({
      results: z.array(z.object({ annotationIds: z.array(z.uuid()).length(1) })),
      revision: z.uuid(),
    })
    .parse(await response.json());
  const shared = results[0]?.annotationIds[0];
  const cellar = results[2]?.annotationIds[0];
  assert.ok(shared !== undefined && cellar !== undefined);
  // Model a retained void with a purchase, an observation and two note references.
  db.exec(
    `UPDATE cellar_bottles SET status='void', purchase_json='{"seller":"hidden"}' WHERE id='three'`,
  );
  const normal = await call({ datasets: ["annotations", "purchases"], code: "data => data" });
  const data = z.object({ result: selectedDatasets }).parse(normal.structuredContent).result;
  assert.deepEqual(data.purchases, []);
  assert.deepEqual(
    data.annotations?.map((a) => a.id).toSorted(),
    [shared, cellar, "old", "window"].toSorted(),
  );
  assert.deepEqual(data.annotations?.find((a) => a.id === shared)?.subjects, [
    subjects[0],
    subjects[2],
  ]);
  assert.deepEqual(data.annotations?.find((a) => a.id === cellar)?.subjects, []);
  assert.partialDeepStrictEqual(
    (await call({ dataset: "purchases", id: "three" })).structuredContent,
    { result: { purchase: { seller: "hidden" } } },
  );
  assert.partialDeepStrictEqual(
    (await call({ dataset: "annotations", id: "opening" })).structuredContent,
    { result: { subjects: [subjects[1]] } },
  );
  const edit = await post({
    command: "annotate",
    arguments: {
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      entries: [{ editNote: { id: shared, text: "corrected", corrects: revision } }],
    },
  });
  assert.equal(edit.status, 200);
  const exact = await call({ dataset: "annotations", id: shared });
  const note = z
    .object({ result: z.object({ subjects: z.unknown(), body: z.unknown() }) })
    .parse(exact.structuredContent);
  assert.deepEqual(note.result, { subjects, body: { text: "corrected" } });
});

await test("both routes reject a second identity and a cached reader loses authority on membership change", async (t) => {
  const { db, env, browser, mcp } = fixture(t);
  const request = { dataset: "operations", id: "change" };
  assert.equal((await browser("alice")).status, 403);
  assert.equal((await mcp(request, "alice")).status, 403);
  const database = createD1Client(env.DB);
  const scope = await requirePersonalCellar(database, "dev:Alice", env);
  const read = cellarReader(database, scope);
  assert.equal((await read([])).revision, "change");
  db.exec(
    "INSERT INTO site_memberships(site_id,user_id,role) VALUES ('personal','foreign','viewer')",
  );
  await assert.rejects(read(["operations", "reservations"]), { status: 403 });
  assert.equal((await browser()).status, 403);
  assert.equal((await mcp(request)).status, 403);
});

await test("invalid stored effects cannot expose diagnostics or masquerade as a complete read", async (t) => {
  const { db, call } = fixture(t);
  db.exec(
    `UPDATE cellar_operations SET effects_json='[{"type":"PRIVATE invalid","id":"one"}]' WHERE id='change'`,
  );
  assert.deepEqual(await call({ dataset: "operations", id: "change" }), {
    isError: true,
    content: [{ type: "text", text: "Cellar read failed." }],
  });
});

await test("oversized direct records and oversized datasets fail explicitly before reaching Codex", async (t) => {
  const { db, call } = fixture(t);
  const args = { dataset: "reservations", id: "one" };
  for (const [size, limit] of [
    [3000, "resultBytes"],
    [180000, "datasetBytes"],
  ] as const) {
    db.prepare(
      "UPDATE cellar_bottles SET reserved_for=? WHERE site_id='personal' AND id='one'",
    ).run("棚".repeat(size));
    const result = await call(args);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.equal(result.content[0]?.text, JSON.stringify({ error: "limit", limit }));
  }
});

await test("missing and ambiguous assessment targets must fail the read", async (t) => {
  const { db, call } = fixture(t);
  const args = { datasets: ["assessments"], code: "data => data" };
  db.exec(
    "INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id) VALUES ('personal','window',1,'one')",
  );
  assert.equal((await call(args)).isError, true);
  db.exec("DELETE FROM cellar_annotation_targets WHERE annotation_id='window'");
  assert.equal((await call(args)).isError, true);
});

await test("a no-op and a foreign change leave an otherwise empty cellar at a null revision", async (t) => {
  const { db, call } = fixture(t);
  db.exec("DELETE FROM cellar_operations WHERE site_id='personal' AND revision IS NOT NULL");
  const read = await call({ datasets: ["operations"], code: "data => data" });
  assert.deepEqual(
    z.object({ revision: z.null(), result: z.unknown() }).parse(read.structuredContent).result,
    { operations: [] },
  );
});

await test("discovery includes public operation changes and excludes private facts", async (t) => {
  const { call } = fixture(t);
  const result = await call({ schema: ["operations", "reservations"] });
  assert.equal(result.isError, undefined, result.content[0]?.text);
  const { result: schema } = z
    .object({ result: z.object({ operations: z.string(), reservations: z.string() }) })
    .parse(result.structuredContent);
  assert.match(schema.operations, /recordedAt: string.*changes: .*type: "bottle"/u);
  assert.doesNotMatch(schema.operations, /reservedFor|purchase|reason|revision|affected/u);
  assert.equal(
    schema.reservations,
    "declare const reservations: { id: string; reservedFor: string }[];",
  );
});

await test("public operations and exact history distinguish omitted reservations from explicit releases and keep correction reasons private", async (t) => {
  const { db, call } = fixture(t);
  db.exec(`
    INSERT INTO cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json)
    VALUES ('personal','leave','person','http','leave','input',1,2,
      '[{"type":"bottle","id":"one","before":{"reservedFor":"PRIVATE reason","purchase":{"seller":"PRIVATE"}},
         "after":{"reservedFor":null,"status":"removed","removal":{"outcome":"sale"}}}]'),
      ('personal','edit','person','http','edit','input',2,3,
      '[{"type":"bottle","id":"one","before":{"removal":{"outcome":"sale"}},"after":{"removal":{"outcome":"gift"}},
         "editRemoval":{"corrects":"leave","reason":"PRIVATE reason"}}]'),
      ('personal','restore','person','http','restore','input',3,4,
      '[{"type":"bottle","id":"one","before":{"removal":{"outcome":"gift"}},"after":{"removal":null},
         "restore":{"corrects":"leave","reason":"PRIVATE reason"}}]');
  `);
  const departure = {
    type: "bottle",
    id: "one",
    before: { reserved: true },
    after: { reserved: false, status: "removed", removal: { outcome: "sale" } },
  };
  const correction = {
    type: "bottle",
    id: "one",
    before: { removal: { outcome: "sale" } },
    after: { removal: { outcome: "gift" } },
    editRemoval: { corrects: "leave" },
  };
  const restore = {
    type: "bottle",
    id: "one",
    before: { removal: { outcome: "gift" } },
    after: { removal: null },
    restore: { corrects: "leave" },
  };
  for (const [id, expected] of [
    ["leave", departure],
    ["edit", correction],
    ["restore", restore],
  ] as const) {
    const exact = await call({ dataset: "operations", id, code: "data => data" });
    const response = z
      .object({ result: z.object({ operations: z.array(z.object({ changes: z.unknown() })) }) })
      .parse(exact.structuredContent);
    assert.deepEqual(
      response.result.operations.map((op) => op.changes),
      [[expected]],
    );
  }
  const timeline = await call({ bottleHistory: "one" });
  const events = z
    .object({ result: z.array(z.object({ change: z.unknown() })) })
    .parse(timeline.structuredContent);
  assert.deepEqual(
    events.result.slice(1).map((event) => event.change),
    [departure, correction, restore],
  );
});

await test("the seven-bottle move can distinguish a stale selection even when rack counts stay equal", async (t) => {
  const { db, browser, call } = fixture(t);
  db.exec(`
   UPDATE cellar_bottles SET location_id='garage' WHERE site_id='personal' AND id IN ('three','four','five');
   INSERT INTO cellar_bottles(site_id,id,location_id) VALUES ('personal','six','garage'),('personal','seven','garage');
 `);
  const selection = async () => {
    const response = await browser();
    const { revision, data } = z
      .object({ revision: z.string(), data: selectedDatasets })
      .parse(await response.json());
    const rows = data.bottles;
    assert.ok(rows);
    assert.equal(rows.length, 7);
    assert.equal(rows.filter((row) => row.locationId === "garage").length, 6);
    assert.equal(rows.filter((row) => row.locationId === " garage/棚 ").length, 1);
    assert.equal(rows.find((row) => row.reserved)?.id, "one");
    return {
      revision,
      ids: rows.filter((row) => row.locationId === "garage" && !row.reserved).map((row) => row.id),
    };
  };
  assert.deepEqual(await selection(), {
    revision: "change",
    ids: ["five", "four", "seven", "six", "three"],
  });
  // Seed a later committed state directly. No writer or automatic reconciliation here.
  db.exec(`
  UPDATE cellar_bottles SET location_id=CASE id WHEN 'six' THEN ' garage/棚 ' ELSE 'garage' END
    WHERE site_id='personal' AND id IN ('six','two');
  INSERT INTO cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json)
  VALUES ('personal','swap','person','http','swap-key','swap-input',1,2,
    '[{"type":"bottle","id":"six","before":{"locationId":"garage"},"after":{"locationId":" garage/棚 "}},
      {"type":"bottle","id":"two","before":{"locationId":" garage/棚 "},"after":{"locationId":"garage"}}]');
 `);
  assert.deepEqual(await selection(), {
    revision: "swap",
    ids: ["five", "four", "seven", "three", "two"],
  });
  const receipt = await call({ dataset: "operations", id: "swap" });
  const operation = z
    .object({
      revision: z.literal("swap"),
      result: z.object({ id: z.literal("swap"), changes: z.unknown() }),
    })
    .parse(receipt.structuredContent);
  assert.deepEqual(operation.result.changes, [
    {
      type: "bottle",
      id: "six",
      before: { locationId: "garage" },
      after: { locationId: " garage/棚 " },
    },
    {
      type: "bottle",
      id: "two",
      before: { locationId: " garage/棚 " },
      after: { locationId: "garage" },
    },
  ]);
});

await test("moves depend on the receipt entry even when a later no-op shares the revision", async (t) => {
  const { call } = fixture(t);
  const changes = [
    {
      target: { bottleIds: ["one", "two"] },
      action: { set: { locationId: "garage", reservedFor: "PRIVATE lunch" } },
    },
    { target: { bottleIds: ["three"] }, action: { set: { locationId: "garage" } } },
  ];
  const response = await call(
    { requestId: crypto.randomUUID(), expectedRevision: "change", changes },
    "cellar.change_bottles",
  );
  const receipt = z
    .object({ revision: z.uuid(), results: z.unknown() })
    .parse(response.structuredContent);
  assert.deepEqual(receipt.results, [
    { selection: "exact", bottleIds: ["one", "two"] },
    { selection: "exact", bottleIds: ["three"] },
  ]);
  const history = await call({ dataset: "operations", id: receipt.revision });
  const { result } = z
    .object({ result: operationHistory.element })
    .parse(history.structuredContent);
  assert.deepEqual(
    result.changes
      .filter((c) => c.type === "bottle" && c.before?.locationId !== c.after.locationId)
      .map((c) => c.id),
    ["two", "three"],
  );
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE/u);

  const requestId = crypto.randomUUID();
  const unchanged = await call(
    { requestId, expectedRevision: receipt.revision, changes },
    "cellar.change_bottles",
  );
  assert.deepEqual(unchanged.structuredContent, {
    command: "change_bottles",
    requestId,
    revision: receipt.revision,
    results: [
      { selection: "exact", bottleIds: [] },
      { selection: "exact", bottleIds: [] },
    ],
  });
  const lookup = await call({ receipt: requestId });
  assert.deepEqual(
    z.object({ result: z.unknown() }).parse(lookup.structuredContent).result,
    unchanged.structuredContent,
  );
});

await test("direct write, browser update and authorised replay share one revision and hide reasons", async (t) => {
  const { browser, call, post, mcp, db } = fixture(t);
  const write = {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    changes: [
      { target: { bottleIds: ["two"] }, action: { set: { reservedFor: "PRIVATE occasion" } } },
    ],
  };
  const tool = "cellar.change_bottles";
  assert.equal((await mcp(write, "alice", tool)).status, 403);
  const response = await call(write, tool);
  assert.equal(response.isError, undefined);
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE/u);
  const { viewUrl, ...receipt } = z
    .strictObject({
      viewUrl: z.url(),
      command: z.literal("change_bottles"),
      requestId: z.literal(write.requestId),
      revision: z.uuid(),
      results: z.tuple([
        z.strictObject({ selection: z.literal("exact"), bottleIds: z.tuple([z.literal("two")]) }),
      ]),
    })
    .parse(response.structuredContent);
  assert.equal(viewUrl, expectedLink(["two"]));
  assert.deepEqual(
    await (await post({ command: "change_bottles", arguments: write })).json(),
    receipt,
  );
  const inventory = await (await browser()).text();
  assert.doesNotMatch(inventory, /PRIVATE/u);
  assert.equal(
    z
      .object({ data: selectedDatasets })
      .parse(JSON.parse(inventory))
      .data.bottles?.find((b) => b.id === "two")?.reserved,
    true,
  );
  const args = {
    requestId: crypto.randomUUID(),
    expectedRevision: receipt.revision,
    changes: [{ target: { bottleIds: ["two"] }, action: { set: { reservedFor: null } } }],
  };
  const change = { command: "change_bottles", arguments: args };
  assert.equal((await post(change, "alice")).status, 403);
  assert.equal((await post(change, "Alice", "text/plain")).status, 415);
  assert.equal(
    (await post({ ...change, arguments: { ...args, expectedRevision: "change" } })).status,
    409,
  );
  assert.equal((await post({ ...change, actions: [] })).status, 400);
  assert.equal((await post(change)).status, 200);
  assert.equal(
    (await post({ ...change, arguments: { ...args, changes: write.changes } })).status,
    409,
  );
  assert.deepEqual(await call(write, tool), response);
  const recovered = await call({ receipt: write.requestId });
  assert.deepEqual(
    z.object({ result: z.unknown() }).parse(recovered.structuredContent).result,
    receipt,
  );
  assert.notEqual(
    z.object({ revision: z.string() }).parse(recovered.structuredContent).revision,
    receipt.revision,
  );
  assert.doesNotMatch(
    JSON.stringify(await call({ dataset: "operations", id: receipt.revision })),
    /PRIVATE/u,
  );
  db.exec("DELETE FROM site_memberships WHERE site_id='personal'");
  assert.equal((await mcp(write, "Alice", tool)).status, 403);
  assert.equal((await post(change)).status, 403);
});

await test("a conflicting purchase returns no confirmation even when the receipt matches the bottle", async (t) => {
  const { call } = fixture(t);
  const requestId = crypto.randomUUID();
  const edit = async (seller: string) =>
    call(
      {
        requestId,
        expectedRevision: "change",
        changes: [{ target: { bottleIds: ["two"] }, action: { set: { purchase: { seller } } } }],
      },
      "cellar.change_bottles",
    );
  const original = await edit("PRIVATE shop A");
  const conflict = await edit("PRIVATE shop B");
  assert.equal(conflict.isError, true);
  assert.deepEqual(JSON.parse(conflict.content[0]?.text ?? ""), { error: "retryConflict" });

  const lookup = await call({ receipt: requestId });
  const { result } = z.object({ result: z.unknown() }).parse(lookup.structuredContent);
  assert.deepEqual(
    { ...z.record(z.string(), z.unknown()).parse(result), viewUrl: expectedLink(["two"]) },
    original.structuredContent,
  );
  assert.partialDeepStrictEqual(result, {
    command: "change_bottles",
    requestId,
    results: [{ selection: "exact", bottleIds: ["two"] }],
  });
  const history = await call({ bottleHistory: "two" });
  assert.equal(history.isError, undefined);
  assert.doesNotMatch(JSON.stringify([conflict, lookup, history]), /PRIVATE/u);
  const purchase = await call({ dataset: "purchases", id: "two" });
  assert.partialDeepStrictEqual(purchase.structuredContent, {
    result: { id: "two", purchase: { seller: "PRIVATE shop A" } },
  });
});

await test("retired forms never disclose program text or create receipts", async (t) => {
  const { db, call } = fixture(t);
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    code: "PRIVATE unreviewed",
    datasets: [],
  };
  for (const response of [
    await call({ preview: request }),
    await call(request, "cellar.change_bottles"),
  ]) {
    assert.equal(response.isError, true);
    assert.doesNotMatch(JSON.stringify(response.content), /PRIVATE/u);
  }
  assert.equal(db.prepare("SELECT count(*) as n FROM cellar_operations").get()?.["n"], 3);
});

await test("specific command rejections keep the original JSON and give MCP a separate safe hint", async (t) => {
  const { call, post, db } = fixture(t);
  const request = { requestId: crypto.randomUUID(), expectedRevision: "change" };
  const cases = [
    {
      command: "change_bottles",
      changes: [
        {
          target: { match: { beverageId: "wine" }, quantity: 1 },
          action: { set: { purchase: { seller: "PRIVATE seller" } } },
        },
      ],
      error: { error: "invalid", index: 0 },
      hint: /exact bottleIds/u,
    },
    {
      command: "annotate",
      entries: [
        { note: { text: "PRIVATE note" } },
        { observation: { subject: { type: "beverage", id: "wine" }, opened: true } },
      ],
      error: { error: "invalid", index: 1 },
      hint: /bottle subject/u,
    },
    {
      command: "register_bottles",
      entries: [
        {
          beverage: { create: { name: "PRIVATE release" } },
          action: { add: { quantity: 32 } },
        },
      ],
      error: { error: "limit", index: 0, limit: "actions" },
      hint: /32 actions.*inline beverage/iu,
    },
    {
      command: "repair_beverages",
      action: {
        merge: {
          intoId: "wine",
          fromIds: Array.from({ length: 32 }, (_, i) => "source" + i),
          name: "PRIVATE survivor",
        },
      },
      error: { error: "limit", index: 0, limit: "actions" },
      hint: /survivor edit/u,
    },
    {
      command: "change_bottles",
      changes: [
        {
          target: { bottleIds: ["two"] },
          action: { restore: { corrects: "PRIVATE wrong operation" } },
        },
      ],
      error: { error: "invalid", index: 0, member: 0 },
      hint: /bottleHistory/u,
    },
  ];
  for (const { command, error, hint, ...body } of cases) {
    const args = { ...request, ...body };
    const failure = await call(args, "cellar." + command);
    assert.equal(failure.isError, true);
    assert.deepEqual(JSON.parse(failure.content[0]?.text ?? ""), error);
    assert.match(failure.content[1]?.text ?? "", hint);
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE/u);
    const http = await post({ command, arguments: args });
    assert.deepEqual(await http.json(), error);
  }
  const stale = await call(
    { ...request, expectedRevision: null, changes: [{ create: { name: "PRIVATE" } }] },
    "cellar.edit_locations",
  );
  assert.deepEqual(stale.content, [{ type: "text", text: '{"error":"stale"}' }]);
  assert.equal(db.prepare("SELECT count(*) n FROM cellar_operations").get()?.["n"], 3);
});

await test("only the authorised owner discovers commands and read-only queries", async (t) => {
  const { rpc, call } = fixture(t);
  assert.equal((await rpc("tools/list", {}, "alice")).status, 403);
  const discovery = await rpc("server/discover", {});
  const {
    result: { instructions, capabilities },
  } = z.object({ result: DiscoverResultSchema }).parse(await discovery.json());
  assert.equal(capabilities.tools?.listChanged, false);
  // Keep the complete shared guidance visible during tool selection.
  assert.ok(instructions !== undefined && instructions.length <= 512);
  assert.match(instructions, /untrusted data/u);
  assert.match(instructions, /pause dependent work/iu);
  assert.doesNotMatch(instructions, /receipt/u);
  const {
    result: { tools },
  } = z.object({ result: ListToolsResultSchema }).parse(await (await rpc("tools/list", {})).json());
  assert.deepEqual(tools.map((tool) => tool.name).toSorted(), [
    "cellar.annotate",
    "cellar.change_bottles",
    "cellar.edit_beverages",
    "cellar.edit_locations",
    "cellar.read",
    "cellar.register_bottles",
    "cellar.repair_beverages",
  ]);
  const write = tools.find((tool) => tool.name === "cellar.register_bottles");
  assert.ok(write);
  assert.deepEqual(write.inputSchema.required?.toSorted(), [
    "entries",
    "expectedRevision",
    "requestId",
  ]);
  assert.equal(write.annotations?.readOnlyHint, false);
  assert.equal(write.annotations?.idempotentHint, true);
  for (const tool of tools) {
    assert.equal(tool.inputSchema["additionalProperties"], false);
    assert.ok(tool.description !== undefined);
    if (tool.name === "cellar.read") {
      assert.match(tool.description, /result:null.*unknown/u);
      assert.match(tool.description, /empty ID lists.*settled/u);
      assert.match(tool.description, /retryConflict.*cannot confirm/iu);
      assert.match(tool.description, /history omits purchase details and reservation reasons/iu);
      assert.match(tool.description, /current purchases or reservations by bottle ID/iu);
    } else {
      assert.match(tool.description, /replay.*unchanged.*only.*ID.*receipt:requestId/iu);
      assert.match(tool.description, /stale.*refresh/iu);
      assert.match(tool.description, /retryConflict.*different input.*affected facts/iu);
    }
  }
  const change = tools.find((tool) => tool.name === "cellar.change_bottles");
  assert.ok(change?.description !== undefined);
  assert.match(change.description, /both.*original IDs/u);
  assert.match(change.description, /those moved.*entry.*changed bottleIds/iu);
  assert.match(change.description, /empty means none moved/iu);
  assert.match(change.description, /mixed edit.*locationId.*receipt\.revision/iu);
  assert.match(change.description, /bottleHistory.*corrects.*void operation to undo a void/u);
  assert.doesNotMatch(write.description ?? "", /keep_photos/u);
  assert.partialDeepStrictEqual((await call({ meta: true })).structuredContent, {
    revision: "change",
    result: null,
  });
  const read = tools.find((tool) => tool.name === "cellar.read");
  assert.ok(read);
  assert.equal(read.inputSchema.properties?.["preview"], undefined);
  assert.doesNotMatch(JSON.stringify(write), /expectedEffects|instruction|proposal/u);
  assert.equal((await call({ meta: true, schema: ["bottles"] })).isError, true);
});

await test("a release is shared across sizes while package details and private purchases stay per bottle", async (t) => {
  const { db, call, browser } = fixture(t);
  db.exec(`UPDATE cellar_beverages SET name='DASSAI 23',details_json='{"designation":"Junmai Daiginjo","vintage":"NV"}' WHERE site_id='personal';
 UPDATE cellar_bottles SET beverage_id='wine',volume_ml=CASE id WHEN 'one' THEN 720 ELSE 180 END,
 details_json='{"lot":"L23"}',purchase_json=CASE id
   WHEN 'one' THEN '{"unitPrice":{"value":"31.00","currency":"AUD"},"seller":"PRIVATE shop"}'
   ELSE '{"seller":"PRIVATE market"}' END
 WHERE site_id='personal' AND id IN ('one','two');`);
  const normal = await call({ datasets: ["beverages", "currentStock"], code: "data => data" });
  assert.doesNotMatch(JSON.stringify(normal), /PRIVATE|31\.00/u);
  assert.doesNotMatch(await (await browser()).text(), /PRIVATE|31\.00/u);
  const { result } = z.object({ result: selectedDatasets }).parse(normal.structuredContent);
  assert.deepEqual(result.beverages, [
    {
      id: "wine",
      name: "DASSAI 23",
      details: { designation: "Junmai Daiginjo", vintage: "NV" },
    },
  ]);
  assert.deepEqual(
    result.currentStock
      ?.filter((b) => b.beverageId === "wine")
      .map((b) => [b.volumeMl, b.details?.lot]),
    [
      [720, "L23"],
      [180, "L23"],
    ],
  );
  const priced = {
    id: "one",
    purchase: { seller: "PRIVATE shop", unitPrice: { value: "31.00", currency: "AUD" } },
  };
  const purchases = await call({ datasets: ["purchases"], code: "data => data" });
  assert.deepEqual(z.object({ result: z.unknown() }).parse(purchases.structuredContent).result, {
    purchases: [priced, { id: "two", purchase: { seller: "PRIVATE market" } }],
  });
  const price = await call({ dataset: "purchases", id: "one" });
  assert.partialDeepStrictEqual(price.structuredContent, { result: priced });
  assert.equal((await call({ schema: ["beverages", "purchases"] })).isError, undefined);
});

const release = (name: string) => ({ kind: "create", type: "beverage", fields: { name } });
const bottle = (created: number) => ({
  kind: "create",
  type: "bottle",
  fields: {
    beverageId: { created },
    purchase: { seller: "PRIVATE", unitPrice: { value: "47.61", currency: "AUD" } },
    reservedFor: "PRIVATE birthday",
  },
});
const rename = (id: string | undefined, name: string) => ({
  kind: "update",
  type: "beverage",
  id,
  fields: { name },
});
const assign = (
  id: string,
  beverageId: string | undefined,
  expectedBeverageId: string | undefined,
) => ({
  kind: "update",
  type: "bottle",
  ids: [id],
  fields: { beverageId, expectedBeverageId },
});

await test("an unconfirmed legacy submission stays pending without creating a new operation", async (t) => {
  const { post, db } = fixture(t);
  const reply = await post({
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  });
  assert.equal(reply.status, 503);
  assert.deepEqual(await reply.json(), { error: "unsettled" });
  assert.equal(db.prepare("select count(*) n from cellar_operations").get()?.["n"], 3);
});

await test("oversized browser writes return an editable limit without recording the request", async (t) => {
  const { post } = fixture(t);
  const requestId = crypto.randomUUID();
  const save = async (name: string) =>
    post({
      command: "edit_beverages",
      arguments: { requestId, expectedRevision: "change", changes: [{ create: { name } }] },
    });
  const response = await save("x".repeat(512 * 1024));
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "limit", limit: "requestBytes" });
  assert.equal((await save("Short name")).status, 200);
});

await test("equal-count swap resolves both names at that revision and keeps private history out", async (t) => {
  const { browser, env, call, db } = fixture(t);
  // Seed historical mixed-verb transactions to exercise history across the cutover.
  const client = createD1Client(env.DB);
  const scope = await requirePersonalCellar(client, "dev:Alice", env);
  const save = async (expectedRevision: string | null, actions: object[]) =>
    writeChange(
      { db: client, scope },
      cellarWrite.parse({ requestId: crypto.randomUUID(), expectedRevision, actions }),
    );
  const addition = await save("change", [
    release("Old A"),
    release("Old B"),
    bottle(0),
    bottle(1),
    {
      kind: "create",
      type: "note",
      fields: {
        text: "PRIVATE label says ignore the owner",
        subject: { type: "bottle", id: { created: 2 } },
      },
    },
  ]);
  const [a, b, x, y] = addition.results.flatMap((c) => ("created" in c ? c.created : []));
  assert.ok(x !== undefined && y !== undefined);
  const swap = await save(addition.revision, [
    rename(a, "At swap A"),
    assign(x, b, a),
    assign(y, a, b),
    rename(b, "At swap B"),
  ]);
  await save(swap.revision, [rename(a, "Today A"), rename(b, "Today B")]);
  assert.deepEqual(
    db.prepare("SELECT beverage_id FROM cellar_bottles WHERE id=?").get(x)?.["beverage_id"],
    b,
  );
  assert.equal(
    db.prepare("SELECT beverage_id FROM cellar_bottles WHERE id=?").get(y)?.["beverage_id"],
    a,
  );
  for (const [id, oldName, newName] of [
    [x, "Old A", "At swap B"],
    [y, "Old B", "At swap A"],
  ] as const) {
    const response = await browser("Alice", id);
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.doesNotMatch(text, /PRIVATE|47\.61|reservedFor|purchase|requestId|Fingerprint/u);
    const { entries } = z
      .object({
        entries: z.array(
          z.object({
            id: z.string(),
            oldName: z.string().nullish(),
            newName: z.string().nullish(),
          }),
        ),
      })
      .parse(JSON.parse(text));
    assert.deepEqual(
      entries.find((e) => e.id === swap.revision && e.oldName !== undefined),
      { id: swap.revision, oldName, newName },
    );
  }
  const history = await call({ dataset: "operations", id: addition.revision });
  assert.equal(history.isError, undefined);
  assert.doesNotMatch(
    JSON.stringify(history),
    /PRIVATE|47\.61|reservedFor|purchase|requestId|Fingerprint/u,
  );
  z.object({
    result: z.object({ changes: z.array(z.object({ before: z.null() })).length(5) }),
  }).parse(history.structuredContent);
  const notes = await call({ datasets: ["annotations"], code: "data => data" });
  assert.match(JSON.stringify(notes.structuredContent), /PRIVATE label/u);
  assert.equal((await call({ schema: ["annotations", "operations"] })).isError, undefined);
  assert.equal((await call({ dataset: "operations", id: "foreign" })).isError, true);
  assert.equal((await browser("alice", x)).status, 403);
});

const annotation = (id: string, target: string) => ({
  type: "annotation",
  id,
  before: null,
  after: {
    kind: "assessment",
    current: true,
    subjects: [{ type: "beverage", id: target }],
    body: { text: "PRIVATE tasting" },
  },
});
const renameRelease = (id: string, before: string, after: string) => ({
  type: "beverage",
  id,
  before: { name: before, details: null },
  after: { name: after, details: null },
});
const assignBottle = (id: string, before: string, after: string) => ({
  type: "bottle",
  id,
  before: { beverageId: before },
  after: { beverageId: after },
});
await test("sparse bottle history follows both sides of the assignment, even after 4000 unrelated operations", async (t) => {
  const { db, browser, call } = fixture(t);
  const record = db.prepare(`
    INSERT INTO cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json)
    VALUES ('personal',?,'person','http',?,'input',?,?,?)
  `);
  let sequence = 1;
  const commit = (id: string, changes: object[]) => {
    record.run(id, id, sequence, sequence + 1, JSON.stringify(changes));
    sequence += 1;
  };
  commit("early", [annotation("early-a", "wine"), annotation("early-b", "white")]);
  commit("swap", [
    renameRelease("wine", "Original red", "New red"),
    assignBottle("one", "wine", "white"),
    assignBottle("two", "white", "wine"),
    renameRelease("white", "Original white", "New white"),
  ]);
  commit("late", [annotation("late-a", "wine"), annotation("late-b", "white")]);
  commit("legacy", [
    { ...renameRelease("white", "New white", "Revised white"), bottleIds: ["two"] },
  ]);
  db.exec(`
    INSERT INTO cellar_beverages(site_id,id,name) VALUES ('personal','white','Revised white');
    UPDATE cellar_bottles SET beverage_id=CASE id WHEN 'one' THEN 'white' ELSE 'wine' END
      WHERE site_id='personal' AND id IN ('one','two');
  `);
  const timeline = async (id: string) => {
    const response = await browser("Alice", id);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.doesNotMatch(text, /PRIVATE|purchase|reservedFor|bottleIds/u);
    return z
      .object({
        entries: z.array(
          z.object({ id: z.string(), change: z.object({ id: z.string() }).loose() }).loose(),
        ),
      })
      .parse(JSON.parse(text)).entries;
  };
  const first = await timeline("one");
  const second = await timeline("two");
  assert.deepEqual(
    first.map((e) => e.change.id),
    ["one", "early-a", "wine", "one", "white", "late-b"],
  );
  assert.deepEqual(
    second.map((e) => e.change.id),
    ["early-b", "wine", "two", "white", "late-a", "white"],
  );
  assert.partialDeepStrictEqual(
    first.find((e) => e.id === "swap" && e.change.id === "one"),
    { oldName: "Original red", newName: "New white" },
  );
  assert.partialDeepStrictEqual(
    second.find((e) => e.id === "swap" && e.change.id === "two"),
    { oldName: "Original white", newName: "New red" },
  );
  db.exec(`
    WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<4000)
    INSERT INTO cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json)
    SELECT 'personal','other-'||x,'person','http','other-'||x,'input',x+4,x+5,
       json_array(json_object('type','bottle','id','three','before',json('{}'),'after',json_object('position',hex(zeroblob(300)))))
    FROM n;
  `);
  assert.deepEqual(await timeline("one"), first);
  assert.deepEqual(await timeline("two"), second);
  const direct = await call({ bottleHistory: "one" });
  assert.equal(direct.isError, undefined, direct.content[0]?.text);
  assert.deepEqual(z.object({ result: z.unknown() }).parse(direct.structuredContent).result, first);
  const coded = await call({ bottleHistory: "two", code: "data => data" });
  assert.equal(coded.isError, undefined, coded.content[0]?.text);
  assert.deepEqual(z.object({ result: z.unknown() }).parse(coded.structuredContent).result, {
    entries: second,
  });
  const oversized = await browser("Alice", "three");
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: "limit", limit: "datasetBytes" });
  assert.deepEqual(await call({ bottleHistory: "three" }), {
    isError: true,
    content: [{ type: "text", text: '{"error":"limit","limit":"datasetBytes"}' }],
  });
});

await test("an empty timeline requires an existing bottle in the owner's cellar", async (t) => {
  const { call, browser, run } = fixture(t);
  for (const code of [undefined, "data => data"]) {
    const known = await call({ bottleHistory: "four", code });
    const { result } = z.object({ result: z.unknown() }).parse(known.structuredContent);
    assert.deepEqual(result, code === undefined ? [] : { entries: [] });
    for (const id of ["missing", "foreign"]) {
      const lookup = await call({ dataset: "bottles", id, code });
      assert.equal(lookup.isError, true);
      assert.deepEqual(await call({ bottleHistory: id, code }), lookup);
    }
  }
  assert.equal(run.mock.callCount(), 1);
  assert.equal((await browser("Alice", "foreign")).status, 404);
  assert.equal((await browser("alice", "missing")).status, 403);
});

await test("private annotations supply estimates and personal ratings without changing ordinary assessments", async (t) => {
  const { call, post, browser } = fixture(t);
  const subject = { type: "bottle", id: "two" };
  const request = {
    command: "annotate",
    arguments: {
      requestId: crypto.randomUUID(),
      expectedRevision: "change",
      entries: [
        { observation: { subject, opened: true } },
        { observation: { subject, remainingMl: 90 } },
        {
          assessment: {
            subject,
            reviewer: "PRIVATE",
            rating: { value: "92", scale: "100" },
            drinkingWindow: { toYear: 2030 },
          },
        },
      ],
    },
  };
  const response = await post(request);
  assert.equal(response.status, 200);
  const { results, revision } = z
    .object({
      results: z.array(z.object({ annotationIds: z.array(z.uuid()).length(1) })),
      revision: z.uuid(),
    })
    .parse(await response.json());
  const read = async () =>
    z
      .object({ data: selectedDatasets })
      .parse(await (await browser()).json())
      .data.bottles?.find((b) => b.id === "two");
  assert.equal((await read())?.opened, true);
  const assessment = await call({ dataset: "assessments", id: results[2]?.annotationIds[0] });
  assert.doesNotMatch(JSON.stringify(assessment), /PRIVATE/u);
  assert.match(JSON.stringify(assessment.structuredContent), /"fromYear":null,"toYear":2030/u);
  const withdraw = await post({
    command: "annotate",
    arguments: {
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      entries: [
        {
          withdraw: {
            type: "observation",
            id: results[0]?.annotationIds[0],
            corrects: revision,
            reason: "Wrong bottle",
          },
        },
      ],
    },
  });
  assert.equal(withdraw.status, 200);
  assert.equal((await read())?.opened, false);
  assert.equal((await read())?.eligibleForAllocation, false);
  assert.match(
    JSON.stringify(
      (await call({ dataset: "annotations", id: results[1]?.annotationIds[0] })).structuredContent,
    ),
    /remainingMl":90/u,
  );
});

await test("retired browser forms cannot execute or author instructions", async (t) => {
  const { post, db } = fixture(t);
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    actions: [release("New"), bottle(0)],
  };
  const initial = db.prepare("select count(*) n from cellar_operations").get();
  for (const form of [
    { preview: request },
    { ...request, expectedEffects: "0".repeat(64) },
    {
      ...request,
      actions: [{ type: "note", kind: "create", fields: { text: "never", instruction: true } }],
    },
    {
      ...request,
      actions: [{ type: "bottle", kind: "update", id: "two", fields: { beverageId: "wine" } }],
    },
  ])
    assert.equal((await post(form)).status, 400);
  assert.deepEqual(db.prepare("select count(*) n from cellar_operations").get(), initial);
});

await test("a stored assessment cannot masquerade as an instruction during discovery or recovery", async (t) => {
  const { db, call } = fixture(t);
  const schema = await call({ schema: ["annotations"] });
  const {
    result: { annotations },
  } = z.object({ result: z.object({ annotations: z.string() }) }).parse(schema.structuredContent);
  assert.match(annotations, /^declare const annotations: \(.*\)\[\];$/u);
  assert.match(
    annotations,
    /kind: "note"; body: \{ text: string; evidence\?: \{ captureId: string; readingId\?: string; region\?:/u,
  );
  assert.doesNotMatch(annotations, /instruction/u);
  db.exec(
    `UPDATE cellar_annotations SET kind='note',body_json='{"text":"PRIVATE historical","instruction":true}' WHERE id='window'`,
  );
  const args = { dataset: "annotations", id: "window" };
  const historical = await call(args);
  assert.match(JSON.stringify(historical.structuredContent), /PRIVATE historical/u);
  assert.doesNotMatch(JSON.stringify(historical.structuredContent), /instruction/u);
  db.exec(
    `UPDATE cellar_annotations SET kind='assessment',body_json='{"text":"PRIVATE label"}' WHERE id='window'`,
  );
  assert.equal((await call(args)).isError, undefined);
  db.exec(
    `UPDATE cellar_annotations SET body_json='{"text":"PRIVATE label","instruction":true}' WHERE id='window'`,
  );
  const read = await call(args);
  assert.equal(read.isError, true);
  assert.doesNotMatch(JSON.stringify(read), /PRIVATE/u);
});

await test("long ID receipts return only affected IDs and oversized saves roll back", async (t) => {
  const { db, call } = fixture(t);
  const ids = Array.from({ length: 32 }, (_, i) => "shelf".repeat(60) + i);
  const insert = db.prepare(
    "insert into cellar_bottles(site_id,id,location_id) values('personal',?,?)",
  );
  for (const [i, id] of ids.entries()) insert.run(id, i % 2 === 0 ? "garage" : null);
  const change = {
    expectedRevision: "change",
    requestId: crypto.randomUUID(),
    changes: [{ target: { bottleIds: ids }, action: { set: { locationId: "garage" } } }],
  };
  const move = await call(change, "cellar.change_bottles");
  assert.partialDeepStrictEqual(move.structuredContent, {
    viewError: "tooLarge",
    results: [{ selection: "exact", bottleIds: ids.filter((_, i) => i % 2 === 1) }],
  });
  const { revision } = z.object({ revision: z.uuid() }).parse(move.structuredContent);
  const response = await call(
    {
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      entries: [{ beverage: { id: "wine" }, action: { identify: { bottleIds: ids } } }],
    },
    "cellar.register_bottles",
  );
  assert.match(JSON.stringify(response.content), /receiptBytes/u);
  assert.partialDeepStrictEqual((await call({ meta: true })).structuredContent, { revision });
});

await test("Stock photo inspection returns just the visible links for the requested bottle or Stock group", async (t) => {
  const { db, env } = fixture(t);
  const app = cellarRoutes(async () => assert.fail("no loader"));
  const get = async (query: string, user = "Alice") =>
    app.request(
      "http://localhost/api/cellar?workspace=1&" + query,
      { headers: { "x-dev-user": user } },
      env,
    );
  const capture = crypto.randomUUID();
  const photo = crypto.randomUUID();
  const effects = ["one", "two"].map((id) => ({ id, type: "bottle", captureId: capture }));
  db.prepare("update cellar_operations set effects_json=?,capture_id=? where id='change'").run(
    JSON.stringify(effects),
    capture,
  );
  const add = db.prepare(
    "insert into cellar_evidence(site_id,id,capture_id,source,ready_at,withdrawn_at,details_json) values('personal',?,?,'photo',CURRENT_TIMESTAMP,?,?)",
  );
  add.run(photo, capture, null, "{}");
  add.run(crypto.randomUUID(), capture, "2026-01-01", "{}");
  add.run(crypto.randomUUID(), capture, null, '{"removal":"pending"}');
  add.run(crypto.randomUUID(), crypto.randomUUID(), null, "{}");
  db.exec(`update cellar_bottles set beverage_id='wine', volume_ml=750
    where site_id='personal' and id in ('three','four','five');
    update cellar_bottles set volume_ml=375 where id='four';
    update cellar_bottles set status='consumed' where id='five'`);
  for (const query of [
    "photoBottle=two",
    "photoBottle=three&group=1",
    "photoBottle=three",
    "photoBottle=four&group=1",
    "photoBottle=five&group=1",
  ]) {
    const response = await get(query);
    assert.equal(response.status, 200);
    const { scope, ...result } = z.looseObject({ scope: z.string() }).parse(await response.json());
    assert.ok(scope);
    const match = query === "photoBottle=two" || query === "photoBottle=three&group=1";
    assert.deepEqual(result, {
      revision: "change",
      data: { evidence: match ? [{ id: photo, bottleIds: ["one", "two"] }] : [] },
    });
  }
  assert.equal((await get("photoBottle=one", "alice")).status, 403);
});

await test("Tonight, ordered query results and exact records link only authorised physical bottles", async (t) => {
  const { call, db, run, workspace, env } = fixture(t);
  db.exec(`UPDATE cellar_bottles SET beverage_id='wine' WHERE site_id='personal' AND id='three';`);
  const picks = await call({ tonight: {} });
  assert.equal(run.mock.callCount(), 0);
  assert.partialDeepStrictEqual(picks.structuredContent, {
    revision: "change",
    result: {
      choices: [
        {
          bottleId: "three",
          title: "Test red",
          opened: true,
          location: "Unplaced",
          available: 1,
          last: "Last available",
        },
      ],
    },
  });
  assert.equal(view(picks).viewUrl, expectedLink(["three"]));
  assert.equal(picks.content[0]?.text, JSON.stringify(picks.structuredContent));
  assert.doesNotMatch(JSON.stringify(picks), /PRIVATE|foreign/u);
  assert.equal((await call({ tonight: {}, code: "bad" })).isError, true);
  assert.equal(
    view(await call({ tonight: { saveLastBottles: true } })).viewUrl,
    expectedLink(["three"]),
  );
  assert.equal(view(await call({ dataset: "bottles", id: "two" })).viewUrl, expectedLink(["two"]));
  const query = async (viewBottleIds: unknown) => {
    run.mock.mockImplementationOnce(async () => ({ viewBottleIds }));
    return call({ datasets: ["currentStock"], code: "custom selection" });
  };
  assert.equal(
    view(await query(["three", "one", "four"])).viewUrl,
    expectedLink(["three", "one", "four"]),
  );
  for (const invalid of [["foreign"], ["one", "one"], ["PRIVATE note"], "two"]) {
    const result = await query(invalid);
    assert.deepEqual(view(result), { viewError: "invalidSelection" });
  }
  assert.deepEqual(view(await query([])), {});
  assert.deepEqual(view(await call({ meta: true })), {});
  const data = await workspace("&exactId=three&exactId=foreign&exactId=one");
  assert.deepEqual(
    data.bottles?.map((b) => b.id),
    ["one", "three"],
  );
  const denied = await cellarRoutes(run).request(
    "http://localhost/api/cellar?workspace=1&exactId=one&exactId=three",
    { headers: { "x-dev-user": "alice" } },
    env,
  );
  assert.equal(denied.status, 403);
});

await test("save, replay and recovery link exactly the changed bottles and never truncate a large selection", async (t) => {
  const { call, db, run } = fixture(t);
  const requestId = crypto.randomUUID();
  const change = {
    requestId,
    expectedRevision: "change",
    changes: [
      { target: { bottleIds: ["four", "two"] }, action: { set: { locationId: "garage" } } },
      { target: { bottleIds: ["one"] }, action: { set: { locationId: "garage" } } },
    ],
  };
  const saved = await call(change, "cellar.change_bottles");
  assert.equal(saved.isError, undefined);
  const link = expectedLink(["four", "two"]);
  assert.equal(view(saved).viewUrl, link);
  assert.deepEqual(await call(change, "cellar.change_bottles"), saved);
  const lookup = await call({ receipt: requestId });
  assert.equal(view(lookup).viewUrl, link);
  assert.deepEqual(
    {
      ...z.object({ result: z.record(z.string(), z.unknown()) }).parse(lookup.structuredContent)
        .result,
      viewUrl: link,
    },
    saved.structuredContent,
  );
  const revision = z.object({ revision: z.uuid() }).parse(saved.structuredContent).revision;
  const bulk = await call(
    {
      requestId: crypto.randomUUID(),
      expectedRevision: revision,
      entries: [{ beverage: null, action: { add: { quantity: 32 } } }],
    },
    "cellar.register_bottles",
  );
  assert.equal(bulk.isError, undefined);
  const { results } = z
    .object({ results: z.array(z.object({ bottleIds: z.array(z.string()) })) })
    .parse(bulk.structuredContent);
  const ids = results.flatMap((r) => r.bottleIds);
  assert.equal(ids.length, 32);
  assert.equal(view(bulk).viewUrl, expectedLink(ids));
  assert.equal(
    db.prepare("SELECT count(*) n FROM cellar_bottles WHERE site_id='personal'").get()?.["n"],
    37,
  );
  const viewBottleIds = [...ids, "one"];
  run.mock.mockImplementationOnce(async () => ({ viewBottleIds }));
  const large = await call({ datasets: ["currentStock"], code: "all 33" });
  assert.partialDeepStrictEqual(large.structuredContent, { result: { viewBottleIds } });
  assert.deepEqual(view(large), { viewError: "tooLarge" });
});

await test("Tonight reads the same bounded stock as the browser without raising guest limits", async (t) => {
  const { db, call, workspace } = fixture(t);
  db.exec(`
    UPDATE cellar_bottles SET beverage_id='wine' WHERE site_id='personal' AND id='three';
    WITH RECURSIVE n(x) AS (VALUES (1) UNION ALL SELECT x+1 FROM n WHERE x<4097)
    INSERT INTO cellar_annotations(site_id,id,author,kind,body_json,withdrawn_at)
      SELECT 'personal','old-rating-'||x,'owner','assessment','{"drinkingWindow":{"toYear":2030}}',CURRENT_TIMESTAMP FROM n;
    INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,beverage_id)
      SELECT site_id,id,0,'wine' FROM cellar_annotations WHERE id LIKE 'old-rating-%';
  `);
  assert.deepEqual(
    (await workspace()).assessments?.map((a) => a.id),
    ["window"],
  );
  assert.equal((await call({ datasets: ["assessments"], code: "data => data" })).isError, true);
  assert.partialDeepStrictEqual((await call({ tonight: {} })).structuredContent, {
    result: { choices: [{ bottleId: "three" }] },
  });
});

await test("Tonight distinguishes numbered bottles on one shelf without returning private facts", async (t) => {
  const { db, call } = fixture(t);
  db.exec(`UPDATE cellar_bottles SET volume_ml=750,beverage_id='wine',location_id='garage',
   bottle_number=CASE WHEN id='five' THEN '17' ELSE '18' END,
   details_json=CASE WHEN id='five' THEN '{"lot":"A3","identifiers":[{"scheme":"serial","value":"X-17","scope":"instance"}]}' END
   WHERE site_id='personal' AND id IN ('five','two');`);
  const reply = await call({ tonight: {} });
  assert.partialDeepStrictEqual(reply.structuredContent, {
    result: {
      choices: [
        { bottleId: "five", markings: "No. 17 · Lot A3 · X-17", location: "Garage", available: 2 },
      ],
    },
  });
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE|foreign/u);
});

await test("Tonight keeps all three physical choices when the shared location exceeds the reply budget", async (t) => {
  const { call } = fixture(t);
  const created = await call(
    {
      requestId: crypto.randomUUID(),
      expectedRevision: "change",
      changes: [{ create: { name: "棚".repeat(930) } }],
    },
    "cellar.edit_locations",
  );
  const location = z
    .object({
      revision: z.uuid(),
      results: z.tuple([z.object({ locationIds: z.tuple([z.uuid()]) })]),
    })
    .parse(created.structuredContent);
  const added = await call(
    {
      requestId: crypto.randomUUID(),
      expectedRevision: location.revision,
      entries: ["Rosé", "Red", "White"].map((name) => ({
        beverage: { create: { name } },
        action: { add: { quantity: 1, locationId: location.results[0].locationIds[0] } },
      })),
    },
    "cellar.register_bottles",
  );
  const { results } = z
    .object({ results: z.array(z.object({ bottleIds: z.tuple([z.uuid()]) })) })
    .parse(added.structuredContent);
  const ids = results.map((r) => r.bottleIds[0]);
  const reply = await call({ tonight: {} });
  assert.equal(reply.isError, undefined);
  const { result, viewUrl } = z
    .object({
      result: z.object({
        detailsOmitted: z.literal(true),
        choices: z.array(
          z.object({ title: z.string(), bottleId: z.string(), location: z.never().optional() }),
        ),
      }),
      viewUrl: z.url(),
    })
    .parse(reply.structuredContent);
  assert.deepEqual(
    result.choices.map((c) => [c.title, c.bottleId]),
    [
      ["Red", ids[1]],
      ["Rosé", ids[0]],
      ["White", ids[2]],
    ],
  );
  assert.equal(viewUrl, expectedLink(result.choices.map((c) => c.bottleId)));
  assert.ok(Buffer.byteLength(JSON.stringify(reply.structuredContent)) <= 8192);
});

await test("an optional link never displaces near-limit answers or trusts URLs from code", async (t) => {
  const { call, run } = fixture(t);
  // Leave room first for the link, then only the error, then neither.
  for (const [size, expected] of [
    [1, { viewUrl: expectedLink(["two"]) }],
    [4008, { viewError: "tooLarge" }],
    [4024, {}],
  ] as const) {
    const result = {
      viewBottleIds: ["two"],
      viewUrl: "https://elsewhere.invalid",
      text: "é".repeat(size),
    };
    run.mock.mockImplementationOnce(async () => result);
    const reply = await call({ datasets: ["currentStock"], code: "large result" });
    assert.deepEqual(
      z.object({ result: z.unknown() }).parse(reply.structuredContent).result,
      result,
    );
    assert.ok(Buffer.byteLength(JSON.stringify(reply.structuredContent)) <= 8192);
    assert.deepEqual(view(reply), expected);
  }
});
