import type { InventoryStatus } from "../shared/inventory-queries.ts";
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
  status,
  canAdd,
  onAddBottle,
  onOpenPhotos,
  photoCounts,
}: InventoryActions & {
  readonly queue: boolean;
  readonly status: InventoryStatus;
  readonly canAdd: boolean;
}): ReactElement {
  return (
    <>
      <div className="workspace-header">
        <h2 id="inventory-title" tabIndex={canAdd ? undefined : -1}>
          {queue
            ? "Drink queue"
            : status === "consumed"
              ? "Consumed bottles"
              : status === "removed"
                ? "Removed bottles"
                : "Inventory"}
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
      {photoCounts.actionable + photoCounts.processing > 0 && !queue && status === "in_stock" ? (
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
