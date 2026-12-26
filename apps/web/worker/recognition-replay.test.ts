import assert from "node:assert/strict";
import test from "node:test";
import { replay, type Trial } from "../scripts/recognition-replay.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";

type Input = Parameters<typeof replay>[0];
type Check = Trial["cases"][number];
function records(): Input {
  return { data: { readings: [], evidence: [] }, files: [], provenance: [] };
}
// Construct synthetic saved observations separately from the key. No label
// field comes from a receipt, a confirmed identity or its catalogue title.
function save(
  input: Input,
  id: string,
  name: string,
  views: string[],
  uncertainties: string[] = [],
  earlier = false,
) {
  const captureId = "capture-" + id;
  const recordedAt = earlier ? "2026-01-01" : "2026-03-01";
  const evidenceIds = views.map((_, i) => id + "-" + i);
  for (const [i, photo] of evidenceIds.entries()) {
    input.files.push({ id: photo, sha256: photo });
    input.data.evidence.push({
      id: photo,
      recordedAt: recordedAt + "T00:00:00.000Z",
      captureId,
      bottleIds: ["unrelated"],
      sequence: 1,
      ordinal: i,
      withdrawn: false,
      removal: null,
      contentType: "image/png",
      sizeBytes: 100,
    });
  }
  const base = labelExtractionFixture();
  const result = {
    ...base,
    fields: { ...base.fields, vintage: { ...base.fields.vintage, value: null } },
    raw_text_by_image: views.map((text, i) => ({ text, image_index: i + 1, notes: [] })),
    subjects: [
      {
        name,
        uncertainties,
        regions: views.map((_, i) => ({ image_index: i + 1, x: 0, y: 0, width: 75, height: 90 })),
      },
    ],
  };
  input.data.readings.push({
    id,
    captureId,
    evidenceIds,
    model: "fixture",
    ready: true,
    current: true,
    failed: false,
    subjects: result.subjects,
    warnings: [],
    images: result.raw_text_by_image,
    lines: [],
  });
  input.provenance.push({
    id,
    recordedAt,
    readyAt: recordedAt,
    withdrawnAt: null,
    schemaVersion: "1",
    promptVersion: "1",
    extractorId: "reader",
    result,
  });
}

function entry(
  id: string,
  name: string,
  details: Trial["catalogue"][number]["beverage"]["details"] = null,
  derivedFrom: string[] = [],
) {
  return { beverage: { id, name, details }, derivedFrom };
}
function check(
  reading: string,
  acceptable: string[] | null,
  visible: string | null,
  sample: Check["sample"] = "challenge",
): Check {
  return { reading, acceptable, visible, sample, split: "development", family: reading };
}
const catalogue = [
  entry("20", "Hill Red", { vintage: 2020 }),
  entry("19", "Hill Red", { vintage: 2019 }),
  entry("malt", "Orchard Malt", { edition: "12" }),
  entry("18", "Orchard Malt", { edition: "18" }),
  entry("gin", "Port Gin"),
  entry("navy", "Port Gin", { edition: "Navy" }),
  entry("beer", "Cove Pale 0.0"),
  entry("ale", "Cove Pale 5.0"),
  entry("sake", "Kawa", { designation: "Junmai" }),
  entry("dry", "Kawa", { designation: "Dry" }),
  entry("nv", "East", { vintage: "NV" }),
  entry("copy", "East NV"),
];

await test("frozen encounters separate correct, missed, wrong and withheld offers from stock", (t) => {
  const input = records();
  save(input, "wine", "Hill Red 2020", ["Hill Red\n2020", "375 mL / lot 13"]);
  save(input, "whisky", "Orchard Malt", ["Orchard Malt"], ["age obscured"]);
  save(input, "gin", "Port Gin", ["Port Gin"]);
  save(input, "beer", "Cove Pale 0.0", ["Cove Pale 0.0"]);
  save(input, "sake", "Kawa Dry", ["Kawa Dry"]);
  save(input, "duplicate", "East NV", ["East NV"]);
  save(input, "new", "South Rum", ["South Rum"]);
  save(input, "glare", "Hill Red 2020", ["Hill Red ?"], ["glare"]);
  save(input, "uncertain", "Unknown", ["Unknown"]);
  const cases = [
    check("wine", ["20"], "Hill Red 2020", "ordinary"),
    check("whisky", ["malt"], null),
    check("gin", ["navy"], null),
    check("beer", ["beer"], "Cove Pale 0.0", "ordinary"),
    // A consistent but wrong reading has to count as a wrong named offer.
    check("sake", ["sake"], "Kawa Junmai"),
    check("duplicate", ["nv", "copy"], "East NV"),
    check("new", [], "South Rum"),
    check("glare", ["20"], null),
    check("uncertain", null, null),
  ];
  const before = structuredClone(input);
  const result = replay(input, { catalogue, earlier: [], cases });
  assert.deepEqual(
    result.map((r) => r.offer),
    [
      "correct",
      "withheld",
      "withheld",
      // No separate release fact for the decimal in the product name.
      "withheld",
      "wrong",
      "withheld",
      "withheld",
      "withheld",
      "unscored",
    ],
  );
  assert.deepEqual(
    result.map((r) => r.absent),
    [
      "withheld",
      "withheld",
      "withheld",
      "withheld",
      "wrong",
      "withheld",
      "unscored",
      "withheld",
      "unscored",
    ],
  );
  assert.equal(result[4]?.reading, "missed");
  assert.equal(result[2]?.reading, "unsupported");
  assert.deepEqual(input, before);
  for (const sample of ["ordinary", "challenge"])
    t.diagnostic(
      sample + " " + JSON.stringify(result.filter((r) => r.sample === sample).map((r) => r.offer)),
    );
});

await test("only independent earlier readings may change an offer, even with copied image bytes", () => {
  const input = records();
  save(input, "test", "Port Navy", ["Port Navy"]);
  save(input, "old", "Port Navy", ["Port Navy"], [], true);
  save(input, "copy", "Port Navy", ["Port Navy"], [], true);
  const copied = input.files.find((f) => f.id === "copy-0");
  assert.ok(copied);
  copied.sha256 = "test-0";
  const plan = {
    catalogue: [
      ...catalogue,
      entry("leak", "Port Navy", null, ["capture-test"]),
      entry("other", "Port Navy", null, ["capture-copy"]),
    ],
    cases: [check("test", ["navy"], "Port Navy")],
    earlier: [
      { reading: "test", beverageId: "gin" },
      { reading: "copy", beverageId: "gin" },
    ],
  };
  assert.equal(replay(input, plan)[0]?.withPrior, "withheld");
  plan.earlier.push({ reading: "old", beverageId: "navy" });
  const [result] = replay(input, plan);
  assert.equal(result?.offer, "withheld");
  assert.equal(result?.withPrior, "correct");
  assert.equal(result?.changed, true);
  const challenge = { ...check("copy", [], null), split: "held-out" as const };
  assert.throws(
    () => replay(input, { ...plan, cases: [...plan.cases, challenge] }),
    /Split leakage/u,
  );
  const photo = input.data.evidence[0];
  assert.ok(photo);
  photo.withdrawn = true;
  assert.equal(replay(input, plan)[0]?.excluded, "unavailable reading or original");
});

await test("extra views require distinct, configuration-matched runs and a checked front, even when uploaded last", () => {
  const input = records();
  save(input, "front", "Hill Red", ["Hill Red"], ["year hidden"]);
  save(input, "both", "Hill Red 2020", ["Hill Red 2020", "Hill Red"]);
  const front = input.files[0];
  assert.ok(front);
  front.sha256 = "both-1";
  const plan = {
    catalogue,
    earlier: [],
    cases: [
      {
        ...check("both", ["20"], "Hill Red 2020"),
        front: { reading: "front", photo: "both-1", visible: null },
      },
    ],
  };
  const [paired] = replay(input, plan);
  assert.equal(paired?.offer, "correct");
  assert.ok(paired?.front !== undefined && paired.front !== null && paired.front !== "missing");
  assert.equal(paired.front.offer, "withheld");
  const record = input.provenance[0];
  assert.ok(record);
  record.promptVersion = "different";
  assert.equal(replay(input, plan)[0]?.front, "missing");
  record.promptVersion = "1";
  front.sha256 = "wrong";
  assert.equal(replay(input, plan)[0]?.front, "missing");
  input.data.readings.shift();
  assert.equal(replay(input, plan)[0]?.front, "missing");
});

await test("matched synthetic pairs distinguish a resolved edition, a conflict and unchanged offers", () => {
  const input = records();
  const cases: Check[] = [];
  const pairs = [
    [
      "whisky",
      "malt",
      "Orchard Malt",
      "Orchard Malt 12",
      "Orchard Malt 12",
      null,
      "Orchard Malt 12",
    ],
    [
      "gin",
      "navy",
      "Port Gin Navy",
      "Port Gin Navy",
      "Port Gin Navy",
      "Port Gin Navy",
      "Port Gin Navy",
    ],
    ["beer", "beer", "Cove Pale 0.0", "Cove Pale 0.0", "Cove Pale 5.0", "Cove Pale 0.0", null],
    ["sake", "sake", "Kawa Junmai", "Kawa Dry", "Kawa Dry", "Kawa Junmai", "Kawa Junmai"],
  ] as const;
  for (const [id, target, front, all, back, visibleFront, visibleAll] of pairs) {
    const single = "front-" + id;
    save(input, single, front, [front], visibleFront === null ? ["obscured"] : []);
    save(input, id, all, [front, back], visibleAll === null ? ["conflicting strengths"] : []);
    const file = input.files.find((f) => f.id === single + "-0");
    assert.ok(file);
    file.sha256 = id + "-0";
    cases.push({
      ...check(id, [target], visibleAll),
      front: { photo: id + "-0", reading: single, visible: visibleFront },
    });
  }
  const result = replay(input, { catalogue, earlier: [], cases });
  assert.deepEqual(
    result.map((r) => [typeof r.front === "object" ? r.front?.offer : null, r.offer]),
    [
      ["withheld", "correct"],
      // The base gin has no recorded edition.
      ["withheld", "withheld"],
      // A number in a name alone is insufficient.
      ["withheld", "withheld"],
      // Junmai on the front contradicts Dry on the second view.
      ["correct", "withheld"],
    ],
  );
});

await test("exclude repeats without an independent target and ignore readings completed too late", () => {
  const input = records();
  save(input, "test", "Port Navy", ["Port Navy"]);
  save(input, "old", "Port Navy", ["Port Navy"], [], true);
  const cases = [check("test", ["navy"], "Port Navy")];
  const earlier = [{ reading: "old", beverageId: "navy" }];
  const dependent = [entry("navy", "Port Gin", { edition: "Navy" }, ["capture-test"])];
  assert.equal(
    replay(input, { cases, earlier, catalogue: dependent })[0]?.excluded,
    "no independent target",
  );
  const prior = input.provenance[1];
  assert.ok(prior);
  for (const time of [null, "2026-03-01 01:00:00", "2026-02-28T21:00:00-04:00"]) {
    prior.readyAt = time;
    assert.equal(replay(input, { cases, earlier, catalogue })[0]?.withPrior, "withheld");
  }
  prior.readyAt = "2026-02-28 23:59:59";
  assert.equal(replay(input, { cases, earlier, catalogue })[0]?.withPrior, "correct");
  save(input, "elsewhere", "Port Gin Navy", ["Port Gin Navy"]);
  assert.throws(
    () =>
      replay(input, {
        cases: [...cases, { ...check("elsewhere", ["navy"], "Port Gin Navy"), split: "held-out" }],
        earlier,
        catalogue,
      }),
    /Split leakage/u,
  );
});
