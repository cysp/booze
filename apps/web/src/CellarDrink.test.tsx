import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cellarCommand, type CommandInput } from "../shared/cellar-command.ts";
import { savedCommand } from "./test/command.ts";
import { bottleHistory, history } from "../shared/cellar-history.ts";
import { CellarBrowser } from "./CellarBrowser.tsx";
import { fresh, setAll, type Bottle } from "./cellar-intake.ts";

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
  window.history.replaceState(null, "", "/");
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
  screen.getByRole("button", { name: "Undo", description: "Bottle ID · second" });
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
test("a changed history revision asks for review on the same refreshed bottle only", async () => {
  const { send, state } = fixture();
  openLink(chosen, "first");
  render(
    <CellarBrowser
      request={async (url) => {
        if (url !== "/api/cellar?bottleId=second") return send(url);
        state.revision = "changed";
        return Response.json({ revision: state.revision, entries: [] });
      }}
    />,
  );
  await click(/^1.*Arneis/u);
  await click("Show history");
  const notice = await screen.findByText(/Review this bottle before viewing history/u);
  expect(screen.getByRole("dialog").contains(notice)).toBe(true);
  await click("Close");
  await click(/^2.*Arneis/u);
  expect(screen.queryByText(/Review this bottle before viewing history/u)).toBeNull();
});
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

function openLink(...ids: string[]) {
  window.history.replaceState(null, "", "/?bottles=" + encodeURIComponent(JSON.stringify(ids)));
}

test("one linked bottle opens its sheet without writing, even on a shared shelf", async () => {
  const { send, writes } = fixture();
  openLink(chosen);
  render(<CellarBrowser request={send} />);
  await screen.findByRole("dialog");
  screen.getByText("Bottle ID · second");
  screen.getByRole("button", { name: "Drink", description: /records this bottle as consumed/u });
  expect(writes).toEqual([]);
  await click("Drink");
  await screen.findByRole("button", { name: "Undo" });
  expect(writes[0]?.changes[0]?.target).toEqual({ bottleIds: [chosen] });
});

test("the linked sheet keeps the original ordinal and shows the volume once", async () => {
  const { send, writes } = fixture();
  openLink(chosen, "first");
  render(<CellarBrowser request={send} />);
  for (const [number, id] of [
    [1, chosen],
    [2, "first"],
  ] as const) {
    await click(new RegExp("^" + number + ".*Arneis", "u"));
    const sheet = screen.getByRole("dialog");
    expect(sheet.textContent).toContain("Linked bottle " + number + " of 2");
    expect(sheet.textContent?.match(/750 mL/gu)).toHaveLength(1);
    screen.getByText("Bottle ID · " + id);
    await click("Close");
  }
  expect(writes).toEqual([]);
});

test("a link to another bottle leaves a previous Drink and its target outside the sheet", async () => {
  const { send, writes } = fixture();
  const page = render(<CellarBrowser request={send} />);
  await openSecond();
  await click("Drink");
  await screen.findByRole("button", { name: "Undo" });
  page.unmount();
  openLink("first");
  render(<CellarBrowser request={send} />);
  const sheet = await screen.findByRole("dialog");
  expect(sheet.textContent).not.toContain("Consumed 1 bottle.");
  await click("Close");
  screen.getByRole("button", { name: "Undo", description: /Arneis.*Garage.*750 mL.*second/u });
  await click("Undo");
  await screen.findByText("Restored to stock.");
  expect(writes[1]?.changes[0]?.target).toEqual({ bottleIds: [chosen] });
});

test("an incoming link waits for a lost save, then opens the original reserved target", async () => {
  const { send, state, writes } = fixture();
  state.loseReply = true;
  const page = render(<CellarBrowser request={send} />);
  await openSecond();
  await click("Drink");
  await screen.findByRole("button", { name: "Recover save" });
  page.unmount();
  openLink("protected");
  render(<CellarBrowser request={send} />);
  await screen.findByRole("button", { name: "Recover save" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "View linked bottles" })).toBeNull();
  expect(writes).toHaveLength(1);
  await click("Recover save");
  await screen.findByRole("button", { name: "Undo" });
  await click("View linked bottles");
  await screen.findByText("Bottle ID · protected");
  expect(screen.getByRole("button", { name: "Drink" }).matches(":disabled")).toBe(true);
  expect(writes).toEqual([writes[0], writes[0]]);
});

test("draft content survives opening a selection, browsing Tonight and declining replacement", async () => {
  const { send, writes } = fixture();
  const page = render(<CellarBrowser request={send} />);
  await click("Add bottles");
  fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "9" } });
  page.unmount();
  openLink(chosen);
  render(<CellarBrowser request={send} />);
  await screen.findByRole("heading", { name: "Add bottles" });
  await click("View linked bottles");
  await click("Add more");
  // jsdom does not implement method="dialog".
  const confirm = screen.getByRole("dialog", { name: "Replace your draft?" });
  if (!(confirm instanceof HTMLDialogElement)) throw new TypeError("Expected confirmation");
  confirm.close();
  fireEvent(confirm, new Event("close"));
  await click("Tonight");
  await click(/Arneis/u);
  await click("Close");
  await click("Add bottles");
  expect(screen.getByLabelText("Quantity")).toHaveProperty("value", "9");
  expect(writes).toEqual([]);
});

test("ordered handoff accounts for each bottle and refuses a mismatched revision", async () => {
  const targets = ["protected", "gone", "moved", "missing", "void"];
  openLink(...targets);
  let revision = "old";
  const reads: string[][] = [];
  const get: typeof fetch = async (url, init) => {
    expect(init?.body).toBeUndefined();
    if (typeof url !== "string") throw new TypeError("Expected a relative workspace URL");
    const ids = new URL(url, location.origin).searchParams.getAll("exactId");
    reads.push(ids);
    const stock = [
      bottle("replacement"),
      { ...bottle("moved"), locationId: "fridge" },
      { ...bottle("protected"), reserved: true },
    ];
    return Response.json({
      scope: "drink",
      revision: ids.length > 0 ? revision : "base",
      data: {
        bottles:
          ids.length > 0
            ? [
                ...stock,
                { ...bottle("gone"), status: "consumed" },
                { ...bottle("void"), status: "void" },
              ]
            : stock,
        locations: [
          { id: "shelf", name: "Garage" },
          { id: "fridge", name: "Fridge" },
        ],
        beverages: [{ id: "wine", name: "Arneis", details: null }],
        assessments: [],
      },
    });
  };
  render(<CellarBrowser request={get} />);
  await screen.findByText(/Could not confirm these bottles/u);
  expect(screen.queryByRole("listitem")).toBeNull();
  revision = "base";
  await click("Retry");
  const rows = await screen.findAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/Garage.*Reserved/u),
    expect.stringMatching(/Consumed/u),
    expect.stringMatching(/Fridge/u),
    expect.stringMatching(/unavailable/u),
    expect.stringMatching(/Voided/u),
  ]);
  expect(reads).toEqual([[], targets, [], targets]);
  await click(/Consumed/u);
  await screen.findByText("Bottle ID · gone");
  expect(screen.queryByRole("button", { name: "Drink" })).toBeNull();
  await click("Close");
  await click(/Fridge/u);
  screen.getByText("Bottle ID · moved");
});

test.each(["offline", "newer"])(
  "linked lookup (%s) protects the rejected edit until the selection agrees",
  async (failure) => {
    const { send, state, writes } = fixture();
    openLink("first", chosen);
    let retry = false;
    render(
      <CellarBrowser
        request={async (url, init) => {
          if (typeof url === "string" && url.includes("exactId") && !retry) {
            if (failure === "offline") throw new Error("Offline");
            state.revision = "reserved";
          }
          if (state.revision === "reserved")
            return Response.json({
              scope: "drink",
              revision: state.revision,
              data: {
                bottles: [{ ...bottle("first"), reserved: true }],
                beverages: [{ id: "wine", name: "Arneis", details: null }],
                locations: [{ id: "shelf", name: "Garage" }],
                assessments: [],
              },
            });
          return send(url, init);
        }}
      />,
    );
    await click(/^1.*Arneis/u);
    await click("Reserve");
    fireEvent.change(screen.getByLabelText("Reserve for"), { target: { value: "Dinner" } });
    state.revision = "other";
    state.departure = "other";
    await click("Confirm reservation");
    await screen.findByText(/Could not confirm these bottles/u);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.getByRole("button", { name: "Stock" }).matches(":disabled")).toBe(true);
    screen.getByRole("button", { name: "Discard edit" });
    retry = true;
    await click("Retry");
    const sheet = await screen.findByRole("dialog");
    expect(sheet.textContent).toContain("Linked bottle 1 of 2");
    if (failure === "offline") {
      expect(screen.getByLabelText("Reserve for")).toHaveProperty("value", "Dinner");
      await click("Cancel");
    } else {
      expect(screen.queryByLabelText("Reserve for")).toBeNull();
      expect(screen.getByRole("button", { name: "Drink" }).matches(":disabled")).toBe(true);
    }
    await click("Close");
    expect(screen.getByRole("button", { name: "Stock" }).matches(":disabled")).toBe(false);
    expect(writes).toHaveLength(1);
  },
);

test("Escape cannot discard a rejected reservation while its refresh is in flight", async () => {
  const { send, state, writes } = fixture();
  const refresh = Promise.withResolvers<Response>();
  render(
    <CellarBrowser
      request={async (url, init) =>
        writes.length === 1 && init?.body === undefined ? refresh.promise : send(url, init)
      }
    />,
  );
  await click("Tonight");
  await click(/Arneis/u);
  await click("Reserve");
  fireEvent.change(screen.getByLabelText("Reserve for"), { target: { value: "Dinner" } });
  state.revision = "other";
  await click("Confirm reservation");
  await screen.findByText(/Nothing saved/u);
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog"), cancel);
  await act(async () => {
    refresh.resolve(new Response(null, { status: 503 }));
  });
  await screen.findByRole("button", { name: "Discard edit" });
  expect(cancel.defaultPrevented).toBe(true);
  await click("Discard edit");
  expect(screen.getByRole("button", { name: "Stock" }).matches(":disabled")).toBe(false);
});

test("a truncated link never opens a partial selection", async () => {
  window.history.replaceState(null, "", "/?bottles=%5B%22first%22");
  const { send, writes } = fixture();
  render(<CellarBrowser request={send} />);
  await screen.findByText(/link is invalid or incomplete/u);
  expect(screen.queryByRole("dialog")).toBeNull();
  await click("Stock");
  screen.getByText("3 bottles");
  expect(writes).toEqual([]);
});

test("a delayed handoff waits for current stock and keeps the draft through a failed read", async () => {
  const { send, writes, state } = fixture();
  const draft = setAll(fresh(), "shelf");
  sessionStorage.setItem(
    "booze:cellar:3:drink",
    JSON.stringify({ draft, revision: state.revision }),
  );
  openLink(chosen);
  let reads = 0;
  const request: typeof fetch = async (url, init) => {
    reads += 1;
    if (reads === 2) throw new Error("Offline");
    if (reads === 1) return send(url, init);
    return Response.json({
      scope: "drink",
      revision: "changed",
      data: {
        bottles: [{ ...bottle(chosen), reserved: true }],
        locations: [{ id: "shelf", name: "Fridge" }],
        beverages: [{ id: "wine", name: "Arneis", details: null }],
        assessments: [],
      },
    });
  };
  render(<CellarBrowser request={request} />);
  await click("View linked bottles");
  await screen.findByRole("button", { name: "Refresh cellar" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await click("Refresh cellar");
  const sheet = await screen.findByRole("dialog");
  expect(sheet.textContent).toMatch(/Fridge.*Reserved/u);
  expect(screen.getByRole("button", { name: "Drink" }).matches(":disabled")).toBe(true);
  await click("Close");
  await click("Add bottles");
  screen.getByRole("option", { name: "Fridge", selected: true });
  expect(writes).toHaveLength(0);
});

test.each([false, true])(
  "Tonight keeps Save my last bottles after Drink (interrupted refresh %s)",
  async (interrupted) => {
    const { send, state, writes } = fixture();
    state.failRefresh = interrupted;
    const request: typeof fetch = async (url, init) => {
      const res = await send(url, init);
      if (init?.method === "POST") return res;
      return Response.json({
        scope: "drink",
        revision: state.revision,
        data: {
          bottles: [
            bottle("first"),
            ...(state.departure ? [] : [{ ...bottle(chosen), opened: true }]),
            { ...bottle("last"), beverageId: "red" },
          ],
          locations: [{ id: "shelf", name: "Garage" }],
          beverages: [
            { id: "wine", name: "Arneis", details: null },
            { id: "red", name: "Barolo", details: null },
          ],
          assessments: [],
        },
      });
    };
    render(<CellarBrowser request={request} />);
    await click("Tonight");
    await click("Save my last bottles");
    expect(screen.queryByText("Barolo")).toBeNull();
    await click(/Arneis/u);
    await click("Drink");
    if (interrupted) {
      await screen.findByRole("button", { name: "Refresh cellar" });
      state.failRefresh = false;
      await click("Refresh cellar");
    }
    await screen.findByText(/No choices with another bottle/u);
    screen.getByRole("button", { name: "Save my last bottles", pressed: true });
    expect(writes.map((w) => w.changes[0]?.target)).toEqual([{ bottleIds: [chosen] }]);
  },
);

test.each([
  ["Tonight", "Refresh cellar"],
  ["Tonight", "Tonight"],
  ["Linked bottles", "Refresh cellar"],
])(
  "%s reopens the exact rejected edit after an interrupted refresh via %s",
  async (screenName, retry) => {
    const { send, state, writes } = fixture();
    let offline = false;
    if (screenName === "Linked bottles") openLink("second", "first");
    const request: typeof fetch = async (url, init) => {
      if (offline && init?.body === undefined) throw new Error("Offline");
      return send(url, init);
    };
    render(<CellarBrowser request={request} />);
    if (screenName === "Tonight") await click("Tonight");
    await click(/^1.*Arneis/u);
    await click("Reserve");
    fireEvent.change(screen.getByLabelText("Reserve for"), { target: { value: "Sunday dinner" } });
    state.revision = "other";
    offline = true;
    await click("Confirm reservation");
    await screen.findByRole("button", { name: "Refresh cellar" });
    offline = false;
    expect(screen.getByRole("button", { name: "Stock" }).matches(":disabled")).toBe(true);
    await click(retry);
    expect(await screen.findByLabelText("Reserve for")).toHaveProperty("value", "Sunday dinner");
    await click("Cancel");
    screen.getByText("Bottle ID · " + (screenName === "Tonight" ? "first" : "second"));
    expect(writes).toHaveLength(1);
  },
);
