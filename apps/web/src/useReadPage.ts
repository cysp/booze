import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";

export type AuthHeadersProvider = () => Promise<Record<string, string>>;
export type RefreshResult = "refreshed" | "superseded";
type ReadPage = {
  readonly data: readonly {
    readonly id?: string;
    readonly captureId?: string | null;
    readonly wineVintageId?: string;
    readonly bottleCount?: number;
  }[];
  readonly totalCount: number;
  readonly bottleCount?: number;
  readonly nextPageToken: string | null;
};

type ReadQuery = { readonly path: string; readonly getAuthHeaders: AuthHeadersProvider };
type CachedPage<Page> = ReadQuery & { readonly page: Page };
type PageResult<Page> =
  | { readonly status: "loaded"; readonly cached: CachedPage<Page> }
  | {
      readonly status: "failed" | "changed";
      readonly query: ReadQuery;
      readonly cached: CachedPage<Page> | null;
    };

export type ReadPageController<Page> = {
  readonly page: Page | null;
  readonly error: string | null;
  readonly pageChanged: boolean;
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly refresh: () => Promise<RefreshResult>;
  readonly loadMore: () => Promise<RefreshResult>;
};

// The Worker limits the whole request URL to 16 KiB. Legacy stored IDs can
// exceed that once encoded in a continuation token or a list of capture IDs.
const maximumUrlLength = 16 * 1024;
function privateBottleRead(path: string): boolean {
  return (
    path === "/api/receipts" ||
    path === "/api/label-evidence" ||
    path === "/api/bottles/history" ||
    path === "/api/bottles/wine-changes"
  );
}

export async function fetchCatalogueQuery(
  url: URL,
  headers: Record<string, string>,
): Promise<Response> {
  const postOnly = privateBottleRead(url.pathname);
  if (!postOnly && url.href.length < maximumUrlLength)
    return fetch(url.pathname + url.search, { headers });
  const body =
    url.pathname === "/api/bottle-capture-statuses"
      ? { captureIds: url.searchParams.getAll("captureId") }
      : Object.fromEntries(url.searchParams);
  return fetch(postOnly ? url.pathname : url.pathname + "/query", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function fetchCatalogueDetail(
  collection: string,
  id: string,
  headers: Record<string, string>,
): Promise<Response> {
  const path = collection + "/" + encodeURIComponent(id);
  if (canUseIdPath(path, id)) return fetch(path, { headers });
  return fetch(collection + "/detail", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ id }),
  });
}

export function canUseIdPath(path: string, id: string): boolean {
  return (
    id !== "." &&
    id !== ".." &&
    new URL(path, window.location.origin).href.length < maximumUrlLength
  );
}

/** Owns one bounded query. A refresh replaces its pages; only explicit loadMore appends. */
export function useReadPage<Page extends ReadPage>({
  active,
  getAuthHeaders,
  path,
  schema,
  requireStablePages = false,
  refreshKey,
}: {
  readonly requireStablePages?: boolean;
  readonly refreshKey?: object;
  readonly active: boolean;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly path: string;
  readonly schema: z.ZodType<Page> | (() => Promise<z.ZodType<Page>>);
}): ReadPageController<Page> {
  const [settled, setSettled] = useState<PageResult<Page> | null>(null);
  const [pending, setPending] = useState(false);
  const requestVersion = useRef(0);
  const currentRead = useRef<{
    readonly request: (append: boolean) => Promise<RefreshResult>;
    page: Page | null;
  } | null>(null);
  const matchesQuery = (query: ReadQuery) =>
    query.path === path && query.getAuthHeaders === getAuthHeaders;
  const cached = settled?.cached;
  const page = cached && matchesQuery(cached) ? cached.page : null;
  const failure =
    settled && settled.status !== "loaded" && matchesQuery(settled.query) ? settled.status : null;

  const request = useCallback(
    async function read(append: boolean): Promise<RefreshResult> {
      const current = currentRead.current;
      if (!active || current?.request !== read) return "superseded";
      const previous = append ? current.page : null;
      if (previous?.nextPageToken === null) return "refreshed";
      requestVersion.current += 1;
      const version = requestVersion.current;
      setPending(true);
      const parameters = new URL(path, window.location.origin);
      if (previous !== null && previous.nextPageToken !== null)
        parameters.searchParams.set("pageToken", previous.nextPageToken);
      function finishRequest() {
        const owner = currentRead.current;
        if (owner?.request !== read || version !== requestVersion.current) return null;
        setPending(false);
        return owner;
      }
      let denied = false;
      try {
        const response = await fetchCatalogueQuery(parameters, await getAuthHeaders());
        if (!response.ok) {
          // Keep inspected evidence on transient failures only. A missing bottle
          // can mean lost membership and must clear earlier pages too.
          denied =
            privateBottleRead(parameters.pathname) && [401, 403, 404].includes(response.status);
          throw new Error("Read failed");
        }
        const parser = typeof schema === "function" ? await schema() : schema;
        const next = parser.parse(await response.json());
        const owner = finishRequest();
        if (owner === null) return "superseded";
        const loaded =
          previous === null ? next : { ...next, data: mergeRows(previous.data, next.data) };
        if (requireStablePages && previous && incompatiblePages(previous, next, loaded)) {
          owner.page = null;
          setSettled({ status: "changed", query: { path, getAuthHeaders }, cached: null });
          return "superseded";
        }
        owner.page = loaded;
        setSettled({ status: "loaded", cached: { path, getAuthHeaders, page: loaded } });
        return "refreshed";
      } catch (cause) {
        if (finishRequest() === null) return "superseded";
        setSettled((last) => ({
          status: "failed",
          query: { path, getAuthHeaders },
          cached: denied ? null : (last?.cached ?? null),
        }));
        throw cause;
      }
    },
    [active, getAuthHeaders, path, schema, requireStablePages, refreshKey],
  );
  // Only the callback for the committed query can start or settle reads.
  useLayoutEffect(() => {
    currentRead.current = { request, page };
    return () => {
      currentRead.current = null;
    };
  }, [page, request]);
  const refresh = useCallback(async () => request(false), [request]);
  const loadMore = useCallback(async () => request(true), [request]);
  useEffect(() => {
    if (active)
      void (async () => {
        try {
          await refresh();
        } catch {
          /* The read retains its error and previous page. */
        }
      })();
    else setPending(false);
  }, [active, refresh]);
  return {
    page,
    error:
      failure === "changed"
        ? "Stock changed while loading. Refresh to see the latest inventory."
        : failure === "failed"
          ? "Latest data could not be refreshed. Try again."
          : null,
    pageChanged: failure === "changed",
    isLoading: active && page === null && pending,
    isRefreshing: pending,
    refresh,
    loadMore,
  };
}

// Each page is consistent at read time. Never present a known overlap or gap as complete stock.
function incompatiblePages(previous: ReadPage, next: ReadPage, loaded: ReadPage): boolean {
  return (
    (next.nextPageToken === null &&
      next.bottleCount !== undefined &&
      loaded.data.reduce((sum, row) => sum + (row.bottleCount ?? 0), 0) !== next.bottleCount) ||
    previous.totalCount !== next.totalCount ||
    previous.bottleCount !== next.bottleCount ||
    loaded.data.length !== previous.data.length + next.data.length ||
    (next.nextPageToken === null
      ? loaded.data.length !== next.totalCount
      : loaded.data.length >= next.totalCount)
  );
}

function mergeRows<Row extends ReadPage["data"][number]>(
  previous: readonly Row[],
  next: readonly Row[],
): Row[] {
  const rowId = (row: Row) => row.id ?? row.captureId ?? row.wineVintageId;
  const rows = new Map(previous.map((row) => [rowId(row), row]));
  for (const row of next) rows.set(rowId(row), row);
  return [...rows.values()];
}

export async function retryPage(read: () => Promise<unknown>): Promise<void> {
  try {
    await read();
  } catch {
    /* The page retains its local error and retry action. */
  }
}
