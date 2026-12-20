import { Button } from "@astryxdesign/core/Button";
import { useRef, type ReactElement } from "react";
import { inventoryPageSchema, type WineSummary } from "../shared/inventory-queries.ts";
import { bottleFacts, storagePath, type LocationItem, type SiteItem } from "./inventory-model.ts";
import { bottleStatusLabel, physicalStockStatus } from "./StockActions.tsx";
import { ReadPageStatus } from "./ReadPageStatus.tsx";
import { useReadPage, type AuthHeadersProvider } from "./useReadPage.ts";

export type InventoryContext = {
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly inventoryPath: string;
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly onOpenBottle: (item: { readonly id: string }) => void;
};

export function BottleChoices({
  wine,
  context,
}: {
  readonly wine: WineSummary;
  readonly context: InventoryContext;
}): ReactElement {
  const list = useRef<HTMLUListElement>(null);
  const parameters = new URL(context.inventoryPath, window.location.origin).searchParams;
  parameters.set("wineVintageId", wine.wineVintageId);
  parameters.set("siteId", wine.siteId);
  const { page, error, refresh, isRefreshing, loadMore } = useReadPage({
    active: true,
    refreshKey: wine,
    requireStablePages: true,
    getAuthHeaders: context.getAuthHeaders,
    path: "/api/bottles?" + parameters.toString(),
    schema: inventoryPageSchema,
  });
  if (error !== null) {
    return (
      <div role="alert">
        {error}{" "}
        <Button
          label="Retry bottles"
          clickAction={async () => {
            try {
              await refresh();
            } catch {
              /* The read owns its warning. */
            }
          }}
        />
      </div>
    );
  }
  if (page === null) return <p role="status">Loading bottles…</p>;
  const counts = new Map<string, number>();
  const choices = page.data.map((bottle) => {
    const path = storagePath(bottle, context.locations, context.sites);
    const facts = bottleFacts(bottle);
    const key = JSON.stringify([path, facts, bottle.bottleNumber]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { bottle, path, facts, key };
  });
  return (
    <>
      {page.totalCount === wine.bottleCount ? null : (
        <p role="status">Stock has changed. Reload to update the wine totals.</p>
      )}
      <ul ref={list}>
        {choices.map(({ bottle, path, facts, key }, index) => (
          <li key={bottle.id}>
            <div>
              <p>{`Bottle ${index + 1} · ${path}`}</p>
              <p className="field-hint">
                {[
                  facts,
                  bottle.bottleNumber,
                  wine.status === "removed" ? bottleStatusLabel(bottle.status) : null,
                  physicalStockStatus(bottle),
                  page.nextPageToken !== null || counts.get(key) !== 1
                    ? `Bottle ID: ${bottle.id}`
                    : null,
                ]
                  .filter((value) => value !== null && value !== "")
                  .join(" · ")}
              </p>
            </div>
            <Button
              label={`View details for bottle ${index + 1}`}
              size="sm"
              variant="secondary"
              onClick={() => {
                context.onOpenBottle({ id: bottle.id });
              }}
            />
          </li>
        ))}
      </ul>
      <ReadPageStatus
        getRevealFocusTarget={(index) =>
          list.current?.children[index]?.querySelector("button") ?? null
        }
        itemLabel="bottles"
        totalCount={page.totalCount}
        visibleCount={page.data.length}
        hasMore={page.nextPageToken !== null}
        isLoading={isRefreshing}
        onLoadMore={loadMore}
      />
    </>
  );
}
