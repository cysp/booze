import { AddBottleMenu } from "./AddBottleMenu.tsx";
import type { ReactElement } from "react";
import { CellarIcon } from "./CellarIcon.tsx";

export type InventoryActions = {
  readonly onAddBottle: () => void;
  readonly onOpenPhotos: (task: "photograph" | "action") => void;
  readonly photoCounts: { readonly actionable: number; readonly processing: number };
};

export function InventoryHeader({
  queue,
  consumed,
  canAdd,
  onAddBottle,
  onOpenPhotos,
  photoCounts,
}: InventoryActions & {
  readonly queue: boolean;
  readonly consumed: boolean;
  readonly canAdd: boolean;
}): ReactElement {
  return (
    <>
      <div className="workspace-header">
        <h2 id="inventory-title" tabIndex={canAdd ? undefined : -1}>
          {queue ? "Drink queue" : consumed ? "Consumed bottles" : "Inventory"}
        </h2>
        {canAdd ? (
          <AddBottleMenu
            onAddBottle={onAddBottle}
            onPhotograph={() => {
              onOpenPhotos("photograph");
            }}
          />
        ) : null}
      </div>
      {photoCounts.actionable + photoCounts.processing > 0 && !queue && !consumed ? (
        <button
          className="photo-work"
          type="button"
          onClick={() => {
            onOpenPhotos("action");
          }}
        >
          <CellarIcon name="camera" />
          <span>
            {[
              "Label photos",
              photoCounts.actionable > 0
                ? `${photoCounts.actionable} need${photoCounts.actionable === 1 ? "s" : ""} attention`
                : "",
              photoCounts.processing > 0 ? `${photoCounts.processing} processing` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <CellarIcon name="arrow" />
        </button>
      ) : null}
    </>
  );
}
