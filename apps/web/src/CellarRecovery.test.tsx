import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CellarSession } from "./CellarSession.tsx";
import { CellarBrowser } from "./CellarBrowser.tsx";
import { fresh, group, saved } from "./cellar-intake.ts";
import * as photos from "./capture-photo-store.ts";

const clerk = vi.hoisted(() => ({
  session: { id: "current", getToken: vi.fn<() => Promise<string | null>>() },
}));
vi.mock("@clerk/react", () => ({
  ClerkProvider: ({ children }: { children: ReactNode }): ReactNode => children,
  Show: ({ when, children }: { when: string; children: ReactNode }): ReactNode =>
    when === "signed-in" ? children : null,
  RedirectToSignIn: () => null,
  ClerkLoading: () => null,
  ClerkFailed: () => null,
  SignOutButton: ({ children }: { children: ReactNode }): ReactNode => children,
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
    annotations: [],
    assessments: [],
  },
};
const key = "booze:cellar:1:personal";
const region = { image_index: 1, x: 10, y: 20, width: 30, height: 40 };
function citedDraft() {
  const readingId = crypto.randomUUID();
  const draft = {
    ...fresh(),
    captureId: crypto.randomUUID(),
    readingId,
    evidenceIds: [crypto.randomUUID()],
    note: "Check vintage",
    groups: [{ ...group(), name: "Corrected", beverage: "new", source: { readingId, region } }],
  };
  sessionStorage.setItem(key, JSON.stringify({ draft, revision: inventory.revision }));
  return draft;
}
function detail(readingId: string) {
  return Response.json({
    readingId,
    failed: false,
    current: true,
    result: {
      subjects: [
        { name: "Wrong bottle", regions: [region], uncertainties: [] },
        { name: "Other label", regions: [{ ...region, x: 50 }], uncertainties: [] },
      ],
      warnings: [],
      canonical_label_text_lines: [],
      raw_text_by_image: [],
    },
  });
}
function retainedPhoto(captureId: string) {
  return {
    id: crypto.randomUUID(),
    captureId,
    recordedAt: "2026-12-23T04:00:00Z",
    withdrawn: false,
    removal: null,
    sequence: 1,
    ordinal: 0,
    contentType: "image/png",
    sizeBytes: 123,
    bottleIds: [],
  };
}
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
const success = { revision: "r4", changed: 1, created: [{ id: "bottle-one", type: "bottle" }] };

afterEach(() => {
  clerk.session.id = "current";
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it("retries the same manual reading after reload and requires a choice for the old citation", async () => {
  const draft = citedDraft();
  const readingId = crypto.randomUUID();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(detail(draft.readingId))
    .mockRejectedValueOnce(new Error("lost acknowledgement"))
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json({ readingId }))
    .mockResolvedValueOnce(detail(readingId))
    .mockResolvedValueOnce(Response.json(success))
    .mockResolvedValueOnce(Response.json(inventory));
  const page = render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByText("Read again"));
  await screen.findByText(/Could not confirm/u);
  page.unmount();
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByText("Retry recognition"));
  await screen.findByText("Read again");
  expect(send.mock.calls[4]?.[1]?.body).toBe(send.mock.calls[2]?.[1]?.body);
  const add = screen.getByText("Add 1 bottle");
  expect(add.matches(":disabled")).toBe(true);
  expect(screen.getByText("Save for later").matches(":disabled")).toBe(true);
  const identity = screen.getByLabelText("Identity");
  fireEvent.change(identity, { target: { value: "" } });
  expect(screen.getByText(/Choose an identity to cite a reading on this bottle/u)).toBeDefined();
  expect(add.matches(":disabled")).toBe(true);
  fireEvent.change(identity, { target: { value: "new" } });
  fireEvent.click(screen.getByRole("button", { name: /Cite Other label.*30%.*40%/u }));
  fireEvent.click(add);
  await screen.findByText("Added 1 bottle.");
  const source = { readingId, region: { ...region, x: 50 } };
  const body = send.mock.calls[6]?.[1]?.body;
  expect(typeof body === "string" && JSON.parse(body)).toMatchObject({
    actions: [
      { type: "beverage", fields: { name: "Corrected" } },
      { type: "bottle", fields: source },
      {
        type: "note",
        fields: { text: draft.note, evidence: { captureId: draft.captureId, ...source } },
      },
    ],
  });
});

it("allows a restored draft with a retired reading to continue explicitly without its citation", async () => {
  const { readingId } = citedDraft();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json({ readingId, current: false, failed: false }))
    .mockResolvedValueOnce(Response.json(success))
    .mockResolvedValueOnce(Response.json(inventory));
  render(<CellarBrowser request={send} />);
  const add = await screen.findByText("Add 1 bottle");
  await screen.findByText(/no longer current/u);
  expect(add.matches(":disabled")).toBe(true);
  fireEvent.click(await screen.findByText("Continue without citation"));
  fireEvent.click(add);
  await screen.findByText("Added 1 bottle.");
  expect(send.mock.calls[2]?.[1]?.body).not.toContain(readingId);
});

it.each([
  { pending: false, withdrawn: false },
  { pending: true, withdrawn: false },
  { pending: true, withdrawn: true },
])(
  "Photos preserves edits and viable retries (pending $pending, withdrawn $withdrawn)",
  async ({ pending, withdrawn }) => {
    const draft = citedDraft();
    const photo = retainedPhoto(draft.captureId);
    const current = {
      id: crypto.randomUUID(),
      captureId: draft.captureId,
      evidenceIds: [photo.id],
      current: true,
      ready: true,
      failed: false,
      model: null,
      subjects: null,
      warnings: null,
      lines: null,
      images: null,
    };
    const original = { ...retainedPhoto(draft.captureId), id: draft.evidenceIds[0], withdrawn };
    const retry = { ...draft, launch: crypto.randomUUID(), readingId: undefined };
    if (pending)
      sessionStorage.setItem(key, JSON.stringify({ revision: inventory.revision, draft: retry }));
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(inventory));
    if (!pending)
      send.mockResolvedValueOnce(
        Response.json({ readingId: draft.readingId, current: false, failed: false }),
      );
    send
      .mockResolvedValueOnce(
        Response.json({
          ...inventory,
          data: { ...inventory.data, evidence: [original, photo], readings: [current] },
        }),
      )
      .mockResolvedValueOnce(detail(current.id));
    render(<CellarBrowser request={send} />);
    await screen.findByText(pending ? "Retry recognition" : /no longer current/u);
    fireEvent.click(screen.getByText("Photos", { selector: "button" }));
    fireEvent.click(await screen.findByText("Review addition"));
    if (pending && !withdrawn) await screen.findByText("Retry recognition");
    else await screen.findByRole("button", { name: /Cite Other label/u });
    expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null")).draft).toEqual(
      pending && !withdrawn ? retry : { ...draft, readingId: current.id, evidenceIds: [photo.id] },
    );
    expect(screen.getByText("Add 1 bottle").matches(":disabled")).toBe(true);
  },
);

it("rechecks a citation after another tab changes the cellar during a save", async () => {
  const { readingId } = citedDraft();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(detail(readingId))
    .mockResolvedValueOnce(Response.json({ error: "stale" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...inventory, revision: "r4" }))
    .mockResolvedValueOnce(Response.json({ readingId, current: false, failed: false }));
  render(<CellarBrowser request={send} />);
  await screen.findByText("Read again");
  const add = screen.getByText("Add 1 bottle");
  fireEvent.click(add);
  fireEvent.click(await screen.findByText("I reviewed the latest cellar"));
  expect(add.matches(":disabled")).toBe(true);
  await screen.findByText("Continue without citation");
});

it("rejects five views, uploads four and retains the citation if the upload is cancelled", async () => {
  const draft = citedDraft();
  const store = vi.spyOn(photos, "savePhotos").mockResolvedValue();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(detail(draft.readingId))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  render(<CellarBrowser request={send} />);
  await screen.findByText("Read again");
  const picker = screen.getByLabelText("Retake");
  const files = Array.from({ length: 5 }, (_, i) => new File(["photo"], i + ".png"));
  fireEvent.change(picker, { target: { files } });
  expect(screen.getByText(/Use up to four views/u)).toBeDefined();
  expect(store).not.toHaveBeenCalled();
  fireEvent.change(picker, { target: { files: files.slice(1) } });
  await screen.findByText(/Photo upload failed/u);
  const body = send.mock.calls[2]?.[1]?.body;
  expect(body instanceof FormData && body.getAll("files")).toHaveLength(4);
  fireEvent.click(screen.getByText("Cancel upload"));
  expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null")).draft).toEqual(draft);
});

it("keeps the same pending save through failed authentication and waits for explicit recovery", async () => {
  const write = startRecovery();
  const pending = saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
  const send = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(Response.json({ error: "unauthorized" }, { status: 401 }))
    .mockResolvedValueOnce(Response.json(inventory))
    .mockResolvedValueOnce(
      Response.json({ revision: "r4", changed: 1, created: [{ id: "one", type: "bottle" }] }),
    )
    .mockResolvedValueOnce(Response.json({ ...inventory, revision: "r4" }));
  render(<CellarSession publishableKey="fixture" />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByRole("button", { name: "Sign out and sign in again" });
  expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null"))).toEqual(pending);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const recover = await screen.findByRole("button", { name: "Recover save" });
  expect(send).toHaveBeenCalledTimes(3);
  fireEvent.click(recover);
  await screen.findByText("Added 1 bottle.");
  expect(send.mock.calls[1]?.[1]?.body).toBe(JSON.stringify(write));
  expect(send.mock.calls[3]?.[1]?.body).toBe(JSON.stringify(write));
  expect(sessionStorage.getItem(key)).not.toContain(write.requestId);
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
  expect(screen.getByRole("status").textContent).toContain("Added 1 bottle.");
  expect(screen.getByText("bottle-one")).toBeDefined();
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
  const photo = retainedPhoto(crypto.randomUUID());
  const { id } = photo;
  const send = vi
    .spyOn(globalThis, "fetch")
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
  fireEvent.change(screen.getByRole("combobox"), { target: { value: id } });
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "/api/cellar/media?size=preview&evidenceId=" + id,
  );
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/api/cellar/media?size=original&evidenceId=" + id,
  );
  expect(sessionStorage.getItem(key)).toContain(requestId);
  expect(send).toHaveBeenCalledTimes(1);
  page.unmount();
  render(<CellarSession publishableKey="fixture" />);
  await screen.findByRole("button", { name: "Recover save" });
  expect(sessionStorage.getItem(key)).toContain(requestId);
});
