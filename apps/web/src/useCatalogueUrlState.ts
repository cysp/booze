import { useCallback, useEffect, useRef, useState } from "react";

import { captureLinkFromHash, type CaptureLink } from "../shared/capture-link.ts";
import { drinkStatuses, type DrinkStatus } from "../shared/drink-status.ts";
import {
  inventoryStatusSchema,
  type InventoryStatus,
  inventoryPageSchema,
  wineInventoryPageSchema,
} from "../shared/inventory-queries.ts";
import type { Area, InventoryGrouping } from "./inventory-model.ts";

type StockFilter = "" | "reserved" | "put-away";
type DrinkStatusFilter = "" | "queue" | DrinkStatus;

export type CatalogueUrlState = {
  readonly area: Area;
  readonly linkedCapture?: CaptureLink;
  readonly drinkStatusFilter: DrinkStatusFilter;
  readonly filter: string;
  readonly stockFilter?: StockFilter;
  readonly grouping: InventoryGrouping;
  readonly inventoryStatus: InventoryStatus;
  readonly storageLocationIdFilter: string;
  readonly siteIdFilter: string;
  readonly varietalFilter: string;
};

export type CatalogueUrlController = CatalogueUrlState & {
  readonly openPutAway: () => void;
  readonly setStockFilter?: (value: StockFilter) => void;
  readonly openDrinkQueue: () => void;
  readonly setArea: (value: Area) => void;
  readonly setDrinkStatusFilter: (value: string) => void;
  readonly setFilter: (value: string) => void;
  readonly setGrouping: (value: InventoryGrouping) => void;
  readonly setInventoryStatus: (value: CatalogueUrlState["inventoryStatus"]) => void;
  readonly setSiteIdFilter: (value: string) => void;
  readonly setStorageLocationIdFilter: (value: string) => void;
  readonly setVarietalFilter: (value: string) => void;
};

const defaultState: CatalogueUrlState = {
  area: "inventory",
  drinkStatusFilter: "",
  filter: "",
  stockFilter: "",
  grouping: "winery",
  inventoryStatus: "in_stock",
  storageLocationIdFilter: "",
  siteIdFilter: "",
  varietalFilter: "",
};

const catalogueFragmentPrefix = "#catalogue?";
const largeFilterParameters = ["q", "varietal", "siteId", "storageLocationId"] as const;

function expandCatalogueUrl(url: URL): URL {
  const next = new URL(url);
  if (!next.hash.startsWith(catalogueFragmentPrefix)) return next;
  const fragment = new URLSearchParams(next.hash.slice(catalogueFragmentPrefix.length));
  for (const key of largeFilterParameters) {
    const value = fragment.get(key);
    if (value !== null) next.searchParams.set(key, value);
  }
  next.hash = fragment.get("anchor") ?? "";
  return next;
}

export function catalogueStateFromUrl(input: URL): CatalogueUrlState {
  const url = expandCatalogueUrl(input);
  const area = url.searchParams.get("area");
  const stock = url.searchParams.get("stock");
  const grouping = url.searchParams.get("grouping");
  const status = url.searchParams.get("status");
  const inventoryStatus = inventoryStatusSchema.safeParse(status).data ?? "in_stock";
  const linkedCapture = area === "captures" ? captureLinkFromHash(url.hash) : undefined;
  return {
    ...(linkedCapture ? { linkedCapture } : {}),
    area: area === "captures" || area === "management" ? area : "inventory",
    drinkStatusFilter:
      inventoryStatus === "in_stock" ? parseDrinkStatus(url.searchParams.get("drink")) : "",
    stockFilter:
      inventoryStatus === "in_stock" && (stock === "reserved" || stock === "put-away") ? stock : "",
    filter: url.searchParams.get("q") ?? "",
    grouping: grouping === "storage" ? "storage" : "winery",
    inventoryStatus,
    storageLocationIdFilter: url.searchParams.get("storageLocationId") ?? "",
    siteIdFilter: url.searchParams.get("siteId") ?? "",
    varietalFilter: url.searchParams.get("varietal") ?? "",
  };
}

export function catalogueUrlWithState(url: URL, state: CatalogueUrlState): URL {
  const next = expandCatalogueUrl(url);
  if (!state.linkedCapture && captureLinkFromHash(next.hash)) next.hash = "";
  setOptionalParameter(next, "area", state.area, defaultState.area);
  setOptionalParameter(next, "grouping", state.grouping, defaultState.grouping);
  setOptionalParameter(next, "stock", state.stockFilter ?? "");
  setOptionalParameter(next, "status", state.inventoryStatus, defaultState.inventoryStatus);
  setOptionalParameter(next, "q", state.filter);
  setOptionalParameter(next, "varietal", state.varietalFilter);
  setOptionalParameter(next, "storageLocationId", state.storageLocationIdFilter);
  setOptionalParameter(next, "siteId", state.siteIdFilter);
  next.searchParams.delete("location");
  setOptionalParameter(
    next,
    "drink",
    state.inventoryStatus === "in_stock" ? state.drinkStatusFilter : "",
  );
  if (next.href.length - next.hash.length >= 16 * 1024) {
    const fragment = new URLSearchParams();
    if (next.hash) fragment.set("anchor", next.hash);
    for (const key of largeFilterParameters) {
      const value = next.searchParams.get(key);
      if (value !== null) {
        fragment.set(key, value);
        next.searchParams.delete(key);
      }
    }
    next.hash = catalogueFragmentPrefix + fragment.toString();
  }
  return next;
}

export type InventoryRead = {
  readonly path: string;
  readonly schema: typeof inventoryPageSchema | typeof wineInventoryPageSchema;
};

export function inventoryRead(state: CatalogueUrlState, query = state.filter): InventoryRead {
  const parameters = new URLSearchParams({ limit: "50", status: state.inventoryStatus });
  if (
    state.stockFilter !== undefined &&
    state.stockFilter !== "" &&
    state.inventoryStatus === "in_stock"
  )
    parameters.set("stock", state.stockFilter);
  if (state.filter !== "" && query !== "") parameters.set("query", query);
  if (state.siteIdFilter !== "") parameters.set("siteId", state.siteIdFilter);
  if (state.storageLocationIdFilter !== "")
    parameters.set("storageLocationId", state.storageLocationIdFilter);
  if (state.varietalFilter !== "") parameters.set("grapeVariety", state.varietalFilter);
  if (state.inventoryStatus === "in_stock" && state.drinkStatusFilter !== "") {
    if (state.drinkStatusFilter === "queue") parameters.set("drinkQueue", "true");
    else parameters.set("drinkStatus", state.drinkStatusFilter);
  }
  return state.grouping === "storage" && state.drinkStatusFilter !== "queue"
    ? { path: `/api/bottles?${parameters}`, schema: inventoryPageSchema }
    : { path: `/api/wine-inventory?${parameters}`, schema: wineInventoryPageSchema };
}

export function useCatalogueUrlState(): CatalogueUrlController {
  const [state, setState] = useState(() => catalogueStateFromUrl(new URL(window.location.href)));
  const stateRef = useRef(state);

  useEffect(() => {
    const readHistory = (): void => {
      const next = catalogueStateFromUrl(new URL(window.location.href));
      stateRef.current = next;
      setState(next);
    };
    window.addEventListener("hashchange", readHistory);
    window.addEventListener("popstate", readHistory);
    return () => {
      window.removeEventListener("hashchange", readHistory);
      window.removeEventListener("popstate", readHistory);
    };
  }, []);

  const update = useCallback(
    (changes: Partial<CatalogueUrlState>, historyMode: "push" | "replace"): void => {
      const current = stateRef.current;
      const next = { ...current, ...changes };
      if (changes.area !== undefined) delete next.linkedCapture;
      if (next.siteIdFilter !== "" && next.siteIdFilter !== current.siteIdFilter)
        next.storageLocationIdFilter = "";
      if (next.inventoryStatus !== "in_stock") {
        next.drinkStatusFilter = "";
        next.stockFilter = "";
      }
      if (next.drinkStatusFilter === "queue" && next.stockFilter === "reserved")
        next.stockFilter = "";
      stateRef.current = next;
      setState(next);
      const nextUrl = catalogueUrlWithState(new URL(window.location.href), next);
      window.history[historyMode === "push" ? "pushState" : "replaceState"](null, "", nextUrl);
    },
    [],
  );

  return {
    ...state,
    openPutAway() {
      update({ ...defaultState, stockFilter: "put-away" }, "push");
    },
    setStockFilter(stockFilter) {
      update({ stockFilter }, "replace");
    },
    openDrinkQueue: (): void => {
      update(
        { ...defaultState, grouping: stateRef.current.grouping, drinkStatusFilter: "queue" },
        "push",
      );
    },
    setArea: (value: Area): void => {
      update({ area: value }, "push");
    },
    setDrinkStatusFilter: (value: string): void => {
      update(
        { drinkStatusFilter: parseDrinkStatus(value) },
        stateRef.current.drinkStatusFilter === "queue" ? "push" : "replace",
      );
    },
    setFilter: (value: string): void => {
      update({ filter: value }, "replace");
    },
    setGrouping: (value: InventoryGrouping): void => {
      update({ grouping: value }, "push");
    },
    setInventoryStatus: (value: CatalogueUrlState["inventoryStatus"]): void => {
      update({ inventoryStatus: value }, "push");
    },
    setSiteIdFilter: (value: string): void => {
      update({ siteIdFilter: value }, "replace");
    },
    setStorageLocationIdFilter: (value: string): void => {
      update({ storageLocationIdFilter: value }, "replace");
    },
    setVarietalFilter: (value: string): void => {
      update({ varietalFilter: value }, "replace");
    },
  };
}

function parseDrinkStatus(value: string | null): DrinkStatusFilter {
  if (value === "queue") return value;
  return drinkStatuses.find((status) => status === value) ?? "";
}

function setOptionalParameter(url: URL, key: string, value: string, defaultValue = ""): void {
  if (value === defaultValue) {
    url.searchParams.delete(key);
  } else {
    url.searchParams.set(key, value);
  }
}
