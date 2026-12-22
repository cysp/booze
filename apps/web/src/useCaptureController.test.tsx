import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { problemResponse } from "../worker/api/http.ts";
import { sitesFixture } from "./test/catalogue-fixtures.ts";
import { useCaptureController } from "./useCatalogueControllers.ts";

afterEach(() => vi.unstubAllGlobals());

it("shows the API's actionable problem detail when a capture cannot be imported", async () => {
  const message =
    "Capture processing changed before import. Refresh the capture before trying again.";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      problemResponse({
        status: 400,
        title: "Request failed",
        detail: message,
      }),
    ),
  );
  const setStatus = vi.fn<(status: string) => void>();
  const completeMutation = vi.fn(async (): Promise<void> => {
    await Promise.resolve();
  });
  const { result } = renderHook(() =>
    useCaptureController({
      beginOperation: () => ({ completeMutation, setStatus }),
      getAuthHeaders: async () => ({}),
      refreshSites: vi.fn(),
      writableSites: sitesFixture,
    }),
  );
  await act(async () => {
    await result.current.importCapture("capture");
  });
  expect(setStatus).toHaveBeenLastCalledWith(`Import failed: ${message}`);
  expect(completeMutation).not.toHaveBeenCalled();
});

it("persists the review snapshot with its revision and returns the confirmed server revision", async () => {
  const candidate = {
    wine: { wineryName: "RIKARD", designation: "", grapeVarieties: ["Shiraz"] },
    bottle: {},
  };
  const fetchMock = vi.fn(async () =>
    Response.json({ data: { reviewCandidate: candidate, reviewRevision: 3 } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const completeMutation = vi.fn(async (): Promise<void> => {
    await Promise.resolve();
  });
  const { result } = renderHook(() =>
    useCaptureController({
      beginOperation: () => ({ completeMutation, setStatus: vi.fn<(message: string) => void>() }),
      getAuthHeaders: async () => ({}),
      refreshSites: vi.fn(),
      writableSites: sitesFixture,
    }),
  );
  await act(async () => {
    expect(await result.current.saveCaptureReview("capture # / ? % ID", 2, candidate)).toEqual({
      ok: true,
      reviewCandidate: candidate,
      reviewRevision: 3,
    });
  });
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/bottle-captures/review",
    expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ expectedRevision: 2, candidate, captureId: "capture # / ? % ID" }),
    }),
  );
  expect(completeMutation).toHaveBeenCalledWith(expect.objectContaining({ refresh: "captures" }));
});

it("tracks the canonical submitted capture ID before refreshing its page", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ data: { captureId: "capture / opaque", intakeComplete: true } }),
    ),
  );
  const trackPendingCapture = vi.fn<(id: string) => void>();
  const completeMutation = vi.fn(async () => {
    expect(trackPendingCapture).toHaveBeenCalledWith("capture / opaque");
  });
  const { result } = renderHook(() =>
    useCaptureController({
      additionScope: "pending-tracking",
      beginOperation: () => ({ completeMutation, setStatus: vi.fn<(message: string) => void>() }),
      getAuthHeaders: async () => ({}),
      refreshSites: vi.fn(),
      writableSites: sitesFixture,
      trackPendingCapture,
    }),
  );
  await act(async () => {
    await result.current.submitCapture(
      {
        siteId: "site-owner",
        site: "Home",
        storageLocationId: "",
        location: "",
        position: "",
        quantity: "1",
      },
      [],
    );
  });
  expect(trackPendingCapture).toHaveBeenCalledExactlyOnceWith("capture / opaque");
});

it("keeps dot segments and long capture IDs in the body for review, confirmation, retry and delete", async () => {
  const candidate = { wine: { wineryName: "Maker", designation: "Reserve" }, bottle: {} };
  const fetchMock = vi.fn(async () =>
    Response.json({ data: { reviewRevision: 1, reviewCandidate: candidate } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() =>
    useCaptureController({
      beginOperation: () => ({
        completeMutation: vi.fn<() => Promise<void>>(),
        setStatus: vi.fn<(message: string) => void>(),
      }),
      getAuthHeaders: async () => ({}),
      refreshSites: vi.fn(),
      writableSites: sitesFixture,
    }),
  );
  for (const captureId of [".", "..", "蓮".repeat(3000)]) {
    await act(async () => {
      await result.current.retryCapture(captureId);
      await result.current.deleteCapture(captureId);
      await result.current.saveCaptureReview(captureId, 0, candidate);
      await result.current.importCapture(captureId, undefined, { expectedReviewRevision: 1 });
    });
    for (const action of ["retry", "delete"]) {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/bottle-captures/${action}`,
        expect.objectContaining({ method: "POST", body: JSON.stringify({ id: captureId }) }),
      );
    }
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bottle-captures/review",
      expect.objectContaining({
        body: JSON.stringify({ expectedRevision: 0, candidate, captureId }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bottle-captures/import",
      expect.objectContaining({ body: JSON.stringify({ expectedReviewRevision: 1, captureId }) }),
    );
  }
});

it("releases the camera after intake even while the catalogue refresh is outstanding", async () => {
  const refresh = Promise.withResolvers<null>();
  const started = Promise.withResolvers<null>();
  vi.stubGlobal("fetch", async () =>
    Response.json({ data: { captureId: "one", intakeComplete: true } }),
  );
  const { result } = renderHook(() =>
    useCaptureController({
      additionScope: "slow-directory",
      beginOperation: () => ({
        setStatus: vi.fn<(status: string) => void>(),
        completeMutation: async () => {
          started.resolve(null);
          await refresh.promise;
        },
      }),
      getAuthHeaders: async () => ({}),
      refreshSites: vi.fn(),
      writableSites: sitesFixture,
    }),
  );
  let completed = false;
  await act(async () => {
    void result.current.submitCapture(result.current.captureForm, []).then(() => {
      completed = true;
      return null;
    });
    await started.promise;
  });
  try {
    expect(result.current.isSaving).toBe(false);
    expect(completed).toBe(true);
  } finally {
    await act(async () => {
      refresh.resolve(null);
      await refresh.promise;
    });
  }
});

it.each(["different", "only server", "only browser"])(
  "warns when the winning photo allocation differs (%s)",
  async (scenario) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: {
            bottleIds: ["winner", "second"],
            allocation:
              scenario === "only browser"
                ? undefined
                : { splits: [{ storageLocationId: null, quantity: 2 }] },
          },
        }),
      ),
    );
    const completeMutation = vi.fn(async () => {
      await Promise.resolve();
    });
    const { result } = renderHook(() =>
      useCaptureController({
        beginOperation: () => ({ completeMutation, setStatus: vi.fn<(message: string) => void>() }),
        getAuthHeaders: async () => ({}),
        refreshSites: vi.fn(),
        writableSites: sitesFixture,
      }),
    );
    await act(async () => {
      expect(
        await result.current.importCapture("capture", undefined, {
          expectedReviewRevision: 0,
          ...(scenario === "only server"
            ? {}
            : { allocation: { splits: [{ storageLocationId: "rack", quantity: 2 }] } }),
        }),
      ).toEqual({ ok: true, differentAllocation: true });
    });
    expect(completeMutation).toHaveBeenCalledWith({
      refresh: "catalogue",
      receiptId: "winner",
      successMessage:
        "2 bottles saved. This capture was already imported with different bottle details. Check the saved bottles in inventory.",
    });
  },
);

it("reports the winning quantity and different wine even with identical placement", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ data: { bottleIds: ["first", "second"], wineVintageId: "other" } }),
    ),
  );
  const completeMutation = vi.fn(async () => {
    await Promise.resolve();
  });
  const { result } = renderHook(() =>
    useCaptureController({
      beginOperation: () => ({ completeMutation, setStatus: vi.fn<(message: string) => void>() }),
      getAuthHeaders: async () => ({}),
      refreshSites: vi.fn(),
      writableSites: sitesFixture,
    }),
  );
  await act(async () => {
    expect(await result.current.importCapture("capture", "chosen")).toEqual({
      ok: true,
      differentAllocation: true,
    });
  });
  expect(completeMutation).toHaveBeenCalledWith({
    refresh: "catalogue",
    receiptId: "first",
    successMessage:
      "2 bottles saved. This capture was already imported to a different wine. Check the saved bottles in inventory.",
  });
});
