// oxlint-disable import/max-dependencies -- Exercise the HTTP and MCP adapters against the same stored catalogue.
import assert from "node:assert/strict";
import { it } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Hono } from "hono";
import { z } from "zod";
import { userIdForClerkUser } from "./api/ids.ts";
import { problemResponseForError } from "./api/http.ts";
import type { Bindings } from "./api/types.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { createBoozeMcpServer } from "./mcp/server.ts";
import { bottleCaptureRoutes } from "./routes/bottle-captures.ts";
import { stockRoutes } from "./routes/stock.ts";
import { bottleHistoryPageSchema } from "../shared/bottle-history.ts";
import { bottleRoutes } from "./routes/bottles.ts";
import { storageLocationRoutes } from "./routes/storage-locations.ts";

const resultFlags = z.object({ changed: z.boolean(), affectedRecordCount: z.number() });

async function setup() {
  const sqlite = migratedDatabase();
  const userId = userIdForClerkUser("dev:tester");
  sqlite.prepare("INSERT INTO users (id,clerk_user_id) VALUES (?, 'dev:tester')").run(userId);
  sqlite.exec(`
    INSERT INTO sites(id,name) VALUES ('site','Cellar');
    INSERT INTO wine_vintages(id,site_id,base_name,display_name,vintage_label)
      VALUES ('wine','site','Wine','Wine','Unknown');
    INSERT INTO bottles(id,site_id,wine_vintage_id) VALUES ('bottle','site','wine');
    INSERT INTO storage_locations(id,site_id,name) VALUES ('left','site','Left'),('right','site','Right');
  `);
  sqlite
    .prepare("INSERT INTO site_memberships(site_id,user_id,role) VALUES ('site',?,'owner')")
    .run(userId);
  const d1 = asD1(sqlite);
  const server = createBoozeMcpServer({
    requestUrl: new URL("http://localhost/mcp"),
    database: createD1Client(d1),
    userId,
  });
  const client = new Client({ name: "catalogue-adapter-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  await client.listTools();
  const app = new Hono<{ Bindings: Bindings }>()
    .route("/", bottleRoutes)
    .route("/", stockRoutes)
    .route("/", bottleCaptureRoutes)
    .route("/", storageLocationRoutes)
    .onError(problemResponseForError);
  return {
    client,
    d1,
    call: async (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }),
    sqlite,
    userId,
    request: async (path: string, method: string, body: unknown) => {
      return app.request(
        `http://localhost${path}`,
        {
          method,
          headers: { "x-dev-user": "tester", "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        { DB: d1 },
      );
    },
    close: async () => {
      await client.close();
      await server.close();
      sqlite.close();
    },
  };
}

await it("HTTP and MCP preserve consumed location history and reject subsequent moves", async (context) => {
  const fixture = await setup();
  context.after(fixture.close);
  assert.equal(
    (
      await fixture.request("/bottles/bottle", "PATCH", {
        storageLocationId: "left",
        positionHint: "A2",
      })
    ).status,
    200,
  );
  const consumed = await fixture.client.callTool({
    name: "cellar.mark_bottle_consumed",
    arguments: { bottleId: "bottle" },
  });
  assert.notEqual(consumed.isError, true, JSON.stringify(consumed));
  assert.deepEqual(consumed.structuredContent, {
    changed: true,
    affectedRecordCount: 1,
    before: {
      bottleId: "bottle",
      siteId: "site",
      wineVintageId: "wine",
      status: "in_stock",
      storageLocationId: "left",
      positionHint: "A2",
    },
    after: {
      bottleId: "bottle",
      siteId: "site",
      wineVintageId: "wine",
      status: "consumed",
      storageLocationId: "left",
      positionHint: "A2",
    },
  });
  assert.equal(
    (await fixture.request("/bottles/bottle", "PATCH", { storageLocationId: "right" })).status,
    400,
  );
  const move = await fixture.client.callTool({
    name: "cellar.set_bottle_location",
    arguments: { bottleId: "bottle", storageLocationId: "right" },
  });
  assert.equal(move.isError, true);
  assert.equal(
    fixture.sqlite.prepare("SELECT storage_location_id FROM bottle_locations").get()?.[
      "storage_location_id"
    ],
    "left",
  );
  assert.equal(
    fixture.sqlite.prepare("SELECT count(*) AS n FROM mcp_tool_audit_events").get()?.["n"],
    2,
  );
});

await it("HTTP and MCP reuse the same exact location and both reject a type-changing create", async (context) => {
  const fixture = await setup();
  context.after(fixture.close);
  const input = { siteId: "site", name: "Rack", locationType: "rack" };
  const http = await fixture.request("/storage-locations", "POST", input);
  assert.equal(http.status, 201);
  const repeat = await fixture.client.callTool({
    name: "cellar.create_storage_location",
    arguments: input,
  });
  assert.notEqual(repeat.isError, true, JSON.stringify(repeat));
  assert.deepEqual(resultFlags.parse(repeat.structuredContent), {
    changed: false,
    affectedRecordCount: 0,
  });
  assert.equal(
    fixture.sqlite.prepare("SELECT count(*) AS n FROM storage_locations WHERE name='Rack'").get()?.[
      "n"
    ],
    1,
  );
  assert.equal(
    (await fixture.request("/storage-locations", "POST", { ...input, locationType: "shelf" }))
      .status,
    409,
  );
  const conflict = await fixture.client.callTool({
    name: "cellar.create_storage_location",
    arguments: { ...input, locationType: "shelf" },
  });
  assert.equal(conflict.isError, true);
  assert.equal(
    fixture.sqlite.prepare("SELECT location_type FROM storage_locations WHERE name='Rack'").get()?.[
      "location_type"
    ],
    "rack",
  );
  assert.equal(
    fixture.sqlite.prepare("SELECT count(*) AS n FROM mcp_tool_audit_events").get()?.["n"],
    2,
  );
  const { after } = z
    .object({ after: z.object({ id: z.string() }) })
    .parse(repeat.structuredContent);
  const child = await fixture.client.callTool({
    name: "cellar.create_storage_location",
    arguments: { ...input, name: "Shelf", parentStorageLocationId: after.id },
  });
  assert.notEqual(child.isError, true, JSON.stringify(child));
  assert.equal(
    z.object({ after: z.object({ parentId: z.string() }) }).parse(child.structuredContent).after
      .parentId,
    after.id,
  );
});

await it("MCP drinking-window writes return compact committed facts and audit no-ops", async (context) => {
  const fixture = await setup();
  context.after(fixture.close);
  const args = { wineId: "wine", drinkFromYear: 2025, drinkToYear: 2030 };
  const first = await fixture.client.callTool({
    name: "cellar.set_drinking_window",
    arguments: args,
  });
  assert.notEqual(first.isError, true, JSON.stringify(first));
  assert.deepEqual(first.structuredContent, {
    changed: true,
    affectedRecordCount: 1,
    affectedBottleCount: 1,
    before: { id: "wine", siteId: "site", drinkFromYear: null, drinkToYear: null, bottleCount: 1 },
    after: { id: "wine", siteId: "site", drinkFromYear: 2025, drinkToYear: 2030, bottleCount: 1 },
  });
  const repeat = await fixture.client.callTool({
    name: "cellar.set_drinking_window",
    arguments: args,
  });
  assert.notEqual(repeat.isError, true, JSON.stringify(repeat));
  assert.equal(resultFlags.parse(repeat.structuredContent).changed, false);
  assert.deepEqual(
    fixture.sqlite
      .prepare("SELECT affected_record_count FROM mcp_tool_audit_events ORDER BY rowid")
      .all()
      .map((row) => row["affected_record_count"]),
    [1, 0],
  );
});

await it("MCP manual entry returns a replayable receipt and restore preserves the consumed bottle's identity", async (context) => {
  const { call, sqlite, close } = await setup();
  context.after(close);
  const input = {
    siteId: "site",
    wineId: "wine",
    quantity: 2,
    bottle: { bottleNumber: "01", notes: "Gift", lotCode: "Case A" },
    storageLocationId: "left",
    operationId: crypto.randomUUID(),
  };
  const add = await call("cellar.add_bottles", input);
  assert.notEqual(add.isError, true, JSON.stringify(add));
  const receipt = z
    .object({
      after: z.object({ bottleIds: z.array(z.string()), wineVintageId: z.string() }),
      affectedRecordCount: z.number(),
    })
    .parse(add.structuredContent);
  assert.equal(receipt.affectedRecordCount, 2);
  assert.deepEqual(
    receipt.after.bottleIds.map((id) => ({
      ...sqlite.prepare("select bottle_number,notes,lot_code from bottles where id=?").get(id),
    })),
    [
      { bottle_number: "01", notes: "Gift", lot_code: "Case A" },
      { bottle_number: null, notes: null, lot_code: "Case A" },
    ],
  );
  assert.equal(receipt.after.wineVintageId, "wine");
  assert.equal(new Set(receipt.after.bottleIds).size, 2);
  assert.deepEqual(
    (await call("cellar.add_bottles", input)).structuredContent,
    add.structuredContent,
  );
  assert.equal((await call("cellar.add_bottles", { ...input, quantity: 3 })).isError, true);
  assert.equal(
    (
      await call("cellar.add_bottles", {
        ...input,
        operationId: crypto.randomUUID(),
        wine: { wineryName: "Ambiguous" },
      })
    ).isError,
    true,
  );
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM bottles").get()?.["n"], 3);
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS n FROM mcp_tool_audit_events WHERE tool_name='cellar.add_bottles'",
      )
      .get()?.["n"],
    1,
  );

  const [bottleId] = receipt.after.bottleIds;
  assert.ok(bottleId !== undefined);
  assert.notEqual((await call("cellar.mark_bottle_consumed", { bottleId })).isError, true);
  const searchRows = z.object({ bottles: z.array(z.object({ bottleId: z.string() })) });
  const stock = searchRows.parse((await call("cellar.search_bottles", {})).structuredContent);
  assert.equal(
    stock.bottles.some((row) => row.bottleId === bottleId),
    false,
  );
  const consumed = searchRows.parse(
    (await call("cellar.search_bottles", { status: "consumed" })).structuredContent,
  );
  assert.deepEqual(consumed.bottles, [{ bottleId }]);
  const restored = await call("cellar.restore_bottle", { bottleId });
  assert.deepEqual(resultFlags.parse(restored.structuredContent), {
    changed: true,
    affectedRecordCount: 1,
  });
  assert.deepEqual(
    z
      .object({
        after: z.object({
          bottleId: z.string(),
          status: z.string(),
          storageLocationId: z.string(),
        }),
      })
      .parse(restored.structuredContent).after,
    { bottleId, status: "in_stock", storageLocationId: "left" },
  );
  assert.deepEqual(
    resultFlags.parse((await call("cellar.restore_bottle", { bottleId })).structuredContent),
    { changed: false, affectedRecordCount: 0 },
  );
  assert.notEqual(
    (
      await call("cellar.add_bottles", {
        siteId: "site",
        operationId: crypto.randomUUID(),
        wine: { wineryName: "Maker", designation: "Reserve" },
      })
    ).isError,
    true,
  );

  sqlite.exec("UPDATE site_memberships SET role='viewer'");
  assert.equal((await call("cellar.add_bottles", input)).isError, true);
  assert.equal((await call("cellar.restore_bottle", { bottleId })).isError, true);
});

await it("MCP photo corrections remain drafts until the browser confirms the saved revision", async (context) => {
  const { call, request, sqlite, userId, close } = await setup();
  context.after(close);
  sqlite.exec("INSERT INTO sites(id,name) VALUES ('private','Private')");
  const seed = sqlite.prepare(
    "INSERT INTO bottle_captures(id,site_id,user_id,status,quantity) VALUES (?,?,?,'needs_review',2)",
  );
  seed.run("capture", "site", userId);
  seed.run("hidden", "private", userId);
  const extraction = {
    wine: { wineryName: "Original", designation: "Reserve" },
    bottle: { volumeMl: 750 },
  };
  const issue = { path: "wine.vintageYear", rawValue: "202?", message: "Check year" };
  sqlite
    .prepare(`INSERT INTO bottle_capture_runs(id,capture_id,status,extractor_version,prompt_version,schema_version,import_candidate_json,extraction_r2_key)
    VALUES ('run','capture','needs_review','test','v1','v1',?,'internal-key')`)
    .run(
      JSON.stringify({
        ...extraction,
        validationIssues: [issue],
        rawSuggestion: { private: "internal-artifact" },
      }),
    );
  const list = await call("cellar.list_captures", {});
  assert.deepEqual(
    z
      .object({ captures: z.array(z.object({ captureId: z.string() })) })
      .parse(list.structuredContent).captures,
    [{ captureId: "capture" }],
  );
  assert.equal((await call("cellar.get_capture_review", { captureId: "hidden" })).isError, true);
  const content = z.record(z.string(), z.unknown());
  const read = content.parse(
    (await call("cellar.get_capture_review", { captureId: "capture" })).structuredContent,
  );
  assert.deepEqual(read["extractedCandidate"], extraction);
  assert.deepEqual(read["extractionIssues"], [issue]);
  assert.equal(read["reviewRevision"], 0);
  assert.equal(
    read["confirmationUrl"],
    "http://localhost/?area=captures#capture?id=capture&revision=0",
  );
  assert.doesNotMatch(JSON.stringify(read), /internal-key|internal-artifact/u);
  const candidate = {
    ...extraction,
    wine: { ...extraction.wine, wineryName: "Corrected", vintageYear: 2021 },
  };
  const save = { captureId: "capture", expectedRevision: 0, candidate };
  assert.equal(
    (await call("cellar.save_capture_review", { ...save, captureId: "hidden" })).isError,
    true,
  );
  sqlite.exec("UPDATE site_memberships SET role='viewer'");
  assert.equal((await call("cellar.save_capture_review", save)).isError, true);
  sqlite.exec("UPDATE site_memberships SET role='editor'");
  sqlite.exec(
    "CREATE TRIGGER fail_capture_audit BEFORE UPDATE ON mcp_tool_audit_events BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END",
  );
  assert.equal((await call("cellar.save_capture_review", save)).isError, true);
  assert.equal(
    sqlite.prepare("SELECT review_revision FROM bottle_captures WHERE id='capture'").get()?.[
      "review_revision"
    ],
    0,
  );
  sqlite.exec("DROP TRIGGER fail_capture_audit");
  const saved = await call("cellar.save_capture_review", save);
  assert.notEqual(saved.isError, true, JSON.stringify(saved));
  assert.equal(
    content.parse(saved.structuredContent)["confirmationUrl"],
    "http://localhost/?area=captures#capture?id=capture&revision=1",
  );
  assert.deepEqual(content.parse(saved.structuredContent)["after"], {
    status: "needs_review",
    reviewRevision: 1,
  });
  assert.equal((await call("cellar.save_capture_review", save)).isError, true);
  const reread = content.parse(
    (await call("cellar.get_capture_review", { captureId: "capture" })).structuredContent,
  );
  assert.deepEqual(reread["reviewCandidate"], candidate);
  assert.deepEqual(reread["extractedCandidate"], extraction);
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS n FROM mcp_tool_audit_events WHERE tool_name='cellar.save_capture_review' AND target_persisted_id='capture'",
      )
      .get()?.["n"],
    1,
  );
  assert.equal(
    (await request("/bottle-captures/capture/import", "POST", { expectedReviewRevision: 0 }))
      .status,
    409,
  );
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM bottles").get()?.["n"], 1);
  const imported = await request("/bottle-captures/capture/import", "POST", {
    expectedReviewRevision: 1,
  });
  assert.equal(imported.status, 200, await imported.clone().text());
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM bottles").get()?.["n"], 3);
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS n FROM bottles JOIN wine_vintages ON bottles.wine_vintage_id=wine_vintages.id JOIN wineries ON wine_vintages.winery_id=wineries.id WHERE wineries.name='Corrected' AND wine_vintages.vintage_year=2021",
      )
      .get()?.["n"],
    2,
  );
  assert.equal(
    (await call("cellar.save_capture_review", { ...save, expectedRevision: 1 })).isError,
    true,
  );
});

await it("merges MCP corrections into extraction and saved drafts through browser confirmation", async (context) => {
  const { call, request, sqlite, userId, close } = await setup();
  context.after(close);
  sqlite
    .prepare(
      "INSERT INTO bottle_captures(id,site_id,user_id,status,quantity,intake_note) VALUES ('draft','site',?,'needs_review',1,'First only')",
    )
    .run(userId);
  const title = "X".repeat(181);
  const wine = { wineryName: "Maker", designation: title, baseName: title, displayName: title };
  const bottle = { volumeMl: 1500, lotCode: "L17", barcode: "123" };
  sqlite
    .prepare(
      "INSERT INTO bottle_capture_runs(id,capture_id,status,extractor_version,prompt_version,schema_version,import_candidate_json) VALUES ('reading','draft','needs_review','v','v','v',?)",
    )
    .run(
      JSON.stringify({
        wine,
        bottle,
        validationIssues: ["designation", "baseName", "displayName"].map((field) => ({
          path: `wine.${field}`,
          rawValue: title,
          message: "Too long",
        })),
      }),
    );
  const save = async (expectedRevision: number, candidate: object) =>
    call("cellar.save_capture_review", { captureId: "draft", expectedRevision, candidate });
  const first = await save(0, { wine: { designation: "Reserve" } });
  assert.notEqual(first.isError, true, JSON.stringify(first));
  const intermediate = await call("cellar.get_capture_review", { captureId: "draft" });
  assert.equal(
    z
      .object({ reviewCandidate: z.object({ bottle: z.object({ notes: z.string() }) }) })
      .parse(intermediate.structuredContent).reviewCandidate.bottle.notes,
    "First only",
  );
  const second = await save(1, { bottle: { notes: "Gift", barcode: null } });
  assert.notEqual(second.isError, true, JSON.stringify(second));
  assert.equal((await save(1, { bottle: { volumeMl: 750 } })).isError, true);
  const read = await call("cellar.get_capture_review", { captureId: "draft" });
  assert.deepEqual(
    z.object({ reviewCandidate: z.unknown() }).parse(read.structuredContent).reviewCandidate,
    {
      copiedNameFields: ["baseName", "displayName"],
      wine: { ...wine, designation: "Reserve", baseName: "Reserve", displayName: "Reserve" },
      bottle: { volumeMl: 1500, lotCode: "L17", notes: "Gift" },
    },
  );
  const imported = await request("/bottle-captures/draft/import", "POST", {
    expectedReviewRevision: 2,
  });
  assert.equal(imported.status, 200, await imported.clone().text());
  assert.deepEqual(
    { ...sqlite.prepare("SELECT volume_ml,lot_code FROM bottles WHERE notes='Gift'").get() },
    { volume_ml: 1500, lot_code: "L17" },
  );
});

await it("keeps independently edited names independent after text matches and a retry has no reading", async (context) => {
  const { call, sqlite, userId, close } = await setup();
  context.after(close);
  sqlite
    .prepare(
      "INSERT INTO bottle_captures(id,site_id,user_id,status,quantity) VALUES ('names','site',?,'needs_review',1)",
    )
    .run(userId);
  sqlite
    .prepare(
      "INSERT INTO bottle_capture_runs(id,capture_id,status,extractor_version,prompt_version,schema_version,import_candidate_json) VALUES ('r','names','needs_review','t','t','t',?)",
    )
    .run(
      JSON.stringify({
        wine: {
          wineryName: "Maker",
          designation: "Alpha",
          baseName: "Alpha",
          displayName: "Alpha",
        },
        bottle: {},
      }),
    );
  const save = async (expectedRevision: number, wine: Record<string, string>) => {
    const result = await call("cellar.save_capture_review", {
      captureId: "names",
      expectedRevision,
      candidate: { wine },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
  };
  await save(0, { displayName: "Estate" });
  const current = await call("cellar.get_capture_review", { captureId: "names" });
  const fullDraft = z
    .object({ reviewCandidate: z.record(z.string(), z.unknown()) })
    .parse(current.structuredContent).reviewCandidate;
  const resaved = await call("cellar.save_capture_review", {
    captureId: "names",
    expectedRevision: 1,
    candidate: fullDraft,
  });
  assert.notEqual(resaved.isError, true, JSON.stringify(resaved.content));
  await save(2, { designation: "Estate" });
  sqlite.exec("UPDATE bottle_capture_runs SET import_candidate_json=NULL");
  await save(3, { designation: "Reserve" });
  const read = await call("cellar.get_capture_review", { captureId: "names" });
  const names = z
    .object({
      reviewCandidate: z.object({
        wine: z.object({ baseName: z.string(), displayName: z.string(), designation: z.string() }),
      }),
    })
    .parse(read.structuredContent);
  assert.deepEqual(names.reviewCandidate.wine, {
    baseName: "Reserve",
    displayName: "Estate",
    designation: "Reserve",
  });
});

await it("saves and confirms exact legacy IDs through the bounded browser routes", async (context) => {
  const { request, sqlite, userId, close } = await setup();
  context.after(close);
  for (const captureId of [".", "..", "蓮".repeat(3000)]) {
    sqlite
      .prepare(
        "INSERT INTO bottle_captures(id,site_id,user_id,status,quantity) VALUES (?,'site',?,'failed',1)",
      )
      .run(captureId, userId);
    const save = await request("/bottle-captures/review", "PATCH", {
      captureId,
      expectedRevision: 0,
      candidate: {
        wine: { wineryName: "Maker", designation: "Reserve" },
        bottle: { volumeMl: 1500 },
      },
    });
    assert.equal(save.status, 200, await save.clone().text());
    const confirmation = await request("/bottle-captures/import", "POST", {
      captureId,
      expectedReviewRevision: 1,
    });
    assert.equal(confirmation.status, 200, await confirmation.clone().text());
    assert.equal(
      sqlite.prepare("SELECT status FROM bottle_captures WHERE id=?").get(captureId)?.["status"],
      "imported",
    );
  }
  assert.equal(
    sqlite.prepare("SELECT count(*) AS n FROM bottles WHERE volume_ml=1500").get()?.["n"],
    3,
  );
  sqlite
    .prepare(
      "INSERT INTO bottle_captures(id,site_id,user_id,status,quantity) VALUES ('!','site',?,'needs_review',1)",
    )
    .run(userId);
  sqlite.exec("INSERT INTO bottles(id,site_id,wine_vintage_id) VALUES ('bottle_0','site','wine')");
  await request("/bottle-captures/review", "PATCH", {
    captureId: "!",
    expectedRevision: 0,
    candidate: { wine: { wineryName: "Maker", designation: "Reserve" }, bottle: {} },
  });
  const ambiguous = await request("/bottle-captures/import", "POST", {
    captureId: "!",
    expectedReviewRevision: 1,
  });
  assert.equal(ambiguous.status, 409);
  assert.equal(
    sqlite.prepare("SELECT status FROM bottle_captures WHERE id='!'").get()?.["status"],
    "needs_review",
  );
});

await it("protects reported removals and new reservations across older clients and revision-aware tools", async (context) => {
  const fixture = await setup();
  context.after(fixture.close);
  const { call, sqlite, request } = fixture;
  const id = { bottleId: "bottle" };
  const revision = () =>
    sqlite.prepare("SELECT stock_revision FROM bottles").get()?.["stock_revision"];
  await call("cellar.restore_bottle", id);
  assert.equal(revision(), 0);
  sqlite.exec("UPDATE bottles SET needs_put_away=1");
  const unassign = await call("cellar.set_bottle_location", { ...id, storageLocationId: null });
  assert.equal(resultFlags.parse(unassign.structuredContent).changed, true);
  assert.equal(revision(), 1);
  sqlite.exec("UPDATE bottles SET reserved_for='Wedding', stock_revision=2");
  const read = await call("cellar.get_bottle", id);
  assert.deepEqual(
    z
      .object({ bottle: z.object({ reservedFor: z.string(), stockRevision: z.number() }) })
      .parse(read.structuredContent).bottle,
    { reservedFor: "Wedding", stockRevision: 2 },
  );
  assert.equal((await call("cellar.mark_bottle_consumed", id)).isError, true);
  assert.equal(
    (await call("cellar.mark_bottle_consumed", { ...id, expectedStockRevision: 1 })).isError,
    true,
  );
  assert.equal(
    (
      await call("cellar.set_bottle_location", {
        ...id,
        storageLocationId: "left",
        expectedStockRevision: 1,
      })
    ).isError,
    true,
  );
  assert.equal(revision(), 2);
  assert.notEqual(
    (await call("cellar.mark_bottle_consumed", { ...id, expectedStockRevision: 2 })).isError,
    true,
  );
  sqlite.exec("UPDATE bottles SET status='sold', stock_revision=4");
  assert.equal((await call("cellar.mark_bottle_consumed", id)).isError, true);
  assert.equal((await call("cellar.restore_bottle", id)).isError, true);
  assert.equal((await request("/bottles/bottle", "PATCH", { status: "in_stock" })).status, 409);
  assert.equal(revision(), 4);
});

await it("checks linked scope and both observed endpoints through MCP, with no stale audit", async (context) => {
  const { call, sqlite, close } = await setup();
  context.after(close);
  const window = {
    wineId: "wine",
    drinkFromYear: 2026,
    drinkToYear: 2030,
    expected: { drinkFromYear: null, drinkToYear: null, bottleCount: 1 },
  };
  const save = async (args: Record<string, unknown>) => call("cellar.set_drinking_window", args);
  const first = await save(window);
  assert.notEqual(first.isError, true, JSON.stringify(first));
  assert.equal((await save(window)).isError, true);
  sqlite.exec(
    "insert into bottles(id,site_id,wine_vintage_id,status) values ('new','site','wine','consumed')",
  );
  assert.equal(
    (
      await save({
        ...window,
        drinkToYear: 2040,
        expected: { drinkFromYear: 2026, drinkToYear: 2030, bottleCount: 1 },
      })
    ).isError,
    true,
  );
  assert.equal(sqlite.prepare("select drink_to_year y from wine_vintages").get()?.["y"], 2030);
  assert.equal(sqlite.prepare("select count(*) n from mcp_tool_audit_events").get()?.["n"], 1);
});
await it("guards MCP review insertion, replacement and deletion against the observed source and facts", async (context) => {
  const { call, sqlite, close } = await setup();
  context.after(close);
  const write = async (expected: unknown, ratingText = "Gold") =>
    call("cellar.upsert_critic_review", {
      wineId: "wine",
      reviewSourceName: "Guide",
      ratingText,
      expected,
    });
  const initial = { review: null, bottleCount: 1 };
  assert.equal((await write({ ...initial, bottleCount: 2 })).isError, true);
  assert.equal(sqlite.prepare("select count(*) n from review_sources").get()?.["n"], 0);
  const created = await write(initial);
  assert.notEqual(created.isError, true, JSON.stringify(created));
  const result = z.object({ criticReview: z.object({ criticReviewId: z.string() }).loose() });
  const review = result.parse(created.structuredContent).criticReview;
  const expected = { review, bottleCount: 1 };
  assert.equal((await write(initial)).isError, true);
  const changed = await write(expected, "Silver");
  assert.notEqual(changed.isError, true, JSON.stringify(changed));
  assert.equal((await write(expected)).isError, true);
  const remove = async (row: unknown) =>
    call("cellar.delete_critic_review", {
      criticReviewId: review.criticReviewId,
      expected: { review: row, bottleCount: 1 },
    });
  assert.equal((await remove(review)).isError, true);
  assert.equal(sqlite.prepare("select rating_text r from critic_reviews").get()?.["r"], "Silver");
  assert.notEqual(
    (await remove(result.parse(changed.structuredContent).criticReview)).isError,
    true,
  );
  assert.equal(sqlite.prepare("select count(*) n from critic_reviews").get()?.["n"], 0);
  assert.equal(sqlite.prepare("select count(*) n from mcp_tool_audit_events").get()?.["n"], 3);
});

await it("limits fresh resolution reads to current editors, even when permission changes at the batch", async (context) => {
  const { request, sqlite, d1, close } = await setup();
  context.after(close);
  const latest = async () => request("/bottles/edit-review", "POST", { id: "bottle" });
  assert.equal((await latest()).status, 200);
  const batch = d1.batch.bind(d1);
  d1.batch = async (statements) => {
    d1.batch = batch;
    sqlite.exec("update site_memberships set role='viewer';update bottles set notes='private'");
    return batch(statements);
  };
  const denied = await latest();
  assert.equal(denied.status, 404);
  assert.doesNotMatch(await denied.text(), /private/u);
  assert.equal((await request("/bottles/detail", "POST", { id: "bottle" })).status, 200);
  sqlite.exec("delete from site_memberships");
  assert.equal((await latest()).status, 404);
});

await it("rejects a review replaced between MCP preparation and commit even on delete", async (context) => {
  const { d1, call, sqlite, close } = await setup();
  context.after(close);
  const name = "cellar.upsert_critic_review";
  const original = await call(name, {
    wineId: "wine",
    ratingText: "90",
    reviewSourceName: "Guide",
  });
  const review = z
    .object({
      criticReview: z.looseObject({ criticReviewId: z.string(), reviewSourceId: z.string() }),
    })
    .parse(original.structuredContent).criticReview;
  function race() {
    const batch = d1.batch.bind(d1);
    d1.batch = async (statements) => {
      d1.batch = batch;
      sqlite.exec("update critic_reviews set notes='third editor'");
      return batch(statements);
    };
  }
  const expected = { review, bottleCount: 1 };
  race();
  const update = await call(name, {
    wineId: "wine",
    reviewSourceId: review.reviewSourceId,
    ratingText: "94",
    expected,
  });
  assert.equal(update.isError, true);
  sqlite.exec("update critic_reviews set notes=null");
  race();
  assert.equal(
    (await call("cellar.delete_critic_review", { criticReviewId: review.criticReviewId, expected }))
      .isError,
    true,
  );
  assert.deepEqual(
    { ...sqlite.prepare("select rating_text,notes from critic_reviews").get() },
    { rating_text: "90", notes: "third editor" },
  );
  assert.equal(sqlite.prepare("select count(*) n from mcp_tool_audit_events").get()?.["n"], 1);
});

await it("follows one bottle through exact HTTP and MCP changes without exposing technical events", async (context) => {
  const f = await setup();
  context.after(f.close);
  const read = async () =>
    f.request("/bottles/history", "POST", { siteId: "site", bottleId: "bottle" });
  const moved = await f.call("cellar.set_bottle_location", {
    bottleId: "bottle",
    storageLocationId: "left",
    position: "Top",
  });
  assert.notEqual(moved.isError, true, JSON.stringify(moved));
  assert.notEqual(
    (await f.call("cellar.mark_bottle_consumed", { bottleId: "bottle" })).isError,
    true,
  );
  assert.notEqual((await f.call("cellar.restore_bottle", { bottleId: "bottle" })).isError, true);
  f.sqlite.exec(
    "insert into wine_vintages(id,site_id,base_name,display_name,vintage_label) values ('another','site','Other','Other','NV')",
  );
  const reassigned = await f.request("/bottles/bottle", "PATCH", {
    wineEditScope: "bottle",
    expectedWineVintageId: "wine",
    wineVintageId: "another",
  });
  assert.equal(reassigned.status, 200, await reassigned.text());
  const note = await f.request("/bottles/bottle", "PATCH", {
    bottle: { notes: "Private edit detail" },
  });
  assert.equal(note.status, 200, await note.text());
  const deleted = await f.request("/storage-locations/delete", "POST", { id: "left" });
  assert.equal(deleted.status, 204, await deleted.text());
  const response = await read();
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.doesNotMatch(
    text,
    /Private edit detail|cellar\.|wineVintageId|actor|userId|operationId|audit/iu,
  );
  const page = bottleHistoryPageSchema.parse(JSON.parse(text));
  assert.deepEqual(
    page.data.map((entry) => [
      entry.selection,
      entry.before.status,
      entry.after.status,
      entry.after.storageLocationId,
      entry.reversal,
    ]),
    [
      ["location", null, null, null, false],
      ["individual", "in_stock", "in_stock", "left", false],
      ["individual", "consumed", "in_stock", "left", false],
      ["individual", "in_stock", "consumed", "left", false],
      ["individual", "in_stock", "in_stock", "left", false],
    ],
  );
  assert.equal(page.data[0]?.before.positionHint, "Top");
  assert.deepEqual(page.data[1]?.reassignment, { from: "Unknown Wine", to: "NV Other" });
  assert.ok(page.data.every((entry) => entry.occurredOn === null));
  f.sqlite.exec("update wine_vintages set display_name='Reserve',vintage_label='2020'");
  const ambiguous = bottleHistoryPageSchema.parse(await (await read()).json());
  assert.deepEqual(ambiguous.data[1]?.reassignment, {
    from: "2020 Reserve (wine)",
    to: "2020 Reserve (another)",
  });
  f.sqlite.exec("delete from bottles where id='bottle'");
  assert.equal((await read()).status, 404);
});
