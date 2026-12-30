import type { Beverage, Bottle, Workspace } from "./cellar-intake.ts";
import { catalogueDisplay, locationNames } from "../shared/cellar-catalogue.ts";
import { windowIndex } from "../shared/cellar-tonight.ts";
import { stockSearch } from "../shared/cellar-search.ts";

export { locationNames };

type Data = Workspace["data"];
export const initialFilters = {
  query: "",
  beverageId: "",
  location: "",
  vintage: "",
  availability: "",
};
export type Filters = typeof initialFilters & { ids?: ReadonlySet<string> };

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

function visible(b: Bottle, availability: string, exact: boolean) {
  if (exact && availability === "") return true;
  if (b.status === "void") return exact && (availability === "all" || availability === "past");
  if (availability === "all") return true;
  if (availability === "past") return b.status !== "inStock";
  if (b.status !== "inStock") return false;
  if (availability === "opened") return b.opened === true;
  return availability === "" || b.reserved === (availability === "reserved");
}

export function vintage(v: Beverage | undefined): string {
  return String(v?.details?.vintage ?? "Unknown");
}

const locationPrefix = "id:";
export function locationFilter(id: string | null): string {
  return id === null ? "unplaced" : locationPrefix + id;
}
export function locationLabel(filter: string, locations: Map<string, string>): string | undefined {
  if (filter === locationFilter(null)) return "Unplaced";
  return filter.startsWith(locationPrefix)
    ? locations.get(filter.slice(locationPrefix.length))
    : undefined;
}

function stockFilter(bottles: Bottle[], filters: Filters) {
  const query = filters.query;
  const exact = query ? bottles.find((b) => b.id === query) : undefined;
  const matches = stockSearch(query);
  return (b: Bottle, beverage: Beverage | undefined, place: string) => {
    if (filters.ids && !filters.ids.has(b.id)) return false;
    if (filters.beverageId && filters.beverageId !== b.beverageId) return false;
    if (exact && b !== exact) return false;
    if (!visible(b, filters.availability, !!exact)) return false;
    if (filters.location && filters.location !== locationFilter(b.locationId)) return false;
    if (filters.vintage && filters.vintage !== vintage(beverage)) return false;
    return !!exact || matches(beverage, b, place);
  };
}

// One pass per workspace, independent of filters, expansion and draft edits.
export function stockCounts(bottles: Bottle[]): {
  total: number;
  locations: Map<string | null, number>;
  beverages: Map<string, number>;
} {
  let total = 0;
  const locations = new Map<string | null, number>();
  const beverages = new Map<string, number>();
  for (const b of bottles) {
    if (!visible(b, "", false)) continue;
    total += 1;
    locations.set(b.locationId, (locations.get(b.locationId) ?? 0) + 1);
    if (b.beverageId !== null) beverages.set(b.beverageId, (beverages.get(b.beverageId) ?? 0) + 1);
  }
  return { total, locations, beverages };
}

export function stock(
  data: Data,
  filters: Filters,
  catalogue = catalogueDisplay(data.beverages),
): {
  groups: StockGroup[];
  locations: Map<string, string>;
  count: number;
  inStock: number;
  windows: (b: Bottle) => string[];
} {
  const beverages = new Map(data.beverages.map((v) => [v.id, v]));
  const locations = locationNames(data.locations);
  const groups = new Map<string, StockGroup>();
  const index = windowIndex(data.assessments);
  const windows = (b: Bottle) => index(b).map((w) => w.label);
  const matches = stockFilter(data.bottles, filters);
  let count = 0;
  let inStock = 0;
  for (const b of data.bottles) {
    const beverage = beverages.get(b.beverageId ?? "");
    const place = locations.get(b.locationId ?? "") ?? "Unplaced";
    if (!matches(b, beverage, place)) continue;

    // Only an actual catalogue link establishes a shared identity. Null volume is its own size.
    const key = JSON.stringify([beverage?.id, beverage ? null : b.id, b.volumeMl, b.status]);
    const estimates = windows(b);
    const label = estimates.length > 1 ? null : (estimates[0] ?? "");
    const row: StockGroup = groups.get(key) ?? {
      key,
      ...(catalogue.get(b.beverageId ?? "") ?? {
        name: "Unidentified",
        maker: "",
        sortBy: "Unidentified",
      }),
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
    if (b.status === "inStock") {
      inStock += 1;
    }
  }
  return {
    locations,
    groups: [...groups.values()].toSorted(
      (a, b) => a.sortBy.localeCompare(b.sortBy) || a.name.localeCompare(b.name),
    ),
    count,
    inStock,
    windows,
  };
}
