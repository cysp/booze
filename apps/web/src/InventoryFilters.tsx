import { Button } from "@astryxdesign/core/Button";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMemo, useState, type ReactElement } from "react";
import type { InventoryPage } from "../shared/inventory-queries.ts";
import { drinkStatuses } from "../shared/drink-status.ts";
import { drinkLabel, siteLabel, type LocationItem, type SiteItem } from "./inventory-model.ts";
import type { CatalogueUrlController } from "./useCatalogueUrlState.ts";

export type InventoryControls = Omit<
  CatalogueUrlController,
  "area" | "setArea" | "openDrinkQueue" | "linkedCapture"
>;

export function InventoryFilters({
  controls,
  sites,
  locations,
  facets,
}: {
  readonly controls: InventoryControls;
  readonly sites: readonly SiteItem[];
  readonly locations: readonly LocationItem[];
  readonly facets: InventoryPage["facets"] | undefined;
}): ReactElement {
  const {
    drinkStatusFilter,
    filter,
    grouping,
    inventoryStatus,
    storageLocationIdFilter,
    siteIdFilter,
    varietalFilter,
    setDrinkStatusFilter,
    setFilter,
    setGrouping,
    setInventoryStatus,
    setStorageLocationIdFilter,
    setSiteIdFilter,
    setVarietalFilter,
  } = controls;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const queue = drinkStatusFilter === "queue";
  const varietalOptions = facets?.grapeVarieties ?? [];
  const locationOptions = useMemo(
    () =>
      locations
        .filter((location) => siteIdFilter === "" || location.siteId === siteIdFilter)
        .map((location) => ({
          value: location.id,
          label: `${siteLabel({ id: location.siteId, name: location.siteName }, sites)} / ${location.label}`,
        })),
    [locations, sites, siteIdFilter],
  );
  const siteOptions = useMemo(
    () => sites.map((site) => ({ label: siteLabel(site, sites), value: site.id })),
    [sites],
  );
  const drinkStatusOptions = useMemo(
    () =>
      drinkStatuses
        .filter(
          (value) => value === drinkStatusFilter || facets?.drinkStatuses.includes(value) === true,
        )
        .map((value) => ({
          label: drinkLabel(value),
          value,
        })),
    [facets?.drinkStatuses, drinkStatusFilter],
  );

  const activeFilters = [
    {
      value: siteIdFilter,
      label: siteOptions.find((item) => item.value === siteIdFilter)?.label ?? "Site",
      clear: setSiteIdFilter,
    },
    {
      value: storageLocationIdFilter,
      label:
        locationOptions.find((item) => item.value === storageLocationIdFilter)?.label ?? "Location",
      clear: setStorageLocationIdFilter,
    },
    { value: varietalFilter, label: varietalFilter, clear: setVarietalFilter },
    {
      value: drinkStatusFilter,
      label: queue
        ? "Drink queue"
        : (drinkStatusOptions.find((item) => item.value === drinkStatusFilter)?.label ??
          "Drink status"),
      clear: setDrinkStatusFilter,
    },
  ].filter((entry) => entry.value !== "");

  return (
    <>
      <TextInput
        autoComplete="off"
        hasClear
        htmlName="inventorySearch"
        label="Search bottles"
        placeholder="Site, location, wine, or grape"
        startIcon="search"
        value={filter}
        onChange={setFilter}
      />
      <button
        className="filter-toggle"
        type="button"
        aria-controls="inventory-options"
        aria-expanded={filtersOpen}
        onClick={() => {
          setFiltersOpen(!filtersOpen);
        }}
      >
        <strong>{filtersOpen ? "Hide filters" : "Filters"}</strong>
        <span>
          {inventoryStatus === "consumed" ? "Consumed" : "In stock"} ·{" "}
          {queue ? "Urgency" : grouping === "storage" ? "Storage" : "Wines"}
        </span>
      </button>
      <div
        id="inventory-options"
        className={filtersOpen ? "inventory-options open" : "inventory-options"}
      >
        <div className="inventory-controls">
          <SegmentedControl
            label="Inventory status"
            value={inventoryStatus}
            onChange={(value: string) => {
              if (value === "in_stock" || value === "consumed") {
                setInventoryStatus(value);
              }
            }}
          >
            <SegmentedControlItem label="In stock" value="in_stock" />
            <SegmentedControlItem label="Consumed" value="consumed" />
          </SegmentedControl>
          {queue ? null : (
            <SegmentedControl
              label="Inventory grouping"
              value={grouping}
              onChange={(value: string) => {
                if (value === "winery" || value === "storage") {
                  setGrouping(value);
                }
              }}
            >
              <SegmentedControlItem label="Wines" value="winery" />
              <SegmentedControlItem label="Storage" value="storage" />
            </SegmentedControl>
          )}
        </div>

        <div className="filter-row" aria-label="Inventory filters">
          <Selector
            hasClear
            htmlName="varietalFilter"
            label="Varietal"
            options={varietalOptions.map((varietal) => ({ label: varietal, value: varietal }))}
            placeholder="All varietals"
            value={varietalFilter}
            onChange={(value: string | null) => {
              setVarietalFilter(value ?? "");
            }}
          />
          <Selector
            hasClear
            htmlName="siteIdFilter"
            label="Site"
            options={[...siteOptions]}
            placeholder="All sites"
            value={siteIdFilter}
            onChange={(value: string | null) => {
              setSiteIdFilter(value ?? "");
            }}
          />
          <Selector
            hasClear
            htmlName="storageLocationIdFilter"
            label="Location"
            options={[...locationOptions]}
            placeholder="All locations"
            value={storageLocationIdFilter}
            onChange={(value: string | null) => {
              setStorageLocationIdFilter(value ?? "");
            }}
          />
          {inventoryStatus === "in_stock" ? (
            <Selector
              hasClear
              htmlName="drinkStatusFilter"
              label="Drink status"
              options={[{ label: "Drink queue", value: "queue" }, ...drinkStatusOptions]}
              placeholder="All statuses"
              value={drinkStatusFilter}
              onChange={(value: string | null) => {
                setDrinkStatusFilter(value ?? "");
              }}
            />
          ) : null}
        </div>
      </div>
      {activeFilters.length === 0 ? null : (
        <div className="active-filters">
          {activeFilters.map(({ label, clear }, index) => (
            <button
              key={index}
              type="button"
              aria-label={`Remove filter ${label}`}
              onClick={() => {
                clear("");
              }}
            >
              {label} ×
            </button>
          ))}
        </div>
      )}
      {queue ? (
        <div className="queue-review">
          <span>Past window first, then drink soon and ready now.</span>
          <Button
            label="Review missing windows"
            variant="ghost"
            onClick={() => {
              setDrinkStatusFilter("unknown");
            }}
          />
        </div>
      ) : null}
    </>
  );
}
