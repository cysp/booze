import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cellarCommand, type CommandInput } from "../shared/cellar-command.ts";
import { savedCommand } from "./test/command.ts";
import { bottleHistory, history } from "../shared/cellar-history.ts";
import { CellarBrowser } from "./CellarBrowser.tsx";
import type { Bottle } from "./cellar-intake.ts";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  sessionStorage.clear();
});
function bottle(id: string): Bottle {
  return {
    id,
    beverageId: "wine",
    locationId: "shelf",
    bottleNumber: null,
    status: "inStock",
    volumeMl: 750,
    position: null,
    reserved: false,
    eligibleForAllocation: true,
  };
}
const chosen = "second";
function fixture() {
  const state = { revision: "base", loseReply: false, failRefresh: false, departure: "" };
  const writes: CommandInput<"change_bottles">[] = [];
  const send: typeof fetch = async (_url, init) => {
    if (typeof init?.body === "string") {
      const input = cellarCommand.parse(JSON.parse(init.body));
      if (input.command !== "change_bottles") throw new Error("Unexpected command");
      const write = input.arguments;
      writes.push(write);
      const action = write.changes[0]?.action;
      if (!action) throw new Error("Missing action");
      if ("remove" in action) {
        state.departure = "drink";
        state.revision = state.departure;
        if (state.loseReply) {
          state.loseReply = false;
          throw new Error("Lost reply");
        }
      } else {
        if (write.expectedRevision !== state.revision)
          return Response.json({ error: "stale" }, { status: 409 });
        if (!("restore" in action) || action.restore.corrects !== state.departure)
          return Response.json({ error: "invalid", index: 0 }, { status: 400 });
        state.departure = "";
        state.revision = "restored";
      }
      return savedCommand(init, state.revision, [{ selection: "exact", bottleIds: [chosen] }]);
    }
    if (state.failRefresh && state.departure) throw new Error("Offline");
    const bottles = [
      bottle("first"),
      bottle(chosen),
      { ...bottle("protected"), reserved: true },
    ].filter((b) => !state.departure || b.id !== chosen);
    return Response.json({
      scope: "drink",
      revision: state.revision,
      data: {
        bottles,
        locations: [{ id: "shelf", name: "Garage" }],
        beverages: [{ id: "wine", name: "Arneis", details: null }],
        assessments: [],
        evidence: [],
        readings: [],
      },
    });
  };
  return { state, writes, send };
}
const click = async (name: string | RegExp) => {
  fireEvent.click(await screen.findByRole("button", { name }));
};
async function openSecond() {
  await click(/Arneis/u);
  await click("Garage · Bottle · 2 of 2");
  screen.getByText("Bottle ID · " + chosen);
}
test("Add more starts from a Stock group without opening the picker or requesting photos", async () => {
  const { send } = fixture();
  const requests: Parameters<typeof fetch>[0][] = [];
  render(
    <CellarBrowser
      request={async (url, init) => {
        requests.push(url);
        return send(url, init);
      }}
    />,
  );
  await screen.findByRole("button", { name: /Arneis/u });
  const add = screen.getByRole("button", { name: "Add more", description: /Arneis.*Garage/u });
  fireEvent.click(add);
  await screen.findByRole("heading", { name: "Add bottles" });
  expect(screen.queryByRole("group", { name: "Choose a bottle" })).toBeNull();
  screen.getByRole("option", { name: /Arneis/u, selected: true });
  screen.getByRole("option", { name: "Garage", selected: true });
  expect(screen.getByLabelText("Size (mL)")).toHaveProperty("value", "750");
  expect(screen.getByLabelText("Quantity")).toHaveProperty("value", "1");
  expect(requests).toEqual(["/api/cellar?workspace=1"]);
});
test("Drink targets the selected physical bottle directly, and Undo survives a failed refresh and navigation", async () => {
  const { state, writes, send } = fixture();
  state.failRefresh = true;
  render(<CellarBrowser request={send} />);
  await openSecond();
  await click("Drink");
  await screen.findByText(/Consumed.*Stock unavailable/u);
  expect(writes).toMatchObject([
    {
      expectedRevision: "base",
      changes: [{ target: { bottleIds: [chosen] }, action: { remove: { outcome: "consumed" } } }],
    },
  ]);
  await click("Add bottles");
  await click("Undo");
  await screen.findByText("Restored to stock.");
  expect(writes[1]).toMatchObject({
    expectedRevision: "drink",
    changes: [{ target: { bottleIds: [chosen] }, action: { restore: { corrects: "drink" } } }],
  });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});
test("a lost Drink reply replays unchanged and an unrelated edit permits retry only with the original departure", async () => {
  const { state, writes, send } = fixture();
  state.loseReply = true;
  const page = render(<CellarBrowser request={send} />);
  await openSecond();
  await click("Drink");
  await screen.findByRole("button", { name: "Recover save" });
  page.unmount();
  render(<CellarBrowser request={send} />);
  await click("Recover save");
  await screen.findByText(/Consumed/u);
  expect(writes[1]).toEqual(writes[0]);
  state.revision = "unrelated";
  await click("Undo");
  await screen.findByText(/Nothing undone/u);
  await click("Undo");
  await screen.findByText("Restored to stock.");
  expect(writes[3]).toMatchObject({ expectedRevision: "unrelated", changes: writes[2]?.changes });
  expect(writes[3]?.requestId).not.toBe(writes[2]?.requestId);
});
test("a second departure cannot be reversed by the first Drink receipt", async () => {
  const { state, writes, send } = fixture();
  const page = render(<CellarBrowser request={send} />);
  await openSecond();
  await click("Drink");
  await screen.findByText(/Consumed/u);
  page.unmount();
  state.revision = "second-drink";
  state.departure = state.revision;
  render(<CellarBrowser request={send} />);
  await click("Undo");
  await screen.findByText(/Could not undo this drink/u);
  expect(writes[1]).toMatchObject({
    expectedRevision: "second-drink",
    changes: [{ target: { bottleIds: [chosen] }, action: { restore: { corrects: "drink" } } }],
  });
  expect(state.departure).toBe("second-drink");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});
test("reserved stock still requires an explicit release", async () => {
  const { writes, send } = fixture();
  render(<CellarBrowser request={send} />);
  await click(/Arneis/u);
  await click("Garage · Reserved");
  expect(screen.getByRole("button", { name: "Drink" })).toHaveProperty("disabled", true);
  await click("Release reservation");
  screen.getByRole("button", { name: "Confirm release" });
  expect(writes).toEqual([]);
});
async function timeline(entries: object[]) {
  const { send } = fixture();
  render(
    <CellarBrowser
      request={async (url) =>
        url === "/api/cellar?bottleId=second"
          ? Response.json({ revision: "base", entries })
          : send(url)
      }
    />,
  );
  await openSecond();
  await click("Show history");
  return (await screen.findAllByRole("listitem")).map((li) => li.textContent);
}
test("history separates recorded dates from corrected departures and reversing a void", async () => {
  const gift = { outcome: "gift", occurredOn: "2025-01-02" };
  const sale = { outcome: "sale" };
  const entries = [
    { before: { status: "inStock" }, after: { status: "removed", removal: gift } },
    { before: { removal: gift }, after: { removal: sale }, editRemoval: {} },
    { before: { status: "removed", removal: sale }, after: { status: "void" } },
    { before: { status: "void" }, after: { status: "removed", removal: sale }, restore: {} },
    { before: { status: "removed" }, after: { status: "inStock" }, restore: {} },
  ].map((change, index) => ({
    id: String(index),
    recordedAt: "2026-12-28T00:00:00Z",
    change: { type: "bottle", ...change },
  }));
  expect(await timeline(entries)).toEqual([
    "Recorded 2026-12-28 · Given away on 2025-01-02",
    "Recorded 2026-12-28 · Corrected departure · Sold · Date cleared",
    "Recorded 2026-12-28 · Voided",
    "Recorded 2026-12-28 · Reversed void · Sold",
    "Recorded 2026-12-28 · Restored to stock",
  ]);
});
test("legacy full snapshots and partial date corrections do not invent departures", async () => {
  const past = { status: "consumed", volumeMl: 500 };
  const date = { occurredOn: "2026-01-02" };
  const entries = [
    { before: past, after: { ...past, volumeMl: 750 } },
    { before: { removal: null }, after: { removal: date }, editRemoval: {} },
  ].map((change, index) => ({
    id: String(index),
    recordedAt: "2026-12-28T00:00:00Z",
    change: { type: "bottle", ...change },
  }));
  expect(await timeline(entries)).toEqual([
    "Recorded 2026-12-28 · Bottle details updated",
    "Recorded 2026-12-28 · Corrected departure · 2026-01-02",
  ]);
});
test("history distinguishes note edits and withdrawals from catalogue relinks", async () => {
  const subject = { type: "beverage", id: "wine" };
  const note = { kind: "note", current: true, subjects: [subject, { ...subject, id: "other" }] };
  const withdrawn = { ...note, current: false };
  const assessment = { ...note, kind: "assessment", subjects: [{ ...subject, id: "other" }] };
  const operations = history.parse(
    [
      { id: "note", before: null, after: note },
      { id: "note", before: note, after: note },
      { id: "note", before: note, after: withdrawn },
      { id: "note", before: withdrawn, after: { ...withdrawn, subjects: [subject] } },
      { id: "assessment", before: assessment, after: { ...assessment, subjects: [subject] } },
    ].map((change, index) => ({
      id: String(index),
      recordedAt: "2026-12-28T00:00:00Z",
      changes: [{ type: "annotation", ...change }],
    })),
  );
  const entries = bottleHistory(operations, chosen, { beverageId: "wine" });
  expect(await timeline(entries)).toEqual([
    "Recorded 2026-12-28 · Added note",
    "Recorded 2026-12-28 · Edited note",
    "Recorded 2026-12-28 · Withdrew note",
    "Recorded 2026-12-28 · Changed note links",
    "Recorded 2026-12-28 · Changed assessment links",
  ]);
});

test("a group in two places offers each destination without opening bottles or fetching photos", async () => {
  let reads = 0;
  render(
    <CellarBrowser
      request={async () => {
        reads += 1;
        return Response.json({
          scope: "two-places",
          revision: "start",
          data: {
            bottles: [bottle("first"), { ...bottle("second"), locationId: "fridge" }],
            locations: [
              { id: "shelf", name: "Garage" },
              { id: "fridge", name: "Fridge" },
            ],
            beverages: [{ id: "wine", name: "Arneis", details: null }],
            assessments: [],
          },
        });
      }}
    />,
  );
  const menu = await screen.findByRole("combobox", { name: "Add more" });
  const place = screen.getByRole("option", { name: "Garage" });
  fireEvent.change(menu, { target: { value: place.getAttribute("value") } });
  await screen.findByRole("heading", { name: "Add bottles" });
  screen.getByRole("option", { name: "Garage", selected: true });
  expect(screen.getByLabelText("Size (mL)")).toHaveProperty("value", "750");
  expect(reads).toBe(1);
});
test("an unidentified bottle cannot silently supply another unidentified identity", async () => {
  render(
    <CellarBrowser
      request={async () =>
        Response.json({
          scope: "unknown",
          revision: "start",
          data: {
            bottles: [{ ...bottle("unknown"), beverageId: null }],
            locations: [{ id: "shelf", name: "Garage" }],
            beverages: [],
            assessments: [],
          },
        })
      }
    />,
  );
  await click(/Unidentified/u);
  screen.getByRole("button", { name: "Identify" });
  expect(screen.queryByRole("button", { name: "Add more" })).toBeNull();
});
