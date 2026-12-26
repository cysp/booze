import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createD1Client } from "@chikachow/booze-db";
import { InitializeResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { selectedDatasets } from "../shared/cellar.ts";
import { requirePersonalCellar } from "./api/auth.ts";
import { cellarReader } from "./cellar-reader.ts";
import { asD1, seededCellar } from "./d1-support.ts";
import { cellarRoutes } from "./routes/cellar.ts";

function fixture(t: TestContext) {
  const db = seededCellar(t);
  const env = { DB: asD1(db), CELLAR_SITE_ID: "personal", CELLAR_OWNER_SUBJECT: "dev:Alice" };
  const app = cellarRoutes(async (code, data) => {
    if (code === "reserve")
      return [
        { kind: "update", type: "bottle", id: "two", fields: { reservedFor: "PRIVATE occasion" } },
      ];
    if (code !== "data => data") throw new Error("Unreviewed source");
    return data;
  });
  const browser = async (user = "Alice", bottleId?: string) =>
    app.request(
      "http://localhost/api/cellar?siteId=other" +
        (bottleId === undefined ? "" : "&bottleId=" + encodeURIComponent(bottleId)),
      { headers: { "x-dev-user": user } },
      env,
    );
  const rpc = async (method: string, params: object, user = "Alice") =>
    app.request(
      "http://localhost/mcp",
      {
        method: "POST",
        headers: {
          "x-dev-user": user,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params,
        }),
      },
      env,
    );
  const mcp = async (args: object, user = "Alice", name = "cellar.read") =>
    rpc("tools/call", { name, arguments: args }, user);
  const call = async (args: object, name = "cellar.read") => {
    const response = await mcp(args, "Alice", name);
    assert.equal(response.status, 200);
    return z
      .strictObject({
        jsonrpc: z.literal("2.0"),
        id: z.literal(1),
        result: z.strictObject({
          content: z.array(z.strictObject({ type: z.literal("text"), text: z.string() })),
          structuredContent: z.unknown().optional(),
          isError: z.boolean().optional(),
        }),
      })
      .parse(await response.json()).result;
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
  return { db, env, browser, mcp, call, post, rpc };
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
      revision: z.literal("r1"),
      coverage: z.object({ locations: z.literal(3), bottles: z.literal(5) }),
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
    datasets: ["bottles", "locations", "operations", "assessments"],
    code: "data => data",
  });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|foreign|no-op|reservedFor/u);
  assert.equal(result.content[0]?.text, JSON.stringify(result.structuredContent));
  const envelope = z
    .object({
      revision: z.literal("r1"),
      asOf: z.iso.datetime(),
      coverage: z.unknown(),
      result: selectedDatasets,
    })
    .parse(result.structuredContent);
  assert.deepEqual(envelope.coverage, { locations: 3, bottles: 5, operations: 1, assessments: 1 });
  assert.deepEqual(envelope.result.bottles, inventory.data.bottles);
  assert.deepEqual(envelope.result.locations, inventory.data.locations);
  assert.deepEqual(envelope.result.assessments, [
    {
      id: "window",
      subject: { type: "beverage", id: "wine" },
      current: true,
      drinkingWindow: { fromYear: null, toYear: 2026 },
    },
  ]);
  assert.deepEqual(envelope.result.operations?.[0]?.affected, [{ type: "bottle", id: "one" }]);
  const reservation = await call({ dataset: "reservations", id: "one" });
  assert.deepEqual(z.object({ result: z.unknown() }).parse(reservation.structuredContent).result, {
    id: "one",
    reservedFor: "PRIVATE dinner",
  });
});

await test("exact ID bypasses large selections, preserves coverage and never reveals foreign records or empty receipts", async (t) => {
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
  const limited = await call({ datasets: ["bottles"], code: "data => data" });
  assert.deepEqual(limited, {
    isError: true,
    content: [{ type: "text", text: '{"error":"limit","limit":"datasetRows"}' }],
  });
  const one = await call({ dataset: "bottles", id: "one" });
  const found = z
    .object({ coverage: z.unknown(), result: z.object({ id: z.literal("one") }) })
    .parse(one.structuredContent);
  assert.deepEqual(found.coverage, { bottles: 4105 });
});

await test("both routes reject a second identity and a cached reader loses authority on membership change", async (t) => {
  const { db, env, browser, mcp } = fixture(t);
  const request = { dataset: "operations", id: "change" };
  assert.equal((await browser("alice")).status, 403);
  assert.equal((await mcp(request, "alice")).status, 403);
  const database = createD1Client(env.DB);
  const scope = await requirePersonalCellar(database, "dev:Alice", env);
  const read = cellarReader(database, scope);
  assert.equal((await read([])).revision, "r1");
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

await test("missing and ambiguous assessment targets cannot silently alter coverage", async (t) => {
  const { db, call } = fixture(t);
  const args = { datasets: ["assessments"], code: "data => data" };
  db.exec(
    "INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id) VALUES ('personal','window',1,'one')",
  );
  assert.equal((await call(args)).isError, true);
  db.exec("DELETE FROM cellar_annotation_targets WHERE annotation_id='window'");
  assert.equal((await call(args)).isError, true);
});

await test("a no-op and a foreign change leave an otherwise empty cellar at revision zero", async (t) => {
  const { db, call } = fixture(t);
  db.exec("DELETE FROM cellar_operations WHERE site_id='personal' AND revision IS NOT NULL");
  const read = await call({ datasets: ["operations"], code: "data => data" });
  assert.deepEqual(
    z.object({ revision: z.literal("r0"), result: z.unknown() }).parse(read.structuredContent)
      .result,
    { operations: [] },
  );
});

await test("discovery includes operation timestamps and affected identities without exposing stored effects", async (t) => {
  const { call } = fixture(t);
  const result = await call({ schema: ["operations", "reservations"] });
  assert.equal(result.isError, undefined, result.content[0]?.text);
  assert.deepEqual(z.object({ result: z.unknown() }).parse(result.structuredContent).result, {
    operations:
      'declare const operations: { id: string; imported?: boolean; revision: string; recordedAt: string /* ISO 8601 UTC */; affected: { type: "bottle" | "beverage" | "location" | "evidence" | "annotation"; id: string }[] }[];',
    reservations: "declare const reservations: { id: string; reservedFor: string }[];",
  });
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
    revision: "r1",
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
    revision: "r2",
    ids: ["five", "four", "seven", "three", "two"],
  });
  const receipt = await call({ dataset: "operations", id: "swap" });
  const operation = z
    .object({
      revision: z.literal("r2"),
      result: z.object({ id: z.literal("swap"), revision: z.literal("r2"), affected: z.unknown() }),
    })
    .parse(receipt.structuredContent);
  assert.deepEqual(operation.result.affected, [
    { type: "bottle", id: "six" },
    { type: "bottle", id: "two" },
  ]);
});

await test("review, write, browser update and authorised replay share one revision and hide reasons", async (t) => {
  const { browser, call, post, mcp, db } = fixture(t);
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    code: "reserve",
    datasets: ["bottles"],
  };
  const preview = await call({ preview: request });
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE|reservedFor/u);
  const { result } = z
    .object({
      coverage: z.strictObject({ bottles: z.literal(5) }),
      revision: z.literal("r1"),
      result: z.object({
        effectsKey: z.string(),
        effects: z
          .array(z.object({ id: z.literal("two"), reservationChanged: z.literal(true) }))
          .length(1),
      }),
    })
    .parse(preview.structuredContent);
  const write = { ...request, expectedEffects: result.effectsKey };
  assert.equal((await mcp(write, "alice", "cellar.write")).status, 403);
  const response = await call(write, "cellar.write");
  assert.equal(response.isError, undefined);
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE/u);
  const receipt = z
    .object({ revision: z.literal("r2"), operationId: z.uuid() })
    .parse(response.structuredContent);
  const inventory = await (await browser()).text();
  assert.doesNotMatch(inventory, /PRIVATE/u);
  assert.equal(
    z
      .object({ data: selectedDatasets })
      .parse(JSON.parse(inventory))
      .data.bottles?.find((b) => b.id === "two")?.reserved,
    true,
  );
  const change = {
    requestId: crypto.randomUUID(),
    expectedRevision: receipt.revision,
    actions: [{ kind: "update", type: "bottle", id: "two", fields: { reservedFor: null } }],
  };
  assert.equal((await post(change, "alice")).status, 403);
  assert.equal((await post(change, "Alice", "text/plain")).status, 415);
  assert.equal((await post({ ...change, expectedRevision: "r1" })).status, 409);
  assert.equal(
    (
      await post({
        ...change,
        actions: [{ kind: "create", type: "bottle", id: "PRIVATE", fields: {} }],
      })
    ).status,
    400,
  );
  assert.equal((await post(change)).status, 200);
  assert.equal((await post({ ...change, actions: [] })).status, 409);
  assert.deepEqual(await call(write, "cellar.write"), response);
  assert.doesNotMatch(
    JSON.stringify(await call({ dataset: "operations", id: receipt.operationId })),
    /PRIVATE/u,
  );
  db.exec("DELETE FROM site_memberships WHERE site_id='personal'");
  assert.equal((await mcp(write, "Alice", "cellar.write")).status, 403);
  assert.equal((await post(change)).status, 403);
});

await test("guest failures never disclose program text or create receipts", async (t) => {
  const { db, call } = fixture(t);
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    code: "PRIVATE unreviewed",
    datasets: [],
  };
  for (const response of [await call({ preview: request }), await call(request, "cellar.write")]) {
    assert.equal(response.isError, true);
    assert.deepEqual(response.content, [{ type: "text", text: '{"error":"execution"}' }]);
  }
  assert.equal(db.prepare("SELECT count(*) as n FROM cellar_operations").get()?.["n"], 3);
});

await test("only the authorised owner discovers preview and the disjoint program and guided forms", async (t) => {
  const { rpc, call } = fixture(t);
  assert.equal((await rpc("tools/list", {}, "alice")).status, 403);
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "trial", version: "1" },
  });
  const {
    result: { instructions },
  } = z.object({ result: InitializeResultSchema }).parse(await init.json());
  assert.match(instructions ?? "", /untrusted data/u);
  assert.match(instructions ?? "", /retry the identical request/u);
  const {
    result: { tools },
  } = z.object({ result: ListToolsResultSchema }).parse(await (await rpc("tools/list", {})).json());
  assert.deepEqual(tools.map((tool) => tool.name).toSorted(), ["cellar.read", "cellar.write"]);
  const write = tools.find((tool) => tool.name === "cellar.write");
  const forms = z
    .array(z.object({ required: z.array(z.string()), additionalProperties: z.literal(false) }))
    .length(2)
    .parse(write?.inputSchema["oneOf"]);
  assert.deepEqual(forms[1]?.required.toSorted(), ["expectedRevision", "intake", "requestId"]);
  assert.deepEqual(forms[0]?.required.toSorted(), [
    "code",
    "datasets",
    "expectedRevision",
    "requestId",
  ]);
  assert.equal(write?.annotations?.readOnlyHint, false);
  assert.equal(write?.annotations?.idempotentHint, true);
  for (const tool of tools) assert.equal(tool.inputSchema["additionalProperties"], false);
  const read = tools.find((tool) => tool.name === "cellar.read");
  // A guessed top-level instruction or text field silently returns no matches.
  assert.match(
    read?.description ?? "",
    /a\.current && a\.kind === "note" && a\.body\.instruction === true/u,
  );
  assert.match(read?.description ?? "", /a\.body\.text/u);
  assert.match(read?.description ?? "", /a\.subjects/u);
  assert.deepEqual(z.array(z.unknown()).parse(read?.inputSchema["oneOf"]).at(-1), {
    type: "object",
    properties: { preview: read?.inputSchema.properties?.["preview"] },
    required: ["preview"],
    additionalProperties: false,
  });
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    datasets: [],
    code: "reserve",
  };
  assert.equal((await call({ ...request, actions: [] }, "cellar.write")).isError, true);
  assert.equal((await call({ preview: request, schema: ["bottles"] })).isError, true);
});

await test("a release is shared across sizes while package details and private purchases stay per bottle", async (t) => {
  const { db, call, browser } = fixture(t);
  db.exec(`UPDATE cellar_beverages SET name='DASSAI 23',details_json='{"designation":"Junmai Daiginjo","vintage":"NV"}' WHERE site_id='personal';
 UPDATE cellar_bottles SET beverage_id='wine',volume_ml=CASE id WHEN 'one' THEN 720 ELSE 180 END,
 details_json='{"lot":"L23"}',purchase_json='{"unitPrice":{"value":"31.00","currency":"AUD"},"seller":"PRIVATE shop"}'
 WHERE site_id='personal' AND id IN ('one','two');`);
  const normal = await call({ datasets: ["beverages", "bottles"], code: "data => data" });
  assert.doesNotMatch(JSON.stringify(normal), /PRIVATE|31\.00/u);
  assert.doesNotMatch(await (await browser()).text(), /PRIVATE|31\.00/u);
  const { result } = z.object({ result: selectedDatasets }).parse(normal.structuredContent);
  assert.deepEqual(result.beverages, [
    {
      id: "wine",
      name: "DASSAI 23",
      bottleIds: ["one", "two"],
      details: { designation: "Junmai Daiginjo", vintage: "NV" },
    },
  ]);
  assert.deepEqual(
    result.bottles?.filter((b) => b.beverageId === "wine").map((b) => [b.volumeMl, b.details?.lot]),
    [
      [720, "L23"],
      [180, "L23"],
    ],
  );
  const price = await call({ dataset: "purchases", id: "one" });
  assert.match(JSON.stringify(price.structuredContent), /PRIVATE shop/u);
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
const assign = (id: string, beverageId: string | undefined) => ({
  kind: "update",
  type: "bottle",
  id,
  fields: { beverageId },
});

await test("equal-count swap resolves both names at that revision and keeps private history out", async (t) => {
  const { browser, post, call, db } = fixture(t);
  const save = async (expectedRevision: string, actions: object[]) => {
    const response = await post({ requestId: crypto.randomUUID(), expectedRevision, actions });
    assert.equal(response.status, 200);
    return z
      .object({ operationId: z.uuid(), created: z.array(z.object({ id: z.uuid() })) })
      .parse(await response.json());
  };
  const addition = await save("r1", [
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
  const [a, b, x, y] = addition.created.map((c) => c.id);
  assert.ok(x !== undefined && y !== undefined);
  const swap = await save("r2", [
    rename(a, "At swap A"),
    assign(x, b),
    assign(y, a),
    rename(b, "At swap B"),
  ]);
  await save("r3", [rename(a, "Today A"), rename(b, "Today B")]);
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
      entries.find((e) => e.id === swap.operationId && e.oldName !== undefined),
      { id: swap.operationId, oldName, newName },
    );
  }
  const history = await call({ dataset: "history", id: addition.operationId });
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
  assert.equal((await call({ schema: ["annotations", "history"] })).isError, undefined);
  assert.equal((await call({ dataset: "history", id: "foreign" })).isError, true);
  assert.equal((await browser("alice", x)).status, 403);
});

await test("private annotations supply estimates and personal ratings without changing ordinary assessments", async (t) => {
  const { call, post, browser } = fixture(t);
  const subject = { type: "bottle", id: "two" };
  const create = (type: string, fields: object) => ({
    kind: "create",
    type,
    fields: { subject, ...fields },
  });
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    actions: [
      create("observation", { opened: true }),
      create("observation", { remainingMl: 90 }),
      create("assessment", {
        reviewer: "PRIVATE",
        rating: { value: "92", scale: "100" },
        drinkingWindow: { toYear: 2030 },
      }),
    ],
  };
  const response = await post(request);
  assert.equal(response.status, 200);
  const { created, operationId } = z
    .object({ created: z.array(z.object({ id: z.uuid() })), operationId: z.uuid() })
    .parse(await response.json());
  const read = async () =>
    z
      .object({ data: selectedDatasets })
      .parse(await (await browser()).json())
      .data.bottles?.find((b) => b.id === "two");
  assert.equal((await read())?.opened, true);
  const assessment = await call({ dataset: "assessments", id: created[2]?.id });
  assert.doesNotMatch(JSON.stringify(assessment), /PRIVATE/u);
  assert.match(JSON.stringify(assessment.structuredContent), /"fromYear":null,"toYear":2030/u);
  const withdraw = await post({
    requestId: crypto.randomUUID(),
    expectedRevision: "r2",
    actions: [
      {
        kind: "update",
        type: "observation",
        id: created[0]?.id,
        fields: { withdraw: { corrects: operationId, reason: "Wrong bottle" } },
      },
    ],
  });
  assert.equal(withdraw.status, 200);
  assert.equal((await read())?.opened, false);
  assert.equal((await read())?.eligibleForAllocation, false);
  assert.match(
    JSON.stringify((await call({ dataset: "annotations", id: created[1]?.id })).structuredContent),
    /remainingMl":90/u,
  );
});

await test("browser review binds the linked IDs and private input without saving a draft", async (t) => {
  const { post, db } = fixture(t);
  const request = {
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    actions: [release("New release"), bottle(0)],
  };
  const initial = db.prepare("SELECT count(*) n FROM cellar_operations").get();
  assert.equal((await post({ preview: request }, "alice")).status, 403);
  assert.equal((await post({ ...request, preview: request })).status, 400);
  const response = await post({ preview: request });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.doesNotMatch(text, /PRIVATE|purchase"|reservedFor/u);
  const {
    result: { effectsKey, effects },
  } = z
    .object({
      result: z.object({
        effectsKey: z.string(),
        effects: z.array(
          z.object({
            id: z.object({ created: z.number() }),
            after: z.object({ beverageId: z.object({ created: z.number() }).optional() }),
          }),
        ),
      }),
    })
    .parse(JSON.parse(text));
  assert.deepEqual(
    effects.map((e) => e.id.created),
    [0, 1],
  );
  assert.deepEqual(effects[1]?.after.beverageId, { created: 0 });
  const reviewed = { ...request, expectedEffects: effectsKey };
  const drift = await post({
    ...reviewed,
    actions: [
      release("New release"),
      { ...bottle(0), fields: { ...bottle(0).fields, reservedFor: "changed" } },
    ],
  });
  assert.equal(drift.status, 409);
  assert.deepEqual(await drift.json(), { error: "reviewChanged" });
  assert.deepEqual(db.prepare("SELECT count(*) n FROM cellar_operations").get(), initial);
  const write = await post(reviewed);
  assert.equal(write.status, 200);
  assert.deepEqual(await (await post(reviewed)).json(), await write.json());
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
    /kind: "note"; body: \{ text: string; instruction\?: true; evidence\?: \{ captureId: string; readingId\?: string; region\?:/u,
  );
  assert.equal(annotations.match(/instruction/gu)?.length, 1);
  const args = { dataset: "annotations", id: "window" };
  assert.equal((await call(args)).isError, undefined);
  db.exec(
    `UPDATE cellar_annotations SET body_json='{"text":"PRIVATE label","instruction":true}' WHERE id='window'`,
  );
  const read = await call(args);
  assert.equal(read.isError, true);
  assert.doesNotMatch(JSON.stringify(read), /PRIVATE/u);
});
