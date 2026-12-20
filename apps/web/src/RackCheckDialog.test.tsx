import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { RackCheckDialog } from "./RackCheckDialog.tsx";
import { inventoryItemFixture, locationsFixture, sitesFixture } from "./test/catalogue-fixtures.ts";
import { countKey, type CountDraft } from "./rack-count.ts";
const rack = {
  siteId: "site-owner",
  rackId: "location-left",
  canEdit: false,
  stockKey: "baseline",
  bottles: [{ ...inventoryItemFixture(), ordinary: true, reservedFor: null, stockRevision: 0 }],
};
const key = countKey("actor", rack.siteId, rack.rackId);
function open(unsaved = new Map<string, CountDraft>()) {
  return render(
    <RackCheckDialog
      actor="actor"
      initialRack={rack.rackId}
      unsaved={unsaved}
      sites={sitesFixture}
      locations={locationsFixture}
      getAuthHeaders={async () => ({})}
      onClose={vi.fn<() => void>()}
      stock={{
        feedback: null,
        query: "",
        blocked: false,
        filtered: false,
        dismiss: vi.fn<() => void>(),
        change: vi.fn(),
        send: vi.fn(),
      }}
    />,
  );
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});
it("keeps a count hidden across temporary authentication failure, resumes read-only and clears on lost membership", async () => {
  const user = userEvent.setup();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(rack))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json(rack))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", send);
  open();
  await user.type(await screen.findByLabelText("Seen"), "0");
  const before = sessionStorage.getItem(key);
  expect(before).toContain('"observed":0');
  await user.click(screen.getByText("Review count"));
  await screen.findByText("Retry rack");
  expect(screen.queryByText(/Pinnacle/u)).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(before);
  await user.click(screen.getByText("Retry rack"));
  await screen.findByText("1 missing");
  expect(screen.queryByText("Investigate shortage")).toBeNull();
  await user.click(screen.getByText("Recheck"));
  await screen.findByText("Rack or access unavailable.");
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(send.mock.calls.map((call) => call[0])).toEqual(
    Array.from({ length: 4 }, () => "/api/stock/rack-check"),
  );
});
it("keeps the latest count in the workspace when storage fills and never advertises a stale save", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(rack)),
  );
  const unsaved = new Map<string, CountDraft>();
  const view = open(unsaved);
  const input = await screen.findByLabelText("Seen");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  await user.type(input, "2");
  expect(screen.getByRole("alert").textContent).toContain("Reloading");
  expect(screen.queryByText(/Saved in this tab/u)).toBeNull();
  view.unmount();
  open(unsaved);
  expect(await screen.findByDisplayValue("2")).toBeTruthy();
});
