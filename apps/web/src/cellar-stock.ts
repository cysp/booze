import {
  type Beverage,
  type Bottle,
  type Workspace,
  makerStyles,
  stockTitle,
} from "./cellar-intake.ts";
import { matchesTitle } from "./cellar-match.ts";

type Data = Workspace["data"];
export const initialFilters = { query: "", location: "", vintage: "", availability: "" };
export type Filters = typeof initialFilters;

export type StockGroup = {
  key: string;
  name: string;
  maker: string;
  sortBy: string;
  places: Map<string | null, { name: string; count: number }>;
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

// A matching location name alone cannot identify a destination.
function locationNames(locations: Data["locations"]) {
  const labels = new Map<string, string>();
  for (const [name, duplicates] of Map.groupBy(locations, (l) => l.name)) {
    for (const [i, l] of duplicates.entries()) {
      labels.set(
        l.id,
        duplicates.length === 1 && name !== "Unplaced" ? name : name + " (" + (i + 1) + ")",
      );
    }
  }
  return labels;
}

export function stock(
  data: Data,
  filters: Filters,
  styles = makerStyles(data.beverages),
): {
  groups: StockGroup[];
  locations: Map<string, string>;
  count: number;
  windows: (b: Bottle) => string[];
} {
  const beverages = new Map(data.beverages.map((v) => [v.id, v]));
  const locations = locationNames(data.locations);
  const groups = new Map<string, StockGroup>();
  const windows = windowIndex(data.assessments);
  let count = 0;
  for (const b of data.bottles) {
    const beverage = beverages.get(b.beverageId ?? "");
    const place = locations.get(b.locationId ?? "") ?? "Unplaced";
    if (!matches(b, beverage, place, filters)) continue;

    // Only an actual catalogue link establishes a shared identity. Null volume is its own size.
    const key = JSON.stringify([beverage?.id, beverage ? null : b.id, b.volumeMl, b.status]);
    const estimates = windows(b);
    const label = estimates.length > 1 ? null : (estimates[0] ?? "");
    const row: StockGroup = groups.get(key) ?? {
      key,
      ...(beverage
        ? stockTitle(beverage, styles)
        : { name: "Unidentified", maker: "", sortBy: "Unidentified" }),
      places: new Map(),
      bottles: [],
      window: label,
      reserved: 0,
      opened: 0,
    };
    if (label !== row.window) row.window = null;
    const entry = row.places.get(b.locationId) ?? { name: place, count: 0 };
    entry.count += 1;
    row.places.set(b.locationId, entry);
    row.bottles.push(b);
    if (b.reserved) row.reserved += 1;
    if (b.opened === true) row.opened += 1;
    groups.set(key, row);
    count += 1;
  }
  return {
    locations,
    groups: [...groups.values()].toSorted(
      (a, b) => a.sortBy.localeCompare(b.sortBy) || a.name.localeCompare(b.name),
    ),
    count,
    windows,
  };
}
