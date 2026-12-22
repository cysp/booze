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

import { initialAllocation, manualAllocation } from "./allocation-draft.ts";
import type { IntakeConfirmation } from "./useCatalogueControllers.ts";
import { IntakeWine } from "./IntakeWine.tsx";
import { useDelivery } from "./Delivery.tsx";
import { CellarIcon } from "./CellarIcon.tsx";
import type { CaptureImportAction, CaptureReviewSaveAction } from "../shared/capture-import.ts";
import { loadCapture, photoDate, UnavailableCaptureError } from "./capture-detail.ts";
import { useCaptureImage } from "./useCaptureImage.ts";
import type { CaptureLink } from "../shared/capture-link.ts";
import { isProcessingCaptureStatus } from "../shared/capture-status.ts";
import type { CaptureSummary, CaptureCounts } from "../shared/capture-read-resources.ts";
import { canUseIdPath, type AuthHeadersProvider } from "./useReadPage.ts";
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
  readonly unfinished?: boolean;
  readonly focusQueue?: boolean;
  readonly onShowAll: () => void;
  readonly onAddBottle?: () => void;
  readonly onConfirmWine?: (confirmation: IntakeConfirmation) => Promise<void>;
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
      readonly captureId?: string | undefined;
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

export function CaptureArea(props: CaptureAreaProps): ReactElement {
  const photos = useCapturePhotos(props.form.siteId);
  if (photos.restoring) return <p role="status">Checking for unfinished captures…</p>;
  const {
    linkedCapture,
    locations,
    sites,
    onShowAll,
    getAuthHeaders,
    writableSiteIds,
    onOpenBottle,
    onImport,
    onSaveReview,
  } = props;
  const destination: CaptureDestination = (capture) => storagePath(capture, locations, sites);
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
  return <CaptureWorkspace {...props} photos={photos} destination={destination} />;
}

function CaptureWorkspace({
  photos,
  unfinished = false,
  focusQueue = false,
  destination,
  onConfirmWine,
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
}: CaptureAreaProps & {
  readonly destination: CaptureDestination;
  readonly photos: ReturnType<typeof useCapturePhotos>;
}): ReactElement {
  const { resumeReviews, forgetReview } = useCaptureReviews();
  const [opened, setOpened] = useState<ReadonlyMap<string, CaptureSummary>>(resumeReviews);
  const submittedId = photos.result?.kind === "submitted" ? photos.result.captureId : undefined;
  const latest = captures.find(
    (item) =>
      item.id === submittedId && item.siteId === form.siteId && item.status === "needs_review",
  );

  function showDetails(capture: CaptureSummary, open: boolean) {
    if (!open) forgetReview(capture.id);
    if (capture.id === submittedId) photos.clearResult();
    setOpened((current) => {
      const next = new Map(current);
      if (open) next.set(capture.id, capture);
      else next.delete(capture.id);
      return next;
    });
    if (open) captureCard(capture.id)?.focus({ preventScroll: true });
  }
  const delivery = useDelivery();

  function reviewShortcut() {
    if (latest)
      return (
        <Button
          label="Review latest photos"
          variant="secondary"
          onClick={() => {
            showDetails(latest, true);
          }}
        />
      );
    if (!counts.actionable && !counts.processing) return null;
    return (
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
    );
  }

  return (
    <section className="workspace intake-workspace" aria-labelledby="capture-title">
      <div className="workspace-header">
        <div>
          <h2 id="capture-title" tabIndex={-1}>
            {writableSiteIds.size > 0 ? "Add bottles" : "Label photos"}
          </h2>
        </div>
        <div className="card-actions">
          {reviewShortcut()}
          {writableSiteIds.size > 0 &&
          delivery.deliveryId === undefined &&
          !photos.retryUnchanged ? (
            <Button
              variant="ghost"
              label="Start a delivery"
              isDisabled={isSaving}
              onClick={delivery.start}
            />
          ) : null}
        </div>
      </div>

      {unfinished && onAddBottle ? (
        <Button label="Resume bottle draft" onClick={onAddBottle} isDisabled={isSaving} />
      ) : null}
      {writableSiteIds.size === 0 ? (
        <p className="field-hint">You have read-only access to these captures.</p>
      ) : (
        <CaptureForm
          getAuthHeaders={getAuthHeaders}
          onConfirmWine={unfinished ? undefined : onConfirmWine}
          onAddBottle={unfinished ? undefined : onAddBottle}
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
        opened={opened}
        showDetails={showDetails}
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

function IntakeDelivery({
  form,
  setForm,
  locked,
}: Pick<CaptureAreaProps, "form" | "setForm"> & { readonly locked: boolean }): ReactElement | null {
  const { deliveryId, supplier, acquiredAt } = useDelivery();
  const current = form.delivery;
  if (!current && deliveryId === undefined) return null;
  const same =
    current?.deliveryId === deliveryId &&
    (current?.supplier ?? "") === supplier.trim() &&
    (current?.acquiredAt ?? "") === acquiredAt;
  const label =
    current === undefined
      ? "Outside this delivery"
      : current.deliveryId === deliveryId
        ? "Current delivery"
        : "Previous delivery";
  return (
    <div className="card-actions">
      <p className="field-hint">
        {[label, current?.supplier, current?.acquiredAt].filter(Boolean).join(" · ")}
      </p>
      {locked || same ? null : (
        <Button
          type="button"
          variant="ghost"
          label={deliveryId === undefined ? "Remove from delivery" : "Use current delivery details"}
          onClick={() => {
            setForm({
              ...form,
              delivery:
                deliveryId === undefined
                  ? undefined
                  : {
                      deliveryId,
                      supplier: supplier.trim() || undefined,
                      acquiredAt: acquiredAt || undefined,
                    },
            });
          }}
        />
      )}
    </div>
  );
}

function intakeState(
  photos: ReturnType<typeof useCapturePhotos>,
  form: CaptureFormState,
  isSaving: boolean,
  onConfirmWine: CaptureAreaProps["onConfirmWine"],
) {
  const missingPhotos = photos.reselect && photos.files.length === 0;
  const withPhotos = photos.files.length > 0 || photos.retryUnchanged || missingPhotos;
  return {
    missingPhotos,
    withPhotos,
    locked: isSaving || photos.retryUnchanged || missingPhotos,
    confirmation: form.wine && !withPhotos ? onConfirmWine : undefined,
  };
}

function CaptureForm({
  onConfirmWine,
  getAuthHeaders,
  onAddBottle,
  form,
  photos,
  sites,
  locations,
  setForm,
  isSaving,
  onSubmit,
  onCancelAddition,
}: Pick<
  CaptureAreaProps,
  "getAuthHeaders" | "form" | "sites" | "locations" | "setForm" | "isSaving" | "onSubmit"
> & {
  readonly onConfirmWine: CaptureAreaProps["onConfirmWine"];
  readonly onAddBottle: CaptureAreaProps["onAddBottle"];
  readonly photos: ReturnType<typeof useCapturePhotos>;
  readonly onCancelAddition: CaptureAreaProps["onCancelAddition"];
}): ReactElement {
  const { files } = photos;
  const [isQuantityTouched, setIsQuantityTouched] = useState(false);
  const quantityValidation = validateBottleQuantity(form.quantity);
  const missingLocation =
    !photos.retryUnchanged && missingBottleLocation(form.siteId, form.storageLocationId, locations);
  const { missingPhotos, withPhotos, locked, confirmation } = intakeState(
    photos,
    form,
    isSaving,
    onConfirmWine,
  );
  async function submitCapture(): Promise<void> {
    if (isSaving || missingLocation) return;
    if (!quantityValidation.ok) {
      setIsQuantityTouched(true);
      return;
    }
    if (!withPhotos) {
      onAddBottle?.();
      return;
    }
    if (files.length === 0) return;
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
        // Typing a note or quantity must never implicitly confirm stock.
        if (!confirmation) void submitCapture();
      }}
    >
      <fieldset className="capture-inputs intake-identity" disabled={locked}>
        <IntakeWine
          form={form}
          setForm={setForm}
          getAuthHeaders={getAuthHeaders}
          key={form.siteId}
        />
      </fieldset>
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
      {missingPhotos && !photos.retryUnchanged ? (
        <Button
          type="button"
          label="Continue without the missing photos"
          onClick={photos.clearResult}
        />
      ) : null}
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
              search: selection.siteId === form.siteId ? form.search : undefined,
              wine: selection.siteId === form.siteId ? form.wine : undefined,
              position:
                selection.storageLocationId === "" || selection.siteId !== form.siteId
                  ? ""
                  : form.position,
            });
          }}
        />
        <div className="capture-facts">
          <QuantityInput
            shortcuts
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
        <div className="intake-notes">
          <TextInput
            label="Label or bottle note"
            autoComplete="off"
            placeholder="Optional note"
            value={form.description ?? ""}
            {...(form.quantity === "1" ? {} : { description: "First bottle only" })}
            onChange={(description) => {
              setForm({ ...form, description });
            }}
          />
          <TextInput
            isDisabled={form.storageLocationId === ""}
            autoComplete="off"
            htmlName="capturePosition"
            label="Position note"
            placeholder="Row 3, slot 2"
            value={form.position}
            onChange={(position) => {
              setForm({ ...form, position });
            }}
          />
        </div>
      </fieldset>
      {missingLocation ? (
        <p role="alert">
          The saved location is unavailable. Refresh locations or choose a destination.
        </p>
      ) : null}
      <IntakeDelivery form={form} setForm={setForm} locked={locked} />
      {withPhotos ? <p className="field-hint">Sending photos adds no bottles.</p> : null}
      {confirmation ? (
        <ConfirmSelection
          form={form}
          onConfirm={confirmation}
          isSaving={isSaving}
          missingLocation={missingLocation}
          onAddBottle={onAddBottle}
        />
      ) : (
        <Button
          isDisabled={
            isSaving || missingLocation || (withPhotos ? files.length === 0 : !onAddBottle)
          }
          isLoading={isSaving}
          label={withPhotos ? "Send photos for review" : "Enter wine details"}
          type="submit"
          variant="primary"
        />
      )}
      <SubmissionStatus
        photos={photos}
        isSaving={isSaving}
        siteId={form.siteId}
        onCancelAddition={onCancelAddition}
      />
    </form>
  );
}

function ConfirmSelection({
  form,
  onConfirm,
  isSaving,
  missingLocation,
  onAddBottle,
}: Pick<CaptureAreaProps, "form" | "isSaving"> & {
  readonly onConfirm: (confirmation: IntakeConfirmation) => Promise<void>;
  readonly missingLocation: boolean;
  readonly onAddBottle: CaptureAreaProps["onAddBottle"];
}): ReactElement {
  const quantityValidation = validateBottleQuantity(form.quantity);
  const allocation = initialAllocation(form.delivery ?? {});
  const { plan } = manualAllocation(allocation, form, "", form.description ?? "");
  const pending = useRef(false);

  async function confirm() {
    if (isSaving || missingLocation || pending.current || plan.problem !== undefined) return;
    pending.current = true;
    try {
      await onConfirm({ intake: form, allocation, prepared: plan.allocation });
    } finally {
      pending.current = false;
    }
  }
  return (
    <div className="intake-confirm">
      {plan.problem !== undefined && quantityValidation.ok ? (
        <p role="alert">{plan.problem}</p>
      ) : null}
      <Button
        isDisabled={isSaving || missingLocation || plan.problem !== undefined}
        isLoading={isSaving}
        label={
          quantityValidation.ok
            ? "Add " +
              quantityValidation.value +
              (quantityValidation.value === 1 ? " bottle" : " bottles") +
              " · 750 ml"
            : "Check quantity"
        }
        type="button"
        variant="primary"
        onClick={() => {
          void confirm();
        }}
      />
      <Button
        label="Change size or add details"
        variant="ghost"
        type="button"
        isDisabled={isSaving}
        onClick={() => {
          onAddBottle?.();
        }}
      />
    </div>
  );
}

function SubmissionStatus({
  photos,
  isSaving,
  siteId,
  onCancelAddition,
}: {
  readonly photos: ReturnType<typeof useCapturePhotos>;
  readonly siteId: string;
  readonly isSaving: boolean;
  readonly onCancelAddition: CaptureAreaProps["onCancelAddition"];
}): ReactElement {
  const submitResult = photos.result;
  return (
    <>
      {submitResult === null ||
      (submitResult.kind !== "pending" && submitResult.kind !== "failed") ||
      onCancelAddition === undefined ? null : (
        <Button
          label="Start another capture"
          isDisabled={isSaving}
          type="button"
          onClick={() => {
            onCancelAddition(siteId);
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
    </>
  );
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
  const { reviewStatus, forgetReview, correctionId } = useCaptureReviews();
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
    correctionId,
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
        <p
          id="capture-bottle-photos-description"
          className={files.length === 0 ? "visually-hidden" : undefined}
        >
          Same wine · {files.length} of {MAX_CAPTURE_FILES} selected.
        </p>
        <div className="capture-sources">
          <Button
            label="Take photo"
            icon={<CellarIcon name="camera" />}
            variant="secondary"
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
            label={files.length === 0 ? "Choose photos" : "Add photos"}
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
          aria-label="Bottle photos"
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
      {files.length > 0 || photos.recoveryMessage !== null ? (
        <p className="field-hint">
          {photos.recoveryMessage ?? "Recoverable in this tab for up to 24 hours."}
        </p>
      ) : null}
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
      <span className="field-hint">{file.name}</span>
    </li>
  );
}

function hideEmptyQueue(
  focusQueue: boolean,
  view: "action" | "all",
  loading: boolean,
  visible: number,
  counts: CaptureCounts,
  writable: number,
) {
  return (
    !focusQueue &&
    view === "action" &&
    !loading &&
    visible === 0 &&
    counts.actionable + counts.processing === 0 &&
    writable > 0
  );
}

function CaptureDashboard({
  opened,
  showDetails,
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
  readonly opened: ReadonlyMap<string, CaptureSummary>;
  readonly showDetails: (capture: CaptureSummary, open: boolean) => void;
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
  const [keepQueue, setKeepQueue] = useState(false);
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
  if (
    hideEmptyQueue(
      focusQueue || keepQueue,
      actualView,
      isLoading,
      visibleCaptures.size,
      counts,
      writableSiteIds.size,
    )
  )
    return <></>;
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
                // Keep the confirmation and its focus target mounted as the last row disappears.
                setKeepQueue(true);
                setDeletingCapture(target);
              }}
              onOpenedChange={(isOpen) => {
                showDetails(capture, isOpen);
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
            if (deleted) showDetails(deletingCapture, false);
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
  const issue = currentCapture.errorMessage ?? detail?.latestRun?.errorMessage ?? "";
  const { status } = currentCapture;
  const canReview = status === "needs_review" || status === "failed";
  // A retained review or a background refresh must never take focus from the next wine.
  const cardRef = useRef<HTMLElement>(null);
  const loaded = detail !== null;
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (opened && card && document.activeElement === card)
      card.scrollIntoView?.({ block: "start" });
  }, [opened, loaded]);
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
      ref={cardRef}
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
      <div className="capture-media">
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
            <dt>{status === "imported" ? "Originally imported" : "Quantity"}</dt>
            <dd>{capture.quantity}</dd>
          </div>
          {detail === null || canReview ? null : (
            <div>
              <dt>Candidate</dt>
              <dd>{candidateLabel(detail.reviewCandidate ?? detail.latestRun?.importCandidate)}</dd>
            </div>
          )}
          {issue === "" ? null : (
            <div>
              <dt>Issue</dt>
              <dd>
                <CaptureIssue message={issue} />
              </dd>
            </div>
          )}
        </dl>
        <Button
          variant={opened ? "ghost" : "secondary"}
          label={opened ? "Close details" : canReview ? "Review capture" : "View capture details"}
          isDisabled={opened && (hasUnsavedReview || isReviewBusy || retryState === "pending")}
          onClick={() => {
            onOpenedChange(!opened);
          }}
        />
      </div>
      <ImportedCaptureReviewNotice status={status} hasUnsavedReview={hasUnsavedReview} />
      {queuedStartUnconfirmed ? (
        <p>
          Capture is saved and queued. Starting extraction could not be confirmed. Retry checks the
          same capture.
        </p>
      ) : null}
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

function CaptureIssue({ message }: { readonly message: string }): ReactElement {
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
  const preview = useCaptureImage(captureId, image.imageAssetId, getAuthHeaders, "default");
  const filename = image.originalFilename ?? "Bottle photo";
  return (
    <div className="capture-photo">
      {typeof preview === "string" ? (
        <Thumbnail alt={filename} label={filename} src={preview} />
      ) : null}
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
            {capture.voidedBottleIds?.includes(id) === true ? (
              <p>Voided · Review in Cellar tools → Receipts</p>
            ) : (
              <Button
                label={`View details for bottle ${index + 1}`}
                size="sm"
                variant="secondary"
                onClick={() => {
                  onOpenBottle({ id });
                }}
              />
            )}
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
