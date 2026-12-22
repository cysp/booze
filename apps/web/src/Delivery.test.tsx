import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { DeliveryProgress, DeliveryProvider, useDelivery } from "./Delivery.tsx";
import { useBottleController, useCaptureController } from "./useCatalogueControllers.ts";
import { initialFormState } from "./inventory-model.ts";
import { inventoryItemFixture, locationsFixture, sitesFixture } from "./test/catalogue-fixtures.ts";

const home = { siteId: "site-owner", storageLocationId: "location-left" };
const shared = { siteId: "site-editor", storageLocationId: "location-shared" };
const auth = async () => ({});
const summary = {
  inStockBottleCount: 0,
  drinkQueueBottleCount: 0,
  captures: { processing: 0, actionable: 0, imported: 0 },
};
function Wrapper({ children }: { readonly children: ReactNode }) {
  return <DeliveryProvider scope="owner">{children}</DeliveryProvider>;
}
function openTab() {
  const context = {
    getAuthHeaders: auth,
    beginOperation: () => ({
      setStatus: vi.fn<(message: string) => void>(),
      completeMutation: vi.fn<() => Promise<void>>(),
    }),
    refreshSites: vi.fn<() => Promise<void>>(),
  };
  return renderHook(
    ({ writableSites, locations }) => {
      const common = { ...context, writableSites, locations };
      return {
        delivery: useDelivery(),
        bottles: useBottleController(common),
        photos: useCaptureController(common),
      };
    },
    {
      wrapper: Wrapper,
      initialProps: { writableSites: sitesFixture, locations: locationsFixture },
    },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
it("carries a confirmed destination across entry methods and reloads without overriding explicit choices", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ data: { intakeComplete: true, bottleIds: ["delivered"] } }),
  );
  let tab = openTab();
  act(() => {
    tab.result.current.delivery.start();
  });
  const id = tab.result.current.delivery.deliveryId;
  await act(async () => {
    await tab.result.current.bottles.saveBottle({
      kind: "add",
      form: { ...initialFormState, ...shared, quantity: "2", wineryName: "Estate" },
      allocation: {
        deliveryId: id,
        supplier: "Winery",
        acquiredAt: "2026-01-19",
        splits: [{ quantity: 2, storageLocationId: shared.storageLocationId }],
      },
    });
  });
  expect(tab.result.current.photos.captureForm).toMatchObject({
    ...shared,
    delivery: { deliveryId: id, supplier: "Winery", acquiredAt: "2026-01-19" },
    quantity: "1",
    position: "",
  });
  tab.unmount();
  tab = openTab();
  expect(tab.result.current.photos.captureForm).toMatchObject(shared);
  const photo = { ...tab.result.current.photos.captureForm, ...home, position: "A", quantity: "3" };
  act(() => {
    tab.result.current.photos.setCaptureForm(photo);
  });
  await act(async () => {
    await tab.result.current.photos.submitCapture(photo, []);
  });
  act(() => {
    tab.result.current.bottles.openAddBottle();
  });
  expect(tab.result.current.bottles.addAction.form).toMatchObject({
    ...home,
    position: "",
    quantity: "1",
  });
  tab.unmount();
  tab = openTab();
  act(() => {
    tab.result.current.bottles.openAddBottle();
  });
  expect(tab.result.current.bottles.addAction.form).toMatchObject(home);
  act(() => {
    tab.result.current.bottles.openAddBottle(
      locationsFixture.find((item) => item.id === shared.storageLocationId),
    );
  });
  expect(tab.result.current.bottles.addAction.form).toMatchObject(shared);
  act(() => {
    tab.result.current.bottles.openAddMore(inventoryItemFixture(shared));
  });
  expect(tab.result.current.bottles.addAction.form).toMatchObject(shared);
  tab.rerender({ writableSites: sitesFixture, locations: [] });
  expect(tab.result.current.photos.captureForm).toMatchObject({
    siteId: home.siteId,
    storageLocationId: "",
  });
  tab.rerender({ writableSites: sitesFixture.slice(1), locations: locationsFixture });
  act(() => {
    tab.result.current.bottles.openAddBottle();
  });
  expect(tab.result.current.bottles.addAction.form).toMatchObject({
    siteId: shared.siteId,
    storageLocationId: "",
  });
  tab.rerender({ writableSites: sitesFixture, locations: locationsFixture });
  act(() => {
    tab.result.current.delivery.finish();
  });
  expect(tab.result.current.photos.captureForm.storageLocationId).toBe("");
  act(() => {
    tab.result.current.bottles.openAddBottle();
  });
  expect(tab.result.current.bottles.addAction.form.storageLocationId).toBe("");
});

it("preserves an edited photo draft and ignores a superseded completion", () => {
  const { result } = openTab();
  act(() => {
    result.current.delivery.start();
  });
  const original = result.current.delivery;
  const draft = { ...result.current.photos.captureForm, ...shared, quantity: "4" };
  act(() => {
    result.current.photos.setCaptureForm(draft);
  });
  act(() => {
    result.current.delivery.setDefaults({ supplier: "New", acquiredAt: "" });
  });
  act(() => {
    original.remember(original.deliveryId, home, {
      supplier: "Previous",
      acquiredAt: "2026-01-17",
    });
  });
  expect(result.current.delivery.supplier).toBe("New");
  act(() => {
    result.current.delivery.remember(original.deliveryId, home);
  });
  expect(result.current.photos.captureForm).toEqual(draft);
  const previous = result.current.delivery;
  act(() => {
    previous.finish();
    result.current.delivery.start();
  });
  act(() => {
    previous.remember(previous.deliveryId, shared, {
      supplier: "Previous",
      acquiredAt: "2026-01-17",
    });
  });
  expect(result.current.delivery.supplier).toBe("");
  expect(result.current.delivery.destination).toBeUndefined();
  expect(result.current.photos.captureForm).toEqual(draft);
});

it("keeps a failed delivery read visible during a retry until fresh totals arrive", async () => {
  const id = crypto.randomUUID();
  sessionStorage.setItem(
    "booze:delivery:v1:owner",
    JSON.stringify({ deliveryId: id, supplier: "", acquiredAt: "" }),
  );
  const pending = Promise.withResolvers<Response>();
  const response = (added: number) =>
    Response.json({ deliveryId: id, added, pending: 1, putAway: 0 });
  const fetchMock = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(response(2))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockReturnValueOnce(pending.promise);
  vi.stubGlobal("fetch", fetchMock);
  const onPhotos = vi.fn<() => void>();
  const view = () => (
    <DeliveryProgress canWrite summary={{ ...summary }} getAuthHeaders={auth} onPhotos={onPhotos} />
  );
  const tab = render(view(), { wrapper: Wrapper });
  expect(await screen.findByText(/2 added/u)).toBeVisible();
  tab.rerender(view());
  fireEvent.click(await screen.findByText("Retry delivery totals"));
  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  expect(screen.getByText("Retry delivery totals")).toBeVisible();
  expect(screen.queryByText(/2 added/u)).toBeNull();
  await act(async () => {
    pending.resolve(response(5));
    await pending.promise;
  });
  expect(await screen.findByText(/5 added/u)).toBeVisible();
});
