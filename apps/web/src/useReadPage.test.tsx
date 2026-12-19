import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fetchCatalogueDetail, fetchCatalogueQuery, useReadPage } from "./useReadPage.ts";
const schema = z.object({
  data: z.array(z.object({ id: z.string(), value: z.number() })),
  totalCount: z.number(),
  nextPageToken: z.string().nullable(),
});
const firstAuth = async () => ({ actor: "first" });
const secondAuth = async () => ({ actor: "second" });
const auth = async () => ({});
const page = (id: string, value = 1, nextPageToken: string | null = null) =>
  new Response(JSON.stringify({ data: [{ id, value }], totalCount: 100, nextPageToken }));
afterEach(() => {
  vi.unstubAllGlobals();
});
describe("bounded page reads", () => {
  it("uses body-based detail reads for long or dot-segment IDs and keeps ordinary reads cacheable", async () => {
    const send = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", send);
    for (const resource of ["bottle-captures", "wines", "bottles"]) {
      const collection = "/api/" + resource;
      await fetchCatalogueDetail(collection, "ordinary", {});
      expect(send).toHaveBeenLastCalledWith(collection + "/ordinary", { headers: {} });
      for (const id of [".", "..", "蓮".repeat(3000)]) {
        await fetchCatalogueDetail(collection, id, {});
        expect(send).toHaveBeenLastCalledWith(
          collection + "/detail",
          expect.objectContaining({ method: "POST", body: JSON.stringify({ id }) }),
        );
      }
    }
  });

  it("keeps requests for long stored IDs and continuation tokens within the edge URL limit", async () => {
    const id = "蓮".repeat(3000);
    const token = "a".repeat(17000);
    const fetch = vi.fn(async () => page("item"));
    vi.stubGlobal("fetch", fetch);
    const url = new URL("/api/bottle-capture-statuses", window.location.origin);
    url.searchParams.append("captureId", id);
    url.searchParams.append("captureId", "second");
    await fetchCatalogueQuery(url, { actor: "first" });
    expect(fetch).toHaveBeenCalledWith("/api/bottle-capture-statuses/query", {
      method: "POST",
      headers: { actor: "first", "content-type": "application/json" },
      body: JSON.stringify({ captureIds: [id, "second"] }),
    });
    const list = new URL("/api/bottle-captures?view=action", window.location.origin);
    list.searchParams.set("pageToken", token);
    await fetchCatalogueQuery(list, { actor: "first" });
    expect(fetch).toHaveBeenCalledWith("/api/bottle-captures/query", {
      method: "POST",
      headers: { actor: "first", "content-type": "application/json" },
      body: JSON.stringify({ view: "action", pageToken: token }),
    });
  });

  it("does not fetch more pages until requested, appends by ID, and refreshes from the first page", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        requests.push(input);
        return input.includes("pageToken=") ? page("second") : page("first", 1, "opaque/token");
      }),
    );
    const { result } = renderHook(() =>
      useReadPage({ active: true, getAuthHeaders: auth, path: "/api/items?query=one", schema }),
    );
    await waitFor(() => {
      expect(result.current.page?.data).toHaveLength(1);
    });
    expect(requests).toHaveLength(1);
    await act(async () => result.current.loadMore());
    expect(requests[1]).toBe("/api/items?query=one&pageToken=opaque%2Ftoken");
    expect(result.current.page?.data.map((row) => row.id)).toEqual(["first", "second"]);
    await act(async () => result.current.refresh());
    expect(result.current.page?.data.map((row) => row.id)).toEqual(["first"]);
  });
  it("ignores an old query response after filters change", async () => {
    let resolve: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        input.includes("old")
          ? new Promise<Response>((done) => {
              resolve = done;
            })
          : page("new"),
      ),
    );
    const { result, rerender } = renderHook(
      ({ query }) =>
        useReadPage({
          active: true,
          getAuthHeaders: auth,
          path: `/api/items?query=${query}`,
          schema,
        }),
      { initialProps: { query: "old" } },
    );
    await waitFor(() => {
      expect(resolve).toBeDefined();
    });
    rerender({ query: "new" });
    await waitFor(() => {
      expect(result.current.page?.data[0]?.id).toBe("new");
    });
    await act(async () => {
      resolve?.(page("old"));
    });
    expect(result.current.page?.data[0]?.id).toBe("new");
  });

  it.each(["path", "actor"] as const)(
    "keeps the failure with its query when the %s changes",
    async (changed) => {
      const retry = Promise.withResolvers<Response>();
      const fresh = Promise.withResolvers<Response>();
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(new Response(null, { status: 503 }))
          .mockReturnValueOnce(retry.promise)
          .mockReturnValueOnce(fresh.promise),
      );
      const { result, rerender } = renderHook(
        ({ getAuthHeaders, path }) => useReadPage({ active: true, getAuthHeaders, path, schema }),
        { initialProps: { getAuthHeaders: firstAuth, path: "/api/items" } },
      );
      await waitFor(() => {
        expect(result.current.error).not.toBeNull();
      });
      let pendingRetry: Promise<unknown>;
      act(() => {
        pendingRetry = result.current.refresh();
      });
      expect(result.current.isRefreshing).toBe(true);
      expect(result.current.error).not.toBeNull();
      rerender({
        getAuthHeaders: changed === "actor" ? secondAuth : firstAuth,
        path: changed === "path" ? "/api/items?query=new" : "/api/items",
      });
      expect(result.current.isLoading).toBe(true);
      expect(result.current.error).toBeNull();
      await act(async () => {
        retry.resolve(new Response(null, { status: 503 }));
        expect(await pendingRetry).toBe("superseded");
        fresh.resolve(page("new"));
      });
      expect(result.current.page?.data[0]?.id).toBe("new");
      expect(result.current.error).toBeNull();
    },
  );
  it("ignores older refresh success after a newer read fails and keeps retryable stale data", async () => {
    let requests = 0;
    let resolve: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        requests += 1;
        if (requests === 2)
          return new Promise<Response>((done) => {
            resolve = done;
          });
        return requests === 3 ? new Response(null, { status: 503 }) : page("initial");
      }),
    );
    const { result } = renderHook(() =>
      useReadPage({ active: true, getAuthHeaders: auth, path: "/api/items", schema }),
    );
    await waitFor(() => {
      expect(result.current.page).not.toBeNull();
    });
    let older = Promise.resolve<unknown>(null);
    await act(async () => {
      older = result.current.refresh();
    });
    await act(async () => {
      await expect(result.current.refresh()).rejects.toThrow();
    });
    await act(async () => {
      resolve?.(page("older"));
      await older;
    });
    expect(result.current.page?.data[0]?.id).toBe("initial");
    expect(result.current.error).not.toBeNull();
    await act(async () => result.current.refresh());
    expect(result.current.error).toBeNull();
  });
  it("retains the last successful page when a different query fails while offline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(page("cached")).mockRejectedValue(new Error("offline")),
    );
    const { result, rerender } = renderHook(
      ({ path }) => useReadPage({ active: true, getAuthHeaders: auth, path, schema }),
      { initialProps: { path: "/api/items?query=a" } },
    );
    await waitFor(() => {
      expect(result.current.page?.data[0]?.id).toBe("cached");
    });
    rerender({ path: "/api/items?query=b" });
    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current.page).toBeNull();
    rerender({ path: "/api/items?query=a" });
    expect(result.current.page?.data[0]?.id).toBe("cached");
    expect(result.current.error).toBeNull();
    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    expect(result.current.page?.data[0]?.id).toBe("cached");
  });
  it("cannot populate another actor with an old in-flight request or previous data", async () => {
    let resolve: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string, options: { readonly headers: Record<string, string> }) =>
        options.headers["actor"] === "first"
          ? new Promise<Response>((done) => {
              resolve = done;
            })
          : page("second"),
      ),
    );
    const { result, rerender } = renderHook(
      ({ getAuthHeaders }) =>
        useReadPage({ active: true, getAuthHeaders, path: "/api/items", schema }),
      { initialProps: { getAuthHeaders: firstAuth } },
    );
    await waitFor(() => {
      expect(resolve).toBeDefined();
    });
    rerender({ getAuthHeaders: secondAuth });
    expect(result.current.page).toBeNull();
    await waitFor(() => {
      expect(result.current.page?.data[0]?.id).toBe("second");
    });
    await act(async () => {
      resolve?.(page("first"));
    });
    expect(result.current.page?.data[0]?.id).toBe("second");
  });
  it("keeps loaded rows when loading the next page fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        input.includes("pageToken")
          ? new Response(null, { status: 503 })
          : page("first", 1, "next"),
      ),
    );
    const { result } = renderHook(() =>
      useReadPage({ active: true, getAuthHeaders: auth, path: "/api/items", schema }),
    );
    await waitFor(() => {
      expect(result.current.page).not.toBeNull();
    });
    await act(async () => {
      await expect(result.current.loadMore()).rejects.toThrow();
    });
    expect(result.current.page?.data[0]?.id).toBe("first");
    expect(result.current.error).not.toBeNull();
  });
  it("an old refresh callback cannot fetch after its page becomes inactive", async () => {
    const fetch = vi.fn(async () => page("one"));
    vi.stubGlobal("fetch", fetch);
    const { result, rerender } = renderHook(
      ({ active }) => useReadPage({ active, getAuthHeaders: auth, path: "/api/items", schema }),
      { initialProps: { active: true } },
    );
    await waitFor(() => {
      expect(result.current.page).not.toBeNull();
    });
    const previousRefresh = result.current.refresh;
    rerender({ active: false });
    fetch.mockClear();
    await act(async () => {
      expect(await previousRefresh()).toBe("superseded");
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("supersedes both an outstanding refresh and a retained callback on unmount", async () => {
    const pending = Promise.withResolvers<Response>();
    const send = vi.fn(async () => page("first"));
    vi.stubGlobal("fetch", send);
    const { result, unmount } = renderHook(() =>
      useReadPage({ active: true, getAuthHeaders: auth, path: "/api/items", schema }),
    );
    await waitFor(() => {
      expect(result.current.page).not.toBeNull();
    });
    const refresh = result.current.refresh;
    send.mockReturnValueOnce(pending.promise);
    let outstanding = Promise.resolve<unknown>(null);
    await act(async () => {
      outstanding = refresh();
    });
    unmount();
    send.mockClear();
    expect(await refresh()).toBe("superseded");
    expect(send).not.toHaveBeenCalled();
    pending.resolve(page("late"));
    expect(await outstanding).toBe("superseded");
  });
});

it.each([
  { name: "consumed wine", totalCount: 1, id: "other" },
  { name: "reordered wine", totalCount: 2, id: "first" },
  { name: "skipped wine", totalCount: 3, id: "other" },
])(
  "discards incompatible inventory pages after a $name and retries from the beginning",
  async ({ totalCount, id }) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "first", value: 1 }],
          totalCount: id === "other" && totalCount === 3 ? 3 : 2,
          nextPageToken: "next",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ data: [{ id, value: 2 }], totalCount, nextPageToken: null }),
      )
      .mockResolvedValueOnce(
        Response.json({ data: [{ id: "updated", value: 3 }], totalCount: 1, nextPageToken: null }),
      );
    vi.stubGlobal("fetch", read);
    const { result } = renderHook(() =>
      useReadPage({
        active: true,
        getAuthHeaders: auth,
        path: "/api/wine-inventory",
        schema,
        requireStablePages: true,
      }),
    );
    await waitFor(() => {
      expect(result.current.page?.data[0]?.id).toBe("first");
    });
    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.page).toBeNull();
    expect(result.current.error).toContain("changed");
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.page?.data[0]?.id).toBe("updated");
    expect(read).toHaveBeenLastCalledWith("/api/wine-inventory", { headers: {} });
  },
);
