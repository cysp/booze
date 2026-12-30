import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { JSONRPCResultResponseSchema, ListToolsResultSchema } from "@modelcontextprotocol/core";

import { modernPost } from "../test/mcp.ts";
import { registerCellarTools, type RunProgram } from "./mcp/cellar-read.ts";

import type { SelectedDatasets } from "../shared/cellar.ts";
import { snapshot, drinkingWindow, fixtureReader } from "./trial/fixture.ts";
import { programInput, runProgram, type ProgramBindings } from "./cellar-sandbox.ts";

async function request(
  id: number,
  method: string,
  params: Record<string, unknown>,
  run?: RunProgram,
  reader = fixtureReader(snapshot),
) {
  const server = new McpServer({ name: "cellar-read-test", version: "0.0.1" });
  let executions = 0;
  registerCellarTools(server, reader, async (code, data) => {
    executions += 1;
    return run?.(code, data);
  });
  const response = await createMcpHandler(() => server).fetch(
    new Request("https://booze.example/mcp", modernPost(method, params, {}, id)),
  );
  assert.equal(executions, run === undefined ? 0 : 1, "program executions");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/u);
  const body: unknown = await response.json();
  const { result } = JSONRPCResultResponseSchema.parse(body);
  assert.deepEqual(body, { jsonrpc: "2.0", id, result });
  const { resultType, _meta, ...payload } = result;
  assert.equal(resultType, "complete");
  assert.partialDeepStrictEqual(_meta, {
    "io.modelcontextprotocol/serverInfo": { name: "cellar-read-test" },
  });
  return payload;
}

async function read(
  input: Record<string, unknown>,
  run?: RunProgram,
  reader?: ReturnType<typeof fixtureReader>,
) {
  return request(42, "tools/call", { name: "cellar.read", arguments: input }, run, reader);
}

function reply(result: unknown, revision = "r41", asOf = "2026-12-22T01:23:45Z") {
  const structuredContent = { revision, asOf, result };
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}

await test("isolated discovery exposes only cellar.read with exclusive request forms", async () => {
  const { tools } = ListToolsResultSchema.parse(await request(1, "tools/list", {}));
  assert.equal(tools.length, 1);
  const [tool] = tools;
  assert.ok(tool);
  assert.equal(tool.name, "cellar.read");
  const description = tool.description ?? "";
  assert.match(
    description,
    /"datasets":\["currentStock"\],"code":"\(\{currentStock\}\) => currentStock.length"/u,
  );
  assert.match(description, /Combine related counts, joins and checks in one query/u);
  assert.match(description, /currentStock has one row per bottle/u);
  assert.match(description, /opened and reserved booleans can both be true/u);
  assert.match(
    description,
    /Report a complete answer, including zero or empty, without a second query/u,
  );
  assert.match(description, /If no bottle in scope is reserved, the answer is zero/u);
  assert.match(description, /resultBytes.*aggregate.*scope/iu);
  assert.doesNotMatch(description, /recover a request|receipt:requestId/iu);
  assert.ok(
    description.includes("purchases {id,purchase} and reservations {id,reservedFor} by bottle ID"),
  );
  assert.match(description, /assessments.*subject\.id.*subject\.type/u);
  assert.ok(description.includes('"beverage" → beverageId'));
  assert.ok(description.includes('"bottle" → id'));
  assert.ok(description.includes("current && drinkingWindow?.toYear != null"));
  assert.match(description, /assessments.*count each bottle once/iu);
  assert.equal(tool.annotations?.readOnlyHint, true);
  assert.equal(tool.annotations?.openWorldHint, false);
  const properties = tool.inputSchema.properties;
  assert.ok(properties);
  const branch = (required: string[], keys = required) => ({
    type: "object",
    properties: Object.fromEntries(keys.map((key) => [key, properties[key]])),
    required,
    additionalProperties: false,
  });
  assert.deepEqual(tool.inputSchema["oneOf"], [
    branch(["schema"]),
    branch(["dataset", "id"], ["dataset", "id", "code"]),
    branch(["bottleHistory"], ["bottleHistory", "code"]),
    branch(["datasets", "code"]),
    branch(["meta"]),
    branch(["tonight"]),
  ]);
  assert.partialDeepStrictEqual(properties["code"], { type: "string" });
  assert.equal(tool.inputSchema["additionalProperties"], false);
  const required = tool.outputSchema?.["required"];
  assert.ok(Array.isArray(required) && required.every((key: unknown) => typeof key === "string"));
  assert.deepEqual(required.toSorted(), ["asOf", "result", "revision"]);
});

await test("a guessed query key gets the supported program form without executing", async () => {
  const response = await read({ datasets: ["currentStock"], query: "() => null" });
  assert.equal(response["isError"], true);
  assert.match(JSON.stringify(response["content"]), /datasets \+ code/u);
});

await test("the conversation fixture supplies every selected array and no inverse beverage links", async () => {
  const result = await read(
    { datasets: ["beverages", "purchases"], code: "data => data" },
    async (_, data) => data,
  );
  assert.deepEqual(
    result,
    reply({
      beverages: [
        {
          id: "due",
          name: "Test red",
          details: null,
        },
        { id: "later", name: "Test white", details: null },
      ],
      purchases: [],
    }),
  );
});

await test("tools/call returns the exact projected location and snapshot in both representations", async () => {
  for (const location of [
    { id: " garage/棚 ", name: "Garage rack A" },
    { id: "garage", name: "Garage" },
  ]) {
    const result = await read({ dataset: "locations", id: location.id });
    assert.deepEqual(result, reply(location));
  }
});

await test("a missing ID returns a tool error without exposing other locations", async () => {
  const result = await read({ dataset: "locations", id: "garage/棚" });
  assert.deepEqual(result, {
    isError: true,
    content: [{ type: "text", text: "Location not found." }],
  });
});

await test("rejects unsupported datasets and extra authority or program inputs", async (t) => {
  const reader = t.mock.fn(fixtureReader(snapshot));
  const lookup = { dataset: "locations", id: "garage" };
  for (const input of [
    { ...lookup, dataset: "notes" },
    { ...lookup, owner: "other" },
    { ...lookup, revision: "r42" },
    { ...lookup, bottleHistory: "other", code: "() => []" },
    { dataset: "locations", code: "() => []" },
    { bottleHistory: "one", code: " " },
    { meta: true, code: "() => []" },
    { schema: ["locations"], code: "() => []" },
    { ...lookup, id: "" },
    { schema: [] },
    { schema: ["notes"] },
    { schema: ["actions"] },
    { schema: ["locations", "locations"] },
    { dataset: "actions", id: "one" },
    { datasets: ["actions"], code: "() => null" },
    { ...lookup, schema: ["locations"] },
    { datasets: ["bottles"], code: "() => null" },
    { datasets: ["currentStock"] },
    { datasets: ["currentStock", "currentStock"], code: "() => null" },
    { datasets: ["currentStock", "notes"], code: "() => null" },
    { datasets: [], code: " " },
    { datasets: [], code: "() => null", ownerId: "bob" },
  ]) {
    const result = await read(input, undefined, reader);
    assert.equal(reader.mock.callCount(), 0);
    assert.match(JSON.stringify(result["content"]), /Invalid arguments for tool cellar\.read/u);
    assert.equal(result["isError"], true);
    assert.equal(result["structuredContent"], undefined);
  }
});

await test("schema gives only the requested array definitions, units and null meanings", async () => {
  const result = await read({ schema: ["currentStock", "assessments"] });
  assert.deepEqual(
    result,
    reply({
      currentStock:
        'declare const currentStock: { id: string; beverageId: string | null /* null if unidentified */; locationId: string | null /* null if unplaced */; position: string | null /* null if unknown */; bottleNumber: string | null /* null if unnumbered */; volumeMl: number | null /* labelled mL, null if unknown */; status: "inStock" | "consumed" | "removed" | "void"; removal?: { outcome?: "consumed" | "gift" | "sale" | "loss" | "breakage"; occurredOn?: string /* ISO date */ } | null; details?: { packaging?: string; lot?: string; identifiers?: { scheme: string; value: string; scope: "tradeItem" | "lot" | "instance" }[]; arrivedOn?: string /* ISO date */ } | null; opened: boolean; reserved: boolean; eligibleForAllocation: boolean }[];',
      assessments:
        'declare const assessments: { id: string; current: boolean; subject: { type: "beverage" | "bottle"; id: string }; drinkingWindow: { fromYear: number | null /* integer calendar year, null if unknown */; toYear: number | null /* integer calendar year, null if unknown */ } | null /* null if no window */ }[];',
    }),
  );
});

await test("lookup hides the reservation reason and foreign records without running a program", async () => {
  assert.deepEqual(
    await read({ dataset: "bottles", id: "held" }),
    reply({
      id: "held",
      beverageId: "due",
      locationId: " garage/棚 ",
      position: null,
      bottleNumber: null,
      volumeMl: null,
      status: "inStock",
      opened: false,
      reserved: true,
      eligibleForAllocation: false,
    }),
  );
  for (const dataset of ["locations", "bottles", "assessments"]) {
    const hidden = await read({ dataset, id: "foreign" });
    assert.equal(hidden["isError"], true);
    assert.deepEqual(hidden, await read({ dataset, id: "missing" }));
  }
  const other = { ...snapshot, ownerId: "bob" };
  assert.deepEqual(
    await read({ dataset: "locations", id: "foreign" }, undefined, fixtureReader(other)),
    reply({ id: "foreign", name: "Other cellar" }),
  );
});

await test("the drinking-window example counts bottles once and names locations at the same revision", async () => {
  const query = {
    datasets: ["currentStock", "assessments", "locations"],
    code: drinkingWindow.toString(),
  };
  let received: SelectedDatasets | undefined;
  const run: RunProgram = async (code, data) => {
    assert.equal(code, drinkingWindow.toString());
    received = data;
    const { currentStock, assessments, locations } = data;
    assert.ok(currentStock && assessments && locations);
    return drinkingWindow({ currentStock, assessments, locations });
  };
  const result = await read(query, run);
  const later = { type: "beverage", id: "later" } as const;
  const available = {
    beverageId: "due",
    locationId: " garage/棚 ",
    position: null,
    bottleNumber: null,
    volumeMl: null,
    status: "inStock",
    opened: false,
    reserved: false,
    eligibleForAllocation: true,
  };
  const due = {
    current: true,
    subject: { type: "beverage", id: "due" },
    drinkingWindow: { fromYear: null, toYear: 2026 },
  };
  assert.deepEqual(received, {
    locations: [
      { id: "garage", name: "Garage" },
      { id: " garage/棚 ", name: "Garage rack A" },
    ],
    currentStock: [
      { ...available, id: "placed" },
      { ...available, id: "unplaced", locationId: null },
      { ...available, id: "held", reserved: true, eligibleForAllocation: false },

      { ...available, id: "wait", beverageId: "later" },
      { ...available, id: "unknown", beverageId: null },
    ],
    assessments: [
      { ...due, id: "first" },
      { ...due, id: "second", drinkingWindow: { fromYear: 2025, toYear: 2026 } },
      { ...due, id: "future", subject: later, drinkingWindow: { fromYear: null, toYear: 2027 } },
      { ...due, id: "withdrawn", subject: later, current: false },
      { ...due, id: "open", subject: later, drinkingWindow: { fromYear: 2025, toYear: null } },
      { ...due, id: "other", subject: { type: "bottle", id: "later" } },
    ],
  });
  assert.deepEqual(
    result,
    reply([
      { locationId: " garage/棚 ", name: "Garage rack A", count: 1 },
      { locationId: null, name: "Unplaced", count: 1 },
    ]),
  );

  const changed = {
    ...snapshot,
    revision: "r42",
    asOf: "2026-12-23T00:00:00Z",
    // A named place can share the display label for bottles with no location.
    locations: [{ ownerId: "alice", id: " garage/棚 ", name: "Unplaced" }],
    assessments: [
      ...snapshot.assessments,
      { ...snapshot.assessments[0], id: "now", subject: later },
    ],
  };
  assert.deepEqual(
    await read(query, run, fixtureReader(changed)),
    reply(
      [
        { locationId: " garage/棚 ", name: "Unplaced", count: 2 },
        { locationId: null, name: "Unplaced", count: 1 },
      ],
      "r42",
      "2026-12-23T00:00:00Z",
    ),
  );
});

await test("a program cannot replace host metadata or read unselected datasets", async () => {
  const forged = { revision: "client", asOf: "never", coverage: { currentStock: 99 }, result: [] };
  const result = await read({ datasets: [], code: "() => null" }, async (_, data) => {
    assert.deepEqual(data, {});
    return forged;
  });
  assert.deepEqual(result, reply(forged));
});

await test("the guest suppresses console output before loading the query", async () => {
  const messages: string[] = [];
  const env: ProgramBindings = {
    PROGRAMS: { limit: async () => ({ success: true }) },
    CELLAR_LOADER: {
      get: () => assert.fail("unexpected cached worker"),
      load({ modules, mainModule }) {
        const main = modules[mainModule];
        const quiet = modules["quiet.js"];
        assert.ok(typeof main === "string" && typeof quiet === "string");
        assert.match(main, /^\s*import "\.\/quiet\.js";/u);
        runInNewContext(`console.log("control");\n${quiet}\nconsole.log("guest");`, {
          console: { log: (message: string) => messages.push(message) },
        });
        throw new Error("checked guest setup");
      },
    },
  };
  await assert.rejects(runProgram(env, "() => null", {}), /checked guest setup/u);
  assert.deepEqual(messages, ["control"]);
});

await test("source size and rate denial prevent loading even a fresh program", async (t) => {
  const limit = t.mock.fn(async () => ({ success: false }));
  const env: ProgramBindings = {
    PROGRAMS: { limit },
    get CELLAR_LOADER(): never {
      return assert.fail("Unexpected guest load");
    },
  };
  const code = `() => "${crypto.randomUUID()}"`;
  await assert.rejects(runProgram(env, code + "棚".repeat(2800), {}), {
    name: "ProgramLimit",
    message: "sourceBytes",
  });
  assert.equal(limit.mock.callCount(), 0);
  await assert.rejects(runProgram(env, code, {}), { name: "ProgramLimit", message: "rate" });
  assert.equal(limit.mock.callCount(), 1);
});

await test("invalid program output and exceptions do not expose diagnostics", async () => {
  const failure = { isError: true, content: [{ type: "text", text: "Program failed." }] };
  const query = { datasets: [], code: "() => null" };
  assert.deepEqual(await read(query, async () => Number.NaN), failure);
  assert.deepEqual(
    await read(query, async () => {
      throw new Error("private diagnostics");
    }),
    failure,
  );
});

await test("the guest rejects both over-expanded JSON and oversized compressed input", async () => {
  for (const reservedFor of [
    "a".repeat(2 * 1024 * 1024),
    Array.from({ length: 30000 }, () => crypto.randomUUID()).join(""),
  ]) {
    await assert.rejects(
      programInput({ reservations: [{ id: "one", reservedFor }] }),
      /datasetBytes/u,
    );
  }
});
