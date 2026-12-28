import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  cellarBottles,
  cellarLocations,
  cellarEvidence,
  cellarOperations,
  createD1Client,
} from "@chikachow/booze-db";
import { inPersonalCellar, cellarPermissionGuard, requirePersonalCellar } from "./api/auth.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";

function storage(t: TestContext) {
  const db = migratedDatabase();
  t.after(() => {
    db.close();
  });
  db.exec(`
    INSERT INTO users(id,clerk_user_id) VALUES ('u','Alice'),('v','Bob');
    INSERT INTO sites(id,name) VALUES ('a','Home'),('b','Home');
    INSERT INTO site_memberships(site_id,user_id,role) VALUES ('a','u','owner'),('b','v','owner');
    INSERT INTO cellar_locations(site_id,id,name) VALUES ('a','rack','Rack'),('b','else','Rack');
    INSERT INTO cellar_beverages(site_id,id,name) VALUES ('a','wine','Wine'),('b','beer','Beer');
    INSERT INTO cellar_bottles(site_id,id) VALUES ('a','one'),('b','two');
    INSERT INTO cellar_evidence(site_id,id,source) VALUES ('b','photo','Label');
    INSERT INTO cellar_annotations(site_id,id,kind,author,body_json) VALUES ('a','note','note','Alice','{}');
  `);
  return db;
}

await test("ordinary inserts allocate independent IDs and leave unknown facts unset", async (t) => {
  const db = storage(t);
  const database = createD1Client(asD1(db));
  const stock = await database
    .insert(cellarBottles)
    .values([{ siteId: "a" }, { siteId: "a" }])
    .returning();
  assert.equal(new Set(stock.map((row) => row.id)).size, 2);
  for (const row of stock) {
    assert.match(row.id, /^[0-9a-f-]{36}$/u);
    assert.deepEqual(row, {
      id: row.id,
      siteId: "a",
      beverageId: null,
      locationId: null,
      position: null,
      volumeMl: null,
      bottleNumber: null,
      reservedFor: null,
      detailsJson: null,
      purchaseJson: null,
      removalJson: null,
      status: "inStock",
    });
  }
});

await test("scope and target type are enforced even for direct SQL", (t) => {
  const db = storage(t);
  for (const statement of [
    "UPDATE cellar_bottles SET location_id='else' WHERE site_id='a'",
    "UPDATE cellar_bottles SET beverage_id='beer' WHERE site_id='a'",
    "UPDATE cellar_bottles SET beverage_id='rack' WHERE site_id='a'",
    "UPDATE cellar_annotations SET evidence_id='photo'",
    "INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id) VALUES ('a','note',0,'two')",
    "INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id) VALUES ('b','note',0,'two')",
  ])
    assert.throws(() => {
      db.exec(statement);
    }, /FOREIGN KEY constraint failed/u);
  db.exec(`
   UPDATE cellar_bottles SET location_id='rack',beverage_id='wine',volume_ml=375 WHERE site_id='a';
   INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id) VALUES ('a','note',0,'one');
   INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,location_id) VALUES ('a','note',1,'rack');
 `);
  for (const statement of [
    "UPDATE cellar_bottles SET status='consumed' WHERE id='one'",
    "UPDATE cellar_bottles SET volume_ml=-1",
    "UPDATE cellar_annotation_targets SET beverage_id='wine'",
    "UPDATE cellar_annotations SET body_json='[]'",
  ])
    assert.throws(() => {
      db.exec(statement);
    }, /CHECK constraint failed/u);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

await test("one scoped settlement wins for a changed or unchanged request", (t) => {
  const db = storage(t);
  const settle = db.prepare(`INSERT INTO cellar_operations
  (site_id,user_id,id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json)
  VALUES(?,?,?,'mcp',?,'input',?,?,?)`);
  const effects = '[{"type":"bottle","id":"one","before":null,"after":{}}]';
  settle.run("a", "u", "receipt", "empty", 0, null, null);
  settle.run("a", "u", "op", "changed", 0, 1, effects);
  settle.run("b", "v", "op", "changed", 0, 1, effects);
  settle.run("a", "u", "again", "second-empty", 1, null, null);
  assert.throws(
    () => settle.run("a", "u", "x", "empty", 1, 2, effects),
    /UNIQUE constraint failed: .*request_fingerprint/u,
  );
  assert.throws(
    () => settle.run("a", "u", "x", "changed", 1, null, null),
    /UNIQUE constraint failed: .*request_fingerprint/u,
  );
  assert.throws(
    () => settle.run("a", "u", "x", "race", 0, 1, effects),
    /UNIQUE constraint failed: .*revision/u,
  );
  for (const [revision, body] of [
    [null, effects],
    [2, null],
    [2, "[]"],
    [3, effects],
  ] as const) {
    assert.throws(
      () => settle.run("a", "u", "x", "bad", 1, revision, body),
      /CHECK constraint failed/u,
    );
  }
  assert.equal(
    db
      .prepare("SELECT count(revision) AS changes FROM cellar_operations WHERE site_id='a'")
      .get()?.["changes"],
    1,
  );
});

await test("a changed identity aborts the batch even after a successful access check", async (t) => {
  const db = storage(t);
  const database = createD1Client(asD1(db));
  const scope = await requirePersonalCellar(database, "Alice", {
    CELLAR_SITE_ID: "a",
    CELLAR_OWNER_SUBJECT: "Alice",
  });
  const guard = cellarPermissionGuard(database, scope);
  db.exec("UPDATE users SET clerk_user_id='reassigned' WHERE id='u'");
  await assert.rejects(
    database.batch([
      database.insert(cellarLocations).values({ siteId: "a", name: "Fridge" }),
      guard,
    ]),
    /NOT NULL constraint failed: site_memberships.role/u,
  );
  assert.equal(
    db.prepare("SELECT name FROM cellar_locations WHERE name='Fridge'").get(),
    undefined,
  );
});

await test("the shared scope covers private evidence and empty retry receipts, including after revocation", async (t) => {
  const db = storage(t);
  db.exec(`
    INSERT INTO cellar_evidence(site_id,id,source) VALUES ('a','photo','Mine');
    INSERT INTO cellar_operations(site_id,user_id,id,client,request_fingerprint,input_fingerprint,base_revision)
      VALUES ('a','u','empty','http','same','mine',0),('b','v','empty','http','same','other',0);
  `);
  const database = createD1Client(asD1(db));
  const scope = await requirePersonalCellar(database, "Alice", {
    CELLAR_SITE_ID: "a",
    CELLAR_OWNER_SUBJECT: "Alice",
  });
  const read = async () =>
    database.batch([
      database
        .select({ source: cellarEvidence.source })
        .from(cellarEvidence)
        .where(inPersonalCellar(scope, cellarEvidence.siteId)),
      database
        .select({ input: cellarOperations.inputFingerprint })
        .from(cellarOperations)
        .where(inPersonalCellar(scope, cellarOperations.siteId)),
    ]);
  assert.deepEqual(await read(), [[{ source: "Mine" }], [{ input: "mine" }]]);
  db.exec("DELETE FROM site_memberships WHERE site_id='a'");
  assert.deepEqual(await read(), [[], []]);
});

await test("upload order and capture claims are unique per cellar while manual entries remain independent", (t) => {
  const db = storage(t);
  const media = db.prepare(
    "INSERT INTO cellar_evidence(site_id,id,source,capture_id,request_fingerprint,ordinal) VALUES (?,?, 'photo','capture','retry',?)",
  );
  media.run("a", "front", 0);
  media.run("a", "back", 1);
  media.run("b", "other", 0);
  assert.throws(() => media.run("a", "again", 0), /UNIQUE constraint failed: cellar_evidence/u);
  const claim = db.prepare(
    "INSERT INTO cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json,capture_id) VALUES (?,?,'u','http',?,'facts',?,?, '[{}]',?)",
  );
  claim.run("a", "op", "first", 0, 1, "capture");
  assert.throws(
    () => claim.run("a", "race", "other", 1, 2, "capture"),
    /UNIQUE constraint failed: cellar_operations.site_id, cellar_operations.capture_id/u,
  );
  claim.run("a", "manual", "direct", 1, 2, null);
  claim.run("a", "new", "more", 2, 3, null);
});
