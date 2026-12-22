import { enabledButton } from "./test/enabledButton.ts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { CaptureReviewCandidate } from "../shared/capture-review.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CaptureReview as Review } from "./CaptureReview.tsx";
import {
  captureFixture,
  inventoryItemFixture,
  locationsFixture,
} from "./test/catalogue-fixtures.ts";
import type { CaptureRunResource } from "./inventory-model.ts";

import { DeliveryProvider } from "./Delivery.tsx";
import { CaptureDraftHarness } from "./test/CaptureDraftHarness.tsx";

function CaptureReview(props: Parameters<typeof Review>[0]) {
  return (
    <CaptureDraftHarness>
      <Review {...props} />
    </CaptureDraftHarness>
  );
}

const auth = async () => ({});
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ data: [], totalCount: 0, nextPageToken: null })),
  );
});
afterEach(() => vi.unstubAllGlobals());

const run = {
  id: "run-1",
  status: "needs_review",
  extractionR2Key: null,
  extractionContentType: null,
  extractionSizeBytes: null,
  importCandidate: {
    wine: {
      wineryName: "Rowlee",
      displayName: "Reserve Shiraz",
      vintageYear: 2023,
      alcoholPercent: 13.5,
      grapeVarieties: ["Shiraz", "Cabernet Sauvignon"],
      notes: "Extraction disagreements: two possible vintages",
      labelText: "Front label\nBack label",
    },
    bottle: { volumeMl: 750, lotCode: "L42" },
  },
  matchResult: null,
  importResult: { reviewReasons: ["The photos disagree on the vintage."] },
  errorMessage: null,
  errorDetailR2Key: null,
  errorDetailContentType: null,
  errorDetailSizeBytes: null,
  createdAt: "2026-07-25T00:00:00Z",
  completedAt: null,
} satisfies CaptureRunResource;

describe("capture review", () => {
  it("shows extracted facts and disagreement reasons before import", () => {
    render(
      <CaptureReview
        getAuthHeaders={auth}
        capture={captureFixture({ latestRun: run })}
        canWrite={false}
        disabled={false}
        onImport={async () => ({ ok: true })}
        onSaveReview={async (_id, reviewRevision, reviewCandidate) => ({
          ok: true,
          reviewRevision,
          reviewCandidate,
        })}
      />,
    );

    expect(screen.getByText("The photos disagree on the vintage.")).toBeVisible();
    screen.getByText("Original extracted facts").click();
    expect(screen.getByText("2023")).toBeVisible();
    expect(screen.getByText("13.5")).toBeVisible();
    expect(screen.getByText("Shiraz, Cabernet Sauvignon")).toBeVisible();
    expect(screen.getByText("750")).toBeVisible();
    expect(screen.getByText("L42")).toBeVisible();
    expect(
      screen.getByText("Extraction disagreements: two possible vintages", { selector: "dd" }),
    ).toBeVisible();
  });

  it("names unavailable evidence instead of presenting an empty review", () => {
    render(
      <CaptureReview
        getAuthHeaders={auth}
        capture={captureFixture({ latestRun: null })}
        canWrite={false}
        disabled={false}
        onImport={async () => ({ ok: true })}
        onSaveReview={async (_id, reviewRevision, reviewCandidate) => ({
          ok: true,
          reviewRevision,
          reviewCandidate,
        })}
      />,
    );
    screen.getByText("Original extracted facts").click();
    expect(
      screen.getByText(
        "Extracted facts are unavailable. Enter details manually or retry extraction.",
      ),
    ).toBeVisible();
  });
});

it("preserves unsaved corrections when a newer extraction arrives", async () => {
  const user = userEvent.setup();
  const onImport = vi.fn(async () => ({ ok: true as const }));
  const common = {
    canWrite: true,
    disabled: false,
    onImport,
    onSaveReview: async (
      _id: string,
      reviewRevision: number,
      reviewCandidate: CaptureReviewCandidate,
    ) => ({ ok: true as const, reviewRevision, reviewCandidate }),
  };
  const { rerender } = render(
    <CaptureReview
      getAuthHeaders={auth}
      {...common}
      capture={captureFixture({ latestRun: run })}
    />,
  );
  await user.clear(screen.getByRole("textbox", { name: "Producer / winery" }));
  await user.type(screen.getByRole("textbox", { name: "Producer / winery" }), "Manual producer");
  rerender(
    <CaptureReview
      getAuthHeaders={auth}
      {...common}
      capture={captureFixture({
        latestRun: {
          ...run,
          id: "run-2",
          importCandidate: { wine: { wineryName: "New extraction" }, bottle: {} },
        },
      })}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue("Manual producer");
  expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(onImport).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Discard unsaved corrections" }));
  expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue("New extraction");
  expect(screen.getByText("Review wine and bottle details")).toHaveFocus();
  expect(screen.queryByText("Unsaved corrections.")).not.toBeInTheDocument();
});

it("offers explicit recovery from concurrent corrections without silently discarding edits", async () => {
  const user = userEvent.setup();
  const common = {
    canWrite: true,
    disabled: false,
    onImport: async () => ({ ok: true as const }),
    onSaveReview: async (
      _id: string,
      reviewRevision: number,
      reviewCandidate: CaptureReviewCandidate,
    ) => ({ ok: true as const, reviewRevision, reviewCandidate }),
  };
  const { rerender } = render(
    <CaptureReview
      getAuthHeaders={auth}
      {...common}
      capture={captureFixture({ latestRun: run })}
    />,
  );
  await user.type(screen.getByRole("textbox", { name: "Producer / winery" }), " local edit");
  rerender(
    <CaptureReview
      getAuthHeaders={auth}
      {...common}
      capture={captureFixture({
        latestRun: run,
        reviewRevision: 1,
        reviewCandidate: {
          wine: { wineryName: "Other editor", designation: "", grapeVarieties: ["Shiraz"] },
          bottle: {},
        },
      })}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue(
    "Rowlee local edit",
  );
  await user.click(screen.getByRole("button", { name: "Load latest corrections" }));
  expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue("Other editor");
  expect(screen.queryByRole("button", { name: "Save corrections" })).not.toBeInTheDocument();
});

it("adopts newer extraction after local changes are undone instead of importing unseen facts", async () => {
  const user = userEvent.setup();
  const common = {
    getAuthHeaders: auth,
    canWrite: true,
    disabled: false,
    onImport: async () => ({ ok: true as const }),
    onSaveReview: async (
      _id: string,
      reviewRevision: number,
      reviewCandidate: CaptureReviewCandidate,
    ) => ({ ok: true as const, reviewRevision, reviewCandidate }),
  };
  const { rerender } = render(
    <CaptureReview {...common} capture={captureFixture({ latestRun: run })} />,
  );
  await user.type(screen.getByRole("textbox", { name: "Producer / winery" }), " correction");
  rerender(
    <CaptureReview
      {...common}
      capture={captureFixture({
        latestRun: {
          ...run,
          id: "new-run",
          importCandidate: {
            wine: { wineryName: "New evidence", grapeVarieties: ["Shiraz"] },
            bottle: {},
          },
        },
      })}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue(
    "Rowlee correction",
  );
  await user.clear(screen.getByRole("textbox", { name: "Producer / winery" }));
  await user.type(screen.getByRole("textbox", { name: "Producer / winery" }), "Rowlee");
  expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue("New evidence");
});

it("adopts evidence arriving later for the same run when the draft is clean", () => {
  const common = {
    getAuthHeaders: auth,
    canWrite: true,
    disabled: false,
    onImport: async () => ({ ok: true as const }),
    onSaveReview: async (
      _id: string,
      reviewRevision: number,
      reviewCandidate: CaptureReviewCandidate,
    ) => ({ ok: true as const, reviewRevision, reviewCandidate }),
  };
  const { rerender } = render(
    <CaptureReview
      {...common}
      capture={captureFixture({ latestRun: { ...run, importCandidate: null } })}
    />,
  );
  rerender(<CaptureReview {...common} capture={captureFixture({ latestRun: run })} />);
  expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue("Rowlee");
});

it("preserves literal grape names while saving other capture corrections", async () => {
  const user = userEvent.setup();
  const grapeVarieties = ["Grenache (Garnacha, Alicante)", 'Muscat "Blanc"', "日本の品種"];
  const onSaveReview = vi.fn(
    async (_id: string, reviewRevision: number, reviewCandidate: CaptureReviewCandidate) => ({
      ok: true as const,
      reviewRevision: reviewRevision + 1,
      reviewCandidate,
    }),
  );
  render(
    <CaptureReview
      getAuthHeaders={auth}
      capture={captureFixture({
        reviewRevision: 2,
        reviewCandidate: {
          wine: { wineryName: "Estate", designation: "", grapeVarieties },
          bottle: { volumeMl: 1500 },
        },
      })}
      canWrite
      disabled={false}
      onImport={async () => ({ ok: true })}
      onSaveReview={onSaveReview}
    />,
  );
  await user.click(screen.getByText("Brand, grapes and origin"));
  expect(screen.getByRole("textbox", { name: "Grape variety 1" })).toHaveValue(grapeVarieties[0]);
  await user.type(screen.getByRole("textbox", { name: "Producer / winery" }), " corrected");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(onSaveReview).toHaveBeenCalledOnce();
  expect(onSaveReview.mock.calls[0]?.slice(0, 2)).toEqual(["capture-1", 2]);
  expect(onSaveReview.mock.calls[0]?.[2].wine.grapeVarieties).toEqual(grapeVarieties);
  expect(onSaveReview.mock.calls[0]?.[2].bottle.volumeMl).toBe(1500);
});

function reviewWithIssue(path: string, rawValue: string): CaptureRunResource {
  return {
    ...run,
    importCandidate: {
      wine: { wineryName: "Rowlee", grapeVarieties: ["Shiraz"], vintageStatus: "unknown" },
      bottle: {},
      validationIssues: [{ path, rawValue, message: "Check this value against the photos." }],
    },
  };
}

function reviewActions() {
  return {
    getAuthHeaders: auth,
    canWrite: true,
    disabled: false,
    onImport: vi.fn(async () => ({ ok: true as const })),
    onSaveReview: vi.fn(
      async (_id: string, reviewRevision: number, reviewCandidate: CaptureReviewCandidate) => ({
        ok: true as const,
        reviewRevision: reviewRevision + 1,
        reviewCandidate,
      }),
    ),
  };
}

it("labels an unknown physical size as a default and requires human confirmation even for confident extraction", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({
        quantity: 3,
        latestRun: {
          ...run,
          importCandidate: {
            wine: { wineryName: "Rowlee", grapeVarieties: ["Shiraz"] },
            bottle: {},
            confidence: 1,
          },
        },
      })}
    />,
  );
  expect(screen.getByText(/confirm adding 3 bottles to inventory/u)).toBeVisible();
  expect(screen.getByText(/750 mL by default/u)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Bottle size (ml)" })).toHaveValue("");
  await user.click(screen.getByText("Original extracted facts"));
  expect(screen.queryByText("750", { selector: "dd" })).not.toBeInTheDocument();
  expect(actions.onImport).not.toHaveBeenCalled();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 0,
  });
});

it("keeps invalid raw bottle size visible and blocks unrelated saves and stock confirmation", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun: reviewWithIssue("bottle.volumeMl", "750 mL extra") })}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Bottle size (ml)" })).toHaveValue("750 mL extra");
  expect(screen.queryByText(/750 mL by default/u)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await user.click(screen.getByText("Bottle identifiers and notes"));
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "Check cork");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(
    screen.getByText("Check the photo and re-enter the bottle size in mL.", { selector: "span" }),
  ).toBeVisible();
  expect(actions.onSaveReview).not.toHaveBeenCalled();
  expect(actions.onImport).not.toHaveBeenCalled();
});

it.each(["", "0", "30001", "750.5"])(
  "requires a schema-valid physical size instead of clearing the original invalid value to %j",
  async (volume) => {
    const user = userEvent.setup();
    const actions = reviewActions();
    render(
      <CaptureReview
        {...actions}
        capture={captureFixture({ latestRun: reviewWithIssue("bottle.volumeMl", "750 mL extra") })}
      />,
    );
    await user.clear(screen.getByRole("textbox", { name: "Bottle size (ml)" }));
    if (volume !== "")
      await user.type(screen.getByRole("textbox", { name: "Bottle size (ml)" }), volume);
    await user.click(screen.getByRole("button", { name: "Save corrections" }));
    expect(actions.onSaveReview).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.queryByText(/750 mL by default/u)).not.toBeInTheDocument();
  },
);

it("saves the corrected physical size before explicitly confirming stock with its revision", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun: reviewWithIssue("bottle.volumeMl", "750 mL extra") })}
    />,
  );
  await user.clear(screen.getByRole("textbox", { name: "Bottle size (ml)" }));
  await user.type(screen.getByRole("textbox", { name: "Bottle size (ml)" }), "1500");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview.mock.calls[0]?.[2].bottle.volumeMl).toBe(1500);
  expect(actions.onImport).not.toHaveBeenCalled();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 1,
  });
});

it("does not acknowledge a parsable raw size through an unrelated edit, but accepts deliberate re-entry", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun: reviewWithIssue("bottle.volumeMl", "750") })}
    />,
  );
  await user.click(screen.getByText("Bottle identifiers and notes"));
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "Check cork");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Bottle size (ml)" })).toHaveValue("750");
  await user.clear(screen.getByRole("textbox", { name: "Bottle size (ml)" }));
  await user.type(screen.getByRole("textbox", { name: "Bottle size (ml)" }), "750");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview.mock.calls[0]?.[2].bottle.volumeMl).toBe(750);
});

it.each([
  { path: "wine.alcoholPercent", rawValue: "about 14%", blocked: false },
  { path: "bottle.volumeMl", rawValue: "750 mL extra", blocked: true },
])(
  "keeps an existing wine's facts while protecting physical issues at $path",
  async ({ path, rawValue, blocked }) => {
    const user = userEvent.setup();
    const actions = reviewActions();
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        data: [
          {
            ...inventoryItemFixture({ wineVintageId: "existing", wineryName: "Rowlee" }),
            matchedFields: ["wineryName", "grapeVarieties"],
          },
        ],
      }),
    );
    render(
      <CaptureReview
        {...actions}
        capture={captureFixture({
          latestRun: {
            ...reviewWithIssue(path, rawValue),
            matchResult: { wineVintageCandidates: [{ id: "existing", label: "Existing Rowlee" }] },
          },
        })}
      />,
    );
    const add = await screen.findByRole("button", { name: /Use this wine: .*existing/u });
    if (blocked) {
      expect(add).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("button", { name: "Choose an existing wine" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      expect(actions.onImport).not.toHaveBeenCalled();
    } else {
      expect(add).not.toHaveAttribute("aria-disabled", "true");
      expect(add).toBeEnabled();
      expect(actions.onImport).not.toHaveBeenCalled();
      await user.click(add);
      expect(actions.onImport).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Add bottles to selected wine" }));
      expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", "existing", {
        expectedWine: expect.objectContaining({
          wineVintageId: "existing",
          appellation: "Orange GI",
        }) as unknown,
        expectedReviewRevision: 0,
      });
    }
  },
);

it("drops a selected match on edit and reconfirms the wine against the saved revision", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  const lookup = Promise.withResolvers<boolean>();
  vi.mocked(fetch).mockImplementation(async (_input, options) => {
    if (actions.onSaveReview.mock.calls.length > 0) await lookup.promise;
    const corrected =
      typeof options?.body === "string" && options.body.includes('"wineryName":"Other"');
    return Response.json({
      data: [
        {
          ...inventoryItemFixture({
            wineVintageId: corrected ? "corrected" : "original",
            wineryName: corrected ? "Other" : "Rowlee",
            grapeVarieties: run.importCandidate.wine.grapeVarieties,
          }),
          matchedFields: ["wineryName", "grapeVarieties", "vintage"],
        },
      ],
    });
  });
  render(<CaptureReview {...actions} capture={captureFixture({ latestRun: run })} />);
  await user.click(await screen.findByRole("button", { name: /Use this wine: .*original/u }));
  const winery = screen.getByRole("textbox", { name: "Producer / winery" });
  await user.clear(winery);
  expect(
    screen.queryByRole("button", { name: "Add bottles to selected wine" }),
  ).not.toBeInTheDocument();
  await user.type(winery, "Other");
  expect(
    await screen.findByRole("button", { name: /Use this wine: .*corrected/u }),
  ).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await user.click(screen.getByRole("button", { name: "Add bottles as new wine" }));
  expect(actions.onImport).not.toHaveBeenCalled();
  lookup.resolve(true);
  await user.click(await screen.findByRole("button", { name: /Use this wine: .*corrected/u }));
  expect(actions.onImport).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Add bottles to selected wine" }));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", "corrected", {
    expectedWine: expect.objectContaining({
      wineVintageId: "corrected",
      appellation: "Orange GI",
    }) as unknown,
    expectedReviewRevision: 1,
  });
});

it("keeps search and separate creation available when a comparison fails", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
  render(<CaptureReview {...actions} capture={captureFixture({ latestRun: run })} />);
  expect(await screen.findByText(/Couldn’t check for similar wines/u)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Choose an existing wine" }));
  expect(screen.getByRole("combobox", { name: "Existing wine in this site" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel wine selection" }));
  expect(actions.onImport).not.toHaveBeenCalled();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 0,
  });
});

it("requires deliberate clearing of invalid ABV and retains the unknown value after refresh", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  const latestRun = reviewWithIssue("wine.alcoholPercent", "about 14%");
  const { rerender } = render(
    <CaptureReview {...actions} capture={captureFixture({ latestRun })} />,
  );
  expect(screen.getByRole("textbox", { name: "Alcohol (%)" })).toHaveValue("about 14%");
  await user.click(screen.getByText("Wine notes, drinking window and sources"));
  await user.type(
    screen.getByRole("textbox", { name: "Wine notes and extraction disagreements" }),
    "Back label unclear",
  );
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview).not.toHaveBeenCalled();
  await user.clear(screen.getByRole("textbox", { name: "Alcohol (%)" }));
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  const saved = actions.onSaveReview.mock.calls[0]?.[2];
  expect(saved?.wine.alcoholPercent).toBeNull();
  expect(screen.getByRole("textbox", { name: "Alcohol (%)" })).toHaveValue("");
  rerender(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun, reviewCandidate: saved ?? null, reviewRevision: 1 })}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Alcohol (%)" })).toHaveValue("");
  await user.click(screen.getByText("Original extracted facts"));
  expect(
    within(screen.getByRole("list", { name: "Original extraction issues" })).getByText(
      /about 14%/u,
    ),
  ).toBeVisible();
});

it("requires an invalid vintage to be corrected or explicitly acknowledged as unknown", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun: reviewWithIssue("wine.vintageYear", "202?") })}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Vintage year" })).toHaveValue("202?");
  expect(screen.getByRole("textbox", { name: "Vintage year" })).toBeEnabled();
  await user.click(screen.getByRole("combobox", { name: "Vintage status" }));
  await user.click(screen.getByRole("option", { name: "Unknown" }));
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview.mock.calls[0]?.[2].wine).toMatchObject({
    vintageStatus: "unknown",
    vintageYear: null,
  });
  expect(screen.getByRole("textbox", { name: "Vintage year" })).toHaveValue("");
});

it("opens a saved non-vintage correction without asking the reviewer to resolve the original year again", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  const latestRun = reviewWithIssue("wine.vintageYear", "202?");
  const capture = captureFixture({
    latestRun,
    reviewRevision: 1,
    reviewCandidate: {
      wine: { wineryName: "Maker", designation: "Reserve", vintageStatus: "non_vintage" },
      bottle: { volumeMl: 750 },
    },
  });
  render(<CaptureReview {...actions} capture={capture} />);
  expect(screen.getByRole("textbox", { name: "Vintage year" })).toHaveValue("");
  expect(actions.onImport).not.toHaveBeenCalled();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 1,
  });
  expect(actions.onSaveReview).not.toHaveBeenCalled();
});

it("corrects copied label names together and keeps independently supplied names editable", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  const title = "X".repeat(181);
  const wine = {
    wineryName: "Maker",
    designation: title,
    baseName: title,
    displayName: "Estate selection",
  };
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun: { ...run, importCandidate: { wine, bottle: {} } } })}
    />,
  );
  expect(screen.queryByRole("textbox", { name: "Base name" })).toBeNull();
  const name = screen.getByRole("textbox", { name: /Wine name \/ designation/u });
  await user.clear(name);
  await user.type(name, "Reserve");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview.mock.calls[0]?.[2].wine).toMatchObject({
    designation: "Reserve",
    baseName: "Reserve",
    displayName: "Estate selection",
  });
  expect(screen.getByRole("textbox", { name: "Display name" })).toHaveValue("Estate selection");
});

it("shows the latest conflicting reading alongside the saved value used for confirmation", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({
        latestRun: run,
        reviewRevision: 3,
        reviewCandidate: {
          wine: { wineryName: "Rowlee", designation: "Reserve", vintageYear: 2022 },
          bottle: { volumeMl: 1500 },
        },
      })}
    />,
  );
  const differences = screen.getByRole("list", { name: /Differences from the latest extraction/u });
  expect(differences).toHaveTextContent(/Bottle size \(ml\).*1500.*750/u);
  expect(differences).toHaveTextContent(/Vintage year.*2022.*2023/u);
  expect(screen.getByRole("textbox", { name: "Bottle size (ml)" })).toHaveValue("1500");
  expect(actions.onImport).not.toHaveBeenCalled();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 3,
  });
});

it("can save an unchanged draft after a failed retry before confirming", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({
        status: "failed",
        reviewRevision: 2,
        latestRun: null,
        reviewCandidate: {
          wine: { wineryName: "Maker", designation: "Reserve" },
          bottle: { volumeMl: 1500 },
        },
      })}
    />,
  );
  expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview).toHaveBeenCalledTimes(1);
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 3,
  });
});

it("distinguishes grape names containing commas when a later reading splits them", () => {
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({
        reviewRevision: 2,
        latestRun: {
          ...run,
          importCandidate: { wine: { grapeVarieties: ["A", "B"] }, bottle: {} },
        },
        reviewCandidate: {
          wine: { wineryName: "Maker", designation: "Reserve", grapeVarieties: ["A, B"] },
          bottle: {},
        },
      })}
    />,
  );
  expect(
    screen.getByRole("list", { name: "Differences from the latest extraction" }),
  ).toHaveTextContent('saved ["A, B"], latest reading ["A","B"]');
});

it("keeps the destination and identity in view and loads existing wine choices only on demand", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun: run, quantity: 2, positionHint: "Top" })}
    />,
  );
  expect(screen.getByText("Home cellar / Left rack / Top")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Bottle size (ml)" })).toBeVisible();
  expect(screen.getByLabelText("Country")).not.toBeVisible();
  expect(screen.getByText(/Lot code · L42/u)).toBeVisible();
  expect(await screen.findByText("No similar wines found.")).toBeVisible();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "/api/wines/matches",
    expect.objectContaining({ method: "POST" }),
  );
  await user.click(screen.getByText("Choose an existing wine"));
  expect(await screen.findByRole("combobox", { name: "Existing wine in this site" })).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith(
    expect.stringMatching(/^\/api\/wines\?/u),
    expect.anything(),
  );
  expect(actions.onImport).not.toHaveBeenCalled();
});

it("reveals conflicting secondary facts before save, then keeps them editable while correcting", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  const wine = { ...run.importCandidate.wine, drinkFromYear: 2030, drinkToYear: 2028 };
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({ latestRun: { ...run, importCandidate: { wine, bottle: {} } } })}
    />,
  );
  const end = screen.getByRole("textbox", { name: "Drink to" });
  expect(end).toBeVisible();
  expect(end).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByText(/Drink window must end/u, { selector: "span" })).toBeVisible();
  await user.clear(end);
  expect(end).toBeVisible();
  await user.type(end, "2035");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview.mock.calls[0]?.[2].wine.drinkToYear).toBe(2035);
  expect(actions.onImport).not.toHaveBeenCalled();
});

it("accepts manual entry units and rejects ambiguous numeric notation in corrections", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(<CaptureReview {...actions} capture={captureFixture({ latestRun: run })} />);
  const size = screen.getByRole("textbox", { name: "Bottle size (ml)" });
  await user.clear(size);
  await user.type(size, "15e2");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview).not.toHaveBeenCalled();
  await user.clear(size);
  await user.type(size, "1500 ml");
  const alcohol = screen.getByRole("textbox", { name: "Alcohol (%)" });
  await user.clear(alcohol);
  await user.type(alcohol, "14.5%");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview.mock.calls[0]?.[2]).toMatchObject({
    wine: { alcoholPercent: 14.5 },
    bottle: { volumeMl: 1500 },
  });
  expect(actions.onImport).not.toHaveBeenCalled();
});

it("does not present a stale size as saved after acknowledging a newer correction", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  render(
    <CaptureReview
      {...actions}
      capture={captureFixture({
        latestRun: run,
        reviewRevision: 1,
        reviewCandidate: {
          wine: { wineryName: "Maker", designation: "Reserve" },
          bottle: { volumeMl: 1500 },
        },
      })}
    />,
  );
  expect(screen.getByText(/saved 1500/u)).toBeVisible();
  const size = screen.getByRole("textbox", { name: "Bottle size (ml)" });
  await user.clear(size);
  await user.type(size, "375");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onSaveReview.mock.calls[0]?.[2].bottle.volumeMl).toBe(375);
  expect(screen.queryByText(/saved 1500/u)).toBeNull();
  expect(size).toHaveValue("375");
  expect(actions.onImport).not.toHaveBeenCalled();
});

it("corrects the photo quantity and keeps its split across a separate review save", async () => {
  const user = userEvent.setup();
  const actions = reviewActions();
  const deliveryId = crypto.randomUUID();
  render(
    <CaptureReview
      {...actions}
      locations={locationsFixture}
      capture={captureFixture({ latestRun: run, deliveryId, supplier: "Estate" })}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity to add" }), {
    target: { value: "3" },
  });
  await user.click(screen.getByRole("button", { name: "Split quantity" }));
  const split = within(screen.getByRole("region", { name: "Split 1" }));
  const count = split.getByRole("textbox", { name: "Split quantity" });
  fireEvent.change(count, { target: { value: "3" } });
  expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  fireEvent.change(count, { target: { value: "1" } });
  await user.click(split.getByRole("combobox", { name: "Destination" }));
  await user.click(await screen.findByRole("option", { name: "No specific location" }));
  await user.click(split.getByRole("checkbox", { name: "Needs putting away" }));
  await user.click(split.getByRole("checkbox", { name: "Reserve" }));
  await user.click(screen.getByText("Bottle identifiers and notes"));
  fireEvent.change(screen.getByLabelText("Bottle notes", { selector: "textarea" }), {
    target: { value: "First only" },
  });
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(actions.onImport).not.toHaveBeenCalled();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 1,
    quantity: 3,
    allocation: {
      supplier: "Estate",
      deliveryId,
      splits: [
        { quantity: 2, storageLocationId: "location-left" },
        { quantity: 1, storageLocationId: null, needsPutAway: true, reservedFor: "Reserved" },
      ],
    },
  });
});

it("releases the local allocation after another reviewer imports the capture", async () => {
  const actions = reviewActions();
  const capture = captureFixture({ latestRun: run });
  const tab = render(<CaptureReview {...actions} locations={locationsFixture} capture={capture} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Quantity to add" }), {
    target: { value: "6" },
  });
  tab.rerender(
    <CaptureReview
      {...actions}
      disabled
      locations={locationsFixture}
      capture={{ ...capture, status: "imported" }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Reset allocation" }));
  expect(screen.queryByRole("button", { name: "Reset allocation" })).toBeNull();
  expect(actions.onImport).not.toHaveBeenCalled();
});

it("remembers the review's corrected destination for the matching delivery only", async () => {
  const deliveryId = crypto.randomUUID();
  const key = "booze:delivery:v1:confirmed";
  sessionStorage.setItem(key, JSON.stringify({ deliveryId, supplier: "House", acquiredAt: "" }));
  try {
    const user = userEvent.setup();
    const actions = reviewActions();
    render(
      <DeliveryProvider scope="confirmed">
        <CaptureReview
          {...actions}
          locations={locationsFixture}
          capture={captureFixture({ latestRun: run, deliveryId, supplier: "House" })}
        />
      </DeliveryProvider>,
    );
    await user.click(screen.getByRole("combobox", { name: "Destination" }));
    await user.click(await screen.findByRole("option", { name: /Top shelf/u }));
    await user.click(await enabledButton("Add bottles as new wine"));
    expect(JSON.parse(sessionStorage.getItem(key) ?? "null")).toMatchObject({
      deliveryId,
      destination: { siteId: "site-owner", storageLocationId: "location-top" },
    });
  } finally {
    sessionStorage.removeItem(key);
  }
});

it.each([true, false])(
  "offers direct confirmation only for the chosen wine with a single matching vintage (%s)",
  async (agrees) => {
    const actions = reviewActions();
    const user = userEvent.setup();
    const match = {
      ...inventoryItemFixture({
        wineryName: "Rowlee",
        wineVintageId: "selected",
        grapeVarieties: run.importCandidate.wine.grapeVarieties,
      }),
      matchedFields: agrees
        ? ["wineryName", "grapeVarieties", "vintage"]
        : ["wineryName", "grapeVarieties"],
    };
    vi.mocked(fetch).mockImplementation(async () => Response.json({ data: [match] }));
    render(
      <CaptureReview
        {...actions}
        capture={captureFixture({ suggestedWineVintageId: "selected", latestRun: run })}
      />,
    );
    await screen.findByRole("region", { name: "Possible matches" });
    expect(actions.onImport).not.toHaveBeenCalled();
    if (agrees)
      await user.click(screen.getByRole("button", { name: /Add to 2023 Pinnacle Series Shiraz/u }));
    else {
      expect(screen.queryByRole("button", { name: /Add to 2023/u })).toBeNull();
      await user.click(screen.getByRole("button", { name: /Use this wine:/u }));
      expect(actions.onImport).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Add bottles to selected wine" }));
    }
    expect(actions.onImport).toHaveBeenCalledExactlyOnceWith("capture-1", "selected", {
      expectedWine: expect.objectContaining({ wineVintageId: "selected" }) as unknown,
      expectedReviewRevision: 0,
    });
  },
);
