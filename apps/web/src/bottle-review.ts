import { wineTitleFields } from "../shared/wine-identity.ts";
import {
  awardInputsForItem,
  criticReviewInputsForItem,
  type AwardDraft,
} from "./bottle-metadata.ts";
import type { BottleActionKind } from "./bottle-payload.ts";
import {
  formStateForItem,
  type FormState,
  type CriticReviewInput,
  type InventoryItem,
} from "./inventory-model.ts";

export type EditDraft = {
  readonly form: FormState;
  readonly criticReviews: readonly CriticReviewInput[];
  readonly awards: readonly AwardDraft[];
};
export type Decisions = ReadonlyMap<string, "mine" | "latest">;
export type Difference = {
  readonly label: string;
  readonly before: string;
  readonly latest: string;
  readonly hint?: string;
  readonly choice?: { readonly key: string; readonly mine: string };
};
type Review = {
  readonly reassigned: boolean;
  readonly checkScope: boolean;
  readonly checkBlend: boolean;
  readonly differences: readonly Difference[];
  readonly resolved: EditDraft | undefined;
};

type Group = readonly [label: string, ...keys: (keyof FormState)[]];
const groups: readonly Group[] = [
  ["Vintage", "vintageStatus", "vintageYear"],
  ["Winery", "wineryName"],
  ["Label / brand", "brandName"],
  ["Designation", "designation"],
  ["Grape varieties", "grapeVarieties"],
  ["Appellation", "appellation"],
  ["Country", "country"],
  ["Region", "region"],
  ["Classification", "classification"],
  ["Style", "wineType"],
  ["Colour", "wineColor"],
  ["Producer address", "addressQualification"],
  ["Alcohol (%)", "alcoholPercent"],
  ["Drinking window", "drinkFromYear", "drinkToYear"],
  ["Description", "description"],
  ["Drinking advice", "drinkingAdvice"],
  ["Label text", "labelText"],
  ["Source URL", "sourceUrl"],
  ["Wine notes", "wineNotes"],
  ["Bottle notes", "bottleNotes"],
  ["Bottle size (ml)", "bottleVolumeMl"],
  ["Barcode", "barcode"],
  ["Bottle number", "bottleNumber"],
  ["Lot code", "lotCode"],
  ["Location and position", "storageLocationId", "location", "position"],
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function value(text: string): string {
  return text === "Not recorded" ? "“Not recorded”" : text || "Not recorded";
}
function describe(form: FormState, keys: readonly (keyof FormState)[]): string {
  const first = keys[0];
  if (first === "vintageStatus")
    return form.vintageStatus === "year"
      ? form.vintageYear
      : form.vintageStatus === "non_vintage"
        ? "NV"
        : "Unknown";
  if (first === "storageLocationId")
    return [form.location || "No location", form.position, form.storageLocationId]
      .filter(Boolean)
      .join(" · ");
  if (first === "drinkFromYear")
    return [form.drinkFromYear || "Unknown", form.drinkToYear || "Unknown"].join(" – ");

  return keys
    .map((key) => {
      const v = form[key];
      return value(typeof v === "string" ? v : v.map((name) => JSON.stringify(name)).join(", "));
    })
    .join(" · ");
}
function changed(a: FormState, b: FormState, keys: readonly (keyof FormState)[]): boolean {
  return keys.some((key) => key !== "location" && !same(a[key], b[key]));
}

export function sharedChanges(original: InventoryItem, draft: FormState): Difference[] {
  const base = formStateForItem(original);
  return groups
    .filter(([, ...keys]) => changed(base, draft, keys))
    .map(([label, ...keys]) => ({
      label,
      before: describe(base, keys),
      latest: describe(draft, keys),
    }));
}

function blend(item: InventoryItem): string {
  return (
    (item.grapeConstituents ?? [])
      .map(({ name, percentage, blendText }) =>
        [name, percentage === null ? null : String(percentage) + "%", blendText]
          .filter(Boolean)
          .join(" "),
      )
      .join(", ") || ""
  );
}

// A record's evidence is replaced as a set on the wire. Resolve edits by the
// same natural keys as the writer so other people's additions survive a retry.
type Evidence = CriticReviewInput | AwardDraft;
function evidenceText(rows: readonly Evidence[]): string {
  return (
    rows
      .map((row) => {
        const fields =
          "ratingText" in row
            ? {
                Source: row.reviewSourceName,
                "Source ID": row.reviewSourceId,
                Rating: row.ratingText,
                Value: row.ratingValue,
                Scale: row.ratingScale,
                Reviewed: row.reviewedAt,
              }
            : {
                Competition: row.awardName,
                Level: row.awardLevel,
                Year: row.awardYear,
                Body: row.awardBody,
                Category: row.category,
                Points: row.points,
              };
        return Object.entries({
          ...fields,
          URL: row.sourceUrl,
          Provenance: row.provenance,
          Notes: row.notes,
        })
          .filter(([, v]) => v !== undefined && v !== "")
          .map(([name, v]) => name + ": " + String(v))
          .join(" · ");
      })
      .join("\n") || "No entry"
  );
}
function reviewEvidence<T extends Evidence>(
  label: string,
  base: readonly T[],
  mine: readonly T[],
  latest: readonly T[],
  key: (row: T) => string,
  decisions: Decisions,
  differences: Difference[],
  reassigned: boolean,
): readonly T[] {
  if (same(base, mine)) {
    if (!same(base, latest))
      differences.push({ label, before: evidenceText(base), latest: evidenceText(latest) });
    return latest;
  }
  const opened = Map.groupBy(base, key);
  const edited = Map.groupBy(mine, key);
  const current = Map.groupBy(latest, key);
  const result: T[] = [];
  for (const id of new Set([...current.keys(), ...opened.keys(), ...edited.keys()])) {
    const before = opened.get(id) ?? [],
      local = edited.get(id) ?? [],
      remote = current.get(id) ?? [];
    const pending =
      !same(before, local) && !same(local, remote) && !(reassigned && local.length === 0);
    const choiceKey = JSON.stringify([label, id]);
    if (pending || !same(before, remote))
      differences.push({
        label,
        before: evidenceText(before),
        latest: evidenceText(remote),
        ...(pending ? { choice: { key: choiceKey, mine: evidenceText(local) } } : {}),
      });
    if (!pending || decisions.get(choiceKey) !== "mine") {
      result.push(...remote);
      continue;
    }
    // A replacement belongs to the destination record, never the previous wine.
    for (const row of local)
      result.push({
        ...row,
        id:
          remote.length === 1 && local.length === 1
            ? remote[0]?.id
            : remote.find((r) => r.id === row.id)?.id,
      });
  }
  return result;
}

function dependencyChanged(
  key: keyof FormState | undefined,
  original: InventoryItem,
  latest: InventoryItem,
): boolean {
  return (
    (wineTitleFields.has(key ?? "") && original.displayName !== latest.displayName) ||
    (key === "designation" && original.baseName !== latest.baseName) ||
    ((key === "wineryName" || key === "region") && original.wineryId !== latest.wineryId) ||
    (key === "vintageStatus" && original.vintageLabel !== latest.vintageLabel)
  );
}

function noteChanges(original: InventoryItem, latest: InventoryItem, differences: Difference[]) {
  const note = (label: string, before: string, after: string) => {
    if (before !== after) differences.push({ label, before: value(before), latest: value(after) });
  };
  note("Catalogue title", original.displayName, latest.displayName);
  note("Base name", original.baseName, latest.baseName);
  note("Winery ID", original.wineryId ?? "", latest.wineryId ?? "");
  note("Vintage label", original.vintageLabel, latest.vintageLabel);
  note("Status", original.status, latest.status);
  note("Reserved for", original.reservedFor ?? "", latest.reservedFor ?? "");
  note(
    "Needs put-away",
    original.needsPutAway === true ? "Yes" : "No",
    latest.needsPutAway === true ? "Yes" : "No",
  );
  note("Stock revision", String(original.stockRevision ?? ""), String(latest.stockRevision ?? ""));
  note("Wine record", original.wineVintageId, latest.wineVintageId);
  note("Linked bottles", String(original.wineBottleCount), String(latest.wineBottleCount));
  note("Blend measurements", blend(original), blend(latest));
}

function reviewFields(
  kind: BottleActionKind,
  original: InventoryItem,
  draft: EditDraft,
  latest: InventoryItem,
  decisions: Decisions,
) {
  const base = formStateForItem(original),
    current = formStateForItem(latest);
  // Reassignment describes a separate wine. Its draft was never a copy of the source.
  const form = { ...(kind === "reassign" ? draft.form : current) };
  const differences: Difference[] = [];
  for (const [label, ...keys] of groups) {
    const local =
      kind !== "reassign" && changed(base, draft.form, keys) && changed(draft.form, current, keys);
    const remote = changed(base, current, keys);
    const measurement =
      keys[0] === "grapeVarieties" && !same(original.grapeConstituents, latest.grapeConstituents);
    const competing =
      local && (remote || measurement || dependencyChanged(keys[0], original, latest));
    if (remote || competing)
      differences.push({
        label,
        before: describe(base, keys),
        latest: describe(current, keys),
        ...(competing &&
        original.displayName !== latest.displayName &&
        wineTitleFields.has(keys[0] ?? "")
          ? { hint: "Choosing Mine recalculates the catalogue title." }
          : {}),
        ...(competing ? { choice: { key: label, mine: describe(draft.form, keys) } } : {}),
      });
    if (local && (!competing || decisions.get(label) === "mine")) {
      for (const key of keys) Object.assign(form, { [key]: draft.form[key] });
    }
  }
  return { form, differences };
}
export function reviewEdit(
  kind: BottleActionKind,
  original: InventoryItem,
  draft: EditDraft,
  latest: InventoryItem,
  decisions: Decisions,
): Review {
  const reassigned = original.wineVintageId !== latest.wineVintageId;
  const { form, differences } = reviewFields(kind, original, draft, latest, decisions);
  noteChanges(original, latest, differences);
  let { criticReviews, awards } = draft;
  if (kind === "correct-wine") {
    const reviews = criticReviewInputsForItem(latest);
    // Name-only input creates or selects a site source. A global source
    // with the same name must stay a distinct piece of evidence.
    const sources = new Map(
      latest.criticReviews
        .filter((row) => row.reviewSourceSiteId === latest.siteId)
        .map((row) => [row.reviewSourceName, row.reviewSourceId]),
    );
    criticReviews = reviewEvidence(
      "Critic review",
      criticReviewInputsForItem(original),
      criticReviews.map((row) =>
        row.reviewSourceId === undefined
          ? { ...row, reviewSourceId: sources.get(row.reviewSourceName?.trim() ?? "") }
          : row,
      ),
      reviews,
      (row) => JSON.stringify(row.reviewSourceId ?? [row.reviewSourceName?.trim()]),
      decisions,
      differences,
      reassigned,
    );
    awards = reviewEvidence(
      "Award",
      awardInputsForItem(original),
      awards,
      awardInputsForItem(latest),
      (row) =>
        JSON.stringify([
          row.awardName.trim(),
          row.awardLevel.trim(),
          row.awardYear.trim() === "" ? null : Number(row.awardYear),
        ]),
      decisions,
      differences,
      reassigned,
    );
  }
  const ready = differences.every((row) => !row.choice || decisions.has(row.choice.key));
  const checkScope =
    reassigned || (kind === "correct-wine" && original.wineBottleCount !== latest.wineBottleCount);
  const kept = new Set(form.grapeVarieties.map((name) => name.trim()));
  const measurements = (item: InventoryItem) =>
    item.grapeConstituents?.filter(
      (g) => kept.has(g.name) && (g.percentage !== null || g.blendText !== null),
    ) ?? [];
  const checkBlend = kind === "reassign" && !same(measurements(original), measurements(latest));
  return {
    reassigned,
    checkScope,
    checkBlend,
    differences,
    resolved: ready ? { form, criticReviews, awards } : undefined,
  };
}
