import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  siteResourceSchema,
  storageLocationResourceSchema,
} from "../shared/catalogue-resources.ts";
import type { InventoryPage, WineInventoryPage } from "../shared/inventory-queries.ts";
import type { CatalogueSummary } from "../shared/catalogue-summary.ts";
import type { CapturePage, CaptureSummary } from "../shared/capture-read-resources.ts";
import type { InventoryRead } from "./useCatalogueUrlState.ts";
import { inventoryPageSchema } from "../shared/inventory-queries.ts";
import { catalogueSummarySchema } from "../shared/catalogue-summary.ts";

import { isProcessingCaptureStatus } from "../shared/capture-status.ts";
import { locationItems, type Area, type LocationItem, type SiteItem } from "./inventory-model.ts";
import {
  fetchCatalogueQuery,
  useReadPage,
  type AuthHeadersProvider,
  type RefreshResult,
  type ReadPageController,
} from "./useReadPage.ts";

const loadCapturePageSchema = async () =>
  (await import("../shared/capture-read-resources.ts")).capturePageSchema;

type CollectionName =
  | "inventory"
  | "locations"
  | "sites"
  | "captures"
  | "summary"
  | "capture-statuses";
export type MutationCompletion = {
  readonly refresh: "captures" | "catalogue";
  readonly successMessage: string;
  readonly receiptId?: string | undefined;
  readonly deletedSiteId?: string;
};
export type RefreshIssue = { readonly collection: CollectionName; readonly message: string };
type Options = {
  readonly area: Area;
  readonly inventoryRead: InventoryRead;
  readonly captureView: "action" | "all";
};
const defaultOptions: Options = {
  area: "inventory",
  inventoryRead: { path: "/api/bottles?limit=50", schema: inventoryPageSchema },
  captureView: "action",
};
const emptySites: readonly SiteItem[] = [];
const emptySummary = {
  inStockBottleCount: 0,
  drinkQueueBottleCount: 0,
  captures: { actionable: 0, processing: 0, imported: 0 },
};
const lightNames = ["locations", "sites", "summary"] as const;
type LightName = (typeof lightNames)[number];

// Counts for the location picker come from both directories. Invalidate them
// with changed stock, never just because the user changed a search or filter.
function inventoryRequests(
  load: (name: LightName) => Promise<RefreshResult>,
  refresh: () => Promise<RefreshResult>,
) {
  return [load("locations"), load("sites"), refresh()];
}

export type CatalogueOperation = {
  readonly setStatus: (message: string) => void;
  readonly completeMutation: (completion: MutationCompletion) => Promise<void>;
};

type CatalogueController = {
  readonly inventory: ReadPageController<InventoryPage | WineInventoryPage>;
  readonly capturePage: ReadPageController<CapturePage>;
  readonly captures: readonly CaptureSummary[];
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly sitesLoaded: boolean;
  readonly summary: CatalogueSummary;
  readonly beginOperation: () => CatalogueOperation;
  readonly isLoading: boolean;
  readonly refreshIssues: readonly RefreshIssue[];
  readonly refreshSites: () => Promise<void>;
  readonly retryRefresh: (collection?: CollectionName) => Promise<void>;
  readonly status: string;
  readonly receiptId: string | undefined;
  readonly trackPendingCapture: (id: string) => void;
};

/** Shared ownership is limited to small navigation resources, mutation feedback, and known work. */
export function useCatalogue(
  getAuthHeaders: AuthHeadersProvider,
  options: Options = defaultOptions,
): CatalogueController {
  const [locations, setLocations] = useState<readonly LocationItem[]>([]);
  const [sites, setSites] = useState<readonly SiteItem[] | null>(null);
  const [summary, setSummary] = useState(emptySummary);
  const [isLoadingShared, setIsLoadingShared] = useState(true);
  const [receiptId, setReceiptId] = useState<string>();
  const [status, setStatusValue] = useState("Loading cellar data...");
  const [issues, setIssues] = useState<Partial<Record<CollectionName, string>>>({});
  const versions = useRef({ locations: 0, sites: 0, summary: 0, statuses: 0 });
  const nextOperation = useRef(0);
  const displayedOperation = useRef(0);
  const auth = useRef(getAuthHeaders);
  auth.current = getAuthHeaders;
  const inventory = useReadPage<InventoryPage | WineInventoryPage>({
    active: options.area === "inventory",
    getAuthHeaders,
    ...options.inventoryRead,
    requireStablePages: true,
  });
  const latestInventoryRefresh = useRef(inventory.refresh);
  const capturePage = useReadPage({
    active: options.area === "captures",
    getAuthHeaders,
    path: `/api/bottle-captures?view=${options.captureView}&limit=50`,
    schema: loadCapturePageSchema,
  });
  const latestCaptureRefresh = useRef(capturePage.refresh);
  useLayoutEffect(() => {
    latestInventoryRefresh.current = inventory.refresh;
    latestCaptureRefresh.current = capturePage.refresh;
  }, [inventory.refresh, capturePage.refresh]);
  const knownPending = useRef(new Map<string, string>());
  const pollOffset = useRef(0);
  const hasLoadedSummary = useRef(false);
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  const [pendingVersion, setPendingVersion] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setIssue = useCallback((name: CollectionName, message: string | undefined): void => {
    setIssues((current) => ({ ...current, [name]: message }));
  }, []);
  const loadLight = useCallback(
    async function load(name: LightName, invalidateInventory = false): Promise<RefreshResult> {
      versions.current[name] += 1;
      const version = versions.current[name];
      const current = () =>
        mounted.current && auth.current === getAuthHeaders && version === versions.current[name];
      try {
        const path =
          name === "locations"
            ? "/api/storage-locations"
            : name === "sites"
              ? "/api/sites"
              : "/api/catalogue-summary";
        const response = await fetch(path, { headers: await getAuthHeaders() });
        if (!response.ok) throw new Error("Read failed");
        const payload: unknown = await response.json();
        if (name === "locations") {
          const data = z
            .object({ data: z.array(storageLocationResourceSchema) })
            .parse(payload).data;
          if (current()) setLocations(locationItems(data));
        } else if (name === "sites") {
          const data = z.object({ data: z.array(siteResourceSchema) }).parse(payload).data;
          if (current()) setSites(data);
        } else {
          const data = catalogueSummarySchema.parse(payload).data;
          if (current()) {
            if (
              invalidateInventory &&
              hasLoadedSummary.current &&
              (summaryRef.current.captures.processing > data.captures.processing ||
                summaryRef.current.captures.imported !== data.captures.imported)
            )
              void Promise.allSettled(inventoryRequests(load, latestInventoryRefresh.current));
            hasLoadedSummary.current = true;
            summaryRef.current = data;
            setSummary(data);
          }
        }
        if (!current()) return "superseded";
        setIssue(name, undefined);
        return "refreshed";
      } catch (cause) {
        if (!current()) return "superseded";
        setIssue(
          name,
          `${name === "locations" ? "Locations" : name === "sites" ? "Sites" : "Cellar summary"} could not be refreshed. Try again.`,
        );
        throw cause;
      }
    },
    [getAuthHeaders, setIssue],
  );
  const refreshSites = useCallback(async () => {
    if (!mounted.current || auth.current !== getAuthHeaders) return;
    try {
      await loadLight("sites");
    } catch {
      // The directory keeps its last good data and owns its retry warning.
    }
  }, [getAuthHeaders, loadLight]);
  const previousArea = useRef(options.area);
  useEffect(() => {
    // Initial sign-in already reads sites. A returning viewer can still read
    // captures even after losing permission to edit them.
    if (options.area === "captures" && previousArea.current !== "captures") void refreshSites();
    previousArea.current = options.area;
  }, [options.area, refreshSites]);
  // Order messages by when the operation started. A cancelled read that
  // never posts a message must not suppress a pending write's final status.
  const beginOperation = useCallback((): CatalogueOperation => {
    const active = () => mounted.current && auth.current === getAuthHeaders;
    nextOperation.current += 1;
    const version = nextOperation.current;
    const setStatus = (message: string, receipt?: string) => {
      if (!active() || version < displayedOperation.current) return;
      displayedOperation.current = version;
      setReceiptId(receipt);
      setStatusValue(message);
    };
    return {
      setStatus,
      async completeMutation({ refresh, successMessage, deletedSiteId, receiptId: received }) {
        if (!active()) return;
        // A confirmed deletion supersedes cached write access even if the next read fails.
        if (deletedSiteId !== undefined)
          setSites((current) => current?.filter((site) => site.id !== deletedSiteId) ?? null);
        // Inactive page controllers skip their reads.
        const requests: Promise<unknown>[] = [loadLight("summary"), latestCaptureRefresh.current()];
        if (refresh === "catalogue")
          requests.push(...inventoryRequests(loadLight, latestInventoryRefresh.current));
        const results = await Promise.allSettled(requests);
        setStatus(
          results.some((result) => result.status === "rejected")
            ? successMessage + " Latest data could not be refreshed."
            : successMessage,
          received,
        );
      },
    };
  }, [getAuthHeaders, loadLight]);
  const trackPendingCapture = useCallback(
    (id: string): void => {
      if (!mounted.current || auth.current !== getAuthHeaders) return;
      versions.current.statuses += 1;
      knownPending.current.set(id, "pending");
      setPendingVersion((value) => value + 1);
    },
    [getAuthHeaders],
  );
  useEffect(() => {
    for (const capture of capturePage.page?.data ?? []) {
      if (isProcessingCaptureStatus(capture.status))
        knownPending.current.set(capture.id, `${capture.status}:${capture.updatedAt}`);
    }
    setPendingVersion((value) => value + 1);
  }, [capturePage.page]);

  const pollCaptures = useCallback(async (): Promise<void> => {
    if (document.visibilityState === "hidden") return;
    if (knownPending.current.size === 0) {
      if (summaryRef.current.captures.processing > 0) await loadLight("summary", true);
      return;
    }
    versions.current.statuses += 1;
    const version = versions.current.statuses;
    const current = () =>
      mounted.current && auth.current === getAuthHeaders && version === versions.current.statuses;
    const pendingIds = [...knownPending.current.keys()];
    const start = pollOffset.current % pendingIds.length;
    const ids = [...pendingIds.slice(start), ...pendingIds.slice(0, start)].slice(0, 100);
    pollOffset.current = start + ids.length;
    try {
      const snapshots = [];
      const query = new URLSearchParams(ids.map((id) => ["captureId", id]));
      const response = await fetchCatalogueQuery(
        new URL(`/api/bottle-capture-statuses?${query.toString()}`, window.location.origin),
        await getAuthHeaders(),
      );
      if (!response.ok) throw new Error("Capture status read failed");
      const { captureStatusPageSchema } = await import("../shared/capture-read-resources.ts");
      snapshots.push(...captureStatusPageSchema.parse(await response.json()).data);
      if (!current()) return;
      const byId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));
      let invalidateInventory = false;
      let changed = false;
      for (const id of ids) {
        const snapshot = byId.get(id);
        if (snapshot === undefined) {
          knownPending.current.delete(id);
          invalidateInventory = true;
          changed = true;
        } else {
          const next = `${snapshot.status}:${snapshot.updatedAt}`;
          changed ||= knownPending.current.get(id) !== next;
          if (snapshot.status === "imported") {
            invalidateInventory = true;
          }
          if (isProcessingCaptureStatus(snapshot.status)) knownPending.current.set(id, next);
          else knownPending.current.delete(id);
        }
      }
      setIssue("capture-statuses", undefined);
      setPendingVersion((value) => value + 1);
      const requests: Promise<unknown>[] = [loadLight("summary", !invalidateInventory)];
      if (changed) requests.push(latestCaptureRefresh.current());
      if (invalidateInventory)
        requests.push(...inventoryRequests(loadLight, latestInventoryRefresh.current));
      await Promise.allSettled(requests);
    } catch (cause) {
      if (!current()) return;
      setIssue("capture-statuses", "Capture progress could not be refreshed. Try again.");
      throw cause;
    }
  }, [getAuthHeaders, loadLight, setIssue]);
  useEffect(() => {
    let stopped = false;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll(): Promise<void> {
      if (stopped || pending) return;
      pending = true;
      try {
        await pollCaptures();
      } catch {
        /* Keep the retry warning and known IDs. */
      } finally {
        pending = false;
        if (
          !stopped &&
          (knownPending.current.size > 0 || summaryRef.current.captures.processing > 0)
        )
          timer = setTimeout(() => {
            void poll();
          }, 5_000);
      }
    }
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") {
        clearTimeout(timer);
        void poll();
      }
    };
    if (knownPending.current.size > 0 || summary.captures.processing > 0) {
      timer = setTimeout(() => {
        void poll();
      }, 5_000);
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pendingVersion, pollCaptures, summary.captures.processing]);
  useEffect(() => {
    const { setStatus } = beginOperation();
    setIsLoadingShared(true);
    setLocations([]);
    setSites(null);
    setSummary(emptySummary);
    setIssues({});
    knownPending.current.clear();
    hasLoadedSummary.current = false;
    void (async () => {
      const results = await Promise.allSettled(lightNames.map(async (name) => loadLight(name)));
      if (auth.current !== getAuthHeaders || !mounted.current) return;
      setIsLoadingShared(false);
      setStatus(
        results.some((result) => result.status === "rejected")
          ? "Could not load cellar data. Try refreshing."
          : "",
      );
    })();
    return () => {
      for (const name of lightNames) versions.current[name] += 1;
      versions.current.statuses += 1;
    };
  }, [beginOperation, getAuthHeaders, loadLight]);
  const retryRefresh = useCallback(
    async (collection?: CollectionName): Promise<void> => {
      const { setStatus } = beginOperation();
      setStatus("Refreshing latest data...");
      const retryInventory =
        inventory.error !== null && (collection === undefined || collection === "inventory");
      const requests: Promise<unknown>[] = lightNames
        .filter(
          (name) =>
            retryInventory ||
            (issues[name] !== undefined && (collection === undefined || collection === name)),
        )
        .map(async (name) => loadLight(name));
      if (retryInventory) requests.push(inventory.refresh());
      if (capturePage.error !== null && (collection === undefined || collection === "captures"))
        requests.push(capturePage.refresh());
      if (
        issues["capture-statuses"] !== undefined &&
        (collection === undefined || collection === "capture-statuses")
      )
        requests.push(pollCaptures());
      const results = await Promise.allSettled(requests);
      setStatus(
        results.some((result) => result.status === "rejected")
          ? "Latest data is still unavailable. Try refreshing again."
          : "Latest data refreshed.",
      );
    },
    [
      beginOperation,
      capturePage.error,
      capturePage.refresh,
      inventory.error,
      inventory.refresh,
      issues,
      loadLight,
      pollCaptures,
    ],
  );
  const collectionNames: readonly CollectionName[] = [
    "inventory",
    "captures",
    "locations",
    "sites",
    "summary",
    "capture-statuses",
  ];
  const refreshIssues: RefreshIssue[] = collectionNames.flatMap((collection) => {
    const message = issues[collection];
    return message === undefined ? [] : [{ collection, message }];
  });
  if (inventory.error !== null && options.area === "inventory")
    refreshIssues.push({
      collection: "inventory",
      message: inventory.error,
    });
  if (capturePage.error !== null && options.area === "captures")
    refreshIssues.push({
      collection: "captures",
      message: "Captures could not be refreshed. Try again.",
    });
  return {
    inventory,
    capturePage,
    captures: capturePage.page?.data ?? [],
    beginOperation,
    isLoading: isLoadingShared || inventory.isLoading,
    locations,
    sites: sites ?? emptySites,
    sitesLoaded: sites !== null,
    summary,
    refreshIssues,
    refreshSites,
    retryRefresh,
    status,
    receiptId,
    trackPendingCapture,
  };
}
