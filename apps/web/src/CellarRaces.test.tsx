import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cellarCommand, type CellarCommand } from "../shared/cellar-command.ts";
import { savedCommand } from "./test/command.ts";
import { CellarBrowser } from "./CellarBrowser.tsx";
import { fresh, group, identify, saved, type Workspace } from "./cellar-intake.ts";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
const key = "booze:cellar:3:races";
afterEach(() => {
  sessionStorage.removeItem(key);
});

function stock(beverageId: string | null, revision = "registration"): Workspace {
  return {
    scope: "races",
    revision,
    data: {
      bottles: [
        {
          id: "chosen",
          beverageId,
          locationId: null,
          bottleNumber: null,
          position: null,
          volumeMl: null,
          status: "inStock",
          reserved: false,
          eligibleForAllocation: true,
        },
      ],
      beverages: [{ id: "wine", name: "Arneis", details: null }],
      locations: [],
      assessments: [],
      readings: [],
      evidence: [],
    },
  };
}

test("expiry on a claimed scan leaves the selected ID available for manual identification", async () => {
  const captureId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const draft = {
    ...fresh(),
    captureId,
    version,
    evidenceIds: [version],
    temporary: true,
    claim: { operationId: "registration", ids: ["chosen"] },
    groups: [{ ...identify(["chosen"]), beverage: "wine", selectionVersion: version }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "registration", draft }));
  const writes: CellarCommand[] = [];
  const send: typeof fetch = async (url, init) => {
    if (typeof init?.body === "string") {
      const write = cellarCommand.parse(JSON.parse(init.body));
      writes.push(write);
      if (write.command === "register_bottles" && write.arguments.entries[0]?.evidence)
        return Response.json({ error: "stale" }, { status: 409 });
      return savedCommand(init, "identified", [{ selection: "exact", bottleIds: ["chosen"] }]);
    }
    if (url === "/api/cellar/media?captureId=" + captureId)
      return Response.json({
        scope: "races",
        revision: "registration",
        result: {
          corrections: [],
          captureId,
          operationId: "registration",
          bottles: [{ id: "chosen" }],
          version: writes.length === 0 ? version : undefined,
          evidenceIds: writes.length === 0 ? [version] : [],
          requiresSelection: writes.length > 0,
          reading: null,
        },
      });
    return Response.json(writes.length === 2 ? stock("wine", "identified") : stock(null));
  };
  render(<CellarBrowser request={send} />);
  await screen.findByText("Read these photos");
  const save = "Identify 1 bottle";
  fireEvent.click(await screen.findByRole("button", { name: save }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm my choice" }));
  expect(screen.queryByRole("button", { name: "Add new bottles too" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: save }));
  await screen.findByText("Identified 1");
  expect(writes).toHaveLength(2);
  expect(writes[0]).toMatchObject({
    arguments: { entries: [{ evidence: { captureId, selectionVersion: version } }] },
  });
  expect(writes[1]?.arguments.requestId).not.toBe(writes[0]?.arguments.requestId);
  expect(JSON.stringify(writes[1])).not.toContain("selectionVersion");
  expect(writes[1]).toMatchObject({
    arguments: {
      entries: [{ action: { identify: { bottleIds: ["chosen"] } }, beverage: { id: "wine" } }],
    },
  });
});

test("history from a closed bottle sheet cannot replace a later Drink receipt", async () => {
  const delayed = Promise.withResolvers<Response>();
  let consumed = false;
  let requested = false;
  let reads = 0;
  const send: typeof fetch = async (url, init) => {
    if (url === "/api/cellar?bottleId=chosen") {
      requested = true;
      return delayed.promise;
    }
    if (init?.method === "POST") {
      consumed = true;
      return savedCommand(init, "drink", [{ selection: "exact", bottleIds: ["chosen"] }]);
    }
    if (url === "/api/cellar?workspace=1") reads += 1;
    if (!consumed) return Response.json(stock("wine"));
    const workspace = stock("wine", "drink");
    workspace.data.bottles = [];
    return Response.json(workspace);
  };
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: /Arneis/u }));
  fireEvent.click(await screen.findByRole("button", { name: "Show history" }));
  expect(requested).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Drink" }));
  await screen.findByText(/No bottles in stock/u);
  await act(async () => {
    delayed.resolve(Response.json({ revision: "drink", entries: [] }));
    await delayed.promise;
  });
  expect(screen.getByRole("status").textContent).toBe("Consumed 1 bottle.");
  screen.getByRole("button", { name: "Undo" });
  expect(reads).toBe(2);
});

test("the next known addition uses the receipt after saving an older manual draft", async () => {
  const draft = { ...fresh(), groups: [{ ...group(), beverage: "wine" }] };
  sessionStorage.setItem(key, JSON.stringify({ revision: "previous", draft }));
  const revisions: (string | null)[] = [];
  let reads = 0;
  const send: typeof fetch = async (_, init) => {
    if (typeof init?.body === "string") {
      revisions.push(cellarCommand.parse(JSON.parse(init.body)).arguments.expectedRevision);
      return savedCommand(init, "created" + revisions.length, [
        { bottleIds: ["new" + revisions.length] },
      ]);
    }
    reads += 1;
    return Response.json(stock("wine"));
  };
  render(<CellarBrowser request={send} />);
  const save = await screen.findByRole("button", { name: "Add 1 bottle" });
  fireEvent.click(save);
  await screen.findByText("Added 1 · Unplaced");
  fireEvent.change(screen.getByLabelText("Identity"), {
    target: { value: screen.getByRole("option", { name: "Arneis" }).getAttribute("value") },
  });
  fireEvent.click(save);
  await screen.findByText("Added 1 · Unplaced");
  expect(revisions).toEqual(["registration", "created1"]);
  expect(reads).toBe(1);
});

test("opening the latest photo selection locks all draft edits until the review returns", async () => {
  const captureId = crypto.randomUUID();
  const delayed = Promise.withResolvers<Response>();
  const workspace = stock("wine");
  workspace.data.locations.push({ id: "garage", name: "Garage" });
  const draft = { ...fresh(), captureId, groups: [group(), group()] };
  sessionStorage.setItem(key, JSON.stringify({ revision: "previous", draft }));
  render(
    <CellarBrowser
      request={async (url) =>
        url === "/api/cellar/media?captureId=" + captureId
          ? delayed.promise
          : Response.json(workspace)
      }
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Review latest choices" }));
  const setAll = screen.getByLabelText("Set all");
  const next = screen.getByRole("button", { name: "Next bottle" });
  expect(setAll.matches(":disabled")).toBe(true);
  expect(next.matches(":disabled")).toBe(true);
  await act(async () => {
    delayed.resolve(
      Response.json({
        scope: workspace.scope,
        revision: workspace.revision,
        result: {
          corrections: [],
          captureId,
          evidenceIds: [],
          requiresSelection: false,
          reading: null,
        },
      }),
    );
    await delayed.promise;
  });
  const ready = screen.getByLabelText("Set all");
  expect(ready.matches(":disabled")).toBe(false);
  const garage = within(ready).getByRole("option", { name: "Garage" });
  fireEvent.change(ready, { target: { value: garage.getAttribute("value") } });
  expect(
    saved
      .parse(JSON.parse(sessionStorage.getItem(key) ?? "null"))
      .draft.groups.map((g) => g.bottles[0]?.location),
  ).toEqual(["garage", "garage"]);
});

test.each(["reload", "stale", "unknown", "superseded"])(
  "recognition follows the latest confirmed selection and preserves manual edits (%s)",
  async (scenario) => {
    const captureId = crypto.randomUUID();
    const first = crypto.randomUUID();
    const latest = crypto.randomUUID();
    const readingId = crypto.randomUUID();
    const draft = { ...fresh(), captureId, version: first, evidenceIds: [first], temporary: true };
    sessionStorage.setItem(key, JSON.stringify({ revision: "registration", draft }));
    const requests: unknown[] = [];
    const delayed = Promise.withResolvers<Response>();
    function review(version: string) {
      return Response.json({
        scope: "races",
        revision: "registration",
        result: {
          captureId,
          version,
          temporary: true,
          evidenceIds: [version],
          corrections: [],
          requiresSelection: false,
          reading: null,
        },
      });
    }
    const send: typeof fetch = async (url, init) => {
      if (url === "/api/cellar?workspace=1") return Response.json(stock(null));
      if (url === "/api/cellar/media?captureId=" + captureId)
        return requests.length > 0 ? review(latest) : delayed.promise;
      if (url === "/api/cellar/media?readingId=" + readingId)
        return Response.json({ error: "unavailable" }, { status: 400 });
      if (typeof init?.body === "string") {
        requests.push(JSON.parse(init.body));
        if (scenario === "superseded" && requests.length === 2)
          return Response.json({ captureId, readingId });
        if (scenario === "stale" && requests.length === 1)
          return Response.json({ error: "stale" }, { status: 409 });
      }
      throw new Error("Lost reply");
    };
    render(<CellarBrowser request={send} />);
    const quantity = await screen.findByLabelText("Quantity");
    fireEvent.change(quantity, { target: { value: "6" } });
    expect(screen.queryByText("Read these photos")).toBeNull();
    await act(async () => {
      delayed.resolve(review(scenario === "reload" ? latest : first));
      await delayed.promise;
    });
    fireEvent.click(await screen.findByText("Read these photos"));
    if (scenario === "unknown" || scenario === "superseded") {
      await screen.findByText(/Could not confirm/u);
      fireEvent.click(screen.getByText("Retry recognition"));
      expect(requests).toEqual([requests[0], requests[0]]);
      if (scenario === "superseded") {
        await screen.findByText("Reconnect to reading");
        fireEvent.click(await screen.findByText("Review latest choices"));
        await screen.findByText("Read these photos");
        expect(screen.getByAltText("Label view 1").getAttribute("src")).toContain(latest);
        expect(screen.getByLabelText("Quantity")).toHaveProperty("value", "6");
        expect(requests).toHaveLength(2);
      }
      return;
    }
    if (scenario === "stale") fireEvent.click(await screen.findByText("Read these photos"));
    await screen.findByText(/Could not confirm/u);
    expect(screen.getByAltText("Label view 1").getAttribute("src")).toContain(latest);
    expect(screen.getByLabelText("Quantity")).toHaveProperty("value", "6");
    expect(requests.at(-1)).toMatchObject({ version: latest, evidenceIds: [latest] });
    expect(requests).toHaveLength(scenario === "reload" ? 1 : 2);
    if (scenario === "stale") expect(requests[0]).toMatchObject({ version: first });
  },
);

test.each(["direct", "reload", "retake"])(
  "a stale identification shows physical facts even in a collapsed group (%s)",
  async (scenario) => {
    const captureId = crypto.randomUUID();
    const version = crypto.randomUUID();
    const draft = {
      ...fresh(),
      active: 1,
      ...(scenario === "retake" ? { captureId, version, evidenceIds: [version] } : {}),
      groups: [
        { ...identify(["chosen"]), beverage: "wine" },
        { ...group(), beverage: null },
      ],
    };
    sessionStorage.setItem(key, JSON.stringify({ revision: "registration", draft }));
    let changed = false;
    const send: typeof fetch = async (url, init) => {
      if (url === "/api/cellar/media?captureId=" + captureId) {
        const current = changed ? crypto.randomUUID() : version;
        return Response.json({
          scope: "races",
          revision: changed ? "other" : "registration",
          result: {
            captureId,
            version: current,
            evidenceIds: [current],
            reading: null,
            requiresSelection: false,
            corrections: [],
          },
        });
      }
      if (init?.method === "POST") {
        if (scenario === "reload" && !changed) {
          changed = true;
          throw new Error("Disconnected");
        }
        changed = true;
        return Response.json({ error: "stale" }, { status: 409 });
      }
      const workspace = stock(null, changed ? "other" : "registration");
      workspace.data.locations.push(
        { id: "garage", name: "Garage" },
        { id: "fridge", name: "Fridge" },
      );
      for (const b of workspace.data.bottles) {
        b.locationId = changed ? "fridge" : "garage";
        b.volumeMl = changed ? 375 : 750;
        b.bottleNumber = changed ? "17" : null;
      }
      return Response.json(workspace);
    };
    const page = render(<CellarBrowser request={send} />);
    fireEvent.click(
      await screen.findByText(scenario === "retake" ? "Read these photos" : "Add 1 and identify 1"),
    );
    if (scenario === "reload") {
      await screen.findByText("Recover save");
      page.unmount();
      render(<CellarBrowser request={send} />);
      fireEvent.click(await screen.findByText("Recover save"));
      await screen.findByText(/Group 1.*Fridge · No. 17 · 375 mL/u);
    } else await screen.findByText(/Group 1.*Garage · 750 mL.*Fridge · No. 17 · 375 mL/u);
    expect(screen.getByLabelText("Quantity")).toHaveProperty("value", "1");
  },
);

test("a retained link stays readable after the last bottle left, without loading past stock", async () => {
  const captureId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const before = window.location.href;
  window.history.replaceState(null, "", "/?captureId=" + captureId);
  const calls: string[] = [];
  let revision = "registration";
  try {
    const page = (
      <CellarBrowser
        request={async (url) => {
          if (typeof url !== "string") throw new TypeError("Expected URL");
          calls.push(url);
          if (url === "/api/cellar?workspace=1") {
            const workspace = stock(null, revision);
            workspace.data.bottles = [];
            return Response.json(workspace);
          }
          if (url === "/api/cellar/media?captureId=" + captureId)
            return Response.json({
              scope: "races",
              revision,
              result: {
                captureId,
                version,
                evidenceIds: [version],
                corrections: [
                  {
                    id: "note",
                    text: revision === "registration" ? "Actually 2021" : "New correction",
                  },
                ],
                operationId: "addition",
                bottles: [{ id: "past", status: "consumed" }],
                reading: null,
                requiresSelection: false,
              },
            });
          return new Response(null, { status: 413 });
        }}
      />
    );
    const view = render(page);
    await screen.findByText(/No bottles available/u);
    screen.getByText(/Actually 2021/u);
    expect(screen.getByAltText("Label view 1").getAttribute("src")).toContain(version);
    expect(screen.queryByLabelText("Quantity")).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Add|Identify) [0-9]/u })).toBeNull();
    expect(calls).toEqual(["/api/cellar?workspace=1", "/api/cellar/media?captureId=" + captureId]);
    view.unmount();
    revision = "changed";
    render(page);
    fireEvent.click(await screen.findByText("Review latest choices"));
    await screen.findByText(/New correction/u);
  } finally {
    window.history.replaceState(null, "", before);
  }
});

test("a different link never replaces a temporary photo-only draft on arrival", async () => {
  const captureId = crypto.randomUUID();
  const linked = crypto.randomUUID();
  const draft = {
    ...fresh(),
    captureId,
    temporary: true,
    evidenceIds: [captureId],
    version: captureId,
  };
  const original = JSON.stringify({ revision: "registration", draft });
  sessionStorage.setItem(key, original);
  const before = window.location.href;
  window.history.replaceState(null, "", "/?captureId=" + linked);
  try {
    render(
      <CellarBrowser
        request={async (url) =>
          url === "/api/cellar?workspace=1"
            ? Response.json(stock(null))
            : Response.json({
                scope: "races",
                revision: "registration",
                result: {
                  captureId: linked,
                  version: linked,
                  evidenceIds: [linked],
                  corrections: [],
                  requiresSelection: false,
                  reading: null,
                },
              })
        }
      />,
    );
    fireEvent.click(await screen.findByText("Open linked review"));
    await screen.findByRole("dialog");
    expect(sessionStorage.getItem(key)).toBe(original);
  } finally {
    window.history.replaceState(null, "", before);
  }
});

test.each([
  ["View linked bottles", "Add more"],
  ["Tonight", "Correct identity"],
])("%s protects temporary photos after Use for addition", async (view, action) => {
  const captureId = crypto.randomUUID();
  const photos = { captureId, temporary: true, evidenceIds: [captureId], version: captureId };
  sessionStorage.setItem(
    key,
    JSON.stringify({ revision: "registration", draft: { ...fresh(), find: true, ...photos } }),
  );
  const before = window.location.href;
  window.history.replaceState(null, "", "/?bottles=%5B%22chosen%22%5D");
  try {
    render(
      <CellarBrowser
        request={async (url) =>
          url === "/api/cellar?workspace=1"
            ? Response.json(stock("wine"))
            : Response.json({
                scope: "races",
                revision: "registration",
                result: { ...photos, corrections: [], requiresSelection: false, reading: null },
              })
        }
      />,
    );
    fireEvent.click(await screen.findByText("Use for addition"));
    fireEvent.click(await screen.findByText(view));
    if (view === "Tonight") fireEvent.click(await screen.findByText("Arneis"));
    fireEvent.click(await screen.findByText(action));
    expect(saved.parse(JSON.parse(sessionStorage.getItem(key) ?? "null")).draft).toMatchObject({
      ...photos,
      find: false,
    });
    screen.getByRole("dialog", { name: "Replace your draft?" });
  } finally {
    window.history.replaceState(null, "", before);
  }
});

test("resolve an interrupted retake before checking which photos are current", async () => {
  const captureId = crypto.randomUUID();
  const latest = crypto.randomUUID();
  const draft = {
    ...fresh(),
    captureId,
    version: captureId,
    evidenceIds: [captureId],
    upload: { id: crypto.randomUUID(), extend: false, mode: "skip", purpose: "find" },
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "registration", draft }));
  let reads = 0;
  render(
    <CellarBrowser
      request={async (url) => {
        if (url === "/api/cellar?workspace=1") return Response.json(stock(null));
        reads += 1;
        return Response.json({
          scope: "races",
          revision: "registration",
          result: {
            captureId,
            version: latest,
            evidenceIds: [latest],
            corrections: [],
            requiresSelection: false,
            reading: null,
          },
        });
      }}
    />,
  );
  const cancel = await screen.findByText("Cancel upload");
  expect(reads).toBe(0);
  fireEvent.click(cancel);
  await screen.findByText("Read these photos");
  expect(screen.getByAltText("Label view 1").getAttribute("src")).toContain(latest);
  expect(reads).toBe(1);
});
