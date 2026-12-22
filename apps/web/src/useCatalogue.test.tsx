import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bottles, captures, locations, sites } from "../e2e/catalogue-fixtures.ts";
import { inventoryItemFixture, sitesFixture } from "./test/catalogue-fixtures.ts";
import { inventoryPageSchema } from "../shared/inventory-queries.ts";
import { useCatalogue } from "./useCatalogue.ts";
import {
  useBottleController,
  useCaptureController,
  useSiteController,
  useLocationController,
} from "./useCatalogueControllers.ts";
import { initialCaptureFormState, initialFormState } from "./inventory-model.ts";
import { catalogueStateFromUrl, inventoryRead } from "./useCatalogueUrlState.ts";

const auth = async (): Promise<Record<string, string>> => ({});
const inventoryOptions = {
  area: "inventory",
  inventoryRead: { path: "/api/bottles?limit=50", schema: inventoryPageSchema },
  captureView: "action",
} as const;
const captureOptions = { ...inventoryOptions, area: "captures" } as const;
const summary = {
  inStockBottleCount: 101,
  drinkQueueBottleCount: 25,
  captures: { actionable: 1, processing: 0, imported: 5 },
};
const captureSummaries = captures.map((capture) => ({
  ...capture,
  imageCount: 0,
  previewImage: null,
}));
function response(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
}
function inventoryResponse(data: readonly unknown[] = bottles): Response {
  return response({
    data,
    totalCount: 101,
    nextPageToken: "next",
    facets: { grapeVarieties: ["Shiraz", "Riesling"], drinkStatuses: ["drink-now"] },
  });
}
function captureResponse(data: readonly unknown[] = captureSummaries): Response {
  return response({ data, totalCount: data.length, nextPageToken: null, counts: summary.captures });
}
function fixture(input: string | URL | Request): Response {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
  if (url.pathname === "/api/bottles") return inventoryResponse();
  if (url.pathname === "/api/bottle-captures") return captureResponse();
  if (url.pathname === "/api/catalogue-summary") return response({ data: summary });
  if (url.pathname === "/api/sites") return response({ data: sites });
  if (url.pathname === "/api/storage-locations") return response({ data: locations });
  if (url.pathname === "/api/bottle-capture-statuses") return response({ data: [] });
  throw new Error(`Unexpected request ${url.pathname}`);
}
const pathOf = (input: string | URL | Request) =>
  new URL(input instanceof Request ? input.url : String(input), window.location.origin).pathname;
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("page-scoped catalogue ownership", () => {
  it("keeps consumed history paging scoped to status and opaque shared filters", async () => {
    const requests: URL[] = [];
    const historyState = catalogueStateFromUrl(
      new URL(
        "https://example.test/?grouping=storage&status=consumed&q=Shiraz&siteId=site%2Fone&storageLocationId=rack%3Ftwo&varietal=Shiraz",
      ),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        requests.push(url);
        if (url.pathname === "/api/bottles" && url.searchParams.get("status") === "consumed")
          return response({
            data: [
              {
                ...bottles[0],
                id: url.searchParams.has("pageToken") ? "history-second" : "history-first",
                status: "consumed",
              },
            ],
            totalCount: 2,
            nextPageToken: url.searchParams.has("pageToken") ? null : "history-next",
            facets: { grapeVarieties: ["Shiraz"], drinkStatuses: ["drink-now"] },
          });
        return fixture(input);
      }),
    );
    const { result, rerender } = renderHook(
      ({ path }) =>
        useCatalogue(auth, {
          ...inventoryOptions,
          inventoryRead: { path: path, schema: inventoryPageSchema },
        }),
      { initialProps: { path: "/api/bottles?limit=50&status=in_stock" } },
    );
    await waitFor(() => {
      expect(result.current.inventory.page?.data).toHaveLength(1);
    });
    requests.length = 0;
    rerender({ path: inventoryRead(historyState).path });
    await waitFor(() => {
      expect(
        result.current.inventory.page?.data.map((item) =>
          "id" in item ? item.id : item.wineVintageId,
        ),
      ).toEqual(["history-first"]);
    });
    expect(result.current.inventory.page?.totalCount).toBe(2);
    expect(result.current.summary.inStockBottleCount).toBe(101);
    await act(async () => result.current.inventory.loadMore());
    expect(
      result.current.inventory.page?.data.map((item) =>
        "id" in item ? item.id : item.wineVintageId,
      ),
    ).toEqual(["history-first", "history-second"]);
    expect(requests).toHaveLength(2);
    expect(Object.fromEntries(requests[1]?.searchParams ?? [])).toEqual({
      limit: "50",
      status: "consumed",
      query: "Shiraz",
      siteId: "site/one",
      storageLocationId: "rack?two",
      grapeVariety: "Shiraz",
      pageToken: "history-next",
    });
  });

  it("refreshes consumed history after a restore without removing the surviving physical bottle", async () => {
    let restored = false;
    const requests: URL[] = [];
    const surviving = { ...bottles[0], id: "still-consumed", status: "consumed" };
    const restoreTarget = { ...bottles[0], id: "restored-bottle", status: "consumed" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        requests.push(url);
        if (url.pathname === "/api/bottles")
          return response({
            data: restored ? [surviving] : [restoreTarget, surviving],
            totalCount: restored ? 1 : 2,
            nextPageToken: null,
            facets: { grapeVarieties: ["Shiraz"], drinkStatuses: ["drink-now"] },
          });
        if (url.pathname === "/api/catalogue-summary")
          return response({
            data: { ...summary, inStockBottleCount: restored ? 102 : 101 },
          });
        return fixture(input);
      }),
    );
    const { result } = renderHook(() =>
      useCatalogue(auth, {
        ...inventoryOptions,
        inventoryRead: {
          path: "/api/bottles?limit=50&status=consumed&siteId=site-owner",
          schema: inventoryPageSchema,
        },
      }),
    );
    await waitFor(() => {
      expect(result.current.inventory.page?.data).toHaveLength(2);
    });
    requests.length = 0;
    restored = true;
    await act(async () =>
      result.current
        .beginOperation()
        .completeMutation({ refresh: "catalogue", successMessage: "Bottle restored." }),
    );
    expect(
      result.current.inventory.page?.data.map((item) =>
        "id" in item ? item.id : item.wineVintageId,
      ),
    ).toEqual(["still-consumed"]);
    expect(result.current.inventory.page?.totalCount).toBe(1);
    expect(result.current.summary.inStockBottleCount).toBe(102);
    expect(result.current.status).toBe("Bottle restored.");
    const historyRequests = requests.filter((request) => request.pathname === "/api/bottles");
    expect(historyRequests).toHaveLength(1);
    expect(historyRequests[0]?.searchParams.get("status")).toBe("consumed");
    expect(historyRequests[0]?.searchParams.get("siteId")).toBe("site-owner");
    expect(requests.some((request) => request.pathname === "/api/bottle-captures")).toBe(false);
  });

  it("loads only the active inventory page and light resources; counts and facets cover unloaded rows", async () => {
    const fetch = vi.fn(async (input: string | URL | Request) => fixture(input));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useCatalogue(auth));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(fetch.mock.calls.map(([input]) => pathOf(input)).toSorted()).toEqual(
      ["/api/bottles", "/api/catalogue-summary", "/api/sites", "/api/storage-locations"].toSorted(),
    );
    expect(result.current.inventory.page?.data).toHaveLength(1);
    expect(result.current.inventory.page?.data[0]).not.toHaveProperty("bottleNotes");
    expect(result.current.summary.inStockBottleCount).toBe(101);
    expect(result.current.inventory.page?.facets.grapeVarieties).toEqual(["Shiraz", "Riesling"]);
    expect(result.current.captures).toEqual([]);
  });
  it("refreshes site roles with capture summaries on entry and loads no native lists in storage", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        requests.push(pathOf(input));
        return fixture(input);
      }),
    );
    const { result, rerender } = renderHook(
      ({ area }: { readonly area: "inventory" | "captures" | "management" }) =>
        useCatalogue(auth, { ...inventoryOptions, area }),
      { initialProps: { area: "management" } },
    );
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(requests).not.toContain("/api/bottles");
    expect(requests).not.toContain("/api/bottle-captures");
    requests.length = 0;
    rerender({ area: "captures" });
    await waitFor(() => {
      expect(result.current.captures).toHaveLength(1);
    });
    expect(requests.toSorted()).toEqual(["/api/bottle-captures", "/api/sites"]);
    expect(result.current.captures[0]).not.toHaveProperty("latestRun");
    expect(result.current.captures[0]).not.toHaveProperty("reviewCandidate");
  });
  it.each(["captures", "inventory"] as const)(
    "refreshes only the current %s page after navigating during a capture mutation",
    async (area) => {
      const requests: URL[] = [];
      vi.stubGlobal("fetch", async (input: string | Request | URL) => {
        requests.push(
          new URL(input instanceof Request ? input.url : String(input), window.location.origin),
        );
        return fixture(input);
      });
      const { result, rerender } = renderHook(
        ({ view }: { readonly view: "inventory" | "captures" }) =>
          useCatalogue(auth, {
            ...captureOptions,
            area: view,
            inventoryRead: { path: "/api/bottles?query=now", schema: inventoryPageSchema },
          }),
        { initialProps: { view: "captures" } },
      );
      await waitFor(() => {
        expect(result.current.captures).toHaveLength(1);
      });
      const { setStatus, completeMutation: finish } = result.current.beginOperation();
      act(() => {
        setStatus("Adding bottles from capture...");
      });
      rerender({ view: "inventory" });
      await waitFor(() => {
        expect(result.current.inventory.page?.data).toHaveLength(1);
      });
      act(() => {
        result.current.beginOperation().setStatus("A newer operation");
      });
      if (area === "captures") rerender({ view: "captures" });
      await waitFor(() => {
        expect(result.current.capturePage.isRefreshing).toBe(false);
      });
      requests.length = 0;
      await act(async () =>
        finish({ refresh: "catalogue", successMessage: "Bottles added from capture." }),
      );
      expect(
        requests
          .filter(
            (url) => url.pathname === "/api/bottles" || url.pathname === "/api/bottle-captures",
          )
          .map((url) => url.pathname + url.search),
      ).toEqual([
        area === "captures"
          ? "/api/bottle-captures?view=action&limit=50"
          : "/api/bottles?query=now",
      ]);
      expect(result.current.status).toBe("A newer operation");
    },
  );
  it.each([200, 503])(
    "keeps newer feedback when a write on the same page finishes with %i",
    async (status) => {
      const earlier = Promise.withResolvers<Response>();
      let reads = 0;
      vi.stubGlobal("fetch", async (input: string | URL | Request) => {
        const path = pathOf(input);
        if (path === "/api/bottle-captures/retry") return earlier.promise;
        if (path === "/api/bottle-captures/delete") return response({});
        if (path === "/api/bottle-captures") reads += 1;
        return fixture(input);
      });
      const { result } = renderHook(() => {
        const catalogue = useCatalogue(auth, captureOptions);
        const controller = useCaptureController({
          ...catalogue,
          getAuthHeaders: auth,
          writableSites: catalogue.sites,
        });
        return { controller, status: catalogue.status };
      });
      await waitFor(() => {
        expect(result.current.status).toBe("");
      });
      let retry = Promise.resolve(false);
      await act(async () => {
        retry = result.current.controller.retryCapture("a");
        await result.current.controller.deleteCapture("b");
      });
      expect(result.current.status).toBe("Capture deleted.");
      await act(async () => {
        earlier.resolve(new Response(null, { status }));
        expect(await retry).toBe(status === 200);
      });
      expect(reads).toBe(status === 200 ? 3 : 2);
      expect(result.current.status).toBe("Capture deleted.");
    },
  );
  it("an abandoned detail read leaves earlier mutation feedback intact", async () => {
    vi.stubGlobal("fetch", async (input: string | URL | Request) => fixture(input));
    const { result } = renderHook(() => useCatalogue(auth));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    const earlier = result.current.beginOperation();
    act(() => {
      earlier.setStatus("Submitting capture...");
    });
    result.current.beginOperation();
    await act(async () =>
      earlier.completeMutation({ refresh: "catalogue", successMessage: "Capture submitted." }),
    );
    expect(result.current.status).toBe("Capture submitted.");
  });

  it("removes a deleted site even when the directory refresh fails", async () => {
    let deleted = false;
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      if (pathOf(input) === "/api/sites/delete") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (deleted && pathOf(input) === "/api/sites") return new Response(null, { status: 503 });
      return fixture(input);
    });
    const { result } = renderHook(() => {
      const catalogue = useCatalogue(auth);
      return { catalogue, site: useSiteController({ ...catalogue, getAuthHeaders: auth }) };
    });
    await waitFor(() => {
      expect(result.current.catalogue.sites).toHaveLength(1);
    });
    await act(async () => {
      expect(await result.current.site.resourceActions.remove("site-owner")).toBe(true);
    });
    expect(result.current.catalogue.refreshIssues.map((issue) => issue.collection)).toContain(
      "sites",
    );
    expect(result.current.catalogue.sites).toEqual([]);
  });

  it.each(["site", "location"] as const)(
    "preserves a new %s name while an earlier create settles",
    async (kind) => {
      const pending = Promise.withResolvers<Response>();
      vi.stubGlobal("fetch", async () => pending.promise);
      const { result } = renderHook(() => {
        const shared = {
          writableSites: sitesFixture,
          getAuthHeaders: auth,
          beginOperation: () => ({
            setStatus: vi.fn<(message: string) => void>(),
            completeMutation: vi.fn<() => Promise<void>>(),
          }),
        };
        return { site: useSiteController(shared), location: useLocationController(shared) };
      });
      function typeName(name: string) {
        if (kind === "site") result.current.site.updateField("site", name);
        else result.current.location.updateField("location", name);
      }
      act(() => {
        typeName("First");
      });
      const save = result.current[kind].save();
      act(() => {
        typeName("Second");
      });
      await act(async () => {
        pending.resolve(response({}));
        expect(await save).toBe(true);
      });
      expect(result.current[kind].form).toMatchObject({ [kind]: "Second" });
    },
  );

  it("ignores completions from a previous actor before refreshing", async () => {
    const request = vi.fn(async (input: string | URL | Request) => fixture(input));
    vi.stubGlobal("fetch", request);
    const { result, rerender } = renderHook(({ actor }) => useCatalogue(actor, captureOptions), {
      initialProps: { actor: auth },
    });
    await waitFor(() => {
      expect(result.current.captures).toHaveLength(1);
    });
    const finish = result.current.beginOperation().completeMutation;
    rerender({ actor: async () => ({ authorization: "next actor" }) });
    await waitFor(() => {
      expect(result.current.captures).toHaveLength(1);
    });
    request.mockClear();
    await act(async () => finish({ refresh: "catalogue", successMessage: "Previous actor" }));
    expect(request).not.toHaveBeenCalled();
  });
  it("keeps committed feedback and stale data on refresh failure, and retries only the failed read", async () => {
    let failed = false;
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const path = pathOf(input);
        requests.push(path);
        return failed && path === "/api/sites"
          ? new Response(null, { status: 503 })
          : fixture(input);
      }),
    );
    const { result } = renderHook(() => useCatalogue(auth));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    failed = true;
    await act(async () =>
      result.current
        .beginOperation()
        .completeMutation({ refresh: "catalogue", successMessage: "Bottle saved." }),
    );
    expect(result.current.status).toBe("Bottle saved. Latest data could not be refreshed.");
    expect(result.current.sites).toEqual(sites);
    expect(result.current.refreshIssues).toEqual([
      { collection: "sites", message: "Sites could not be refreshed. Try again." },
    ]);
    failed = false;
    requests.length = 0;
    await act(async () => result.current.retryRefresh("sites"));
    expect(requests).toEqual(["/api/sites"]);
    expect(result.current.refreshIssues).toEqual([]);
  });
  it("does not erase an independent failure when a capture mutation refreshes its own area", async () => {
    let failed = false;
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const path = pathOf(input);
        requests.push(path);
        return failed && path === "/api/sites"
          ? new Response(null, { status: 503 })
          : fixture(input);
      }),
    );
    const { result } = renderHook(() => useCatalogue(auth, captureOptions));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    failed = true;
    await act(async () =>
      result.current
        .beginOperation()
        .completeMutation({ refresh: "catalogue", successMessage: "Saved." }),
    );
    requests.length = 0;
    await act(async () =>
      result.current
        .beginOperation()
        .completeMutation({ refresh: "captures", successMessage: "Capture deleted." }),
    );
    expect(requests.toSorted()).toEqual(
      ["/api/catalogue-summary", "/api/bottle-captures"].toSorted(),
    );
    expect(result.current.refreshIssues.map((issue) => issue.collection)).toEqual(["sites"]);
    expect(result.current.status).toBe("Capture deleted.");
  });
  it("keeps newer foreground progress when an older retry finishes", async () => {
    let retry = false;
    let resolve: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        pathOf(input) === "/api/sites"
          ? retry
            ? new Promise<Response>((done) => {
                resolve = done;
              })
            : new Response(null, { status: 503 })
          : fixture(input),
      ),
    );
    const { result } = renderHook(() => useCatalogue(auth));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    retry = true;
    let pending = Promise.resolve();
    await act(async () => {
      pending = result.current.retryRefresh("sites");
    });
    act(() => {
      result.current.beginOperation().setStatus("Saving another bottle...");
    });
    await act(async () => {
      resolve?.(response({ data: sites }));
      await pending;
    });
    expect(result.current.status).toBe("Saving another bottle...");
    expect(result.current.refreshIssues).toEqual([]);
  });
  it.each([
    { path: "/api/bottles", value: { ...bottles[0], volumeMl: "750" }, collection: "inventory" },
    {
      path: "/api/bottles",
      value: { ...bottles[0], grapeVarieties: [7] },
      collection: "inventory",
    },
    { path: "/api/sites", value: { ...sites[0], bottleCount: "three" }, collection: "sites" },
    {
      path: "/api/storage-locations",
      value: { ...locations[0], parentId: 9 },
      collection: "locations",
    },
  ])("rejects malformed $collection responses", async ({ path, value, collection }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        pathOf(input) === path
          ? path === "/api/bottles"
            ? inventoryResponse([value])
            : response({ data: [value] })
          : fixture(input),
      ),
    );
    const { result } = renderHook(() => useCatalogue(auth));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.refreshIssues.map((issue) => issue.collection)).toContain(collection);
  });
  it("retains a newer capture failure and status after an older catalogue batch settles", async () => {
    let slow = false;
    let failCapture = false;
    let resolve: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const path = pathOf(input);
        if (slow && path === "/api/sites")
          return new Promise<Response>((done) => {
            resolve = done;
          });
        if (failCapture && path === "/api/bottle-captures")
          return new Response(null, { status: 503 });
        return fixture(input);
      }),
    );
    const { result } = renderHook(() => useCatalogue(auth, captureOptions));
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    slow = true;
    let older = Promise.resolve();
    await act(async () => {
      older = result.current.beginOperation().completeMutation({
        refresh: "catalogue",
        successMessage: "Older save.",
      });
    });
    failCapture = true;
    await act(async () =>
      result.current
        .beginOperation()
        .completeMutation({ refresh: "captures", successMessage: "Capture deleted." }),
    );
    await act(async () => {
      resolve?.(response({ data: sites }));
      await older;
    });
    expect(result.current.status).toBe("Capture deleted. Latest data could not be refreshed.");
    expect(result.current.refreshIssues.map((issue) => issue.collection)).toContain("captures");
    expect(result.current.captures).toHaveLength(1);
  });
  it("polls compact known IDs while inventory is active and treats missing as uncertain invalidation", async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        requests.push(pathOf(input));
        return fixture(input);
      }),
    );
    const { result } = renderHook(() => useCatalogue(auth));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      result.current.trackPendingCapture("opaque/id");
    });
    requests.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(requests).toContain("/api/bottle-capture-statuses");
    expect(requests).toContain("/api/bottles");
    expect(requests).not.toContain("/api/bottle-captures");
    expect(requests).toContain("/api/sites");
    expect(requests).toContain("/api/storage-locations");
    expect(result.current.status).not.toContain("imported");
  });
  it("pauses progress polling in hidden tabs and checks immediately on return", async () => {
    vi.useFakeTimers();
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        requests.push(pathOf(input));
        return fixture(input);
      }),
    );
    const { result } = renderHook(() => useCatalogue(auth));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      result.current.trackPendingCapture("pending");
    });
    requests.length = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(requests).toEqual([]);
    visible.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(requests).toContain("/api/bottle-capture-statuses");
  });
  it("limits a polling tick to 100 IDs and rotates through known work", async () => {
    vi.useFakeTimers();
    const batches: string[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        if (url.pathname === "/api/bottle-capture-statuses") {
          const ids = url.searchParams.getAll("captureId");
          batches.push(ids);
          return response({
            data: ids.map((id) => ({
              id,
              status: "extracting",
              updatedAt: "now",
              errorMessage: null,
            })),
          });
        }
        return fixture(input);
      }),
    );
    const { result } = renderHook(() => useCatalogue(auth));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      for (let id = 0; id < 150; id += 1) result.current.trackPendingCapture(String(id));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(batches).toHaveLength(2);
    expect(batches.every((batch) => batch.length === 100)).toBe(true);
    expect(new Set(batches.flat()).size).toBe(150);
  });
  it("changing inventory filters retains known work and does not reload the shared directories", async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        requests.push(pathOf(input));
        if (pathOf(input) === "/api/bottle-capture-statuses")
          return response({
            data: [
              {
                id: "pending-before-filter",
                status: "extracting",
                updatedAt: "now",
                errorMessage: null,
              },
            ],
          });
        return fixture(input);
      }),
    );
    const { result, rerender } = renderHook(
      ({ path }) =>
        useCatalogue(auth, {
          ...inventoryOptions,
          inventoryRead: { path: path, schema: inventoryPageSchema },
        }),
      { initialProps: { path: "/api/bottles?limit=50" } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      result.current.trackPendingCapture("pending-before-filter");
    });
    requests.length = 0;
    rerender({ path: "/api/bottles?limit=50&query=Shiraz" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(requests).toContain("/api/bottle-capture-statuses");
    expect(requests).not.toContain("/api/sites");
    expect(requests).not.toContain("/api/storage-locations");
  });
  it("refreshes location totals when only the summary knows about a pending import", async () => {
    vi.useFakeTimers();
    let imported = false;
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const path = pathOf(input);
      if (path === "/api/catalogue-summary" && !imported)
        return response({
          data: { ...summary, captures: { ...summary.captures, processing: 1, imported: 4 } },
        });
      if (imported && path === "/api/storage-locations")
        return response({ data: locations.map((location) => ({ ...location, bottleCount: 2 })) });
      return fixture(input);
    });
    const { result } = renderHook(() => useCatalogue(auth));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.locations[0]?.subtreeBottleCount).toBe(2);
    imported = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(result.current.locations[0]?.subtreeBottleCount).toBe(4);
  });

  it("a known import refreshes the current query after filters change during its compact poll", async () => {
    vi.useFakeTimers();
    let resolveStatus: ((response: Response) => void) | undefined;
    let imported = false;
    const requests: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          window.location.origin,
        );
        requests.push(url);
        if (imported && url.pathname === "/api/storage-locations")
          return response({ data: locations.map((location) => ({ ...location, bottleCount: 4 })) });
        if (imported && url.pathname === "/api/sites")
          return response({ data: sites.map((site) => ({ ...site, bottleCount: 8 })) });
        if (url.pathname === "/api/bottle-capture-statuses")
          return new Promise<Response>((resolve) => {
            resolveStatus = resolve;
          });
        return fixture(input);
      }),
    );
    const { result, rerender } = renderHook(
      ({ path }) =>
        useCatalogue(auth, {
          ...inventoryOptions,
          inventoryRead: { path: path, schema: inventoryPageSchema },
        }),
      { initialProps: { path: "/api/bottles?query=old" } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      result.current.trackPendingCapture("tracked");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(resolveStatus).toBeDefined();
    rerender({ path: "/api/bottles?query=new" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      imported = true;
      resolveStatus?.(
        response({
          data: [{ id: "tracked", status: "imported", updatedAt: "later", errorMessage: null }],
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.locations[0]?.subtreeBottleCount).toBe(8);
    expect(result.current.sites[0]?.bottleCount).toBe(8);
    expect(
      requests.filter(
        (request) =>
          request.pathname === "/api/bottles" && request.searchParams.get("query") === "new",
      ),
    ).toHaveLength(2);
    expect(
      requests.filter(
        (request) =>
          request.pathname === "/api/bottles" && request.searchParams.get("query") === "old",
      ),
    ).toHaveLength(1);
  });
});

it.each(["add", "edit", "delete", "capture"] as const)(
  "keeps a confirmed %s successful when a real catalogue refresh fails",
  async (action) => {
    const bottle = bottles[0];
    if (bottle === undefined) throw new Error("Expected bottle fixture");
    let committed = false;
    const mutations: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = pathOf(input);
        if (init?.method !== undefined) {
          mutations.push(init.method);
          committed = true;
          return init.method === "DELETE"
            ? new Response(null, { status: 204 })
            : response({
                data: {
                  id: bottle.id,
                  bottleIds: [bottle.id],
                  captureId: "confirmed-capture",
                  intakeComplete: true,
                },
              });
        }
        if (path === `/api/bottles/${bottle.id}`) return response({ data: bottle });
        if (committed && path === "/api/sites") return new Response(null, { status: 503 });
        return fixture(input);
      }),
    );
    const { result } = renderHook(() => {
      const catalogue = useCatalogue(auth);
      const shared = {
        additionScope: `refresh-failure-${action}`,
        beginOperation: catalogue.beginOperation,
        refreshSites: catalogue.refreshSites,
        getAuthHeaders: auth,
        writableSites: catalogue.sites,
      };
      return {
        catalogue,
        bottle: useBottleController(shared),
        capture: useCaptureController(shared),
      };
    });
    await waitFor(() => {
      expect(result.current.catalogue.isLoading).toBe(false);
    });
    await act(async () => {
      if (action === "add")
        expect(
          await result.current.bottle.saveBottle({
            kind: "add",
            form: { ...initialFormState, siteId: "site-owner", wineryName: "Estate" },
          }),
        ).toEqual({ ok: true });
      else if (action === "edit") {
        await result.current.bottle.openBottleDetails(bottle);
      } else if (action === "delete")
        expect(
          await result.current.bottle.deleteBottle(inventoryItemFixture({ id: bottle.id })),
        ).toBe(true);
      else
        expect(
          (
            await result.current.capture.submitCapture(
              { ...initialCaptureFormState, siteId: "site-owner" },
              [],
            )
          ).kind,
        ).toBe("submitted");
    });
    if (action === "edit") {
      await act(async () => {
        expect(
          await result.current.bottle.saveBottleEdit({
            original: inventoryItemFixture({ id: bottle.id, siteId: bottle.siteId }),
            kind: "edit-bottle",
            bottle: { notes: "Saved" },
          }),
        ).toEqual({ ok: true });
      });
      expect(result.current.bottle.dialog).toMatchObject({
        kind: "details",
        item: { id: bottle.id },
      });
    }
    expect(mutations).toHaveLength(1);
    if (action === "add") expect(result.current.catalogue.receiptId).toBe(bottle.id);
    expect(result.current.catalogue.status).toContain("Latest data could not be refreshed.");
    expect(result.current.catalogue.refreshIssues).toContainEqual({
      collection: "sites",
      message: "Sites could not be refreshed. Try again.",
    });
  },
);

it("rejects stock split across reads after reassignment and refreshes the cellar summary on retry", async () => {
  const seed = bottles[0];
  const stock = (wineVintageId: string, bottleCount: number) => ({
    ...seed,
    wineVintageId,
    bottleCount,
    singleBottleId: null,
    drinkStatus: "drink-now",
    stock: [{ ...seed, bottleCount }],
  });
  const path = "/api/wine-inventory?";
  let changed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith(path)) {
        const more = url.includes("pageToken");
        return response({
          data: [stock(more ? "second" : "first", changed ? 3 : 2)],
          totalCount: 2,
          bottleCount: changed ? 5 : 3,
          facets: { grapeVarieties: [], drinkStatuses: ["drink-now"] },
          nextPageToken: more ? null : "second",
        });
      }
      if (changed && url === "/api/storage-locations") return response({ data: [] });
      if (changed && url === "/api/sites")
        return response({ data: sites.map((site) => ({ ...site, bottleCount: 5 })) });
      if (url === "/api/catalogue-summary")
        return response({ data: { ...summary, inStockBottleCount: changed ? 5 : 3 } });
      return fixture(url);
    }),
  );
  const { result } = renderHook(() =>
    useCatalogue(auth, {
      ...inventoryOptions,
      inventoryRead: inventoryRead(catalogueStateFromUrl(new URL("https://example.org/"))),
    }),
  );
  await waitFor(() => {
    expect(result.current.inventory.page?.totalCount).toBe(2);
  });
  expect(result.current.summary.inStockBottleCount).toBe(3);
  await act(async () => {
    await result.current.inventory.loadMore();
  });
  expect(result.current.inventory.page).toBeNull();
  expect(result.current.refreshIssues[0]?.collection).toBe("inventory");
  expect(result.current.refreshIssues[0]?.message).toContain("changed");
  changed = true;
  await act(async () => {
    await result.current.retryRefresh("inventory");
  });
  expect(result.current.locations).toEqual([]);
  expect(result.current.sites[0]?.bottleCount).toBe(5);
  expect(result.current.summary.inStockBottleCount).toBe(5);
  expect(result.current.inventory.page).toMatchObject({
    bottleCount: 5,
    data: [{ wineVintageId: "first" }],
  });
  expect(result.current.refreshIssues).toEqual([]);
});
