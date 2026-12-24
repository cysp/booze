import { expect, test } from "vitest";
import { makerStyles, title, type Beverage, type Bottle, type Workspace } from "./cellar-intake.ts";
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
test("groups across locations by catalogue ID, size and status, keeping unidentified bottles individual", () => {
  const { groups, count } = stock(data, { ...initialFilters, availability: "all" });
  expect(count).toBe(12);
  expect(groups.map((row) => row.bottles.map((b) => b.id))).toEqual([
    ["twelve"],
    ["one", "two", "six"],
    ["three", "four"],
    ["five"],
    ["nine"],
    ["ten"],
    ["eleven"],
    ["seven"],
    ["eight"],
  ]);
  expect(groups.find((group) => group.bottles[0]?.id === "one")).toMatchObject({
    places: new Map([
      ["rack", { name: "Top (1)", count: 2 }],
      ["other", { name: "Top (2)", count: 1 }],
    ]),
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

const wine = (brand: string): Beverage => ({
  id: brand,
  name: "White",
  bottleIds: [],
  details: { brand },
});
test("uses catalogue spelling for display without rewriting source labels", () => {
  const upper = wine("RIDGE ESTATE");
  const mixed = wine("Ridge Estate");
  const cellar = [
    upper,
    mixed,
    wine("cedar hill"),
    wine("ABC WINES"),
    wine("VINT"),
    wine("d'Arenberg"),
    wine("J. A. Wines"),
  ];
  for (const entries of [cellar, cellar.toReversed()]) {
    const styles = makerStyles(entries);
    expect(cellar.map((v) => title(v, styles))).toEqual([
      "Ridge Estate · White",
      "Ridge Estate · White",
      "Cedar Hill · White",
      "ABC Wines · White",
      "VINT · White",
      "d'Arenberg · White",
      "J. A. Wines · White",
    ]);
    expect(title(upper)).toBe("RIDGE ESTATE · White");
  }
});

test("orders by producer then release, retaining a vintage just once", () => {
  const producer = { role: "producer", name: "First Estate" };
  const beverages: Beverage[] = [
    { id: "a", name: "Ale", details: { brand: "Second Estate" }, bottleIds: [] },
    {
      id: "b",
      name: "Reserve",
      details: { brand: "West", parties: [producer], vintage: 2022 },
      bottleIds: [],
    },
    {
      id: "c",
      name: "Reserve 2020",
      details: { parties: [producer], vintage: 2020 },
      bottleIds: [],
    },
    { id: "d", name: "Blanc", details: { parties: [producer], vintage: "NV" }, bottleIds: [] },
    { id: "e", name: "Port", details: null, bottleIds: [] },
  ];
  const bottles = beverages.map(({ id }) => bottle(id, { beverageId: id }));
  const { groups } = stock({ ...data, beverages, bottles }, initialFilters);
  expect(groups.map((g) => g.name.replaceAll("\u00A0", " "))).toEqual([
    "Blanc NV",
    "Reserve 2020",
    "Reserve 2022",
    "Port",
    "Ale",
  ]);
});
