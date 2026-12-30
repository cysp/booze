import assert from "node:assert/strict";
import test from "node:test";
import { cellarYear, tonight } from "../shared/cellar-tonight.ts";
import type { CellarData } from "../shared/cellar.ts";
import { bottleUrl, linkedBottles } from "../shared/bottle-link.ts";

type Bottle = CellarData["bottles"][number];

function bottle(id: string, fields: Partial<Bottle> = {}): Bottle {
  return {
    id,
    beverageId: id,
    locationId: null,
    position: null,
    bottleNumber: null,
    volumeMl: 750,
    opened: false,
    status: "inStock",
    reserved: false,
    eligibleForAllocation: false,
    ...fields,
  };
}
function windowFor(
  id: string,
  fromYear: number | null,
  toYear: number | null,
  type: "beverage" | "bottle" = "beverage",
) {
  return {
    id: [id, type, fromYear, toYear].join("-"),
    current: true,
    subject: { type, id },
    drinkingWindow: { fromYear, toYear },
  };
}

await test("Tonight ranks physical bottles before choosing distinct releases, across sizes and locations", () => {
  const stock = {
    locations: [{ id: "rack", name: "Rack" }],
    beverages: ["open", "now", "next", "later", "past", "unknown", "conflict", "reserved"].map(
      (id, i) => ({
        id,
        name: "Red",
        details: { vintage: 2000 + i },
      }),
    ),
    bottles: [
      bottle("open"),
      bottle("marked", {
        beverageId: "open",
        opened: true,
        volumeMl: 375,
        locationId: "rack",
        position: "Back",
      }),
      bottle("now"),
      bottle("held", { beverageId: "now", reserved: true, locationId: "rack" }),
      bottle("gone", { beverageId: "next", status: "consumed" }),
      bottle("next"),
      bottle("later", { opened: true }),
      bottle("past"),
      bottle("unknown"),
      bottle("conflict"),
      bottle("reserved", { reserved: true, opened: true }),
      bottle("unidentified", { beverageId: null }),
    ],
    assessments: [
      windowFor("now", 2025, 2026),
      windowFor("now", 2025, 2026, "bottle"),
      windowFor("next", null, 2027),
      windowFor("later", 2027, null),
      windowFor("past", null, 2024),
      { ...windowFor("unknown", null, 2026), current: false },
      windowFor("conflict", null, 2026),
      windowFor("conflict", null, 2029, "bottle"),
    ],
  };
  const choices = tonight(stock, 2026);
  assert.deepEqual(
    choices.map((c) => [c.bottleId, c.window, c.available, c.last]),
    [
      ["marked", "No recorded window", 2, null],
      ["now", "Window ends this year", 1, "Last available"],
      ["next", "Window ends in 2027", 1, "Last bottle"],
      ["unknown", "No recorded window", 1, "Last bottle"],
      ["conflict", "Windows disagree · End years 2026–2029", 1, "Last bottle"],
      ["past", "Window ended in 2024", 1, "Last bottle"],
    ],
  );
  assert.partialDeepStrictEqual(choices[0], {
    title: "Red · 2000",
    location: "Rack",
    position: "Back",
    volumeMl: 375,
    opened: true,
  });
  assert.deepEqual(tonight({ ...stock, bottles: stock.bottles.toReversed() }, 2026), choices);
  assert.deepEqual(
    tonight(stock, 2026, true).map((c) => c.bottleId),
    ["marked", "now"],
  );
});

await test("use the cellar year, prefer an earlier bottle window, and respect every future start", () => {
  const stock = {
    locations: [],
    beverages: [{ id: "wine", name: "Wine", details: null }],
    bottles: ["a", "b", "c"].map((id) => bottle(id, { beverageId: "wine" })),
    assessments: [
      windowFor("a", null, 2028, "bottle"),
      windowFor("b", 2027, 2027, "bottle"),
      windowFor("c", null, 2029, "bottle"),
    ],
  };
  const before = cellarYear(new Date("2026-12-31T12:59:59Z"));
  const after = cellarYear(new Date("2026-12-31T13:00:00Z"));
  assert.equal(before, 2026);
  assert.equal(after, 2027);
  assert.equal(tonight(stock, before)[0]?.bottleId, "a");
  assert.equal(tonight(stock, after)[0]?.bottleId, "b");
  stock.assessments.push(windowFor("wine", 2028, null));
  assert.deepEqual(tonight(stock, after), []);
});

await test("Tonight keeps agreed deadlines, partial evidence and expired estimates distinct", () => {
  const ids = [
    "shared",
    "partial",
    "unknown",
    "passed",
    "future",
    "conflict",
    "starts",
    "incompatible",
    "contradiction",
    "mixed",
  ];
  const stock = {
    beverages: ids.map((id) => ({ id, name: id, details: null })),
    locations: [],
    bottles: ids.map((id) => bottle(id)),
    assessments: [
      windowFor("shared", 2019, 2026),
      windowFor("shared", null, 2026, "bottle"),
      windowFor("partial", 2022, null, "bottle"),
      windowFor("partial", null, 2027),
      windowFor("passed", null, 2018),
      windowFor("passed", null, 2019, "bottle"),
      windowFor("conflict", null, 2025),
      windowFor("conflict", null, 2028),
      windowFor("future", 2027, null),
      windowFor("future", null, 2026),
      windowFor("starts", 2021, 2029),
      windowFor("starts", 2023, 2029),
      windowFor("incompatible", null, 2020),
      windowFor("incompatible", 2025, null),
      windowFor("contradiction", null, 2018),
      windowFor("contradiction", null, 2019),
      windowFor("contradiction", 2025, null),
      windowFor("mixed", null, 2018),
      windowFor("mixed", null, 2019),
      windowFor("mixed", 2015, null),
    ],
  };
  const picks = tonight(stock, 2026);
  assert.deepEqual(
    picks.map((c) => [c.bottleId, c.window]),
    [
      ["shared", "Window ends this year"],
      ["partial", "Window ends in 2027"],
      ["starts", "Window ends in 2029 · Start years differ"],
      ["unknown", "No recorded window"],
      ["conflict", "Windows disagree · End years 2025–2028"],
      ["contradiction", "Windows disagree · Start in 2025 after end years 2018–2019"],
      ["incompatible", "Windows disagree · Start in 2025 after last end in 2020"],
      ["mixed", "Windows disagree · Recorded end years 2018–2019 have passed"],
      ["passed", "Windows disagree · All ended in 2018–2019"],
    ],
  );
  assert.deepEqual(tonight({ ...stock, assessments: stock.assessments.toReversed() }, 2026), picks);
});

await test("physical markings include distinct lots and instances, excluding trade items", () => {
  for (const lot of [undefined, "A3"]) {
    const stock = {
      beverages: [{ id: "wine", name: "Arneis", details: null }],
      bottles: [
        bottle("wine", {
          details: {
            lot,
            identifiers: [
              { scheme: "batch", scope: "lot", value: "A3" },
              { scheme: "GTIN", scope: "tradeItem", value: "common" },
              { scheme: "serial", scope: "instance", value: "X-17" },
            ],
          },
        }),
      ],
      assessments: [],
      locations: [],
    };
    assert.equal(tonight(stock, 2026)[0]?.markings, "Lot A3 · X-17");
  }
});

await test("links preserve opaque IDs and reject duplicates, truncation, mixed intents and overflows", () => {
  const origin = "https://booze.example";
  const ids = [" 棚/ +&,?[]# ", "a,b)", "%20"];
  const url = bottleUrl(origin, ids);
  assert.ok(url !== null);
  assert.deepEqual(linkedBottles(new URL(url)), ids);
  assert.equal(linkedBottles(new URL(url.slice(0, -3))), null);
  assert.equal(linkedBottles(new URL(url + "&bottles=[]")), null);
  assert.equal(linkedBottles(new URL(url + "&captureId=x")), null);
  assert.equal(linkedBottles(new URL(origin)), undefined);
  // Only the canonical selection must travel through the handoff, even
  // when a client re-encodes the URL or appends its own query parameters.
  const expanded = new URL(origin + "/?bottles=%5B%22" + "%61".repeat(700) + "%22%5D");
  assert.ok(expanded.href.length > 1800);
  assert.deepEqual(linkedBottles(expanded), ["a".repeat(700)]);
  for (const invalid of [
    [],
    [""],
    ["a", "a"],
    ["x".repeat(1800)],
    Array.from({ length: 33 }, (_, i) => String(i)),
  ]) {
    assert.equal(bottleUrl(origin, invalid), null);
    const direct = new URL(origin);
    direct.searchParams.set("bottles", JSON.stringify(invalid));
    assert.equal(linkedBottles(direct), null);
  }
});
