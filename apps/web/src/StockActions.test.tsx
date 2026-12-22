import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { wineSummarySchema, type WineSummary } from "../shared/inventory-queries.ts";
import { stockCommandSchema, type StockCommand } from "../shared/stock-actions.ts";
import { StockFeedback } from "./StockFeedback.tsx";
import { StockActions } from "./StockActions.tsx";
import { useStockController } from "./useStockController.ts";
import { WineInventory } from "./WineInventory.tsx";
import { inventoryItemFixture, locationsFixture, sitesFixture } from "./test/catalogue-fixtures.ts";

const rack = {
  storageLocationId: "location-left",
  storageLocationName: "Left rack",
  volumeMl: 750,
  bottleCount: 4,
  stockKey: "key-left",
  ordinaryCount: 2,
  reservedCount: 1,
  putAwayCount: 0,
};
const incoming = {
  storageLocationId: null,
  storageLocationName: null,
  volumeMl: 1500,
  bottleCount: 1,
  stockKey: "key-incoming",
  ordinaryCount: 1,
  reservedCount: 0,
  putAwayCount: 1,
};
function wine(stock: WineSummary["stock"] = [rack], bottleCount = 4): WineSummary {
  return wineSummarySchema.parse({
    ...inventoryItemFixture({ positionHint: null }),
    bottleCount,
    stock,
    singleBottleId: null,
  });
}

const inventoryPath =
  "/api/wine-inventory?query=Ros%C3%A9&drinkQueue=true&status=in_stock&limit=50&pageToken=opaque";
const beginOperation = vi.fn(() => ({
  setStatus: vi.fn(),
  completeMutation: vi.fn(async () => {
    // The harness replaces the inventory page explicitly.
  }),
}));
const getAuthHeaders = async () => ({ "x-dev-user": "tester" });
const writableSiteIds = new Set(["site-owner"]);

function Harness({
  wines = [],
  exact = false,
  edit = true,
  path = inventoryPath,
  scope = "first",
  sitesLoaded = true,
}: {
  readonly wines?: readonly WineSummary[];
  readonly exact?: boolean;
  readonly edit?: boolean;
  readonly path?: string;
  readonly scope?: string;
  readonly sitesLoaded?: boolean;
}) {
  const stock = useStockController({
    beginOperation,
    getAuthHeaders,
    inventoryPath: path,
    additionScope: scope,
    sitesLoaded,
    writableSiteIds: edit ? writableSiteIds : new Set<string>(),
  });
  const context = {
    stock,
    sites: sitesFixture,
    locations: locationsFixture,
    editableSiteIds: edit ? writableSiteIds : new Set<string>(),
    getAuthHeaders,
    inventoryPath: path,
    onOpenBottle: vi.fn(),
    onRepeat: vi.fn(),
    onWindow: vi.fn(),
    queue: false,
  };
  return (
    <>
      <StockFeedback stock={stock} />
      {exact ? (
        <StockActions
          stock={stock}
          sites={sitesFixture}
          locations={locationsFixture}
          source={inventoryItemFixture({
            id: "../long",
            reservedFor: "Birthday",
            stockRevision: 8,
          })}
        />
      ) : (
        <WineInventory wines={wines} context={context} />
      )}
    </>
  );
}

function recordCommands(statuses: number[] = []) {
  const commands: StockCommand[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path !== "/api/stock" || typeof init.body !== "string") throw new Error("Unexpected path");
    const command = stockCommandSchema.parse(JSON.parse(init.body));
    commands.push(command);
    const status = statuses.shift() ?? 200;
    if (status !== 200) return new Response(null, { status });
    const quantity =
      "lines" in command
        ? command.lines.reduce((sum, line) => sum + ("quantity" in line ? line.quantity : 1), 0)
        : 1;
    return Response.json({
      data: { operationId: command.operationId, siteId: command.siteId, quantity },
    });
  });
  return commands;
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it("retries the exact filtered Drink one after a lost response and can undo after the wine disappears", async () => {
  const user = userEvent.setup();
  const commands = recordCommands([503, 200, 409]);
  const { rerender } = render(<Harness wines={[wine()]} />);
  await user.click(screen.getByRole("button", { name: "Drink one" }));
  expect(commands[0]).toMatchObject({
    siteId: "site-owner",
    action: { kind: "drink" },
    filters: { query: "Rosé", drinkQueue: "true", status: "in_stock" },
    lines: [
      {
        wineVintageId: "vintage-1",
        storageLocationId: "location-left",
        volumeMl: 750,
        stockKey: "key-left",
        quantity: 1,
        pick: "ordinary",
      },
    ],
  });
  await user.click(screen.getByRole("button", { name: "Drink one" }));
  expect(commands).toHaveLength(1);
  rerender(<Harness path="/api/wine-inventory?status=in_stock" />);
  await user.click(screen.getByRole("button", { name: "Retry stock change" }));
  expect(commands[1]).toEqual(commands[0]);
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  expect(commands[2]).toMatchObject({
    siteId: "site-owner",
    undoOf: commands[0]?.operationId,
  });
  expect(commands[2]?.operationId).not.toBe(commands[0]?.operationId);
  expect(await screen.findByRole("alert")).toHaveTextContent("Stock has changed");
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

it("requires explicit group selection and a separate choice to move every bottle including reserved stock", async () => {
  const user = userEvent.setup();
  const commands = recordCommands();
  render(<Harness wines={[wine([rack, incoming], 5)]} />);
  expect(screen.getByText("1 reserved · 1 individually marked")).toBeVisible();
  expect(screen.getByText("1 to put away")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Drink one" })).not.toBeInTheDocument();
  await user.click(screen.getByText("Manage stock"));
  await user.click(screen.getByRole("button", { name: "Move" }));
  await user.click(screen.getByRole("checkbox", { name: /Left rack/u }));
  const quantity = screen.getByRole("textbox", { name: "Quantity" });
  await user.clear(quantity);
  await user.type(quantity, "3");
  expect(screen.getByRole("alert")).toHaveTextContent("available quantity");
  await user.click(screen.getByRole("checkbox", { name: /All 4 matching bottles.*1 reserved/u }));
  await user.click(screen.getByRole("checkbox", { name: /1500 ml/u }));
  await user.click(screen.getByRole("combobox", { name: "Move to" }));
  expect(screen.queryByRole("option", { name: /Cupboard/u })).not.toBeInTheDocument();
  await user.click(await screen.findByRole("option", { name: /Top shelf/u }));
  await user.click(screen.getByRole("button", { name: "Move 5 bottles" }));
  expect(screen.getByText(/Moved 5 bottles of .+ to .+Top shelf/u)).toBeVisible();
  expect(screen.getByRole("button", { name: "Dismiss" })).toBeVisible();
  expect(commands[0]).toMatchObject({
    action: { kind: "move", storageLocationId: "location-top" },
    lines: [
      { stockKey: "key-left", quantity: 4, pick: "all" },
      { stockKey: "key-incoming", quantity: 1, pick: "ordinary" },
    ],
  });
});

it("keeps viewers read-only and suppresses shortcuts on truncated or protected groups", () => {
  const { rerender } = render(<Harness wines={[wine()]} edit={false} />);
  expect(screen.queryByText("Manage stock")).not.toBeInTheDocument();
  rerender(<Harness wines={[wine([rack], 9)]} />);
  expect(screen.queryByRole("button", { name: "Drink one" })).not.toBeInTheDocument();
  rerender(<Harness wines={[wine([{ ...rack, ordinaryCount: 0 }])]} />);
  expect(screen.queryByRole("button", { name: "Drink one" })).not.toBeInTheDocument();
});

it("requires an explicit reason to remove a selected reserved bottle by its stored ID and revision", async () => {
  const user = userEvent.setup();
  const commands = recordCommands();
  render(<Harness exact />);
  await user.click(screen.getByText("Manage stock"));
  await user.click(screen.getByRole("button", { name: "Remove" }));
  expect(screen.getByText(/Reserved for Birthday/u)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Confirm selection" }));
  expect(commands).toHaveLength(0);
  await user.click(screen.getByRole("combobox", { name: "Removal reason" }));
  await user.click(await screen.findByRole("option", { name: "Given away" }));
  await user.type(screen.getByLabelText("Removed on (optional)"), "2026-02-28");
  await user.click(screen.getByRole("button", { name: "Remove 1 bottle" }));
  expect(commands[0]).toMatchObject({
    action: { kind: "remove", reason: "given_away", occurredOn: "2026-02-28" },
    lines: [{ id: "../long", stockRevision: 8 }],
  });
});

it("warns about filtered counts and records a discrepancy without applying a correction", async () => {
  const user = userEvent.setup();
  const commands = recordCommands();
  render(<Harness wines={[wine()]} />);
  await user.click(screen.getByText("Manage stock"));
  await user.click(screen.getByRole("button", { name: "Report discrepancy" }));
  expect(screen.getByText(/Only matching bottles/u)).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Counted bottles" }), "0");
  expect(screen.getByText(/Recorded 4, counted 0/u)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save discrepancy report" }));
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    lines: [{ quantity: 4, pick: "all" }],
    action: { kind: "count", observed: 0 },
  });
  expect(await screen.findByText(/Stock is unchanged/u)).toBeVisible();
});

it("reserves only ordinary stock and releases only the reserved bottles with a reversible receipt", async () => {
  const user = userEvent.setup();
  const commands = recordCommands();
  const { rerender } = render(<Harness wines={[wine()]} />);
  await user.click(screen.getByText("Manage stock"));
  await user.click(screen.getByRole("button", { name: "Reserve" }));
  expect(screen.queryByRole("checkbox", { name: /All/u })).not.toBeInTheDocument();
  const quantity = screen.getByRole("textbox", { name: "Quantity" });
  await user.clear(quantity);
  await user.type(quantity, "2");
  await user.type(screen.getByRole("textbox", { name: "Reserve for" }), "Housewarming");
  await user.click(screen.getByRole("button", { name: "Reserve 2 bottles" }));
  expect(commands[0]).toMatchObject({
    action: { kind: "reserve", reservedFor: "Housewarming" },
    lines: [{ quantity: 2, pick: "ordinary" }],
  });
  rerender(
    <Harness
      wines={[wine([{ ...rack, stockKey: "new-key", ordinaryCount: 0, reservedCount: 3 }])]}
    />,
  );
  await user.click(screen.getByText("Manage stock"));
  await user.click(screen.getByRole("button", { name: "Release" }));
  await user.click(screen.getByRole("button", { name: "Release 3 bottles" }));
  expect(commands[1]).toMatchObject({
    action: { kind: "release" },
    lines: [{ stockKey: "new-key", quantity: 3, pick: "reserved" }],
  });
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(commands[2]).toMatchObject({ undoOf: commands[1]?.operationId });
  expect(screen.getByText(/Undone/u)).toBeVisible();
});

it("recovers an unacknowledged action and its Undo in the same tab without resubmission or cross-actor exposure", async () => {
  const user = userEvent.setup();
  const commands = recordCommands([503, 200, 503, 200]);
  const initial = render(<Harness wines={[wine()]} />);
  await user.click(screen.getByRole("button", { name: "Drink one" }));
  initial.unmount();
  const other = render(<Harness scope="different" />);
  expect(screen.queryByRole("button", { name: "Retry stock change" })).not.toBeInTheDocument();
  other.unmount();
  const returned = render(<Harness sitesLoaded={false} edit={false} />);
  expect(screen.queryByRole("button", { name: "Retry stock change" })).not.toBeInTheDocument();
  returned.rerender(<Harness />);
  expect(commands).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Retry stock change" }));
  expect(commands[1]).toEqual(commands[0]);
  returned.unmount();
  const resumed = render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(commands[2]).toMatchObject({ undoOf: commands[0]?.operationId });
  resumed.unmount();
  render(<Harness />);
  expect(commands).toHaveLength(3);
  await user.click(screen.getByRole("button", { name: "Retry stock change" }));
  expect(commands[3]).toEqual(commands[2]);
  expect(screen.getByText(/Undone/u)).toBeVisible();
  expect(sessionStorage.length).toBe(0);
});

it("clears unconfirmed stock changes when a loaded directory confirms permission loss", async () => {
  const user = userEvent.setup();
  recordCommands([503]);
  const { rerender } = render(<Harness wines={[wine()]} />);
  await user.click(screen.getByRole("button", { name: "Drink one" }));
  expect(screen.getByRole("button", { name: "Retry stock change" })).toBeVisible();
  rerender(<Harness edit={false} />);
  rerender(<Harness />);
  expect(screen.queryByRole("button", { name: "Retry stock change" })).not.toBeInTheDocument();
  expect(sessionStorage.length).toBe(0);
});

it("displays the Worker's selection limit as a definite rejection", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("fetch", async () =>
    Response.json({ detail: "Move this rack in smaller groups." }, { status: 422 }),
  );
  render(<Harness wines={[wine()]} />);
  await user.click(screen.getByRole("button", { name: "Drink one" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Move this rack in smaller groups.");
  expect(screen.queryByRole("button", { name: "Retry stock change" })).not.toBeInTheDocument();
  expect(sessionStorage.length).toBe(0);
});

it("can drink from the sole eligible source when another location is fully reserved", async () => {
  const user = userEvent.setup();
  const commands = recordCommands();
  render(
    <Harness wines={[wine([{ ...rack, ordinaryCount: 0, reservedCount: 4 }, incoming], 5)]} />,
  );
  await user.click(screen.getByRole("button", { name: "Drink one No location · 1500ml" }));
  expect(commands[0]).toMatchObject({
    lines: [{ stockKey: "key-incoming", quantity: 1, pick: "ordinary" }],
  });
});

it("asks which source to use, keeping the chosen size and current search", async () => {
  const user = userEvent.setup();
  const commands = recordCommands();
  render(<Harness wines={[wine([rack, incoming], 5)]} />);
  await user.click(screen.getByText("Drink from…"));
  expect(commands).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: /Drink one.*1500ml/u }));
  expect(commands).toEqual([
    expect.objectContaining({
      action: { kind: "drink" },
      filters: { query: "Rosé", drinkQueue: "true", status: "in_stock" },
      lines: [
        expect.objectContaining({
          storageLocationId: null,
          volumeMl: 1500,
          stockKey: "key-incoming",
          quantity: 1,
          pick: "ordinary",
        }),
      ],
    }),
  ]);
});

it("can reserve without giving a reason", async () => {
  const user = userEvent.setup();
  const commands = recordCommands();
  render(<Harness wines={[wine()]} />);
  await user.click(screen.getByText("Manage stock"));
  await user.click(screen.getByRole("button", { name: "Reserve" }));
  await user.click(screen.getByRole("button", { name: "Reserve 1 bottle" }));
  expect(commands[0]).toMatchObject({ action: { kind: "reserve", reservedFor: "Reserved" } });
});
