import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import type { SQLInputValue } from "node:sqlite";
import { createD1Client } from "@chikachow/booze-db";

import { asD1, migratedDatabase } from "./d1-support.ts";
import { listCriticReviewSummaries, listReviewSourceSummaries } from "./mcp/critic-reviews.ts";
import { listCriticReviewsInputSchema, listReviewSourcesInputSchema } from "./mcp/schemas.ts";
import { pageFromRows, type Page } from "./read-pagination.ts";

function fixture(t: TestContext) {
  const sqlite = migratedDatabase();
  t.after(() => {
    sqlite.close();
  });
  sqlite.exec(`
    INSERT INTO users(id,clerk_user_id) VALUES ('user','reader');
    INSERT INTO sites(id,name) VALUES ('cellar','Cellar'),('other','Other'),('private','Private');
    INSERT INTO site_memberships(site_id,user_id,role) VALUES ('cellar','user','viewer'),('other','user','viewer');
    INSERT INTO wine_vintages(id,site_id,base_name,display_name,vintage_label) VALUES
      ('wine','cellar','Wine','Wine','NV'),('second','cellar','Wine','Wine','NV'),
      ('other-wine','other','Wine','Wine','NV'),('private-wine','private','Wine','Wine','NV');
    INSERT INTO review_sources(id,site_id,name,is_active) VALUES
      ('global',null,'Guide',1),('local','cellar','Guide',1),('late','cellar','Édition',1),
      ('inactive','cellar','Inactive',0),('other','other','Other',1),('private','private','Private',1);
    INSERT INTO critic_reviews(id,site_id,wine_vintage_id,review_source_id,rating_text) VALUES
      ('b','cellar','wine','local','90'),('a','cellar','wine','global','90'),
      ('c','cellar','second','local','89'),('d','cellar','wine','late','80'),
      ('other','other','other-wine','other','90'),('private','private','private-wine','private','90');
  `);
  const context = { database: createD1Client(asD1(sqlite)), userId: "user" };
  return {
    sqlite,
    context,
    reviews: async (pageToken?: string) =>
      listCriticReviewSummaries({
        ...context,
        input: listCriticReviewsInputSchema.parse({
          siteId: "cellar",
          wineId: "wine",
          limit: 1,
          pageToken,
        }),
        wineVintageId: "wine",
      }),
    sources: async (pageToken?: string) =>
      listReviewSourceSummaries({
        ...context,
        input: listReviewSourcesInputSchema.parse({ siteId: "cellar", limit: 1, pageToken }),
      }),
  };
}

function reviewIds(page: Page<{ criticReviewId: string }>): string[] {
  return page.items.map((review) => review.criticReviewId);
}

function sourceIds(page: Page<{ reviewSourceId: string }>): string[] {
  return page.items.map((source) => source.reviewSourceId);
}

function nextToken(page: Page<unknown>): string {
  assert.ok(page.metadata.nextPageToken !== null);
  return page.metadata.nextPageToken;
}

await it("advances critic review pages after the last returned record is deleted", async (t) => {
  const { sqlite, reviews } = fixture(t);
  const first = await reviews();
  assert.deepEqual(reviewIds(first), ["a"]);
  sqlite.exec("DELETE FROM critic_reviews WHERE id = 'a'");
  const second = await reviews(nextToken(first));
  assert.deepEqual(reviewIds(second), ["b"]);
  const last = await reviews(nextToken(second));
  assert.deepEqual(reviewIds(last), ["d"]);
  assert.equal(last.metadata.nextPageToken, null);
});

await it("advances active review source pages after the returned source is deactivated", async (t) => {
  const { sqlite, sources } = fixture(t);
  const first = await sources();
  assert.deepEqual(sourceIds(first), ["global"]);
  sqlite.exec("UPDATE review_sources SET is_active = 0 WHERE id = 'global'");
  const second = await sources(nextToken(first));
  assert.deepEqual(sourceIds(second), ["local"]);
  const last = await sources(nextToken(second));
  assert.deepEqual(sourceIds(last), ["late"]);
  assert.equal(last.metadata.nextPageToken, null);
});

await it("applies site, wine and activity filters before paging", async (t) => {
  const { context } = fixture(t);
  const bySite = await listCriticReviewSummaries({
    ...context,
    input: { siteId: "cellar", limit: 25 },
  });
  assert.deepEqual(reviewIds(bySite), ["c", "a", "b", "d"]);
  const allSources = await listReviewSourceSummaries({
    ...context,
    input: { includeInactive: true, limit: 25 },
  });
  assert.deepEqual(sourceIds(allSources), ["global", "local", "inactive", "other", "late"]);
  const empty = await listCriticReviewSummaries({
    ...context,
    input: { siteId: "private", limit: 25 },
  });
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.metadata, {
    hasMore: false,
    limit: 25,
    nextPageToken: null,
    returnedCount: 0,
  });
});

await it("reads at most one page and its lookahead from D1", async (t) => {
  const { sqlite, reviews, sources } = fixture(t);
  const rowsRead: number[] = [];
  const prepare = sqlite.prepare.bind(sqlite);
  t.mock.method(sqlite, "prepare", (sql: string) => {
    const statement = prepare(sql);
    const all = statement.all.bind(statement);
    t.mock.method(statement, "all", (...values: SQLInputValue[]) => {
      const rows = all(...values);
      rowsRead.push(rows.length);
      return rows;
    });
    return statement;
  });
  await reviews(nextToken(await reviews()));
  await sources(nextToken(await sources()));
  assert.deepEqual(rowsRead, [2, 2, 2, 2]);
});

function sourceToken(id: string): string {
  const page = pageFromRows({
    toolName: "cellar.list_review_sources",
    input: { siteId: "cellar", includeInactive: false, limit: 1 },
    items: [id, "next"],
    cursorForItem: (reviewSourceId) => ({ reviewSourceId }),
  });
  return nextToken(page);
}
function reviewToken(id: string): string {
  const page = pageFromRows({
    toolName: "cellar.list_critic_reviews",
    input: { siteId: "cellar", wineId: "wine", limit: 1 },
    items: [id, "next"],
    cursorForItem: (reviewId) => ({ reviewId }),
  });
  return nextToken(page);
}

await it("resolves v1 ID-only cursors inside the original filtered result", async (t) => {
  const { reviews, sources } = fixture(t);
  assert.deepEqual(sourceIds(await sources(sourceToken("local"))), ["late"]);
  assert.deepEqual(reviewIds(await reviews(reviewToken("b"))), ["d"]);
  for (const id of ["inactive", "private", "other", "missing"]) {
    await assert.rejects(sources(sourceToken(id)), /Invalid pageToken/u);
  }
  for (const id of ["c", "private", "other", "missing"]) {
    await assert.rejects(reviews(reviewToken(id)), /Invalid pageToken/u);
  }
});

await it("finishes a legacy sequence in its original order across ties", async (t) => {
  const { sqlite, reviews, sources } = fixture(t);
  sqlite.exec(`
    UPDATE critic_reviews SET id='z' WHERE id='a';
    INSERT INTO review_sources(id,site_id,name)
      VALUES ('tie_z',null,'Aardvark'),('tie_b','cellar','Aardvark');
  `);
  const review = await reviews(reviewToken("z"));
  assert.deepEqual(reviewIds(review), ["b"]);
  assert.deepEqual(reviewIds(await reviews(nextToken(review))), ["d"]);
  const source = await sources(sourceToken("tie_z"));
  assert.deepEqual(sourceIds(source), ["tie_b"]);
  assert.deepEqual(sourceIds(await sources(nextToken(source))), ["global"]);
});

await it("keeps tokens usable for long historical source names and rating text", async (t) => {
  const { sqlite, reviews, sources } = fixture(t);
  const long = "0" + "蓮".repeat(3_000);
  sqlite
    .prepare(
      "INSERT INTO review_sources(id,site_id,name) VALUES ('tie_z',null,?),('tie_b','cellar',?)",
    )
    .run(long, long);
  const sourcePage = await sources();
  assert.deepEqual(sourceIds(sourcePage), ["tie_b"]);
  assert.deepEqual(sourceIds(await sources(nextToken(sourcePage))), ["tie_z"]);

  sqlite.exec("UPDATE critic_reviews SET id='z' WHERE id='a'");
  sqlite.prepare("UPDATE critic_reviews SET rating_text=? WHERE id IN ('z','b')").run(long);
  const reviewPage = await reviews();
  assert.deepEqual(reviewIds(reviewPage), ["b"]);
  assert.deepEqual(reviewIds(await reviews(nextToken(reviewPage))), ["z"]);
});
