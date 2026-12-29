import type { z } from "zod";
import {
  cellarDatasets,
  stockRows,
  type SelectedDatasets,
  type CellarData,
} from "../../shared/cellar.ts";
import type { CellarReader } from "../cellar-reader.ts";
type Owned<T> = T & { ownerId: string };
export type CellarSnapshot = {
  ownerId: string;
  revision: string;
  asOf: string;
  locations: readonly Owned<CellarData["locations"][number]>[];
  bottles: readonly Owned<
    Omit<z.infer<typeof stockRows>[number], "reserved"> & { reservedFor: string | null }
  >[];
  assessments: readonly Owned<CellarData["assessments"][number]>[];
};
export function projectCellar(
  snapshot: CellarSnapshot,
  names: (keyof SelectedDatasets)[],
): SelectedDatasets {
  const owned = (row: { ownerId: string }) => row.ownerId === snapshot.ownerId;
  const selected: SelectedDatasets = {};
  if (names.includes("locations")) {
    selected.locations = cellarDatasets.shape.locations.parse(snapshot.locations.filter(owned));
  }
  for (const name of ["bottles", "currentStock", "pastStock"] as const) {
    if (!names.includes(name)) continue;
    selected[name] = stockRows.parse(
      snapshot.bottles
        .filter(owned)
        .filter(
          (b) =>
            name === "bottles" ||
            (name === "currentStock"
              ? b.status === "inStock"
              : b.status === "removed" || b.status === "consumed"),
        )
        .map((b) => ({
          ...b,
          reserved: b.reservedFor !== null,
        })),
    );
  }
  if (names.includes("assessments")) {
    selected.assessments = cellarDatasets.shape.assessments.parse(
      snapshot.assessments.filter(owned),
    );
  }
  if (names.includes("beverages")) {
    selected.beverages = [
      { id: "due", name: "Test red" },
      { id: "later", name: "Test white" },
    ].map((beverage) => ({
      ...beverage,
      details: null,
    }));
  }
  if (names.includes("reservations"))
    selected.reservations = cellarDatasets.shape.reservations.parse(
      snapshot.bottles.filter((row) => owned(row) && row.reservedFor !== null),
    );
  for (const name of names) selected[name] ??= [];
  return selected;
}

export function fixtureReader(source: CellarSnapshot): CellarReader {
  return async (names) => {
    const data = projectCellar(source, names);
    return {
      data,
      revision: source.revision,
      asOf: source.asOf,
    };
  };
}
const bottle = {
  ownerId: "alice",
  status: "inStock",
  beverageId: "due",
  locationId: " garage/棚 ",
  position: null,
  bottleNumber: null,
  volumeMl: null,
  reservedFor: null,
  opened: false,
  eligibleForAllocation: true,
} as const;
const assessment = {
  ownerId: "alice",
  current: true,
  subject: { type: "beverage", id: "due" },
  drinkingWindow: { fromYear: null, toYear: 2026 },
} as const;
const later = { type: "beverage", id: "later" } as const;
export const snapshot = {
  ownerId: "alice",
  revision: "r41",
  asOf: "2026-12-22T01:23:45Z",
  locations: [
    { ownerId: "alice", id: "garage", name: "Garage" },
    { ownerId: "alice", id: " garage/棚 ", name: "Garage rack A", privateNote: "Do not disclose" },
    { ownerId: "bob", id: "foreign", name: "Other cellar" },
  ],
  bottles: [
    { ...bottle, id: "placed", privateNote: "private", price: 98765 },
    { ...bottle, id: "unplaced", locationId: null },
    { ...bottle, id: "held", reservedFor: "dinner", eligibleForAllocation: false },
    { ...bottle, id: "gone", status: "consumed", locationId: null, eligibleForAllocation: false },
    { ...bottle, id: "wait", beverageId: "later" },
    { ...bottle, id: "unknown", beverageId: null },
    { ...bottle, id: "foreign", ownerId: "bob" },
  ],
  assessments: [
    {
      ...assessment,
      id: "first",
      drinkingWindow: { fromYear: null, toYear: 2026, note: "private" },
    },
    { ...assessment, id: "second", drinkingWindow: { fromYear: 2025, toYear: 2026 } },
    {
      ...assessment,
      id: "future",
      subject: later,
      drinkingWindow: { fromYear: null, toYear: 2027 },
    },
    { ...assessment, id: "withdrawn", subject: later, current: false },
    { ...assessment, id: "open", subject: later, drinkingWindow: { fromYear: 2025, toYear: null } },
    { ...assessment, id: "other", subject: { type: "bottle", id: "later" } },
    { ...assessment, id: "foreign", subject: later, ownerId: "bob" },
  ],
} as const;

// The reviewed example from "What Codex sees". Never evaluate the request string.
export const drinkingWindow = ({
  currentStock,
  assessments,
  locations,
}: {
  currentStock: CellarData["bottles"];
  assessments: CellarData["assessments"];
  locations: CellarData["locations"];
}): { locationId: string | null; name: string; count: number }[] => {
  const due = new Set<string | null>(
    assessments
      .filter((a) => {
        const end = a.drinkingWindow?.toYear;
        return (
          a.current &&
          a.subject.type === "beverage" &&
          end !== undefined &&
          end !== null &&
          end <= 2026
        );
      })
      .map((a) => a.subject.id),
  );
  const counts = new Map<string | null, number>();
  for (const b of currentStock) {
    if (b.status !== "inStock" || b.reserved || !due.has(b.beverageId)) continue;
    counts.set(b.locationId, (counts.get(b.locationId) ?? 0) + 1);
  }
  const names = new Map(locations.map((l) => [l.id, l.name]));
  return Array.from(counts, ([locationId, count]) => ({
    locationId,
    name: locationId === null ? "Unplaced" : (names.get(locationId) ?? locationId),
    count,
  }));
};
