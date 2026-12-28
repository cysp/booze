import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cellarWrite, type CellarChange } from "../shared/cellar-change.ts";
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
      annotations: [],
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
  const writes: CellarChange[] = [];
  const send: typeof fetch = async (url, init) => {
    if (typeof init?.body === "string") {
      const write = cellarWrite.parse(JSON.parse(init.body));
      writes.push(write);
      if (write.captureId !== undefined) return Response.json({ error: "stale" }, { status: 409 });
      return Response.json({ revision: "identified", results: [{ updated: [0] }] });
    }
    if (url === "/api/cellar/media?captureId=" + captureId)
      return Response.json({
        revision: "registration",
        result: {
          captureId,
          operationId: "registration",
          bottles: [{ id: "chosen" }],
          evidenceIds: [],
          requiresSelection: true,
          reading: null,
        },
      });
    return Response.json(writes.length === 2 ? stock("wine", "identified") : stock(null));
  };
  render(<CellarBrowser request={send} />);
  const save = "Identify 1 bottle";
  fireEvent.click(await screen.findByRole("button", { name: save }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm my choice" }));
  expect(screen.queryByRole("button", { name: "Add new bottles too" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: save }));
  await screen.findByText("Identified 1");
  expect(writes).toHaveLength(2);
  expect(writes[0]).toMatchObject({ captureId, actions: [{ selectionVersion: version }] });
  expect(writes[1]?.requestId).not.toBe(writes[0]?.requestId);
  expect(writes[1]).not.toHaveProperty("captureId");
  expect(writes[1]?.actions[0]).not.toHaveProperty("selectionVersion");
  expect(writes[1]?.actions).toMatchObject([
    { kind: "update", ids: ["chosen"], fields: { expectedBeverageId: null, beverageId: "wine" } },
  ]);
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
      return Response.json({ revision: "drink", results: [{ updated: [0] }] });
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
      revisions.push(cellarWrite.parse(JSON.parse(init.body)).expectedRevision);
      return Response.json({
        revision: "created" + revisions.length,
        results: [{ created: ["new" + revisions.length] }],
      });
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
        revision: workspace.revision,
        result: { captureId, evidenceIds: [], requiresSelection: false, reading: null },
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
