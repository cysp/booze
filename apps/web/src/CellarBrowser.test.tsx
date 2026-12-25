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
  expect(screen.getByText("Rosé · Reserve 2019")).toBeDefined();
  expect(screen.getByText("Bar")).toBeDefined();
  expect(screen.getByText("750 mL")).toBeDefined();
  expect(screen.getByText("1 reserved")).toBeDefined();
  expect(screen.queryByText(/bottle_4/u)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Rosé/u }));
  expect(screen.getByRole("button", { name: "Bar · Back · No. 17 · Reserved" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Move" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Search stock"), {
    target: { value: "Rosé Reserve 2019" },
  });
  expect(screen.getByText("3 bottles")).toBeDefined();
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

test("Stock filters count the matching bottles and show only retained images linked to the selection", async () => {
  const [photo] = workspace.data.evidence;
  if (!photo) throw new Error("Missing test photo");
  const evidence = [
    photo,
    { ...photo, id: crypto.randomUUID(), withdrawn: true },
    { ...photo, id: crypto.randomUUID(), removal: "pending" },
    { ...photo, id: crypto.randomUUID(), bottleIds: ["bottle_402"] },
  ];
  render(
    <CellarBrowser
      request={async () => Response.json({ ...workspace, data: { ...workspace.data, evidence } })}
    />,
  );
  await screen.findByRole("heading", { name: "Stock" });
  fireEvent.click(screen.getByRole("button", { name: /Rosé/u }));
  expect(screen.getAllByRole("img")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Bar · Back · No. 17 · Reserved" }));
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "/api/cellar/media?size=preview&evidenceId=" + photo.id,
  );
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/api/cellar/media?size=original&evidenceId=" + photo.id,
  );
  expect(screen.getByText(/Shared photos/u)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Availability" }), {
    target: { value: "reserved" },
  });
  expect(screen.getByText("1 bottle")).toBeDefined();
  expect(screen.getByText("Bar · Back · No. 17")).toBeDefined();
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Location" }), {
    target: { value: "unplaced" },
  });
  expect(screen.getByText("0 bottles · Unplaced")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  expect(screen.getByText("3 bottles")).toBeDefined();
});

test("a remembered location opens Stock, while an explicit location edit resumes intake", async () => {
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft: fresh("bar") }));
  const page = render(<CellarBrowser request={request} />);
  await screen.findByRole("heading", { name: "Stock" });
  fireEvent.click(screen.getByRole("button", { name: "Add bottles" }));
  const location = screen.getByRole("combobox", { name: "Location" });
  expect(location).toHaveProperty("value", "bar");
  fireEvent.change(location, { target: { value: "" } });
  page.unmount();
  render(<CellarBrowser request={request} />);
  await screen.findByRole("heading", { name: "Add bottles" });
  expect(screen.getByRole("combobox", { name: "Location" })).toHaveProperty("value", "");
});

test("one release shows a location breakdown and chooses an exact bottle from the matching places", async () => {
  const locations = [
    { id: "shelf", name: "Shelf" },
    { id: "box", name: "Box" },
    { id: "bar", name: "Bar" },
  ];
  const [base] = workspace.data.bottles;
  if (!base) throw new Error("Missing fixture bottle");
  const bottles = ["shelf", "box", "bar", "box"].map((locationId, i) => ({
    ...base,
    id: "stock" + i,
    locationId,
  }));
  const beverages = [
    {
      id: "wine",
      name: "Pinot Noir",
      bottleIds: bottles.map((b) => b.id),
      details: { brand: "NORTH RIDGE", vintage: 2021 },
    },
    { id: "other", name: "White", bottleIds: [], details: { brand: "North Ridge" } },
  ];
  const data = { ...workspace.data, bottles, locations, beverages, evidence: [] };
  render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
  const row = await screen.findByRole("button", { name: /Pinot Noir\s2021/u });
  expect(row.querySelector("strong")?.textContent).toBe("Pinot Noir\u00A02021");
  expect(row.textContent).toContain("North Ridge · 750 mL");
  expect(row.textContent.replaceAll("\u00A0", " ")).toContain("Bar × 1 · Box × 2 · Shelf × 1");
  expect(row.textContent).toContain("Quantity 4");
  fireEvent.click(row);
  const shelf = screen.getByRole("button", { name: "Shelf · Bottle" });
  expect(shelf).toHaveProperty("value", "stock0");
  fireEvent.click(shelf);
  expect(screen.getByRole("combobox", { name: "Destination" })).toHaveProperty("value", "shelf");
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Location" }), {
    target: { value: "id:box" },
  });
  expect(screen.getByText("2 bottles · Box")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Drink" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Pinot Noir\s2021/u }));
  const options = screen.getByRole("group", { name: "Choose a bottle" }).querySelectorAll("button");
  expect([...options].map((option) => option.value)).toEqual(["stock1", "stock3"]);
  expect(screen.getByRole("button", { name: "Box · Bottle · 2 of 2" })).toHaveProperty(
    "value",
    "stock3",
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "Shelf" } });
  expect(screen.getByText("1 bottle")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: /Pinot Noir\s2021/u }));
  fireEvent.click(screen.getByRole("button", { name: "Add more" }));
  expect(screen.getByRole("combobox", { name: "Location" })).toHaveProperty("value", "shelf");
  expect(screen.getByRole("option", { name: "North Ridge · Pinot Noir · 2021" })).toBeDefined();
});

test("Locations opens the complete in-stock set by ID, including empty and unplaced, without a new request", async () => {
  const [base] = workspace.data.bottles;
  if (!base) throw new Error("Missing fixture bottle");
  const data = {
    ...workspace.data,
    locations: [
      ...workspace.data.locations,
      { id: "other", name: "Bar" },
      { id: "empty", name: "Unplaced" },
    ],
    bottles: [
      ...workspace.data.bottles,
      { ...base, id: "loose", locationId: null, beverageId: null },
      { ...base, id: "elsewhere", locationId: "other", opened: true, details: { lot: "ABC" } },
      { ...base, id: "departed", locationId: null, status: "consumed" },
      { ...base, id: "void_entry", locationId: null, status: "void" },
    ],
  };
  let calls = 0;
  render(
    <CellarBrowser
      request={async () => {
        calls += 1;
        return Response.json({ ...workspace, data });
      }}
    />,
  );
  fireEvent.change(await screen.findByLabelText("Search stock"), { target: { value: "missing" } });
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByLabelText("Availability"), { target: { value: "past" } });
  for (const [place, count] of [
    ["Bar (1)", "3 bottles"],
    ["Bar (2)", "1 bottle"],
    ["Unplaced (1)", "0 bottles"],
    ["Unplaced", "1 bottle"],
  ] as const) {
    fireEvent.click(screen.getByRole("button", { name: "Locations" }));
    fireEvent.click(screen.getByRole("button", { name: place + " " + count }));
    expect(screen.getByText(count + " · " + place)).toBeDefined();
    expect(screen.getByLabelText("Search stock")).toHaveProperty("value", "");
    if (place === "Bar (1)") expect(screen.getByText("1 reserved")).toBeDefined();
    if (place === "Bar (2)") expect(screen.getByText("Bar (2) · Lot ABC")).toBeDefined();
    if (place === "Unplaced") expect(screen.getByText("Unidentified")).toBeDefined();
  }
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  expect(screen.getByText("5 bottles")).toBeDefined();
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "void_entry" } });
  fireEvent.click(screen.getByRole("button", { name: /Voided/u }));
  expect(screen.getByText("Bottle ID · void_entry")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Drink" })).toBeNull();
  expect(calls).toBe(1);
});

test("catalogue search uses release details in any order without assigning an identity", async () => {
  const beverages = [
    {
      id: "v",
      name: "Rosé",
      details: { origin: "Rhône", composition: [{ variety: "Syrah" }], vintage: 2021 },
      bottleIds: [],
    },
  ];
  render(
    <CellarBrowser
      request={async () => Response.json({ ...workspace, data: { ...workspace.data, beverages } })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  fireEvent.change(screen.getByLabelText("Search catalogue"), {
    target: { value: "rhone 2021 rose SYRAH" },
  });
  expect(screen.getByRole("option", { name: "Rosé · 2021" })).toBeDefined();
  expect(screen.getByRole("combobox", { name: "Identity" })).toHaveProperty("value", "");
  fireEvent.change(screen.getByLabelText("Search catalogue"), { target: { value: "rose 2020" } });
  expect(screen.queryByRole("option", { name: "Rosé · 2021" })).toBeNull();
});

test("changing bottle discards a consumption confirmation even when the labels are identical", async () => {
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 1 of 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Drink" }));
  expect(screen.getByRole("button", { name: "Confirm consumed" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 2 of 2" }));
  expect(screen.queryByRole("button", { name: "Confirm consumed" })).toBeNull();
  expect(screen.getByText("Bottle ID · bottle_402")).toBeDefined();
  expect(screen.queryByText("Bottle ID · bottle_401")).toBeNull();
});
