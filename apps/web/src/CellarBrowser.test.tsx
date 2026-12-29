import { cellarCommand, commands, type CellarCommand } from "../shared/cellar-command.ts";
import { savedCommand } from "./test/command.ts";
import { bottleHistory, history } from "../shared/cellar-history.ts";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { CellarBrowser } from "./CellarBrowser.tsx";
import {
  reopen,
  restore,
  submitDraft,
  part,
  distinguish,
  fresh,
  newBeverage,
  group,
  identify,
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
  },
};
function reviewResponse(result: object, revision = "r1") {
  return Response.json({
    scope: workspace.scope,
    revision,
    result: {
      captureId,
      corrections: [],
      evidenceIds: [],
      requiresSelection: false,
      reading: null,
      ...result,
    },
  });
}
function reply(data: Workspace["data"], url: RequestInfo | URL, selection: object = {}) {
  if (typeof url === "string" && url.includes("?captureId=")) {
    const photos = data.evidence.filter((e) => e.captureId === captureId);
    const ids = photos[0]?.bottleIds ?? [];
    return reviewResponse({
      evidenceIds: photos.map((e) => e.id),
      operationId: ids.length > 0 ? "first" : undefined,
      bottles: ids.map((id) => ({ id })),
      ...selection,
    });
  }
  return Response.json({ ...workspace, data });
}
const request = async (url: RequestInfo | URL) => reply(workspace.data, url);
const key = "booze:cellar:3:labels";
afterEach(() => {
  sessionStorage.removeItem(key);
});

test("stock shows distinct title fields and actual numbers, with full IDs still searchable", async () => {
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Stock" }));
  screen.getByText("Rosé · Reserve 2019");
  screen.getByText("Bar");
  screen.getByText("750 mL");
  screen.getByText("1 reserved");
  expect(screen.queryByText(/bottle_4/u)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Rosé/u }));
  screen.getByRole("button", { name: "Bar · Position Back · No. 17 · Reserved" });
  expect(screen.queryByRole("button", { name: "Move" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Search stock"), {
    target: { value: "Rosé Reserve 2019" },
  });
  screen.getByText("3 bottles");
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "Reserve Rosé" } });
  screen.getByText("3 bottles");
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "bottle_402" } });
  screen.getByText("1 bottle");
});

test("Stock shows physical serials before falling back to ordinals", async () => {
  const bottles = workspace.data.bottles.slice(0, 2).map((b, i) => ({
    ...b,
    details: {
      identifiers: [
        { scheme: "serial", scope: "instance", value: i ? "SERIAL-B" : "SERIAL-A" },
        { scheme: "code", scope: "tradeItem", value: "shared" },
      ],
    },
  }));
  render(
    <CellarBrowser
      request={async () => Response.json({ ...workspace, data: { ...workspace.data, bottles } })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  for (const [i, serial] of ["SERIAL-A", "SERIAL-B"].entries()) {
    const choice = screen.getByRole("button", { name: new RegExp(serial, "u") });
    expect(choice.textContent).not.toMatch(/shared|of 2/u);
    expect(choice).toHaveProperty("value", bottleIds[i]);
  }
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
  screen.getByRole("option", { name: "Rosé · 2019 · Reserve" });
  const second = await screen.findByRole("checkbox", {
    name: "Unidentified · Bar · 750 mL · 2 of 2",
  });
  screen.getByRole("checkbox", { name: "Unidentified · Bar · 750 mL · 1 of 2" });
  screen.getByRole("checkbox", {
    name: "Unidentified · Bar · Position Back · No. 17 · 750 mL · Reserved",
  });
  fireEvent.click(second);
  expect(JSON.parse(sessionStorage.getItem(key) ?? "null")).toMatchObject({
    draft: { groups: [{ existing: { selected: ["bottle_402"] } }] },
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
    Response.json(
      url === "/api/cellar?bottleId=" + id ? { revision: workspace.revision, entries } : workspace,
    );
  render(<CellarBrowser request={fetchHistory} />);
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 1 of 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Show history" }));
  await screen.findByText(/Moved to Rack/u);
  screen.getByText(/Added to stock · Unknown location \(lost\)/u);
});

const renderStock = (beverages: Beverage[]) => {
  const [base] = workspace.data.bottles;
  if (!base) throw new Error("Missing fixture bottle");
  const bottles = beverages.map((v) => ({ ...base, id: "bottle_" + v.id, beverageId: v.id }));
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
  ).toHaveProperty("value", "id:prompt");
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
    "id:printed",
  );
  expect(screen.getByRole("option", { name: "Unidentified · Catalogue unknown" })).toHaveProperty(
    "value",
    "id:unknown",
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
  expect(screen.getByLabelText("Correct identity")).toHaveProperty("value", "id:dated");
  expect(screen.getByRole("option", { name: "Red 2021 · Hill" })).toHaveProperty(
    "value",
    "id:printed",
  );
});

test("opening the same photo review resumes edits, and switching reviews cannot bypass upload recovery", async () => {
  const draft = {
    ...fresh(),
    captureId,
    groups: [{ ...group(), search: "Check vintage" }],
    evidenceIds: workspace.data.evidence.map((e) => e.id),
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const page = render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review 3 recorded" }));
  expect((await screen.findByLabelText<HTMLInputElement>("Search catalogue")).value).toBe(
    "Check vintage",
  );
  page.unmount();
  const upload = { id: crypto.randomUUID(), extend: true, mode: "read", purpose: "find" };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft: { ...fresh(), upload } }));
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review 3 recorded" }));
  screen.getByRole("button", { name: "Retry upload" });
  expect(sessionStorage.getItem(key)).toContain(upload.id);
});

test("Stock filters count the matching bottles and show only retained images linked to the selection", async () => {
  const [photo] = workspace.data.evidence;
  if (!photo) throw new Error("Missing test photo");
  const linked = [photo, { ...photo, id: crypto.randomUUID(), bottleIds: ["bottle_402"] }];
  const calls: string[] = [];
  render(
    <CellarBrowser
      request={async (url) => {
        if (typeof url !== "string") throw new TypeError("Expected a URL");
        calls.push(url);
        if (url === "/api/cellar?workspace=1") return Response.json(workspace);
        const evidence =
          url === "/api/cellar?workspace=1&photoBottle=bottle_401&group=1" ? linked : [photo];
        return Response.json({
          scope: workspace.scope,
          revision: workspace.revision,
          data: { evidence },
        });
      }}
    />,
  );
  await screen.findByRole("heading", { name: "Stock" });
  fireEvent.click(screen.getByRole("button", { name: /Rosé/u }));
  expect(calls).toEqual(["/api/cellar?workspace=1"]);
  fireEvent.click(screen.getByRole("button", { name: "Show photos" }));
  expect(await screen.findAllByRole("img")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Bar · Position Back · No. 17 · Reserved" }));
  fireEvent.click(screen.getByRole("button", { name: "Show photos" }));
  expect((await screen.findByRole("img")).getAttribute("src")).toBe(
    "/api/cellar/media?size=preview&evidenceId=" + photo.id,
  );
  expect(calls).toEqual([
    "/api/cellar?workspace=1",
    "/api/cellar?workspace=1&photoBottle=bottle_401&group=1",
    "/api/cellar?workspace=1&photoBottle=bottle_403",
  ]);
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "/api/cellar/media?size=original&evidenceId=" + photo.id,
  );
  screen.getByText(/Shared photos/u);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Availability" }), {
    target: { value: "reserved" },
  });
  screen.getByText("1 bottle");
  screen.getByText("Bar · Position Back · No. 17");
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Location" }), {
    target: { value: "unplaced" },
  });
  screen.getByText("0 bottles · Unplaced");
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  screen.getByText("3 bottles");
});

test("a remembered location opens Stock, while an explicit location edit resumes intake", async () => {
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft: fresh("bar") }));
  const page = render(<CellarBrowser request={request} />);
  await screen.findByRole("heading", { name: "Stock" });
  fireEvent.click(screen.getByRole("button", { name: "Add bottles" }));
  const location = screen.getByRole("combobox", { name: "Location" });
  expect(location).toHaveProperty("value", "id:bar");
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
      details: { brand: "NORTH RIDGE", vintage: 2021 },
    },
    { id: "other", name: "White", details: { brand: "North Ridge" } },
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
  screen.getByText("2 bottles · Box");
  expect(screen.queryByRole("button", { name: "Drink" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Pinot Noir\s2021/u }));
  const options = screen
    .getByRole("group", { name: "Choose a bottle" })
    .querySelectorAll<HTMLButtonElement>("button[value]");
  expect([...options].map((option) => option.value)).toEqual(["stock1", "stock3"]);
  expect(screen.getByRole("button", { name: "Box · Bottle · 2 of 2" })).toHaveProperty(
    "value",
    "stock3",
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "Shelf" } });
  screen.getByText("1 bottle");
  fireEvent.click(screen.getByRole("button", { name: /Pinot Noir\s2021/u }));
  fireEvent.click(screen.getByRole("button", { name: "Add more" }));
  expect(screen.getByRole("combobox", { name: "Location" })).toHaveProperty("value", "id:shelf");
  screen.getByRole("option", { name: "North Ridge · Pinot Noir · 2021" });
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
      { ...base, id: " bottle_401 ", locationId: null, status: "void" },
    ],
  };
  const calls: string[] = [];
  render(
    <CellarBrowser
      request={async (url) => {
        if (typeof url !== "string") throw new TypeError("Expected URL string");
        calls.push(url);
        const params = new URL(url, location.origin).searchParams;
        const id = params.get("exactId");
        const bottles = data.bottles.filter((b) =>
          id === null ? b.status === "inStock" : b.id === id,
        );
        return Response.json({ ...workspace, data: { ...data, bottles } });
      }}
    />,
  );
  fireEvent.change(await screen.findByLabelText("Search stock"), { target: { value: "missing" } });
  for (const [place, count] of [
    ["Bar (1)", "3 bottles"],
    ["Bar (2)", "1 bottle"],
    ["Unplaced (1)", "0 bottles"],
    ["Unplaced", "1 bottle"],
  ] as const) {
    fireEvent.click(screen.getByRole("button", { name: "Locations" }));
    fireEvent.click(screen.getByRole("button", { name: place + " " + count }));
    screen.getByText(count + " · " + place);
    expect(screen.getByLabelText("Search stock")).toHaveProperty("value", "");
    if (place === "Bar (1)") screen.getByText("1 reserved");
    if (place === "Bar (2)") screen.getByText("Bar (2) · Lot ABC");
    if (place === "Unplaced") screen.getByText("Unidentified");
  }
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  screen.getByText("5 bottles");
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: " bottle_401 " } });
  expect(calls).toEqual(["/api/cellar?workspace=1"]);
  fireEvent.click(screen.getByRole("button", { name: "Look up exact bottle ID" }));
  fireEvent.click(await screen.findByRole("button", { name: /Voided/u }));
  expect(screen.getByText(/Bottle ID ·/u).textContent).toBe("Bottle ID ·  bottle_401 ");
  expect(screen.queryByRole("button", { name: "Drink" })).toBeNull();
  expect(calls).toEqual([
    "/api/cellar?workspace=1",
    "/api/cellar?workspace=1&exactId=%20bottle_401%20",
  ]);
});

test("catalogue search uses release details in any order without assigning an identity", async () => {
  const beverages = [
    {
      id: "v",
      name: "Rosé",
      details: { origin: "Rhône", composition: [{ variety: "Syrah" }], vintage: 2021 },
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
  screen.getByRole("option", { name: "Rosé · 2021" });
  expect(screen.getByRole("combobox", { name: "Identity" })).toHaveProperty("value", "");
  fireEvent.change(screen.getByLabelText("Search catalogue"), { target: { value: "rose 2020" } });
  expect(screen.queryByRole("option", { name: "Rosé · 2021" })).toBeNull();
});

test("changing bottle switches the physical target even when labels are identical", async () => {
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 1 of 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Bar · Bottle · 2 of 2" }));
  screen.getByRole("button", { name: "Drink" });
  screen.getByText("Bottle ID · bottle_402");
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
      },
      {
        id: "wine",
        name: "Shiraz",
        details: { vintage: 2020, parties: [{ role: "producer", name: "Estate 1877" }] },
      },
    ],
  };
  render(
    <CellarBrowser
      request={async (url) =>
        typeof url === "string" && url.includes("readingId=")
          ? Response.json(reading)
          : reply(data, url, { reading: { id: readingId } })
      }
    />,
  );
  await screen.findByText("In your catalogue · Estate 1877 · Shiraz · 2020");
  fireEvent.click(screen.getByRole("button", { name: "Search stock" }));
  screen.getByRole("heading", { name: "2 bottles" });
  screen.getByRole("button", { name: /Shiraz/u });
  fireEvent.click(screen.getByRole("button", { name: "Clear photo match" }));
  screen.getByRole("heading", { name: "3 bottles" });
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
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  await screen.findByText(/No bottles available to identify/u);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByLabelText("Quantity")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Add \d/u })).toBeNull();
  screen.getByText(/No bottles available to identify/u);
  expect(() => submitDraft(restore(workspace, key).draft, { ...workspace, data })).toThrow(
    /Select the exact bottles/u,
  );
  fireEvent.click(screen.getByRole("button", { name: "Photos" }));
  await screen.findByText(/No bottles available to identify/u);
  expect(screen.queryByRole("button", { name: /Identify|Review addition/u })).toBeNull();
});

test("a claimed scan with no eligible bottles still lets the owner cancel a retake", async () => {
  const upload = {
    id: crypto.randomUUID(),
    extend: true,
    mode: "skip",
    purpose: "find",
    competing: { count: 1, reviewed: true },
  };
  const draft = { ...fresh(), captureId, claim: { operationId: "first", ids: bottleIds }, upload };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const data = { ...workspace.data, bottles: [] };
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  const cancel = await screen.findByRole("button", { name: "Cancel upload" });
  expect(screen.getByAltText("Label view 1").getAttribute("src")).toContain(data.evidence[0]?.id);
  fireEvent.click(cancel);
  await screen.findByText(/No bottles available to identify/u);
  fireEvent.click(screen.getByRole("button", { name: "Next bottle" }));
  await screen.findByLabelText("Quantity");
});

test("a temporary retake can still be kept after the last original bottle is voided", async () => {
  const draft = {
    ...fresh(),
    captureId,
    claim: { operationId: "first", ids: bottleIds },
    evidenceIds: workspace.data.evidence.map((e) => e.id),
    temporary: true,
    version: crypto.randomUUID(),
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const data = { ...workspace.data, bottles: [] };
  render(
    <CellarBrowser
      request={async (url) => reply(data, url, { temporary: true, version: draft.version })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Keep these photos" }));
  await screen.findByText("Photos saved.");
  screen.getByText(/No bottles available to identify/u);
  expect(screen.queryByLabelText("Quantity")).toBeNull();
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
  const identifyButton = screen.getByRole("button", { name: "Identify 1 bottle" });
  expect(identifyButton).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "id:wine" } });
  expect(identifyButton).toHaveProperty("disabled", false);
});

test("a restored photo draft cannot write a voided bottle, even on a mixed capture", async () => {
  const draft = {
    ...fresh(),
    captureId,
    groups: [
      {
        ...group(),
        beverage: "wine",
        bottles: [],
        existing: { expectedBeverageId: null, selected: ["bottle_401"] },
      },
    ],
  };
  const data = {
    ...workspace.data,
    bottles: workspace.data.bottles.map((b) =>
      b.id === "bottle_401" ? { ...b, status: "void" as const, locationId: null } : b,
    ),
  };
  expect(() => submitDraft(draft, { ...workspace, data })).toThrow(/unavailable/u);
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  const clear = await screen.findByRole("button", { name: "Clear unavailable selections" });
  expect(await screen.findAllByRole("checkbox")).toHaveLength(2);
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
    {
      ...group(),
      beverage: "wine",
      bottles: [],
      existing: { expectedBeverageId: null, selected: ["bottle_402"] },
    },
  ];
  const unassigned = { ...data, bottles: data.bottles.map((b) => ({ ...b, beverageId: null })) };
  expect(submitDraft(draft, { ...workspace, data: unassigned })).toMatchObject({
    arguments: { entries: [{ action: { identify: { bottleIds: ["bottle_402"] } } }] },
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
  for (const name of labels) screen.getByRole("button", { name });
  fireEvent.click(screen.getByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review 3 recorded" }));
  for (const name of labels) await screen.findByRole("checkbox", { name });
});

test("retains a distinguishable choice through search and confirms the selected region", async () => {
  const beverages = [
    { id: "rhone", origin: "Rhône", variety: "Syrah" },
    { id: "bordeaux", origin: "Bordeaux", variety: "Merlot" },
  ].map(({ id, origin, variety }) => ({
    id,
    name: "Reserve",
    details: { vintage: 2021, origin, composition: [{ variety }] },
  }));
  const data = { ...workspace.data, beverages };
  render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  const search = screen.getByLabelText("Search catalogue");
  fireEvent.change(search, { target: { value: "rhone" } });
  const identity = screen.getByRole("combobox", { name: "Identity" });
  fireEvent.change(identity, { target: { value: "id:rhone" } });
  fireEvent.change(search, { target: { value: "bordeaux" } });
  expect(identity).toHaveProperty("value", "id:rhone");
  screen.getByRole("option", { name: /Rhône · Syrah/u });
  screen.getByRole("option", { name: /Bordeaux · Merlot/u });
  screen.getByText(/1 × Reserve · 2021 · Rhône/u);
  screen.getByText(/outside.*results/iu);
  const save = screen.getByRole("button", { name: "Add 1 bottle" });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Keep selection" }));
  expect(save).toHaveProperty("disabled", false);
  expect(identity).toHaveProperty("value", "id:rhone");
  fireEvent.change(search, { target: { value: "bordeaux" } });
  fireEvent.change(identity, { target: { value: "id:bordeaux" } });
  expect(save).toHaveProperty("disabled", false);
  screen.getByText(/1 × Reserve · 2021 · Bordeaux/u);
});

test("reopening keeps the local identity and requires clearing targets assigned elsewhere", async () => {
  const data = {
    ...workspace.data,
    bottles: workspace.data.bottles.map((b, i) => (i === 2 ? { ...b, beverageId: null } : b)),
  };
  const draft = {
    ...fresh(),
    captureId,
    groups: [
      {
        ...group(),
        beverage: "wine",
        bottles: [],
        existing: { expectedBeverageId: null, selected: bottleIds },
      },
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r0", draft }));
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review latest choices" }));
  fireEvent.click(await screen.findByRole("button", { name: "Clear unavailable selections" }));
  expect(screen.getByRole("button", { name: "Identify 1 bottle" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "id:wine");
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
          ? reviewResponse({
              captureId,
              evidenceIds: [],
              version: crypto.randomUUID(),
              requiresSelection: true,
            })
          : Response.json({ ...workspace, data })
      }
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Identify 3 recorded" }));
  await screen.findByLabelText("Replace photos");
  expect(screen.queryByRole("button", { name: "Read these photos" })).toBeNull();
  expect(screen.queryByLabelText("More photos and read together")).toBeNull();
});

test("offer a specific second view only while the year can still settle the choice", async () => {
  const readingId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const data = {
    ...workspace.data,
    bottles: [],
    evidence: [],
    beverages: [2020, 2021].map((vintage) => ({
      id: String(vintage),
      name: "Farm Red",
      details: { vintage },
    })),
  };
  const name = "Farm Red";
  const result = {
    warnings: [],
    canonical_label_text_lines: [name],
    raw_text_by_image: [{ image_index: 1, text: name, notes: [] }],
    subjects: [
      { name, uncertainties: [], regions: [{ image_index: 1, x: 0, y: 0, width: 85, height: 85 }] },
    ],
  };
  const writes: CellarCommand[] = [];
  function open(evidenceIds: string[], find = false) {
    const draft = { ...fresh(), captureId, readingId, version, evidenceIds, find };
    sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
    const reading = { captureId, readingId, evidenceIds, current: true, failed: false, result };
    return render(
      <CellarBrowser
        request={async (url, init) => {
          if (typeof init?.body === "string") {
            writes.push(cellarCommand.parse(JSON.parse(init.body)));
            return savedCommand(init, "saved", [{ bottleIds: ["new"] }]);
          }
          if (typeof url === "string" && url.includes("captureId="))
            return reviewResponse({ evidenceIds, version, reading: { id: readingId } });
          return Response.json(
            typeof url === "string" && url.includes("readingId=")
              ? reading
              : { ...workspace, data },
          );
        }}
      />,
    );
  }
  const first = open([version]);
  await screen.findByLabelText("Photograph the year");
  fireEvent.change(screen.getByLabelText("Vintage or NV"), { target: { value: "2021" } });
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "");
  expect(screen.queryByRole("option", { name: /2020/u })).toBeNull();
  screen.getByRole("option", { name: /2021/u });
  fireEvent.change(screen.getByLabelText("Vintage or NV"), { target: { value: "2019" } });
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "new" } });
  expect(screen.getByLabelText("Description")).toHaveProperty("value", "Farm Red");
  expect(screen.getByLabelText("Vintage or NV")).toHaveProperty("value", "2019");
  first.unmount();
  data.beverages.push(
    ...[2022, 2023].map((vintage) => ({
      id: String(vintage),
      name,
      details: { vintage },
    })),
  );
  for (const subject of result.subjects) subject.name = "Producer Farm Red";
  for (const view of result.raw_text_by_image) view.text = "Producer Farm Red";
  const four = open([version]);
  await screen.findByLabelText("Photograph the year");
  fireEvent.change(screen.getByLabelText("Vintage or NV"), { target: { value: "2023" } });
  screen.getByRole("option", { name: /2023/u });
  expect(screen.queryByRole("option", { name: /2022/u })).toBeNull();
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "");
  fireEvent.change(screen.getByLabelText("Search catalogue"), { target: { value: "Other" } });
  expect(screen.queryByRole("option", { name: /2023/u })).toBeNull();
  fireEvent.change(screen.getByLabelText("Search catalogue"), {
    target: { value: "Producer Farm Red" },
  });
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "id:2023" } });
  const add = screen.getByRole("button", { name: "Add 1 bottle" });
  expect(add.matches(":disabled")).toBe(false);
  fireEvent.click(add);
  await screen.findByText("Added 1 · Unplaced");
  expect(writes).toMatchObject([{ arguments: { entries: [{ beverage: { id: "2023" } }] } }]);
  four.unmount();
  const second = open([version, crypto.randomUUID()]);
  await screen.findByLabelText("Vintage or NV");
  expect(screen.queryByLabelText("Photograph the year")).toBeNull();
  second.unmount();
  open([version], true);
  await screen.findByRole("button", { name: "Search stock" });
  expect(screen.queryByLabelText("Photograph the year")).toBeNull();
});
function openSixPack(
  scenario: "single" | "split" | "ambiguous" | "undated" | "back-first" = "single",
) {
  const split = scenario === "split";
  const readingId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const evidenceIds =
    split || scenario === "back-first" ? [version, crypto.randomUUID()] : [version];
  const draft = {
    ...fresh("bar"),
    captureId,
    version,
    readingId,
    evidenceIds,
    groups: [{ ...group(), bottles: [{ ...part("bar"), quantity: "6", size: "750" }] }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const vintage = scenario === "undated" ? null : "2020";
  const text = ["Hill Farm Red", split ? "" : "Black Label", vintage].filter(Boolean).join(" ");
  const reading = {
    captureId,
    readingId,
    evidenceIds,
    current: true,
    failed: false,
    result: {
      warnings: [],
      canonical_label_text_lines: [text],
      bottle_same_across_images: true,
      raw_text_by_image: (split
        ? ["Hill Farm", "Red 2020"]
        : scenario === "back-first"
          ? ["750 mL", text]
          : [text]
      ).map((label, i) => ({
        image_index: i + 1,
        text: label,
        notes: [],
      })),
      fields: { brandName: { value: "Hill", notes: [] }, vintage: { value: vintage, notes: [] } },
      subjects: [
        {
          name: text,
          uncertainties: [],
          regions: evidenceIds.map((_, i) => ({
            image_index: i + 1,
            x: 0,
            y: 0,
            width: 90,
            height: 90,
          })),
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
      beverages: [
        {
          name: "Hill Farm Red Reserve",
          details: { vintage: scenario === "ambiguous" ? 2020 : 2019 },
          id: "other",
        },
        {
          name: "North Farm Red",
          details: { brand: "North", vintage: 2020 },
          id: "north",
        },
        { name: "Farm Red", details: { brand: "Hill", vintage: 2020 }, id: "red" },
      ],
    },
  };
  const writes: unknown[] = [];
  const show = (label: typeof reading) =>
    render(
      <CellarBrowser
        request={async (url, init) => {
          if (init?.method === "POST") writes.push(init.body);
          if (typeof url === "string" && url.includes("captureId="))
            return reviewResponse({
              evidenceIds: label.evidenceIds,
              version: label.evidenceIds[0],
              reading: { id: label.readingId },
            });
          return Response.json(
            typeof url === "string" && url.includes("readingId=") ? label : empty,
          );
        }}
      />,
    );
  const page = show(reading);
  return {
    version,
    readingId,
    writes,
    retake: () => {
      const next = crypto.randomUUID();
      const id = crypto.randomUUID();
      const replacement = reopen(restore(empty, key).draft, {
        captureId,
        version: next,
        evidenceIds: [next],
        reading: { id },
        requiresSelection: false,
      });
      page.unmount();
      sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft: replacement }));
      const name = "Another White 2021";
      const result = {
        ...reading.result,
        subjects: reading.result.subjects.map((s) => ({ ...s, name })),
        fields: {
          brandName: { value: "Another", notes: [] },
          vintage: { value: "2021", notes: [] },
        },
        raw_text_by_image: [{ image_index: 1, text: name, notes: [] }],
        canonical_label_text_lines: [name],
      };
      show({ ...reading, readingId: id, evidenceIds: [next], result });
      return id;
    },
    draft: () => restore(empty, key).draft,
    plan: (current = restore(empty, key).draft) =>
      commands.register_bottles.parse(submitDraft(current, empty).arguments).entries,
  };
}

test("a possible release needs one explicit choice before the ordinary six-pack Add", async () => {
  const { version, readingId, writes, plan } = openSixPack("back-first");
  await screen.findByText(/Possible match.*Hill.*Farm Red.*2020/u);
  expect(screen.queryByRole("button", { name: /Add 6 ×/u })).toBeNull();
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "");
  expect(screen.getByRole("button", { name: "Add 6 bottles" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Use this beverage" }));
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "id:red");
  expect(screen.getByRole("button", { name: "Add 6 bottles" })).toHaveProperty("disabled", false);
  expect(plan()[0]).toMatchObject({
    beverage: { id: "red" },
    action: { add: { quantity: 6, volumeMl: 750, locationId: "bar" } },
    evidence: { selectionVersion: version, readingId, region: { image_index: 2 } },
  });
  expect(writes).toEqual([]);
});

test("removing the first size cannot detach a guided identity from a retaken label", async () => {
  const { draft, plan, version } = openSixPack();
  fireEvent.click(await screen.findByRole("button", { name: "Use this beverage" }));
  fireEvent.click(screen.getByRole("button", { name: "Add another size" }));
  const [original] = screen.getAllByRole("button", { name: "Remove size" });
  if (!original) throw new Error("Missing original size");
  fireEvent.click(original);
  const next = crypto.randomUUID();
  const resumed = reopen(draft(), {
    captureId,
    version: next,
    evidenceIds: [next],
    reading: null,
    requiresSelection: false,
  });
  expect(() => plan(resumed)).toThrow(/changed photos/u);
  expect(plan()[0]).toMatchObject({
    beverage: { id: "red" },
    evidence: { selectionVersion: version },
  });
});

test("describing a release after re-citing a retake uses the new label", async () => {
  const { retake, plan } = openSixPack();
  fireEvent.click(await screen.findByRole("button", { name: "Use this beverage" }));
  const readingId = retake();
  fireEvent.click(await screen.findByRole("button", { name: /Cite Another White/u }));
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "new" } });
  expect(plan()).toMatchObject([
    {
      beverage: { create: { name: "Another White", details: { vintage: 2021 } } },
      evidence: { readingId, region: { image_index: 1 } },
    },
  ]);
});

test("a manual choice hides the reading recommendations", async () => {
  openSixPack();
  await screen.findByRole("button", { name: "Use this beverage" });
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "unidentified" } });
  expect(screen.queryByRole("button", { name: "Use this beverage" })).toBeNull();
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "unidentified");
});
test("declining a possible release keeps the label's own name, year and physical details", async () => {
  const { version, readingId, writes, plan } = openSixPack();
  fireEvent.click(await screen.findByRole("button", { name: "Describe as new" }));
  expect(screen.getByLabelText("Description")).toHaveProperty("value", "Hill Farm Red Black Label");
  expect(screen.getByLabelText("Vintage or NV")).toHaveProperty("value", "2020");
  expect(plan()).toMatchObject([
    {
      beverage: { create: { name: "Hill Farm Red Black Label", details: { vintage: 2020 } } },
      action: { add: { quantity: 6, volumeMl: 750, locationId: "bar" } },
      evidence: { selectionVersion: version, readingId },
    },
  ]);
  expect(writes).toEqual([]);
});

test.each(["ambiguous", "undated"] as const)(
  "keep the catalogue choice open for an %s label",
  async (scenario) => {
    openSixPack(scenario);
    await screen.findByText("On the label");
    expect(screen.queryByRole("button", { name: "Use this beverage" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compare catalogue" }));
    expect(screen.getByLabelText("Identity")).toHaveProperty("value", "");
    if (scenario === "ambiguous")
      expect(screen.getByRole("option", { name: /Reserve/u })).toHaveProperty("value", "id:other");
  },
);

test("a sole search hit stays manual and choosing new from the filtered list keeps the reading", async () => {
  const { plan, version, readingId } = openSixPack("split");
  fireEvent.click(await screen.findByRole("button", { name: "Compare catalogue" }));
  expect(screen.queryByRole("button", { name: "Use this beverage" })).toBeNull();
  expect(screen.getByLabelText("Identity")).toHaveProperty("value", "");
  expect(screen.queryByRole("option", { name: /2019/u })).toBeNull();
  expect(screen.queryByRole("option", { name: /North/u })).toBeNull();
  expect(screen.getByRole("option", { name: /2020/u })).toHaveProperty("value", "id:red");
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "new" } });
  expect(plan()).toMatchObject([
    {
      beverage: { create: { name: "Hill Farm Red", details: { vintage: 2020 } } },
      evidence: { readingId, selectionVersion: version, region: { image_index: 1 } },
    },
  ]);
});

test("an unedited comparison offers the same name and separate vintage by button", async () => {
  const { plan } = openSixPack("split");
  fireEvent.click(await screen.findByRole("button", { name: "Compare catalogue" }));
  fireEvent.click(screen.getByRole("button", { name: "Describe “Hill Farm Red” as new" }));
  expect(plan()[0]).toMatchObject({
    beverage: { create: { name: "Hill Farm Red", details: { vintage: 2020 } } },
  });
});

test("a typed description after label comparison takes precedence over the reading", async () => {
  const { plan } = openSixPack("split");
  fireEvent.click(await screen.findByRole("button", { name: "Compare catalogue" }));
  fireEvent.change(screen.getByLabelText("Search catalogue"), {
    target: { value: "My corrected wording" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Describe “My corrected wording” as new" }));
  expect(screen.getByLabelText("Description")).toHaveProperty("value", "My corrected wording");
  expect(plan()[0]).toMatchObject({
    beverage: { create: { name: "My corrected wording", details: { vintage: 2020 } } },
  });
});

test("typed wording starts a new description, allowing a return to search without loss", async () => {
  render(<CellarBrowser request={request} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  fireEvent.change(screen.getByLabelText("Search catalogue"), { target: { value: "Farm Red" } });
  expect(screen.getByRole("button", { name: "Add 1 bottle" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Describe “Farm Red” as new" }));
  expect(screen.getByLabelText("Description")).toHaveProperty("value", "Farm Red");
  expect(screen.queryByLabelText("Search catalogue")).toBeNull();
  fireEvent.change(screen.getByLabelText("Vintage or NV"), { target: { value: "NV" } });
  fireEvent.click(screen.getByRole("button", { name: "Back to search" }));
  expect(screen.getByLabelText("Search catalogue")).toHaveProperty("value", "Farm Red");
  fireEvent.click(screen.getByRole("button", { name: "Resume description" }));
  expect(screen.getByLabelText("Vintage or NV")).toHaveProperty("value", "NV");
});
test("a guided addition recovers the exact uncertain request across reload", async () => {
  const id = crypto.randomUUID();
  const draft = {
    ...fresh("bar"),
    captureId: id,
    groups: [{ ...group(), beverage: "wine", bottles: [{ ...part("bar"), quantity: "6" }] }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const writes: string[] = [];
  const send: typeof fetch = async (_, init) => {
    if (init?.method !== "POST") return Response.json(workspace);
    if (typeof init.body === "string") writes.push(init.body);
    if (writes.length === 1) throw new Error("lost response");
    return savedCommand(init, "r2", [
      { bottleIds: Array.from({ length: 6 }, () => crypto.randomUUID()) },
    ]);
  };
  const view = render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add 6 bottles" }));
  await screen.findByRole("button", { name: "Recover save" });
  view.unmount();
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Recover save" }));
  await screen.findByText("Added 6 · Bar");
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
          url === "/api/cellar?workspace=1&availability=all&photos=1"
            ? new Response(null, { status: 413 })
            : typeof url === "string" && url.endsWith("?captureId=" + id)
              ? reviewResponse({
                  captureId: id,
                  temporary: true,
                  version: crypto.randomUUID(),
                  evidenceIds: [crypto.randomUUID()],
                })
              : Response.json(workspace)
        }
      />,
    );
    await screen.findByRole("button", { name: "Keep these photos" });
    expect(screen.queryByRole("button", { name: "Save for later" })).toBeNull();
    expect(screen.queryByLabelText("Identity")).toBeNull();
  } finally {
    window.history.replaceState(null, "", before);
  }
});

test("reset an edited identity before applying a new subject to the six-pack", async () => {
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
        beverage: newBeverage,
        name: "Old Red",
        brand: "Old",
        edition: "Old Reserve",
        vintage: "2019",
        designation: "Old County",
        bottles: [{ ...part("bar"), quantity: "6", size: "750" }],
      },
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const text = "Grove Gin 2020";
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
        typeof url === "string" && url.includes("readingId=")
          ? Response.json(reading)
          : reply(empty.data, url, { evidenceIds: [version], version, reading: { id: readingId } })
      }
    />,
  );
  await screen.findByText("On the label");
  expect(screen.queryByRole("button", { name: "Review as new" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to search" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review as new" }));
  const saved = restore(workspace, key);
  const write = submitDraft(saved.draft, empty);
  expect(write).toMatchObject({
    arguments: {
      entries: [
        {
          beverage: { create: { name: text } },
          action: { add: { volumeMl: 750, quantity: 6, locationId: "bar" } },
          evidence: { readingId, selectionVersion: version },
        },
      ],
    },
  });
  expect(JSON.stringify(write)).not.toMatch(/Old|2019/u);
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Grove Gin" } });
  fireEvent.change(screen.getByLabelText("Vintage or NV"), { target: { value: "2020" } });
  expect(screen.queryByRole("button", { name: "Review as new" })).toBeNull();
  expect(restore(workspace, key).draft.groups[0]).toMatchObject({
    name: "Grove Gin",
    vintage: "2020",
  });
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
    beverage: newBeverage,
    name: "Wine " + i,
    bottles: [],
    existing: { expectedBeverageId: null, selected: [id] },
  }));
  sessionStorage.setItem(
    key,
    JSON.stringify({ revision: "r1", draft: { ...fresh(), captureId, groups } }),
  );
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  const rows = await screen.findAllByRole("checkbox", { name: /Unidentified · Bar/u });
  expect(rows).toHaveLength(6);
  const [first, second] = rows;
  if (!first || !second) throw new Error();
  expect(second).toHaveProperty("disabled", true);
  fireEvent.click(first);
  fireEvent.click(screen.getByRole("button", { name: /Edit group 2/u }));
  fireEvent.click(second);
  expect(screen.getByRole("button", { name: "Identify 4 bottles" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(first);
  fireEvent.click(screen.getByRole("button", { name: /Edit group 1 /u }));
  fireEvent.click(second);
  const saved = restore(workspace, key);
  expect(submitDraft(saved.draft, { ...workspace, data })).toMatchObject({
    arguments: {
      entries: [ids[1], ids[0], ...ids.slice(2)].map((id, i) => ({
        beverage: { create: { name: "Wine " + i } },
        action: { identify: { bottleIds: [id] } },
      })),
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
      if (reviews === 2) throw new Error("offline");
      return reviewResponse({
        captureId,
        version,
        evidenceIds: [version],

        reading: { id: readingId },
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
  fireEvent.change(screen.getByLabelText("Size (mL)"), {
    target: { value: "375" },
  });
  page.unmount();
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Refresh cellar" }));
  await screen.findByText(/photos or reading changed/u);
  expect(screen.getByLabelText("Size (mL)")).toHaveProperty("value", "375");
  expect(screen.getByRole("button", { name: "Add 1 bottle" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Continue without citation" }));
  expect(screen.getByRole("button", { name: "Add 1 bottle" })).toHaveProperty("disabled", false);
  expect(posts).toBe(1);
  expect(reviews).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: "Next bottle" }));
  const replace = screen.getByRole("button", { name: "Replace draft" });
  replace.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
    },
    { once: true },
  );
  fireEvent.click(replace);
  expect(screen.getByLabelText("Quantity")).toHaveProperty("value", "1");
  expect(reviews).toBe(3);
});

test("one repeat uses the complete stock snapshot and defers refresh until Stock opens", async () => {
  const draft = {
    ...fresh("bar"),
    groups: [
      { ...group(), beverage: "wine", bottles: [{ ...part("bar"), size: "750", quantity: "6" }] },
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const writes: string[] = [];
  let reads = 0;
  const send: typeof fetch = async (_url, init) => {
    if (typeof init?.body === "string") {
      writes.push(init.body);
      return savedCommand(init, "r2", [
        { bottleIds: Array.from({ length: 6 }, (_, i) => "new-" + i) },
      ]);
    }
    reads += 1;
    if (reads > 1) throw new Error("offline");
    return Response.json(workspace);
  };
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add 6 bottles" }));
  await screen.findByText("Added 6 · Bar");
  screen.getByRole("button", { name: "View bottles" });
  expect(reads).toBe(1);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0] ?? "")).toEqual({
    command: "register_bottles",
    arguments: {
      requestId: expect.any(String) as unknown,
      expectedRevision: "r1",
      entries: [
        {
          beverage: { id: "wine" },
          action: { add: { quantity: 6, volumeMl: 750, locationId: "bar" } },
        },
      ],
    },
  });
  expect(screen.getByLabelText("Location")).toHaveProperty("value", "id:bar");
  fireEvent.click(screen.getByRole("button", { name: "Stock" }));
  await screen.findByText("Added 6 · Bar · Stock unavailable");
  expect(reads).toBe(2);
  expect(screen.queryByRole("button", { name: "Recover save" })).toBeNull();
  expect(restore(workspace, key).outcome?.revision).toBe("r2");
  expect(screen.queryByText("3 in stock")).toBeNull();
});

test("mixed edits identify assigned IDs and add multiple sizes to specific locations together", async () => {
  const bottles = workspace.data.bottles.map((b) => ({ ...b, beverageId: null }));
  const data = { ...workspace.data, bottles, evidence: [] };
  const draft = {
    ...fresh("bar"),
    captureId,
    groups: [
      {
        ...group(),
        beverage: newBeverage,
        name: "Farm",
        bottles: [
          { ...part("bar"), quantity: "4", size: "375" },
          { ...part(), quantity: "2", size: "750" },
        ],
      },
      { ...identify(), beverage: "wine" },
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const writes: string[] = [];
  const send: typeof fetch = async (_url, init) => {
    if (typeof init?.body === "string") {
      writes.push(init.body);
      if (writes.length === 1) return savedCommand(init, "r2", [{ beverageIds: ["farm"] }]);
      return savedCommand(init, "r3", [
        { bottleIds: ["new-0", "new-1", "new-2", "new-3"] },
        { bottleIds: ["new-4", "new-5"] },
        { selection: "exact", bottleIds: ["bottle_401", "bottle_402"] },
      ]);
    }
    return Response.json({
      ...workspace,
      data:
        writes.length > 0
          ? { ...data, beverages: [...data.beverages, { id: "farm", name: "Farm", details: null }] }
          : data,
      revision: ["r1", "r2", "r3"][writes.length],
    });
  };
  render(<CellarBrowser request={send} />);
  const location = (await screen.findAllByLabelText("Location for these bottles"))[1];
  if (!location) throw new Error();
  fireEvent.change(location, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: /Edit group 2/u }));
  const targets = screen.getAllByRole("checkbox", { name: /Unidentified · Bar/u });
  for (const target of targets.slice(0, 2)) fireEvent.click(target);
  fireEvent.click(screen.getByRole("button", { name: "Save beverages first" }));
  await screen.findByText(/Beverages saved/u);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0] ?? "")).toMatchObject({
    command: "edit_beverages",
    arguments: { changes: [{ create: { name: "Farm" } }] },
  });
  expect(restore(workspace, key).draft.groups[0]?.beverage).toBe("farm");
  fireEvent.click(await screen.findByRole("button", { name: "Add 6 and identify 2" }));
  await screen.findByText("Added 6 · Identified 2");
  expect(writes).toHaveLength(2);
  expect(JSON.parse(writes[1] ?? "")).toEqual({
    command: "register_bottles",
    arguments: {
      requestId: expect.any(String) as unknown,
      expectedRevision: "r2",
      entries: [
        {
          beverage: { id: "farm" },
          action: { add: { quantity: 4, locationId: "bar", volumeMl: 375 } },
        },
        { beverage: { id: "farm" }, action: { add: { quantity: 2, volumeMl: 750 } } },
        {
          beverage: { id: "wine" },
          action: { identify: { bottleIds: ["bottle_401", "bottle_402"] } },
        },
      ],
    },
  });
  screen.getByRole("button", { name: "View added bottles" });
  screen.getByRole("button", { name: "View identified bottles" });
  expect(restore(workspace, key).outcome).toMatchObject({
    ids: ["new-0", "new-1", "new-2", "new-3", "new-4", "new-5"],
    identified: ["bottle_401", "bottle_402"],
  });
});

test("an unrelated receipt cannot settle a pending addition", async () => {
  const draft = { ...fresh(), groups: [{ ...group(), beverage: "wine" }] };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const send: typeof fetch = async (_, init) =>
    init?.method === "POST"
      ? Response.json({
          command: "register_bottles",
          requestId: crypto.randomUUID(),
          revision: "other",
          results: [{ bottleIds: ["other"] }],
        })
      : Response.json(workspace);
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add 1 bottle" }));
  await screen.findByRole("button", { name: "Recover save" });
  expect(restore(workspace, key).pending).toBeDefined();
});

test("expiry leaves manual choices usable and asks only about the photo-dependent group", async () => {
  const version = crypto.randomUUID();
  const draft = {
    ...fresh("bar"),
    captureId,
    version,
    evidenceIds: [version],
    temporary: true,
    groups: [
      { ...group(), beverage: "wine", selectionVersion: version },
      {
        ...group(),
        beverage: newBeverage,
        name: "Manual choice",
        bottles: [{ ...part(), quantity: "5" }],
      },
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const requests: string[] = [];
  const send: typeof fetch = async (url, init) => {
    if (typeof url !== "string") throw new TypeError("Expected URL string");
    requests.push(url);
    if (init?.method === "POST") return Response.json({ error: "stale" }, { status: 409 });
    if (url.includes("captureId=")) return Response.json({ error: "unavailable" }, { status: 400 });
    return Response.json({ ...workspace, data: { ...workspace.data, evidence: [] } });
  };
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add 6 bottles" }));
  await screen.findByText(/Photos no longer available/u);
  screen.getByRole("button", { name: /Edit group 2.*Manual choice/u });
  expect(screen.getByRole("button", { name: "Add 6 bottles" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Confirm my choice" }));
  expect(screen.getByRole("button", { name: "Add 6 bottles" })).toHaveProperty("disabled", false);
  const ready = submitDraft(restore(workspace, key).draft, workspace);
  expect(JSON.stringify(ready)).not.toContain("captureId");
  expect(commands.register_bottles.parse(ready.arguments).entries).toHaveLength(2);
  expect(requests).toEqual([
    "/api/cellar?workspace=1",
    "/api/cellar/media?captureId=" + captureId,
    "/api/cellar",
    "/api/cellar?workspace=1",
    "/api/cellar/media?captureId=" + captureId,
  ]);
});

test.each(["inStock", "void"] as const)(
  "a scan with a %s winner can identify a different visible unknown",
  async (status) => {
    const draft = {
      ...fresh(),
      captureId,
      claim: { operationId: "op", ids: ["bottle_401"] },
      groups: [
        {
          ...group(),
          beverage: "wine",
          bottles: [],
          existing: { expectedBeverageId: null, selected: ["bottle_402"] },
        },
      ],
    };
    const data = {
      ...workspace.data,
      evidence: [],
      bottles: workspace.data.bottles.map((b) =>
        b.id === "bottle_401" ? { ...b, status } : { ...b, beverageId: null },
      ),
    };
    sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
    render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
    await screen.findByText(/Could not check previous corrections/u);
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(1);
    expect(screen.getByRole("checkbox", { checked: true })).toHaveProperty("value", "bottle_402");
    expect(screen.getByRole("button", { name: "Identify 1 bottle" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(submitDraft(draft, { ...workspace, data })).toMatchObject({
      arguments: { entries: [{ action: { identify: { bottleIds: ["bottle_402"] } } }] },
    });
  },
);

test("a stale restored draft survives expiry and still requires stock review", async () => {
  const draft = {
    ...fresh(),
    captureId,
    temporary: true,
    groups: [{ ...group(), beverage: newBeverage, name: "Manually recorded" }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r0", draft }));
  render(
    <CellarBrowser
      request={async (url) =>
        typeof url === "string" && url.includes("captureId=")
          ? Response.json({ error: "unavailable" }, { status: 400 })
          : Response.json({ ...workspace, data: { ...workspace.data, evidence: [] } })
      }
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Review latest choices" }));
  await screen.findByText(/Photos no longer available/u);
  expect(screen.getByLabelText("Description")).toHaveProperty("value", "Manually recorded");
  const save = screen.getByRole("button", { name: "Add 1 bottle" });
  expect(save).toHaveProperty("disabled", false);
});

test("identical unknowns show which came from this scan, with the original first", async () => {
  const draft = {
    ...fresh(),
    captureId,
    claim: { operationId: "op", ids: ["bottle_402"] },
    groups: [{ ...group(), beverage: "wine" }],
  };
  const data = {
    ...workspace.data,
    evidence: [],
    bottles: workspace.data.bottles.slice(0, 2).map((b) => ({ ...b, beverageId: null })),
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
  const original = await screen.findByRole("checkbox", {
    name: "From this scan · Unidentified · Bar · 750 mL",
  });
  const other = screen.getByRole("checkbox", { name: "Other stock · Unidentified · Bar · 750 mL" });
  expect(screen.getAllByRole("checkbox")).toEqual([original, other]);
  expect(original).toHaveProperty("value", "bottle_402");
  expect(other).toHaveProperty("value", "bottle_401");
  fireEvent.click(other);
  expect(submitDraft(restore(workspace, key).draft, { ...workspace, data })).toMatchObject({
    arguments: { entries: [{ action: { identify: { bottleIds: ["bottle_401"] } } }] },
  });
});

test.each([
  [
    { error: "limit", limit: "actions", index: 1 },
    "Nothing saved. Use at most 32 changes, including each bottle, new beverage and note. Check change 2.",
  ],
  [
    { error: "limit", limit: "effectBytes" },
    "Nothing saved. The history for these changes is too large. Try fewer bottles or shorter notes.",
  ],
  [
    { error: "limit", limit: "receiptBytes" },
    "Nothing saved. The receipt would be too large. Select fewer bottles.",
  ],
  [
    { error: "limit", limit: "batchBytes" },
    "Nothing saved. These changes are too large to save together. Try fewer bottles or shorter notes.",
  ],
  [
    { error: "limit", limit: "mutations" },
    "Nothing saved. Use at most 32 changes, including links to notes.",
  ],
  [
    { error: "stale", index: 1, member: 0 },
    "Nothing saved. The cellar changed. Review your selection again. Check change 2, bottle 1.",
  ],
  [{ error: "unavailable", index: 1, member: 1 }, "Nothing saved. Check change 2, bottle 2."],
] as const)(
  "shows the rejected change or limit and keeps the draft for %j",
  async (problem, message) => {
    const data = {
      ...workspace.data,
      evidence: [],
      bottles: workspace.data.bottles.map((b) => ({ ...b, beverageId: null })),
    };
    const draft = {
      ...fresh(),
      groups: [
        {
          ...group(),
          beverage: newBeverage,
          name: "Farm Red",

          bottles: [],
          existing: { expectedBeverageId: null, selected: ["bottle_402", "bottle_401"] },
        },
      ],
    };
    sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
    const send: typeof fetch = async (_, init) =>
      init?.method === "POST"
        ? Response.json(problem, { status: problem.error === "limit" ? 413 : 400 })
        : Response.json({ ...workspace, data });
    render(<CellarBrowser request={send} />);
    fireEvent.click(await screen.findByRole("button", { name: "Identify 2 bottles" }));
    await screen.findByText(message);
    expect(screen.getByLabelText("Description")).toHaveProperty("value", "Farm Red");
    expect(
      screen.getAllByRole("checkbox", { name: /Unidentified · Bar/u, checked: true }),
    ).toHaveLength(2);
    expect(restore(workspace, key).pending).toBeUndefined();
  },
);

test("Photos offers another unknown when the original scan winner is void", async () => {
  const data = {
    ...workspace.data,
    evidence: workspace.data.evidence.map((p) => ({ ...p, bottleIds: ["bottle_401"] })),
    bottles: workspace.data.bottles.map((b) =>
      b.id === "bottle_401" ? { ...b, status: "void" as const } : { ...b, beverageId: null },
    ),
  };
  render(<CellarBrowser request={async (url) => reply(data, url)} />);
  fireEvent.click(await screen.findByRole("button", { name: "Photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Identify other bottles" }));
  await screen.findByRole("button", { name: "Identify 0 bottles" });
  expect(screen.queryByLabelText("Quantity")).toBeNull();
  expect(screen.getAllByRole("checkbox").map((input) => input.getAttribute("value"))).toEqual([
    "bottle_402",
    "bottle_403",
  ]);
});

test("requests only the selected stock, keeps searches local and never displays a failed read as zero", async () => {
  const [example] = workspace.data.bottles;
  if (!example) throw new Error("Missing fixture bottle");
  const past = [{ ...example, id: "gone", status: "removed" }];
  const calls: string[] = [];
  const requestStock: typeof fetch = async (input) => {
    if (typeof input !== "string") throw new TypeError("Expected URL string");
    calls.push(input);
    const { locations, beverages, assessments, bottles } = workspace.data;
    const availability = new URL(input, location.origin).searchParams.get("availability");
    if (calls.length === 2) return Response.json({ error: "limit" }, { status: 413 });
    return Response.json({
      scope: workspace.scope,
      revision: "r1",
      data: {
        locations,
        beverages,
        assessments,
        bottles:
          availability === "past" ? past : availability === "all" ? [...bottles, ...past] : bottles,
      },
    });
  };
  render(<CellarBrowser request={requestStock} />);
  fireEvent.click(await screen.findByRole("button", { name: "Filters" }));
  const select = screen.getByLabelText("Availability");
  fireEvent.change(select, { target: { value: "past" } });
  await screen.findByText("Stock unavailable");
  expect(screen.queryByText(/No bottles match/u)).toBeNull();
  fireEvent.change(select, { target: { value: "all" } });
  await screen.findByText("3 in stock · 1 past");
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "#17" } });
  screen.getByText("1 in stock · 0 past");
  fireEvent.change(screen.getByLabelText("Search stock"), { target: { value: "" } });
  fireEvent.change(select, { target: { value: "past" } });
  await screen.findByText("1 bottle");
  screen.getByText("Removed");
  expect(calls).toEqual([
    "/api/cellar?workspace=1",
    "/api/cellar?workspace=1&availability=past",
    "/api/cellar?workspace=1&availability=all",
    "/api/cellar?workspace=1&availability=past",
  ]);
});

test("inspection refreshes a mismatched stock revision and rechecks changed photos at the same revision", async () => {
  let revision = "r1";
  let inspect = 0;
  const load: typeof fetch = async (url) => {
    const checking = typeof url === "string" && url.endsWith("&photoBottle=bottle_401&group=1");
    if (checking) {
      inspect += 1;
      revision = "r2";
    }
    const evidence = inspect === 3 ? [] : workspace.data.evidence;
    return Response.json({ ...workspace, revision, data: { ...workspace.data, evidence } });
  };
  render(<CellarBrowser request={load} />);
  fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
  fireEvent.click(screen.getByRole("button", { name: "Show photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry photos" }));
  await screen.findByRole("img");
  fireEvent.click(screen.getByRole("button", { name: /Rosé/u }));
  fireEvent.click(screen.getByRole("button", { name: /Rosé/u }));
  await screen.findByRole("group", { name: "Choose a bottle" });
  fireEvent.click(screen.getByRole("button", { name: "Show photos" }));
  await screen.findByText("No linked photos.");
  expect(screen.queryByRole("img")).toBeNull();
  expect(inspect).toBe(3);
});

test.each(["corrected", "failed"] as const)(
  "a resumed label with %s correction context withholds the direct match while manual entry works",
  async (state) => {
    const readingId = crypto.randomUUID();
    const evidenceIds = workspace.data.evidence.map((item) => item.id);
    const draft = { ...fresh(), captureId, readingId, evidenceIds };
    sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
    const name = "Farm Red 2020";
    const reading = {
      captureId,
      readingId,
      evidenceIds,
      failed: false,
      current: true,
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
      evidence: [],
      bottles: [],
      beverages: [{ id: "red", name: "Farm Red", details: { vintage: 2020 } }],
    };
    const requests: string[] = [];
    const load: typeof fetch = async (url) => {
      if (typeof url !== "string") throw new TypeError("Expected URL string");
      requests.push(url);
      if (url.endsWith("?captureId=" + captureId)) {
        if (state === "failed") return new Response(null, { status: 503 });
        return reviewResponse({
          corrections: [{ id: "note", text: "Actually 2021" }],
          reading: { id: readingId },
          evidenceIds,
        });
      }
      return Response.json(url.includes("readingId=") ? reading : { ...workspace, data });
    };
    render(<CellarBrowser request={load} />);
    await screen.findByText("On the label");
    expect(requests.toSorted()).toEqual(
      [
        "/api/cellar?workspace=1",
        "/api/cellar/media?captureId=" + captureId,
        "/api/cellar/media?readingId=" + readingId,
      ].toSorted(),
    );
    expect(sessionStorage.getItem(key)).not.toContain("Actually 2021");
    screen.getByText(
      state === "corrected" ? /Note · Actually 2021/u : /Could not check previous corrections/u,
    );
    expect(screen.queryByRole("button", { name: "Choose existing" })).toBeNull();
    expect(screen.queryByText(/In your catalogue/u)).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Identity" }), {
      target: { value: "id:red" },
    });
    expect(screen.getByRole("button", { name: "Add 1 bottle" })).toHaveProperty("disabled", false);
  },
);

test("the next entry stays editable during a catalogue refresh, then reuses the new release without an intermediate read", async () => {
  const next = Promise.withResolvers<Response>();
  const requests: unknown[] = [];
  let reads = 0;
  const send: typeof fetch = async (_, init) => {
    if (typeof init?.body === "string") {
      requests.push(JSON.parse(init.body));
      return requests.length === 1
        ? savedCommand(init, "addition", [{ beverageIds: ["release"], bottleIds: ["first"] }])
        : savedCommand(init, "repeat", [{ bottleIds: ["second", "third"] }]);
    }
    reads += 1;
    if (reads === 1) return Response.json({ ...workspace, revision: null });
    return next.promise;
  };
  render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add bottles" }));
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "new" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Fresh" } });
  fireEvent.click(screen.getByRole("button", { name: "Add 1 bottle" }));
  await screen.findByText("Added 1 · Unplaced");
  const quantity = screen.getByLabelText<HTMLInputElement>("Quantity");
  expect(quantity.matches(":disabled")).toBe(false);
  expect(screen.getByLabelText("Identity").matches(":disabled")).toBe(true);
  fireEvent.change(quantity, { target: { value: "2" } });
  next.resolve(
    Response.json({
      ...workspace,
      revision: "addition",
      data: { ...workspace.data, beverages: [{ id: "release", name: "Fresh", details: null }] },
    }),
  );
  await screen.findByRole("option", { name: "Fresh" });
  expect(quantity.value).toBe("2");
  fireEvent.change(screen.getByLabelText("Identity"), { target: { value: "id:release" } });
  fireEvent.click(screen.getByRole("button", { name: "Add 2 bottles" }));
  await screen.findByText("Added 2 · Unplaced");
  expect(requests).toMatchObject([
    { arguments: { expectedRevision: null } },
    {
      arguments: {
        expectedRevision: "addition",
        entries: [{ beverage: { id: "release" }, action: { add: { quantity: 2 } } }],
      },
    },
  ]);
  expect(reads).toBe(2);
});

test.each(["manual", "retry", "expiry"])(
  "a stale identification shows the catalogue and reservation changes, then Save uses a fresh key (interrupted photo refresh %s)",
  async (scenario) => {
    const photo = scenario !== "manual";
    const version = crypto.randomUUID();
    let failed = false;
    const draft = {
      ...fresh(),
      ...(photo ? { captureId, version, evidenceIds: [version] } : {}),
      groups: [
        {
          ...group(),
          beverage: "wine",
          bottles: [],
          existing: { expectedBeverageId: null, selected: ["bottle_401"] },
        },
      ],
    };
    sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
    const writes: CellarCommand[] = [];
    const send: typeof fetch = async (url, init) => {
      if (typeof init?.body === "string") {
        writes.push(cellarCommand.parse(JSON.parse(init.body)));
        if (writes.length === 1) return Response.json({ error: "stale" }, { status: 409 });
        return savedCommand(init, "saved", [{ selection: "exact", bottleIds: ["bottle_401"] }]);
      }
      const changed = writes.length > 0;
      if (typeof url === "string" && url.includes("?captureId=")) {
        if (changed && scenario === "expiry")
          return Response.json({ error: "unavailable" }, { status: 400 });
        if (changed && !failed) {
          failed = true;
          return new Response(null, { status: 503 });
        }
        return reviewResponse({ version, evidenceIds: [version] }, changed ? "other" : "r1");
      }
      return Response.json({
        ...workspace,
        revision: changed ? "other" : "r1",
        data: {
          ...workspace.data,
          evidence: [],
          bottles: workspace.data.bottles.map((b) => ({
            ...b,
            beverageId: null,
            reserved: changed,
          })),
          beverages: workspace.data.beverages.map((v) => (changed ? { ...v, name: "Revised" } : v)),
        },
      });
    };
    const view = render(<CellarBrowser request={send} />);
    let save = await screen.findByRole("button", { name: "Identify 1 bottle" });
    fireEvent.click(save);
    if (scenario === "expiry") await screen.findByText(/Photos no longer available/u);
    if (scenario === "retry") {
      await screen.findByText(/Refresh failed/u);
      view.unmount();
      render(<CellarBrowser request={send} />);
      fireEvent.click(await screen.findByRole("button", { name: "Refresh cellar" }));
      save = await screen.findByRole("button", { name: "Identify 1 bottle" });
    }
    await screen.findByText(/Catalogue entry changed.*Revised.*was reserved/u);
    expect(save.matches(":disabled")).toBe(false);
    fireEvent.click(save);
    await screen.findByText("Identified 1");
    expect(writes.map((w) => w.arguments)).toMatchObject([
      { expectedRevision: "r1" },
      { expectedRevision: "other" },
    ]);
    expect(new Set(writes.map((w) => w.arguments.requestId)).size).toBe(2);
  },
);

const volumeText = "Farm Red 2021";
const volumeReading = {
  warnings: [],
  canonical_label_text_lines: [volumeText],
  subjects: [
    {
      name: volumeText,
      uncertainties: [],
      regions: [{ image_index: 1, x: 0, y: 0, width: 90, height: 80 }],
    },
  ],
  raw_text_by_image: [{ image_index: 1, text: volumeText + "\n75 cL", notes: [] }],
  fields: {
    vintage: { value: "2021", notes: [] },
    bottleVolumeMl: { value: "75 cL", notes: [] },
  },
};
test("Keep leaves Find open and the same reading assists only the active choice without guessing a size for multiple rows", async () => {
  const readingId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const id = crypto.randomUUID();
  const draft = {
    ...fresh("bar"),
    find: true,
    temporary: true,
    version,
    captureId: id,
    readingId,
    evidenceIds: [version],
    active: 1,
    groups: [
      { ...group(), beverage: "wine", bottles: [{ ...part("bar"), quantity: "2", size: "375" }] },
      group("bar"),
    ],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const reading = {
    captureId: id,
    evidenceIds: [version],
    readingId,
    current: true,
    failed: false,
    result: volumeReading,
  };
  const posts: unknown[] = [];
  let reads = 0;
  render(
    <CellarBrowser
      request={async (url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body));
          return Response.json({});
        }
        if (typeof url === "string" && url.includes("captureId="))
          return reviewResponse({
            captureId: id,
            temporary: true,
            evidenceIds: [version],
            version,
            reading: { id: readingId },
          });
        if (typeof url === "string" && url.includes("readingId=")) {
          reads += 1;
          return Response.json(reading);
        }
        return Response.json(workspace);
      }}
    />,
  );
  await screen.findByText("On the label");
  fireEvent.click(screen.getByRole("button", { name: "Keep these photos" }));
  await screen.findByText("Photos saved.");
  screen.getByRole("heading", { name: "Find a bottle", level: 1 });
  expect(screen.queryByLabelText("Quantity")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Use for addition" }));
  expect(screen.getByLabelText("Size (mL)")).toHaveProperty("value", "");
  expect(screen.queryByRole("button", { name: "Use 750 mL" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review as new" }));
  expect(screen.getByLabelText("Size (mL)")).toHaveProperty("value", "");
  expect(restore(workspace, key).draft.groups).toMatchObject([
    { beverage: "wine", bottles: [{ quantity: "2", size: "375" }] },
    {
      beverage: newBeverage,
      name: "Farm Red",
      vintage: "2021",
      bottles: [{ quantity: "1", size: "", source: { readingId } }],
    },
  ]);
  expect(reads).toBe(1);
  expect(posts).toEqual([{ captureId: id, version, evidenceIds: [version], readingId }]);
});

test.each(["new", "unidentified", "id:new", "id:unidentified", "  id:●  "])(
  "Correct identity assigns the exact opaque catalogue ID %j after resuming",
  async (id) => {
    const original = workspace.data.bottles[0];
    if (!original) throw new Error();
    const data = {
      ...workspace.data,
      bottles: [original],
      beverages: [...workspace.data.beverages, { id, name: "Other bottle", details: null }],
    };
    const writes: CellarCommand[] = [];
    const send: typeof fetch = async (_, init) => {
      if (typeof init?.body === "string") {
        writes.push(cellarCommand.parse(JSON.parse(init.body)));
        return savedCommand(init, "changed", [{ selection: "exact", bottleIds: [original.id] }]);
      }
      return Response.json({ ...workspace, data });
    };
    const page = render(<CellarBrowser request={send} />);
    fireEvent.click(await screen.findByRole("button", { name: /Rosé/u }));
    fireEvent.click(screen.getByRole("button", { name: "Correct identity" }));
    const option = screen.getByRole<HTMLOptionElement>("option", { name: "Other bottle" });
    fireEvent.change(screen.getByLabelText("Correct identity"), {
      target: { value: option.value },
    });
    page.unmount();
    render(<CellarBrowser request={send} />);
    const save = await screen.findByRole("button", { name: "Save identity" });
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    expect(writes).toMatchObject([
      {
        command: "change_bottles",
        arguments: {
          changes: [
            {
              target: { bottleIds: [original.id] },
              action: { reassign: { expectedBeverageId: "wine", beverageId: id } },
            },
          ],
        },
      },
    ]);
  },
);

test("Set all distinguishes different destinations from a location whose opaque ID is mixed", async () => {
  const draft = { ...fresh("bar"), groups: [group("bar"), group("")] };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const data = {
    ...workspace.data,
    locations: [...workspace.data.locations, { id: "mixed", name: "Fridge" }],
  };
  render(<CellarBrowser request={async () => Response.json({ ...workspace, data })} />);
  const chooser = await screen.findByRole("combobox", { name: "Set all" });
  if (!(chooser instanceof HTMLSelectElement)) throw new TypeError();
  const option = Array.from(chooser.options).find((item) => item.textContent === "Fridge");
  if (!option) throw new Error();
  expect(option.value).not.toBe(chooser.value);
  fireEvent.change(chooser, { target: { value: option.value } });
  const stored = restore(workspace, key).draft;
  expect(stored.location).toBe("mixed");
  expect(stored.groups.map((g) => g.bottles[0]?.location)).toEqual(["mixed", "mixed"]);
});

test("an unidentified split pins both sizes until individually corrected after a competing retake", async () => {
  const id = crypto.randomUUID();
  const version = crypto.randomUUID();
  const replacement = crypto.randomUUID();
  const readingId = crypto.randomUUID();
  const draft = {
    ...fresh(),
    temporary: true,
    captureId: id,
    version,
    readingId,
    evidenceIds: [version],
    groups: [{ ...group(), beverage: null, bottles: [{ ...part(), quantity: "4" }] }],
  };
  sessionStorage.setItem(key, JSON.stringify({ revision: "r1", draft }));
  const writes: CellarCommand[] = [];
  const send: typeof fetch = async (url, init) => {
    if (typeof init?.body === "string") {
      writes.push(cellarCommand.parse(JSON.parse(init.body)));
      if (writes.length === 1) return Response.json({ error: "stale" }, { status: 409 });
      return savedCommand(init, "r2", [{ bottleIds: ["a", "b", "c"] }, { bottleIds: ["d"] }]);
    }
    if (typeof url === "string" && url.includes("readingId="))
      return Response.json({
        captureId: id,
        readingId,
        evidenceIds: [version],
        current: true,
        failed: false,
        result: volumeReading,
      });
    if (typeof url === "string" && url.includes("captureId="))
      return reviewResponse({
        captureId: id,
        version: writes.length === 0 ? version : replacement,
        temporary: true,
        reading: writes.length === 0 ? { id: readingId } : null,
        evidenceIds: [writes.length === 0 ? version : replacement],
      });
    return Response.json(workspace);
  };
  const page = render(<CellarBrowser request={send} />);
  fireEvent.click(await screen.findByRole("button", { name: "Use 750 mL" }));
  expect(screen.getByText(/automatically link those bottles/u)).toBeDefined();
  expect(screen.queryByLabelText("Link these photos to the unidentified bottles")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Split" }));
  page.unmount();
  render(<CellarBrowser request={send} />);
  await screen.findByText("On the label");
  fireEvent.click(screen.getByRole("button", { name: "Add 4 bottles" }));
  expect(writes).toMatchObject([
    {
      arguments: {
        entries: [3, 1].map((quantity) => ({
          beverage: null,
          evidence: { readingId, selectionVersion: version },
          action: { add: { quantity, volumeMl: 750 } },
        })),
      },
    },
  ]);
  const keeps = await screen.findAllByRole("button", { name: "Keep 750 mL" });
  expect(keeps).toHaveLength(2);
  expect(() => submitDraft(restore(workspace, key).draft, workspace)).toThrow(/changed photos/u);
  const [keep] = keeps;
  if (!keep) throw new Error();
  fireEvent.click(keep);
  const save = screen.getByRole("button", { name: "Add 4 bottles" });
  expect(save).toHaveProperty("disabled", true);
  const second = screen.getAllByLabelText("Size (mL)")[1];
  if (!second) throw new Error();
  fireEvent.change(second, { target: { value: "375" } });
  fireEvent.click(save);
  await screen.findByText("Added 4 · Unplaced");
  expect(commands.register_bottles.parse(writes[1]?.arguments).entries).toEqual(
    [750, 375].map((volumeMl, i) => ({
      beverage: null,
      action: { add: { quantity: i === 0 ? 3 : 1, volumeMl } },
    })),
  );
  expect(writes[1]?.arguments.requestId).not.toBe(writes[0]?.arguments.requestId);
});
