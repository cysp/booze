import { expect, test } from "vitest";
import type { Bottle, Workspace } from "./cellar-intake.ts";
import { initialFilters, stock } from "./cellar-stock.ts";

function bottle(id: string, fields: Partial<Bottle> = {}): Bottle {
  return {
    id,
    beverageId: "release",
    volumeMl: 750,
    locationId: "rack",
    position: null,
    bottleNumber: null,
    status: "inStock",
    reserved: false,
    eligibleForAllocation: false,
    ...fields,
  };
}
const data: Workspace["data"] = {
  beverages: [
    { id: "release", name: "Red", details: { vintage: 2021 }, bottleIds: [] },
    { id: "lookalike", name: "Red", details: { vintage: 2021 }, bottleIds: [] },
    { id: "sparkling", name: "Fizz", details: { vintage: "NV" }, bottleIds: [] },
  ],
  bottles: [
    bottle("one", { opened: true, reserved: true }),
    bottle("two", { position: "Front" }),
    bottle("three", { volumeMl: null }),
    bottle("four", { volumeMl: null }),
    bottle("five", { beverageId: "lookalike" }),
    bottle("six", { locationId: "other" }),
    bottle("seven", { beverageId: null }),
    bottle("eight", { beverageId: null }),
    bottle("nine", { status: "consumed" }),
    bottle("ten", { status: "removed" }),
    bottle("eleven", { status: "void" }),
    bottle("twelve", { beverageId: "sparkling", locationId: null }),
  ],
  locations: [
    { id: "rack", name: "Top" },
    { id: "other", name: "Top" },
  ],
  readings: [],
  evidence: [],
  annotations: [],
  assessments: [],
};
test("groups by catalogue ID, size, location ID and status, keeping unidentified bottles individual", () => {
  const { groups, count } = stock(data, { ...initialFilters, availability: "all" });
  expect(count).toBe(12);
  expect(groups.map((row) => row.bottles.map((b) => b.id))).toEqual([
    ["twelve"],
    ["one", "two"],
    ["three", "four"],
    ["five"],
    ["six"],
    ["nine"],
    ["ten"],
    ["eleven"],
    ["seven"],
    ["eight"],
  ]);
  expect(groups.find((group) => group.bottles[0]?.id === "one")).toMatchObject({
    opened: 1,
    reserved: 1,
  });
});
const ids = (patch: Partial<typeof initialFilters>) =>
  stock(data, { ...initialFilters, ...patch }).groups.flatMap((row) =>
    row.bottles.map((b) => b.id),
  );
test("filters physical bottles before counting, separating unknown vintage from NV and excluding past bottles from unreserved stock", () => {
  expect(ids({ location: "id:rack", vintage: "2021", availability: "unreserved" })).toEqual([
    "two",
    "three",
    "four",
    "five",
  ]);
  expect(ids({ availability: "reserved" })).toEqual(["one"]);
  expect(ids({ availability: "past" })).toEqual(["nine", "ten", "eleven"]);
  expect(ids({ vintage: "Unknown" })).toEqual(["seven", "eight"]);
  expect(ids({ vintage: "NV", location: "unplaced" })).toEqual(["twelve"]);
  expect(ids({ query: "Front" })).toEqual(["two"]);
});
test("only current estimates for the right subject can describe a group", () => {
  const assessments: Workspace["data"]["assessments"] = [
    {
      id: "a",
      current: true,
      subject: { type: "beverage", id: "release" },
      drinkingWindow: { fromYear: null, toYear: 2030 },
    },
    {
      id: "b",
      current: true,
      subject: { type: "bottle", id: "one" },
      drinkingWindow: { fromYear: 2028, toYear: null },
    },
    {
      id: "c",
      current: false,
      subject: { type: "bottle", id: "one" },
      drinkingWindow: { fromYear: 2022, toYear: 2024 },
    },
    {
      id: "d",
      current: true,
      subject: { type: "beverage", id: "one" },
      drinkingWindow: { fromYear: 2022, toYear: 2023 },
    },
  ];
  const { groups, windows } = stock({ ...data, assessments }, initialFilters);
  expect(groups.find((g) => g.bottles[0]?.id === "one")?.window).toBeNull();
  expect(windows(bottle("one"))).toEqual(["Drink by 2030", "Drink from 2028"]);
  expect(windows(bottle("two"))).toEqual(["Drink by 2030"]);
});
