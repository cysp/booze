import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { captureSummarySchema } from "../shared/capture-read-resources.ts";
import { captureFixture } from "./test/catalogue-fixtures.ts";
import { CaptureDrafts, useCapturePhotos, useReviewDraft } from "./CaptureDrafts.tsx";
import { initialCaptureFormState } from "./inventory-model.ts";
import { bottleFields, wineFields } from "./review-fields.ts";
import { clearCapturePhotos, markCapturePending } from "./capture-recovery.ts";
import * as storage from "./capture-photo-store.ts";

const form = {
  ...initialCaptureFormState,
  siteId: "site-owner",
  quantity: "6",
  position: "Shelf 2",
  storageLocationId: "location-left",
};
const summary = captureSummarySchema.parse({
  ...captureFixture(),
  imageCount: 1,
  previewImage: null,
});
const original = {
  wine: {
    ...Object.fromEntries(wineFields.map(([name]) => [name, ""])),
    vintageStatus: "year",
    alcoholPercent: "12?",
  },
  grapeVarieties: ["Pinot Noir"],
  bottle: Object.fromEntries(bottleFields.map(([name]) => [name, ""])),
  copiedNames: [],
  unresolvedNumbers: ["wine.alcoholPercent"],
};
const photo = new File(["abc"], "front.jpg", { type: "image/jpeg" });
const files = [photo];

function openTab(scope = "person", revision = 1, ready = true) {
  const setForm = vi.fn<(next: typeof form) => void>();
  let sitesReady = ready;
  let writable = new Set([form.siteId]);
  function Wrapper({ children }: { readonly children: ReactNode }): ReactElement {
    return (
      <CaptureDrafts
        siteId={form.siteId}
        writableSiteIds={writable}
        recovery={{ scope, form, setForm, sitesReady }}
      >
        <>{children}</>
      </CaptureDrafts>
    );
  }
  const hook = renderHook(
    () => ({
      photos: useCapturePhotos(form.siteId),
      review: useReviewDraft(summary, { draft: original, revision }),
    }),
    { wrapper: Wrapper },
  );
  return {
    ...hook,
    setForm,
    changeSites(ids: readonly string[]) {
      sitesReady = true;
      writable = new Set(ids);
      hook.rerender();
    },
    async restored() {
      await waitFor(() => {
        expect(hook.result.current.photos.restoring).toBe(false);
      });
      return hook.result.current;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it("recovers unfinished corrections at their original revision and releases the pending lock", async () => {
  const tab = openTab();
  const updated = { ...original, bottle: { ...original.bottle, notes: "keep this note" } };
  act(() => {
    tab.result.current.review.change(updated);
  });
  act(() => {
    tab.result.current.review.begin();
  });
  tab.unmount();
  const other = openTab("another person");
  expect((await other.restored()).review.dirty).toBe(false);
  other.unmount();
  const reopened = openTab("person", 2);
  const { review } = await reopened.restored();
  expect(review).toMatchObject({ draft: updated, dirty: true, pending: false, revision: 1 });
  act(() => {
    review.discard();
  });
  expect(reopened.result.current.review).toMatchObject({
    draft: original,
    dirty: false,
    revision: 2,
  });
  reopened.unmount();
  expect((await openTab().restored()).review.dirty).toBe(false);
});

it("waits for the site directory and forgets both drafts after a loss of access", async () => {
  vi.spyOn(storage, "savePhotos").mockResolvedValue();
  const remove = vi.spyOn(storage, "deletePhotos").mockResolvedValue();
  const load = vi.spyOn(storage, "loadPhotos").mockResolvedValue(files);
  const tab = openTab();
  act(() => {
    tab.result.current.photos.select([...files]);
    tab.result.current.review.change({ ...original, grapeVarieties: [] });
  });
  tab.unmount();
  const reload = openTab("person", 1, false);
  expect(reload.result.current.photos.restoring).toBe(true);
  reload.changeSites([]);
  const restored = await reload.restored();
  expect(restored.review.dirty).toBe(false);
  expect(restored.photos.files).toHaveLength(0);
  expect(remove).toHaveBeenCalledOnce();
  expect(load).not.toHaveBeenCalled();
  reload.unmount();
  expect((await openTab().restored()).review.dirty).toBe(false);
  expect(sessionStorage.length).toBe(0);
});

it("an acknowledged upload cannot reappear during refresh, even if the photo write finishes later", async () => {
  const pending = Promise.withResolvers<null>();
  vi.spyOn(storage, "savePhotos").mockImplementation(async () => {
    await pending.promise;
  });
  const selected = [...files];
  const tab = openTab();
  act(() => {
    tab.result.current.photos.select(selected);
  });
  expect(sessionStorage.length).toBe(1);
  const refresh = Promise.withResolvers<null>();
  let submission: Promise<void> | undefined;
  act(() => {
    submission = tab.result.current.photos.submit(async (selection) => {
      clearCapturePhotos("person", selection);
      await refresh.promise;
      return { kind: "submitted", message: "OK" };
    });
  });
  expect(sessionStorage.length).toBe(0);
  pending.resolve(null);
  await act(async () => {
    await pending.promise;
  });
  expect(sessionStorage.length).toBe(0);
  await act(async () => {
    refresh.resolve(null);
    await submission;
  });
  expect(tab.result.current.photos.files).toHaveLength(0);
  expect(tab.result.current.photos.recoveryMessage).toBeNull();
});

it("only offers an interrupted submission with its original receipt and restores the selected location and quantity", async () => {
  vi.spyOn(storage, "savePhotos").mockResolvedValue();
  vi.spyOn(storage, "loadPhotos").mockResolvedValue([...files]);
  const selected = [...files];
  const operationId = crypto.randomUUID();
  const receipt = "booze:addition:v1:capture:person:site-owner";
  const tab = openTab();
  act(() => {
    tab.result.current.photos.select(selected);
  });
  sessionStorage.setItem(receipt, JSON.stringify({ operationId, fingerprint: "0".repeat(64) }));
  markCapturePending("person", selected, operationId);
  tab.unmount();

  const retry = openTab();
  const { photos } = await retry.restored();
  expect(photos.result?.kind).toBe("pending");
  expect(photos.files).toEqual(files);
  expect(retry.setForm).toHaveBeenCalledWith(form);
  retry.unmount();

  sessionStorage.removeItem(receipt);
  const missingReceipt = openTab();
  expect((await missingReceipt.restored()).photos.files).toHaveLength(0);
  expect(sessionStorage.length).toBe(0);
});

it("keeps the selection in memory when storage fails and clears the warning on removal", async () => {
  vi.spyOn(storage, "savePhotos").mockRejectedValue(new Error("Quota"));
  const tab = openTab();
  act(() => {
    tab.result.current.photos.select([...files]);
  });
  await waitFor(() => {
    expect(tab.result.current.photos.recoveryMessage).toContain("only in memory");
  });
  expect(tab.result.current.photos.files).toEqual(files);
  expect(sessionStorage.length).toBe(0);
  act(() => {
    tab.result.current.photos.remove(photo);
  });
  expect(tab.result.current.photos.recoveryMessage).toBeNull();
});

it("keeps a pending upload recoverable across a temporary photo read failure", async () => {
  vi.spyOn(storage, "savePhotos").mockResolvedValue();
  const remove = vi.spyOn(storage, "deletePhotos").mockResolvedValue();
  vi.spyOn(storage, "loadPhotos")
    .mockRejectedValueOnce(new Error("Read aborted"))
    .mockResolvedValue([...files]);
  const selected = [...files];
  const operationId = crypto.randomUUID();
  const tab = openTab();
  act(() => {
    tab.result.current.photos.select(selected);
  });
  sessionStorage.setItem(
    "booze:addition:v1:capture:person:site-owner",
    JSON.stringify({ operationId, fingerprint: "0".repeat(64) }),
  );
  markCapturePending("person", selected, operationId);
  tab.unmount();

  const interrupted = openTab();
  expect((await interrupted.restored()).photos.reselect).toBe(true);
  interrupted.unmount();
  expect(remove).not.toHaveBeenCalled();

  const reopened = openTab();
  const { photos } = await reopened.restored();
  expect(photos.files).toEqual(files);
  expect(photos.expectedOperationId).toBe(operationId);
  expect(reopened.setForm).toHaveBeenCalledWith(form);
  reopened.unmount();

  vi.mocked(storage.loadPhotos).mockRejectedValueOnce(new Error("Read aborted"));
  const revoked = openTab();
  expect((await revoked.restored()).photos.reselect).toBe(true);
  revoked.changeSites([]);
  expect(remove).toHaveBeenCalledOnce();
  revoked.unmount();
  expect((await openTab().restored()).photos.files).toHaveLength(0);
});

it("an abandoned read cannot forget the selection being recovered by a new workspace", async () => {
  const pending = Promise.withResolvers<readonly File[]>();
  vi.spyOn(storage, "savePhotos").mockResolvedValue();
  vi.spyOn(storage, "loadPhotos")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue([...files]);
  const first = openTab();
  act(() => {
    first.result.current.photos.select([...files]);
  });
  first.unmount();
  const abandoned = openTab();
  abandoned.unmount();
  const resumed = openTab();
  expect((await resumed.restored()).photos.files).toEqual(files);
  await act(async () => {
    pending.reject(new Error("Read aborted"));
  });
  resumed.unmount();
  expect((await openTab().restored()).photos.files).toEqual(files);
});

it("late acknowledgement for a replaced selection cannot clear the newer one", async () => {
  vi.spyOn(storage, "savePhotos").mockResolvedValue();
  const first = [...files];
  const next = [new File(["xyz"], "new.jpg")];
  const tab = openTab();
  act(() => {
    tab.result.current.photos.select(first);
  });
  act(() => {
    tab.result.current.photos.select(next);
  });
  clearCapturePhotos("person", first);
  tab.unmount();
  vi.spyOn(storage, "loadPhotos").mockResolvedValue(next);
  expect((await openTab().restored()).photos.files).toEqual(next);
});

it("releases a resumed retry identity only on definitive rejection", async () => {
  vi.spyOn(storage, "savePhotos").mockResolvedValue();
  vi.spyOn(storage, "loadPhotos").mockResolvedValue([...files]);
  const selected = [...files];
  const receipt = "booze:addition:v1:capture:person:site-owner";
  const operationId = crypto.randomUUID();
  const tab = openTab();
  act(() => {
    tab.result.current.photos.select(selected);
  });
  sessionStorage.setItem(receipt, JSON.stringify({ operationId, fingerprint: "0".repeat(64) }));
  markCapturePending("person", selected, operationId);
  tab.unmount();
  const retry = openTab();
  const { photos } = await retry.restored();
  sessionStorage.removeItem(receipt);
  await act(async () => photos.submit(async () => ({ kind: "failed", message: "Rejected" })));
  expect(retry.result.current.photos.expectedOperationId).toBeUndefined();
  expect(retry.result.current.photos.retryUnchanged).toBe(false);
});

it("restores a photo allocation without requiring a correction save, then clears it on confirmed import", async () => {
  const tab = openTab();
  const allocation = {
    acquiredAt: "2026-01-02",
    supplier: "Estate",
    deliveryId: crypto.randomUUID(),
    needsPutAway: false,
    reserved: false,
    reservedFor: "",
    quantity: "4",
    storageLocationId: "location-left",
    position: "Row two",
    extra: [
      {
        quantity: "1",
        volumeMl: "",
        storageLocationId: "",
        position: "",
        barcode: "",
        lotCode: "",
        bottleNumber: "",
        reserved: false,
        reservedFor: "",
        needsPutAway: true,
        notes: "Gift",
      },
    ],
  };
  act(() => {
    tab.result.current.review.allocate(allocation);
  });
  tab.unmount();
  const reopened = openTab();
  const { review } = await reopened.restored();
  expect(review).toMatchObject({ allocation, dirty: false, pending: false, revision: 1 });
  act(() => {
    review.begin().imported();
  });
  expect(reopened.result.current.review.allocation).toBeUndefined();
  reopened.unmount();
  expect((await openTab().restored()).review.allocation).toBeUndefined();
});

it("keeps an uncertain upload locked after removing the last reselected photo", async () => {
  vi.spyOn(storage, "savePhotos").mockResolvedValue();
  vi.spyOn(storage, "deletePhotos").mockResolvedValue();
  vi.spyOn(storage, "loadPhotos").mockRejectedValue(new Error("Photos expired"));
  const operationId = crypto.randomUUID();
  const selected = [photo];
  const first = openTab();
  act(() => {
    first.result.current.photos.select(selected);
  });
  sessionStorage.setItem(
    "booze:addition:v1:capture:person:site-owner",
    JSON.stringify({ operationId, fingerprint: "0".repeat(64) }),
  );
  markCapturePending("person", selected, operationId);
  first.unmount();

  const retry = openTab();
  expect((await retry.restored()).photos.reselect).toBe(true);
  act(() => {
    retry.result.current.photos.select([photo]);
  });
  act(() => {
    retry.result.current.photos.remove(photo);
  });
  retry.unmount();

  const next = openTab();
  expect((await next.restored()).photos).toMatchObject({
    files: [],
    reselect: true,
    retryUnchanged: true,
    expectedOperationId: operationId,
  });
  expect(next.setForm).toHaveBeenCalledWith(form);
});
