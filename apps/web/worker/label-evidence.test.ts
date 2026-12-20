// oxlint-disable import/max-dependencies -- Exercise both evidence and authorised image reads against migrated SQL storage.
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { Hono } from "hono";
import { z } from "zod";
import { captureResourceSchema } from "../shared/capture-resources.ts";
import { labelEvidencePageSchema } from "../shared/label-evidence.ts";
import { problemResponseForError } from "./api/http.ts";
import { userIdForClerkUser } from "./api/ids.ts";
import { queryBottleHistory } from "./api/bottle-history.ts";
import { queryWineInventory } from "./api/wine-inventory.ts";
import { wineInventoryQuerySchema } from "./api/read-query-inputs.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { multipartBucket } from "./multipart-support.ts";
import { bottleCaptureRoutes } from "./routes/bottle-captures.ts";
import { labelEvidenceRoutes } from "./routes/label-evidence.ts";

const app = new Hono()
  .route("/", labelEvidenceRoutes)
  .route("/", bottleCaptureRoutes)
  .onError(problemResponseForError);

const wine = { siteId: "site", wineVintageId: "wine" };
const other = { ...wine, wineVintageId: "other" };
const hidden = { siteId: "private", wineVintageId: "hidden" };

function setup(context: TestContext) {
  const sqlite = migratedDatabase();
  context.after(() => {
    sqlite.close();
  });
  const userId = userIdForClerkUser("dev:viewer");
  sqlite.prepare("insert into users(id,clerk_user_id) values (?, 'dev:viewer')").run(userId);
  sqlite.exec(`
    insert into sites(id,name) values ('site','Home'),('private','Home');
    insert into users(id,clerk_user_id) values ('author','author');
    insert into wine_vintages(id,site_id,base_name,display_name,vintage_label) values
      ('wine','site','Same','Same','Unknown'), ('other','site','Same','Same','Unknown'),
      ('hidden','private','Same','Same','Unknown');
    insert into bottles(id,site_id,wine_vintage_id) values
      ('a','site','wine'),('b','site','wine'),('c','site','other'),('x','private','hidden');
  `);
  sqlite
    .prepare("insert into site_memberships(site_id,user_id,role) values ('site',?,'viewer')")
    .run(userId);
  const { bucket, objects } = multipartBucket();
  const d1 = asD1(sqlite);
  const database = createD1Client(d1);
  const add = (id: string, bottleIds: string[], target = wine) => {
    sqlite
      .prepare(`insert into bottle_captures(id,site_id,user_id,quantity,status,imported_bottle_ids_json,created_at)
      values (?,?,'author',?,'imported',?,'2026-01-01')`)
      .run(id, target.siteId, bottleIds.length, JSON.stringify(bottleIds));
    sqlite
      .prepare(`insert into bottle_capture_runs(id,capture_id,status,extractor_version,prompt_version,schema_version,import_result_json)
      values (?,?,'imported','v1','v1','v1',?)`)
      .run(
        id,
        id,
        JSON.stringify({ kind: "imported", bottleIds, wineVintageId: target.wineVintageId }),
      );
    sqlite
      .prepare(`insert into image_assets(id,site_id,r2_key,sha256,content_type,size_bytes,uploaded_by_user_id)
      values (?,?,?,'digest','image/jpeg',12,'author')`)
      .run(id, target.siteId, id);
    sqlite
      .prepare(
        "insert into bottle_capture_images(capture_id,image_asset_id,sort_order) values (?,?,0)",
      )
      .run(id, id);
    objects.set(id, new TextEncoder().encode("full original").buffer);
  };
  const request = async (path: string, body?: string, env: Record<string, unknown> = {}) =>
    app.request(
      "http://localhost" + path,
      {
        headers: { "x-dev-user": "viewer" },
        ...(body === undefined ? {} : { method: "POST", body }),
      },
      { DB: d1, IMAGE_BUCKET: bucket, ...env },
    );
  const read = async (input: unknown) => {
    const response = await request("/label-evidence", JSON.stringify(input));
    assert.equal(response.status, 200, await response.clone().text());
    return labelEvidencePageSchema.parse(await response.json());
  };
  const previews = async () => {
    const page = await queryWineInventory({
      database,
      userId,
      input: wineInventoryQuerySchema.parse({}),
    });
    return new Map(
      page.data.flatMap((row) =>
        row.labelPreview ? [[row.wineVintageId, row.labelPreview] as const] : [],
      ),
    );
  };
  return { sqlite, add, read, request, previews, objects, database, userId };
}

await it("keeps receipt evidence on its original wine and follows the exact physical bottle after reassignment", async (context) => {
  const { add, read, previews, sqlite, request } = setup(context);
  add("first", ["a", "b"]);
  add("second", ["c"], other);
  add("private", ["x"], hidden);
  const original = await read({ ...wine, bottleId: "a" });
  assert.deepEqual(original.data, [
    {
      captureId: "first",
      wineVintageId: "wine",
      scope: "both",
      quantity: 2,
      imageCount: 1,
      createdAt: "2026-01-01",
    },
  ]);
  assert.deepEqual(
    await previews(),
    new Map([
      ["wine", { captureId: "first", imageAssetId: "first" }],
      ["other", { captureId: "second", imageAssetId: "second" }],
    ]),
  );
  sqlite.exec("update bottles set wine_vintage_id='other',status='consumed' where id='a'");
  const current = { ...other, bottleId: "a", limit: 1 };
  const first = await read(current);
  assert.equal(first.totalCount, 2);
  assert.deepEqual(first.data, [{ ...original.data[0], scope: "bottle" }]);
  assert.ok(first.nextPageToken !== null);
  const page = await read({ ...current, pageToken: first.nextPageToken });
  assert.equal(page.totalCount, 2);
  assert.equal(page.nextPageToken, null);
  assert.equal(page.data[0]?.scope, "wine");
  assert.equal(page.data[0]?.captureId, "second");
  assert.equal(
    (await request("/label-evidence", JSON.stringify({ ...other, pageToken: first.nextPageToken })))
      .status,
    400,
  );
  assert.equal((await read(wine)).data[0]?.scope, "wine");
  assert.equal((await read(other)).totalCount, 1);
  assert.equal((await previews()).has("wine"), false);
  for (const query of [
    hidden,
    { ...wine, bottleId: "a" },
    { ...wine, bottleId: "x" },
    { ...wine, bottleId: "missing" },
    { ...wine, siteId: "private" },
  ]) {
    assert.deepEqual(await read(query), { data: [], totalCount: 0, nextPageToken: null });
  }
  sqlite.exec("delete from site_memberships");
  assert.equal((await read(current)).totalCount, 0);
  assert.equal((await previews()).size, 0);
});

await it("keeps evidence for surviving bottles after deletion and uses the first image in capture order", async (context) => {
  const { add, read, previews, sqlite } = setup(context);
  add("front", ["a", "b"]);
  sqlite.exec(`
    insert into image_assets(id,site_id,r2_key,sha256,content_type,size_bytes,uploaded_by_user_id)
      values ('back','site','back','digest','image/jpeg',12,'author');
    insert into bottle_capture_images(capture_id,image_asset_id,sort_order) values ('front','back',1);
  `);
  assert.throws(() => {
    sqlite.exec("update bottle_capture_images set sort_order=0 where image_asset_id='back'");
  }, /unique constraint/iu);
  assert.deepEqual((await previews()).get("wine"), { captureId: "front", imageAssetId: "front" });
  sqlite.exec("delete from bottles where id='b'");
  const surviving = await read({ ...wine, bottleId: "a" });
  assert.equal(surviving.totalCount, 1);
  assert.equal(surviving.data[0]?.scope, "both");
  assert.equal(surviving.data[0]?.quantity, 2);
  assert.equal(surviving.data[0]?.imageCount, 2);
  assert.equal((await read({ ...wine, bottleId: "b" })).totalCount, 0);
  assert.equal((await previews()).size, 0);
  sqlite.exec("insert into bottles(id,site_id,wine_vintage_id) values ('b','private','hidden')");
  assert.equal((await read({ ...wine, bottleId: "a" })).totalCount, 0);
});

await it("pages tied captures, accepts legacy receipts, and shows no arbitrary preview among multiple labels", async (context) => {
  const { add, read, previews, sqlite } = setup(context);
  add(" a/🍇 ", ["a"]);
  add("b", ["b"]);
  sqlite.exec(
    "update bottle_capture_runs set import_result_json=json_remove(import_result_json,'$.kind')",
  );
  const first = await read({ ...wine, limit: 1 });
  assert.equal(first.totalCount, 2);
  assert.ok(first.nextPageToken !== null);
  const last = await read({ ...wine, pageToken: first.nextPageToken });
  assert.deepEqual(
    [...first.data, ...last.data].map((row) => row.captureId),
    ["b", " a/🍇 "],
  );
  assert.equal((await previews()).size, 0);
  sqlite.exec("delete from bottle_capture_images where capture_id='b'");
  assert.equal((await read(wine)).totalCount, 1);
  assert.equal((await previews()).get("wine")?.captureId, " a/🍇 ");
  add("overlap", ["a"]);
  assert.equal((await read({ ...wine, bottleId: "a" })).totalCount, 0);
  assert.equal((await previews()).size, 0);
});

await it("keeps original wine evidence when no physical bottles remain", async (context) => {
  const { add, read, previews, sqlite } = setup(context);
  add("label", ["a", "b"]);
  sqlite.exec("delete from bottles where wine_vintage_id='wine'");
  assert.equal((await read(wine)).data[0]?.scope, "wine");
  assert.equal((await read({ ...wine, bottleId: "a" })).totalCount, 0);
  assert.equal((await previews()).has("wine"), false);
});

await it("omits missing, foreign, malformed and contradictory import records", async (context) => {
  for (const mutation of [
    "update bottle_capture_runs set import_result_json='{'",
    "update bottle_captures set imported_bottle_ids_json='['",
    "update bottle_capture_runs set import_result_json=json_set(import_result_json,'$.wineVintageId','hidden')",
    "update bottle_capture_runs set import_result_json=json_set(import_result_json,'$.kind','failed')",
    "update bottle_captures set imported_bottle_ids_json='[\"b\"]'",
    "update bottle_capture_runs set import_result_json=json_set(import_result_json,'$.matchResult.wineVintageCandidate.id','other')",
    "update bottle_captures set quantity=2",
    "update bottle_capture_runs set status='needs_review'",
    "update bottle_captures set status='needs_review'",
    "delete from bottle_capture_images",
    "update image_assets set site_id='private'",
    "insert into bottle_capture_runs(id,capture_id,status,extractor_version,prompt_version,schema_version,attempt_number) values('new','label','failed','v1','v1','v1',2)",
  ]) {
    const { add, read, previews, sqlite } = setup(context);
    add("label", ["a"]);
    sqlite.exec(mutation);
    assert.equal((await read(wine)).totalCount, 0, mutation);
    assert.equal((await previews()).size, 0, mutation);
  }
  const { add, read } = setup(context);
  add("label", ["a"]);
  add("bad-bottle", ["x"], other);
  assert.equal((await read(other)).totalCount, 0);
  assert.equal((await read(wine)).totalCount, 1);
});

await it("never sends the original on a preview request and checks the site of each asset", async (context) => {
  const { add, request, sqlite, objects } = setup(context);
  add("label", ["a"]);
  add("private", ["x"], hidden);
  const get = "/bottle-captures/label/images/label";
  const post = "/bottle-capture-image";
  const params = "captureId=label&imageAssetId=label";
  assert.equal(await (await request(get + "?original=1")).text(), "full original");
  assert.equal((await request(get + "?preview=1&original=1")).status, 404);
  assert.equal((await request(post + "?preview=1", params + "&original=1")).status, 404);
  assert.equal((await request(post, params + "&preview=1")).status, 404);
  const images = {
    input: () => ({
      transform: (dimensions: unknown) => {
        assert.deepEqual(dimensions, { fit: "cover", width: 240, height: 240 });
        return {
          output: async () => ({
            image: () => new Blob(["converted"]).stream(),
            contentType: () => "image/webp",
          }),
        };
      },
    }),
  };
  assert.equal(
    await (await request(post, params + "&preview=1", { IMAGES: images })).text(),
    "converted",
  );
  sqlite.exec(
    "update image_assets set thumbnail_r2_key='thumb',thumbnail_content_type='image/webp' where id='label'",
  );
  assert.equal((await request(get + "?preview=1")).status, 404);
  objects.set("thumb", new TextEncoder().encode("stored thumb").buffer);
  assert.equal(await (await request(post, params + "&preview=1")).text(), "stored thumb");
  assert.equal(await (await request(get + "?original=1")).text(), "full original");
  sqlite.exec("update image_assets set thumbnail_r2_key='private' where id='label'");
  assert.equal((await request(get + "?preview=1")).status, 404);
  sqlite.exec("update image_assets set thumbnail_r2_key=null,site_id='private' where id='label'");
  assert.equal((await request(get + "?original=1")).status, 404);
  assert.equal((await request(post, params + "&preview=1", { IMAGES: images })).status, 404);
  const detail = await request("/bottle-captures/label");
  assert.deepEqual(
    z.object({ data: captureResourceSchema }).parse(await detail.json()).data.images,
    [],
  );
});

await it("uses only the exact physical split of an unambiguous completed import after wine reassignment", async (context) => {
  const { add, database, userId, sqlite } = setup(context);
  add("original", ["a", "b"]);
  add("unrelated", ["c"], other);
  sqlite.exec(`update bottle_capture_runs set import_result_json=json_set(import_result_json,'$.allocation',json('{"splits":[{"quantity":1,"storageLocationId":null,"reservedFor":"Sibling"},{"quantity":1,"storageLocationId":null,"needsPutAway":true}]}')) where id='original';
 update bottles set wine_vintage_id='other' where id='b'`);
  const read = async () =>
    queryBottleHistory(database, userId, { siteId: "site", bottleId: "b", limit: 10 });
  assert.deepEqual((await read()).acquisition.initial, {
    storageLocationId: null,
    positionHint: null,
    reservedFor: null,
    needsPutAway: true,
    quantity: 2,
    groupSize: 1,
    split: true,
  });
  add("duplicate", ["b"]);
  assert.equal((await read()).acquisition.initial, null);
});
