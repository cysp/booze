import type { ReactElement } from "react";
import type { FormState, InventoryItem } from "./inventory-model.ts";
import { sharedChanges } from "./bottle-review.ts";

export function BottleChanges({
  original,
  draft,
  reviewsChanged,
  awardsChanged,
}: {
  readonly original: InventoryItem;
  readonly draft: FormState;
  readonly reviewsChanged: boolean;
  readonly awardsChanged: boolean;
}): ReactElement | null {
  const changes = sharedChanges(original, draft).map(({ label, before, latest }) => [
    label,
    before + " → " + latest,
  ]);
  if (reviewsChanged) changes.push(["Critic reviews", "Edited"]);
  if (awardsChanged) changes.push(["Awards", "Edited"]);
  if (changes.length === 0) return null;
  const title = "Your shared corrections";
  return (
    <section aria-label={title} className="form-section">
      <h3>{title}</h3>
      <p>
        Applies to {original.wineBottleCount} linked{" "}
        {original.wineBottleCount === 1 ? "bottle" : "bottles"}, including any consumed bottles.
      </p>
      <dl className="bottle-details-facts">
        {changes.map(([label, text]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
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
