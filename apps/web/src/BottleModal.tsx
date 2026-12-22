/* oxlint-disable import/max-dependencies -- One immutable bottle action owns its fields, evidence, and draft lifecycle. */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { useForm } from "react-hook-form";
import { formatWineLabel, hasWineIdentity } from "../shared/wine-identity.ts";
import { wineOptionLabel, type WineOption } from "../shared/wine-options.ts";
import {
  BrandAndGrapes,
  BottleFactFields,
  BottleStorageFields,
  WineIdentityFields,
  WineReferenceFields,
} from "./BottleActionFields.tsx";
import { AwardFields, CriticReviewFields } from "./BottleMetadataFields.tsx";
import { DestructiveActionDialog } from "./DestructiveActionDialog.tsx";
import {
  clearBottleDraft,
  recoverBottleDraft,
  storeBottleDraft,
  type BottleDraft,
} from "./bottle-draft.ts";
import { clearIntakeDetails, storeIntakeDetails } from "./capture-recovery.ts";
import { useDelivery } from "./Delivery.tsx";
import { AllocationFields } from "./AllocationFields.tsx";
import { initialAllocation, manualAllocation } from "./allocation-draft.ts";
import { missingBottleLocation } from "./bottle-location.ts";
import { BottleEditReview } from "./BottleEditReview.tsx";
import type { EditDraft } from "./bottle-review.ts";
import { BlendImpact, BottleChanges } from "./BottleChanges.tsx";
import { useWineMatches, WineMatches, WineComparison } from "./WineMatches.tsx";
import { WineRecordPicker } from "./WineRecordPicker.tsx";
import {
  awardInputsForItem,
  criticReviewInputsForItem,
  validateAwards,
  validateCriticReviews,
  type AwardDraft,
  type AwardErrors,
  type ReviewErrors,
} from "./bottle-metadata.ts";
import {
  bottleFormSubmission,
  type BottleFormAction,
  type BottleModalSubmit,
  type BottleModalSubmitResult,
  type BottleModalFailure,
} from "./bottle-payload.ts";
import {
  formStateForItem,
  initialFormState,
  parseOptionalYear,
  type CriticReviewInput,
  type FormState,
  type LocationItem,
  type SiteItem,
} from "./inventory-model.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";

export type { BottleModalSubmit, BottleModalSubmitResult } from "./bottle-payload.ts";

type BottleModalProps = {
  readonly action: BottleFormAction;
  readonly isSaving: boolean;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly onDismiss?: () => void;
  readonly onClose: (siteId: string) => void;
  readonly onSubmit: (input: BottleModalSubmit) => Promise<BottleModalSubmitResult>;
};

export function bottleActionTitle(kind: BottleFormAction["kind"]): string {
  switch (kind) {
    case "add":
      return "Add bottle";
    case "move":
      return "Move bottle";
    case "edit-bottle":
      return "Edit bottle facts";
    case "correct-wine":
      return "Correct shared wine";
    case "reassign":
      return "Reassign this bottle";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function saveLabel(kind: BottleFormAction["kind"], unidentified: boolean): string {
  if (unidentified) return "Save as unidentified wine";
  switch (kind) {
    case "add":
      return "Save bottle";
    case "move":
      return "Move bottle";
    case "edit-bottle":
      return "Save bottle facts";
    case "correct-wine":
      return "Save wine corrections";
    case "reassign":
      return "Reassign bottle";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function actionDefaults(action: BottleFormAction): FormState {
  if (action.kind === "add") return action.form;
  if (action.kind === "reassign")
    return { ...initialFormState, siteId: action.item.siteId, site: action.item.siteName };
  return formStateForItem(action.item);
}

function fieldsForAction(
  action: BottleFormAction,
  form: FormState,
  locations: readonly LocationItem[],
  wine: WineOption | undefined,
  retryUnchanged: boolean,
  defaults: FormState,
) {
  const { kind } = action;
  const storage = kind === "add" || kind === "move";
  const picker = kind === "add" || kind === "reassign";
  const wineEditable = wine === undefined && (picker || kind === "correct-wine");
  const wineFacts = {
    wineryName: form.wineryName,
    brandName: form.brandName,
    designation: form.designation,
    grapeVarieties: form.grapeVarieties,
    appellation: form.appellation,
    vintageYear: parseOptionalYear(form.vintageYear),
    vintageStatus: form.vintageStatus,
  };
  const unidentified = wineEditable && !hasWineIdentity(wineFacts);
  const originalForm = ["correct-wine", "edit-bottle"].includes(kind) ? defaults : undefined;

  return {
    newWine: kind === "add" && wineEditable,
    showNotes: [
      defaults.position,
      defaults.bottleNotes,
      defaults.bottleNumber,
      defaults.lotCode,
      defaults.barcode,
    ].some(Boolean),

    wineEditable,
    wineFacts,
    unidentified,
    originalForm,
    storage,
    missingLocation:
      storage &&
      !retryUnchanged &&
      missingBottleLocation(form.siteId, form.storageLocationId, locations),
    bottle: ["add", "edit-bottle"].includes(kind),
    picker,
    matchWine: !retryUnchanged && picker && wineEditable ? wineFacts : undefined,
    excludedId: kind === "reassign" ? action.item.wineVintageId : undefined,
  };
}

export function BottleModal(props: BottleModalProps): ReactElement {
  const { action, sites, onClose, onDismiss, isSaving } = props;
  const [recovery] = useState(() =>
    action.kind === "add" && action.scope !== undefined
      ? recoverBottleDraft(action.scope, sites)
      : undefined,
  );
  const [resumed, setResumed] = useState(false);
  const site = sites.find(({ id, role }) => id === recovery?.form.siteId && role !== "viewer");
  const promptLostAccess = recovery !== undefined && !resumed && site === undefined;
  useLayoutEffect(() => {
    if (promptLostAccess) onDismiss?.();
  }, [promptLostAccess, onDismiss]);
  if (promptLostAccess) return <></>;
  if (recovery !== undefined && site !== undefined && !resumed) {
    const dismiss = (open: boolean) => {
      if (!open && !isSaving) onDismiss?.();
    };
    return (
      <Dialog
        aria-label="Resume bottle draft?"
        isOpen
        width="min(440px, calc(100vw - 32px))"
        onOpenChange={dismiss}
      >
        <DialogHeader title="Resume bottle draft?" onOpenChange={dismiss} />
        <p>You have an unfinished addition for {site.name} in this tab.</p>
        {recovery.operationId === undefined ? null : (
          <p>
            The last save was unconfirmed. Resume and save again to check the same addition.
            Discarding ends this retry without removing any saved bottles.
          </p>
        )}
        <div className="dialog-actions">
          <Button
            label="Resume draft"
            isDisabled={isSaving}
            variant="primary"
            onClick={() => {
              setResumed(true);
            }}
          />
          <Button
            label="Discard draft"
            isDisabled={isSaving}
            variant="destructive"
            onClick={() => {
              onClose(site.id);
            }}
          />
        </div>
      </Dialog>
    );
  }
  return <BottleForm {...props} recovery={resumed ? recovery : undefined} />;
}

function initialDraft(action: BottleFormAction, recovery?: BottleDraft) {
  const sharedItem = action.kind === "correct-wine" ? action.item : undefined;
  const originalReviews = criticReviewInputsForItem(sharedItem);
  const originalAwards = awardInputsForItem(sharedItem);
  const form = recovery?.form ?? actionDefaults(action);
  // The former year selector allowed incomplete drafts. Never rewrite a pending operation.
  const incompleteYear =
    action.kind === "add" &&
    recovery?.operationId === undefined &&
    form.vintageStatus === "year" &&
    form.vintageYear.trim() === "";
  return {
    draftAction: action,
    defaults: incompleteYear ? { ...form, vintageStatus: "unknown" as const } : form,
    originalReviews,
    originalAwards,
    criticReviews: recovery?.criticReviews ?? originalReviews,
    awards: recovery?.awards ?? originalAwards,
    wine: recovery === undefined && action.kind === "add" ? action.wine : recovery?.wine,
  };
}

function useBottleDraft({
  action,
  draft,
  sites,
  recovery,
  dirty,
  isBusy,
  onDismiss,
}: {
  readonly action: BottleFormAction;
  readonly draft: BottleDraft;
  readonly sites: readonly SiteItem[];
  readonly recovery: BottleDraft | undefined;
  readonly dirty: boolean;
  readonly isBusy: boolean;
  readonly onDismiss: (() => void) | undefined;
}) {
  const scope = action.kind === "add" ? action.scope : undefined;
  const [retryOperationId, setRetryOperationId] = useState(recovery?.operationId);
  const retryUnchanged = retryOperationId !== undefined;
  const [storageFailed, setStorageFailed] = useState(false);
  const { siteId } = draft.form;
  const previousSite = useRef(siteId);
  const transferred = useRef(false);
  const hasUnsavedChanges = recovery !== undefined || retryUnchanged || dirty;

  useEffect(() => {
    function warnBeforeUnload(event: BeforeUnloadEvent): void {
      event.preventDefault();
    }
    if (hasUnsavedChanges) window.addEventListener("beforeunload", warnBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
    };
  }, [hasUnsavedChanges]);

  function persistCurrent(form: FormState): void {
    if (scope !== undefined && !retryUnchanged) {
      // Once the full review owns recovery, never also restore its starting quantities.
      const stored = storeBottleDraft(scope, { ...draft, form });
      if (stored && !transferred.current && action.kind === "add" && action.intake) {
        clearIntakeDetails(scope);
        transferred.current = true;
      }
      setStorageFailed(!stored);
    }
  }

  const lostAccess =
    scope !== undefined &&
    siteId !== "" &&
    !sites.some((site) => site.id === siteId && site.role !== "viewer");
  useLayoutEffect(() => {
    if (scope === undefined) return;
    if (previousSite.current !== siteId) {
      clearBottleDraft(scope, previousSite.current);
      previousSite.current = siteId;
    }
    if (lostAccess) {
      onDismiss?.();
    } else if (!isBusy) {
      if (hasUnsavedChanges) persistCurrent(draft.form);
      else {
        if (transferred.current && action.kind === "add" && action.intake) {
          setStorageFailed(!storeIntakeDetails(scope, action.intake));
          transferred.current = false;
        }
        clearBottleDraft(scope, siteId);
      }
    }
  });

  return {
    hasUnsavedChanges,
    retryUnchanged,
    retryOperationId,
    setRetryOperationId,
    storageFailed,
    lostAccess,
    persistCurrent,
  };
}

function isRepeat(action: BottleFormAction, wine: WineOption | undefined) {
  return (
    action.kind === "add" &&
    action.intake === undefined &&
    wine !== undefined &&
    action.wine === wine
  );
}

function WineChoice({
  action,
  siteId,
  wine,
  getAuthHeaders,
  onChange,
}: {
  readonly action: BottleFormAction;
  readonly siteId: string;
  readonly wine: WineOption | undefined;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly onChange: (wine?: WineOption) => void;
}): ReactElement {
  if (wine !== undefined) {
    const repeating = isRepeat(action, wine);
    return (
      <section className="selected-wine" aria-label="Selected wine details">
        <h3 title={wine.wineVintageId}>{wineOptionLabel(wine)}</h3>
        <p className="field-hint">
          Record ID <bdi>{wine.wineVintageId}</bdi>
        </p>
        {repeating ? null : (
          <>
            <p>
              Only bottle details will be saved. Choose Change wine to return to any draft wine
              facts, reviews or awards.
            </p>
            <WineComparison match={wine} getAuthHeaders={getAuthHeaders} />
          </>
        )}
        <Button
          label="Change wine"
          onClick={() => {
            onChange();
          }}
        />
      </section>
    );
  }
  const picker = (
    <WineRecordPicker
      siteId={siteId}
      selected=""
      getAuthHeaders={getAuthHeaders}
      excludedId={action.kind === "reassign" ? action.item.wineVintageId : undefined}
      label="Wine record"
      allowNew
      onChange={(_id, option) => {
        onChange(option);
      }}
    />
  );
  return action.kind === "add" ? <WineSearch>{picker}</WineSearch> : picker;
}

function WineSearch({ children }: { readonly children: ReactElement }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="form-section"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>Search wines</summary>
      {open ? children : null}
    </details>
  );
}

function useManualAllocation(
  values: FormState,
  recovery: BottleDraft | undefined,
  action: BottleFormAction,
) {
  const delivery = useDelivery();
  const [originalAllocation] = useState(
    () =>
      recovery?.allocation ??
      initialAllocation(
        recovery === undefined && action.kind === "add"
          ? action.intake === undefined
            ? delivery
            : (action.intake.delivery ?? {})
          : {},
      ),
  );
  const [allocation, setAllocation] = useState(originalAllocation);
  const legacyOperationId = recovery?.allocation === undefined ? recovery?.operationId : undefined;
  const { group, plan } = manualAllocation(
    allocation,
    values,
    values.bottleNumber,
    values.bottleNotes,
  );

  return {
    allocation,
    setAllocation,
    group,
    plan,
    allocationChanged: allocation !== originalAllocation,
    invalidSplit: action.kind === "add" && plan.total > 0 && plan.problem !== undefined,
    legacyOperationId,
  };
}

function BottleForm({
  action,
  recovery,
  onDismiss,
  isSaving,
  getAuthHeaders,
  locations,
  sites,
  onClose,
  onSubmit,
}: BottleModalProps & { readonly recovery: BottleDraft | undefined }): ReactElement {
  // Only an explicit review advances the original facts of an open edit.
  const [initial, setInitial] = useState(() => initialDraft(action, recovery));
  const { draftAction, defaults, originalReviews, originalAwards } = initial;
  const [criticReviews, setCriticReviews] = useState<readonly CriticReviewInput[]>(
    initial.criticReviews,
  );
  const [awards, setAwards] = useState<readonly AwardDraft[]>(initial.awards);
  const [wine, setWine] = useState(initial.wine);
  const [reviewErrors, setReviewErrors] = useState<readonly ReviewErrors[]>([]);
  const [awardErrors, setAwardErrors] = useState<readonly AwardErrors[]>([]);
  const [failure, setFailure] = useState<BottleModalFailure>();
  const [isDiscardOpen, setIsDiscardOpen] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const pendingRef = useRef(false);
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const isBusy = isSaving || isPending;
  const {
    control,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { isDirty },
  } = useForm<FormState>({ defaultValues: defaults });
  const values = watch();
  const { conflict, locked } = reviewState(failure);
  const {
    allocation,
    setAllocation,
    group,
    plan,
    invalidSplit,
    allocationChanged,
    legacyOperationId,
  } = useManualAllocation(values, recovery, draftAction);
  const reviewsChanged = JSON.stringify(criticReviews) !== JSON.stringify(originalReviews);
  const awardsChanged = JSON.stringify(awards) !== JSON.stringify(originalAwards);

  const {
    hasUnsavedChanges,
    retryUnchanged,
    retryOperationId,
    setRetryOperationId,
    storageFailed,
    lostAccess,
    persistCurrent,
  } = useBottleDraft({
    action: draftAction,
    draft: { form: values, wine, criticReviews, awards, allocation },
    sites,
    recovery,
    dirty: [isDirty, allocationChanged, wine !== undefined, reviewsChanged, awardsChanged].some(
      Boolean,
    ),
    isBusy,
    onDismiss,
  });
  const fields = fieldsForAction(draftAction, values, locations, wine, retryUnchanged, defaults);
  const controlsDisabled = isBusy || isDiscardOpen;
  const fieldsDisabled = [controlsDisabled, retryUnchanged, locked].some(Boolean);
  const legacyRetry = retryUnchanged && retryOperationId === legacyOperationId;

  const lookup = useWineMatches(values.siteId, fields.matchWine, getAuthHeaders, {
    excludedId: fields.excludedId,
  });
  const saveDisabled = [
    fields.newWine && lookup.state === "checking",
    controlsDisabled,
    locked,
    fields.missingLocation,
    invalidSplit,
  ].some(Boolean);
  const { wineEditable, wineFacts, unidentified, originalForm } = fields;
  const adding = draftAction.kind === "add";
  const newWine = fields.newWine;
  function saveVariant() {
    return newWine && !retryUnchanged && lookup.state !== "clear" ? "secondary" : "primary";
  }
  function revealErrors(): void {
    if (advancedRef.current !== null) advancedRef.current.open = true;
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>("[data-repeatable-error='true'], [aria-invalid='true']")
        ?.focus();
    });
  }

  const submit = handleSubmit(async (current) => {
    const validateReviews = wineEditable && (draftAction.kind !== "correct-wine" || reviewsChanged);
    const validateAwardRows =
      wineEditable && (draftAction.kind !== "correct-wine" || awardsChanged);
    const reviewsResult = validateCriticReviews(validateReviews ? criticReviews : []);
    const awardsResult = validateAwards(validateAwardRows ? awards : []);
    setReviewErrors(reviewsResult.errors);
    setAwardErrors(awardsResult.errors);
    if (!reviewsResult.ok || !awardsResult.ok) {
      revealErrors();
      return;
    }
    const evidence = {
      allowUnidentified: unidentified,
      ...(validateReviews ? { criticReviews: reviewsResult.values } : {}),
      ...(validateAwardRows ? { awards: awardsResult.values } : {}),
    };
    persistCurrent(current);
    const submission = bottleFormSubmission(draftAction, current, evidence, wine);

    const result = await onSubmit(
      submission.kind === "add"
        ? {
            ...submission,
            ...(legacyRetry || plan.allocation === undefined
              ? {}
              : { allocation: plan.allocation }),
            ...(retryOperationId === undefined ? {} : { expectedOperationId: retryOperationId }),
          }
        : submission,
    );
    if (!result.ok) {
      setFailure(result);
      setRetryOperationId(result.retryOperationId);
    } else if (draftAction.kind !== "add") onClose(current.siteId);
  }, revealErrors);

  const saveArea = useRef<HTMLDivElement>(null);
  function applyReview(draft: EditDraft, selected: WineOption | undefined) {
    if (!conflict || draftAction.kind === "add") return;
    const next = initialDraft({ kind: draftAction.kind, item: conflict.latest });
    conflict.load();
    setInitial(next);
    reset(next.defaults);
    reset(draft.form, { keepDefaultValues: true });
    setCriticReviews(draft.criticReviews);
    setAwards(draft.awards);
    setWine(selected);
    setFailure(undefined);
    requestAnimationFrame(() => saveArea.current?.focus());
  }
  async function retryRead() {
    if (!failure?.retryRead || pendingRef.current) return;
    pendingRef.current = true;
    setIsPending(true);
    try {
      setFailure(await failure.retryRead());
    } finally {
      pendingRef.current = false;
      setIsPending(false);
    }
  }

  function discard(): void {
    failure?.conflict?.load();
    onClose(values.siteId);
  }

  async function save(): Promise<void> {
    if (pendingRef.current || saveDisabled) return;
    pendingRef.current = true;
    setIsPending(true);
    setFailure(undefined);
    try {
      await submit();
    } catch {
      setFailure({
        ok: false,
        message:
          "The change could not be confirmed. Your details are still here. Check your connection and try again.",
      });
    } finally {
      pendingRef.current = false;
      setIsPending(false);
    }
  }

  const wineChoice = fields.picker ? (
    <WineChoice
      action={draftAction}
      siteId={values.siteId}
      wine={wine}
      getAuthHeaders={getAuthHeaders}
      onChange={setWine}
    />
  ) : null;

  function renderWineFields() {
    return (
      <>
        <WineIdentityFields
          adding={adding}
          control={control}
          originalForm={originalForm}
          setValue={setValue}
          watch={watch}
        />
        {adding && unidentified ? null : (
          <p className="field-hint">Catalogue title: {formatWineLabel(wineFacts)}</p>
        )}
        {draftAction.kind === "add" ? null : (
          <BlendImpact
            original={draftAction.item}
            grapes={values.grapeVarieties}
            reassign={draftAction.kind === "reassign"}
          />
        )}
        {unidentified ? (
          <p className="field-hint">
            Enter a winery or brand and a name, grape or appellation. You can also identify this
            wine later.
          </p>
        ) : null}
        {fields.matchWine ? (
          <WineMatches
            lookup={lookup}
            wine={wineFacts}
            getAuthHeaders={getAuthHeaders}
            disabled={controlsDisabled}
            onSelect={setWine}
          />
        ) : null}
        <div className={adding ? "wine-tools" : "form-stack"}>
          <details ref={advancedRef} className="form-section">
            <summary>{adding ? "More wine details" : "Wine reference and evidence"}</summary>
            {adding ? <BrandAndGrapes control={control} watch={watch} setValue={setValue} /> : null}
            <p className="field-hint">
              Add origin, style, drinking advice, label text, sources, reviews and awards.
            </p>
            <WineReferenceFields control={control} originalForm={originalForm} />
            <CriticReviewFields
              errors={reviewErrors}
              reviews={criticReviews}
              onChange={(next) => {
                setCriticReviews(next);
                setReviewErrors([]);
              }}
            />
            <AwardFields
              errors={awardErrors}
              awards={awards}
              onChange={(next) => {
                setAwards(next);
                setAwardErrors([]);
              }}
            />
          </details>
          {newWine ? wineChoice : null}
        </div>
      </>
    );
  }

  function changeOpen(open: boolean): void {
    if (open || pendingRef.current || controlsDisabled) return;
    if (hasUnsavedChanges) setIsDiscardOpen(true);
    else if (onDismiss === undefined) onClose(values.siteId);
    else onDismiss();
  }

  if (lostAccess) return <></>;
  return (
    <>
      <Dialog
        aria-label={bottleActionTitle(draftAction.kind)}
        isOpen
        maxHeight="calc(100dvh - 32px)"
        purpose="form"
        width="min(920px, calc(100vw - 32px))"
        onOpenChange={changeOpen}
      >
        <DialogHeader title={bottleActionTitle(draftAction.kind)} onOpenChange={changeOpen} />
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!adding) void save();
          }}
        >
          {retryUnchanged ? (
            <p>Save again to check the same addition. Discarding the draft ends this retry.</p>
          ) : null}
          {storageFailed ? (
            <p role="status">This draft is only available until the page reloads.</p>
          ) : null}
          {conflict && draftAction.kind !== "add" ? (
            <BottleEditReview
              kind={draftAction.kind}
              original={draftAction.item}
              latest={conflict.latest}
              draft={{ form: values, criticReviews, awards }}
              target={wine}
              getAuthHeaders={getAuthHeaders}
              onApply={applyReview}
              onDiscard={() => {
                setIsDiscardOpen(true);
              }}
            />
          ) : null}
          <fieldset
            className="form-stack bottle-form-fields"
            data-adding={adding || undefined}
            disabled={fieldsDisabled}
          >
            <ActionExplanation action={draftAction} reviewing={locked} />
            {newWine ? null : wineChoice}
            {wineEditable ? renderWineFields() : null}
            {fields.storage ? (
              <BottleStorageFields
                control={control}
                setValue={setValue}
                watch={watch}
                locations={locations}
                sites={sites}
                adding={adding}

                onSiteChange={() => {
                  setAllocation((current) => ({
                    ...current,
                    extra: current.extra.map((split) => ({
                      ...split,
                      storageLocationId: "",
                      position: "",
                    })),
                  }));
                  setValue("position", "", { shouldDirty: true });
                  setWine(undefined);
                }}
              />
            ) : null}
            {fields.bottle ? (
              <BottleFactFields
                includePosition={adding && values.storageLocationId !== ""}
                showNotes={fields.showNotes}
                control={control}
                originalForm={originalForm}
                adding={adding}
              />
            ) : null}
            {draftAction.kind === "add" && !legacyRetry ? (
              <AllocationFields
                draft={group}
                plan={plan}
                locations={locations}
                siteId={values.siteId}
                disabled={fieldsDisabled}
                onChange={setAllocation}
              />
            ) : null}
          </fieldset>
          <div className="form-stack" ref={saveArea} tabIndex={-1}>
            <BeforeSave
              action={draftAction}
              failure={failure}
              values={values}
              reviewsChanged={reviewsChanged}
              awardsChanged={awardsChanged}
              isBusy={isBusy}
              retryRead={retryRead}
            />
            <div className="dialog-actions">
              <Button
                isDisabled={saveDisabled}
                isLoading={isBusy}
                label={saveLabel(draftAction.kind, unidentified)}
                {...(adding
                  ? {
                      type: "button" as const,
                      onClick: () => {
                        void save();
                      },
                    }
                  : { type: "submit" as const })}
                variant={saveVariant()}
              />
            </div>
          </div>
        </form>
      </Dialog>
      <DestructiveActionDialog
        actionLabel="Discard changes"
        description="Your unsaved changes will be discarded. Stored facts and evidence will stay as they are."
        failureMessage="The form could not be closed. Try again."
        isOpen={isDiscardOpen}
        title="Discard unsaved changes?"
        onAction={async () => true}
        onOpenChange={setIsDiscardOpen}
        onSuccess={discard}
      />
    </>
  );
}

function ActionExplanation({
  action,
  reviewing,
}: {
  readonly action: BottleFormAction;
  readonly reviewing: boolean;
}): ReactElement | null {
  if (reviewing) return <h3>Original draft</h3>;
  if (action.kind === "correct-wine")
    return (
      <Banner
        status="warning"
        title={`Corrections will update all ${action.item.wineBottleCount} linked ${action.item.wineBottleCount === 1 ? "bottle" : "bottles"}.`}
      />
    );
  if (action.kind === "reassign")
    return (
      <p>
        This changes only this bottle's wine assignment. The original wine, reviews, awards and
        source evidence stay with their original record. A new wine keeps measurements for grapes
        you retain.
      </p>
    );
  return null;
}

function reviewState(failure: BottleModalFailure | undefined) {
  const conflict = failure?.conflict;
  return { conflict, locked: conflict !== undefined || failure?.retryRead !== undefined };
}

function BeforeSave({
  action: draftAction,
  values,
  reviewsChanged,
  awardsChanged,
  failure,
  isBusy,
  retryRead,
}: {
  readonly action: BottleFormAction;
  readonly values: FormState;
  readonly reviewsChanged: boolean;
  readonly awardsChanged: boolean;
  readonly failure: BottleModalFailure | undefined;
  readonly isBusy: boolean;
  readonly retryRead: () => Promise<void>;
}): ReactElement {
  const { conflict, locked } = reviewState(failure);
  return (
    <>
      {" "}
      {draftAction.kind === "correct-wine" && !locked ? (
        <BottleChanges
          original={draftAction.item}
          draft={values}
          reviewsChanged={reviewsChanged}
          awardsChanged={awardsChanged}
        />
      ) : null}
      {failure && !conflict ? <Banner role="alert" status="error" title={failure.message} /> : null}
      {failure?.retryRead ? (
        <Button
          label="Retry comparison"
          isDisabled={isBusy}
          onClick={() => {
            void retryRead();
          }}
        />
      ) : null}
    </>
  );
}
