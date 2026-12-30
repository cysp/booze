import { cellarCommand } from "../shared/cellar-command.ts";
import { savedCommand } from "./test/command.ts";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { CellarSession } from "./CellarSession.tsx";
import { fresh, saved } from "./cellar-intake.ts";

const clerk = vi.hoisted(() => ({
  signedIn: true,
  redirect: vi.fn<(props: { redirectUrl?: string }) => null>(() => null),
  session: { id: "current", getToken: vi.fn<() => Promise<string | null>>() },
}));
vi.mock("@clerk/react", () => ({
  ClerkProvider: ({ children }: { children: ReactNode }): ReactNode => children,
  Show: ({ when, children }: { when: string; children: ReactNode }): ReactNode =>
    (when === "signed-in") === clerk.signedIn ? children : null,
  RedirectToSignIn: clerk.redirect,
  ClerkLoading: () => null,
  ClerkFailed: () => null,
  SignOutButton: ({
    children,
    redirectUrl,
  }: {
    children: ReactNode;
    redirectUrl: string;
  }): ReactNode => <div data-return={redirectUrl}>{children}</div>,
  UserButton: () => null,
  useClerk: () => clerk,
  useAuth: () => ({ sessionId: clerk.session.id, userId: "owner" }),
}));

const inventory = {
  scope: "personal",
  revision: "r3",
  data: {
    locations: [],
    bottles: [],
    beverages: [],
    readings: [],
    evidence: [],
    assessments: [],
  },
};
const stored = {
  ...inventory,
  data: {
    ...inventory.data,
    locations: [{ id: "bar", name: "Bar" }],
    bottles: [
      {
        id: "first",
        beverageId: null,
        locationId: null,
        bottleNumber: null,
        position: null,
        volumeMl: 750,
        status: "inStock",
        reserved: false,
        eligibleForAllocation: true,
      },
    ],
  },
};

const key = "booze:cellar:3:personal";
function startRecovery() {
  clerk.session.getToken.mockResolvedValue("current");
  const write = {
    requestId: crypto.randomUUID(),
    expectedRevision: "r3",
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  };
  sessionStorage.setItem(
    key,
    JSON.stringify({ revision: "r3", draft: fresh(), pending: { write, reset: true } }),
  );
  return write;
}
const success = {
  revision: "r4",
  results: [{ created: ["bottle-one"] }],
};

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  clerk.session.id = "current";
  clerk.signedIn = true;
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it("keeps the same pending save through failed authentication and waits for explicit recovery", async () => {
  const write = startRecovery();
  const pending = saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json({ error: "unauthorized" }, { status: 401 }))
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json(success))
    .mockResolvedValueOnce(Response.json({ ...inventory, revision: "r4" }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByRole("button", { name: "Sign out and sign in again" });
  expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null"))).toEqual(pending);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const recover = await screen.findByRole("button", { name: "Recover save" });
  expect(send).toHaveBeenCalledTimes(3);
  fireEvent.click(recover);
  await screen.findByText("Added 1 · Unplaced");
  expect(send.mock.calls[1]?.[1]?.body).toBe(JSON.stringify(write));
  expect(send.mock.calls[3]?.[1]?.body).toBe(JSON.stringify(write));
  expect(sessionStorage.getItem(key)).not.toContain(write.requestId);
  screen.getByRole("button", { name: "View bottles" });
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "unidentified" } });
  send.mockRejectedValueOnce(new Error("lost reply"));
  fireEvent.click(screen.getByRole("button", { name: "Add 1 bottle" }));
  await screen.findByRole("button", { name: "Recover save" });
  expect(screen.queryByRole("button", { name: "View bottles" })).toBeNull();
});

it("keeps an unconfirmed pre-cutover save for exact replay while an old Worker finishes", async () => {
  const write = startRecovery();
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json({ error: "unsettled" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json(success))
    .mockResolvedValueOnce(Response.json({ ...inventory, revision: "r4" }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByText(/Earlier save unconfirmed/u);
  expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null")).pending?.write).toEqual(
    write,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByText("Added 1 · Unplaced");
  expect(send.mock.calls[2]?.[1]?.body).toBe(JSON.stringify(write));
});

it("retries an unknown 413 exactly and unlocks the draft on the cellar's request limit", async () => {
  clerk.session.getToken.mockResolvedValue("current");
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json({ error: "Payload Too Large" }, { status: 413 }))
    .mockResolvedValueOnce(
      Response.json({ error: "limit", limit: "requestBytes" }, { status: 413 }),
    )
    .mockImplementationOnce(async (_, init) =>
      savedCommand(init, "r4", [{ beverageIds: ["red"], bottleIds: ["one"] }]),
    )
    .mockResolvedValueOnce(Response.json({ ...inventory, revision: "r4" }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "new" } });
  const description = "x".repeat(512 * 1024);
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: description } });
  fireEvent.click(screen.getByRole("button", { name: "Add 1 bottle" }));
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByText(/Nothing saved.*description/iu);
  expect(send.mock.calls[2]?.[1]?.body).toBe(send.mock.calls[1]?.[1]?.body);
  expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null")).pending).toBeUndefined();
  expect(screen.getByLabelText("Description")).toHaveProperty("value", description);
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Red" } });
  fireEvent.click(screen.getByRole("button", { name: "Add 1 bottle" }));
  await screen.findByText("Added 1 · Unplaced");
  const writes = send.mock.calls.flatMap(([, init]) =>
    typeof init?.body === "string" ? [cellarCommand.parse(JSON.parse(init.body)).arguments] : [],
  );
  expect(writes[2]?.requestId).not.toBe(writes[0]?.requestId);
  expect(writes[2]).toMatchObject({ entries: [{ beverage: { create: { name: "Red" } } }] });
});

it("offers retries on outages and an account switch on denial without showing the cellar", async () => {
  clerk.session.getToken.mockResolvedValue("current");
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Switch account" });
  expect(screen.queryByRole("navigation")).toBeNull();
});

it("does not send a request when the session has no token", async () => {
  clerk.session.getToken.mockResolvedValue(null);
  const send = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  render(<CellarSession publishableKey="fixture" />);
  await screen.findByRole("button", { name: "Sign out and sign in again" });
  expect(send).not.toHaveBeenCalled();
});

it("retains the confirmed result when sign-in fails during the subsequent refresh", async () => {
  startRecovery();
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json(success))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ ...inventory, revision: "r4" }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByRole("navigation");
  expect(screen.getByRole("status").textContent).toContain("Added 1 · Unplaced");
  expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null")).outcome?.ids).toEqual([
    "bottle-one",
  ]);
  expect(screen.queryByRole("button", { name: "Recover save" })).toBeNull();
  expect(send).toHaveBeenCalledTimes(4);
});

it("ignores a late write reply after the session has been replaced", async () => {
  startRecovery();
  const delayed = Promise.withResolvers<Response>();
  const sent = Promise.withResolvers<boolean>();
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory))
    .mockImplementationOnce(async () => {
      sent.resolve(true);
      return delayed.promise;
    })
    .mockResolvedValueOnce(Response.json(inventory));
  const page = render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await sent.promise;
  clerk.session.id = "replacement";
  const replacement = startRecovery();
  page.rerender(<CellarSession publishableKey="fixture" />);
  await screen.findByRole("button", { name: "Recover save" });
  await act(async () => {
    delayed.resolve(Response.json(success));
    await delayed.promise;
  });
  expect(sessionStorage.getItem(key)).toContain(replacement.requestId);
});

it("shows verification without enabling a pending save and restores it on reopening", async () => {
  const { requestId } = startRecovery();
  const id = crypto.randomUUID();
  const photo = {
    id,
    captureId: crypto.randomUUID(),
    recordedAt: "2026-12-23T04:00:00Z",
    withdrawn: false,
    removal: null,
    sequence: 1,
    ordinal: 0,
    contentType: "image/png",
    sizeBytes: 123,
    bottleIds: [],
  };
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ ...inventory, readOnly: true }))
    .mockResolvedValueOnce(
      Response.json({
        ...inventory,
        readOnly: true,
        data: { ...inventory.data, evidence: [photo] },
      }),
    )
    .mockResolvedValueOnce(Response.json(inventory));
  const page = render(<CellarSession publishableKey="fixture" />);
  await screen.findByRole("heading", { name: "Read-only verification" });
  expect(screen.getByText(/Revision r3/u)).toBeDefined();
  expect(screen.queryByRole("button", { name: "Recover save" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add bottles" })).toBeNull();
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: id } });
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "/api/cellar/media?size=preview&evidenceId=" + id,
  );
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/api/cellar/media?size=original&evidenceId=" + id,
  );
  expect(sessionStorage.getItem(key)).toContain(requestId);
  expect(send).toHaveBeenCalledTimes(2);
  page.unmount();
  render(<CellarSession publishableKey="fixture" />);
  await screen.findByRole("button", { name: "Recover save" });
  expect(sessionStorage.getItem(key)).toContain(requestId);
});

it("leaves earlier tab data untouched and warns before a repeat", async () => {
  clerk.session.getToken.mockResolvedValue("current");
  const previous = "booze:cellar:1:personal";
  const earlier = JSON.stringify({ pending: { write: { requestId: crypto.randomUUID() } } });
  sessionStorage.setItem(previous, earlier);
  const send = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(inventory));
  render(<CellarSession publishableKey="fixture" />);
  await screen.findByText(/Check Stock before repeating/u);
  expect(screen.queryByRole("button", { name: "Recover save" })).toBeNull();
  expect(sessionStorage.getItem(previous)).toBe(earlier);
  expect(send).toHaveBeenCalledTimes(1);
});

it("shows the receipt while the refresh is still pending and keeps it on refresh failure", async () => {
  startRecovery();
  const refresh = Promise.withResolvers<Response>();
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json(success))
    .mockImplementationOnce(async () => refresh.promise);
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByText("Added 1 · Unplaced");
  expect(screen.queryByRole("button", { name: "Recover save" })).toBeNull();
  await act(async () => {
    refresh.resolve(new Response(null, { status: 500 }));
  });
  await screen.findByText("Added 1 · Unplaced · Stock unavailable");
  screen.getByRole("button", { name: "View bottles" });
  expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null")).pending).toBeUndefined();
});

it("preserves a rejected Stock move and the exact blocker through failed refresh", async () => {
  clerk.session.getToken.mockResolvedValue("current");
  const write = {
    requestId: crypto.randomUUID(),
    expectedRevision: "r3",
    actions: [{ kind: "update", type: "bottle", ids: ["first"], fields: { locationId: null } }],
  };
  sessionStorage.setItem(
    key,
    JSON.stringify({ revision: "r3", draft: fresh(), pending: { write, reset: false } }),
  );
  const before = {
    ...stored,
    data: {
      ...stored.data,
      bottles: stored.data.bottles.map((b) => ({ ...b, locationId: "bar" })),
    },
  };
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(before))
    .mockResolvedValueOnce(Response.json({ error: "stale", index: 0, member: 0 }, { status: 409 }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ ...before, revision: "r4" }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  const retry = await screen.findByRole("button", { name: "Refresh cellar" });
  screen.getByText(/Nothing saved.*bottle 1.*Refresh failed/u);
  expect(screen.queryByRole("button", { name: "Recover save" })).toBeNull();
  fireEvent.click(retry);
  await screen.findAllByText(/Nothing saved.*bottle 1\.$/u);
  expect(screen.getByLabelText("Destination")).toHaveProperty("value", "");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  expect(screen.getByLabelText("Destination")).toHaveProperty("value", "bar");
  expect(screen.queryByText(/Review the latest details before saving this addition/u)).toBeNull();
  expect(send.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it.each([false, true])(
  "opens an old v2 tab without replaying or overwriting it (pending %s)",
  async (pending) => {
    clerk.session.getToken.mockResolvedValue("current");
    const previous = "booze:cellar:2:personal";
    const old = JSON.stringify({
      revision: "r2",
      draft: {
        location: "",
        note: "",
        find: false,
        evidenceIds: [],
        groups: [
          {
            search: "",
            beverage: "",
            name: "",
            bottles: [{ quantity: "1", size: "", selected: [] }],
          },
        ],
      },
      pending: pending
        ? {
            reset: true,
            write: {
              requestId: crypto.randomUUID(),
              expectedRevision: "r2",
              actions: [{ kind: "create", type: "bottle", fields: {} }],
            },
          }
        : undefined,
    });
    sessionStorage.setItem(previous, old);
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(inventory));
    render(<CellarSession publishableKey="fixture" />);
    await screen.findByText(/Check Stock before repeating/u);
    expect(screen.queryByRole("button", { name: "Recover save" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add bottles" }));
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "6" } });
    expect(sessionStorage.getItem(previous)).toBe(old);
    expect(send).toHaveBeenCalledTimes(1);
  },
);

function staleEdit(latest = stored) {
  clerk.session.getToken.mockResolvedValue("current");
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(stored))
    .mockResolvedValueOnce(Response.json({ error: "stale" }, { status: 409 }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ ...latest, revision: "r4" }));
}

async function retryRefresh() {
  fireEvent.click(await screen.findByRole("button", { name: "Refresh cellar" }));
  await screen.findAllByText(/Nothing saved.*Review your selection again\.$/u);
}

it.each([
  ["Move", "Destination", "bar", "Confirm move"],
  ["Reserve", "Reserve for", "Party", "Confirm reservation"],
])(
  "retains a rejected %s through an interrupted refresh and requires another confirmation",
  async (action, label, value, confirm) => {
    const send = staleEdit()
      .mockImplementationOnce(async (_, init) =>
        savedCommand(init, "r5", [{ selection: "exact", bottleIds: ["first"] }]),
      )
      .mockResolvedValueOnce(Response.json({ ...stored, revision: "r5" }));
    render(<CellarSession publishableKey="fixture" />);
    fireEvent.click(await screen.findByRole("button", { name: /Unidentified/u }));
    fireEvent.click(screen.getByRole("button", { name: action }));
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: confirm }));
    await retryRefresh();
    expect(screen.getByLabelText(label)).toHaveProperty("value", value);
    expect(send).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByRole("button", { name: confirm }));
    await screen.findByRole("button", { name: action });
    const writes = send.mock.calls.flatMap(([, init]) =>
      typeof init?.body === "string" ? [cellarCommand.parse(JSON.parse(init.body)).arguments] : [],
    );
    expect(writes).toMatchObject([
      { expectedRevision: "r3", changes: [{ target: { bottleIds: ["first"] } }] },
      {
        expectedRevision: "r4",
        changes: writes[0] && "changes" in writes[0] ? writes[0].changes : undefined,
      },
    ]);
    expect(writes[0]?.requestId).not.toBe(writes[1]?.requestId);
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(screen.getByLabelText(label)).toHaveProperty("value", "");
  },
);

async function reserveForParty() {
  fireEvent.click(await screen.findByRole("button", { name: /Unidentified/u }));
  fireEvent.click(screen.getByRole("button", { name: "Reserve" }));
  fireEvent.change(screen.getByLabelText("Reserve for"), { target: { value: "Party" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm reservation" }));
}

it("does not turn a rejected reservation into a release when someone else reserves the bottle", async () => {
  const send = staleEdit({
    ...stored,
    data: { ...stored.data, bottles: stored.data.bottles.map((b) => ({ ...b, reserved: true })) },
  });
  render(<CellarSession publishableKey="fixture" />);
  await reserveForParty();
  await retryRefresh();
  screen.getByRole("button", { name: "Release reservation" });
  expect(screen.queryByRole("button", { name: "Confirm release" })).toBeNull();
  expect(screen.queryByLabelText("Reserve for")).toBeNull();
  expect(send).toHaveBeenCalledTimes(4);
});

it("keeps a rejected location name through sign-in recovery and clears it after saving", async () => {
  clerk.session.getToken.mockResolvedValue("current");
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(stored))
    .mockResolvedValueOnce(Response.json({ error: "stale" }, { status: 409 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ ...stored, revision: "r4" }))
    .mockImplementationOnce(async (_, init) =>
      savedCommand(init, "r5", [{ locationIds: ["rack"] }]),
    )
    .mockResolvedValueOnce(Response.json({ ...stored, revision: "r5" }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Locations" }));
  fireEvent.change(screen.getByLabelText("New location"), { target: { value: "Rack" } });
  fireEvent.click(screen.getByRole("button", { name: "Create location" }));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("New location")).toHaveProperty("value", "Rack");
  expect(send).toHaveBeenCalledTimes(4);
  fireEvent.click(screen.getByRole("button", { name: "Create location" }));
  await screen.findByText("Saved.");
  expect(screen.getByLabelText("New location")).toHaveProperty("value", "");
});

it("recovers a reservation even when the bottle has moved outside the location filter", async () => {
  clerk.session.getToken.mockResolvedValue("current");
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(stored))
    .mockResolvedValueOnce(Response.json({ error: "stale" }, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({
        ...stored,
        revision: "r4",
        data: {
          ...stored.data,
          bottles: stored.data.bottles.map((b) => ({ ...b, locationId: "bar" })),
        },
      }),
    );
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Locations" }));
  fireEvent.click(screen.getByRole("button", { name: /Unplaced/u }));
  await reserveForParty();
  await screen.findAllByText(/Nothing saved.*Review your selection again\.$/u);
  expect(screen.getByLabelText("Reserve for")).toHaveProperty("value", "Party");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  fireEvent.click(screen.getByRole("button", { name: /Unidentified/u }));
  fireEvent.click(screen.getByRole("button", { name: "Reserve" }));
  expect(screen.getByLabelText("Reserve for")).toHaveProperty("value", "");
  expect(send).toHaveBeenCalledTimes(3);
});

it("keeps only the same-origin bottle selection through sign-in and account switching", async () => {
  const link = "/?bottles=%5B%22two%22%2C%22one%22%5D";
  window.history.replaceState(
    null,
    "",
    link + "&redirect_url=https://elsewhere.invalid&note=PRIVATE",
  );
  clerk.signedIn = false;
  const app = render(<CellarSession publishableKey="fixture" />);
  expect(clerk.redirect.mock.lastCall?.[0].redirectUrl).toBe(location.origin + link);
  clerk.signedIn = true;
  clerk.session.getToken.mockResolvedValue("current");
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 403 }));
  app.rerender(<CellarSession publishableKey="fixture" />);
  const button = await screen.findByRole("button", { name: "Switch account" });
  expect(button.parentElement?.dataset["return"]).toBe(location.origin + link);
  expect(screen.queryByRole("navigation")).toBeNull();
});
