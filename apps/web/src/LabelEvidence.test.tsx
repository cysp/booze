import { act, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { compareCapture, compareChange } from "./wine-comparison.ts";
import { WineReview } from "./WineReview.tsx";
import { LabelEvidence } from "./LabelEvidence.tsx";
import { WineComparison } from "./WineMatches.tsx";
import { captureFixture, inventoryItemFixture } from "./test/catalogue-fixtures.ts";

const headers = { authorization: "Bearer owner" };
const getAuthHeaders = async () => headers;
const query = { siteId: "site-owner", wineVintageId: "wine", bottleId: "bottle" };
const link = {
  captureId: "..",
  scope: "both",
  createdAt: "2026-12-01 22:09:00",
  imageCount: 1,
  quantity: 2,
  wineVintageId: "wine",
};
const image = {
  imageAssetId: ".",
  originalFilename: "Front.jpg",
  sortOrder: 0,
  contentType: "image/jpeg",
  sizeBytes: 100,
  imageUrl: "unused",
};
const run = {
  id: "run",
  status: "imported",
  extractionR2Key: null,
  extractionContentType: null,
  extractionSizeBytes: null,
  importCandidate: {
    wine: { wineryName: "Label winery", labelText: "Front reading" },
    bottle: { notes: "Unclear note" },
  },
  matchResult: null,
  importResult: {
    kind: "imported",
    matchResult: { kind: "create_new" },
    wineVintageId: "wine",
    allocation: {
      splits: [{ quantity: 1 }, { quantity: 1, bottle: { notes: "Split note", volumeMl: 1500 } }],
    },
  },
  errorMessage: null,
  errorDetailR2Key: null,
  errorDetailContentType: null,
  errorDetailSizeBytes: null,
  createdAt: "2026-12-01 22:09:00",
  completedAt: "2026-12-02",
};
const capture = captureFixture({
  status: "imported",
  id: "..",
  quantity: 2,
  images: [image],
  importedBottleIds: ["bottle", "second"],
  latestRun: run,
  reviewRevision: 1,
  reviewCandidate: {
    wine: { wineryName: "Reviewed winery", designation: "Confirmed wine" },
    bottle: { notes: "First only" },
  },
});
const summary = "Label photos and review";

function page() {
  return Response.json({ data: [link], totalCount: 1, nextPageToken: null });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("loads only on demand and keeps originals, first-bottle facts and splits separate inside a draft", async () => {
  const user = userEvent.setup();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const submit = vi.fn<() => void>();
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(page())
    .mockResolvedValueOnce(Response.json({ data: capture }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response("photo"));
  vi.stubGlobal("fetch", api);
  render(
    <form onSubmit={submit}>
      <input aria-label="Draft" defaultValue="Retain me" />
      <LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />
    </form>,
  );
  expect(api).not.toHaveBeenCalled();
  await user.click(screen.getByText(summary));
  expect(await screen.findByText(/Preview unavailable/u)).toBeVisible();
  expect(api).toHaveBeenCalledTimes(3);
  expect(api).toHaveBeenNthCalledWith(1, "/api/label-evidence", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(query),
  });
  expect(api).toHaveBeenNthCalledWith(
    2,
    "/api/bottle-captures/detail",
    expect.objectContaining({
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ id: ".." }),
    }),
  );
  expect(api).toHaveBeenNthCalledWith(
    3,
    "/api/bottle-capture-image",
    expect.objectContaining({ headers, method: "POST" }),
  );
  const preview = api.mock.calls[2]?.[1]?.body;
  expect(preview instanceof URLSearchParams && preview.toString()).toBe(
    "captureId=..&imageAssetId=.&preview=1",
  );
  expect(screen.getByText("Front reading")).toBeVisible();
  expect(screen.getByText("Confirmed wine")).toBeVisible();
  expect(screen.getByText("Confirmed at import")).toBeVisible();
  expect(screen.getByText("750 mL (default)")).toBeVisible();
  expect(screen.getByText(/only to the first bottle/u)).toHaveTextContent(
    "This was bottle 1 of 2.",
  );
  const localDate = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date("2026-12-01T22:09:00Z"));
  expect(screen.getByText(/This bottle and its current wine/u)).toHaveTextContent(
    localDate.replaceAll(/\s/gu, " "),
  );
  expect(screen.getByText("First only")).toBeVisible();
  expect(screen.getByText("Split note")).toBeVisible();
  expect(screen.getByText("Bottle 1 · This bottle")).toBeVisible();
  expect(screen.getByText("1500 mL")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Open original photo Front.jpg" }));
  const displayed = await screen.findByAltText("Front.jpg");
  expect(displayed).toBeVisible();
  const original = api.mock.calls[3]?.[1]?.body;
  expect(original instanceof URLSearchParams && original.toString()).toBe(
    "captureId=..&imageAssetId=.&original=1",
  );
  await user.click(screen.getByText(summary));
  expect(screen.getByLabelText("Draft")).toHaveValue("Retain me");
  expect(submit).not.toHaveBeenCalled();
  expect(revoke).toHaveBeenCalledWith(displayed.getAttribute("src"));
});

it("shows a reused wine’s reading without claiming the draft wine facts were accepted", async () => {
  const user = userEvent.setup();
  const wine = inventoryItemFixture({ wineVintageId: "wine", siteId: "site-owner" });
  const reuse = {
    ...capture,
    latestRun: { ...run, importResult: { matchResult: { kind: "reuse_wine_vintage" } } },
  };
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ data: { ...wine, id: "wine", bottleCount: 2, inStockBottleCount: 1 } }),
    )
    .mockResolvedValueOnce(
      Response.json({ data: [{ ...link, scope: "wine" }], totalCount: 1, nextPageToken: null }),
    )
    .mockResolvedValueOnce(Response.json({ data: reuse }))
    .mockResolvedValueOnce(new Response("preview"))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", api);
  render(<WineComparison match={wine} getAuthHeaders={getAuthHeaders} />);
  await user.click(screen.getByText("Compare stock and evidence"));
  await user.click(await screen.findByText(summary));
  expect(await screen.findByText(/Existing wine selected/u)).toBeVisible();
  expect(screen.getByText("Front reading")).toBeVisible();
  expect(screen.queryByText("Confirmed wine")).not.toBeInTheDocument();
  expect(screen.getByText("First only")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Open original photo/u }));
  expect(await screen.findByText("Original photo unavailable.")).toBeVisible();
  expect(screen.getByText("Front reading")).toBeVisible();
});

it("lets the reader choose among reassigned and shared captures and pages by capture ID", async () => {
  const user = userEvent.setup();
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        data: [
          { ...link, wineVintageId: "old", scope: "bottle" },
          { ...link, captureId: "shared1", scope: "wine" },
        ],
        totalCount: 3,
        nextPageToken: "more",
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [{ ...link, captureId: "shared2", scope: "wine" }],
        totalCount: 3,
        nextPageToken: null,
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", api);
  render(<LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />);
  await user.click(screen.getByText(summary));
  await user.click(await screen.findByRole("button", { name: "More captures" }));
  expect(await screen.findAllByText(/Shared wine at import/u)).toHaveLength(2);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ ...query, pageToken: "more" }));
  await user.click(screen.getByText(/originally added to a different wine/u));
  expect(await screen.findByText(/Capture unavailable/u)).toBeVisible();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

it("distinguishes empty and denied requests and ignores stale or wrong-site details", async () => {
  const user = userEvent.setup();
  const late = Promise.withResolvers<Response>();
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(page())
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(Response.json({ data: [], totalCount: 0, nextPageToken: null }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(page())
    .mockResolvedValueOnce(Response.json({ data: { ...capture, siteId: "private" } }));
  vi.stubGlobal("fetch", api);
  const { rerender } = render(<LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />);
  await user.click(screen.getByText(summary));
  await screen.findByText("Loading capture…");
  rerender(<LabelEvidence {...query} wineVintageId="new" getAuthHeaders={getAuthHeaders} />);
  expect(await screen.findByText(/No linked label photos/u)).toBeVisible();
  await act(async () => {
    late.resolve(Response.json({ data: capture }));
    await late.promise;
  });
  expect(screen.queryByText("Front reading")).not.toBeInTheDocument();
  rerender(<LabelEvidence {...query} getAuthHeaders={async () => ({})} />);
  expect(await screen.findByText(/Label evidence unavailable/u)).toBeVisible();
  rerender(<LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />);
  expect(await screen.findByText(/Capture unavailable/u)).toBeVisible();
  expect(api).toHaveBeenCalledTimes(6);
  expect(screen.queryByText("Front reading")).not.toBeInTheDocument();
});

it("keeps an inspected capture on a failed continuation and refreshes if the retry overlaps", async () => {
  const user = userEvent.setup();
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ data: [link], totalCount: 2, nextPageToken: "continue" }),
    )
    .mockResolvedValueOnce(Response.json({ data: { ...capture, images: [] } }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: [link], totalCount: 2, nextPageToken: null }))
    .mockResolvedValueOnce(Response.json({ data: [], totalCount: 0, nextPageToken: null }));
  vi.stubGlobal("fetch", api);
  render(<LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />);
  await user.click(screen.getByText(summary));
  await user.click(await screen.findByText(/This bottle and its current wine/u));
  expect(await screen.findByText("Confirmed wine")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "More captures" }));
  const retry = await screen.findByRole("button", { name: "Retry more captures" });
  expect(screen.getByText("Confirmed wine")).toBeVisible();
  await user.click(retry);
  expect(await screen.findByText(/No linked label photos/u)).toBeVisible();
  expect(screen.queryByText("Confirmed wine")).not.toBeInTheDocument();
  expect(api.mock.calls.slice(2).map(([, options]) => options?.body)).toEqual([
    JSON.stringify({ ...query, pageToken: "continue" }),
    JSON.stringify({ ...query, pageToken: "continue" }),
    JSON.stringify(query),
  ]);
});

it("shows unclear readings without printing validation objects or inferring a historical confirmation", async () => {
  const user = userEvent.setup();
  const original = {
    wine: {
      wineryName: "Estate",
      designation: "A",
      displayName: "A",
      baseName: "A",
      vintageStatus: "non_vintage",
    },
    bottle: {},
    validationIssues: [
      { path: "bottle.volumeMl", rawValue: "75 or 150 cL", message: "Enter a volume." },
      ...["designation", "displayName", "baseName"].map((key) => ({
        path: "wine." + key,
        rawValue: '{"designation":"A","displayName":"A","baseName":"A"}',
        message: "Too long.",
      })),
    ],
  };
  const historical = {
    ...capture,
    images: [],
    reviewRevision: 0,
    reviewCandidate: null,
    latestRun: { ...run, importCandidate: original, importResult: { wineVintageId: "wine" } },
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(Response.json({ data: historical })),
  );
  render(<LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />);
  await user.click(screen.getByText(summary));
  expect(await screen.findByText("Recorded at import")).toBeVisible();
  expect(screen.getByText(/75 or 150 cL/u)).toBeVisible();
  expect(screen.getByText("Non-vintage")).toBeVisible();
  expect(
    screen.queryByText(
      /displayName|Too long|Enter a volume|\(optional\)|750 mL|Confirmed at import/u,
    ),
  ).not.toBeInTheDocument();
});

it("drops loaded evidence after permission denial and retries from page one", async () => {
  const user = userEvent.setup();
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [link], totalCount: 2, nextPageToken: "more" }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ data: [], totalCount: 0, nextPageToken: null }));
  vi.stubGlobal("fetch", api);
  render(<LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />);
  await user.click(screen.getByText(summary));
  await user.click(await screen.findByRole("button", { name: "More captures" }));
  const retry = await screen.findByRole("button", { name: "Retry label evidence" });
  expect(screen.queryByText(/This bottle and its current wine/u)).not.toBeInTheDocument();
  await user.click(retry);
  expect(await screen.findByText(/No linked label photos/u)).toBeVisible();
  expect(api.mock.calls[2]?.[1]?.body).toBe(JSON.stringify(query));
});

it("separates the first bottle note recorded on direct import from the original reading", async () => {
  const user = userEvent.setup();
  const data = {
    ...capture,
    intakeNote: "First label",
    reviewRevision: 0,
    reviewCandidate: null,
    latestRun: { ...run, importResult: { ...run.importResult, firstBottleNote: "First label" } },
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(Response.json({ data }))
      .mockResolvedValueOnce(new Response("photo")),
  );
  render(<LabelEvidence {...query} getAuthHeaders={getAuthHeaders} />);
  await user.click(screen.getByText(summary));
  expect(await screen.findByText("First label", { selector: "dd" })).toBeVisible();
  expect(screen.getAllByText("Unclear note")).toHaveLength(1);
});

it("compares a saved review without silently reinstating omitted readings", () => {
  const current = { vintageYear: 2019, vintageStatus: "year", country: null } as const;
  const latestRun = {
    ...run,
    importCandidate: {
      wine: { vintageYear: 2021, alcoholPercent: 14, country: "Chile" },
      validationIssues: [{ path: "wine.alcoholPercent", message: "unclear", rawValue: "14?" }],
    },
  };
  const reviewed = {
    ...capture,
    latestRun,
    reviewCandidate: {
      wine: {
        wineryName: "Estate",
        designation: null,
        vintageStatus: "non_vintage",
        country: "France",
      },
      bottle: {},
    },
  } as const;
  expect(compareCapture(current, reviewed)).toEqual([
    {
      label: "Vintage",
      before: "2019",
      after: "NV",
      patch: { vintageYear: null, vintageStatus: "non_vintage" },
    },
    { label: "Country", before: "Not recorded", after: "France", patch: { country: "France" } },
  ]);
  expect(compareCapture(current, { ...reviewed, reviewCandidate: null })).toEqual([
    {
      label: "Vintage",
      before: "2019",
      after: "2021",
      patch: { vintageYear: 2021, vintageStatus: "year" },
    },
    { label: "Country", before: "Not recorded", after: "Chile", patch: { country: "Chile" } },
  ]);
});
it("reverses a single recorded fact only while its saved value still agrees", () => {
  const change = {
    from: "wine",
    to: "wine",
    id: "change",
    affected: 1,
    comparedCaptureId: null,
    recordedAt: "2026-12-16",
    before: { vintageStatus: "unknown", vintageYear: null, country: null },
    after: { vintageStatus: "year", vintageYear: 2020, country: "France" },
  } as const;
  expect(compareChange({ ...change.after, country: "Chile" }, change)).toEqual([
    {
      label: "Vintage",
      before: "Unknown",
      after: "2020",
      patch: { vintageYear: null, vintageStatus: "unknown" },
    },
    { label: "Country", before: "Not recorded", after: "France", patch: undefined },
  ]);
});

it("withholds irreversible corrections and incomplete year readings", () => {
  const proposed = {
    ...capture,
    reviewCandidate: null,
    latestRun: { ...run, importCandidate: { wine: { country: "Chile", vintageYear: 2020 } } },
  };
  expect(compareCapture({ vintageYear: 1799, country: " France " }, proposed)).toEqual([
    { label: "Vintage", before: "1799", after: "2020", patch: undefined },
    { label: "Country", before: " France ", after: "Chile", patch: undefined },
  ]);
  expect(
    compareCapture(
      { vintageYear: 1998 },
      { ...proposed, latestRun: { ...run, importCandidate: { wine: { vintageStatus: "year" } } } },
    ),
  ).toEqual([]);
});

it("ignores a previous assignment loaded after the review closed", async () => {
  const user = userEvent.setup();
  const late = Promise.withResolvers<Response>();
  const propose = vi.fn<() => void>();
  const item = inventoryItemFixture({ wineVintageId: "current" });
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [], totalCount: 0, nextPageToken: null }))
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            id: "1",
            from: "previous",
            to: "current",
            before: {},
            after: {},
            affected: 1,
            comparedCaptureId: null,
            recordedAt: "2026-12-01",
          },
        ],
        totalCount: 1,
        nextPageToken: null,
      }),
    )
    .mockReturnValueOnce(late.promise);
  vi.stubGlobal("fetch", api);
  const view = render(<WineReview item={item} getAuthHeaders={getAuthHeaders} propose={propose} />);
  await user.click(screen.getByText(summary));
  await screen.findByText(/No linked label photos/u);
  expect(api).toHaveBeenCalledTimes(1);
  await user.click(screen.getByText("Wine changes"));
  await user.click(await screen.findByRole("button", { name: "Review previous wine" }));
  expect(api).toHaveBeenCalledTimes(3);
  view.unmount();
  await act(async () => {
    late.resolve(
      Response.json({ data: { ...item, id: "previous", bottleCount: 1, inStockBottleCount: 1 } }),
    );
    await late.promise;
  });
  expect(propose).not.toHaveBeenCalled();
});

it("allows viewers to retry a match read without offering reassignment", async () => {
  const user = userEvent.setup();
  const api = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [], totalCount: 0, nextPageToken: null }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal("fetch", api);
  render(
    <WineReview
      item={inventoryItemFixture()}
      getAuthHeaders={getAuthHeaders}
      propose={undefined}
    />,
  );
  await user.click(screen.getByText(summary));
  await screen.findByText(/No linked label photos/u);
  await user.click(screen.getByText("Compare similar wines"));
  await user.click(await screen.findByRole("button", { name: "Retry wine matches" }));
  expect(await screen.findByText("No similar wines found.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Review reassignment/u })).not.toBeInTheDocument();
});
