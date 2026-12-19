import type { ReactElement } from "react";
import { formStateForItem, type FormState, type InventoryItem } from "./inventory-model.ts";

const fields = [
  ["wineryName", "Winery"],
  ["brandName", "Label / brand"],
  ["designation", "Designation"],
  ["grapeVarieties", "Grape varieties"],
  ["appellation", "Appellation"],
  ["country", "Country"],
  ["region", "Region"],
  ["classification", "Classification"],
  ["wineType", "Style"],
  ["wineColor", "Colour"],
  ["addressQualification", "Producer address"],
  ["alcoholPercent", "Alcohol (%)"],
  ["drinkFromYear", "Drink from"],
  ["drinkToYear", "Drink to"],
  ["description", "Description"],
  ["drinkingAdvice", "Drinking advice"],
  ["labelText", "Label text"],
  ["sourceUrl", "Source URL"],
  ["wineNotes", "Wine notes"],
  ["bottleNotes", "Bottle notes"],
  ["bottleVolumeMl", "Bottle size (ml)"],
  ["barcode", "Barcode"],
  ["bottleNumber", "Bottle number"],
  ["lotCode", "Lot code"],
  ["location", "Location"],
  ["position", "Position note"],
] as const;

function vintage(form: FormState): string {
  if (form.vintageStatus === "non_vintage") return "NV";
  return form.vintageStatus === "year" ? form.vintageYear : "Unknown";
}

function display(value: string | readonly string[]): string {
  return typeof value === "string" ? value : value.map((name) => JSON.stringify(name)).join(", ");
}

const show = (value: string) =>
  value === "Not recorded" ? "“Not recorded”" : value || "Not recorded";

type Comparison =
  | { readonly latest: InventoryItem }
  | {
      readonly draft: FormState;
      readonly reviewsChanged: boolean;
      readonly awardsChanged: boolean;
    };

export function BottleChanges({
  original,
  ...comparison
}: { readonly original: InventoryItem } & Comparison): ReactElement | null {
  const before = formStateForItem(original);
  const after = "latest" in comparison ? formStateForItem(comparison.latest) : comparison.draft;
  const changes: [string, string][] = [];
  function compare(label: string, previous: string, next: string): void {
    if (previous === next) return;
    changes.push([label, `${show(previous)} → ${show(next)}`]);
  }
  compare("Vintage", vintage(before), vintage(after));
  for (const [field, label] of fields)
    compare(label, display(before[field]), display(after[field]));
  if ("latest" in comparison) {
    const { latest } = comparison;
    compare("Linked bottles", String(original.wineBottleCount), String(latest.wineBottleCount));
    compare("Wine record", original.wineVintageId, latest.wineVintageId);
    compare("Status", original.status, latest.status);
    compare("Display name", original.displayName, latest.displayName);
    compare("Base name", original.baseName, latest.baseName);
    compare("Winery ID", original.wineryId ?? "", latest.wineryId ?? "");
    if (original.storageLocationName === latest.storageLocationName)
      compare(
        "Location ID",
        original.storageLocationId ?? "None",
        latest.storageLocationId ?? "None",
      );
    if (JSON.stringify(original.criticReviews) !== JSON.stringify(latest.criticReviews))
      changes.push(["Critic reviews", "Changed"]);
    if (JSON.stringify(original.awards) !== JSON.stringify(latest.awards))
      changes.push(["Awards", "Changed"]);
    if (JSON.stringify(original.grapeConstituents) !== JSON.stringify(latest.grapeConstituents))
      changes.push(["Grape blend", "Changed"]);
  } else {
    if (comparison.reviewsChanged) changes.push(["Critic reviews", "Edited"]);
    if (comparison.awardsChanged) changes.push(["Awards", "Edited"]);
    if (changes.length === 0) return null;
  }
  const title =
    "latest" in comparison ? "Changes since you opened this bottle" : "Your shared corrections";
  return (
    <section aria-label={title} className="form-section">
      <h3>{title}</h3>
      {"latest" in comparison ? (
        <p>Your edits are still here. Copy any details you want to keep before discarding them.</p>
      ) : (
        <p>
          Applies to {original.wineBottleCount} linked{" "}
          {original.wineBottleCount === 1 ? "bottle" : "bottles"}, including any consumed bottles.
        </p>
      )}
      {changes.length === 0 ? (
        <p>Check the selected wine and try again from the latest bottle details.</p>
      ) : (
        <dl className="bottle-details-facts">
          {changes.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function BlendImpact({
  original,
  grapes,
  reassign,
}: {
  readonly original: InventoryItem;
  readonly grapes: readonly string[];
  readonly reassign: boolean;
}): ReactElement | null {
  const kept = new Set(grapes.map((name) => name.trim()));
  const affected =
    original.grapeConstituents?.filter(
      ({ name, percentage, blendText }) =>
        (percentage !== null || blendText !== null) && kept.has(name) === reassign,
    ) ?? [];
  if (affected.length === 0) return null;
  return (
    <section className="form-section">
      <h3>
        {reassign
          ? "Blend details copied to the new wine"
          : "Blend details removed from the shared wine"}
      </h3>
      <ul>
        {affected.map(({ name, percentage, blendText }) => (
          <li key={name}>
            {[name, percentage === null ? null : `${percentage}%`, blendText]
              .filter(Boolean)
              .join(" · ")}
          </li>
        ))}
      </ul>
    </section>
  );
}
