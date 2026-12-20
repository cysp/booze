// oxlint-disable import/max-dependencies -- Inventory composes the wine and storage views, stock feedback, filters and page controls.
// oxlint-disable-next-line import/no-unassigned-import -- Vite loads inventory styles with the workspace.
import "./InventoryView.css";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import type { ReactElement } from "react";
import { InventoryHeader, type InventoryActions } from "./InventoryHeader.tsx";
import { InventoryFilters, type InventoryControls } from "./InventoryFilters.tsx";
import {
  bottleTitle,
  countLabel,
  bottleFacts,
  drinkLabel,
  inventorySummaryItem,
  storageLocationLabel,
  siteLabel,
  type InventorySummaryItem,
  type LocationItem,
} from "./inventory-model.ts";
import { bottleStatusLabel, physicalStockStatus } from "./StockActions.tsx";
import { ReadPageStatus } from "./ReadPageStatus.tsx";
import { RackMove } from "./RackMove.tsx";

import type { InventoryPage, WineInventoryPage } from "../shared/inventory-queries.ts";
import { badgeVariant, WineInventory, type WineContext } from "./WineInventory.tsx";

type InventoryAreaProps = InventoryActions &
  Omit<WineContext, "queue"> & {
    readonly onCheckRack?: ((id: string) => void) | undefined;
    readonly page: InventoryPage | WineInventoryPage | null;
    readonly controls: InventoryControls;
    readonly isLoading?: boolean;
    readonly isLoadingMore?: boolean;
    readonly onLoadMore: () => Promise<unknown>;
    readonly onCreateSite?: (() => void) | undefined;
  };

export function InventoryArea({
  controls,
  onCheckRack,
  page,
  getAuthHeaders,
  inventoryPath,
  sites,
  onRepeat,
  isLoading,
  isLoadingMore = false,
  onLoadMore,
  onCreateSite,
  stock,
  editableSiteIds,
  locations,
  onAddBottle,
  onOpenPhotos,
  photoCounts,
  onOpenBottle,
}: InventoryAreaProps): ReactElement {
  const { drinkStatusFilter, inventoryStatus } = controls;
  const queue = drinkStatusFilter === "queue";
  const winePage = page && "bottleCount" in page ? page : null;
  const visible = page?.data.length ?? 0;
  return (
    <section className="workspace inventory-workspace" aria-labelledby="inventory-title">
      <InventoryHeader
        queue={queue}
        status={inventoryStatus}
        canAdd={editableSiteIds.size > 0 && !queue && inventoryStatus === "in_stock"}
        onAddBottle={onAddBottle}
        onOpenPhotos={onOpenPhotos}
        photoCounts={photoCounts}
      />
      <div className="inventory-filters">
        <InventoryFilters
          controls={controls}
          sites={sites}
          locations={locations}
          facets={page?.facets}
        />
      </div>
      <div className="inventory-results">
        {winePage && winePage.totalCount > 1 ? (
          <p className="result-count">
            {countLabel(winePage.bottleCount, "bottle")} across{" "}
            {countLabel(winePage.totalCount, "wine")}
          </p>
        ) : null}
        {isLoading === true ? (
          <p role="status">Loading bottles…</p>
        ) : page === null ? null : page.data.length === 0 ? (
          <EmptyInventory inventoryStatus={inventoryStatus} onCreateSite={onCreateSite} />
        ) : "bottleCount" in page ? (
          <WineInventory
            wines={page.data}
            context={{
              stock: activeStock(stock, controls.filter),
              editableSiteIds,
              getAuthHeaders,
              inventoryPath,
              locations,
              sites,
              onOpenBottle,
              onRepeat,
              queue,
            }}
          />
        ) : (
          <StorageInventory
            onCheckRack={inventoryStatus === "in_stock" ? onCheckRack : undefined}
            getAuthHeaders={getAuthHeaders}
            editableSiteIds={editableSiteIds}
            stock={rackStock(stock, controls)}
            items={page.data.map(inventorySummaryItem)}
            locations={locations}
            onOpenBottle={onOpenBottle}
          />
        )}
        {page && (page.nextPageToken !== null || visible > 1) ? (
          <ReadPageStatus
            key={inventoryPath}
            getRevealFocusTarget={(index) => {
              const item = page?.data[index];
              if (item === undefined) return null;
              return (
                [...document.querySelectorAll<HTMLElement>(".inventory-workspace article")].find(
                  (element) =>
                    "id" in item
                      ? element.dataset["inventoryBottleIds"] === item.id
                      : element.dataset["wineId"] === item.wineVintageId,
                ) ?? null
              );
            }}
            itemLabel={winePage === null ? "bottles" : "wines"}
            totalCount={page.totalCount}
            visibleCount={visible}
            hasMore={page.nextPageToken !== null}
            isLoading={isLoadingMore}
            onLoadMore={onLoadMore}
          />
        ) : null}
      </div>
    </section>
  );
}

// While search is debouncing, the visible results still belong to the previous query.
function activeStock(stock: WineContext["stock"], query: string): WineContext["stock"] {
  return stock?.query === query ? stock : undefined;
}

function rackStock(stock: WineContext["stock"], controls: InventoryControls): WineContext["stock"] {
  if (
    controls.inventoryStatus !== "in_stock" ||
    controls.filter !== "" ||
    (controls.stockFilter ?? "") !== "" ||
    controls.drinkStatusFilter !== "" ||
    controls.varietalFilter !== ""
  )
    return undefined;
  return activeStock(stock, controls.filter);
}

function EmptyInventory({
  onCreateSite,
  inventoryStatus,
}: {
  readonly onCreateSite: InventoryAreaProps["onCreateSite"];
  readonly inventoryStatus: InventoryControls["inventoryStatus"];
}): ReactElement {
  return (
    <EmptyState
      actions={
        onCreateSite === undefined ? undefined : (
          <Button label="Create your first site" variant="primary" onClick={onCreateSite} />
        )
      }
      description={
        onCreateSite === undefined
          ? inventoryStatus === "consumed"
            ? "Bottles marked consumed appear here. Clear the active filters to see more."
            : inventoryStatus === "removed"
              ? "Bottles recorded as missing, given away, sold or broken appear here."
              : "Catalogue bottles with drink windows and locations, or clear the active filters."
          : "Create a site such as Home to start cataloguing your bottles. Storage locations are optional."
      }
      title={
        onCreateSite === undefined
          ? inventoryStatus === "consumed"
            ? "No matching consumed bottles"
            : inventoryStatus === "removed"
              ? "No matching removed bottles"
              : "No matching bottles"
          : "Start your cellar"
      }
    />
  );
}

function StorageInventory({
  onCheckRack,
  items,
  editableSiteIds,
  getAuthHeaders,
  stock,
  locations,
  onOpenBottle,
}: Pick<WineContext, "stock" | "getAuthHeaders" | "editableSiteIds"> & {
  readonly onCheckRack: InventoryAreaProps["onCheckRack"];
  readonly items: readonly InventorySummaryItem[];
  readonly locations: readonly LocationItem[];
  readonly onOpenBottle: (item: InventorySummaryItem) => void;
}): ReactElement {
  const sites = [
    ...new Map(
      items.map((item) => [item.siteId, { id: item.siteId, name: item.siteName }]),
    ).values(),
  ];
  const siteGroups = groupBy(
    items,
    (item) => item.siteId,
    (item) => siteLabel({ id: item.siteId, name: item.siteName }, sites),
  );
  return (
    <div className="inventory-groups">
      {siteGroups.map((siteGroup) => (
        <section className="inventory-group" key={siteGroup.key}>
          <div className="group-heading">
            <h3>{siteGroup.label}</h3>
            <span>{wineGroupSummary(siteGroup.items)}</span>
          </div>
          {groupBy(
            siteGroup.items,
            (item) => JSON.stringify(["location", item.storageLocationId]),
            (item) => storageLocationLabel(item, locations) ?? "No storage location",
            (item) => item.storageLocationId ?? item.siteId,
          ).map((locationGroup) => {
            const rackId = locationGroup.items[0]?.storageLocationId ?? null;
            return (
              <section className="nested-group" key={`${siteGroup.key}-${locationGroup.key}`}>
                <div className="nested-heading">
                  <h4>{locationGroup.label}</h4>
                  <span>{wineGroupSummary(locationGroup.items)}</span>
                </div>
                {onCheckRack && rackId !== null ? (
                  <Button
                    label="Check rack"
                    variant="ghost"
                    onClick={() => {
                      onCheckRack(rackId);
                    }}
                  />
                ) : null}
                {stock && editableSiteIds.has(siteGroup.key) ? (
                  <RackMove
                    siteId={siteGroup.key}
                    rackId={rackId}
                    label={`${siteGroup.label} / ${locationGroup.label}`}
                    locations={locations}
                    stock={stock}
                    getAuthHeaders={getAuthHeaders}
                  />
                ) : null}
                <div className="inventory-list">
                  {locationGroup.items.map((item) => (
                    <article
                      className="bottle-card"
                      key={item.id}
                      data-inventory-bottle-ids={item.id}
                      tabIndex={-1}
                    >
                      <div className="wine-heading">
                        <h5>{bottleTitle(item)}</h5>
                        <Badge
                          label={
                            item.status === "in_stock"
                              ? drinkLabel(item.drinkStatus)
                              : bottleStatusLabel(item.status)
                          }
                          variant={
                            item.status === "in_stock" ? badgeVariant(item.drinkStatus) : "neutral"
                          }
                        />
                      </div>
                      <p className="bottle-row-meta">
                        {[item.wineryName, item.positionHint, item.bottleNumber, bottleFacts(item)]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      {physicalStockStatus(item) === "" ? null : (
                        <p className="stock-status">{physicalStockStatus(item)}</p>
                      )}
                      <div className="card-actions">
                        <Button
                          label="View details"
                          variant="secondary"
                          onClick={() => {
                            onOpenBottle(item);
                          }}
                        />
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function groupBy(
  items: readonly InventorySummaryItem[],
  keyForItem: (item: InventorySummaryItem) => string,
  labelForItem: (item: InventorySummaryItem) => string,
  disambiguatorForItem: (item: InventorySummaryItem) => string = keyForItem,
): readonly {
  readonly key: string;
  readonly label: string;
  readonly items: readonly InventorySummaryItem[];
}[] {
  const groups = new Map<string, InventorySummaryItem[]>();
  for (const item of items) {
    const key = keyForItem(item);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [item]);
    } else {
      group.push(item);
    }
  }
  return [...groups.entries()]
    .map(([key, groupItems]) => ({
      key,
      label: groupItems[0] === undefined ? key : labelForItem(groupItems[0]),
      items: groupItems,
    }))
    .map((group, _, all) => ({
      ...group,
      label: all.some((candidate) => candidate.key !== group.key && candidate.label === group.label)
        ? `${group.label} (${group.items[0] === undefined ? group.key : disambiguatorForItem(group.items[0])})`
        : group.label,
    }))
    .toSorted((left, right) => left.label.localeCompare(right.label));
}

function wineGroupSummary(items: readonly InventorySummaryItem[]): string {
  return `${countLabel(items.length, "bottle")} shown`;
}
