import type { InventoryStatus } from "../shared/inventory-queries.ts";
import { AddBottles } from "./AddBottles.tsx";
import type { ReactElement } from "react";
import { CellarIcon } from "./CellarIcon.tsx";

export type InventoryActions = {
  readonly continuing?: boolean | undefined;
  readonly onAddBottle: () => void;
  readonly onOpenPhotos: (task: "action") => void;
  readonly photoCounts: { readonly actionable: number; readonly processing: number };
};

export function InventoryHeader({
  queue,
  status,
  canAdd,
  continuing = false,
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
        {canAdd ? <AddBottles continuing={continuing} onClick={onAddBottle} /> : null}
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
