import { type Beverage, type Bottle, type Workspace, title } from "./cellar-intake.ts";
import { matchesTitle } from "./cellar-match.ts";

type Data = Workspace["data"];
export const initialFilters = { query: "", location: "", vintage: "", availability: "" };
export type Filters = typeof initialFilters;

export type StockGroup = {
  key: string;
  name: string;
  place: string;
  bottles: Bottle[];
  window: string | null;
  reserved: number;
  opened: number;
};

function windowIndex(assessments: Data["assessments"]) {
  const index = {
    beverage: new Map<string, Set<string>>(),
    bottle: new Map<string, Set<string>>(),
  };
  for (const { current, drinkingWindow, subject } of assessments) {
    if (!current || !drinkingWindow) continue;
    const { fromYear, toYear } = drinkingWindow;
    if (fromYear === null && toYear === null) continue;
    const label =
      fromYear === null
        ? "Drink by " + toYear
        : toYear === null
          ? "Drink from " + fromYear
          : fromYear === toYear
            ? "Drink in " + fromYear
            : "Drink " + fromYear + "–" + toYear;
    const windows = index[subject.type].get(subject.id) ?? new Set<string>();
    windows.add(label);
    index[subject.type].set(subject.id, windows);
  }
  return (b: Bottle) => [
    ...new Set([
      ...(index.beverage.get(b.beverageId ?? "") ?? []),
      ...(index.bottle.get(b.id) ?? []),
    ]),
  ];
}

function visible(b: Bottle, availability: string) {
  if (availability === "all") return true;
  if (availability === "past") return b.status !== "inStock";
  if (b.status !== "inStock") return false;
  return availability === "" || b.reserved === (availability === "reserved");
}

export function vintage(v: Beverage | undefined): string {
  return String(v?.details?.vintage ?? "Unknown");
}

function matches(b: Bottle, beverage: Beverage | undefined, place: string, filters: Filters) {
  if (!visible(b, filters.availability)) return false;
  if (
    filters.location &&
    filters.location !== (b.locationId === null ? "unplaced" : "id:" + b.locationId)
  )
    return false;
  if (filters.vintage && filters.vintage !== vintage(beverage)) return false;
  return matchesTitle(
    beverage,
    filters.query,
    [
      place,
      b.position,
      b.id,
      b.bottleNumber,
      b.reserved ? "reserved" : "",
      b.opened === true ? "opened" : "",
    ].join(" "),
  );
}

export function stock(
  data: Data,
  filters: Filters,
): {
  groups: StockGroup[];
  count: number;
  windows: (b: Bottle) => string[];
} {
  const beverages = new Map(data.beverages.map((v) => [v.id, v]));
  const locations = new Map(data.locations.map((l) => [l.id, l.name]));
  const groups = new Map<string, StockGroup>();
  const windows = windowIndex(data.assessments);
  let count = 0;
  for (const b of data.bottles) {
    const beverage = beverages.get(b.beverageId ?? "");
    const place = locations.get(b.locationId ?? "") ?? "Unplaced";
    if (!matches(b, beverage, place, filters)) continue;

    // Only an actual catalogue link establishes a shared identity. Null volume is its own size.
    const key = JSON.stringify([
      beverage?.id,
      beverage ? null : b.id,
      b.volumeMl,
      b.locationId,
      b.status,
    ]);
    const estimates = windows(b);
    const label = estimates.length > 1 ? null : (estimates[0] ?? "");
    const row: StockGroup = groups.get(key) ?? {
      key,
      name: beverage ? title(beverage) : "Unidentified",
      place,
      bottles: [],
      window: label,
      reserved: 0,
      opened: 0,
    };
    if (label !== row.window) row.window = null;
    row.bottles.push(b);
    if (b.reserved) row.reserved += 1;
    if (b.opened === true) row.opened += 1;
    groups.set(key, row);
    count += 1;
  }
  return {
    groups: [...groups.values()].toSorted(
      (a, b) => a.name.localeCompare(b.name) || a.place.localeCompare(b.place),
    ),
    count,
    windows,
  };
}
