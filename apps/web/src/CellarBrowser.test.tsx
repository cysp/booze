import { bottleHistory, history } from "../shared/cellar-history.ts";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { CellarBrowser } from "./CellarBrowser.tsx";
import {
  restore,
  submitDraft,
  part,
  distinguish,
  fresh,
  group,
  type Beverage,
  type Workspace,
} from "./cellar-intake.ts";

// jsdom has no native modal lifecycle. The browser trial exercises focus, Escape and the backdrop.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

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
function reply(data: Workspace["data"], url: RequestInfo | URL) {
  if (typeof url === "string" && url.includes("?captureId="))
    return Response.json({
      revision: "r1",
      result: {
        captureId,
        evidenceIds: data.evidence.map((e) => e.id),
        requiresSelection: false,
        reading: null,
      },
    });
  return Response.json({ ...workspace, data });
}
const request = async (url: RequestInfo | URL) => reply(workspace.data, url);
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
  expect(
    screen.getByRole("button", { name: "Bar · Position Back · No. 17 · Reserved" }),
  ).toBeDefined();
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
  render(
    <CellarBrowser
      request={async (url) =>
        reply(
          {
            ...workspace.data,
            bottles: workspace.data.bottles.map((b) => ({ ...b, beverageId: null })),
          },
          url,
        )
      }
    />,
  );
  fireEvent.change(await screen.findByLabelText("Search catalogue"), {
    target: { value: "Reserve Rosé" },
  });
  expect(screen.getByRole("option", { name: "Rosé · 2019 · Reserve" })).toBeDefined();
  const second = await screen.findByRole("checkbox", {
    name: "Unidentified · Bar · 750 mL · 2 of 2",
  });
  expect(
    screen.getByRole("checkbox", { name: "Unidentified · Bar · 750 mL · 1 of 2" }),
  ).toBeDefined();
  expect(
    screen.getByRole("checkbox", {
      name: "Unidentified · Bar · Position Back · No. 17 · 750 mL · Reserved",
    }),
  ).toBeDefined();
  fireEvent.click(second);
  expect(JSON.parse(sessionStorage.getItem(key) ?? "null")).toMatchObject({
    draft: { groups: [{ bottles: [{ selected: ["bottle_402"] }] }] },
  });
});

test("bottle history resolves destinations at the move and retains unknown location IDs", async () => {
  const id = "bottle_401";
  const place = { type: "location", id: "bar", before: null, after: { name: "Rack" } };
  const lost = { locationId: "lost" };
  const operations = history.parse(
    [
      [{ type: "bottle", id, before: null, after: lost }],
      [{ type: "bottle", id, before: lost, after: { locationId: "bar" } }, place],
      [{ ...place, before: place.after, after: { name: "Bar" } }],
    ].map((changes, i) => ({
      id: String(i),
      revision: "r" + i,
      recordedAt: "2026-01-01T00:00:00Z",
      changes,
    })),
  );
  const entries = bottleHistory(operations, id);
  const fetchHistory = async (url: RequestInfo | URL) =>
    Response.json(url === "/api/cellar?bottleId=" + id ? { entries } : workspace);
  render(<CellarBrowser request={fetchHistory} />);
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 1 of 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Show history" }));
  await screen.findByText(/Moved to Rack/u);
  screen.getByText(/Added to stock · Unknown location \(lost\)/u);
});

const renderStock = (releases: Omit<Beverage, "bottleIds">[]) => {
  const [base] = workspace.data.bottles;
  if (!base) throw new Error("Missing fixture bottle");
  const beverages = releases.map((v) => ({ ...v, bottleIds: ["bottle_" + v.id] }));
  const bottles = beverages.flatMap((v) =>
    v.bottleIds.map((id) => ({ ...base, id, beverageId: v.id })),
  );
  const data = { ...workspace.data, beverages, bottles, evidence: [] };
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
};

test("catalogue and stock distinguish releases by brand and producer, without treating an importer as the producer", async () => {
  renderStock(
    ["Cedar", "Grove"].map((brand, i) => ({
      id: "wine" + i,
      name: "Rosé",
      details: {
        brand,
        vintage: 2019,
        parties: [
          { name: brand + " Estate", role: "producer" },
          { name: "Merchant", role: "importer" },
        ],
      },
    })),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  screen.getByRole("option", { name: "Cedar · Cedar Estate · Rosé · 2019" });
  screen.getByRole("option", { name: "Grove · Grove Estate · Rosé · 2019" });
  fireEvent.change(screen.getByLabelText("Search catalogue"), {
    target: { value: "Cedar Estate" },
  });
  expect(screen.queryByRole("option", { name: /Grove/u })).toBeNull();
  screen.getByRole("option", { name: /Cedar/u });
  fireEvent.click(screen.getByRole("button", { name: "Stock" }));
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "Grove" } });
  screen.getByText("1 bottle");
  screen.getByText(/Grove Estate/u);
});

test("a literal title cannot impersonate the empty identity prompt", async () => {
  renderStock([{ id: "prompt", name: "Choose a beverage", details: null }]);
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  expect(screen.getByRole("option", { name: "Choose a beverage" })).toHaveProperty("value", "");
  expect(
    screen.getByRole("option", { name: "Choose a beverage · Catalogue prompt" }),
  ).toHaveProperty("value", "prompt");
});

test("literal separators and catalogue suffixes cannot impersonate stock or correction labels", async () => {
  renderStock([
    { id: "brand", name: "Red", details: { brand: "Hill" } },
    { id: "printed", name: "Red Hill ·", details: null },
    { id: "maker", name: "Red", details: { brand: "Hill · Catalogue brand" } },
    { id: "literal", name: "Red Hill · · Catalogue printed", details: null },
    { id: "unknown", name: "Unidentified", details: null },
  ]);
  fireEvent.click(
    await screen.findByRole("button", { name: /Hill · Catalogue brand \(1\) · 750 mL/u }),
  );
  screen.getByRole("dialog", { name: "Red Hill · Catalogue brand (1) · 750 mL" });
  fireEvent.click(screen.getByRole("button", { name: "Correct identity" }));
  expect(screen.getByRole("option", { name: "Red Hill · · Catalogue printed (1)" })).toHaveProperty(
    "value",
    "printed",
  );
  expect(screen.getByRole("option", { name: "Unidentified · Catalogue unknown" })).toHaveProperty(
    "value",
    "unknown",
  );
});

test("stock and corrections distinguish a vintage printed in the name from a structured year", async () => {
  renderStock([
    { id: "printed", name: "Red 2021", details: { origin: "Hill" } },
    { id: "dated", name: "Red", details: { vintage: 2021, origin: "Vale" } },
  ]);
  const search = await screen.findByLabelText("Search stock");
  screen.getByRole("button", { name: /Red 2021.*Hill/u });
  fireEvent.change(search, { target: { value: "bottle_dated" } });
  fireEvent.click(screen.getByRole("button", { name: /Red\s2021.*Vale/u }));
  expect(screen.getByRole("dialog", { name: /Red\s2021.*Vale · 750 mL/u }).textContent).toContain(
    "bottle_dated",
  );
  fireEvent.click(screen.getByRole("button", { name: "Correct identity" }));
  expect(screen.getByLabelText("Correct identity")).toHaveProperty("value", "dated");
  expect(screen.getByRole("option", { name: "Red 2021 · Hill" })).toHaveProperty(
    "value",
    "printed",
  );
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
  fireEvent.click(await screen.findByRole("button", { name: "Review 3 recorded" }));
  expect(
    (await screen.findByLabelText<HTMLTextAreaElement>("Correction or review note")).value,
  ).toBe("Check vintage");
  page.unmount();
  const upload = { id: crypto.randomUUID(), extend: true };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft: { ...fresh(), upload } }));
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review 3 recorded" }));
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
  fireEvent.click(screen.getByRole("button", { name: "Bar · Position Back · No. 17 · Reserved" }));
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "/api/cellar/media?size=preview&evidenceId=" + photo.id,
  );
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/api/cellar/media?size=original&evidenceId=" + photo.id,
  );
  expect(screen.getByText(/Shared photos/u)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Availability" }), {
    target: { value: "reserved" },
  });
  expect(screen.getByText("1 bottle")).toBeDefined();
  expect(screen.getByText("Bar · Position Back · No. 17")).toBeDefined();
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
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  expect(screen.getByRole("combobox", { name: "Destination" })).toHaveProperty("value", "shelf");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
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
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 2 of 2" }));
  expect(screen.queryByRole("button", { name: "Confirm consumed" })).toBeNull();
  expect(screen.getByText("Bottle ID · bottle_402")).toBeDefined();
  expect(screen.queryByText("Bottle ID · bottle_401")).toBeNull();
});

test("a recognised photo opens its exact release even when the producer includes a year", async () => {
  const readingId = crypto.randomUUID();
  const evidenceIds = workspace.data.evidence.map((e) => e.id);
  const draft = { ...fresh(), captureId, evidenceIds, readingId, find: true };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const name = "Shiraz 2020";
  const reading = {
    captureId,
    evidenceIds,
    readingId,
    current: true,
    failed: false,
    result: {
      warnings: [],
      canonical_label_text_lines: [name],
      raw_text_by_image: [{ image_index: 1, text: name, notes: [] }],
      subjects: [
        {
          name,
          uncertainties: [],
          regions: [{ image_index: 1, x: 0, y: 0, width: 90, height: 90 }],
        },
      ],
    },
  };
  const data = {
    ...workspace.data,
    bottles: workspace.data.bottles.map((b, i) => (i === 0 ? { ...b, beverageId: "sibling" } : b)),
    beverages: [
      {
        id: "sibling",
        name: "Shiraz Reserve",
        details: { vintage: 2020 },
        bottleIds: ["bottle_401"],
      },
      {
        id: "wine",
        name: "Shiraz",
        details: { vintage: 2020, parties: [{ role: "producer", name: "Estate 1877" }] },
        bottleIds: bottleIds.slice(1),
      },
    ],
  };
  render(
    <CellarBrowser
      request={async (url) =>
        Response.json(
          typeof url === "string" && url.includes("readingId=") ? reading : { ...workspace, data },
        )
      }
    />,
  );
  await screen.findByText("In your catalogue · Estate 1877 · Shiraz · 2020");
  fireEvent.click(screen.getByRole("button", { name: "Search stock" }));
  expect(screen.getByRole("heading", { name: "2 bottles" })).toBeDefined();
  expect(screen.getByRole("button", { name: /Shiraz/u })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Clear photo match" }));
  expect(screen.getByRole("heading", { name: "3 bottles" })).toBeDefined();
});

test("a claimed photo never offers voided bottles for identification or re-addition", async () => {
  const draft = { ...fresh(), captureId, evidenceIds: workspace.data.evidence.map((e) => e.id) };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const bottles = workspace.data.bottles.map((b) => ({
    ...b,
    status: "void" as const,
    locationId: null,
  }));
  const data = { ...workspace.data, bottles };
  render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
  await screen.findByRole("heading", { name: "Add bottles" });
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByLabelText("Quantity")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Add \d/u })).toBeNull();
  expect(screen.getByText(/No bottles available to identify/u)).toBeDefined();
  expect(() => submitDraft(draft, { ...workspace, data })).toThrow(/Select the exact bottles/u);
  fireEvent.click(screen.getByRole("button", { name: "Photos" }));
  await screen.findByText(/No bottles available to identify/u);
  expect(screen.queryByRole("button", { name: /Identify|Review addition/u })).toBeNull();
});

test("a competing addition leaves an unidentified draft waiting for a real identity", async () => {
  const draft = { ...fresh(), captureId, groups: [{ ...group(), beverage: null }] };
  const data = {
    ...workspace.data,
    bottles: workspace.data.bottles.map((b) => ({ ...b, beverageId: null })),
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r0", draft }));
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review latest choices" }));
  await screen.findByRole("button", { name: "Identify 0 bottles" });
  const [first] = screen.getAllByRole("checkbox");
  if (!first) throw new Error("Expected an eligible bottle");
  fireEvent.click(first);
  const identify = screen.getByRole("button", { name: "Identify 1 bottle" });
  expect(identify).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "wine" } });
  expect(identify).toHaveProperty("disabled", false);
});

test("a restored photo draft cannot write a voided bottle, even on a mixed capture", async () => {
  const draft = {
    ...fresh(),
    captureId,
    groups: [{ ...group(), beverage: "wine", bottles: [{ ...part(), selected: ["bottle_401"] }] }],
  };
  const data = {
    ...workspace.data,
    bottles: workspace.data.bottles.map((b) =>
      b.id === "bottle_401" ? { ...b, status: "void" as const, locationId: null } : b,
    ),
  };
  expect(() => submitDraft(draft, { ...workspace, data })).toThrow(/unavailable/u);
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
  const clear = await screen.findByRole("button", { name: "Clear unavailable selections" });
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Identify 1 bottle" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(clear);
  expect(screen.getByRole("button", { name: "Identify 0 bottles" })).toHaveProperty(
    "disabled",
    true,
  );
  draft.groups = [
    { ...group(), beverage: "wine", bottles: [{ ...part(), selected: ["bottle_402"] }] },
  ];
  const unassigned = { ...data, bottles: data.bottles.map((b) => ({ ...b, beverageId: null })) };
  expect(submitDraft(draft, { ...workspace, data: unassigned })).toMatchObject({
    intake: {
      proposal: { intent: "identify", groups: [{ bottles: [{ bottleIds: ["bottle_402"] }] }] },
    },
  });
});

test("distinguishes generated ordinals from literal markings", () => {
  const choices = distinguish(
    ["Bottle", "Bottle", "Bottle · 1 of 2"].map((text, i) => ({ id: String(i), text })),
  );
  expect(new Set(choices.map((c) => c.text)).size).toBe(3);
});

test("the same markings distinguish a position from a number and show lot and opening in both pickers", async () => {
  const bottles = workspace.data.bottles.map((b, i) => ({
    ...b,
    position: i === 0 ? "17" : null,
    bottleNumber: i === 1 ? "17" : null,
    ...(i === 2 ? { details: { lot: "A" }, opened: true } : {}),
  }));
  const data = { ...workspace.data, bottles };
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  const labels = [/Position 17/u, /No\. 17/u, /Lot A.*Opened.*Reserved/u];
  for (const name of labels) expect(screen.getByRole("button", { name })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review 3 recorded" }));
  for (const name of labels) expect(await screen.findByRole("checkbox", { name })).toBeDefined();
});

test("retains a distinguishable choice through search and confirms the selected region", async () => {
  const beverages = [
    { id: "rhone", origin: "Rhône", variety: "Syrah" },
    { id: "bordeaux", origin: "Bordeaux", variety: "Merlot" },
  ].map(({ id, origin, variety }) => ({
    id,
    name: "Reserve",
    details: { vintage: 2021, origin, composition: [{ variety }] },
    bottleIds: [],
  }));
  const data = { ...workspace.data, beverages };
  render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  const search = screen.getByLabelText("Search catalogue");
  fireEvent.change(search, { target: { value: "rhone" } });
  const identity = screen.getByRole("combobox", { name: "Identity" });
  fireEvent.change(identity, { target: { value: "rhone" } });
  fireEvent.change(search, { target: { value: "bordeaux" } });
  expect(identity).toHaveProperty("value", "rhone");
  expect(screen.getByRole("option", { name: /Rhône · Syrah/u })).toBeDefined();
  expect(screen.getByRole("option", { name: /Bordeaux · Merlot/u })).toBeDefined();
  expect(screen.getByText(/1 × Reserve · 2021 · Rhône/u)).toBeDefined();
  expect(screen.getByText(/outside.*results/iu)).toBeDefined();
  const save = screen.getByRole("button", { name: "Add 1 bottle" });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Keep selection" }));
  expect(save).toHaveProperty("disabled", false);
  expect(identity).toHaveProperty("value", "rhone");
  fireEvent.change(search, { target: { value: "bordeaux" } });
  fireEvent.change(identity, { target: { value: "bordeaux" } });
  expect(save).toHaveProperty("disabled", false);
  expect(screen.getByText(/1 × Reserve · 2021 · Bordeaux/u)).toBeDefined();
});

test("the confirmation names the recorded bottle and excludes unsaved corrections", async () => {
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 2 of 2" }));
  expect(screen.getByRole("dialog")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Correct identity" }));
  fireEvent.change(screen.getByLabelText("Correct identity"), { target: { value: "" } });
  expect(screen.queryByRole("button", { name: "Drink" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Drink" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("Rosé · Reserve\u00A02019");
  expect(dialog.textContent).toContain("Bar · Bottle · 2 of 2");
  expect(dialog.textContent).toContain("Confirm consumed");
  expect(dialog.textContent).not.toContain("Unidentified");
});

test("reopening keeps the local identity and requires clearing targets assigned elsewhere", async () => {
  const data = {
    ...workspace.data,
    bottles: workspace.data.bottles.map((b, i) => (i === 2 ? { ...b, beverageId: null } : b)),
  };
  const draft = {
    ...fresh(),
    captureId,
    groups: [{ ...group(), beverage: "wine", bottles: [{ ...part(), selected: bottleIds }] }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r0", draft }));
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review latest choices" }));
  fireEvent.click(await screen.findByRole("button", { name: "Clear unavailable selections" }));
  expect(screen.getByRole("button", { name: "Identify 1 bottle" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "wine");
});

test("withdrawn views allow identification without offering an impossible reread", async () => {
  const data = {
    ...workspace.data,
    evidence: workspace.data.evidence.map((e) => ({ ...e, withdrawn: true })),
    bottles: workspace.data.bottles.map((b) => ({ ...b, beverageId: null })),
  };
  render(
    <CellarBrowser
      request={async (url) =>
        typeof url === "string" && url.includes("?captureId=")
          ? Response.json({
              revision: "r1",
              result: {
                captureId,
                evidenceIds: [],
                version: crypto.randomUUID(),
                requiresSelection: true,
                reading: null,
              },
            })
          : Response.json({ ...workspace, data })
      }
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Identify 3 recorded" }));
  expect(await screen.findByLabelText("Replace photos")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Read these photos" })).toBeNull();
  expect(screen.queryByLabelText("More photos and read together")).toBeNull();
});

test("unrecorded label wording keeps the six-pack manual and the release searchable", async () => {
  const readingId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const draft = {
    ...fresh("bar"),
    captureId,
    version,
    readingId,
    evidenceIds: [version],
    groups: [{ ...group(), bottles: [{ ...part(), quantity: "6" }] }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const text = "Farm Red Black Label 2020";
  const reading = {
    captureId,
    readingId,
    evidenceIds: [version],
    current: true,
    failed: false,
    result: {
      warnings: [],
      canonical_label_text_lines: [text],
      raw_text_by_image: [{ image_index: 1, text, notes: [] }],
      fields: { vintage: { value: "2020", notes: [] } },
      subjects: [
        {
          name: "Farm Red",
          uncertainties: [],
          regions: [{ image_index: 1, x: 0, y: 0, width: 90, height: 90 }],
        },
      ],
    },
  };
  const empty = {
    ...workspace,
    data: {
      ...workspace.data,
      bottles: [],
      evidence: [],
      beverages: [{ name: "Farm Red", details: { vintage: 2020 }, id: "red", bottleIds: [] }],
    },
  };
  render(
    <CellarBrowser
      request={async (url) =>
        Response.json(typeof url === "string" && url.includes("readingId=") ? reading : empty)
      }
    />,
  );
  await screen.findByText(/Check the extra label wording/u);
  expect(screen.queryByRole("button", { name: /Add 6 ×/u })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Compare catalogue" }));
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "");
  expect(screen.getByRole("button", { name: "Add 6 bottles" })).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "red" } });
  expect(screen.getByRole("button", { name: "Add 6 bottles" })).toHaveProperty("disabled", false);
  expect(screen.getByLabelText("Location")).toHaveProperty("value", "bar");
});

test("a guided addition recovers the exact uncertain request across reload", async () => {
  const id = crypto.randomUUID();
  const draft = {
    ...fresh("bar"),
    captureId: id,
    groups: [{ ...group(), beverage: "wine", bottles: [{ ...part(), quantity: "6" }] }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const writes: string[] = [];
  const send: typeof fetch = async (_, init) => {
    if (init?.method !== "POST") return Response.json(workspace);
    if (typeof init.body === "string") writes.push(init.body);
    if (writes.length === 1) throw new Error("lost response");
    return Response.json({
      changed: 6,
      revision: "r2",
      created: Array.from({ length: 6 }, () => ({ type: "bottle", id: crypto.randomUUID() })),
    });
  };
  const view = render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add 6 bottles" }));
  await screen.findByRole("button", { name: "Recover save" });
  view.unmount();
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByText("Added 6 bottles.");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toContain('"quantity":6');
});

test("a temporary link opens in Find without retaining it or adding stock", async () => {
  const id = crypto.randomUUID();
  const before = window.location.href;
  window.history.replaceState(null, "", "/?captureId=" + id);
  try {
    render(
      <CellarBrowser
        request={async (url) =>
          typeof url === "string" && url.endsWith("?captureId=" + id)
            ? Response.json({
                revision: "r1",
                result: {
                  captureId: id,
                  temporary: true,
                  evidenceIds: [crypto.randomUUID()],
                  requiresSelection: false,
                  reading: null,
                },
              })
            : Response.json(workspace)
        }
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Open linked review" }));
    expect(await screen.findByRole("button", { name: "Keep these photos" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Save for later" })).toBeNull();
    expect(screen.queryByLabelText("Identity")).toBeNull();
  } finally {
    window.history.replaceState(null, "", before);
  }
});

test("a new subject replaces the whole identity and keeps the six-pack", async () => {
  const readingId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const draft = {
    ...fresh("bar"),
    captureId,
    version,
    readingId,
    evidenceIds: [version],
    groups: [
      {
        ...group(),
        beverage: "new",
        name: "Old Red",
        brand: "Old",
        edition: "Old Reserve",
        vintage: "2019",
        designation: "Old County",
        bottles: [{ ...part(), quantity: "6", size: "750" }],
      },
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const text = "Grove Gin";
  const reading = {
    captureId,
    readingId,
    current: true,
    evidenceIds: [version],
    failed: false,
    result: {
      warnings: [],
      canonical_label_text_lines: [text],
      raw_text_by_image: [{ image_index: 1, text, notes: [] }],
      subjects: [
        {
          name: text,
          uncertainties: [],
          regions: [{ image_index: 1, x: 0, y: 0, width: 90, height: 90 }],
        },
      ],
    },
  };
  const empty = { ...workspace, data: { ...workspace.data, bottles: [], evidence: [] } };
  render(
    <CellarBrowser
      request={async (url) =>
        Response.json(typeof url === "string" && url.includes("readingId=") ? reading : empty)
      }
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Review as new" }));
  const saved = restore(workspace, key);
  const write = submitDraft(saved.draft, empty);
  expect(write).toMatchObject({
    intake: {
      proposal: {
        locationId: "bar",
        groups: [
          {
            beverage: { name: text },
            bottles: [{ quantity: 6, volumeMl: 750, source: { readingId } }],
          },
        ],
      },
    },
  });
  expect(JSON.stringify(write)).not.toMatch(/Old|2019/u);
});

test("mixed identification offers one assignment per bottle and moves exact IDs", async () => {
  const ids = Array.from({ length: 6 }, (_, i) => "physical-" + i);
  const [example] = workspace.data.bottles;
  if (!example) throw new Error("Missing bottle");
  const data = {
    ...workspace.data,
    bottles: ids.map((id) => ({ ...example, id, beverageId: null })),
    evidence: workspace.data.evidence.map((p) => ({ ...p, bottleIds: ids })),
  };
  const groups = ids.map((id, i) => ({
    ...group(),
    beverage: "new",
    name: "Wine " + i,
    bottles: [{ ...part(), selected: [id] }],
  }));
  sessionStorage.setItem(
    key,
    JSON.stringify({ revision: "r1", draft: { ...fresh(), captureId, groups } }),
  );
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  const rows = await screen.findAllByRole("combobox", { name: /Unidentified · Bar/u });
  expect(rows).toHaveLength(6);
  expect(screen.queryByRole("checkbox")).toBeNull();
  const [first, second] = rows;
  if (!(first instanceof HTMLSelectElement && second instanceof HTMLSelectElement))
    throw new TypeError("Expected assignment controls");
  const old = first.value;
  fireEvent.change(first, { target: { value: second.value } });
  expect(screen.getByRole("button", { name: "Identify 6 bottles" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(second, { target: { value: old } });
  const saved = restore(workspace, key);
  expect(submitDraft(saved.draft, { ...workspace, data })).toMatchObject({
    intake: {
      proposal: {
        intent: "identify",
        groups: [ids[1], ids[0], ...ids.slice(2)].map((id) => ({ bottles: [{ bottleIds: [id] }] })),
      },
    },
  });
});

test("a rejected addition stays editable but cannot save before refreshing the capture and rechecking its citation", async () => {
  const version = crypto.randomUUID();
  const readingId = crypto.randomUUID();
  const region = { image_index: 1, x: 0, y: 0, width: 90, height: 90 };
  const draft = {
    ...fresh(),
    captureId,
    version,
    readingId,
    evidenceIds: [version],
    groups: [
      { ...group(), beverage: "wine", bottles: [{ ...part(), source: { readingId, region } }] },
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  let posts = 0;
  let reviews = 0;
  let readings = 0;
  const send: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      posts += 1;
      return Response.json({ error: "stale" }, { status: 409 });
    }
    if (typeof url === "string" && url.includes("?captureId=")) {
      reviews += 1;
      if (reviews === 1) throw new Error("offline");
      return Response.json({
        revision: "r1",
        result: {
          captureId,
          version,
          evidenceIds: [version],
          requiresSelection: false,
          reading: { id: readingId },
        },
      });
    }
    if (typeof url === "string" && url.includes("?readingId=")) {
      readings += 1;
      return Response.json({
        captureId,
        readingId,
        evidenceIds: [version],
        failed: false,
        current: readings === 1,
        result: {
          warnings: [],
          canonical_label_text_lines: ["Farm"],
          raw_text_by_image: [],
          subjects: [{ name: "Farm", uncertainties: [], regions: [region] }],
        },
      });
    }
    return Response.json({ ...workspace, data: { ...workspace.data, evidence: [] } });
  };
  const page = render(<CellarBrowser request={send} />);
  await screen.findByText("On the label");
  fireEvent.click(screen.getByRole("button", { name: "Add 1 bottle" }));
  await screen.findByRole("button", { name: "Refresh cellar" });
  expect(screen.getByRole("button", { name: "Add 1 bottle" })).toHaveProperty("disabled", true);
  expect(screen.queryByText("On the label")).toBeNull();
  fireEvent.change(screen.getByLabelText("Correction or review note"), {
    target: { value: "Check vintage" },
  });
  page.unmount();
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Refresh cellar" }));
  await screen.findByText(/Another reading replaced/u);
  expect(screen.getByLabelText("Correction or review note")).toHaveProperty(
    "value",
    "Check vintage",
  );
  expect(screen.getByRole("button", { name: "Add 1 bottle" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Continue without citation" }));
  expect(screen.getByRole("button", { name: "Add 1 bottle" })).toHaveProperty("disabled", false);
  expect(posts).toBe(1);
  expect(reviews).toBe(2);
});
