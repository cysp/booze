import type { CellarData } from "./cellar.ts";
type Bottle = CellarData["bottles"][number];

export function markings(b: Bottle): string {
  const labels = new Set<string>();
  const number = b.bottleNumber;
  if (number !== null) labels.add(/^no\.?\s|^#/iu.test(number) ? number : "No. " + number);
  if (b.details?.lot !== undefined) labels.add("Lot " + b.details.lot);
  for (const { scope, value } of b.details?.identifiers ?? []) {
    if (scope === "lot") labels.add("Lot " + value);
    if (scope === "instance") labels.add(value);
  }
  return [...labels].join(" · ");
}

export function positionAndMarkings(b: Bottle): string {
  return [b.position !== null && "Position " + b.position, markings(b)].filter(Boolean).join(" · ");
}

const departureLabel = {
  consumed: "Consumed",
  gift: "Given away",
  sale: "Sold",
  loss: "Lost",
  breakage: "Broken",
};
export function departure(value: Bottle["removal"], status?: Bottle["status"]): string {
  const outcome = value?.outcome;
  const label =
    outcome === undefined
      ? status === "consumed"
        ? "Consumed"
        : "Removed"
      : departureLabel[outcome];
  return value?.occurredOn === undefined ? label : label + " on " + value.occurredOn;
}

// The picker and sheet already display size and place separately.
export function bottleSummary(b: Bottle, place?: string, showOpened = true): string {
  if (b.status !== "inStock")
    return [positionAndMarkings(b), b.status === "void" ? "Voided" : departure(b.removal, b.status)]
      .filter(Boolean)
      .join(" · ");
  return [
    place,
    positionAndMarkings(b),
    place !== undefined && b.volumeMl !== null && b.volumeMl + " mL",
    showOpened && b.opened === true && "Opened",
    b.reserved && "Reserved",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function sheetDescription(
  b: Bottle,
  locations: Map<string, string>,
  linked?: string[],
): string {
  return [
    linked &&
      linked.length > 1 &&
      "Linked bottle " + (linked.indexOf(b.id) + 1) + " of " + linked.length,
    b.status === "inStock" && (locations.get(b.locationId ?? "") ?? "Unplaced"),
    bottleSummary(b),
  ]
    .filter(Boolean)
    .join(" · ");
}
