/* oxlint-disable import/max-dependencies -- Capture composes the ASTRYX upload, status, disclosure, and confirmation surfaces. */
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Link } from "@astryxdesign/core/Link";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Thumbnail } from "@astryxdesign/core/Thumbnail";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
} from "react";

import type { CaptureImportAction, CaptureReviewSaveAction } from "../shared/capture-import.ts";
import { captureResourceSchema } from "../shared/capture-resources.ts";
import type { CaptureLink } from "../shared/capture-link.ts";
import { isProcessingCaptureStatus } from "../shared/capture-status.ts";
import type { CaptureSummary, CaptureCounts } from "../shared/capture-read-resources.ts";
import { canUseIdPath, fetchCatalogueDetail, type AuthHeadersProvider } from "./useReadPage.ts";
import { ReadPageStatus } from "./ReadPageStatus.tsx";
import { formatWineLabel } from "../shared/wine-identity.ts";
import { validateBottleQuantity } from "../shared/quantity.ts";
import { QuantityInput } from "./QuantityInput.tsx";
import type {
  CaptureFormState,
  CaptureImageResource,
  CaptureResource,
  LocationItem,
  SiteItem,
} from "./inventory-model.ts";
import { storageLocationLabel } from "./inventory-model.ts";
import { BottleLocationPicker } from "./BottleLocationPicker.tsx";
import { DestructiveActionDialog } from "./DestructiveActionDialog.tsx";
import { MAX_CAPTURE_FILES, mergeCaptureFiles } from "./capture-files.ts";
import { captureStatus } from "./capture-status.ts";
import { CaptureReview } from "./CaptureReview.tsx";

type CaptureAreaProps = {
  readonly linkedCapture?: CaptureLink | undefined;
  readonly captures: readonly CaptureSummary[];
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly counts: CaptureCounts;
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly isLoading?: boolean;
  readonly isLoadingMore?: boolean;
  readonly onLoadMore?: () => Promise<unknown>;
  readonly view?: "action" | "all";
  readonly onViewChange?: (view: "action" | "all") => void;
  readonly form: CaptureFormState;
  readonly isSaving: boolean;
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly writableSiteIds: ReadonlySet<string>;
  readonly setForm: (form: CaptureFormState) => void;
  readonly onCancelAddition?: (siteId: string) => void;
  readonly onDelete: (captureId: string) => Promise<boolean>;
  readonly onOpenBottle: (bottle: { readonly id: string }) => void;
  readonly onImport: CaptureImportAction;
  readonly onSaveReview: CaptureReviewSaveAction;
  readonly onRetry: (captureId: string) => Promise<boolean>;
  readonly onSubmit: (
    form: CaptureFormState,
    files: readonly File[],
  ) => Promise<CaptureSubmitResult>;
};

export type CaptureSubmitResult =
  | { readonly kind: "pending"; readonly message: string }
  | {
      readonly kind: "submitted";
      readonly message: string;
    }
  | {
      readonly kind: "saved_with_error";
      readonly message: string;
    }
  | {
      readonly kind: "failed";
      readonly message: string;
    };

export function CaptureArea({
  linkedCapture,
  captures,
  getAuthHeaders,
  counts,
  totalCount,
  hasMore,
  isLoading = false,
  isLoadingMore = false,
  onLoadMore = async () => {
    /* No further pages for standalone capture renderers. */
  },
  view = "action",
  onViewChange,
  form,
  isSaving,
  locations,
  sites,
  writableSiteIds,
  setForm,
  onDelete,
  onOpenBottle,
  onCancelAddition,
  onImport,
  onSaveReview,
  onRetry,
  onSubmit,
}: CaptureAreaProps): ReactElement {
  const [files, setFiles] = useState<readonly File[]>([]);
  const [fileSelectionMessage, setFileSelectionMessage] = useState<string | null>(null);
  const [isQuantityTouched, setIsQuantityTouched] = useState(false);
  const [submitResult, setSubmitResult] = useState<CaptureSubmitResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const quantityValidation = validateBottleQuantity(form.quantity);

  useEffect(() => {
    if (form.siteId !== "" || sites.length === 0) {
      return;
    }
    const site = sites[0];
    if (site === undefined) {
      return;
    }
    setForm({
      ...form,
      siteId: site.id,
      site: site.name,
      storageLocationId: "",
      location: "",
    });
  }, [form, setForm, sites]);

  async function submitCapture(): Promise<void> {
    setSubmitResult(null);
    const quantity = validateBottleQuantity(form.quantity);
    if (!quantity.ok) {
      setIsQuantityTouched(true);
      setSubmitResult({ kind: "failed", message: quantity.message });
      return;
    }
    const result = await onSubmit(form, files);
    setSubmitResult(result);
    if (result.kind === "submitted" || result.kind === "saved_with_error") {
      setFiles((current) => current.filter((file) => !files.includes(file)));
    }
  }

  if (linkedCapture)
    return (
      <LinkedCaptureReview
        key={linkedCapture.id}
        link={linkedCapture}
        getAuthHeaders={getAuthHeaders}
        writableSiteIds={writableSiteIds}
        onOpenBottle={onOpenBottle}
        onImport={onImport}
        onSaveReview={onSaveReview}
      />
    );
  return (
    <section className="workspace" aria-labelledby="capture-title">
      <div className="workspace-header">
        <div>
          <p>Capture</p>
          <h2 id="capture-title">Photograph bottles</h2>
        </div>
      </div>

      {writableSiteIds.size === 0 ? (
        <p className="field-hint">You have read-only access to these captures.</p>
      ) : (
        <form
          className="capture-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitCapture();
          }}
        >
          <div className="form-section">
            <h3>Location</h3>
            <BottleLocationPicker
              idPrefix="capture-storage"
              locations={locations}
              selectedSiteId={form.siteId}
              selectedStorageLocationId={form.storageLocationId}
              sites={sites}
              onChange={(selection) => {
                setForm({
                  ...form,
                  siteId: selection.siteId,
                  site: selection.site,
                  storageLocationId: selection.storageLocationId,
                  location: selection.location,
                  position: selection.storageLocationId === "" ? "" : form.position,
                });
              }}
            />
            <div className="field-row">
              <TextInput
                autoComplete="off"
                htmlName="capturePosition"
                isDisabled={form.storageLocationId === ""}
                {...(form.storageLocationId === ""
                  ? { description: "Choose a location to add a position note." }
                  : {})}
                label="Position note"
                placeholder="Row 3, slot 2"
                value={form.position}
                onChange={(value: string) => {
                  setForm({ ...form, position: value });
                }}
              />
              <QuantityInput
                status={
                  isQuantityTouched && !quantityValidation.ok
                    ? { message: quantityValidation.message, type: "error" }
                    : undefined
                }
                value={form.quantity}
                onBlur={() => {
                  setIsQuantityTouched(true);
                }}
                onChange={(quantity) => {
                  setForm({ ...form, quantity });
                }}
              />
            </div>
          </div>

          <div className="form-section">
            <h3>Images</h3>
            <div className="capture-file-control">
              <div>
                <label htmlFor="capture-bottle-photos">
                  Bottle photos <span>Required</span>
                </label>
                <p id="capture-bottle-photos-description">
                  Add up to four clear label and bottle photos. {files.length} of{" "}
                  {MAX_CAPTURE_FILES} selected.
                </p>
              </div>
              <Button
                isDisabled={files.length >= MAX_CAPTURE_FILES}
                label={files.length === 0 ? "Choose bottle photos" : "Add more bottle photos"}
                onClick={() => {
                  fileInputRef.current?.click();
                }}
              />
              {/* ASTRYX FileInput 0.1.8 nests its native input inside role="button"
                  and forwards aria-required to that role. Keep this input as a
                  sibling of the ASTRYX trigger until upstream semantics are revalidated. */}
              <input
                ref={fileInputRef}
                accept="image/*,.heic,.heif"
                aria-describedby="capture-bottle-photos-description"
                className="capture-file-input"
                id="capture-bottle-photos"
                multiple
                tabIndex={-1}
                type="file"
                onChange={(event) => {
                  const selected = [...(event.currentTarget.files ?? [])];
                  const result = mergeCaptureFiles(files, selected);
                  setFileSelectionMessage(
                    result.rejectedCount === 0
                      ? null
                      : result.rejectedCount === 1
                        ? `Only ${MAX_CAPTURE_FILES} photos can be attached. 1 extra file was not added.`
                        : `Only ${MAX_CAPTURE_FILES} photos can be attached. ${result.rejectedCount} extra files were not added.`,
                  );
                  setFiles(result.files);
                  event.currentTarget.value = "";
                }}
              />
            </div>
            {fileSelectionMessage === null ? null : (
              <Banner role="alert" status="warning" title={fileSelectionMessage} />
            )}
            {files.length === 0 ? null : (
              <ul className="photo-list" aria-label="Selected bottle photos">
                {files.map((file, index) => (
                  <SelectedPhoto
                    file={file}
                    key={`${file.name}-${file.size}-${file.type}-${file.lastModified}`}
                    onRemove={() => {
                      setFiles(files.filter((_, fileIndex) => fileIndex !== index));
                    }}
                  />
                ))}
              </ul>
            )}
            <Button
              isDisabled={files.length === 0}
              isLoading={isSaving}
              label="Submit capture"
              type="submit"
              variant="primary"
            />
            {submitResult === null ||
            (submitResult.kind !== "pending" && submitResult.kind !== "failed") ||
            onCancelAddition === undefined ? null : (
              <Button
                label="Start another capture"
                isDisabled={isSaving}
                type="button"
                onClick={() => {
                  onCancelAddition(form.siteId);
                  setSubmitResult(null);
                }}
              />
            )}
            {/* Submission outcomes are already announced by the app's persistent status region. */}
            {submitResult === null ? null : (
              <Banner
                status={
                  submitResult.kind === "submitted"
                    ? "success"
                    : submitResult.kind === "failed"
                      ? "error"
                      : "warning"
                }
                title={submitResult.message}
              />
            )}
          </div>
        </form>
      )}

      <CaptureDashboard
        captures={captures}
        counts={counts}
        totalCount={totalCount}
        hasMore={hasMore}
        isLoading={isLoading}
        isLoadingMore={isLoadingMore}
        onLoadMore={onLoadMore}
        view={view}
        onViewChange={onViewChange}
        getAuthHeaders={getAuthHeaders}
        locations={locations}
        writableSiteIds={writableSiteIds}
        onDelete={onDelete}
        onOpenBottle={onOpenBottle}
        onImport={onImport}
        onSaveReview={onSaveReview}
        onRetry={onRetry}
      />
    </section>
  );
}

async function loadCapture(
  id: string,
  getAuthHeaders: AuthHeadersProvider,
): Promise<CaptureResource> {
  const response = await fetchCatalogueDetail("/api/bottle-captures", id, await getAuthHeaders());
  if (!response.ok)
    throw new Error(
      response.status === 404 || response.status === 403
        ? "This capture is unavailable."
        : "Capture details could not be refreshed.",
    );
  const payload: unknown = await response.json();
  const capture = captureResourceSchema.parse(candidateProperty(payload, "data"));
  if (capture.id !== id) throw new Error("The requested capture could not be loaded.");
  return capture;
}

function LinkedCaptureReview({
  link,
  getAuthHeaders,
  writableSiteIds,
  onOpenBottle,
  onImport,
  onSaveReview,
}: Pick<
  CaptureAreaProps,
  "getAuthHeaders" | "writableSiteIds" | "onOpenBottle" | "onImport" | "onSaveReview"
> & {
  readonly link: CaptureLink;
}): ReactElement {
  const [loaded, setLoaded] = useState<{ data: CaptureResource; auth: AuthHeadersProvider } | null>(
    null,
  );
  const capture = loaded?.auth === getAuthHeaders ? loaded.data : null;
  const [message, setMessage] = useState("");
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const refresh = () => {
    setVersion((current) => current + 1);
  };
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    void (async () => {
      try {
        const data = await loadCapture(link.id, getAuthHeaders);
        if (!active) return;
        setLoaded({ data, auth: getAuthHeaders });
        setMessage("");
        if (isProcessingCaptureStatus(data.status)) timer = setTimeout(refresh, 5000);
      } catch (error) {
        if (!active) return;
        const unavailable =
          error instanceof Error && error.message === "This capture is unavailable.";
        if (unavailable) setLoaded(null);
        setMessage(
          unavailable ? "This capture is unavailable." : "Capture details could not be refreshed.",
        );
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [link.id, link.revision, getAuthHeaders, version]);
  return (
    <section className="workspace linked-capture" aria-label="Linked photo capture">
      <h2>{capture ? captureTitle(capture) : "Photo capture"}</h2>
      {capture === null && !message ? <p role="status">Loading capture details…</p> : null}
      {message ? <p role="alert">{message}</p> : null}
      {capture ? (
        <>
          <p>
            {capture.siteName} · {captureStatus(capture.status).label} · {capture.quantity}{" "}
            {capture.quantity === 1 ? "bottle" : "bottles"}
          </p>
          {capture.reviewRevision === link.revision ? null : (
            <p role="status">
              This link was created for revision {link.revision}. The current revision is{" "}
              {capture.reviewRevision}. Review the current details before confirming.
            </p>
          )}
          <div className="capture-thumbnails">
            {capture.images.map((image) => (
              <CaptureThumbnail
                key={image.imageAssetId}
                image={image}
                captureId={capture.id}
                getAuthHeaders={getAuthHeaders}
              />
            ))}
          </div>
          <AddedBottles capture={capture} onOpenBottle={onOpenBottle} />
          {capture.status === "needs_review" || capture.status === "failed" || dirty ? (
            <CaptureReview
              capture={capture}
              getAuthHeaders={getAuthHeaders}
              canWrite={writableSiteIds.has(capture.siteId)}
              disabled={
                Boolean(message) ||
                !(capture.status === "needs_review" || capture.status === "failed")
              }
              onBusyChange={setBusy}
              onDirtyChange={setDirty}
              onImport={async (...args) => {
                const result = await onImport(...args);
                refresh();
                return result;
              }}
              onSaveReview={async (...args) => {
                const result = await onSaveReview(...args);
                refresh();
                return result;
              }}
            />
          ) : null}
        </>
      ) : null}
      <Button label="Refresh capture details" isDisabled={busy} onClick={refresh} />
      {busy || dirty ? null : <a href="?area=captures">All captures</a>}
    </section>
  );
}

function SelectedPhoto({
  file,
  onRemove,
}: {
  readonly file: File;
  readonly onRemove: () => void;
}): ReactElement {
  const [previewUrl, setPreviewUrl] = useState("");

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setPreviewUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  return (
    <li>
      {previewUrl === "" ? null : (
        <Thumbnail
          alt={`Preview of ${file.name}`}
          label={file.name}
          src={previewUrl}
          onRemove={onRemove}
        />
      )}
      <span>{file.name}</span>
    </li>
  );
}

function CaptureDashboard({
  captures,
  counts,
  totalCount,
  hasMore,
  isLoading,
  isLoadingMore,
  onLoadMore,
  view,
  onViewChange,
  getAuthHeaders,
  locations,
  writableSiteIds,
  onDelete,
  onOpenBottle,
  onImport,
  onSaveReview,
  onRetry,
}: {
  readonly captures: readonly CaptureSummary[];
  readonly counts: CaptureCounts;
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly isLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly onLoadMore: () => Promise<unknown>;
  readonly view: "action" | "all";
  readonly onViewChange: ((view: "action" | "all") => void) | undefined;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly locations: readonly LocationItem[];
  readonly writableSiteIds: ReadonlySet<string>;
  readonly onDelete: (captureId: string) => Promise<boolean>;
  readonly onOpenBottle: CaptureAreaProps["onOpenBottle"];
  readonly onImport: CaptureImportAction;
  readonly onSaveReview: CaptureReviewSaveAction;
  readonly onRetry: (captureId: string) => Promise<boolean>;
}): ReactElement {
  const [localView, setLocalView] = useState(view);
  const actualView = onViewChange === undefined ? localView : view;
  const [opened, setOpened] = useState<ReadonlyMap<string, CaptureSummary>>(new Map());
  const [deletingCapture, setDeletingCapture] = useState<CaptureSummary | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const sectionHeadingRef = useRef<HTMLHeadingElement>(null);
  const displayed = captures.filter(
    (capture) => actualView === "all" || capture.status !== "imported",
  );
  const listed = new Map(captures.map((capture) => [capture.id, capture]));
  const visibleCaptures = new Map(displayed.map((capture) => [capture.id, capture]));
  for (const [id, retained] of opened) visibleCaptures.set(id, listed.get(id) ?? retained);
  const allCount = counts.actionable + counts.processing + counts.imported;
  return (
    <>
      <div className="capture-list-header">
        <div>
          <h3 ref={sectionHeadingRef} tabIndex={-1}>
            {actualView === "all" ? "All captures" : "Action needed"}
          </h3>
          <p>
            {counts.actionable === 0
              ? "No captures need action."
              : `${counts.actionable} capture${counts.actionable === 1 ? "" : "s"} need action.`}
            {counts.processing === 0
              ? null
              : ` ${counts.processing} processing. Progress updates automatically.`}
          </p>
        </div>
        {counts.imported === 0 ? null : (
          <Button
            label={actualView === "all" ? "Show action needed" : `Show all ${allCount}`}
            variant="secondary"
            onClick={() => {
              const next = actualView === "all" ? "action" : "all";
              setLocalView(next);
              onViewChange?.(next);
            }}
          />
        )}
      </div>
      {isLoading ? <p role="status">Loading captures…</p> : null}
      {isLoading && visibleCaptures.size === 0 ? null : allCount === 0 &&
        visibleCaptures.size === 0 ? (
        <EmptyState
          description="Submit bottle photos, review the extracted draft, then confirm adding bottles to inventory."
          title="No captures yet"
        />
      ) : visibleCaptures.size === 0 ? (
        <EmptyState
          description={`${counts.imported} capture${counts.imported === 1 ? " has" : "s have"} been imported.`}
          title="Nothing to action"
        />
      ) : (
        <div className="capture-list">
          {[...visibleCaptures.values()].map((capture) => (
            <CaptureCard
              key={capture.id}
              capture={capture}
              getAuthHeaders={getAuthHeaders}
              listed={listed.has(capture.id)}
              opened={opened.has(capture.id)}
              canWrite={writableSiteIds.has(capture.siteId)}
              locations={locations}
              onOpenBottle={onOpenBottle}
              onImport={onImport}
              onSaveReview={onSaveReview}
              onRequestDelete={(target, trigger) => {
                deleteTriggerRef.current = trigger;
                setDeletingCapture(target);
              }}
              onOpenedChange={(isOpen) => {
                setOpened((current) => {
                  const next = new Map(current);
                  if (isOpen) next.set(capture.id, capture);
                  else next.delete(capture.id);
                  return next;
                });
              }}
              onRetry={onRetry}
            />
          ))}
        </div>
      )}
      <ReadPageStatus
        itemLabel="captures"
        totalCount={totalCount}
        visibleCount={displayed.length}
        hasMore={hasMore}
        isLoading={isLoadingMore}
        onLoadMore={onLoadMore}
        getRevealFocusTarget={(firstRevealedIndex) => {
          const capture = displayed[firstRevealedIndex];
          return capture === undefined ? null : captureCard(capture.id);
        }}
      />
      {deletingCapture === null ? null : (
        <DestructiveActionDialog
          actionLabel="Delete capture"
          description="This permanently removes the capture, its images, and processing history. This action cannot be undone."
          fallbackFocus={() => sectionHeadingRef.current}
          failureMessage="Delete failed. Try again."
          isOpen
          returnFocusRef={deleteTriggerRef}
          title="Delete this capture?"
          onAction={async () => {
            const deletedId = deletingCapture.id;
            const deleted = await onDelete(deletedId);
            if (deleted)
              setOpened((current) => {
                const next = new Map(current);
                next.delete(deletedId);
                return next;
              });
            return deleted;
          }}
          onOpenChange={(isOpen) => {
            if (!isOpen) setDeletingCapture(null);
          }}
        />
      )}
    </>
  );
}

type CaptureDetailLoad =
  | { readonly status: "ready"; readonly data: CaptureResource }
  | { readonly status: "loading" | "failed"; readonly data: CaptureResource | null };

// oxlint-disable-next-line complexity -- The card keeps selected detail, review drafts, pending actions, and their accessibility feedback together.
function CaptureCard({
  canWrite,
  capture,
  locations,
  onOpenBottle,
  onImport,
  onSaveReview,
  onRequestDelete,
  onOpenedChange,
  getAuthHeaders,
  listed,
  opened,
  onRetry,
}: {
  readonly canWrite: boolean;
  readonly capture: CaptureSummary;
  readonly locations: readonly LocationItem[];
  readonly onOpenBottle: CaptureAreaProps["onOpenBottle"];
  readonly onImport: CaptureImportAction;
  readonly onSaveReview: CaptureReviewSaveAction;
  readonly onRequestDelete: (capture: CaptureSummary, trigger: HTMLButtonElement) => void;
  readonly onOpenedChange: (opened: boolean) => void;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly listed: boolean;
  readonly opened: boolean;
  readonly onRetry: (captureId: string) => Promise<boolean>;
}): ReactElement {
  const [retryState, setRetryState] = useState<"idle" | "pending" | "failed">("idle");
  const retryPendingRef = useRef(false);
  const [hasUnsavedReview, setHasUnsavedReview] = useState(false);
  const [isReviewBusy, setIsReviewBusy] = useState(false);
  const [detailLoad, setDetailLoad] = useState<CaptureDetailLoad | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  // Apply the new summary's action eligibility before painting. Retain the draft while refreshing.
  useLayoutEffect(() => {
    let current = true;
    if (opened) {
      setDetailLoad((last) => ({ status: "loading", data: last?.data ?? null }));
      void (async () => {
        try {
          const data = await loadCapture(capture.id, getAuthHeaders);
          if (current) setDetailLoad({ status: "ready", data });
        } catch {
          if (current) setDetailLoad((last) => ({ status: "failed", data: last?.data ?? null }));
        }
      })();
    } else {
      setDetailLoad(null);
    }
    return () => {
      current = false;
    };
  }, [
    capture.id,
    capture.status,
    capture.errorMessage,
    capture.updatedAt,
    detailRetry,
    getAuthHeaders,
    listed,
    opened,
  ]);
  const detail = detailLoad?.data ?? null;
  const detailIsCurrent = detailLoad?.status === "ready";
  const currentCapture = detailIsCurrent ? detailLoad.data : listed ? capture : (detail ?? capture);
  const { status } = currentCapture;
  const canReview = status === "needs_review" || status === "failed";
  const queuedStartUnconfirmed =
    status === "queued" && (currentCapture.errorMessage ?? "").trim() !== "";
  const deletable =
    captureStatus(status).deletable ||
    (status === "queued" && currentCapture.errorMessage !== null);
  const actionsDisabled = retryState === "pending" || (!listed && !detailIsCurrent);

  async function retry(): Promise<void> {
    if (retryPendingRef.current) return;
    retryPendingRef.current = true;
    setRetryState("pending");
    try {
      setRetryState((await onRetry(capture.id)) ? "idle" : "failed");
    } catch {
      setRetryState("failed");
    } finally {
      retryPendingRef.current = false;
    }
  }

  return (
    <article
      className={`capture-card capture-${status}`}
      data-capture-id={capture.id}
      tabIndex={-1}
    >
      <div className="card-title">
        <div>
          <h3>{detail === null ? `Capture ${capture.id.slice(0, 8)}` : captureTitle(detail)}</h3>
          <p>{captureStoragePath(capture, locations)}</p>
        </div>
        <Badge label={captureStatus(status).label} variant={captureStatus(status).badge} />
      </div>
      <div className="capture-thumbnails">
        {detail === null ? (
          capture.previewImage === null ? null : (
            <Thumbnail
              alt="Bottle photo preview"
              label={`${capture.imageCount} photos`}
              src={capture.previewImage.imageUrl}
            />
          )
        ) : (
          detail.images.map((image) => (
            <CaptureThumbnail
              image={image}
              key={image.imageAssetId}
              captureId={capture.id}
              getAuthHeaders={getAuthHeaders}
            />
          ))
        )}
      </div>
      <dl>
        <div>
          <dt>Quantity</dt>
          <dd>{capture.quantity}</dd>
        </div>
        <div>
          <dt>Candidate</dt>
          <dd>{candidateLabel(detail?.reviewCandidate ?? detail?.latestRun?.importCandidate)}</dd>
        </div>
        <div>
          <dt>Issue</dt>
          <dd>
            <CaptureIssue
              message={currentCapture.errorMessage ?? detail?.latestRun?.errorMessage ?? null}
            />
          </dd>
        </div>
      </dl>
      <ImportedCaptureReviewNotice status={status} hasUnsavedReview={hasUnsavedReview} />
      {queuedStartUnconfirmed ? (
        <p>
          Capture is saved and queued. Starting extraction could not be confirmed. Retry checks the
          same capture.
        </p>
      ) : null}
      <Button
        label={opened ? "Close details" : canReview ? "Review capture" : "View capture details"}
        isDisabled={opened && (hasUnsavedReview || isReviewBusy || retryState === "pending")}
        onClick={() => {
          onOpenedChange(!opened);
        }}
      />
      {detailLoad?.status === "loading" && detail === null ? (
        <p role="status">Loading capture details…</p>
      ) : null}
      {detailLoad?.status === "failed" ? (
        <Banner
          status="warning"
          title="Capture details could not be refreshed."
          endContent={
            <Button
              label="Retry capture details"
              onClick={() => {
                setDetailRetry((value) => value + 1);
              }}
            />
          }
        />
      ) : null}
      {detail !== null && (canReview || hasUnsavedReview || isReviewBusy) ? (
        <CaptureReview
          capture={detail}
          getAuthHeaders={getAuthHeaders}
          canWrite={canWrite}
          disabled={retryState === "pending" || !canReview || !detailIsCurrent}
          onDirtyChange={setHasUnsavedReview}
          onBusyChange={setIsReviewBusy}
          onImport={onImport}
          onSaveReview={onSaveReview}
        />
      ) : null}
      {opened && detail !== null ? (
        <AddedBottles capture={detail} onOpenBottle={onOpenBottle} />
      ) : null}
      <div className="card-actions">
        {canWrite && (canReview || queuedStartUnconfirmed) ? (
          <Button
            isDisabled={actionsDisabled || hasUnsavedReview || isReviewBusy}
            isLoading={retryState === "pending"}
            label="Retry"
            size="sm"
            onClick={() => {
              void retry();
            }}
          />
        ) : null}
        {canWrite && deletable ? (
          <Button
            isDisabled={actionsDisabled || isReviewBusy}
            label="Delete capture"
            size="sm"
            variant="destructive"
            onClick={(event: MouseEvent<HTMLButtonElement>) => {
              onRequestDelete(capture, event.currentTarget);
            }}
          />
        ) : null}
      </div>
      {retryState === "failed" ? (
        <Banner aria-live="assertive" status="error" title="Retry failed. Try again." />
      ) : null}
    </article>
  );
}

function captureCard(captureId: string): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>("[data-capture-id]")].find(
      (element) => element.dataset["captureId"] === captureId,
    ) ?? null
  );
}

function CaptureIssue({ message }: { readonly message: string | null }): ReactElement {
  if (message === null || message === "") {
    return <span>None</span>;
  }

  const preview = compactIssuePreview(message);
  if (message.length <= preview.length) {
    return <span className="capture-issue">{message}</span>;
  }

  return (
    <details className="capture-disclosure">
      <summary>{preview}</summary>
      <p>{message}</p>
    </details>
  );
}

function compactIssuePreview(message: string): string {
  const firstLine = message.split("\n", 1)[0]?.trim() ?? "";
  const preview = firstLine === "" ? message.trim() : firstLine;
  return preview.length <= 180 ? preview : `${preview.slice(0, 177)}...`;
}

function captureStoragePath(capture: CaptureSummary, locations: readonly LocationItem[]): string {
  return [
    capture.siteName,
    storageLocationLabel({
      locationId: capture.storageLocationId,
      locationName: capture.storageLocationName,
      locations,
    }),
    capture.positionHint,
  ]
    .filter((value) => value !== null && value !== "")
    .join(" / ");
}

function CaptureThumbnail({
  image,
  captureId,
  getAuthHeaders,
}: {
  readonly image: CaptureImageResource;
  readonly captureId: string;
  readonly getAuthHeaders: AuthHeadersProvider;
}): ReactElement {
  if (
    !canUseIdPath(image.imageUrl + "?original=1", captureId) ||
    image.imageAssetId === "." ||
    image.imageAssetId === ".."
  )
    return <CapturePhotoById captureId={captureId} image={image} getAuthHeaders={getAuthHeaders} />;

  const filename = image.originalFilename ?? "Bottle photo";
  return (
    <div className="capture-photo">
      <Thumbnail alt={filename} label={filename} src={image.imageUrl} />
      <Link
        aria-label={`Open original photo ${filename}`}
        isExternalLink
        href={`${image.imageUrl}${image.imageUrl.includes("?") ? "&" : "?"}original=1`}
      >
        Open original
      </Link>
    </div>
  );
}

// A form opens the original with the same browser session as a direct photo link.
function CapturePhotoById({
  captureId,
  image,
  getAuthHeaders,
}: {
  readonly captureId: string;
  readonly image: CaptureImageResource;
  readonly getAuthHeaders: AuthHeadersProvider;
}): ReactElement {
  const [preview, setPreview] = useState("");
  useEffect(() => {
    let current = true;
    let objectUrl: string | undefined;
    void (async () => {
      try {
        const response = await fetch("/api/bottle-capture-image", {
          method: "POST",
          headers: await getAuthHeaders(),
          body: new URLSearchParams({ captureId, imageAssetId: image.imageAssetId }),
        });
        if (!response.ok) return;
        const blob = await response.blob();
        if (current) {
          objectUrl = URL.createObjectURL(blob);
          setPreview(objectUrl);
        }
      } catch {
        /* The original photo remains accessible if its preview fails. */
      }
    })();
    return () => {
      current = false;
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl);
    };
  }, [captureId, image.imageAssetId, getAuthHeaders]);
  const filename = image.originalFilename ?? "Bottle photo";
  return (
    <div className="capture-photo">
      {preview === "" ? null : <Thumbnail alt={filename} label={filename} src={preview} />}
      <form action="/api/bottle-capture-image" method="post" target="_blank" rel="noopener">
        <input type="hidden" name="captureId" value={captureId} />
        <input type="hidden" name="imageAssetId" value={image.imageAssetId} />
        <input type="hidden" name="original" value="1" />
        <button type="submit" aria-label={`Open original photo ${filename}`}>
          Open original
        </button>
      </form>
    </div>
  );
}

function captureTitle(capture: CaptureResource): string {
  const candidate = candidateLabel(capture.reviewCandidate ?? capture.latestRun?.importCandidate);
  return candidate === "No candidate yet" ? `Capture ${capture.id.slice(0, 8)}` : candidate;
}

function candidateLabel(value: unknown): string {
  const wine = candidateProperty(value, "wine");
  if (wine === null || typeof wine !== "object") return "No candidate yet";
  const text = (key: string) => {
    const field = candidateProperty(wine, key);
    return typeof field === "string" ? field : undefined;
  };
  const grapes = candidateProperty(wine, "grapeVarieties");
  const year = candidateProperty(wine, "vintageYear");
  const status = text("vintageStatus");
  return formatWineLabel({
    wineryName: text("wineryName"),
    brandName: text("brandName"),
    designation: text("designation"),
    appellation: text("appellation"),
    grapeVarieties: Array.isArray(grapes)
      ? grapes.filter((grape): grape is string => typeof grape === "string")
      : [],
    vintageYear: typeof year === "number" && Number.isFinite(year) ? year : undefined,
    vintageStatus:
      status === "year" || status === "non_vintage" || status === "unknown" ? status : undefined,
  });
}

function candidateProperty(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object"
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;
}

function AddedBottles({
  capture,
  onOpenBottle,
}: {
  readonly capture: CaptureResource;
  readonly onOpenBottle: CaptureAreaProps["onOpenBottle"];
}): ReactElement | null {
  if (capture.status !== "imported" || capture.importedBottleIds.length === 0) return null;
  return (
    <details className="bottle-options">
      <summary>View added bottles</summary>
      <ul>
        {capture.importedBottleIds.map((id, index) => (
          <li key={id}>
            <div>Bottle ID: {id}</div>
            <Button
              label={`View details for bottle ${index + 1}`}
              size="sm"
              variant="secondary"
              onClick={() => {
                onOpenBottle({ id });
              }}
            />
          </li>
        ))}
      </ul>
    </details>
  );
}

function ImportedCaptureReviewNotice({
  status,
  hasUnsavedReview,
}: {
  readonly status: CaptureResource["status"];
  readonly hasUnsavedReview: boolean;
}): ReactElement | null {
  return status === "imported" && hasUnsavedReview ? (
    <p role="status">
      This capture was imported elsewhere. Your unsaved corrections remain below for reference.
    </p>
  ) : null;
}
