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
function open(
  drafts = new Map<string, CountDraft | null>(),
  onClose = vi.fn<() => void>(),
  outcome = false,
) {
  return render(
    <RackCheckDialog
      actor="actor"
      initialRack={rack.rackId}
      drafts={drafts}
      sites={sitesFixture}
      locations={locationsFixture}
      getAuthHeaders={async () => ({})}
      onClose={onClose}
      stock={{
        feedback: outcome
          ? { message: "Moved one bottle.", siteId: rack.siteId, rackId: rack.rackId }
          : null,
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
  const drafts = new Map<string, CountDraft | null>();
  const view = open(drafts);
  const input = await screen.findByLabelText("Seen");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  await user.type(input, "2");
  expect(screen.getByRole("alert").textContent).toContain("Reloading");
  expect(screen.queryByText(/Saved in this tab/u)).toBeNull();
  view.unmount();
  open(drafts);
  expect(await screen.findByDisplayValue("2")).toBeTruthy();
});

it("retains a count when storage becomes unreadable and lets the user clear it in memory", async () => {
  const user = userEvent.setup();
  const drafts = new Map<string, CountDraft | null>();
  const close = vi.fn<() => void>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(rack)),
  );
  const view = open(drafts, close);
  await user.type(await screen.findByLabelText("Seen"), "3");
  for (const method of ["getItem", "setItem", "removeItem"] as const)
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new Error("Blocked");
    });
  await user.click(screen.getByText("Review count"));
  await screen.findByText("2 extra");
  await user.click(screen.getByText("Finish and clear count"));
  await user.click(screen.getByText("Clear count"));
  expect(close).toHaveBeenCalledOnce();
  view.unmount();
  vi.restoreAllMocks();
  open(drafts);
  expect(await screen.findByLabelText("Seen")).toHaveValue("");
});
it("retains a scoped correction outcome on transient failure but hides it on denial", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...rack, canEdit: true }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 })),
  );
  open(new Map(), vi.fn<() => void>(), true);
  await user.click(await screen.findByText("Review count"));
  await screen.findByText("Retry rack");
  expect(screen.queryByText("Moved one bottle.")).toBeTruthy();
  await user.click(screen.getByText("Retry rack"));
  await screen.findByText("Retry rack");
  expect(screen.queryByText("Moved one bottle.")).toBeNull();
});
it("keeps observations editable if too many exact identities were requested", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(rack))
      .mockResolvedValueOnce(new Response(null, { status: 413 }))
      .mockResolvedValueOnce(Response.json(rack)),
  );
  open();
  await user.click(await screen.findByText(/Identify a bottle/u));
  await user.click(await screen.findByText("Seen here"));
  await user.click(screen.getByText("Review count"));
  await user.click(await screen.findByText("Edit count"));
  await user.click(screen.getByText("Unlink from count"));
  expect(screen.getByLabelText("Seen")).toHaveValue("1");
});
