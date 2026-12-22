import { enabledButton } from "./test/enabledButton.ts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BottleDetails } from "./BottleDetails.tsx";
import { BottleModal } from "./BottleModal.tsx";
import { inventoryItemFixture, locationsFixture, sitesFixture } from "./test/catalogue-fixtures.ts";
import { useBottleController } from "./useCatalogueControllers.ts";

const original = inventoryItemFixture({
  volumeMl: 1500,
  barcode: "keep original",
  lotCode: "old lot",
  bottleNumber: "7",
  bottleNotes: "old condition",
  status: "consumed",
});
const auth = async () => ({});
const posts: string[] = [];
let loseResponse = false;
let invalid = false;
let pending: Promise<Response> | undefined;
beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/bottles/")) return Response.json({ data: original });
    if (url === "/api/additions/bottles" && typeof init?.body === "string") {
      posts.push(init.body);
      if (pending !== undefined) return pending;
      if (invalid) return Response.json({ detail: "Check this bottle" }, { status: 422 });
      if (loseResponse) throw new Error("Lost response");
      return Response.json({ data: { bottleIds: ["new"] } });
    }
    return Response.json({ data: [], totalCount: 0, nextPageToken: null });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  posts.length = 0;
  loseResponse = false;
  invalid = false;
  pending = undefined;
});
const writable = sitesFixture.slice(0, 2);
function Workspace({
  actor = "owner",
  sites = writable,
  sitesLoaded = true,
  locations = locationsFixture,
  saving = false,
} = {}) {
  const controller = useBottleController({
    additionScope: actor,
    beginOperation: () => ({
      setStatus: vi.fn<(message: string) => void>(),
      completeMutation: vi.fn<() => Promise<void>>(),
    }),
    getAuthHeaders: auth,
    writableSites: sites,
    sitesLoaded,
  });
  const shared = {
    getAuthHeaders: auth,
    isSaving: saving || controller.isSaving,
    sites,
    locations,
  };
  if (controller.dialog.kind === "details")
    return (
      <BottleDetails
        {...shared}
        item={controller.dialog.item}
        canEdit
        onClose={controller.closeBottleDialog}
        onAddMore={controller.openAddMore}
        onSubmit={controller.saveBottleEdit}
        onDelete={async () => false}
        onStatusChange={async () => false}
      />
    );
  if (controller.dialog.kind === "add")
    return (
      <BottleModal
        {...shared}
        action={controller.addAction}
        onDismiss={controller.closeBottleDialog}
        onClose={controller.cancelAddition}
        onSubmit={controller.saveBottle}
      />
    );
  return (
    <>
      <button
        onClick={() => {
          controller.openAddBottle();
        }}
      >
        New
      </button>
      <button
        onClick={() => {
          void controller.openBottleDetails(original);
        }}
      >
        Details
      </button>
    </>
  );
}
const button = async (name: string) => screen.findByRole("button", { name });
const field = (name: string) => screen.getByRole("textbox", { name });
it("adds more of a stored vintage from history without copying physical identifiers, notes or position", async () => {
  const user = userEvent.setup();
  render(<Workspace />);
  await user.click(await button("Details"));
  await user.click(await button("Add more of this wine"));
  expect(screen.getByRole("heading", { name: /2023 Pinnacle Series Shiraz/u })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Winery" })).not.toBeInTheDocument();
  expect(field("Bottle size")).toHaveValue("1500");
  expect(field("Position note")).toHaveValue("");
  expect(posts).toHaveLength(0);
  await user.click(await enabledButton("Save bottle"));
  await button("New");
  expect(JSON.parse(posts[0] ?? "")).toEqual({
    operationId: expect.any(String) as unknown,
    siteId: original.siteId,
    storageLocationId: original.storageLocationId,
    positionHint: "",
    wineVintageId: original.wineVintageId,
    expectedWine: expect.objectContaining({
      wineVintageId: original.wineVintageId,
      appellation: original.appellation,
      brandName: original.brandName,
      designation: original.designation,
    }) as unknown,
    quantity: 1,
    bottle: { volumeMl: 1500, barcode: "", bottleNumber: "", lotCode: "", notes: "" },
  });
  await user.click(await button("New"));
  expect(field("Winery")).toHaveValue("");
});
it("offers the original form and evidence after reload and preserves the same unconfirmed addition", async () => {
  const user = userEvent.setup();
  let tab = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Estate" } });
  fireEvent.change(field("Designation (optional)"), { target: { value: "Reserve" } });
  await user.click(screen.getByRole("combobox", { name: /Bottle location/u }));
  await user.click(await screen.findByRole("option", { name: "Home cellar / Left rack" }));
  await user.click(screen.getByText("Bottle identifiers and notes"));
  fireEvent.change(field("Position note"), { target: { value: "Row one" } });
  fireEvent.change(field("Bottle notes"), { target: { value: "Keep me" } });
  await user.click(screen.getByText("More wine details"));
  await user.click(await button("Add review"));
  fireEvent.change(screen.getByRole("textbox", { name: /^Source.*Required/iu }), {
    target: { value: "Guide" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: /^Rating.*Required/iu }), {
    target: { value: "97" },
  });
  tab.unmount();
  tab = render(<Workspace />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  expect(field("Winery")).toHaveValue("Estate");
  expect(field("Bottle notes")).toHaveValue("Keep me");
  expect(field("Position note")).toHaveValue("Row one");
  expect(posts).toHaveLength(0);
  loseResponse = true;
  await user.click(await enabledButton("Save bottle"));
  await screen.findByRole("alert");
  expect(field("Winery")).toBeDisabled();
  tab.unmount();
  loseResponse = false;
  render(<Workspace />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  expect(field("Winery")).toBeDisabled();
  await user.click(await enabledButton("Save bottle"));
  await button("New");
  expect(posts).toHaveLength(2);
  expect(posts[1]).toBe(posts[0]);
  expect(JSON.parse(posts[1] ?? "")).toMatchObject({
    criticReviews: [{ reviewSourceName: "Guide", ratingText: "97" }],
  });
  await user.click(await button("New"));
  expect(field("Winery")).toHaveValue("");
  expect(field("Position note")).toHaveValue("");
});
it("only offers a draft to the same actor with write access until deliberate discard", async () => {
  const user = userEvent.setup();
  const owner = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Private" } });
  owner.unmount();
  for (const profile of [{ actor: "other" }, { sites: writable.slice(1), sitesLoaded: false }]) {
    const tab = render(<Workspace {...profile} />);
    await user.click(await button("New"));
    expect(field("Winery")).toHaveValue("");
    tab.unmount();
  }
  render(<Workspace />);
  await user.click(await button("Details"));
  await user.click(await button("Add more of this wine"));
  await user.click(await button("Close"));
  await user.click(await button("New"));
  await user.click(await button("Discard draft"));
  await user.click(await button("New"));
  expect(field("Winery")).toHaveValue("");
  expect(posts).toHaveLength(0);
});
it("never offers an uncertain draft without its original operation when storage fills", async () => {
  const user = userEvent.setup();
  const tab = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Estate" } });
  fireEvent.change(field("Designation (optional)"), { target: { value: "Reserve" } });
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Quota");
  });
  loseResponse = true;
  await user.click(await enabledButton("Save bottle"));
  await waitFor(() => {
    expect(posts).toHaveLength(1);
  });
  await screen.findByRole("alert");
  expect(field("Winery")).toHaveValue("Estate");
  write.mockRestore();
  tab.unmount();
  render(<Workspace />);
  await user.click(await button("New"));
  expect(field("Winery")).toHaveValue("");
});

it("keeps rejected input editable and drops the draft when access is revoked", async () => {
  const user = userEvent.setup();
  const tab = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Estate" } });
  invalid = true;
  await user.click(await button("Save as unidentified wine"));
  await screen.findByRole("alert");
  expect(field("Winery")).toBeEnabled();
  tab.rerender(<Workspace sites={writable.slice(1)} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  tab.unmount();
  render(<Workspace />);
  await user.click(await button("New"));
  expect(field("Winery")).toHaveValue("");
});

it("keeps the resumed operation when an earlier workspace receives a late acknowledgement", async () => {
  const user = userEvent.setup();
  const first = render(<Workspace />);
  const response = Promise.withResolvers<Response>();
  pending = response.promise;
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Estate" } });
  await user.click(await button("Save as unidentified wine"));
  await waitFor(() => {
    expect(posts).toHaveLength(1);
  });
  first.unmount();
  render(<Workspace />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  pending = undefined;
  await act(async () => {
    response.resolve(Response.json({ data: { bottleIds: ["new"] } }));
    await response.promise;
  });
  await user.click(await button("Save as unidentified wine"));
  await button("New");
  expect(posts).toHaveLength(2);
  expect(posts[1]).toBe(posts[0]);
});

it.each(["closed", "prompt"])(
  "purges an inaccessible draft with the dialog %s, preserving its receipt",
  async (dialog) => {
    const user = userEvent.setup();
    const first = render(<Workspace />);
    await user.click(await button("New"));
    fireEvent.change(field("Winery"), { target: { value: "Private" } });
    loseResponse = true;
    await user.click(await button("Save as unidentified wine"));
    await screen.findByRole("alert");
    first.unmount();
    const second = render(<Workspace />);
    if (dialog === "prompt") {
      await user.click(await button("New"));
      await button("Resume draft");
    }
    second.rerender(<Workspace sites={writable.slice(1)} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    second.unmount();
    render(<Workspace />);
    await user.click(await button("New"));
    expect(screen.queryByRole("button", { name: "Resume draft" })).not.toBeInTheDocument();
    expect(field("Winery")).toHaveValue("");
    await user.click(await button("Close"));
    await user.click(await button("New"));
    fireEvent.change(field("Winery"), { target: { value: "Private" } });
    loseResponse = false;
    await user.click(await button("Save as unidentified wine"));
    await button("New");
    expect(posts[1]).toBe(posts[0]);
  },
);

it("blocks an unavailable location until refresh succeeds but still retries that receipt when unavailable", async () => {
  const user = userEvent.setup();
  const first = render(<Workspace />);
  await user.click(await button("New"));
  await user.click(screen.getByRole("combobox", { name: /Bottle location/u }));
  await user.click(await screen.findByRole("option", { name: "Home cellar / Left rack" }));
  fireEvent.change(field("Winery"), { target: { value: "Estate" } });
  first.unmount();
  const tab = render(<Workspace locations={[]} />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  const save = await button("Save as unidentified wine");
  await user.click(save);
  const form = save.closest("form");
  if (form === null) throw new Error("No addition form");
  fireEvent.submit(form);
  expect(posts).toHaveLength(0);
  tab.rerender(<Workspace />);
  loseResponse = true;
  await user.click(await button("Save as unidentified wine"));
  await screen.findByRole("alert");
  expect(posts).toHaveLength(1);
  tab.unmount();
  loseResponse = false;
  render(<Workspace locations={[]} />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  await user.click(await button("Save as unidentified wine"));
  await button("New");
  expect(posts[1]).toBe(posts[0]);
});

it("prevents resume, discard and dismissal while a save is in flight", async () => {
  const user = userEvent.setup();
  const first = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Private" } });
  first.unmount();
  const tab = render(<Workspace saving />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  await user.click(await button("Discard draft"));
  await user.click(await button("Close"));
  await user.keyboard("{Escape}");
  expect(await button("Resume draft")).toBeVisible();
  tab.rerender(<Workspace />);
  await user.click(await button("Resume draft"));
  expect(field("Winery")).toHaveValue("Private");
});

it("does not resend a resumed addition if its receipt identity disappears while the draft is visible", async () => {
  const user = userEvent.setup();
  const first = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Estate" } });
  loseResponse = true;
  await user.click(await button("Save as unidentified wine"));
  await screen.findByRole("alert");
  first.unmount();
  loseResponse = false;
  render(<Workspace />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  sessionStorage.clear();
  await user.click(await button("Save as unidentified wine"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/unconfirmed/u);
  expect(posts).toHaveLength(1);
});

it("retries the corrected addition after definitive rejection of an earlier resumed request", async () => {
  const user = userEvent.setup();
  const first = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "Estate" } });
  loseResponse = true;
  const save = async () => user.click(await button("Save as unidentified wine"));
  await save();
  await screen.findByRole("alert");
  first.unmount();
  render(<Workspace />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  invalid = true;
  await save();
  expect(field("Winery")).toBeEnabled();
  invalid = false;
  fireEvent.change(field("Winery"), { target: { value: "Estate II" } });
  await save();
  await screen.findByRole("alert");
  loseResponse = false;
  await save();
  expect(posts).toHaveLength(4);
  expect(posts[1]).toBe(posts[0]);
  expect(posts[3]).toBe(posts[2]);
});

it("keeps a split addition and its operation ID together after an unconfirmed save", async () => {
  const user = userEvent.setup();
  const tab = render(<Workspace />);
  await user.click(await button("New"));
  fireEvent.change(field("Winery"), { target: { value: "House" } });
  fireEvent.change(field("Designation (optional)"), { target: { value: "Reserve" } });
  fireEvent.change(screen.getByRole("textbox", { name: /^Quantity/u }), { target: { value: "4" } });
  await user.click(screen.getByText("Bottle identifiers and notes"));
  fireEvent.change(field("Bottle notes"), { target: { value: "One damaged seal" } });
  expect(screen.getByText(/first bottle only/u)).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: "Needs putting away" }));
  await user.click(await button("Split quantity"));
  const split = within(screen.getByRole("region", { name: "Split 1" }));
  await user.click(split.getByRole("combobox", { name: "Destination" }));
  await user.click(await screen.findByRole("option", { name: "Left rack" }));
  await user.click(split.getByRole("checkbox", { name: "Reserve" }));
  fireEvent.change(split.getByRole("textbox", { name: "Reserved for" }), {
    target: { value: "Gift" },
  });
  await user.click(split.getByText("Individual bottle details"));
  fireEvent.change(split.getByRole("textbox", { name: "Bottle number" }), {
    target: { value: "7" },
  });
  await user.click(screen.getByText("Acquisition details"));
  fireEvent.change(field("Supplier"), { target: { value: "Estate" } });
  fireEvent.change(screen.getByLabelText("Acquired on"), { target: { value: "2026-12-17" } });
  loseResponse = true;
  await user.click(await enabledButton("Save bottle"));
  await screen.findByRole("alert");
  expect(JSON.parse(posts[0] ?? "")).toMatchObject({
    quantity: 4,
    bottle: { notes: "One damaged seal" },
    allocation: {
      supplier: "Estate",
      acquiredAt: "2026-12-17",
      splits: [
        { quantity: 3, storageLocationId: null, needsPutAway: true },
        {
          quantity: 1,
          storageLocationId: "location-left",
          reservedFor: "Gift",
          bottle: { bottleNumber: "7" },
        },
      ],
    },
  });
  tab.unmount();
  loseResponse = false;
  render(<Workspace />);
  await user.click(await button("New"));
  await user.click(await button("Resume draft"));
  await user.click(await enabledButton("Save bottle"));
  await button("New");
  expect(posts).toHaveLength(2);
  expect(posts[1]).toBe(posts[0]);
});

it("keeps the single bottle's reservation and put-away choice visible when collapsed", async () => {
  const user = userEvent.setup();
  render(<Workspace />);
  await user.click(await button("New"));
  const disclosure = screen.getByText("Acquisition details");
  await user.click(disclosure);
  await user.click(screen.getByRole("checkbox", { name: "Needs putting away" }));
  await user.click(screen.getByRole("checkbox", { name: "Reserve" }));
  await user.click(disclosure);
  expect(disclosure).toHaveTextContent("Acquisition details · Reserved · Needs putting away");
  await user.click(await button("Save as unidentified wine"));
  await button("New");
  expect(JSON.parse(posts[0] ?? "")).toMatchObject({
    allocation: {
      splits: [
        { quantity: 1, storageLocationId: null, needsPutAway: true, reservedFor: "Reserved" },
      ],
    },
  });
});

it("keeps individual split facts and supplier while clearing incompatible locations on a site switch", async () => {
  const user = userEvent.setup();
  render(<Workspace />);
  await user.click(await button("New"));
  await user.click(screen.getByRole("combobox", { name: /Bottle location/u }));
  await user.click(await screen.findByRole("option", { name: "Home cellar / Left rack" }));
  fireEvent.change(screen.getByRole("textbox", { name: /^Quantity/u }), { target: { value: "3" } });
  await user.click(await button("Split quantity"));
  const split = within(screen.getByRole("region", { name: "Split 1" }));
  fireEvent.change(split.getByRole("textbox", { name: "Position note" }), {
    target: { value: "Top" },
  });
  await user.click(split.getByText("Individual bottle details"));
  fireEvent.change(split.getByRole("textbox", { name: "Bottle number" }), {
    target: { value: "17" },
  });
  fireEvent.change(split.getByRole("textbox", { name: "Bottle notes" }), {
    target: { value: "Gift" },
  });
  await user.click(screen.getByText("Acquisition details"));
  fireEvent.change(field("Supplier"), { target: { value: "Estate" } });
  await user.click(screen.getByRole("combobox", { name: /Bottle location/u }));
  await user.click(await screen.findByRole("option", { name: "Shared cellar / Cupboard" }));
  expect(split.queryByRole("textbox", { name: "Position note" })).toBeNull();
  await user.click(await button("Save as unidentified wine"));
  await button("New");
  expect(JSON.parse(posts[0] ?? "")).toMatchObject({
    siteId: "site-editor",
    allocation: {
      supplier: "Estate",
      splits: [
        { quantity: 2, storageLocationId: "location-shared" },
        { quantity: 1, storageLocationId: null, bottle: { bottleNumber: "17", notes: "Gift" } },
      ],
    },
  });
});
