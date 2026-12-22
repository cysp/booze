/* oxlint-disable import/max-dependencies -- Capture review composes controls and shared catalogue contracts. */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

import type {
  CaptureImportAction,
  CaptureReviewSaveAction,
  CaptureReviewCandidate,
} from "../shared/capture-import.ts";
import {
  copiedWineNames,
  firstBottleDefaults,
  extraWineNames,
  captureReviewCandidateSchema,
  savedReviewResolvesIssue,
} from "../shared/capture-review.ts";
import { captureSummarySchema } from "../shared/capture-read-resources.ts";
import { useDelivery } from "./Delivery.tsx";
import { initialAllocation, prepareAllocation } from "./allocation-draft.ts";
import { AllocationFields } from "./AllocationFields.tsx";
import { useReviewDraft } from "./CaptureDrafts.tsx";
import { candidateIssueReason } from "../shared/catalogue-inputs.ts";
import { formatWineLabel, hasWineIdentity } from "../shared/wine-identity.ts";
import { loadWine } from "./wine-detail.ts";
import { wineOptionLabel, wineOptionSchema, type WineOption } from "../shared/wine-options.ts";
import {
  displayField,
  facts,
  fieldLabel,
  hasField,
  objectField,
  stringValues,
  validationIssues,
} from "./capture-facts.ts";
import { useWineMatches, WineMatches, WineComparison, WineDifferences } from "./WineMatches.tsx";
import { WineRecordPicker } from "./WineRecordPicker.tsx";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import { GrapeVarietiesInput } from "./GrapeVarietiesInput.tsx";
import {
  parseOptionalDecimal,
  parseOptionalVolumeMl,
  parseOptionalYear,
  storagePath,
  type CaptureResource,
  type LocationItem,
} from "./inventory-model.ts";
// oxlint-disable-next-line import/no-unassigned-import -- Vite loads the review stylesheet with the capture workspace.
import "./CaptureReview.css";

import {
  producer,
  designation,
  vintage,
  alcohol,
  size,
  originFields,
  noteFields,
  physicalFields,
  wineFields,
  bottleFields,
} from "./review-fields.ts";
const numericFields = new Map([
  ["vintageYear", parseOptionalYear],
  ["alcoholPercent", parseOptionalDecimal],
  ["drinkFromYear", parseOptionalYear],
  ["drinkToYear", parseOptionalYear],
  ["volumeMl", parseOptionalVolumeMl],
]);
type Field = readonly [string, string];

export type ReviewDraft = {
  readonly grapeVarieties: readonly string[];
  readonly wine: Readonly<Record<string, string>>;
  readonly bottle: Readonly<Record<string, string>>;
  readonly copiedNames: ReturnType<typeof copiedWineNames>;
  readonly unresolvedNumbers: readonly string[];
};

function useReviewAllocation(capture: CaptureResource, review: ReturnType<typeof useReviewDraft>) {
  const { draft } = review;
  const delivery = useDelivery();
  const allocation = review.allocation ?? {
    ...initialAllocation(capture),
    quantity: String(capture.quantity),
    storageLocationId: capture.storageLocationId ?? "",
    position: capture.positionHint ?? "",
  };
  const plan = prepareAllocation(
    allocation,
    draft.bottle["bottleNumber"] ?? "",
    draft.bottle["notes"] ?? "",
    review.allocation !== undefined,
  );
  return { allocation, plan, delivery };
}

export function CaptureReview({
  capture,
  destination = storagePath(capture, []),
  locations = [],
  getAuthHeaders,
  canWrite,
  disabled,
  onImport,
  onSaveReview,
}: {
  readonly capture: CaptureResource;
  readonly destination?: string;
  readonly locations?: readonly LocationItem[];
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly canWrite: boolean;
  readonly disabled: boolean;
  readonly onImport: CaptureImportAction;
  readonly onSaveReview: CaptureReviewSaveAction;
}): ReactElement {
  const initial = capture.reviewCandidate ?? capture.latestRun?.importCandidate;
  const original = capture.latestRun?.importCandidate;
  const summary = useMemo(
    () =>
      captureSummarySchema.parse({
        ...capture,
        imageCount: capture.images.length,
        previewImage: null,
      }),
    [capture],
  );
  const saved = useMemo(
    () => reviewDraft(capture.reviewCandidate, original, capture.intakeNote),
    [capture.reviewCandidate, original, capture.intakeNote],
  );
  const review = useReviewDraft(summary, { draft: saved, revision: capture.reviewRevision });
  const { draft, revision, dirty, pending } = review;
  const pendingRef = useRef(false);
  const correctionActions = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLElement>(null);
  const stockActions = useRef<HTMLDivElement>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState<{ readonly text: string; readonly error: boolean } | null>(
    null,
  );
  const blocked = disabled || pending || !canWrite;
  const canLoadNewerCorrections = capture.reviewRevision > revision && !blocked;
  const needsSavedCandidate = requiresDraftSave(capture, revision, draft, initial, original);
  const volumeRequired = validationIssues(original).some(
    (issue) => issue.path === "bottle.volumeMl",
  );
  const candidate = draftCandidate(draft);
  const problems = draftProblems(draft, candidate, volumeRequired);
  const invalidBottle = problems.some((problem) => problem.path[0] === "bottle");
  const invalidWine = problems.some((problem) => problem.path[0] === "wine");
  const identified = hasWineIdentity(candidate.wine);
  const needsSave = dirty || needsSavedCandidate;
  const { allocation, plan, delivery } = useReviewAllocation(capture, review);
  const canAdd = !blocked && !needsSave && !invalidBottle && plan.problem === undefined;

  function changeDraft(next: ReviewDraft): void {
    review.change(next);
    setMessage(null);
  }

  function update(section: "wine" | "bottle", key: string, value: string): void {
    const changesVintageStatus = section === "wine" && key === "vintageStatus";
    const next = {
      ...draft,
      [section]: {
        ...draft[section],
        [key]: value,
        ...(section === "wine" && key === "designation"
          ? Object.fromEntries(draft.copiedNames.map((name) => [name, value]))
          : {}),
        ...(changesVintageStatus && value !== "year" ? { vintageYear: "" } : {}),
      },
      unresolvedNumbers: draft.unresolvedNumbers.filter(
        (path) =>
          path !== `${section}.${key}` && !(changesVintageStatus && path === "wine.vintageYear"),
      ),
    };
    changeDraft(next);
  }

  async function save(): Promise<void> {
    if (blocked || !needsSave || pendingRef.current) return;
    if (problems.length > 0) {
      correctionActions.current
        ?.closest(".review-editor")
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
      setMessage({ error: true, text: "Check the highlighted fields before saving." });
      return;
    }
    pendingRef.current = true;
    const request = review.begin();
    try {
      const result = await onSaveReview(capture.id, revision, candidate);
      if (!result.ok) {
        request.failed();
        setMessage({ error: true, text: result.message });
        return;
      }
      if (correctionActions.current?.contains(document.activeElement) === true) {
        confirmation.current?.focus({ preventScroll: true });
        confirmation.current?.scrollIntoView?.({ block: "start" });
      }
      request.saved({
        draft: reviewDraft(result.reviewCandidate, original),
        revision: result.reviewRevision,
      });
      setMessage({
        error: false,
        text: "Corrections saved. Confirm adding the bottles when ready.",
      });
    } catch {
      request.failed();
      setMessage({
        error: true,
        text: "Corrections could not be confirmed saved. Your edits are still here; refresh capture status before trying again.",
      });
    } finally {
      pendingRef.current = false;
    }
  }

  async function importWine(wine?: WineOption, allowUnidentified = false): Promise<void> {
    if (!canAdd || pendingRef.current || (wine === undefined && invalidWine)) return;
    pendingRef.current = true;
    stockActions.current?.focus({ preventScroll: true });
    const request = review.begin();
    setMessage(null);
    try {
      const result = await onImport(capture.id, wine?.wineVintageId, {
        ...(wine === undefined ? {} : { expectedWine: wine }),
        ...(plan.total === capture.quantity ? {} : { quantity: plan.total }),
        ...(plan.allocation === undefined ? {} : { allocation: plan.allocation }),
        expectedReviewRevision: revision,
        ...(allowUnidentified ? { allowUnidentified: true } : {}),
      });
      if (result.ok) {
        request.imported();
        if (result.differentAllocation !== true)
          delivery.remember(
            allocation.deliveryId,
            { siteId: capture.siteId, storageLocationId: allocation.storageLocationId },
            {
              acquiredAt: allocation.acquiredAt,
              supplier: allocation.supplier,
            },
          );
      } else {
        request.failed();
        setMessage({ error: true, text: result.message });
      }
    } catch {
      request.failed();
      setMessage({
        error: true,
        text: "The import result could not be confirmed. Refresh capture status before trying again.",
      });
    } finally {
      pendingRef.current = false;
    }
  }

  function problemFor(section: "wine" | "bottle", key: string): string | undefined {
    return problems.find(({ path }) => path[0] === section && path[1] === key)?.message;
  }

  function field(section: "wine" | "bottle", [key, label]: Field): ReactElement {
    const problem = problemFor(section, key);
    const props = {
      label,
      htmlName: `${capture.id}.${section}.${key}`,
      value: draft[section][key] ?? "",
      isDisabled: blocked || (key === "vintageYear" && draft.wine["vintageStatus"] !== "year"),
      ...(problem === undefined ? {} : { status: { type: "error" as const, message: problem } }),
      onChange(value: string) {
        update(section, key, value);
      },
    };
    return ["notes", "description", "drinkingAdvice", "labelText"].includes(key) ? (
      <TextArea key={key} {...props} />
    ) : (
      <TextInput
        key={key}
        {...props}
        autoComplete="off"
        inputMode={
          key === "alcoholPercent" ? "decimal" : numericFields.has(key) ? "numeric" : "text"
        }
      />
    );
  }

  function renderAllocation(): ReactElement {
    return (
      <div>
        {canWrite && plan.total > 0 ? (
          <p className="field-hint">
            Check the photos, then confirm adding {plan.total}{" "}
            {plan.total === 1 ? "bottle" : "bottles"} to inventory.
          </p>
        ) : null}
        {review.allocation === undefined ? (
          <strong>{destination}</strong>
        ) : (
          <p className="field-hint">Original destination · {destination}</p>
        )}
        {(draft.bottle["notes"] ?? "") ? <p>First bottle only · {draft.bottle["notes"]}</p> : null}
        {canWrite ? (
          <AllocationFields
            review
            draft={allocation}
            plan={plan}
            locations={locations}
            siteId={capture.siteId}
            disabled={blocked}
            onChange={review.allocate}
          />
        ) : null}
        {review.allocation === undefined ? null : (
          <Button
            label="Reset allocation"
            variant="ghost"
            isDisabled={pending}
            onClick={() => {
              review.allocate();
            }}
          />
        )}
      </div>
    );
  }
  function renderMessage(at: "corrections" | "saved" | "import") {
    if (message === null) return null;
    const location =
      needsSave || canLoadNewerCorrections ? "corrections" : message.error ? "import" : "saved";
    if (at !== location) return null;
    return (
      <Banner
        aria-live="polite"
        status={message.error ? "error" : "success"}
        title={message.text}
      />
    );
  }
  function renderCorrections(): ReactElement {
    if (!needsSave && !canLoadNewerCorrections) return <></>;
    return (
      <div ref={correctionActions} className="review-corrections">
        {renderMessage("corrections")}
        {dirty || (canLoadNewerCorrections && review.allocation !== undefined) ? (
          <div>
            <p role="status">Unsaved corrections.</p>
            <p className="field-hint">Saving corrections does not add bottles.</p>
            {canLoadNewerCorrections ? (
              <p>
                Newer saved corrections are available. Loading them replaces your unsaved edits.
              </p>
            ) : null}
            <Button
              label={
                canLoadNewerCorrections ? "Load latest corrections" : "Discard unsaved corrections"
              }
              isDisabled={pending}
              variant="ghost"
              onClick={() => {
                editor.current?.focus();
                review.discard();
                setMessage(null);
              }}
            />
          </div>
        ) : null}
        {canWrite && needsSave ? (
          <Button
            label="Save corrections"
            isDisabled={blocked}
            isLoading={pending && needsSave}
            variant="primary"
            onClick={() => {
              void save();
            }}
          />
        ) : null}
      </div>
    );
  }

  function renderConfirmation(): ReactElement {
    return (
      <>
        {renderMessage("saved")}
        <div ref={confirmation} tabIndex={-1} className="review-destination">
          {identified && !invalidWine ? (
            <strong>
              Reviewed wine · {formatWineLabel(candidate.wine)}
              {typeof candidate.bottle.volumeMl === "number" && !invalidBottle
                ? " · " + String(candidate.bottle.volumeMl) + " mL"
                : ""}
            </strong>
          ) : null}
          {renderAllocation()}
        </div>

        {draft.bottle["volumeMl"]?.trim() === "" && !volumeRequired ? (
          <p>No size recorded. These bottles will use 750 mL by default.</p>
        ) : null}
        {invalidBottle ? (
          <p>Correct the bottle details before adding to any wine.</p>
        ) : invalidWine ? (
          <p>
            Check the highlighted wine details
            {canAdd ? " or choose an existing wine to keep its shared details" : ""}.
          </p>
        ) : needsSavedCandidate ? (
          <p>Save these details before adding this capture to inventory.</p>
        ) : null}
        {canWrite ? (
          <div
            ref={stockActions}
            className="review-actions"
            tabIndex={-1}
            role="group"
            aria-label="Confirm stock"
          >
            <CaptureWineChoice
              key={JSON.stringify([
                capture.siteId,
                capture.id,
                capture.latestRun?.id,
                capture.suggestedWineVintageId,
                revision,
                dirty,
              ])}
              editing={dirty}
              suggestedId={capture.suggestedWineVintageId}
              disabled={!canAdd}
              identified={identified}
              invalidWine={invalidWine}
              wine={candidate.wine}
              getAuthHeaders={getAuthHeaders}
              siteId={capture.siteId}
              onImport={importWine}
            />
            {renderMessage("import")}
          </div>
        ) : null}
      </>
    );
  }

  const grapeProblem = problemFor("wine", "grapeVarieties");

  return (
    <details className="capture-disclosure" open>
      <summary ref={editor}>Review wine and bottle details</summary>
      <div className="capture-review">
        <div className="review-editor">
          <CaptureEvidence
            capture={capture}
            saved={
              revision > capture.reviewRevision
                ? dirty
                  ? null
                  : candidate
                : capture.reviewCandidate
            }
          />
          <div className="field-row">
            {field("wine", producer)}
            {field("wine", designation)}
            {extraWineNames
              .filter(([key]) => !draft.copiedNames.includes(key) && key in draft.wine)
              .map((item) => field("wine", item))}
          </div>
          <div className="field-row review-measurements">
            <Selector
              label="Vintage status"
              htmlName={`${capture.id}.vintageStatus`}
              isDisabled={blocked}
              value={draft.wine["vintageStatus"] ?? "unknown"}
              options={[
                { label: "Unknown", value: "unknown" },
                { label: "Year shown", value: "year" },
                { label: "Non-vintage (explicit)", value: "non_vintage" },
              ]}
              onChange={(value: string) => {
                update("wine", "vintageStatus", value);
              }}
            />
            {field("wine", vintage)}
            {field("bottle", size)}
            {field("wine", alcohol)}
          </div>
          {identified ? null : (
            <p className="field-hint">
              To identify this wine, enter a producer or brand and a wine name, grape variety or
              appellation.
            </p>
          )}
          <div>
            <ReviewSection
              title="Brand, grapes and origin"
              invalid={
                grapeProblem !== undefined ||
                originFields.some(([key]) => problemFor("wine", key) !== undefined)
              }
              preview={[
                ...draft.grapeVarieties,
                ...facts(draft.wine, originFields).map(({ value }) => value),
              ].join(" · ")}
            >
              <div className="field-row">{originFields.map((item) => field("wine", item))}</div>
              {grapeProblem === undefined ? null : <p role="alert">{grapeProblem}</p>}
              <GrapeVarietiesInput
                disabled={blocked}
                name={`${capture.id}.wine.grapeVarieties`}
                value={draft.grapeVarieties}
                onChange={(grapeVarieties) => {
                  changeDraft({ ...draft, grapeVarieties });
                }}
              />
            </ReviewSection>
            <ReviewSection
              title="Wine notes, drinking window and sources"
              invalid={noteFields.some(([key]) => problemFor("wine", key) !== undefined)}
              preview={facts(draft.wine, noteFields)
                .map(({ label }) => label)
                .join(" · ")}
            >
              <div className="field-row">{noteFields.map((item) => field("wine", item))}</div>
            </ReviewSection>
            <ReviewSection
              title="Bottle identifiers and notes"
              invalid={physicalFields.some(([key]) => problemFor("bottle", key) !== undefined)}
              preview={facts(draft.bottle, physicalFields)
                .map(({ label, value }) => `${label} · ${value}`)
                .join(" / ")}
            >
              <div className="field-row">{physicalFields.map((item) => field("bottle", item))}</div>
            </ReviewSection>
          </div>
          {renderCorrections()}
        </div>
        {renderConfirmation()}
      </div>
    </details>
  );
}

function requiresDraftSave(
  capture: CaptureResource,
  revision: number,
  draft: ReviewDraft,
  initial: unknown,
  original: unknown,
): boolean {
  return (
    (capture.status === "failed" && capture.reviewRevision === revision) ||
    (revision === 0 && isMissing(objectField(initial, "wine"))) ||
    (capture.reviewCandidate !== null &&
      capture.reviewRevision === revision &&
      validationIssues(original).some(
        (issue) =>
          draft.copiedNames.some((key) => issue.path === `wine.${key}`) &&
          !savedReviewResolvesIssue(capture.reviewCandidate, issue.path),
      ))
  );
}

function reviewDraft(
  saved: CaptureResource["reviewCandidate"],
  original: unknown,
  intakeNote?: string | null,
): ReviewDraft {
  const candidate = saved ?? original;
  const wine = objectField(candidate, "wine");
  const bottle = objectField(candidate, "bottle");
  const unresolved = validationIssues(original).filter((issue) => {
    const [section, key] = issue.path.split(".");
    if (
      (section !== "wine" && section !== "bottle") ||
      key === undefined ||
      !numericFields.has(key)
    )
      return false;
    return saved === null
      ? !hasField(section === "wine" ? wine : bottle, key)
      : !savedReviewResolvesIssue(saved, issue.path);
  });
  function value(section: "wine" | "bottle", key: string): string {
    return (
      unresolved.find((issue) => issue.path === `${section}.${key}`)?.rawValue ??
      displayField(objectField(section === "wine" ? wine : bottle, key))
    );
  }
  const copiedNames = copiedWineNames(original, saved);
  return {
    copiedNames,
    grapeVarieties: stringValues(objectField(wine, "grapeVarieties")),
    unresolvedNumbers: unresolved.map((issue) => issue.path),
    wine: {
      ...Object.fromEntries(wineFields.map(([key]) => [key, value("wine", key)])),
      ...Object.fromEntries(
        extraWineNames.flatMap(([key]) =>
          copiedNames.includes(key)
            ? [[key, value("wine", "designation")]]
            : hasField(wine, key) || hasField(objectField(original, "wine"), key)
              ? [[key, value("wine", key)]]
              : [],
        ),
      ),
      vintageStatus:
        (unresolved.some((issue) => issue.path === "wine.vintageYear") ? "year" : "") ||
        displayField(objectField(wine, "vintageStatus")) ||
        (typeof objectField(wine, "vintageYear") === "number" ? "year" : "unknown"),
    },
    bottle: {
      ...Object.fromEntries(bottleFields.map(([key]) => [key, value("bottle", key)])),
      ...firstBottleDefaults(saved, intakeNote),
    },
  };
}
function draftFields(
  values: Readonly<Record<string, string>>,
  nullableNumbers: boolean,
): Record<string, string | number | null> {
  return Object.fromEntries(
    Object.entries(values).flatMap<[string, string | number | null]>(([key, value]) => {
      const parse = numericFields.get(key);
      if (parse !== undefined)
        return value.trim() === ""
          ? nullableNumbers
            ? [[key, null]]
            : []
          : [[key, parse(value) ?? Number.NaN]];
      return [[key, value.trim()]];
    }),
  );
}
function draftCandidate(draft: ReviewDraft): CaptureReviewCandidate {
  const wine = draftFields(draft.wine, true);
  if (wine["vintageStatus"] !== "year") wine["vintageYear"] = null;
  const status = draft.wine["vintageStatus"];
  return {
    ...("baseName" in wine || "displayName" in wine ? { copiedNameFields: draft.copiedNames } : {}),
    wine: {
      ...wine,
      grapeVarieties: [...draft.grapeVarieties]
        .map((value) => value.trim())
        .filter((value) => value !== ""),
      wineryName: (draft.wine["wineryName"] ?? "").trim(),
      designation: (draft.wine["designation"] ?? "").trim(),
      vintageStatus: status === "year" || status === "non_vintage" ? status : "unknown",
    },
    bottle: draftFields(draft.bottle, false),
  };
}
function historicalWineCandidates(
  value: unknown,
): readonly { readonly id: string; readonly label: string }[] {
  const candidates = objectField(value, "wineVintageCandidates");
  return Array.isArray(candidates)
    ? candidates.flatMap((candidate) => {
        const id = objectField(candidate, "id");
        const label = objectField(candidate, "label");
        return typeof id === "string" && typeof label === "string" ? [{ id, label }] : [];
      })
    : [];
}

function SuggestedWine({
  reading,
  siteId,
  id,
  getAuthHeaders,
  onSelect,
  disabled,
}: {
  readonly siteId: string;
  readonly reading: CaptureReviewCandidate["wine"];
  readonly id: string;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly onSelect: (wine: WineOption) => void;
  readonly disabled: boolean;
}): ReactElement {
  const [wine, setWine] = useState<WineOption | null>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const data = await loadWine(siteId, id, getAuthHeaders);
        if (active) setWine(wineOptionSchema.parse({ ...data, wineVintageId: data.id }));
      } catch {
        if (active) setWine(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [siteId, id, getAuthHeaders, attempt]);
  if (wine === undefined) return <p role="status">Checking the wine chosen at intake…</p>;
  if (wine === null)
    return (
      <p role="status">
        The wine chosen at intake could not be loaded.
        <Button
          label="Retry selected wine"
          onClick={() => {
            retry((value) => value + 1);
          }}
        />
      </p>
    );
  return (
    <div className="selected-wine">
      <strong>Chosen at intake</strong>
      <WineDifferences draft={reading} stored={wine} />
      <Button
        label={"Review selected wine · " + wineOptionLabel(wine)}
        isDisabled={disabled}
        onClick={() => {
          onSelect(wine);
        }}
      />
    </div>
  );
}

function CaptureWineChoice({
  editing,
  suggestedId,
  disabled,
  identified,
  invalidWine,
  wine,
  getAuthHeaders,
  siteId,
  onImport,
}: {
  readonly disabled: boolean;
  readonly editing: boolean;
  readonly identified: boolean;
  readonly suggestedId: string | null | undefined;
  readonly invalidWine: boolean;
  readonly wine: CaptureReviewCandidate["wine"];
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly siteId: string;
  readonly onImport: (wine?: WineOption, allowUnidentified?: boolean) => Promise<void>;
}): ReactElement {
  const [selected, setSelected] = useState<WineOption | "search" | null>(null);
  const lookup = useWineMatches(siteId, selected === null ? wine : undefined, getAuthHeaders, {
    editing,
  });
  return (
    <>
      <Button
        label={selected === null ? "Choose an existing wine" : "Cancel wine selection"}
        variant={selected === null ? "secondary" : "ghost"}
        isDisabled={disabled}
        aria-expanded={selected !== null}
        onClick={() => {
          setSelected(selected === null ? "search" : null);
        }}
      />
      {selected === null ? (
        <>
          <WineMatches
            lookup={lookup}
            intake={
              suggestedId === undefined || suggestedId === null
                ? undefined
                : {
                    id: suggestedId,
                    onConfirm: onImport,
                    unmatched: (
                      <SuggestedWine
                        key={suggestedId}
                        reading={wine}
                        id={suggestedId}
                        siteId={siteId}
                        getAuthHeaders={getAuthHeaders}
                        disabled={disabled}
                        onSelect={setSelected}
                      />
                    ),
                  }
            }
            wine={wine}
            getAuthHeaders={getAuthHeaders}
            disabled={disabled}
            onSelect={setSelected}
          />
          <Button
            label="Add bottles as new wine"
            variant={
              lookup.state !== "clear" || disabled || typeof suggestedId === "string"
                ? "secondary"
                : "primary"
            }
            isDisabled={lookup.state === "checking" || disabled || !identified || invalidWine}
            onClick={() => {
              void onImport();
            }}
          />
          {identified ? null : (
            <Button
              label="Add bottles as unidentified wine"
              variant="secondary"
              isDisabled={disabled || invalidWine}
              onClick={() => {
                void onImport(undefined, true);
              }}
            />
          )}
        </>
      ) : (
        <div className="form-stack">
          <p>Only the bottle details will be added. Shared wine details stay unchanged.</p>
          {selected === "search" ? (
            <WineRecordPicker
              label="Existing wine in this site"
              siteId={siteId}
              getAuthHeaders={getAuthHeaders}
              selected=""
              disabled={disabled}
              onChange={(_id, option) => {
                if (option !== undefined) setSelected(option);
              }}
            />
          ) : (
            <>
              <p role="status">
                <strong>{wineOptionLabel(selected)}</strong> · Record ID{" "}
                <bdi>{selected.wineVintageId}</bdi>
              </p>
              <WineComparison match={selected} getAuthHeaders={getAuthHeaders} />
              <Button
                label="Change wine"
                variant="ghost"
                isDisabled={disabled}
                onClick={() => {
                  setSelected("search");
                }}
              />
            </>
          )}
          <Button
            label="Add bottles to selected wine"
            variant={disabled || selected === "search" ? "secondary" : "primary"}
            isDisabled={disabled || selected === "search"}
            onClick={() => {
              if (selected !== "search") void onImport(selected);
            }}
          />
        </div>
      )}
    </>
  );
}
function isMissing(value: unknown): boolean {
  return value === null || value === undefined;
}

function CaptureEvidence({
  capture,
  saved,
}: {
  readonly capture: CaptureResource;
  readonly saved: CaptureResource["reviewCandidate"];
}): ReactElement {
  const original = capture.latestRun?.importCandidate;
  // OriginalCaptureFacts already renders each structured issue with its raw value.
  const issues = new Set(validationIssues(original).map((issue) => candidateIssueReason(issue)));
  const reasons = stringValues(
    objectField(capture.latestRun?.importResult, "reviewReasons"),
  ).filter((reason) => !issues.has(reason));
  return (
    <>
      {(capture.intakeNote ?? "") === "" ? null : (
        <p>
          <strong>Note from intake</strong> · {capture.intakeNote}
        </p>
      )}
      {reasons.length === 0 ? null : (
        <ul className="review-warning" aria-label="Reasons this capture needs review">
          {reasons.map((reason, index) => (
            <li key={index}>{reason}</li>
          ))}
        </ul>
      )}
      <ExtractionDifferences saved={saved} original={original} />
      <OriginalCaptureFacts candidate={original} matchResult={capture.latestRun?.matchResult} />
    </>
  );
}

function comparisonValue(value: unknown): string {
  return Array.isArray(value) ? JSON.stringify(value) : displayField(value);
}

function ExtractionDifferences({
  saved,
  original,
}: {
  readonly saved: CaptureResource["reviewCandidate"];
  readonly original: unknown;
}): ReactElement | null {
  if (saved === null || isMissing(original)) return null;
  const issues = validationIssues(original);
  const copied = copiedWineNames(original, saved);
  const sections = [
    [
      "wine",
      [
        ...wineFields,
        ...extraWineNames.filter(([name]) => !copied.includes(name)),
        ["grapeVarieties", "Grape varieties"],
        ["vintageStatus", "Vintage status"],
      ],
    ],
    ["bottle", bottleFields],
  ] as const;
  const differences = sections.flatMap(([section, fields]) =>
    fields.flatMap(([key, label]) => {
      const savedValue = comparisonValue(objectField(saved[section], key));
      const latest =
        comparisonValue(objectField(objectField(original, section), key)) ||
        issues.find((issue) => issue.path === `${section}.${key}`)?.rawValue;
      return latest !== undefined && latest !== "" && latest !== savedValue
        ? [
            <li key={`${section}.${key}`}>
              {label} — saved {savedValue || "unset"}, latest reading {latest}
            </li>,
          ]
        : [];
    }),
  );
  return differences.length > 0 ? (
    <div>
      <p>Saved corrections differ from the latest extraction.</p>
      <ul aria-label="Differences from the latest extraction">{differences}</ul>
    </div>
  ) : null;
}

function OriginalCaptureFacts({
  candidate,
  matchResult,
}: {
  readonly candidate: unknown;
  readonly matchResult: unknown;
}): ReactElement {
  const historical = historicalWineCandidates(matchResult);
  return (
    <details className="capture-disclosure">
      <summary>Original extracted facts</summary>
      {isMissing(candidate) ? (
        <p>Extracted facts are unavailable. Enter details manually or retry extraction.</p>
      ) : null}
      <dl>
        {[
          ...facts(objectField(candidate, "wine"), [
            ...wineFields,
            ["grapeVarieties", "Grape varieties"],
            ["displayName", "Extracted display name"],
            ["baseName", "Extracted base name"],
          ]),
          ...facts(objectField(candidate, "bottle"), bottleFields),
        ].map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {historical.length === 0 ? null : (
        <>
          <p>Suggestions from the original extraction may be out of date.</p>
          <ul aria-label="Original wine suggestions">
            {historical.map(({ id, label }, index) => (
              <li key={index}>
                {label} · Record ID <bdi>{id}</bdi>
              </li>
            ))}
          </ul>
        </>
      )}
      {validationIssues(candidate).length === 0 ? null : (
        <ul aria-label="Original extraction issues">
          {validationIssues(candidate).map((issue, index) => (
            <li key={`${index}-${issue.path}`}>
              {fieldLabel(issue.path.split("."))}: {issue.rawValue}. {issue.message}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function ReviewSection({
  title,
  preview,
  invalid,
  children,
}: {
  readonly title: string;
  readonly preview: string;
  readonly invalid: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const section = useRef<HTMLDetailsElement>(null);
  // Reveal invalid fields without closing the editor when a correction becomes valid.
  useLayoutEffect(() => {
    if (invalid && section.current) section.current.open = true;
  }, [invalid]);
  return (
    <details ref={section}>
      <summary>
        {title}
        {invalid ? " — check details" : null}
        {preview === "" ? null : <span className="field-hint">{preview}</span>}
      </summary>
      <div className="form-stack">{children}</div>
    </details>
  );
}

function draftProblems(
  draft: ReviewDraft,
  candidate: CaptureReviewCandidate,
  volumeRequired: boolean,
): readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] {
  const parsed = captureReviewCandidateSchema.safeParse(candidate);
  return [
    ...draft.unresolvedNumbers.map((path) => ({
      path: path.split("."),
      message:
        path === "bottle.volumeMl"
          ? "Check the photo and re-enter the bottle size in mL."
          : path === "wine.vintageYear"
            ? "Check the year or choose Unknown."
            : "Check the photo and enter the number, or clear it if unknown.",
    })),
    ...(volumeRequired && draft.bottle["volumeMl"]?.trim() === ""
      ? [
          {
            path: ["bottle", "volumeMl"],
            message:
              "Enter and save a valid bottle size; the original size issue cannot use the default.",
          },
        ]
      : []),
    ...(parsed.success
      ? []
      : parsed.error.issues.map((issue) => ({
          path: issue.path,
          message:
            issue.code === "too_big" && issue.origin === "string"
              ? "Use at most " + String(issue.maximum) + " characters."
              : issue.code === "invalid_type" && issue.expected === "number"
                ? `Enter a valid number for ${fieldLabel(issue.path)}.`
                : `${fieldLabel(issue.path)}: ${issue.message}`,
        }))),
  ];
}
