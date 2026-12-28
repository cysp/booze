import { expect, test } from "vitest";
import { makerStyles, title } from "../shared/cellar-catalogue.ts";
import type { Beverage, Bottle, Workspace } from "./cellar-intake.ts";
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
    { id: "release", name: "Red", details: { vintage: 2021 } },
    { id: "lookalike", name: "Red", details: { vintage: 2021 } },
    { id: "sparkling", name: "Fizz", details: { vintage: "NV" } },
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
  expect(count).toBe(11);
  expect(groups.map((row) => row.bottles.map((b) => b.id))).toEqual([
    ["twelve"],
    ["one", "two", "six"],
    ["three", "four"],
    ["five"],
    ["nine"],
    ["ten"],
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
  expect(ids({ availability: "past" })).toEqual(["nine", "ten"]);
  expect(ids({ vintage: "Unknown" })).toEqual(["seven", "eight"]);
  expect(ids({ vintage: "NV", location: "unplaced" })).toEqual(["twelve"]);
  expect(ids({ query: "eleven" })).toEqual(["eleven"]);
  expect(ids({ availability: "all", query: "ele" })).toEqual([]);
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
    { id: "a", name: "Ale", details: { brand: "Second Estate" } },
    {
      id: "b",
      name: "Reserve",
      details: { brand: "West", parties: [producer], vintage: 2022 },
    },
    {
      id: "c",
      name: "Reserve 2020",
      details: { parties: [producer], vintage: 2020 },
    },
    { id: "d", name: "Blanc", details: { parties: [producer], vintage: "NV" } },
    { id: "e", name: "Port", details: null },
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

test("finds terms in any order on one bottle, restricting years to releases and IDs to exact lookup", () => {
  const beverages: Beverage[] = [
    {
      id: "release",
      name: "Rosé",
      details: {
        brand: "L'Étoile",
        origin: "Rhône",
        composition: [{ variety: "Pinot Noir" }],
        vintage: 2021,
      },
    },
    { id: "other", name: "Pinot Noir 2020", details: null },
  ];
  const bottles = [
    bottle("bottle_951", { locationId: "bar", position: "Front", details: { lot: "ABC" } }),
    bottle("bottle_952", { locationId: "rack", position: "Rear", reserved: true }),
    bottle("bottle_953", {
      locationId: "bar",
      beverageId: "other",
      bottleNumber: "2021",
      position: "2021",
      opened: true,
    }),
  ];
  const locations = [
    { id: "bar", name: "Bar" },
    { id: "rack", name: "Rack" },
  ];
  const search = (query: string) =>
    stock({ ...data, beverages, bottles, locations }, { ...initialFilters, query }).groups.flatMap(
      (g) => g.bottles.map((b) => b.id),
    );
  expect(search("pinot bar")).toEqual(["bottle_951", "bottle_953"]);
  expect(search("  BAR 2021 piNot ")).toEqual(["bottle_951"]);
  expect(search("rhone Rose\u0301 ETOILE front")).toEqual(["bottle_951"]);
  expect(search("rose abc")).toEqual(["bottle_951"]);
  expect(search("pinot 2020")).toEqual(["bottle_953"]);
  expect(search("bar rear")).toEqual([]);
  expect(search("bottle_95")).toEqual([]);
  expect(search("bottle_952")).toEqual(["bottle_952"]);
});

test("generated location suffixes cannot impersonate an existing location name", () => {
  const locations = [
    ...data.locations,
    { id: "numbered", name: "Top (1)" },
    { id: "literal", name: "Unplaced" },
  ];
  const labels = stock({ ...data, locations }, initialFilters).locations;
  expect(labels.get("numbered")).toBe("Top (1)");
  expect(new Set([...labels.values(), "Unplaced"]).size).toBe(locations.length + 1);
});

test("literal status words match release names independently of the physical availability filter", () => {
  const beverages = [
    {
      id: "release",
      name: "Reserved Unreserved Opened Rosé",
      details: { vintage: 2021 },
    },
  ];
  const bottles = [
    bottle("small", { volumeMl: 500, reserved: true }),
    bottle("large", { volumeMl: 1500, opened: true }),
  ];
  const search = (query: string) =>
    stock({ ...data, beverages, bottles }, { ...initialFilters, query }).groups.flatMap((g) =>
      g.bottles.map((b) => b.id),
    );
  expect(search("1500 mL rose")).toEqual(["large"]);
  expect(search("500ml")).toEqual(["small"]);
  expect(search("1500")).toEqual([]);
  for (const query of ["reserved", "unreserved", "opened 2021"])
    expect(search(query).toSorted()).toEqual(["large", "small"]);
  for (const [availability, id] of [
    ["opened", "large"],
    ["unreserved", "large"],
    ["reserved", "small"],
  ] as const) {
    const selected = stock(
      { ...data, beverages, bottles },
      { ...initialFilters, query: "reserved opened", availability },
    );
    expect(selected.groups.flatMap((g) => g.bottles.map((b) => b.id))).toEqual([id]);
  }
});

test("finds producers and composition independently, with explicit numbers distinct from vintages", () => {
  const beverages: Beverage[] = [
    {
      id: "release",
      name: "Bianco",
      details: {
        parties: [{ role: "producer", name: "Cascina" }],
        vintage: 2021,
        identifiers: [
          { scheme: "sku", scope: "release", value: "FARM-RED" },
          { scheme: "sku", scope: "product", value: "4321" },
        ],
      },
    },
    { id: "grape", name: "White", details: { composition: [{ variety: "Arneis" }] } },
    { id: "unknown", name: "Unknown", details: null },
  ];
  const bottles = [
    bottle("one", {
      bottleNumber: "No 17",
      details: { identifiers: [{ scheme: "serial", scope: "instance", value: "SERIAL-A" }] },
    }),
    bottle("two", { beverageId: "grape", bottleNumber: "17" }),
    bottle("three", { beverageId: "unknown", bottleNumber: "#17" }),
    bottle("four", { beverageId: null, bottleNumber: "2021" }),
    bottle("five", {
      beverageId: null,
      details: {
        identifiers: [
          { scheme: "serial", scope: "instance", value: "1983" },
          { scheme: "serial", scope: "instance", value: "#42" },
        ],
      },
    }),
  ];
  function search(query: string) {
    return stock({ ...data, beverages, bottles }, { ...initialFilters, query })
      .groups.flatMap((group) => group.bottles.map((b) => b.id))
      .toSorted();
  }
  expect(search("Cascina")).toEqual(["one"]);
  expect(search("arneis")).toEqual(["two"]);
  expect(search("2021")).toEqual(["one"]);
  expect(search("#2021")).toEqual(["four"]);
  expect(search("4321")).toEqual(["one"]);
  expect(search("1983")).toEqual(["five"]);
  expect(search("#1983")).toEqual(["five"]);
  expect(search("No. 42")).toEqual(["five"]);
  expect(search("serial-a FARM-RED")).toEqual(["one"]);
  for (const mark of ["17", "#17", "No. 17", "No 17"])
    expect(search(mark)).toEqual(["one", "three", "two"]);
});
