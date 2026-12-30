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
      ["conflict", "Windows disagree", 1, "Last bottle"],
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
