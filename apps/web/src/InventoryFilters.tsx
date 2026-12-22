import { Button } from "@astryxdesign/core/Button";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMemo, useState, type ReactElement } from "react";
import { CellarIcon } from "./CellarIcon.tsx";
import { inventoryStatusSchema, type InventoryPage } from "../shared/inventory-queries.ts";
import { drinkStatuses } from "../shared/drink-status.ts";
import { drinkLabel } from "./inventory-model.ts";
import type { CatalogueUrlController, LocationScope } from "./useCatalogueUrlState.ts";

export type InventoryControls = Omit<
  CatalogueUrlController,
  | "area"
  | "setArea"
  | "openDrinkQueue"
  | "openPutAway"
  | "linkedCapture"
  | keyof LocationScope
  | "setLocationScope"
>;

function filterLabel(
  options: readonly { readonly label: string; readonly value: string }[],
  value: string,
  fallback: string,
): string {
  return options.find((option) => option.value === value)?.label ?? fallback;
}

export function InventoryFilters({
  controls,
  facets,
}: {
  readonly controls: InventoryControls;
  readonly facets: InventoryPage["facets"] | undefined;
}): ReactElement {
  const {
    drinkStatusFilter,
    filter,
    grouping,
    inventoryStatus,
    varietalFilter,
    setDrinkStatusFilter,
    setFilter,
    setGrouping,
    setInventoryStatus,
    setVarietalFilter,
  } = controls;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const queue = drinkStatusFilter === "queue";
  const varietalOptions = facets?.grapeVarieties ?? [];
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
      value: controls.stockFilter ?? "",
      label: controls.stockFilter === "reserved" ? "Reserved" : "Needs putting away",
      clear: () => {
        controls.setStockFilter?.("");
      },
    },
    { value: varietalFilter, label: varietalFilter, clear: setVarietalFilter },
    {
      value: queue ? "" : drinkStatusFilter,
      label: filterLabel(drinkStatusOptions, drinkStatusFilter, "Drink status"),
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
        placeholder="Wine, rack, grape or bottle number"
        startIcon="search"
        value={filter}
        onChange={setFilter}
      />
      <div className="inventory-modes">
        {queue ? (
          <Button
            label="Review missing windows"
            variant="ghost"
            onClick={() => {
              setFiltersOpen(false);
              setDrinkStatusFilter("unknown");
            }}
          />
        ) : (
          <SegmentedControl
            layout="fill"
            label="Inventory grouping"
            value={grouping}
            onChange={(value: string) => {
              if (value === "winery" || value === "storage") {
                setGrouping(value);
              }
            }}
          >
            <SegmentedControlItem label="Wines" value="winery" />
            <SegmentedControlItem label="By location" value="storage" />
          </SegmentedControl>
        )}
        <button
          className="filter-toggle"
          type="button"
          aria-controls="inventory-options"
          aria-expanded={filtersOpen}
          onClick={() => {
            setFiltersOpen(!filtersOpen);
          }}
        >
          <strong className="filter-label">
            <CellarIcon name="filters" />
            Filters
          </strong>
          <CellarIcon name="chevron" />
        </button>
      </div>
      <div
        id="inventory-options"
        className={filtersOpen ? "inventory-options open" : "inventory-options"}
      >
        <div className="inventory-controls">
          <SegmentedControl
            layout="fill"
            label="Inventory status"
            value={inventoryStatus}
            onChange={(value: string) => {
              setInventoryStatus(inventoryStatusSchema.parse(value));
            }}
          >
            <SegmentedControlItem label="In stock" value="in_stock" />
            <SegmentedControlItem label="Consumed" value="consumed" />
            <SegmentedControlItem label="Removed" value="removed" />
          </SegmentedControl>
        </div>

        <div className="filter-row" aria-label="Inventory filters">
          {inventoryStatus === "in_stock" && controls.setStockFilter ? (
            <Selector
              hasClear
              htmlName="stockFilter"
              label="Stock"
              options={[
                { label: "Needs putting away", value: "put-away" },
                ...(queue ? [] : [{ label: "Reserved", value: "reserved" }]),
              ]}
              placeholder="All stock"
              value={controls.stockFilter ?? ""}
              onChange={(value) => {
                controls.setStockFilter?.(
                  value === "reserved" || value === "put-away" ? value : "",
                );
              }}
            />
          ) : null}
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
        {queue ? (
          <div className="queue-order">Past window first, then drink soon and ready now.</div>
        ) : null}
      </div>
      {activeFilters.length === 0 ? null : (
        <div className="active-filters">
          {activeFilters.map(({ label, clear }, index) => (
            <button
              className="filter-chip"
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
    </>
  );
}
