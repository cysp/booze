import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MutationCompletion } from "./useCatalogue.ts";
import { useNamedResourceActions } from "./useNamedResourceActions.ts";

type NamedResourceKind = "location" | "site";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useNamedResourceActions", () => {
  it("keeps the renamed resource ID and value atomic", () => {
    const { result } = setup("location");

    act(() => {
      result.current.beginRename("location-1", "Cellar");
    });
    expect(result.current.editor).toEqual({ id: "location-1", name: "Cellar" });

    act(() => {
      result.current.setRename("Upstairs cellar");
    });
    expect(result.current.editor).toEqual({ id: "location-1", name: "Upstairs cellar" });

    act(() => {
      result.current.cancelRename();
    });
    expect(result.current.editor).toBeNull();
  });

  it.each(["edit", "switch", "reopen"] as const)(
    "preserves the replacement draft when a saved rename completes after %s",
    async (replacement) => {
      const request = Promise.withResolvers<Response>();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => request.promise),
      );
      const { result, completeMutation } = setup("site");
      act(() => {
        result.current.beginRename("site-1", "Home");
      });
      let save: Promise<boolean>;
      act(() => {
        save = result.current.saveRename();
      });
      act(() => {
        if (replacement === "edit") result.current.setRename("Home cellar");
        else if (replacement === "switch") result.current.beginRename("site-2", "Beach");
        else {
          result.current.cancelRename();
          result.current.beginRename("site-1", "Home");
        }
      });
      const draft = result.current.editor;
      await act(async () => {
        request.resolve(new Response(null, { status: 204 }));
        expect(await save).toBe(true);
      });
      expect(result.current.editor).toEqual(draft);
      expect(completeMutation).toHaveBeenCalledOnce();
    },
  );

  it("admits one rename at a time, including while the committed change refreshes", async () => {
    const request = Promise.withResolvers<Response>();
    const refresh = Promise.withResolvers<boolean>();
    const send = vi.fn(async () => request.promise);
    vi.stubGlobal("fetch", send);
    const { result, completeMutation } = setup("site");
    completeMutation.mockImplementationOnce(async () => {
      await refresh.promise;
    });
    act(() => {
      result.current.beginRename("site-1", "Home");
    });
    let first: Promise<boolean>;
    await act(async () => {
      first = result.current.saveRename();
      expect(await result.current.saveRename()).toBe(false);
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.savingRename).toBe(result.current.editor);
    await act(async () => {
      request.resolve(new Response(null, { status: 204 }));
    });
    expect(result.current.editor).toBeNull();
    expect(completeMutation).toHaveBeenCalledOnce();
    act(() => {
      result.current.beginRename("site-2", "Beach");
    });
    await act(async () => {
      expect(await result.current.saveRename()).toBe(false);
      refresh.resolve(true);
      expect(await first).toBe(true);
    });
    expect(result.current.savingRename).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => {
      expect(await result.current.saveRename()).toBe(true);
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      id: "location-1",
      kind: "location" as const,
      name: "Upstairs cellar",
      path: "/api/storage-locations",
      pendingStatus: "Updating location...",
      successMessage: "Location updated.",
    },
    {
      id: "site-1",
      kind: "site" as const,
      name: "Home cellar",
      path: "/api/sites",
      pendingStatus: "Updating site...",
      successMessage: "Site updated.",
    },
  ])("renames a $kind and completes its catalogue mutation", async (example) => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const { completeMutation, result, setStatus } = setup(example.kind);

    act(() => {
      result.current.beginRename(example.id, "Original name");
      result.current.setRename(example.name);
    });

    let saved = false;
    await act(async () => {
      saved = await result.current.saveRename();
    });

    expect(saved).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(example.path, {
      body: JSON.stringify({ id: example.id, name: example.name }),
      headers: {
        authorization: "Bearer test",
        "content-type": "application/json",
      },
      method: "PATCH",
    });
    expect(setStatus).toHaveBeenCalledWith(example.pendingStatus);
    expect(completeMutation).toHaveBeenCalledOnce();
    expect(completeMutation).toHaveBeenCalledWith({
      refresh: "catalogue",
      successMessage: example.successMessage,
    });
    expect(result.current.editor).toBeNull();
  });

  it.each(["location", "site"] as const)(
    "keeps the full opaque %s ID in rename and delete bodies",
    async (kind) => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);
      const { result } = setup(kind);
      const collection = kind === "site" ? "sites" : "storage-locations";
      for (const id of ["legacy # / ? % ID", ".", "..", "蓮".repeat(3000)]) {
        act(() => {
          result.current.beginRename(id, "Renamed");
        });
        await act(async () => {
          await result.current.saveRename();
        });
        await act(async () => {
          await result.current.remove(id);
        });
        expect(fetchMock.mock.calls).toEqual([
          [
            `/api/${collection}`,
            expect.objectContaining({
              method: "PATCH",
              body: JSON.stringify({ id, name: "Renamed" }),
            }),
          ],
          [
            `/api/${collection}/delete`,
            expect.objectContaining({ method: "POST", body: JSON.stringify({ id }) }),
          ],
        ]);
        fetchMock.mockClear();
      }
    },
  );

  it("retains the editor after validation and HTTP failures", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { completeMutation, result, setStatus } = setup("location");

    act(() => {
      result.current.beginRename("location-1", " ");
    });
    let saved = true;
    await act(async () => {
      saved = await result.current.saveRename();
    });
    expect(saved).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(setStatus).toHaveBeenLastCalledWith("Enter a location name before saving.");
    expect(result.current.editor).toEqual({
      id: "location-1",
      name: " ",
      error: "Location name is required.",
    });

    act(() => {
      result.current.setRename("Cellar");
    });
    await act(async () => {
      saved = await result.current.saveRename();
    });
    expect(saved).toBe(false);
    expect(setStatus).toHaveBeenLastCalledWith("Location was not updated.");
    expect(completeMutation).not.toHaveBeenCalled();
    expect(result.current.editor).toEqual({
      id: "location-1",
      name: "Cellar",
      error: "Location was not updated. Try again.",
    });
  });

  it.each([
    {
      id: "location-1",
      kind: "location" as const,
      path: "/api/storage-locations",
      pendingStatus: "Deleting location...",
      successMessage: "Location deleted. Bottles stayed in the site without a location.",
    },
    {
      id: "site-1",
      kind: "site" as const,
      path: "/api/sites",
      pendingStatus: "Deleting site...",
      successMessage: "Site deleted.",
    },
  ])("deletes a $kind with its exact completion contract", async (example) => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const { completeMutation, result, setStatus } = setup(example.kind);

    let removed = false;
    await act(async () => {
      removed = await result.current.remove(example.id);
    });

    expect(removed).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(example.path + "/delete", {
      headers: { authorization: "Bearer test", "content-type": "application/json" },
      method: "POST",
      body: JSON.stringify({ id: example.id }),
    });
    expect(setStatus).toHaveBeenCalledWith(example.pendingStatus);
    expect(completeMutation).toHaveBeenCalledWith({
      refresh: "catalogue",
      ...(example.kind === "site" ? { deletedSiteId: example.id } : {}),
      successMessage: example.successMessage,
    });
  });

  it("keeps a committed rename successful when completion reports a refresh issue", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const setStatus = vi.fn<(status: string) => void>();
    const completeMutation = vi.fn(async ({ successMessage }: MutationCompletion) => {
      setStatus(`${successMessage} Latest data could not be refreshed.`);
    });
    const { result } = renderHook(() =>
      useNamedResourceActions({
        beginOperation: () => ({ completeMutation, setStatus }),
        getAuthHeaders: async () => ({ authorization: "Bearer test" }),
        kind: "site",
      }),
    );

    act(() => {
      result.current.beginRename("site-1", "Home cellar");
    });
    let saved = false;
    await act(async () => {
      saved = await result.current.saveRename();
    });

    expect(saved).toBe(true);
    expect(setStatus).toHaveBeenLastCalledWith("Site updated. Latest data could not be refreshed.");
    expect(result.current.editor).toBeNull();
  });

  it("keeps the failed rename editable with connection feedback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const { completeMutation, result } = setup("site");

    act(() => {
      result.current.beginRename("site-1", "Home cellar");
    });

    await act(async () => {
      expect(await result.current.saveRename()).toBe(false);
    });
    expect(completeMutation).not.toHaveBeenCalled();
    expect(result.current.editor).toEqual({
      id: "site-1",
      name: "Home cellar",
      error: "Site was not updated. Check your connection and try again.",
    });
  });
});

function setup(kind: NamedResourceKind) {
  const completeMutation = vi.fn(
    async (_completion: MutationCompletion): Promise<void> => undefined,
  );
  const getAuthHeaders = vi.fn(async (): Promise<Record<string, string>> => ({
    authorization: "Bearer test",
  }));
  const setStatus = vi.fn<(status: string) => void>();
  const hook = renderHook(() =>
    useNamedResourceActions({
      beginOperation: () => ({ completeMutation, setStatus }),
      getAuthHeaders,
      kind,
    }),
  );
  return { ...hook, completeMutation, getAuthHeaders, setStatus };
}
