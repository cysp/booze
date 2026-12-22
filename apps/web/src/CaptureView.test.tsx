// oxlint-disable import/max-dependencies -- Capture behavior tests exercise summaries, canonical detail, actions, files, and accessibility.
import { enabledButton } from "./test/enabledButton.ts";
import { captureSummarySchema } from "../shared/capture-read-resources.ts";
import type { WineMatch } from "../shared/wine-matches.ts";
import type { WineOption } from "../shared/wine-options.ts";
import { useState, type ReactElement } from "react";
import axe from "axe-core";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CaptureImportAction, CaptureReviewSaveAction } from "../shared/capture-import.ts";
import { CaptureDraftHarness } from "./test/CaptureDraftHarness.tsx";
import { CaptureArea, type CaptureSubmitResult } from "./CaptureView.tsx";
import {
  captureFixture,
  inventoryItemFixture,
  capturesFixture,
  locationsFixture,
  sitesFixture,
} from "./test/catalogue-fixtures.ts";
import type { CaptureFormState, CaptureResource, CaptureRunResource } from "./inventory-model.ts";

const auth = async () => ({});
const captureForm = {
  location: "",
  position: "",
  quantity: "1",
  site: "Home cellar",
  siteId: "site-owner",
  storageLocationId: "",
} satisfies CaptureFormState;

const resolvedReview: CaptureReviewSaveAction = async (_id, revision, candidate) => ({
  ok: true,
  reviewRevision: revision + 1,
  reviewCandidate: candidate,
});

const resolvedImport: CaptureImportAction = async () => ({ ok: true });

async function resolvedTrue(): Promise<boolean> {
  return true;
}

async function resolvedCapture(): Promise<CaptureSubmitResult> {
  return { kind: "submitted", message: "Capture submitted." };
}

const detailFixtures = new Map<string, CaptureResource>();

async function openReview(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Review capture" }));
  await user.click(await screen.findByText("Bottle identifiers and notes"));
}

function captureElement({
  writableSiteIds = new Set(["site-owner", "site-editor"]),
  actor = "alice",
  hidden = false,
  linkedCapture,
  captures = capturesFixture,
  isLoading = false,
  wines = [],
  matches = [],
  onDelete = resolvedTrue,
  onImport = resolvedImport,
  onSaveReview = resolvedReview,
  onRetry = resolvedTrue,
  onSubmit = resolvedCapture,
  onCancelAddition,
}: {
  readonly writableSiteIds?: ReadonlySet<string>;
  readonly actor?: string;
  readonly hidden?: boolean;
  readonly linkedCapture?: { id: string; revision: number };
  readonly captures?: readonly CaptureResource[];
  readonly isLoading?: boolean;
  readonly wines?: readonly WineOption[];
  readonly matches?: readonly WineMatch[];
  readonly onDelete?: (captureId: string) => Promise<boolean>;
  readonly onImport?: CaptureImportAction;
  readonly onSaveReview?: CaptureReviewSaveAction;
  readonly onRetry?: (captureId: string) => Promise<boolean>;
  readonly onSubmit?: (
    form: CaptureFormState,
    files: readonly File[],
  ) => Promise<CaptureSubmitResult>;
  readonly onCancelAddition?: (siteId: string) => void;
} = {}) {
  for (const capture of captures) detailFixtures.set(capture.id, capture);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (url.pathname === "/api/wines/matches") return Response.json({ data: matches });
      if (url.pathname === "/api/wines")
        return Response.json({ data: wines, totalCount: wines.length, nextPageToken: null });
      const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      return new Response(JSON.stringify({ data: detailFixtures.get(id) }), {
        status: detailFixtures.has(id) ? 200 : 404,
      });
    }),
  );
  const area = (
    <CaptureArea
      onShowAll={vi.fn<() => void>()}
      {...(linkedCapture ? { linkedCapture } : {})}
      isLoading={isLoading}
      getAuthHeaders={auth}
      captures={captures.map((capture) =>
        captureSummarySchema.parse({
          ...capture,
          imageCount: capture.images.length,
          previewImage: capture.images[0] ?? null,
        }),
      )}
      counts={{
        actionable: captures.filter((capture) =>
          ["failed", "needs_review", "upload_failed"].includes(capture.status),
        ).length,
        processing: captures.filter((capture) =>
          ["uploading", "queued", "extracting", "importing"].includes(capture.status),
        ).length,
        imported: captures.filter((capture) => capture.status === "imported").length,
      }}
      totalCount={captures.length}
      hasMore={false}
      form={captureForm}
      isSaving={false}
      locations={locationsFixture}
      sites={sitesFixture}
      writableSiteIds={writableSiteIds}
      onDelete={onDelete}
      onOpenBottle={vi.fn<() => void>()}
      onImport={onImport}
      onSaveReview={onSaveReview}
      onRetry={onRetry}
      onSubmit={onSubmit}
      {...(onCancelAddition === undefined ? {} : { onCancelAddition })}
      setForm={vi.fn<(nextForm: CaptureFormState) => void>()}
    />
  );
  return (
    <CaptureDraftHarness key={actor} writableSiteIds={writableSiteIds}>
      {hidden ? <div /> : area}
    </CaptureDraftHarness>
  );
}

function renderCapture(options: Parameters<typeof captureElement>[0] = {}) {
  return render(captureElement(options));
}

const incompleteRun = {
  id: "run-rikard",
  status: "needs_review",
  extractionR2Key: null,
  extractionContentType: null,
  extractionSizeBytes: null,
  importCandidate: {
    wine: {
      wineryName: "RIKARD Wines",
      designation: "",
      displayName: "",
      vintageYear: 2022,
      grapeVarieties: ["Shiraz"],
    },
    bottle: { volumeMl: 750 },
    rawSuggestion: {},
  },
  matchResult: { wineVintageCandidates: [{ id: "existing", label: "Existing Shiraz" }] },
  importResult: null,
  errorMessage: null,
  errorDetailR2Key: null,
  errorDetailContentType: null,
  errorDetailSizeBytes: null,
  createdAt: "2026-09-22T00:00:00Z",
  completedAt: null,
} satisfies CaptureRunResource;

it("shows actionable import errors on the affected capture", async () => {
  const user = userEvent.setup();
  const message =
    "Capture processing changed before import. Refresh the capture before trying again.";
  const onImport = vi.fn<CaptureImportAction>(async () => ({ ok: false, message }));
  renderCapture({ captures: [captureFixture({ latestRun: incompleteRun })], onImport });
  await openReview(user);
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 0,
  });
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.getByRole("group", { name: "Confirm stock" })).toHaveFocus();
});

it("passes an existing wine selection through the import action", async () => {
  const user = userEvent.setup();
  const onImport = vi.fn<CaptureImportAction>(resolvedImport);
  renderCapture({
    captures: [captureFixture({ latestRun: incompleteRun })],
    onImport,
    matches: [
      {
        ...inventoryItemFixture({
          wineVintageId: "current-wine",
          wineryName: "RIKARD Wines",
          vintageYear: 2022,
          vintageLabel: "2022",
          displayName: "RIKARD Shiraz",
        }),
        matchedFields: ["wineryName", "grapeVarieties", "vintage"],
      },
    ],
  });
  await openReview(user);
  await user.click(screen.getByText("Original extracted facts"));
  expect(screen.getByRole("list", { name: "Original wine suggestions" })).toHaveTextContent(
    "Existing Shiraz",
  );
  expect(screen.queryByRole("button", { name: /Existing Shiraz/u })).not.toBeInTheDocument();
  await user.click(
    await screen.findByRole("button", { name: /Use this wine: 2022 RIKARD Shiraz, current-wine/u }),
  );
  expect(onImport).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Add bottles to selected wine" }));
  expect(onImport).toHaveBeenCalledExactlyOnceWith("capture-1", "current-wine", {
    expectedWine: expect.objectContaining({
      wineVintageId: "current-wine",
      appellation: "Orange GI",
    }) as unknown,
    expectedReviewRevision: 0,
  });
});

it("retries an unconfirmed queued start and offers cancellation while review is unavailable", async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn(async () => true);
  const onImport = vi.fn<CaptureImportAction>(resolvedImport);
  renderCapture({
    captures: [
      captureFixture({ status: "queued", errorMessage: "Workflow start could not be confirmed." }),
    ],
    onRetry,
    onImport,
  });
  expect(screen.getByText(/Capture is saved and queued/u)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Review capture" })).not.toBeInTheDocument();
  await user.click(screen.getByText("Manage capture"));
  expect(screen.getByRole("button", { name: "Delete capture" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledExactlyOnceWith("capture-1");
  expect(onImport).not.toHaveBeenCalled();
});

it("offers deletion for a queued capture with a blank stored error and hides Retry", async () => {
  const user = userEvent.setup();
  renderCapture({ captures: [captureFixture({ status: "queued", errorMessage: " " })] });
  await user.click(screen.getByText("Manage capture"));
  expect(screen.getByRole("button", { name: "Delete capture" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
});

it("stops announcing a detail load when the card is closed before it finishes", async () => {
  const user = userEvent.setup();
  const capture = captureFixture();
  renderCapture({ captures: [capture] });
  const pending = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(pending.promise);
  await user.click(screen.getByRole("button", { name: "Review capture" }));
  expect(await screen.findByText("Loading capture details…")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Close details" }));
  pending.resolve(Response.json({ data: capture }));
  expect(screen.queryByText("Loading capture details…")).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Bottle notes" })).not.toBeInTheDocument();
});

it("uses the refreshed summary for actions after closing the capture details", async () => {
  const user = userEvent.setup();
  const capture = captureFixture();
  const { rerender } = renderCapture({ captures: [capture] });
  await openReview(user);
  await user.click(screen.getByRole("button", { name: "Close details" }));
  rerender(captureElement({ captures: [{ ...capture, status: "extracting" }] }));
  expect(screen.getByRole("button", { name: "View capture details" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
});

it.each(["extracting", "imported"] as const)(
  "uses a newer %s summary while a dirty review's detail refresh stalls and fails",
  async (status) => {
    const user = userEvent.setup();
    const capture = captureFixture();
    const { rerender } = renderCapture({ captures: [capture] });
    await openReview(user);
    const notes = screen.getByRole("textbox", { name: "Bottle notes" });
    await user.type(notes, "Keep this draft");
    const updated = captureElement({ captures: [{ ...capture, status }] });
    const pending = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(pending.promise);
    rerender(updated);
    expect(notes).toHaveValue("Keep this draft");
    expect(notes).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    if (status === "extracting")
      expect(screen.queryByRole("button", { name: "Delete capture" })).not.toBeInTheDocument();
    pending.resolve(new Response(null, { status: 503 }));
    expect(await screen.findByRole("button", { name: "Retry capture details" })).toBeVisible();
    expect(notes).toHaveAttribute("readonly");
    expect(notes).toHaveValue("Keep this draft");
  },
);

function photo(name: string): File {
  return new File([name], name, { lastModified: 1, type: "image/jpeg" });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  detailFixtures.clear();
});

describe("CaptureArea photo picker", () => {
  it("opens the submitted capture even when another review is listed first", async () => {
    const user = userEvent.setup();
    renderCapture({
      captures: [captureFixture({ id: "other" }), captureFixture({ id: "latest" })],
      onSubmit: async () => ({
        kind: "submitted",
        captureId: "latest",
        message: "Ready for review",
      }),
    });
    await user.upload(screen.getByLabelText(/Bottle photos/u), photo("front.jpg"));
    await user.click(screen.getByRole("button", { name: "Send photos for review" }));
    await user.click(await screen.findByRole("button", { name: "Review latest photos" }));
    expect(document.activeElement).toHaveAttribute("data-capture-id", "latest");
    expect(
      (await screen.findByRole("textbox", { name: "Producer / winery" })).closest(
        "[data-capture-id]",
      ),
    ).toHaveAttribute("data-capture-id", "latest");
    expect(screen.queryByText("Ready for review")).not.toBeInTheDocument();
  });
  it("opens retained original photos for checking label evidence", async () => {
    const user = userEvent.setup();
    renderCapture({
      captures: [
        captureFixture({
          images: [
            {
              imageAssetId: "image-1",
              originalFilename: "front.jpg",
              sortOrder: 0,
              contentType: "image/jpeg",
              sizeBytes: 1024,
              imageUrl: "/api/bottle-captures/capture-1/images/image-1",
            },
          ],
        }),
      ],
    });
    await openReview(user);
    expect(screen.getByRole("link", { name: "Open original photo front.jpg" })).toHaveAttribute(
      "href",
      "/api/bottle-captures/capture-1/images/image-1?original=1",
    );
  });

  it("accumulates sequential selections and gives explicit cap feedback", async () => {
    const user = userEvent.setup();
    renderCapture();
    const input = screen.getByLabelText(/Bottle photos/u);

    await user.upload(input, photo("front.jpg"));
    await user.upload(input, photo("back.jpg"));
    const description = screen.getByText((_content, element) => {
      return element?.id === "capture-bottle-photos-description";
    });
    expect(description).toHaveTextContent("2 of 4 selected.");

    await user.upload(input, [photo("side.jpg"), photo("detail.jpg"), photo("extra.jpg")]);
    expect(description).toHaveTextContent("4 of 4 selected.");
    expect(
      screen.getByText("Only 4 photos can be attached. 1 extra file was not added."),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Only 4 photos can be attached. 1 extra file was not added.",
    );
    expect(screen.getByRole("button", { name: "Add photos" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("silently ignores a duplicate without claiming a cap rejection", async () => {
    const user = userEvent.setup();
    renderCapture();
    const input = screen.getByLabelText(/Bottle photos/u);

    await user.upload(input, photo("front.jpg"));
    await user.upload(input, photo("front.jpg"));

    expect(screen.getByText(/1 of 4 selected/u)).toBeInTheDocument();
    expect(screen.queryByText(/extra file/u)).not.toBeInTheDocument();
  });

  it("removes a selected photo and releases its preview URL", async () => {
    const user = userEvent.setup();
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL");
    renderCapture();
    const input = screen.getByLabelText(/Bottle photos/u);

    await user.upload(input, [photo("front.jpg"), photo("back.jpg")]);
    await user.click(
      screen.getByRole("button", {
        name: "Remove front.jpg — Preview of front.jpg",
      }),
    );

    expect(screen.queryByText("front.jpg")).not.toBeInTheDocument();
    expect(screen.getAllByText("back.jpg")).not.toHaveLength(0);
    expect(screen.getByText(/1 of 4 selected/u)).toBeInTheDocument();
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1);
  });

  it("releases every remaining preview URL when capture unmounts", async () => {
    const user = userEvent.setup();
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL");
    const { unmount } = renderCapture();

    await user.upload(screen.getByLabelText(/Bottle photos/u), [
      photo("front.jpg"),
      photo("back.jpg"),
    ]);
    revokeObjectUrl.mockClear();
    unmount();

    expect(revokeObjectUrl).toHaveBeenCalledTimes(2);
  });

  it("has no automated accessibility violations", async () => {
    const { container } = renderCapture();
    const result = await axe.run(container, {
      rules: { "color-contrast": { enabled: false } },
    });

    expect(result.violations).toEqual([]);
  });

  it("confirms deletion, blocks repeat activation, and keeps local failure feedback", async () => {
    const user = userEvent.setup();
    let resolveDelete: ((deleted: boolean) => void) | undefined;
    const onDelete = vi.fn(
      async () =>
        new Promise<boolean>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    renderCapture({ onDelete });

    const manage = screen.getAllByText("Manage capture").at(-1);
    if (!manage) throw new Error("Expected capture management");
    await user.click(manage);
    const deleteTriggers = screen.getAllByRole("button", { name: "Delete capture" });
    const deleteTrigger = deleteTriggers.at(-1);
    if (deleteTrigger === undefined) {
      throw new Error("Expected a deletable capture fixture.");
    }
    await user.click(deleteTrigger);
    expect(onDelete).not.toHaveBeenCalled();

    const dialog = screen.getByRole("alertdialog", { name: "Delete this capture?" });
    const deleteAction = within(dialog).getByRole("button", { name: "Delete capture" });
    await user.click(deleteAction);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(deleteAction).toHaveAttribute("aria-busy", "true");
    expect(deleteAction).toHaveAttribute("aria-disabled", "true");
    await user.click(deleteAction);
    await user.keyboard("{Enter} ");
    expect(onDelete).toHaveBeenCalledTimes(1);

    resolveDelete?.(false);
    expect(await screen.findByText("Delete failed. Try again.")).toBeVisible();
    expect(dialog).toBeVisible();
    await waitFor(() => {
      expect(deleteAction).not.toHaveAttribute("aria-busy", "true");
      expect(deleteAction).not.toHaveAttribute("aria-disabled", "true");
    });
  });
});

function QuantityCaptureHarness({
  onSubmit,
}: {
  readonly onSubmit: (
    form: CaptureFormState,
    files: readonly File[],
  ) => Promise<CaptureSubmitResult>;
}): ReactElement {
  const [form, setForm] = useState<CaptureFormState>(captureForm);
  return (
    <CaptureArea
      onShowAll={vi.fn<() => void>()}
      getAuthHeaders={auth}
      captures={[]}
      counts={{ actionable: 0, processing: 0, imported: 0 }}
      totalCount={0}
      hasMore={false}
      form={form}
      setForm={setForm}
      isSaving={false}
      locations={locationsFixture}
      sites={sitesFixture}
      writableSiteIds={new Set(["site-owner"])}
      onDelete={resolvedTrue}
      onOpenBottle={vi.fn<() => void>()}
      onImport={resolvedImport}
      onSaveReview={resolvedReview}
      onRetry={resolvedTrue}
      onSubmit={onSubmit}
    />
  );
}

it("preserves invalid capture quantity drafts and submits corrected full-width digits", async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn(resolvedCapture);
  render(
    <CaptureDraftHarness>
      <QuantityCaptureHarness onSubmit={onSubmit} />
    </CaptureDraftHarness>,
  );
  await user.upload(screen.getByLabelText(/Bottle photos/u), photo("label.jpg"));
  const input = screen.getByRole("textbox", { name: /quantity/iu });
  expect(input).toHaveAttribute("inputmode", "numeric");
  for (const draft of ["25", "1.5", "", "2 bottles"]) {
    await user.clear(input);
    if (draft !== "") await user.type(input, draft);
    await user.click(screen.getByRole("button", { name: "Send photos for review" }));
    expect(input).toHaveValue(draft);
    expect(onSubmit).not.toHaveBeenCalled();
  }
  await user.clear(input);
  await user.paste("１２");
  await user.click(screen.getByRole("button", { name: "Send photos for review" }));
  expect(input).toHaveValue("１２");
  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({ quantity: "１２" }),
    expect.any(Array),
  );
});

it("saves manual corrections separately and requires an explicit revision-aware import", async () => {
  const user = userEvent.setup();
  const onSaveReview = vi.fn<CaptureReviewSaveAction>(resolvedReview);
  const onImport = vi.fn<CaptureImportAction>(resolvedImport);
  renderCapture({
    captures: [captureFixture({ latestRun: incompleteRun })],
    onSaveReview,
    onImport,
  });
  await openReview(user);
  await user.clear(screen.getByRole("textbox", { name: "Producer / winery" }));
  await user.type(screen.getByRole("textbox", { name: "Producer / winery" }), "RIKARD");
  expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(screen.getByRole("button", { name: "Retry" })).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(onSaveReview).toHaveBeenCalledOnce();
  expect(onSaveReview.mock.calls[0]?.slice(0, 2)).toEqual(["capture-1", 0]);
  expect(onSaveReview.mock.calls[0]?.[2].wine).toMatchObject({
    wineryName: "RIKARD",
    designation: "",
    vintageYear: 2022,
    vintageStatus: "year",
    grapeVarieties: ["Shiraz"],
  });
  expect(onImport).not.toHaveBeenCalled();
  await user.click(screen.getByText("Original extracted facts"));
  expect(screen.getByText("RIKARD Wines")).toBeVisible();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 1,
  });
});

it("retains cleared values and edits when saving corrections fails", async () => {
  const user = userEvent.setup();
  const onSaveReview = vi.fn<CaptureReviewSaveAction>(async () => ({
    ok: false,
    message: "Another editor changed this capture. Refresh before saving.",
  }));
  renderCapture({ captures: [captureFixture({ latestRun: incompleteRun })], onSaveReview });
  await openReview(user);
  await user.clear(screen.getByRole("textbox", { name: "Bottle size (ml)" }));
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "Check cork");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(onSaveReview.mock.calls[0]?.[2].bottle).not.toHaveProperty("volumeMl");
  expect(screen.getByRole("textbox", { name: "Bottle notes" })).toHaveValue("Check cork");
  expect(screen.getByRole("textbox", { name: "Bottle size (ml)" })).toHaveValue("");
  expect(
    screen.getByText("Another editor changed this capture. Refresh before saving."),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(screen.getByRole("button", { name: "Retry" })).toHaveAttribute("aria-disabled", "true");
});

it("requires saving an empty manual review before explicit unidentified import", async () => {
  const user = userEvent.setup();
  const onSaveReview = vi.fn<CaptureReviewSaveAction>(resolvedReview);
  const onImport = vi.fn<CaptureImportAction>(resolvedImport);
  renderCapture({
    captures: [captureFixture({ status: "failed", latestRun: null })],
    onSaveReview,
    onImport,
  });
  await openReview(user);
  expect(screen.getByRole("button", { name: "Add bottles as unidentified wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  expect(onImport).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Add bottles as unidentified wine" }));
  expect(onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 1,
    allowUnidentified: true,
  });
});

it.each([
  { label: "without extraction", latestRun: null },
  { label: "after corrections", latestRun: incompleteRun },
])("selects an existing site wine explicitly $label", async ({ latestRun }) => {
  const user = userEvent.setup();
  const onImport = vi.fn<CaptureImportAction>(resolvedImport);
  const duplicateTitle = {
    displayName: "Same Chardonnay",
    wineryName: "Producer",
    grapeVarieties: ["Chardonnay"],
  };
  const first = inventoryItemFixture({ ...duplicateTitle, wineVintageId: "first-wine" });
  const second = inventoryItemFixture({
    ...duplicateTitle,
    id: "second-bottle",
    wineVintageId: "second-wine",
  });
  const otherSite = inventoryItemFixture({
    siteId: "site-editor",
    wineVintageId: "other-site-wine",
    displayName: "Other site wine",
  });
  renderCapture({
    captures: [
      captureFixture({
        latestRun,
        reviewRevision: 2,
        reviewCandidate: {
          wine: {
            wineryName: "Corrected producer",
            designation: "",
            grapeVarieties: ["Chardonnay"],
          },
          bottle: {},
        },
      }),
    ],
    wines: [first, second, otherSite].map((item) => ({
      ...item,
      grapeVarieties: item.grapeVarieties,
    })),
    onImport,
  });
  await openReview(user);
  expect(
    screen.queryByRole("button", { name: "Add bottles to Existing Shiraz" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Choose an existing wine" }));
  expect(screen.getByRole("button", { name: "Add bottles to selected wine" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await user.click(screen.getByRole("combobox", { name: "Existing wine in this site" }));
  expect(screen.getByRole("option", { name: /first-wine/u })).toBeVisible();
  expect(screen.queryByRole("option", { name: /Other site wine/u })).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: /second-wine/u }));
  expect(onImport).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Add bottles to selected wine" }));
  expect(onImport).toHaveBeenCalledExactlyOnceWith("capture-1", "second-wine", {
    expectedWine: expect.objectContaining({
      wineVintageId: "second-wine",
      appellation: "Orange GI",
    }) as unknown,
    expectedReviewRevision: 2,
  });
});

it.each([0, 1])(
  "retains unsaved corrections through another editor's retry at revision %i",
  async (reviewRevision) => {
    const user = userEvent.setup();
    const capture = captureFixture({
      status: "failed",
      reviewRevision,
      reviewCandidate:
        reviewRevision === 0
          ? null
          : {
              wine: { wineryName: "Saved producer", designation: "", grapeVarieties: ["Shiraz"] },
              bottle: {},
            },
    });
    const { rerender } = renderCapture({ captures: [capture] });
    await openReview(user);
    const producer = screen.getByRole("textbox", { name: "Producer / winery" });
    await user.clear(producer);
    await user.type(producer, "My unsaved correction");
    rerender(captureElement({ captures: [{ ...capture, status: "extracting" }] }));
    expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue(
      "My unsaved correction",
    );
    await waitFor(() => {
      expect(producer).toHaveAttribute("aria-disabled", "true");
    });
    expect(producer).toHaveAttribute("readonly");
    await user.type(producer, "unavailable edit");
    expect(producer).toHaveValue("My unsaved correction");
    expect(screen.getByRole("button", { name: "Save corrections" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "Add bottles as new wine" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    rerender(
      captureElement({
        captures: [{ ...capture, status: "needs_review", latestRun: incompleteRun }],
      }),
    );
    expect(screen.getByRole("textbox", { name: "Producer / winery" })).toHaveValue(
      "My unsaved correction",
    );
    await user.click(screen.getByRole("button", { name: "Save corrections" }));
    expect(screen.getByRole("button", { name: "Retry" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  },
);

it("can reuse a depleted wine after saving capture corrections", async () => {
  const user = userEvent.setup();
  const onImport = vi.fn<CaptureImportAction>(resolvedImport);
  const depletedWine: WineOption = {
    wineVintageId: "depleted-wine",
    siteId: "site-owner",
    displayName: "Rikard Shiraz",
    wineryName: "Rikard",
    grapeVarieties: ["Shiraz"],
    vintageYear: 2022,
    vintageStatus: "year",
    vintageLabel: "2022",
    region: null,
  };
  renderCapture({
    captures: [captureFixture({ latestRun: incompleteRun })],
    wines: [depletedWine],
    onImport,
  });
  await openReview(user);
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "Manual bottle note");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  await user.click(screen.getByRole("button", { name: "Choose an existing wine" }));
  await user.click(screen.getByRole("combobox", { name: "Existing wine in this site" }));
  await user.click(screen.getByRole("option", { name: /depleted-wine/u }));
  await user.click(screen.getByRole("button", { name: "Add bottles to selected wine" }));
  expect(onImport).toHaveBeenCalledExactlyOnceWith("capture-1", "depleted-wine", {
    expectedWine: depletedWine,
    expectedReviewRevision: 1,
  });
});

it("retains a local draft after another editor imports until the reviewer discards it", async () => {
  const user = userEvent.setup();
  const capture = captureFixture({ latestRun: incompleteRun });
  const onSaveReview = vi.fn(resolvedReview);
  const { rerender } = renderCapture({ captures: [capture], onSaveReview });
  await openReview(user);
  await user.type(
    screen.getByRole("textbox", { name: "Bottle notes" }),
    "Unsubmitted bottle correction",
  );
  rerender(captureElement({ captures: [{ ...capture, status: "imported" }], onSaveReview }));
  expect(screen.getByRole("textbox", { name: "Bottle notes" })).toHaveValue(
    "Unsubmitted bottle correction",
  );
  const notes = screen.getByRole("textbox", { name: "Bottle notes" });
  await waitFor(() => {
    expect(notes).toHaveAttribute("aria-disabled", "true");
  });
  expect(notes).toHaveAttribute("readonly");
  await user.type(notes, "unavailable edit");
  expect(notes).toHaveValue("Unsubmitted bottle correction");
  expect(screen.getByText(/was imported elsewhere/u)).toBeVisible();
  expect(screen.getByRole("button", { name: "Save corrections" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await user.click(screen.getByRole("button", { name: "Discard unsaved corrections" }));
  expect(screen.queryByRole("textbox", { name: "Bottle notes" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Close details" }));
  expect(screen.queryByRole("button", { name: "Close details" })).not.toBeInTheDocument();
  expect(onSaveReview).not.toHaveBeenCalled();
});

it("keeps an opened dirty capture mounted when a refreshed page no longer contains it", async () => {
  const user = userEvent.setup();
  const retained = captureFixture({ id: "retained", status: "needs_review" });
  const { rerender } = renderCapture({ captures: [retained] });
  await openReview(user);
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "Keep this draft");
  const newer = Array.from({ length: 50 }, (_, index) =>
    captureFixture({ id: `new-${index}`, status: "queued" }),
  );
  rerender(captureElement({ captures: [], isLoading: true }));
  expect(screen.getByRole("textbox", { name: "Bottle notes" })).toHaveValue("Keep this draft");
  rerender(captureElement({ captures: newer }));
  expect(screen.getByRole("textbox", { name: "Bottle notes" })).toHaveValue("Keep this draft");
  expect(screen.getByText("Showing 50 of 50 matching captures")).toBeVisible();
  expect(screen.getByRole("button", { name: "Close details" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

it("retains an off-page review draft when capture deletion is cancelled", async () => {
  const user = userEvent.setup();
  const onDelete = vi.fn(resolvedTrue);
  const { rerender } = renderCapture({ captures: [captureFixture()], onDelete });
  await openReview(user);
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "Keep pending correction");
  rerender(captureElement({ captures: [], onDelete }));
  await user.click(screen.getByText("Manage capture"));
  await user.click(screen.getByRole("button", { name: "Delete capture" }));
  await user.click(
    within(screen.getByRole("alertdialog", { name: "Delete this capture?" })).getByRole("button", {
      name: "Cancel",
    }),
  );
  expect(screen.getByRole("textbox", { name: "Bottle notes" })).toHaveValue(
    "Keep pending correction",
  );
  expect(onDelete).not.toHaveBeenCalled();
});

it("retains incomplete submission photos and exposes deliberate start-another intent for the current site", async () => {
  const user = userEvent.setup();
  const onCancelAddition = vi.fn<(siteId: string) => void>();
  const onSubmit = vi.fn(async (): Promise<CaptureSubmitResult> => ({
    kind: "pending",
    message: "Capture saved; image upload is incomplete.",
  }));
  renderCapture({ onSubmit, onCancelAddition });
  await user.upload(screen.getByLabelText(/Bottle photos/u), photo("label.jpg"));
  await user.click(screen.getByRole("button", { name: "Send photos for review" }));
  expect(screen.getByText(/1 of 4 selected/u)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Start another capture" }));
  expect(onCancelAddition).toHaveBeenCalledExactlyOnceWith("site-owner");
  expect(screen.getByText(/1 of 4 selected/u)).toBeVisible();
});

it("keeps a photo selected while the previous submission was pending", async () => {
  const user = userEvent.setup();
  const submitted = Promise.withResolvers<CaptureSubmitResult>();
  const onSubmit = vi.fn(async () => submitted.promise);
  renderCapture({ onSubmit });
  const input = screen.getByLabelText(/Bottle photos/u);
  await user.upload(input, photo("first.jpg"));
  await user.click(screen.getByRole("button", { name: "Send photos for review" }));
  await user.upload(input, photo("second.jpg"));
  submitted.resolve({ kind: "submitted", message: "Saved" });
  await waitFor(() => {
    expect(screen.queryAllByText("first.jpg")).toHaveLength(0);
  });
  expect(screen.getByText(/1 of 4 selected/u)).toBeVisible();
  expect(screen.getByRole("list", { name: "Selected bottle photos" })).toHaveTextContent(
    "second.jpg",
  );
});

it("opens the exact off-page capture and confirms only its current revision", async () => {
  const user = userEvent.setup();
  const target = captureFixture({
    id: "unlisted / #1",
    reviewRevision: 4,
    status: "needs_review",
    reviewCandidate: {
      wine: { wineryName: "Linked maker", designation: "Reserve" },
      bottle: { volumeMl: 1500 },
    },
  });
  detailFixtures.set(target.id, target);
  const onImport = vi.fn(resolvedImport);
  render(captureElement({ captures: [], linkedCapture: { id: target.id, revision: 2 }, onImport }));
  expect(
    await screen.findByText(/link was created for revision 2.*current revision is 4/iu),
  ).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Bottle size (ml)" })).toHaveValue("1500");
  expect(onImport).not.toHaveBeenCalled();
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(onImport).toHaveBeenCalledExactlyOnceWith(target.id, undefined, {
    expectedReviewRevision: 4,
  });
});

it("keeps an unavailable capture link separate from other actionable captures", async () => {
  render(captureElement({ linkedCapture: { id: "no longer accessible", revision: 1 } }));
  expect(await screen.findByText(/capture is unavailable/iu)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add bottles as new wine" })).toBeNull();
});

it("keeps the return link available with unsaved corrections after an external import", async () => {
  const user = userEvent.setup();
  const target = captureFixture();
  renderCapture({ captures: [target], linkedCapture: { id: target.id, revision: 0 } });
  await user.click(await screen.findByText("Bottle identifiers and notes"));
  const notes = screen.getByRole("textbox", { name: "Bottle notes" });
  await user.type(notes, "Unsubmitted correction");
  detailFixtures.set(target.id, { ...target, status: "imported" });
  await user.click(screen.getByRole("button", { name: "Refresh capture details" }));
  await waitFor(() => {
    expect(notes).toHaveAttribute("readonly");
  });
  expect(notes).toHaveValue("Unsubmitted correction");
  expect(screen.getByRole("link", { name: "All captures" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Discard unsaved corrections" }));
  expect(screen.getByRole("link", { name: "All captures" })).toHaveAttribute(
    "href",
    "?area=captures",
  );
});

function warnsBeforeUnload(): boolean {
  return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

it("resumes an off-page correction against fresh authorised details after another editor imports", async () => {
  const user = userEvent.setup();
  const capture = captureFixture();
  const { rerender } = renderCapture({ captures: [capture] });
  await openReview(user);
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "off-page draft");
  rerender(captureElement({ hidden: true }));
  expect(warnsBeforeUnload()).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  detailFixtures.set(capture.id, { ...capture, status: "imported" });
  rerender(captureElement({ captures: [] }));
  await user.click(await screen.findByText("Bottle identifiers and notes"));
  const notes = screen.getByRole("textbox", { name: "Bottle notes" });
  expect(notes).toHaveValue("off-page draft");
  expect(notes).toHaveAttribute("readonly");
  await user.click(screen.getByRole("button", { name: "Discard unsaved corrections" }));
  expect(warnsBeforeUnload()).toBe(false);
  rerender(captureElement({ hidden: true }));
  rerender(captureElement({ captures: [] }));
  expect(screen.queryByRole("button", { name: "Close details" })).toBeNull();
});

it("follows extraction first seen in a detail when the listed summary is older", async () => {
  const capture = captureFixture();
  renderCapture({ captures: [capture] });
  detailFixtures.set(capture.id, { ...capture, status: "extracting" });
  vi.useFakeTimers();
  try {
    await act(async () => {
      screen.getByRole("button", { name: "Review capture" }).click();
    });
    expect(screen.getByText("Extracting")).toBeVisible();
    detailFixtures.set(capture.id, { ...capture, status: "needs_review" });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole("textbox", { name: "Bottle notes" })).not.toHaveAttribute("readonly");
  } finally {
    vi.useRealTimers();
  }
});

it("refreshes a retried off-page capture until extraction settles", async () => {
  const user = userEvent.setup();
  const capture = captureFixture();
  const { rerender } = renderCapture({ captures: [capture] });
  await openReview(user);
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "correction");
  rerender(captureElement({ hidden: true }));
  rerender(
    captureElement({
      captures: [],
      onRetry: async () => {
        detailFixtures.set(capture.id, { ...capture, status: "extracting" });
        return true;
      },
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Discard unsaved corrections" }));
  vi.useFakeTimers();
  try {
    await act(async () => {
      screen.getByRole("button", { name: "Retry" }).click();
    });
    expect(screen.getByText("Extracting")).toBeVisible();
    detailFixtures.set(capture.id, { ...capture, status: "needs_review" });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole("textbox", { name: "Bottle notes" })).not.toHaveAttribute("readonly");
  } finally {
    vi.useRealTimers();
  }
});

it("retains the detail warning and retry until a current read succeeds", async () => {
  const user = userEvent.setup();
  renderCapture({ captures: [captureFixture()] });
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
  await user.click(screen.getByRole("button", { name: "Review capture" }));
  const retry = await screen.findByRole("button", { name: "Retry capture details" });
  const pending = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(pending.promise);
  await user.click(retry);
  expect(retry).toBeVisible();
  expect(screen.getByText("Capture details could not be refreshed.")).toBeVisible();
  pending.resolve(Response.json({ data: captureFixture() }));
  await screen.findByRole("textbox", { name: "Bottle notes" });
  expect(retry).not.toBeInTheDocument();
});

it.each(["link", "dashboard"])(
  "refreshes the active %s after an import started in the other view",
  async (destination) => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<boolean>();
    const onImport = vi.fn<CaptureImportAction>(async () => {
      await pending.promise;
      return { ok: true };
    });
    const capture = captureFixture({ latestRun: incompleteRun });
    const linked = {
      captures: [capture],
      onImport,
      linkedCapture: { id: capture.id, revision: 0 },
    };
    const dashboard = { captures: [capture], onImport };
    const { rerender } = renderCapture(destination === "link" ? dashboard : linked);
    if (destination === "link") await openReview(user);
    const confirm = { name: "Add bottles as new wine" };
    await user.click(await enabledButton(confirm.name));
    expect(onImport).toHaveBeenCalledOnce();
    rerender(captureElement(destination === "link" ? linked : { captures: [], onImport }));
    await screen.findByRole("textbox", { name: "Bottle notes" });
    detailFixtures.set(capture.id, {
      ...capture,
      status: "imported",
      importedBottleIds: ["added"],
    });
    await act(async () => {
      pending.resolve(true);
      await pending.promise;
    });
    expect(screen.queryByRole("button", confirm)).not.toBeInTheDocument();
    expect(screen.getByText("View added bottles")).toBeVisible();
  },
);

it("holds the save lock across remounts and uses the acknowledged revision even before the read catches up", async () => {
  const user = userEvent.setup();
  const pending = Promise.withResolvers<boolean>();
  const onSaveReview = vi.fn<CaptureReviewSaveAction>(async (...args) => {
    await pending.promise;
    return resolvedReview(...args);
  });
  const onImport = vi.fn(resolvedImport);
  const props = {
    onSaveReview,
    onImport,
    captures: [captureFixture({ latestRun: incompleteRun })],
  };
  const { rerender } = renderCapture(props);
  await openReview(user);
  await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "local");
  await user.click(screen.getByRole("button", { name: "Save corrections" }));
  rerender(captureElement({ hidden: true }));
  rerender(captureElement(props));
  const save = await screen.findByRole("button", { name: "Save corrections" });
  await user.click(save);
  expect(onSaveReview).toHaveBeenCalledTimes(1);
  await act(async () => {
    pending.resolve(true);
    await pending.promise;
  });
  const notes = screen.getByRole("textbox", { name: "Bottle notes" });
  expect(notes).toHaveValue("local");
  expect(warnsBeforeUnload()).toBe(false);
  await user.type(notes, " change");
  await user.click(screen.getByRole("button", { name: "Discard unsaved corrections" }));
  expect(notes).toHaveValue("local");
  await user.click(await enabledButton("Add bottles as new wine"));
  expect(onImport).toHaveBeenCalledExactlyOnceWith("capture-1", undefined, {
    expectedReviewRevision: 1,
  });
});

it.each(["actor change", "revocation"] as const)(
  "forgets photos and reviews on %s even if a late save fails",
  async (reason) => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<boolean>();
    const onSaveReview = vi.fn<CaptureReviewSaveAction>(async () => {
      await pending.promise;
      return { ok: false, message: "Save failed" };
    });
    const { rerender } = renderCapture({ onSaveReview, captures: [captureFixture()] });
    await user.upload(screen.getByLabelText(/Bottle photos/u), photo("private.jpg"));
    await openReview(user);
    await user.type(screen.getByRole("textbox", { name: "Bottle notes" }), "private draft");
    await user.click(screen.getByRole("button", { name: "Save corrections" }));
    expect(onSaveReview).toHaveBeenCalledTimes(1);
    rerender(
      captureElement(
        reason === "actor change"
          ? { actor: "bob" }
          : { writableSiteIds: new Set(["site-editor"]), hidden: true },
      ),
    );
    rerender(captureElement({ captures: [captureFixture()] }));
    await act(async () => {
      pending.resolve(true);
      await pending.promise;
    });
    expect(warnsBeforeUnload()).toBe(false);
    expect(screen.getByText(/0 of 4 selected/u)).toBeVisible();
    await openReview(user);
    expect(screen.getByRole("textbox", { name: "Bottle notes" })).toHaveValue("");
  },
);

it("keeps incomplete upload photos and retry controls when an acknowledgement arrives away from Capture", async () => {
  const user = userEvent.setup();
  const pending = Promise.withResolvers<CaptureSubmitResult>();
  const onSubmit = vi.fn<
    (form: CaptureFormState, files: readonly File[]) => Promise<CaptureSubmitResult>
  >(async () => pending.promise);
  const onCancelAddition = vi.fn<(siteId: string) => void>();
  const { rerender } = renderCapture({ onSubmit, onCancelAddition });
  const file = photo("still-here.jpg");
  await user.upload(screen.getByLabelText(/Bottle photos/u), file);
  await user.click(screen.getByRole("button", { name: "Send photos for review" }));
  rerender(captureElement({ hidden: true }));
  await act(async () => {
    pending.resolve({ kind: "pending", message: "Retry this capture." });
    await pending.promise;
  });
  rerender(captureElement({ onSubmit, onCancelAddition }));
  expect(screen.getByText("Retry this capture.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Send photos for review" }));
  expect(onSubmit).toHaveBeenCalledTimes(2);
  expect(onSubmit.mock.calls[1]?.[1]?.[0]).toBe(file);
  expect(onCancelAddition).not.toHaveBeenCalled();
});

it("keeps a rejected upload retryable", async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn(resolvedCapture).mockRejectedValueOnce(new Error("connection lost"));
  renderCapture({ onSubmit });
  await user.upload(screen.getByLabelText(/Bottle photos/u), photo("retry.jpg"));
  const submit = screen.getByRole("button", { name: "Send photos for review" });
  await user.click(submit);
  expect(screen.getByText(/1 of 4 selected/u)).toBeVisible();
  await user.click(submit);
  expect(onSubmit).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/0 of 4 selected/u)).toBeVisible();
});
