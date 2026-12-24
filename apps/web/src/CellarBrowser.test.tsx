import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { CellarBrowser } from "./CellarBrowser.tsx";
import { fresh, type Workspace } from "./cellar-intake.ts";

const captureId = crypto.randomUUID();
const bottleIds = ["bottle_401", "bottle_402", "bottle_403"];
const workspace: Workspace = {
  scope: "labels",
  revision: "r1",
  data: {
    locations: [{ id: "bar", name: "Bar" }],
    beverages: [
      {
        id: "wine",
        name: "Rosé",
        details: { vintage: 2019, edition: "Reserve", designation: "Rosé" },
        bottleIds,
      },
    ],
    bottles: bottleIds.map((id, i) => ({
      id,
      beverageId: "wine",
      locationId: "bar",
      bottleNumber: i === 2 ? "No. 17" : null,
      position: i === 2 ? "Back" : null,
      volumeMl: 750,
      status: "inStock",
      reserved: i === 2,
      eligibleForAllocation: false,
    })),
    evidence: [
      {
        id: crypto.randomUUID(),
        captureId,
        recordedAt: "2026-01-01T00:00:00Z",
        withdrawn: false,
        removal: null,
        sequence: 0,
        ordinal: 0,
        contentType: "image/jpeg",
        sizeBytes: 100,
        bottleIds,
      },
    ],
    assessments: [],
    readings: [],
    annotations: [],
  },
};
const request = async () => Response.json(workspace);
const key = "booze:cellar:1:labels";
afterEach(() => {
  sessionStorage.removeItem(key);
});

test("stock shows distinct title fields and actual numbers, with full IDs still searchable", async () => {
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Stock" }));
  expect(screen.getAllByText("Rosé · 2019 · Reserve")).toHaveLength(3);
  expect(screen.getAllByText("Bar · 750 mL")).toHaveLength(2);
  expect(screen.getByText("Bar · Back · No. 17 · 750 mL · Reserved")).toBeDefined();
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "Reserve Rosé" } });
  expect(screen.getByText("3 bottles")).toBeDefined();
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "bottle_402" } });
  expect(screen.getByText("1 bottle")).toBeDefined();
});

test("intake distinguishes otherwise identical choices without truncating their saved IDs", async () => {
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft: { ...fresh(), captureId } }));
  render(<CellarBrowser request={request} />);
  fireEvent.change(await screen.findByLabelText("Search catalogue"), {
    target: { value: "Reserve Rosé" },
  });
  expect(screen.getByRole("option", { name: "Rosé · 2019 · Reserve" })).toBeDefined();
  const second = await screen.findByRole("checkbox", {
    name: "Rosé · 2019 · Reserve · Bar · 750 mL · 2 of 2",
  });
  expect(
    screen.getByRole("checkbox", { name: "Rosé · 2019 · Reserve · Bar · 750 mL · 1 of 2" }),
  ).toBeDefined();
  expect(
    screen.getByRole("checkbox", {
      name: "Rosé · 2019 · Reserve · Bar · Back · No. 17 · 750 mL · Reserved",
    }),
  ).toBeDefined();
  fireEvent.click(second);
  expect(JSON.parse(sessionStorage.getItem(key) ?? "null")).toMatchObject({
    draft: { groups: [{ selected: ["bottle_402"] }] },
  });
});

test("catalogue and stock distinguish releases by brand and producer, without treating an importer as the producer", async () => {
  const beverages = ["Cedar", "Grove"].map((brand, i) => ({
    id: "wine" + i,
    name: "Rosé",
    bottleIds: [],
    details: {
      brand,
      vintage: 2019,
      parties: [
        { name: brand + " Estate", role: "producer" },
        { name: "Merchant", role: "importer" },
      ],
    },
  }));
  const bottles = workspace.data.bottles
    .slice(0, 2)
    .map((b, i) => ({ ...b, beverageId: "wine" + i }));
  render(
    <CellarBrowser
      request={async () =>
        Response.json({ ...workspace, data: { ...workspace.data, beverages, bottles } })
      }
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  expect(screen.getByRole("option", { name: "Cedar · Cedar Estate · Rosé · 2019" })).toBeDefined();
  expect(screen.getByRole("option", { name: "Grove · Grove Estate · Rosé · 2019" })).toBeDefined();
  fireEvent.change(screen.getByLabelText("Search catalogue"), {
    target: { value: "Cedar Estate" },
  });
  expect(screen.queryByRole("option", { name: /Grove/u })).toBeNull();
  expect(screen.getByRole("option", { name: /Cedar/u })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Stock" }));
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "Grove" } });
  expect(screen.getByText("1 bottle")).toBeDefined();
  expect(screen.getByText(/Grove Estate/u)).toBeDefined();
});

test("opening the same photo review resumes edits, and switching reviews cannot bypass upload recovery", async () => {
  const draft = {
    ...fresh(),
    captureId,
    note: "Check vintage",
    evidenceIds: workspace.data.evidence.map((e) => e.id),
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const page = render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Identify 3 recorded" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Correction or review note").value).toBe(
    "Check vintage",
  );
  page.unmount();
  const upload = { id: crypto.randomUUID(), extend: true };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft: { ...fresh(), upload } }));
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Identify 3 recorded" }));
  expect(screen.getByRole("button", { name: "Retry upload" })).toBeDefined();
  expect(sessionStorage.getItem(key)).toContain(upload.id);
});
