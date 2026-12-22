import { entityIdSchema } from "../../shared/entity-id.ts";
import { cellarDatasets, type CellarData } from "../../shared/cellar.ts";
import type { CellarReader } from "../cellar-reader.ts";
type Owned<T> = T & { ownerId: string };
export type CellarSnapshot = {
  ownerId: string;
  revision: string;
  asOf: string;
  locations: readonly Owned<CellarData["locations"][number]>[];
  bottles: readonly Owned<
    Omit<CellarData["bottles"][number], "reserved"> & { reservedFor: string | null }
  >[];
  assessments: readonly Owned<CellarData["assessments"][number]>[];
};
export function projectCellar(
  snapshot: CellarSnapshot,
  names: (keyof CellarData)[],
): Partial<CellarData> {
  const owned = (row: { ownerId: string }) => row.ownerId === snapshot.ownerId;
  const selected: Partial<CellarData> = {};
  if (names.includes("locations")) {
    selected.locations = cellarDatasets.shape.locations.parse(snapshot.locations.filter(owned));
  }
  if (names.includes("bottles")) {
    selected.bottles = cellarDatasets.shape.bottles.parse(
      snapshot.bottles.filter(owned).map((b) => ({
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
    const bottles = snapshot.bottles.filter(owned);
    selected.beverages = [
      { id: "due", name: "Test red" },
      { id: "later", name: "Test white" },
    ].map((beverage) => ({
      ...beverage,
      details: null,
      bottleIds: bottles
        .filter((b) => b.beverageId === beverage.id && b.status !== "void")
        .map((b) => b.id)
        .toSorted(),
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
  entityIdSchema.parse(source.ownerId);
  return async (names) => {
    const data = projectCellar(source, names);
    return {
      data,
      revision: source.revision,
      asOf: source.asOf,
      coverage: Object.fromEntries(Object.entries(data).map(([key, rows]) => [key, rows.length])),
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
  bottles,
  assessments,
}: Pick<CellarData, "bottles" | "assessments">): { locationId: string | null; count: number }[] => {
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
  for (const b of bottles) {
    if (b.status !== "inStock" || b.reserved || !due.has(b.beverageId)) continue;
    counts.set(b.locationId, (counts.get(b.locationId) ?? 0) + 1);
  }
  return Array.from(counts, ([locationId, count]) => ({ locationId, count }));
};
