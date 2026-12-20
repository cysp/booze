import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { useRef, type ReactElement } from "react";
import type { StockAction } from "../shared/stock-actions.ts";
import { stockActivityPageSchema } from "../shared/stock-activity.ts";
import { type LocationItem, type SiteItem, countLabel, siteLabel } from "./inventory-model.ts";
import { reasons } from "./StockActions.tsx";
import { ReadPageStatus } from "./ReadPageStatus.tsx";
import { useReadPage, type AuthHeadersProvider } from "./useReadPage.ts";
import type { StockController } from "./useStockController.ts";

function title(action: StockAction, locations: readonly LocationItem[]): string {
  switch (action.kind) {
    case "drink":
      return "Consumed";
    case "release":
      return "Released";
    case "move":
      return (
        "Moved · " +
        (action.storageLocationId === null
          ? action.needsPutAway === true
            ? "Put away later"
            : "No specific location"
          : (locations.find((row) => row.id === action.storageLocationId)?.label ??
            "Former location"))
      );
    case "reserve":
      return action.reservedFor === "Reserved" ? "Reserved" : "Reserved · " + action.reservedFor;
    case "remove":
      return reasons.find((item) => item.value === action.reason)?.label ?? "Removed";
    case "count":
      return "Counted " + String(action.observed);
    default: {
      const unexpected: never = action;
      return unexpected;
    }
  }
}
const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function StockActivity({
  onClose,
  getAuthHeaders,
  sites,
  locations,
  stock,
}: {
  readonly onClose: () => void;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly sites: readonly SiteItem[];
  readonly locations: readonly LocationItem[];
  readonly stock: StockController;
}): ReactElement {
  const list = useRef<HTMLDivElement>(null);
  const { page, error, refresh, loadMore, isRefreshing } = useReadPage({
    path: "/api/stock/activity?limit=20",
    schema: stockActivityPageSchema,
    active: true,
    getAuthHeaders,
    requireStablePages: true,
  });
  return (
    <Dialog
      aria-label="My stock changes"
      isOpen
      maxHeight="calc(100dvh - 32px)"
      width="min(620px, calc(100vw - 32px))"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogHeader
        title="My stock changes"
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      />
      <p className="field-hint">
        Quantity actions and count reports. Undo checks the original bottles for later changes.
      </p>
      {error === null ? null : (
        <div role="alert">
          {error}
          <Button
            label="Retry"
            clickAction={async () => {
              await refresh();
            }}
          />
        </div>
      )}
      {page === null ? (
        error === null ? (
          <p role="status">Loading stock changes…</p>
        ) : null
      ) : page.data.length === 0 ? (
        <p>No saved stock actions yet.</p>
      ) : (
        <>
          <div ref={list} className="form-stack">
            {page.data.map((row) => {
              const site = sites.find((s) => s.id === row.siteId);
              if (!site) return null;
              const label = title(row.action, locations);
              const location = locations.find((item) => item.id === row.locationId);
              const count = row.action.kind === "count";
              return (
                <article key={row.id} tabIndex={-1} className="form-section">
                  <strong>
                    {label} · {count ? "Recorded " : ""}
                    {countLabel(row.quantity, "bottle")}
                  </strong>
                  <p>
                    {[
                      row.rack ? "Whole rack" : (row.wine ?? "Former wine"),
                      siteLabel(site, sites),
                      location?.label,
                      row.rack || row.volumeMl === null ? null : row.volumeMl + " ml",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {row.action.kind === "count" ? (
                    <p>
                      {row.filtered ? "Filtered selection. " : ""}Stock unchanged. {row.action.note}
                    </p>
                  ) : null}
                  <p className="field-hint">
                    {(row.action.kind === "drink" || row.action.kind === "remove") &&
                    row.action.occurredOn !== undefined
                      ? `Event date ${row.action.occurredOn} · `
                      : null}
                    Entered {when.format(new Date(row.createdAt.replace(" ", "T") + "Z"))}
                    {row.undone ? (count ? " · Closed" : " · Undone") : ""}
                  </p>
                  {row.undone || site.role === "viewer" ? null : (
                    <Button
                      variant="secondary"
                      label={count ? "Close report" : "Undo change"}
                      isDisabled={stock.blocked}
                      onClick={() => {
                        onClose();
                        void stock.send({
                          command: {
                            siteId: row.siteId,
                            undoOf: row.id,
                            operationId: crypto.randomUUID(),
                          },
                          description: label + " · " + countLabel(row.quantity, "bottle"),
                        });
                      }}
                    />
                  )}
                </article>
              );
            })}
          </div>
          <ReadPageStatus
            itemLabel="changes"
            visibleCount={page.data.length}
            totalCount={page.totalCount}
            hasMore={page.nextPageToken !== null}
            isLoading={isRefreshing}
            onLoadMore={loadMore}
            getRevealFocusTarget={(index) =>
              list.current?.children[index]?.querySelector("button") ?? null
            }
          />
        </>
      )}
    </Dialog>
  );
}
