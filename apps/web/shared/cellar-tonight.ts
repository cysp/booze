import type { CellarData } from "./cellar.ts";
import { catalogueDisplay, locationNames } from "./cellar-catalogue.ts";

type Stock = Pick<CellarData, "bottles" | "beverages" | "locations" | "assessments">;
type Bottle = Stock["bottles"][number];
type Window = { fromYear: number | null; toYear: number | null; label: string };

export function windowIndex(assessments: Stock["assessments"]): (b: Bottle) => Window[] {
  const index = {
    beverage: new Map<string, Map<string, Window>>(),
    bottle: new Map<string, Map<string, Window>>(),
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
    const windows = index[subject.type].get(subject.id) ?? new Map<string, Window>();
    windows.set(label, { fromYear, toYear, label });
    index[subject.type].set(subject.id, windows);
  }
  return (b) => [
    ...new Map([
      ...(index.beverage.get(b.beverageId ?? "") ?? []),
      ...(index.bottle.get(b.id) ?? []),
    ]).values(),
  ];
}

// Use the cellar's calendar on both sides of a New Year handoff.
export function cellarYear(date: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", year: "numeric" }).format(
      date,
    ),
  );
}

function assess(windows: Window[], year: number) {
  if (windows.some((w) => w.fromYear !== null && w.fromYear > year)) return null;
  const [window] = windows;
  if (!window) return { rank: 2, end: 0, window: "No recorded window" };
  if (windows.length > 1) return { rank: 3, end: 0, window: "Windows disagree" };
  const end = window.toYear;
  if (end === null) return { rank: 1, end: 0, window: window.label };
  if (end < year) return { rank: 4, end: -end, window: "Window ended in " + end };
  return { rank: 0, end, window: end === year ? "Window ends this year" : "Window ends in " + end };
}

export type Choice = {
  beverageId: string;
  bottleId: string;
  title: string;
  volumeMl: number | null;
  location: string;
  position: string | null;
  opened: boolean;
  window: string;
  available: number;
  last: "Last bottle" | "Last available" | null;
};

function compare(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1;
}

export function tonight(
  stock: Stock,
  year: number,
  saveLastBottles = false,
  catalogue = catalogueDisplay(stock.beverages),
): Choice[] {
  const windows = windowIndex(stock.assessments);
  const locations = locationNames(stock.locations);
  const counts = new Map<string, { total: number; available: number }>();
  const candidates = [];
  for (const b of stock.bottles) {
    const id = b.beverageId;
    if (b.status !== "inStock" || id === null) continue;
    const beverage = catalogue.get(id);
    if (!beverage) continue;
    const count = counts.get(id) ?? { total: 0, available: 0 };
    counts.set(id, count);
    count.total += 1;
    if (b.reserved) continue;
    count.available += 1;
    const assessment = assess(windows(b), year);
    if (assessment) candidates.push({ bottle: b, id, title: beverage.title, count, ...assessment });
  }

  // Compare physical bottles first so a bottle-specific window or opening
  // selects the right example. Tie-break independently of SQL and locale.
  const choices = new Map<string, Choice>();
  for (const { bottle, id, title, count, window } of candidates.toSorted(
    (a, b) =>
      Number(b.bottle.opened === true) - Number(a.bottle.opened === true) ||
      a.rank - b.rank ||
      a.end - b.end ||
      b.count.available - a.count.available ||
      compare(a.title, b.title) ||
      compare(a.bottle.id, b.bottle.id),
  )) {
    if (choices.has(id) || (saveLastBottles && count.total === 1)) continue;
    choices.set(id, {
      beverageId: id,
      bottleId: bottle.id,
      title,
      volumeMl: bottle.volumeMl,
      location: locations.get(bottle.locationId ?? "") ?? "Unplaced",
      position: bottle.position,
      opened: bottle.opened === true,
      window,
      available: count.available,
      last: count.total === 1 ? "Last bottle" : count.available === 1 ? "Last available" : null,
    });
  }
  return [...choices.values()];
}
