import { baseLetters } from "../shared/discovery.ts";
import { z } from "zod";
import type { RackBottle, RackCheck } from "../shared/rack-check.ts";
import { bottleTitle } from "./inventory-model.ts";

const quantity = z.number().int().nonnegative();
const lineSchema = z.object({
  wineVintageId: z.string(),
  volumeMl: z.number(),
  label: z.string(),
  opening: z.array(z.object({ id: z.string(), stockRevision: quantity })),
  observed: quantity.nullable(),
  seen: z.array(
    z.object({ id: z.string(), stockRevision: quantity, storageLocationId: z.string().nullable() }),
  ),
});
export type CountLine = z.infer<typeof lineSchema>;
const draftSchema = z.object({
  siteId: z.string(),
  rackId: z.string(),
  started: z.number(),
  lines: z.array(lineSchema),
  unknown: z.array(z.object({ label: z.string(), quantity })),
});
export type CountDraft = z.infer<typeof draftSchema>;

export function groupKey(item: Pick<CountLine, "wineVintageId" | "volumeMl">): string {
  return JSON.stringify([item.wineVintageId, item.volumeMl]);
}

export function wineLabel(
  item: Pick<
    RackBottle,
    "wineryName" | "displayName" | "vintageLabel" | "vintageStatus" | "region"
  >,
): string {
  return (
    [
      item.displayName.startsWith(item.wineryName ?? "") ? null : item.wineryName,
      bottleTitle(item),
      item.region,
    ]
      .filter(Boolean)
      .join(" · ") || "Unknown wine"
  );
}

function newLine(item: RackBottle): CountLine {
  return {
    wineVintageId: item.wineVintageId,
    volumeMl: item.volumeMl,
    label: wineLabel(item),
    opening: [],
    observed: null,
    seen: [],
  };
}

function rackGroups(rack: RackCheck) {
  return Map.groupBy(
    rack.bottles.filter((b) => b.storageLocationId === rack.rackId),
    groupKey,
  );
}

// Only the first read defines opening membership. Keep rows even when the
// entire group leaves the location. New arrivals start unchecked.
export function reconcile(rack: RackCheck, draft: CountDraft | null): CountDraft {
  const groups = rackGroups(rack);
  const lines = new Map((draft?.lines ?? []).map((line) => [groupKey(line), line]));
  for (const [key, group] of groups) {
    const first = group[0];
    if (!first || lines.has(key)) continue;
    const line = newLine(first);
    if (!draft) line.opening = group.map(({ id, stockRevision }) => ({ id, stockRevision }));
    lines.set(key, line);
  }
  return {
    siteId: rack.siteId,
    rackId: rack.rackId,
    started: draft?.started ?? Date.now(),
    lines: [...lines.values()].toSorted(
      (a, b) => a.label.localeCompare(b.label) || a.volumeMl - b.volumeMl,
    ),
    unknown: draft?.unknown ?? [],
  };
}

export function trackedBottles(draft: CountDraft | null): Set<string> {
  return new Set(draft?.lines.flatMap((line) => line.seen.map((b) => b.id)));
}

export function updateLine(draft: CountDraft, next: CountLine): CountDraft {
  return {
    ...draft,
    lines: draft.lines.map((line) => (groupKey(line) === groupKey(next) ? next : line)),
  };
}

// Identification is evidence within the observed total. Never count a bottle
// again merely because the observer has now read its number.
export function identify(draft: CountDraft, bottle: RackBottle): CountDraft {
  if (trackedBottles(draft).has(bottle.id)) return draft;
  const row = draft.lines.find((line) => groupKey(line) === groupKey(bottle));
  const line = row ?? newLine(bottle);
  const { id, stockRevision, storageLocationId } = bottle;
  const seen = [...line.seen, { id, stockRevision, storageLocationId }];
  const next = { ...line, seen, observed: Math.max(line.observed ?? 0, seen.length) };
  return row ? updateLine(draft, next) : { ...draft, lines: [...draft.lines, next] };
}

export type Comparison = {
  readonly line: CountLine;
  readonly current: RackCheck["bottles"];
  readonly state: "unchecked" | "ambiguous" | "matched" | "different";
  readonly changedIdentities: ReadonlySet<string>;
  readonly arrived: number;
  readonly left: readonly string[];
  readonly revised: number;
  readonly elsewhere: readonly RackBottle[];
  readonly unresolved: readonly string[];
  readonly missing: number;
  readonly extra: number;
  readonly changed: boolean;
  readonly label: string;
};

export function compare(draft: CountDraft, rack: RackCheck): Comparison[] {
  const byId = new Map(rack.bottles.map((b) => [b.id, b]));
  const groups = rackGroups(rack);
  return draft.lines.map((line) => {
    const key = groupKey(line);
    const current = groups.get(key) ?? [];
    const original = new Map(line.opening.map((b) => [b.id, b.stockRevision]));
    const here = new Set(current.map((b) => b.id));
    const arrived = current.filter((b) => !original.has(b.id)).length;
    const revised = current.filter(
      (b) => original.has(b.id) && original.get(b.id) !== b.stockRevision,
    ).length;
    const left = line.opening.filter((b) => !here.has(b.id)).map((b) => b.id);
    const unresolved: string[] = [];
    const elsewhere: RackBottle[] = [];
    const changedIdentities = new Set<string>();
    for (const { id, stockRevision, storageLocationId } of line.seen) {
      const bottle = byId.get(id);
      if (!bottle || groupKey(bottle) !== key) unresolved.push(id);
      else {
        if (!here.has(id)) elsewhere.push(bottle);
        if (
          bottle.stockRevision !== stockRevision ||
          bottle.storageLocationId !== storageLocationId
        )
          changedIdentities.add(id);
      }
    }
    // A proven outsider can hide an equal shortage on this rack.
    const ambiguous = unresolved.length > 0 || (line.observed ?? 0) < line.seen.length;
    const delta =
      line.observed === null || ambiguous ? 0 : line.observed - elsewhere.length - current.length;
    const representative = current[0] ?? elsewhere[0];
    const label = representative ? wineLabel(representative) : line.label;
    return {
      line,
      current,
      arrived,
      left,
      revised,
      elsewhere,
      unresolved,
      missing: Math.max(0, -delta),
      extra: Math.max(0, delta),
      state: ambiguous
        ? "ambiguous"
        : line.observed === null
          ? "unchecked"
          : delta === 0 && elsewhere.length === 0
            ? "matched"
            : "different",
      changedIdentities,
      changed:
        changedIdentities.size > 0 || arrived + left.length + revised > 0 || label !== line.label,
      label,
    };
  });
}

export function matchesGroup(title: string, query: string): boolean {
  const text = baseLetters(title);
  return baseLetters(query.trim())
    .split(/\s+/u)
    .every((term) => text.includes(term));
}

export function countKey(actor: string, siteId: string, rackId: string): string {
  return "booze:rack:v1:" + JSON.stringify([actor, siteId, rackId]);
}

export function restoreCount(
  key: string,
  rack: Pick<RackCheck, "siteId" | "rackId">,
): CountDraft | null {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return null;
  const draft = draftSchema.parse(JSON.parse(raw));
  if (draft.siteId !== rack.siteId || draft.rackId !== rack.rackId)
    throw new SyntaxError("Wrong rack");
  return draft;
}

export function markings(bottle: RackBottle): string {
  return [
    (bottle.bottleNumber ?? "") === "" ? null : "No. " + bottle.bottleNumber,
    bottle.positionHint,
    bottle.bottleNotes,
    bottle.lotCode,
    bottle.barcode,
    bottle.reservedFor === null ? null : "Reserved · " + bottle.reservedFor,
    bottle.id,
  ]
    .filter(Boolean)
    .join(" · ");
}
