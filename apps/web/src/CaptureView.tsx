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
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
} from "react";

import { CellarIcon } from "./CellarIcon.tsx";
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
import { storagePath } from "./inventory-model.ts";
import { missingBottleLocation } from "./bottle-location.ts";
import { BottleLocationPicker } from "./BottleLocationPicker.tsx";
import { DestructiveActionDialog } from "./DestructiveActionDialog.tsx";
import { MAX_CAPTURE_FILES, mergeCaptureFiles } from "./capture-files.ts";
import { captureStatus } from "./capture-status.ts";
import { useCapturePhotos, useCaptureReviews } from "./CaptureDrafts.tsx";
import { CaptureReview } from "./CaptureReview.tsx";

type CaptureAreaProps = {
  readonly focusQueue?: boolean;
  readonly onShowAll: () => void;
  readonly onAddBottle?: () => void;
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
    expectedOperationId?: string,
  ) => Promise<CaptureSubmitResult>;
};

export type CaptureSubmitResult =
  | {
      readonly kind: "pending";
      readonly retryOperationId?: string | undefined;
      readonly message: string;
    }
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
      readonly retryOperationId?: string | undefined;
      readonly message: string;
    };

export function CaptureArea({
  focusQueue = false,
  linkedCapture,
  onShowAll,
  onAddBottle,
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
  const photos = useCapturePhotos(form.siteId);
  const destination = (capture: CaptureSummary | CaptureResource) =>
    storagePath(capture, locations, sites);
  if (photos.restoring) return <p role="status">Checking for unfinished captures…</p>;
  if (linkedCapture)
    return (
      <LinkedCaptureReview
        key={linkedCapture.id}
        link={linkedCapture}
        locations={locations}
        destination={destination}
        onShowAll={onShowAll}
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
          <h2 id="capture-title">Photograph bottles</h2>
          <p>Photograph one wine at a time. Review the details before adding bottles.</p>
        </div>
        <div className="card-actions">
          {counts.actionable + counts.processing > 0 ? (
            <Button
              variant="secondary"
              label={
                counts.actionable > 0
                  ? `Review photos (${counts.actionable})`
                  : `Processing (${counts.processing})`
              }
              onClick={() => {
                if (view === "all") onViewChange?.("action");
                document.querySelector<HTMLElement>("#capture-queue")?.focus();
              }}
            />
          ) : null}
          {onAddBottle && writableSiteIds.size > 0 ? (
            <Button variant="ghost" label="Enter manually" onClick={onAddBottle} />
          ) : null}
        </div>
      </div>

      {writableSiteIds.size === 0 ? (
        <p className="field-hint">You have read-only access to these captures.</p>
      ) : (
        <CaptureForm
          form={form}
          photos={photos}
          sites={sites}
          locations={locations}
          setForm={setForm}
          isSaving={isSaving}
          onSubmit={onSubmit}
          onCancelAddition={onCancelAddition}
        />
      )}

      <CaptureDashboard
        focusQueue={focusQueue}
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
        destination={destination}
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

type CaptureDestination = (capture: CaptureSummary | CaptureResource) => string;

function CaptureForm({
  form,
  photos,
  sites,
  locations,
  setForm,
  isSaving,
  onSubmit,
  onCancelAddition,
}: Pick<CaptureAreaProps, "form" | "sites" | "locations" | "setForm" | "isSaving" | "onSubmit"> & {
  readonly photos: ReturnType<typeof useCapturePhotos>;
  readonly onCancelAddition: CaptureAreaProps["onCancelAddition"];
}): ReactElement {
  const { files, result: submitResult } = photos;
  const [isQuantityTouched, setIsQuantityTouched] = useState(false);
  const quantityValidation = validateBottleQuantity(form.quantity);
  const missingLocation =
    !photos.retryUnchanged && missingBottleLocation(form.siteId, form.storageLocationId, locations);
  const locked = isSaving || photos.retryUnchanged;

  async function submitCapture(): Promise<void> {
    if (isSaving || missingLocation || files.length === 0) return;
    if (!quantityValidation.ok) {
      setIsQuantityTouched(true);
      return;
    }
    await photos.submit(async (selected) =>
      photos.expectedOperationId === undefined
        ? onSubmit(form, selected)
        : onSubmit(form, selected, photos.expectedOperationId),
    );
  }

  return (
    <form
      className="capture-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submitCapture();
      }}
    >
      <fieldset
        className="capture-inputs"
        disabled={isSaving || (photos.retryUnchanged && !photos.reselect)}
      >
        <PhotoPicker
          photos={photos}
          onFirstPhoto={() => {
            setForm(form);
          }}
        />
      </fieldset>
      <fieldset className="capture-inputs" disabled={locked}>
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
        <div className="field-row capture-facts">
          <TextInput
            autoComplete="off"
            htmlName="capturePosition"
            isDisabled={form.storageLocationId === ""}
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
      </fieldset>
      {missingLocation ? (
        <p role="alert">
          The saved location is unavailable. Refresh locations or choose a destination.
        </p>
      ) : null}
      <Button
        isDisabled={files.length === 0 || missingLocation}
        isLoading={isSaving}
        label="Submit capture"
        type="submit"
        variant={files.length === 0 ? "secondary" : "primary"}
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
            photos.clearResult();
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
    </form>
  );
}

class UnavailableCaptureError extends Error {}

async function loadCapture(
  id: string,
  getAuthHeaders: AuthHeadersProvider,
): Promise<CaptureResource> {
  const response = await fetchCatalogueDetail("/api/bottle-captures", id, await getAuthHeaders());
  if (response.status === 404 || response.status === 403)
    throw new UnavailableCaptureError("This capture is unavailable.");
  if (!response.ok) throw new Error("Capture details could not be refreshed.");
  const payload: unknown = await response.json();
  const capture = captureResourceSchema.parse(candidateProperty(payload, "data"));
  if (capture.id !== id) throw new Error("The requested capture could not be loaded.");
  return capture;
}

type CaptureDetailLoad =
  | { readonly status: "ready"; readonly data: CaptureResource }
  | { readonly status: "loading" | "failed"; readonly data: CaptureResource | null }
  | { readonly status: "unavailable"; readonly data: null };

// The visible review owns its read, even when another view began the write.
function useCaptureDetail(
  id: string,
  getAuthHeaders: AuthHeadersProvider,
  {
    summary,
    listed,
    opened = true,
    linkRevision,
  }: {
    readonly summary?: CaptureSummary;
    readonly listed?: boolean;
    readonly opened?: boolean;
    readonly linkRevision?: number;
  },
) {
  const { reviewStatus, forgetReview } = useCaptureReviews();
  const { pending, dirty } = reviewStatus(id);
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ auth: AuthHeadersProvider; load: CaptureDetailLoad } | null>(
    null,
  );
  const load = state?.auth === getAuthHeaders ? state.load : null;
  const refresh = () => {
    setVersion((current) => current + 1);
  };
  const currentLoad = useEffectEvent(() => load);
  // The page only tracks processing it has seen. A detail can be newer.
  const tracked =
    listed === true && summary !== undefined && isProcessingCaptureStatus(summary.status);
  useLayoutEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const setLoad = (next: CaptureDetailLoad) => {
      setState({ auth: getAuthHeaders, load: next });
    };
    void (async () => {
      if (!opened) {
        setState(null);
        return;
      }
      // A remounted view can show locked details. Otherwise wait for settlement.
      const last = currentLoad();
      const previous = last?.data ?? null;
      if (pending && previous !== null) return;
      if (last?.status !== "failed" && last?.status !== "unavailable")
        setLoad({ status: "loading", data: previous });
      try {
        const data = await loadCapture(id, getAuthHeaders);
        if (!active) return;
        setLoad({ status: "ready", data });
        if (!tracked && isProcessingCaptureStatus(data.status)) timer = setTimeout(refresh, 5000);
      } catch (error) {
        if (!active) return;
        if (error instanceof UnavailableCaptureError) {
          forgetReview(id);
          setLoad({ status: "unavailable", data: null });
        } else setLoad({ status: "failed", data: previous });
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    id,
    getAuthHeaders,
    linkRevision,
    summary?.status,
    summary?.updatedAt,
    summary?.errorMessage,
    listed,
    tracked,
    opened,
    pending,
    version,
    forgetReview,
  ]);
  const message =
    load?.status === "unavailable"
      ? "This capture is unavailable."
      : load?.status === "failed"
        ? "Capture details could not be refreshed."
        : "";
  return { load, refresh, pending, dirty, message };
}

function LinkedCaptureReview({
  destination,
  locations,
  link,
  onShowAll,
  getAuthHeaders,
  writableSiteIds,
  onOpenBottle,
  onImport,
  onSaveReview,
}: Pick<
  CaptureAreaProps,
  "getAuthHeaders" | "writableSiteIds" | "onOpenBottle" | "onImport" | "onSaveReview"
> & {
  readonly destination: CaptureDestination;
  readonly locations: readonly LocationItem[];
  readonly link: CaptureLink;
  readonly onShowAll: () => void;
}): ReactElement {
  const {
    load,
    refresh,
    pending: busy,
    dirty,
    message,
  } = useCaptureDetail(link.id, getAuthHeaders, { linkRevision: link.revision });
  const capture = load?.data;
  const canReview = capture?.status === "needs_review" || capture?.status === "failed";
  return (
    <section className="workspace linked-capture" aria-label="Linked photo capture">
      <a
        href="?area=captures"
        onClick={(event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onShowAll();
        }}
      >
        All captures
      </a>
      <h2>{capture ? captureTitle(capture) : "Photo capture"}</h2>
      {!capture && !message ? <p role="status">Loading capture details…</p> : null}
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
          {canReview || dirty ? (
            <CaptureReview
              locations={locations}
              destination={destination(capture)}
              capture={capture}
              getAuthHeaders={getAuthHeaders}
              canWrite={writableSiteIds.has(capture.siteId)}
              disabled={load?.status !== "ready" || !canReview}
              onImport={onImport}
              onSaveReview={onSaveReview}
            />
          ) : null}
        </>
      ) : null}
      <Button variant="ghost" label="Refresh capture details" isDisabled={busy} onClick={refresh} />
    </section>
  );
}

function PhotoPicker({
  photos,
  onFirstPhoto,
}: {
  readonly onFirstPhoto: () => void;
  readonly photos: ReturnType<typeof useCapturePhotos>;
}): ReactElement {
  const [fileSelectionMessage, setFileSelectionMessage] = useState<string | null>(null);
  const { files } = photos;

  const cameraRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function selectFiles(input: HTMLInputElement) {
    const selected = [...(input.files ?? [])];
    const result = mergeCaptureFiles(files, selected);
    setFileSelectionMessage(
      result.rejectedCount === 0
        ? null
        : result.rejectedCount === 1
          ? `Only ${MAX_CAPTURE_FILES} photos can be attached. 1 extra file was not added.`
          : `Only ${MAX_CAPTURE_FILES} photos can be attached. ${result.rejectedCount} extra files were not added.`,
    );
    if (files.length === 0 && result.files.length > 0) onFirstPhoto();
    photos.select(result.files);
    input.value = "";
  }

  return (
    <>
      <div className="capture-file-control">
        <div>
          <label htmlFor="capture-bottle-photos">
            Bottle photos <span>· Required</span>
          </label>
          <p id="capture-bottle-photos-description">
            Front, back or detail of the same wine. {files.length} of {MAX_CAPTURE_FILES} selected.
          </p>
        </div>
        <div className="capture-sources">
          <Button
            label="Take photo"
            icon={<CellarIcon name="camera" />}
            variant={files.length === 0 ? "primary" : "secondary"}
            isDisabled={files.length >= MAX_CAPTURE_FILES}
            onClick={() => {
              cameraRef.current?.click();
            }}
          />
          <input
            ref={cameraRef}
            aria-label="Take a label photo"
            type="file"
            capture="environment"
            accept="image/*"
            tabIndex={-1}
            className="capture-file-input"
            onChange={(event) => {
              selectFiles(event.currentTarget);
            }}
          />
          <Button
            isDisabled={files.length >= MAX_CAPTURE_FILES}
            icon={<CellarIcon name="photo" />}
            label={files.length === 0 ? "Choose bottle photos" : "Add more bottle photos"}
            onClick={() => {
              fileInputRef.current?.click();
            }}
          />
        </div>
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
            selectFiles(event.currentTarget);
          }}
        />
      </div>
      {fileSelectionMessage === null || files.length < MAX_CAPTURE_FILES ? null : (
        <Banner role="alert" status="warning" title={fileSelectionMessage} />
      )}
      {files.length === 0 ? null : (
        <ul className="photo-list" aria-label="Selected bottle photos">
          {files.map((file) => (
            <SelectedPhoto
              file={file}
              key={`${file.name}-${file.size}-${file.type}-${file.lastModified}`}
              onRemove={() => {
                photos.remove(file);
              }}
            />
          ))}
        </ul>
      )}
      <p className="field-hint">
        {photos.recoveryMessage ??
          "Unfinished photos can be recovered in this tab for up to 24 hours."}
      </p>
    </>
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
  focusQueue,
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
  destination,
  locations,
  writableSiteIds,
  onDelete,
  onOpenBottle,
  onImport,
  onSaveReview,
  onRetry,
}: {
  readonly focusQueue: boolean;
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
  readonly destination: CaptureDestination;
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
  const { resumeReviews, forgetReview } = useCaptureReviews();
  const [opened, setOpened] = useState<ReadonlyMap<string, CaptureSummary>>(resumeReviews);
  const [deletingCapture, setDeletingCapture] = useState<CaptureSummary | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const sectionHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusQueue) {
      sectionHeadingRef.current?.focus();
      sectionHeadingRef.current?.scrollIntoView?.({ block: "start" });
    }
  }, [focusQueue, view]);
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
          <h3 id="capture-queue" ref={sectionHeadingRef} tabIndex={-1}>
            {actualView === "all" ? "All captures" : "Action needed"}
          </h3>
          <p>
            {counts.actionable === 0
              ? "No captures need action."
              : `${counts.actionable} capture${counts.actionable === 1 ? " needs" : "s need"} action.`}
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
              destination={destination}
              onOpenBottle={onOpenBottle}
              onImport={onImport}
              onSaveReview={onSaveReview}
              onRequestDelete={(target, trigger) => {
                deleteTriggerRef.current = trigger;
                setDeletingCapture(target);
              }}
              onOpenedChange={(isOpen) => {
                if (!isOpen) forgetReview(capture.id);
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
          description={`${photoDate(deletingCapture)} · ${destination(deletingCapture)} · ${deletingCapture.id}. This permanently removes the capture, its images and processing history. This action cannot be undone.`}
          fallbackFocus={() => sectionHeadingRef.current}
          failureMessage="Delete failed. Try again."
          isOpen
          returnFocusRef={deleteTriggerRef}
          title="Delete this capture?"
          onAction={async () => {
            const deletedId = deletingCapture.id;
            const deleted = await onDelete(deletedId);
            if (deleted) {
              forgetReview(deletedId);
              setOpened((current) => {
                const next = new Map(current);
                next.delete(deletedId);
                return next;
              });
            }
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

// oxlint-disable-next-line complexity -- The card keeps selected detail, review drafts, pending actions, and their accessibility feedback together.
function CaptureCard({
  canWrite,
  capture,
  destination,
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
  readonly destination: CaptureDestination;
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
  const {
    load: detailLoad,
    refresh,
    dirty: hasUnsavedReview,
    pending: isReviewBusy,
    message,
  } = useCaptureDetail(capture.id, getAuthHeaders, { summary: capture, listed, opened });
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
      const started = await onRetry(capture.id);
      setRetryState(started ? "idle" : "failed");
      if (started && opened && !listed) refresh();
    } catch {
      setRetryState("failed");
    } finally {
      retryPendingRef.current = false;
    }
  }

  const retryButton =
    canWrite && (canReview || queuedStartUnconfirmed) ? (
      <Button
        isDisabled={actionsDisabled || hasUnsavedReview || isReviewBusy}
        isLoading={retryState === "pending"}
        label="Retry"
        variant={status === "needs_review" ? "ghost" : "secondary"}
        onClick={() => {
          void retry();
        }}
      />
    ) : null;

  return (
    <article
      className={`capture-card capture-${status}`}
      data-capture-id={capture.id}
      tabIndex={-1}
    >
      <div className="card-title">
        <div>
          <h3>{detail === null ? photoDate(capture) : captureTitle(detail)}</h3>
          <p>{destination(capture)}</p>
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
        {detail === null ? null : (
          <div>
            <dt>Candidate</dt>
            <dd>{candidateLabel(detail.reviewCandidate ?? detail.latestRun?.importCandidate)}</dd>
          </div>
        )}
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
        variant={opened ? "ghost" : "secondary"}
        label={opened ? "Close details" : canReview ? "Review capture" : "View capture details"}
        isDisabled={opened && (hasUnsavedReview || isReviewBusy || retryState === "pending")}
        onClick={() => {
          onOpenedChange(!opened);
        }}
      />
      {detailLoad?.status === "loading" && detail === null ? (
        <p role="status">Loading capture details…</p>
      ) : null}
      {message ? (
        <Banner
          status="warning"
          title={message}
          endContent={<Button label="Retry capture details" onClick={refresh} />}
        />
      ) : null}
      {detail !== null && (canReview || hasUnsavedReview || isReviewBusy) ? (
        <CaptureReview
          locations={locations}
          destination={destination(detail)}
          capture={detail}
          getAuthHeaders={getAuthHeaders}
          canWrite={canWrite}
          disabled={retryState === "pending" || !canReview || !detailIsCurrent}
          onImport={onImport}
          onSaveReview={onSaveReview}
        />
      ) : null}
      {opened && detail !== null ? (
        <AddedBottles capture={detail} onOpenBottle={onOpenBottle} />
      ) : null}
      {status === "needs_review" ? null : retryButton}
      {canWrite && deletable ? (
        <details className="action-disclosure">
          <summary>Manage capture</summary>
          <div className="card-actions">
            {status === "needs_review" ? retryButton : null}
            <Button
              isDisabled={actionsDisabled || isReviewBusy}
              label="Delete capture"
              className="delete-trigger"
              variant="ghost"
              onClick={(event: MouseEvent<HTMLButtonElement>) => {
                onRequestDelete(capture, event.currentTarget);
              }}
            />
          </div>
        </details>
      ) : null}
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

const photoTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function photoDate(capture: CaptureSummary | CaptureResource): string {
  const date = new Date(capture.createdAt);
  return Number.isNaN(date.getTime()) ? `Photos · ${capture.id.slice(-8)}` : photoTime.format(date);
}

function captureTitle(capture: CaptureResource): string {
  const candidate = candidateLabel(capture.reviewCandidate ?? capture.latestRun?.importCandidate);
  return candidate === "No candidate yet" ? photoDate(capture) : candidate;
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
