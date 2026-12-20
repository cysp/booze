// oxlint-disable import/max-dependencies -- Exercise actual HTTP reads, SQL, and canonical response contracts together.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createD1Client, wineVintages } from "@chikachow/booze-db";
import { z } from "zod";
import { Hono } from "hono";
import { bottleResourceSchema } from "../shared/catalogue-resources.ts";
import { catalogueSummarySchema } from "../shared/catalogue-summary.ts";
import { calculateDrinkStatus } from "../shared/drink-status.ts";
import { inventoryPageSchema, wineInventoryPageSchema } from "../shared/inventory-queries.ts";
import { wineDetailResponseSchema, wineOptionsPageSchema } from "../shared/wine-resources.ts";
import { problemResponseForError } from "./api/http.ts";
import { userIdForClerkUser } from "./api/ids.ts";
import { drinkStatusExpression, getBottle, queryInventory } from "./api/inventory.ts";
import { queryWineInventory } from "./api/wine-inventory.ts";
import { inventoryQuerySchema, wineInventoryQuerySchema } from "./api/read-query-inputs.ts";
import { listWineVintages } from "./mcp/wines.ts";
import { listBottleSummaries } from "./mcp/bottles.ts";
import { listWinesInputSchema, searchBottlesInputSchema } from "./mcp/schemas.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { bottleRoutes } from "./routes/bottles.ts";
import { wineRoutes } from "./routes/wines.ts";

const app = new Hono()
  .route("/", bottleRoutes)
  .route("/", wineRoutes)
  .onError(problemResponseForError);

function tracingD1(d1: D1Database) {
  const queries: string[] = [];
  const traced = new Proxy(d1, {
    get(target, property, receiver) {
      if (property === "prepare")
        return (query: string) => {
          queries.push(query);
          return target.prepare(query);
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
  return { queries, d1: traced };
}

function setup() {
  const sqlite = migratedDatabase();
  const userId = userIdForClerkUser("dev:reader");
  sqlite.prepare("INSERT INTO users(id,clerk_user_id) VALUES (?, 'dev:reader')").run(userId);
  sqlite.exec(`
    INSERT INTO sites(id,name) VALUES ('site','Home'),('shared','Shared'),('private','Private');
    INSERT INTO wineries(id,site_id,name) VALUES ('winery','site','Étage 蓮🍷');
    INSERT INTO wine_vintages(id,site_id,winery_id,base_name,display_name,vintage_label,drink_from_year,drink_to_year) VALUES
      ('wine','site','winery','Reserve','Same name','Unknown',2000,2100),
      ('other-wine','site',null,'Reserve','Same name','Unknown',2000,2100),
      ('empty','shared',null,'Empty','Zero stock 蓮🍷','Unknown',null,null),
      ('private-wine','private',null,'Private','Private','Unknown',null,null);
    INSERT INTO storage_locations(id,site_id,parent_id,name) VALUES ('root','site',null,'Rack, A'),('leaf','site','root','Shelf 蓮🍷');
    INSERT INTO grape_varieties(id,name) VALUES ('grape','Grenache (Garnacha, Alicante)'),('other-grape','Shiraz');
    INSERT INTO wine_constituents(site_id,wine_vintage_id,grape_variety_id) VALUES ('site','wine','grape'),('site','other-wine','other-grape');
  `);
  sqlite
    .prepare(
      "INSERT INTO site_memberships(site_id,user_id,role) VALUES ('site',?,'owner'),('shared',?,'viewer')",
    )
    .run(userId, userId);
  const insert = sqlite.prepare(
    "INSERT INTO bottles(id,site_id,wine_vintage_id,status,created_at) VALUES (?,?,?,?,?)",
  );
  const add = (
    id: string,
    wineId = "wine",
    status = "in_stock",
    createdAt = "2026-01-01 00:00:00",
  ) => {
    insert.run(id, wineId === "private-wine" ? "private" : "site", wineId, status, createdAt);
  };
  const d1 = asD1(sqlite);
  const get = async (path: string, user = "reader") =>
    app.request(`http://localhost${path}`, { headers: { "x-dev-user": user } }, { DB: d1 });
  return { sqlite, userId, add, d1, database: createD1Client(d1), get };
}

await describe("bounded authorized catalogue reads", async () => {
  await it("keeps removed bottles out of drink filters and scopes both groupings to available sites", async (context) => {
    const { sqlite, get, add } = setup();
    context.after(() => {
      sqlite.close();
    });
    add("missing", "wine", "missing");
    add("gift", "wine", "given_away");
    add("in-stock");
    add("consumed", "wine", "consumed");
    add("outside", "private-wine", "sold");
    const bottlePage = inventoryPageSchema.parse(
      await (await get("/bottles?status=removed")).json(),
    );
    assert.deepEqual(bottlePage.data.map((row) => row.id).toSorted(), ["gift", "missing"]);
    const wines = wineInventoryPageSchema.parse(
      await (await get("/wine-inventory?status=removed")).json(),
    );
    assert.equal(wines.bottleCount, 2);
    assert.equal(wines.data[0]?.status, "removed");
    for (const path of ["/bottles", "/wine-inventory"])
      for (const filter of ["drinkQueue=true", "drinkStatus=past-window", "stock=reserved"])
        assert.equal((await get(path + "?status=removed&" + filter)).status, 400);
  });
  await it("filters same-name sites and locations by stored IDs through renames", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    fixture.add("first");
    fixture.add("sibling");
    fixture.sqlite.exec(`
      UPDATE sites SET name = 'Cellar' WHERE id IN ('site','shared');
      UPDATE storage_locations SET name = 'Rack', parent_id = NULL WHERE id = 'leaf';
      INSERT INTO storage_locations(id,site_id,parent_id,name) VALUES
        ('sibling-location','site',NULL,'Rack'),('shared-location','shared',NULL,'Rack');
      INSERT INTO bottles(id,site_id,wine_vintage_id) VALUES ('other-site-bottle','shared','empty');
      INSERT INTO bottle_locations(bottle_id,site_id,storage_location_id) VALUES
        ('first','site','leaf'),('sibling','site','sibling-location'),('other-site-bottle','shared','shared-location');
    `);
    const selectIds = async (siteId: string, storageLocationId?: string) => {
      const query = new URLSearchParams({
        siteId,
        ...(storageLocationId === undefined ? {} : { storageLocationId }),
      });
      const response = await fixture.get(`/bottles?${query}`);
      assert.equal(response.status, 200);
      const page = inventoryPageSchema.parse(await response.json());
      assert.equal(page.totalCount, 1);
      return page.data.map((bottle) => bottle.id);
    };
    assert.deepEqual(await selectIds("site", "leaf"), ["first"]);
    assert.deepEqual(await selectIds("shared"), ["other-site-bottle"]);
    fixture.sqlite.exec(
      "UPDATE sites SET name='Renamed cellar' WHERE id='site'; UPDATE storage_locations SET name='Renamed rack' WHERE id='leaf'",
    );
    assert.deepEqual(await selectIds("site", "leaf"), ["first"]);
    assert.deepEqual(await selectIds("shared"), ["other-site-bottle"]);
  });

  await it("looks up one consumed bottle and only its wine evidence, with identical absent/private denial", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    fixture.add("consumed", "wine", "consumed");
    fixture.add("unrelated", "other-wine");
    fixture.add("hidden", "private-wine");
    fixture.sqlite.exec(`
      INSERT INTO review_sources(id,site_id,name) VALUES ('source','site','Critic');
      INSERT INTO critic_reviews(id,site_id,wine_vintage_id,review_source_id,rating_text) VALUES
        ('wanted-review','site','wine','source','95'),('unrelated-review','site','other-wine','source','80');
      INSERT INTO wine_awards(id,site_id,wine_vintage_id,award_name,award_level) VALUES
        ('wanted-award','site','wine','Show','Gold'),('unrelated-award','site','other-wine','Show','Silver');
    `);
    const { queries, d1: traced } = tracingD1(fixture.d1);
    const bottle = bottleResourceSchema.parse(
      await getBottle({
        database: createD1Client(traced),
        userId: fixture.userId,
        bottleId: "consumed",
      }),
    );
    assert.equal(bottle.status, "consumed");
    assert.deepEqual(
      bottle.criticReviews.map((review) => review.id),
      ["wanted-review"],
    );
    assert.deepEqual(
      bottle.awards.map((award) => award.id),
      ["wanted-award"],
    );
    assert.equal(queries.length, 3);
    assert.match(queries[0] ?? "", /"bottles"\."id" = \?/u);
    assert.match(queries[0] ?? "", /limit \?/u);
    assert.match(
      queries[1] ?? "",
      /"critic_reviews"\."wine_vintage_id" = \(select wine_vintage_id from bottles where id=\?\)/u,
    );
    assert.match(
      queries[2] ?? "",
      /"wine_awards"\."wine_vintage_id" = \(select wine_vintage_id from bottles where id=\?\)/u,
    );
    const missing = await fixture.get("/bottles/missing");
    const hidden = await fixture.get("/bottles/hidden");
    assert.equal(missing.status, 404);
    assert.equal(hidden.status, 404);
    assert.deepEqual(await hidden.json(), await missing.json());
    assert.equal((await fixture.get("/bottles/consumed")).status, 200);
  });

  await it("pages every row once despite duplicate names, Unicode IDs and name changes", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    const expected: string[] = [];
    for (let index = 0; index < 207; index += 1) {
      const id = `${String(index).padStart(3, "0")} Étage 蓮🍷`;
      expected.push(id);
      fixture.add(id, index % 2 === 0 ? "wine" : "other-wine");
    }
    fixture.add("older", "wine", "in_stock", "2025-01-01 00:00:00");
    expected.push("older");
    fixture.add("hidden", "private-wine");
    fixture.add("consumed", "wine", "consumed");
    const before = fixture.sqlite.prepare("SELECT * FROM bottles ORDER BY id").all();
    const trace = tracingD1(fixture.d1);
    await queryInventory({
      database: createD1Client(trace.d1),
      userId: fixture.userId,
      input: inventoryQuerySchema.parse({ limit: 100 }),
    });
    assert.equal(
      trace.queries.length,
      4,
      "A page, count and two compact facet queries are independent of page size",
    );
    assert.ok(
      trace.queries.every(
        (query) =>
          !query.includes('"description"') &&
          !query.includes('"critic_reviews"') &&
          !query.includes('"wine_awards"'),
      ),
    );
    const seen: string[] = [];
    let nextPageToken: string | null = null;
    do {
      const query = new URLSearchParams({
        limit: "31",
        ...(nextPageToken === null ? {} : { pageToken: nextPageToken }),
      });
      const response = await fixture.get(`/bottles?${query}`);
      assert.equal(response.status, 200, await response.clone().text());
      const page = inventoryPageSchema.parse(await response.json());
      assert.equal(page.totalCount, 208);
      assert.ok(page.data.length <= 31);
      assert.deepEqual(
        new Set(page.facets.grapeVarieties),
        new Set(["Grenache (Garnacha, Alicante)", "Shiraz"]),
      );
      assert.deepEqual(page.facets.drinkStatuses, ["drink-now"]);
      assert.ok(
        page.data.every(
          (item) => !("description" in item) && !("criticReviews" in item) && !("awards" in item),
        ),
      );
      seen.push(...page.data.map((item) => item.id));
      nextPageToken = page.nextPageToken;
      fixture.sqlite.exec(
        "UPDATE wine_vintages SET display_name='Renamed' WHERE id='wine'; UPDATE wineries SET name='Renamed' WHERE id='winery'",
      );
    } while (nextPageToken !== null);
    assert.deepEqual(seen, expected);
    assert.equal(new Set(seen).size, expected.length);
    assert.deepEqual(fixture.sqlite.prepare("SELECT * FROM bottles ORDER BY id").all(), before);
    const defaultPage = inventoryPageSchema.parse(await (await fixture.get("/bottles")).json());
    assert.equal(defaultPage.data.length, 50);
    assert.equal(
      inventoryPageSchema.parse(await (await fixture.get("/bottles?limit=100")).json()).data.length,
      100,
    );
  });

  await it("applies all filters, queue scope and complete-result counts before limiting", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    for (let index = 0; index < 123; index += 1) {
      fixture.add(`match-${index}`);
      fixture.sqlite
        .prepare(
          "INSERT INTO bottle_locations(bottle_id,site_id,storage_location_id,position_hint) VALUES (?,'site','leaf','Top')",
        )
        .run(`match-${index}`);
    }
    fixture.add("other", "other-wine");
    fixture.add("used", "wine", "consumed");
    const filtered = inventoryPageSchema.parse(
      await (
        await fixture.get(
          `/bottles?${new URLSearchParams({ query: "Top", siteId: "site", storageLocationId: "leaf", grapeVariety: "Grenache (Garnacha, Alicante)", drinkStatus: "drink-now", drinkQueue: "true", limit: "7" })}`,
        )
      ).json(),
    );
    assert.equal(filtered.totalCount, 123);
    assert.equal(filtered.data.length, 7);
    assert.deepEqual(filtered.facets.grapeVarieties, ["Grenache (Garnacha, Alicante)"]);
    assert.equal(
      inventoryPageSchema.parse(await (await fixture.get("/bottles?status=any")).json()).totalCount,
      125,
    );
    assert.equal(
      inventoryPageSchema.parse(await (await fixture.get("/bottles?status=consumed")).json())
        .totalCount,
      1,
    );
    assert.equal(
      inventoryPageSchema.parse(await (await fixture.get("/bottles?siteId=private")).json())
        .totalCount,
      0,
    );
    fixture.sqlite.exec(
      "UPDATE wine_vintages SET drink_from_year=2101,drink_to_year=null WHERE id='other-wine'",
    );
    assert.equal(
      inventoryPageSchema.parse(await (await fixture.get("/bottles?drinkQueue=true")).json())
        .totalCount,
      123,
    );
    assert.equal(
      inventoryPageSchema.parse(
        await (await fixture.get("/bottles?drinkQueue=true&drinkStatus=hold")).json(),
      ).totalCount,
      0,
    );
  });

  await it("finds the same authorised bottles by persisted text, literal punctuation and ancestor paths in HTTP and MCP", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    fixture.add("match");
    fixture.add("other", "other-wine");
    fixture.add("consumed", "wine", "consumed");
    fixture.add("hidden", "private-wine");
    fixture.sqlite
      .exec(`INSERT INTO bottle_locations(bottle_id,site_id,storage_location_id,position_hint) VALUES ('match','site','leaf','Position token');
      UPDATE bottles SET notes='Bottle-note-token' WHERE id='hidden';
      UPDATE bottles SET notes='Bottle-note-token',bottle_number='Bottle-no-31',volume_ml=1500,lot_code='Lot-token',barcode='100%_"quote' WHERE id='match';
      UPDATE wine_vintages SET description='Description-token',drinking_advice='Advice-token',label_text='Label-token',notes='Wine-note-token',source_url='https://example.com/source-token',address_qualification='Address-token' WHERE id='wine';
      INSERT INTO review_sources(id,site_id,name) VALUES ('source','site','Critic-token');
      INSERT INTO critic_reviews(id,site_id,wine_vintage_id,review_source_id,rating_text,provenance,notes) VALUES ('review','site','wine','source','95 points','Review-provenance-token','Review-note-token');
      INSERT INTO wine_awards(id,site_id,wine_vintage_id,award_name,award_level,award_body,category,provenance,notes) VALUES ('award','site','wine','Show-token','Gold','Award-body-token','Category-token','Award-provenance-token','Award-note-token');`);
    for (const query of [
      "Show-token",
      "Position token",
      "Bottle-no-31",
      "1500",
      "Bottle-note-token",
      "Lot-token",
      '100%_"quote',
      "Description-token",
      "Advice-token",
      "Label-token",
      "Wine-note-token",
      "source-token",
      "Address-token",
      "Critic-token: 95 points",
      "Review-provenance-token",
      "Review-note-token",
      "Award-body-token",
      "Category-token",
      "Award-provenance-token",
      "Award-note-token",
      "Rack, A / Shelf 蓮🍷",
      "Grenache (Garnacha, Alicante)",
      "Étage",
      "etage   Shelf description-token",
      "shelf CRITIC-TOKEN Show-token 1500",
      "Grenache 蓮🍷 étagE",
      "e\u0301tage",
    ]) {
      const response = await fixture.get(`/bottles?${new URLSearchParams({ query })}`);
      assert.equal(response.status, 200, query);
      const page = inventoryPageSchema.parse(await response.json());
      assert.deepEqual(
        page.data.map((item) => item.id),
        ["match"],
        query,
      );
      const mcp = await listBottleSummaries({
        database: fixture.database,
        userId: fixture.userId,
        input: searchBottlesInputSchema.parse({ query }),
        storageLocationId: undefined,
      });
      assert.deepEqual(
        mcp.items.map((item) => item.bottleId),
        ["match"],
        `MCP search for ${query}`,
      );
      assert.equal(mcp.items[0]?.storageLocation, "Rack, A / Shelf 蓮🍷");
    }
    assert.equal(
      inventoryPageSchema.parse(await (await fixture.get("/bottles?query=%25")).json()).totalCount,
      1,
    );
    assert.equal(
      inventoryPageSchema.parse(await (await fixture.get("/bottles?query=%C3%A9tage")).json())
        .totalCount,
      1,
      "Discovery folds accents and case",
    );
    assert.equal(
      inventoryPageSchema.parse(
        await (await fixture.get("/bottles?query=description-TOKEN")).json(),
      ).totalCount,
      1,
    );
  });

  await it("matches one bottle, preserves literal punctuation and keeps the original spelling across browser and MCP", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    fixture.add("pick");
    fixture.add("sibling");
    fixture.add("outside", "private-wine");
    fixture.sqlite.exec(`update wineries set name='E\u0301toile ΣΑΜΟΣ ВИНО' where id='winery';
      update wine_vintages set display_name='Blanc' where id='wine';
      insert into bottle_locations(bottle_id,site_id,storage_location_id) values ('pick','site','leaf');
      update bottles set notes='≠↛ *?[%]_"' where id='pick';
      update bottles set notes='Other Notes' where id='sibling';`);
    const read = async (query: string) =>
      wineInventoryPageSchema.parse(
        await (
          await fixture.get("/wine-inventory?" + new URLSearchParams({ query }).toString())
        ).json(),
      );
    for (const query of [
      "etoile Blanc Shelf",
      "Étoile  Shelf",
      "Σάμος вино Shelf",
      "≠",
      "↛",
      "*",
      "?",
      "[",
      "]",
      "%",
      "_",
      '"',
      '*?[%]_"',
    ]) {
      const page = await read(query);
      assert.equal(page.bottleCount, 1, query);
      assert.equal(page.data[0]?.singleBottleId, "pick");
      assert.equal(page.data[0]?.wineryName, "E\u0301toile ΣΑΜΟΣ ВИНО");
    }
    for (const query of ["other shelf", "?*", "[a-z]", "\u0301", "\u0000", "O".repeat(500)]) {
      assert.equal((await read(query)).bottleCount, 0, query);
    }
    for (const query of ["etoile blanc", "Σάμος Grenache", "вино  etOILE"]) {
      const options = wineOptionsPageSchema.parse(
        await (await fixture.get("/wines?" + new URLSearchParams({ query }).toString())).json(),
      );
      assert.deepEqual(
        options.data.map((w) => w.wineVintageId),
        ["wine"],
      );
      const mcp = await listWineVintages({
        database: fixture.database,
        userId: fixture.userId,
        input: listWinesInputSchema.parse({ query }),
      });
      assert.deepEqual(
        mcp.items.map((w) => w.wineId),
        ["wine"],
      );
    }
    fixture.sqlite.exec(`update grape_varieties set name='Cabernet Franc' where id='grape';
      update grape_varieties set name='Sauvignon Blanc' where id='other-grape';
      insert into wine_constituents(site_id,wine_vintage_id,grape_variety_id) values ('site','wine','other-grape');`);
    const filter = { grapeVariety: "Cabernet Sauvignon" };
    const actor = { database: fixture.database, userId: fixture.userId };
    assert.equal(
      (await listWineVintages({ ...actor, input: listWinesInputSchema.parse(filter) })).items
        .length,
      0,
    );
    assert.equal(
      (
        await listBottleSummaries({
          ...actor,
          input: searchBottlesInputSchema.parse(filter),
          storageLocationId: undefined,
        })
      ).items.length,
      0,
    );
    assert.equal((await read("Cabernet Sauvignon")).bottleCount, 2);
    fixture.sqlite.prepare("update bottles set notes=? where id='pick'").run("ô".repeat(500));
    assert.equal((await read("o".repeat(500))).bottleCount, 1);
  });

  await it("rejects invalid bounds and cursor contexts before any partial page is served", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    fixture.add("one");
    fixture.add("two");
    const page = inventoryPageSchema.parse(await (await fixture.get("/bottles?limit=1")).json());
    assert.ok(page.nextPageToken !== null);
    for (const query of [
      "limit=0",
      "limit=101",
      "limit=1.5",
      "pageToken=invalid",
      `siteId=shared&pageToken=${encodeURIComponent(page.nextPageToken)}`,
      "drinkQueue=maybe",
    ]) {
      assert.equal((await fixture.get(`/bottles?${query}`)).status, 400, query.slice(0, 100));
    }
    assert.equal(
      (
        await fixture.get(
          `/bottles?${new URLSearchParams({ pageToken: page.nextPageToken })}`,
          "stranger",
        )
      ).status,
      400,
    );
    assert.equal(
      (await fixture.get(`/wines?${new URLSearchParams({ pageToken: page.nextPageToken })}`))
        .status,
      400,
    );
  });

  await it("reads selected bottle and wine details using opaque IDs from JSON", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    const wineId = "..";
    const bottleId = "蓮🍷".repeat(2000);
    fixture.sqlite
      .prepare(
        "INSERT INTO wine_vintages(id,site_id,base_name,display_name,vintage_label) VALUES(?,'site','Reserve','Opaque','Unknown')",
      )
      .run(wineId);
    fixture.add(bottleId, wineId);
    for (const [collection, id] of [
      ["wines", wineId],
      ["bottles", bottleId],
    ] as const) {
      const response = await app.request(
        `http://localhost/${collection}/detail`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-dev-user": "reader" },
          body: JSON.stringify({ id }),
        },
        { DB: fixture.d1 },
      );
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(
        z.object({ data: z.object({ id: z.string() }) }).parse(await response.json()).data.id,
        id,
      );
    }
  });

  await it("accepts its own long cursor for an opaque stored Unicode ID", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    fixture.add(`a${"蓮🍷".repeat(2000)}`);
    fixture.add("z");
    const first = inventoryPageSchema.parse(await (await fixture.get("/bottles?limit=1")).json());
    assert.ok(first.nextPageToken !== null);
    assert.ok(first.nextPageToken.length > 16_384);
    const response = await fixture.get(
      `/bottles?${new URLSearchParams({ limit: "1", pageToken: first.nextPageToken })}`,
    );
    assert.equal(response.status, 200);
    const second = inventoryPageSchema.parse(await response.json());
    assert.deepEqual(
      second.data.map((item) => item.id),
      ["z"],
    );
    assert.equal(second.nextPageToken, null);
  });

  await it("provides bounded site-scoped wine choices including zero stock and a direct read-only wine detail", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    const first = wineOptionsPageSchema.parse(await (await fixture.get("/wines?limit=1")).json());
    assert.equal(first.totalCount, 3);
    assert.equal(first.data.length, 1);
    const seen = [first.data[0]?.wineVintageId];
    let token = first.nextPageToken;
    fixture.sqlite.exec("UPDATE wine_vintages SET display_name='Renamed' WHERE id='empty'");
    while (token !== null) {
      const page = wineOptionsPageSchema.parse(
        await (
          await fixture.get(`/wines?${new URLSearchParams({ limit: "1", pageToken: token })}`)
        ).json(),
      );
      seen.push(...page.data.map((wine) => wine.wineVintageId));
      token = page.nextPageToken;
    }
    assert.deepEqual(new Set(seen), new Set(["wine", "other-wine", "empty"]));
    const empty = wineOptionsPageSchema.parse(
      await (await fixture.get("/wines?siteId=shared&query=Renamed")).json(),
    );
    assert.deepEqual(
      empty.data.map((wine) => wine.wineVintageId),
      ["empty"],
    );
    assert.equal(
      wineOptionsPageSchema.parse(await (await fixture.get("/wines?siteId=private")).json())
        .totalCount,
      0,
    );
    assert.equal(
      wineOptionsPageSchema.parse(
        await (
          await fixture.get(
            `/wines?${new URLSearchParams({ query: "Grenache (Garnacha, Alicante)" })}`,
          )
        ).json(),
      ).totalCount,
      1,
    );
    const detail = wineDetailResponseSchema.parse(
      await (await fixture.get("/wines/empty")).json(),
    ).data;
    assert.equal(detail.bottleCount, 0);
    assert.equal(detail.inStockBottleCount, 0);
    const missing = await fixture.get("/wines/missing");
    const hidden = await fixture.get("/wines/private-wine");
    assert.equal(hidden.status, 404);
    assert.deepEqual(await hidden.json(), await missing.json());
  });

  await it("counts actual whole-catalogue stock and capture work independently of loaded pages", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    for (let index = 0; index < 121; index += 1) fixture.add(`stock-${index}`);
    fixture.add("hold", "other-wine");
    fixture.add("used", "wine", "consumed");
    fixture.add("hidden", "private-wine");
    fixture.sqlite.exec(
      "UPDATE wine_vintages SET drink_from_year=2101,drink_to_year=null WHERE id='other-wine'",
    );
    for (const [id, status] of [
      ["review", "needs_review"],
      ["active", "queued"],
      ["done", "imported"],
      ["unknown", "legacy-status"],
    ]) {
      fixture.sqlite
        .prepare("INSERT INTO bottle_captures(id,site_id,user_id,status) VALUES (?,'site',?,?)")
        .run(id ?? "", fixture.userId, status ?? "");
    }
    const result = catalogueSummarySchema.parse(
      await (await fixture.get("/catalogue-summary")).json(),
    ).data;
    assert.deepEqual(result, {
      inStockBottleCount: 122,
      drinkQueueBottleCount: 121,
      captures: { actionable: 2, processing: 1, imported: 1 },
    });
    const outsider = catalogueSummarySchema.parse(
      await (await fixture.get("/catalogue-summary", "stranger")).json(),
    ).data;
    assert.deepEqual(outsider, {
      inStockBottleCount: 0,
      drinkQueueBottleCount: 0,
      captures: { actionable: 0, processing: 0, imported: 0 },
    });
  });

  await it("agrees with explicit drink-window boundary examples in SQL and shared calculation", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    fixture.add("bottle");
    const now = new Date("2026-01-01T00:00:00Z");
    const cases: readonly [number | null, number | null, string][] = [
      [null, null, "unknown"],
      [2027, 2030, "hold"],
      [2026, 2030, "drink-now"],
      [null, 2029, "drink-now"],
      [2020, 2028, "drink-soon"],
      [null, 2026, "drink-soon"],
      [2020, 2025, "past-window"],
      [2026, null, "drink-now"],
    ];
    for (const [drinkFromYear, drinkToYear, expected] of cases) {
      fixture.sqlite
        .prepare("UPDATE wine_vintages SET drink_from_year=?,drink_to_year=? WHERE id='wine'")
        .run(drinkFromYear, drinkToYear);
      assert.equal(calculateDrinkStatus({ drinkFromYear, drinkToYear, now }), expected);
      const rows = await fixture.database
        .select({ status: drinkStatusExpression(now) })
        .from(wineVintages);
      assert.equal(rows[0]?.status, expected);
      const page = await queryInventory({
        database: fixture.database,
        userId: fixture.userId,
        input: inventoryQuerySchema.parse({ drinkStatus: expected }),
        now,
      });
      assert.equal(page.totalCount, 1, expected);
    }
  });
});

await describe("wine inventory", async () => {
  await it("scopes every page, stock group, facet and drink choice to a location and its descendants", async (context) => {
    const { add, sqlite, get } = setup();
    context.after(() => {
      sqlite.close();
    });
    for (const id of ["direct", "shelf", "deep", "unplaced"]) add(id);
    add("outside", "other-wine");
    add("hidden", "private-wine");
    sqlite.exec(`
      INSERT INTO storage_locations (id,site_id,parent_id,name) VALUES
        ('deep','site','leaf','Case'), ('sibling','site',NULL,'Rack, A'), ('hidden','private',NULL,'Rack, A');
      INSERT INTO bottle_locations(bottle_id,site_id,storage_location_id) VALUES
        ('direct','site','root'),('shelf','site','leaf'),('deep','site','deep'),
        ('outside','site','sibling'),('hidden','private','hidden');
      UPDATE bottles SET reserved_for='Dinner' WHERE id='shelf';
    `);
    const exact = "storageLocationId=root";
    const tree = exact + "&includeNested=true";
    const bottles = async (query: string) =>
      inventoryPageSchema.parse(await (await get("/bottles?" + query)).json());
    const wines = async (query: string) =>
      wineInventoryPageSchema.parse(await (await get("/wine-inventory?" + query)).json());
    assert.equal((await bottles(exact)).totalCount, 1);
    const page = await bottles(tree + "&limit=2");
    assert.equal(page.totalCount, 3);
    assert.ok(page.nextPageToken !== null);
    const cursor = "&limit=2&pageToken=" + encodeURIComponent(page.nextPageToken);
    const next = await bottles(tree + cursor);
    assert.deepEqual([...page.data, ...next.data].map((row) => row.id).toSorted(), [
      "deep",
      "direct",
      "shelf",
    ]);
    assert.equal((await get("/bottles?" + exact + cursor)).status, 400);
    assert.deepEqual(page.facets.grapeVarieties, ["Grenache (Garnacha, Alicante)"]);
    const queue = await wines(tree + "&drinkQueue=true&query=Reserve");
    assert.equal(queue.bottleCount, 2);
    assert.deepEqual(queue.data[0]?.stock.map((row) => row.storageLocationId).toSorted(), [
      "deep",
      "root",
    ]);
    assert.equal((await wines(tree + "&siteId=shared")).bottleCount, 0);
    assert.equal((await bottles("storageLocationId=hidden&includeNested=true")).totalCount, 0);
    assert.equal((await get("/bottles?includeNested=true")).status, 400);
    assert.equal((await get("/wine-inventory?includeNested=true")).status, 400);
    sqlite.exec("UPDATE storage_locations SET parent_id='deep' WHERE id='root'");
    assert.equal((await wines(tree)).bottleCount, 3);
  });

  await it("counts the entire filtered wine and pages only those physical choices", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    for (let index = 0; index < 55; index += 1) fixture.add(`case-${index}`);
    fixture.add("loose");
    fixture.add("hidden", "private-wine");
    fixture.add("consumed", "wine", "consumed");
    fixture.add("other", "other-wine");
    fixture.sqlite.exec(`
      INSERT INTO bottles(id,site_id,wine_vintage_id) VALUES ('shared-bottle','shared','empty');
      INSERT INTO bottle_locations(bottle_id,site_id,storage_location_id,position_hint)
        SELECT id,site_id,case when id='case-0' then 'root' else 'leaf' end,'Top'
        FROM bottles WHERE id LIKE 'case-%' OR id='other';
      UPDATE bottles SET volume_ml=1500 WHERE id='case-1';
    `);
    const read = async (query: string) => {
      const response = await fixture.get("/wine-inventory?" + query);
      assert.equal(response.status, 200, await response.clone().text());
      return wineInventoryPageSchema.parse(await response.json());
    };
    const all = await read("");
    assert.equal(all.bottleCount, 58);
    assert.equal(all.totalCount, 3);
    assert.deepEqual(all.facets.drinkStatuses, ["drink-now", "unknown"]);
    assert.deepEqual(all.facets.grapeVarieties, ["Grenache (Garnacha, Alicante)", "Shiraz"]);
    assert.equal(
      all.data.find((row) => row.wineVintageId === "empty")?.singleBottleId,
      "shared-bottle",
    );
    assert.equal(all.data.find((row) => row.wineVintageId === "other-wine")?.positionHint, "Top");
    const wine = all.data.find((row) => row.wineVintageId === "wine");
    assert.equal(wine?.bottleCount, 56);
    assert.equal(wine.singleBottleId, null);
    assert.equal(wine.positionHint, null);
    assert.deepEqual(
      wine.stock.map((group) => [group.storageLocationId, group.volumeMl, group.bottleCount]),
      [
        ["leaf", 750, 53],
        [null, 750, 1],
        ["leaf", 1500, 1],
        ["root", 750, 1],
      ],
    );
    const filter = new URLSearchParams({
      storageLocationId: "leaf",
      query: "Top",
      siteId: "site",
      grapeVariety: "Grenache (Garnacha, Alicante)",
      drinkStatus: "drink-now",
      drinkQueue: "true",
    });
    const filtered = await read(filter.toString());
    assert.equal(filtered.totalCount, 1);
    assert.equal(filtered.bottleCount, 54);
    assert.equal(filtered.data[0]?.bottleCount, 54);
    assert.deepEqual(
      filtered.data[0]?.stock.map((group) => group.storageLocationId),
      ["leaf", "leaf"],
    );
    assert.equal((await read("status=consumed")).data[0]?.singleBottleId, "consumed");
    assert.equal((await read("siteId=private")).totalCount, 0);
    assert.equal((await fixture.get("/wine-inventory?status=any")).status, 400);
    assert.equal(
      (await fixture.get("/wine-inventory?status=consumed&drinkQueue=true")).status,
      400,
    );
    assert.equal(
      (await fixture.get("/wine-inventory?status=consumed&drinkStatus=hold")).status,
      400,
    );
    filter.delete("grapeVariety");
    filter.set("wineVintageId", "wine");
    const first = inventoryPageSchema.parse(await (await fixture.get(`/bottles?${filter}`)).json());
    assert.equal(first.totalCount, 54);
    assert.ok(first.nextPageToken !== null);
    const response = await app.request(
      "http://localhost/bottles/query",
      {
        method: "POST",
        headers: { "x-dev-user": "reader", "content-type": "application/json" },
        body: JSON.stringify({ ...Object.fromEntries(filter), pageToken: first.nextPageToken }),
      },
      { DB: fixture.d1 },
    );
    const last = inventoryPageSchema.parse(await response.json());
    const ids = [...first.data, ...last.data].map((bottle) => bottle.id);
    assert.deepEqual(new Set(ids), new Set(Array.from({ length: 54 }, (_, i) => `case-${i + 1}`)));
    fixture.sqlite.exec(
      "UPDATE bottle_locations SET storage_location_id='root' WHERE bottle_id='case-1'; UPDATE bottles SET status='consumed' WHERE id='case-2'",
    );
    assert.equal((await read("storageLocationId=leaf")).bottleCount, 53);
    fixture.sqlite.exec("UPDATE bottles SET status='in_stock' WHERE id='case-2'");
    assert.equal((await read("storageLocationId=leaf")).bottleCount, 54);
  });

  await it("paginates wine identities with a bounded location preview and unchanged total", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    const opaqueId = "a" + "蓮🍷".repeat(2000);
    fixture.sqlite
      .prepare(
        "INSERT INTO wine_vintages(id,site_id,base_name,display_name,vintage_label) VALUES (?,'site','Reserve','Same name','Unknown')",
      )
      .run(opaqueId);
    for (let i = 0; i < 64; i += 1) {
      fixture.add(`b-${i}`, opaqueId);
      fixture.sqlite
        .prepare("INSERT INTO storage_locations(id,site_id,name) VALUES(?,'site','Rack')")
        .run(`r-${i}`);
      fixture.sqlite
        .prepare(
          "INSERT INTO bottle_locations(bottle_id,site_id,storage_location_id) VALUES(?,'site',?)",
        )
        .run(`b-${i}`, `r-${i}`);
    }
    fixture.add("same-name", "other-wine");
    const first = wineInventoryPageSchema.parse(
      await (await fixture.get("/wine-inventory?limit=1")).json(),
    );
    assert.equal(first.totalCount, 2);
    assert.equal(first.bottleCount, 65);
    assert.equal(first.data[0]?.wineVintageId, opaqueId);
    assert.equal(first.data[0]?.bottleCount, 64);
    assert.equal(first.data[0]?.stock.length, 8);
    const seen = new Set(first.data[0]?.stock.map((row) => row.storageLocationId));
    for (let offset = 8; offset < 64; offset += 8) {
      const result = await app.request(
        "http://localhost/wine-inventory/query",
        {
          method: "POST",
          headers: { "x-dev-user": "reader", "content-type": "application/json" },
          body: JSON.stringify({ wineVintageId: opaqueId, stockOffset: offset }),
        },
        { DB: fixture.d1 },
      );
      const page = wineInventoryPageSchema.parse(await result.json());
      assert.equal(page.totalCount, 1);
      assert.equal(page.data[0]?.bottleCount, 64);
      for (const row of page.data[0]?.stock ?? []) seen.add(row.storageLocationId);
    }
    assert.equal(seen.size, 64);
    assert.ok(first.nextPageToken !== null && first.nextPageToken.length > 16_384);
    const follow = async (path: string, user: string, siteId?: string) =>
      app.request(
        `http://localhost/${path}/query`,
        {
          method: "POST",
          headers: { "x-dev-user": user, "content-type": "application/json" },
          body: JSON.stringify({ pageToken: first.nextPageToken, siteId }),
        },
        { DB: fixture.d1 },
      );
    const next = wineInventoryPageSchema.parse(
      await (await follow("wine-inventory", "reader")).json(),
    );
    assert.deepEqual(
      next.data.map((r) => r.wineVintageId),
      ["other-wine"],
    );
    assert.equal(next.nextPageToken, null);
    assert.equal((await follow("wine-inventory", "reader", "site")).status, 400);
    assert.equal((await follow("wine-inventory", "stranger")).status, 400);
    assert.equal((await follow("bottles", "reader")).status, 400);
  });

  await it("orders wines by urgency before limiting and scopes pages to the UTC year", async (context) => {
    const fixture = setup();
    context.after(() => {
      fixture.sqlite.close();
    });
    const insert = fixture.sqlite.prepare(
      "INSERT INTO wine_vintages(id,site_id,base_name,display_name,vintage_label,drink_from_year,drink_to_year) VALUES (?,'site','Reserve','Same name','Unknown',?,?)",
    );
    for (const [wine, from, to] of [
      ["old", null, 2020],
      ["past", null, 2025],
      ["soon", null, 2028],
      ["ready", 2026, 2500000000],
      ["open", 2026, null],
      ["hold", 2027, null],
      ["unknown", null, null],
    ] as const) {
      insert.run(wine, from, to);
      fixture.add(wine, wine, "in_stock", "2000-01-01");
    }
    const tied = Array.from({ length: 50 }, (_, i) => `tie-${String(i).padStart(2, "0")}`);
    for (const wine of tied) {
      insert.run(wine, 2026, 2030);
      fixture.add(wine, wine);
    }
    fixture.add("old-extra", "old");
    const trace = tracingD1(fixture.d1);
    const database = createD1Client(trace.d1);
    const read = async (pageToken?: string, now = new Date("2026-12-31T23:59:59Z")) =>
      queryWineInventory({
        database,
        userId: fixture.userId,
        now,
        input: wineInventoryQuerySchema.parse({ drinkQueue: "true", limit: 50, pageToken }),
      });
    const first = await read();
    assert.equal(trace.queries.length, 4);
    assert.equal(first.totalCount, 55);
    assert.equal(first.bottleCount, 56);
    assert.equal(first.data[0]?.drinkStatus, "past-window");
    assert.ok(first.nextPageToken !== null);
    const second = await read(first.nextPageToken);
    assert.deepEqual(
      [...first.data, ...second.data].map((row) => row.wineVintageId),
      ["old", "past", "soon", ...tied, "ready", "open"],
    );
    assert.equal(second.nextPageToken, null);
    fixture.sqlite.exec("UPDATE bottles SET status='consumed' WHERE id='ready'");
    const changed = await read(first.nextPageToken);
    assert.equal(changed.bottleCount, 55);
    assert.deepEqual(
      changed.data.map((row) => row.wineVintageId),
      [...tied.slice(-3), "open"],
    );
    const nextYear = new Date("2027-01-01T00:00:00Z");
    await assert.rejects(read(first.nextPageToken, nextYear), /Invalid pageToken/u);
    assert.equal((await read(undefined, nextYear)).totalCount, 55);
  });
});
