import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { Hono } from "hono";
import type { WineInput } from "../shared/catalogue-inputs.ts";
import { wineMatchesResponseSchema } from "../shared/wine-matches.ts";
import { problemResponseForError } from "./api/http.ts";
import { userIdForClerkUser } from "./api/ids.ts";
import type { Bindings } from "./api/types.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { wineRoutes } from "./routes/wines.ts";

const app = new Hono<{ Bindings: Bindings }>()
  .route("/api", wineRoutes)
  .onError(problemResponseForError);

function fixture(t: TestContext) {
  const sqlite = migratedDatabase();
  t.after(() => {
    sqlite.close();
  });
  const user = userIdForClerkUser("dev:reader");
  sqlite.prepare("insert into users (id, clerk_user_id) values (?, 'dev:reader')").run(user);
  sqlite.exec(`
    insert into sites (id, name) values ('home', 'Home'), ('shared', 'Shared'), ('private', 'Private');
    insert into wineries (id, site_id, name) values ('maker', 'home', 'Domaine A');
  `);
  sqlite
    .prepare(
      "insert into site_memberships (site_id, user_id, role) values ('home', ?, 'viewer'), ('shared', ?, 'owner')",
    )
    .run(user, user);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only the migrated database and local development authentication are needed.
  const env = { DB: asD1(sqlite) } as Bindings;
  const request = async (body: unknown, reader = "reader") =>
    app.request(
      "http://localhost/api/wines/matches",
      {
        method: "POST",
        headers: { "x-dev-user": reader, "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
  async function matches(wine: WineInput, siteId = "home") {
    const response = await request({ siteId, wine });
    assert.equal(response.status, 200);
    return wineMatchesResponseSchema.parse(await response.json()).data;
  }
  return { sqlite, request, matches };
}

await describe("POST /api/wines/matches", async () => {
  await it("requires one readable site and a consistent, bounded wine input", async (t) => {
    const { sqlite, request, matches } = fixture(t);
    sqlite.exec(`
      insert into wine_vintages (id, site_id, brand_name, appellation, base_name, display_name, vintage_label)
      select id, id, 'House', 'Médoc', '', 'House Médoc', 'Unknown' from sites;
    `);
    const wine = { wineryName: "", brandName: " House ", appellation: "Médoc" };
    assert.deepEqual(
      (await matches(wine)).map((row) => row.wineVintageId),
      ["home"],
    );
    assert.deepEqual(
      (await matches(wine, "shared")).map((row) => row.matchedFields),
      [["brandName", "appellation"]],
    );
    assert.deepEqual(await matches(wine, "private"), []);
    assert.deepEqual(await (await request({ siteId: "home", wine }, "stranger")).json(), {
      data: [],
    });
    assert.notEqual((await request({ siteId: "home", wine }, "")).status, 200);
    assert.equal((await request({ wine })).status, 400);
    assert.equal(
      (
        await request({
          siteId: "home",
          wine: { ...wine, vintageStatus: "non_vintage", vintageYear: 2020 },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request({
          siteId: "home",
          wine: { ...wine, grapeVarieties: Array.from({ length: 25 }, () => "Shiraz") },
        })
      ).status,
      400,
    );
  });

  await it("ranks all positive evidence before limiting and preserves distinct depleted records", async (t) => {
    const { sqlite, matches } = fixture(t);
    sqlite.exec(`
      insert into wine_vintages (id, site_id, winery_id, designation, base_name, display_name, vintage_label)
      values ('a','home','maker','Reserve','','Same title','NV'), ('b','home','maker','Reserve','','Same title','NV'),
             ('c','home','maker','Reserve','','Same title','NV'), ('d','home','maker','Reserve','','Same title','NV'),
             ('e','home','maker','Reserve','','Same title','NV');
      insert into wine_vintages (id, site_id, winery_id, designation, base_name, display_name, vintage_year, vintage_label)
      values ('z/2','home','maker','Reserve','','Same title',2022,'2022'),
             ('z/1','home','maker','Reserve','','Same title',2022,'2022');
      insert into bottles (id, site_id, wine_vintage_id, status) values ('consumed', 'home', 'z/2', 'consumed');
      update wine_vintages set appellation = 'Barossa' where id = 'e';
    `);
    const rows = await matches({
      wineryName: "domaine a",
      designation: " RESERVE ",
      appellation: "Barossa",
      vintageYear: 2022,
    });
    assert.deepEqual(
      rows.map((row) => row.wineVintageId),
      ["z/1", "z/2", "e", "a", "b"],
    );
    assert.deepEqual(rows[0]?.matchedFields, ["wineryName", "designation", "vintage"]);
    assert.deepEqual(rows[2]?.matchedFields, ["wineryName", "designation", "appellation"]);
    assert.equal(rows[2]?.vintageStatus, "unknown");
  });

  await it("distinguishes known years and NV and never treats missing vintage as evidence", async (t) => {
    const { sqlite, matches } = fixture(t);
    sqlite.exec(`
      insert into wine_vintages (id, site_id, winery_id, designation, base_name, display_name, vintage_year, vintage_status, vintage_label)
      values ('a','home','maker','Reserve','','A',2021,'year','2021'),
             ('b','home','maker','Reserve','','B',2022,'year','2022'),
             ('c','home','maker','Reserve','','C',null,'non_vintage','NV'),
             ('d','home','maker','Reserve','','D',null,'unknown','Unknown');
    `);
    const wine = { wineryName: "Domaine A", designation: "Reserve" };
    assert.deepEqual(
      (await matches({ ...wine, vintageYear: 2021 })).map((row) => row.wineVintageId),
      ["a", "d"],
    );
    const nv = await matches({ ...wine, vintageStatus: "non_vintage" });
    assert.deepEqual(
      nv.map((row) => row.wineVintageId),
      ["c", "d"],
    );
    assert.deepEqual(nv[0]?.matchedFields, ["wineryName", "designation", "vintage"]);
    const unknown = await matches(wine);
    assert.equal(unknown.length, 4);
    assert.ok(unknown.every((row) => !row.matchedFields.includes("vintage")));
  });

  await it("compares grape sets, rejects conflicting facts and ignores titles and empty evidence", async (t) => {
    const { sqlite, matches } = fixture(t);
    sqlite.exec(`
      insert into wine_vintages (id, site_id, winery_id, brand_name, designation, appellation, base_name, display_name, vintage_year, vintage_label)
      values ('blend','home','maker','House','Reserve','Barossa','','Printed title',2020,'2020');
      insert into grape_varieties (id, name) values ('1','Shiraz'), ('2','Cabernet');
      insert into wine_constituents (site_id, wine_vintage_id, grape_variety_id)
      values ('home','blend','1'), ('home','blend','2');
    `);
    const wine = {
      wineryName: "Domaine A",
      brandName: "House",
      designation: "Reserve",
      vintageYear: 2020,
      grapeVarieties: ["shiraz", "Cabernet", "SHIRAZ"],
      appellation: "Barossa",
    };
    const rows = await matches(wine);
    assert.deepEqual(
      rows.map((row) => row.matchedFields),
      [["wineryName", "brandName", "designation", "grapeVarieties", "appellation", "vintage"]],
    );
    assert.deepEqual(rows[0]?.grapeVarieties, ["Cabernet", "Shiraz"]);
    assert.deepEqual(
      (await matches({ wineryName: wine.wineryName, grapeVarieties: wine.grapeVarieties })).map(
        (row) => row.wineVintageId,
      ),
      ["blend"],
    );
    assert.deepEqual(await matches({ ...wine, grapeVarieties: ["Shiraz"] }), []);
    assert.deepEqual(await matches({ ...wine, designation: "Standard" }), []);
    assert.deepEqual(await matches({ ...wine, appellation: "Other" }), []);
    assert.deepEqual(await matches({ ...wine, wineryName: "Other" }), []);
    assert.deepEqual(await matches({ ...wine, brandName: "Other" }), []);
    assert.deepEqual(
      await matches({ wineryName: "", designation: "Reserve", displayName: "Printed title" }),
      [],
    );
    assert.deepEqual(
      await matches({ wineryName: "Domaine A", vintageYear: 2020, displayName: "Printed title" }),
      [],
    );
  });
});
