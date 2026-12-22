import { Button } from "@astryxdesign/core/Button";
import { useEffect, useState, type ReactElement } from "react";
import type { CaptureImageResource, CaptureResource } from "../shared/capture-resources.ts";
import {
  labelEvidencePageSchema,
  type LabelEvidence as Evidence,
} from "../shared/label-evidence.ts";
import { loadCapture, photoDate } from "./capture-detail.ts";
import { useCaptureImage } from "./useCaptureImage.ts";
import { displayField, facts, objectField, validationIssues } from "./capture-facts.ts";
import { physicalFields, wineFields } from "./review-fields.ts";
import { useReadPage, retryPage, type AuthHeadersProvider } from "./useReadPage.ts";
// oxlint-disable-next-line import/no-unassigned-import -- Shared by bottle details and wine comparison.
import "./LabelEvidence.css";

type EvidenceProps = {
  readonly comparison?:
    | ((capture: CaptureResource, evidence: Evidence) => ReactElement | null)
    | undefined;
  readonly siteId: string;
  readonly wineVintageId: string;
  readonly bottleId?: string;
  readonly getAuthHeaders: AuthHeadersProvider;
};

export function LabelEvidence(props: EvidenceProps): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="label-evidence capture-disclosure"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>Label photos and review</summary>
      {open ? <EvidenceList {...props} /> : null}
    </details>
  );
}

export function EvidenceList({
  comparison,
  siteId,
  wineVintageId,
  bottleId,
  getAuthHeaders,
}: EvidenceProps): ReactElement {
  const params = new URLSearchParams({ siteId, wineVintageId });
  if (bottleId !== undefined) params.set("bottleId", bottleId);
  const read = useReadPage({
    active: true,
    path: "/api/label-evidence?" + params.toString(),
    getAuthHeaders,
    schema: labelEvidencePageSchema,
    requireStablePages: true,
  });
  const { page, pageChanged, refresh } = read;
  useEffect(() => {
    if (pageChanged) void retryPage(refresh);
  }, [pageChanged, refresh]);
  if (pageChanged) return <p role="status">Captures changed. Refreshing label evidence…</p>;
  if (page === null)
    return read.error === null ? (
      <p role="status">Loading label photos…</p>
    ) : (
      <div>
        <p role="status">Label evidence unavailable.</p>
        <Button
          type="button"
          label="Retry label evidence"
          isLoading={read.isRefreshing}
          isDisabled={read.isRefreshing}
          clickAction={async () => retryPage(refresh)}
        />
      </div>
    );
  if (page.totalCount === 0)
    return <p>No linked label photos. Check the recorded wine and bottle details.</p>;
  return (
    <div className="form-stack label-evidence capture-disclosure">
      {page.totalCount > 1 ? (
        <p>Choose a capture to compare. These photos may show different bottles.</p>
      ) : null}
      {page.data.map((evidence) => (
        <CaptureChoice
          comparison={comparison}
          key={evidence.captureId}
          evidence={evidence}
          siteId={siteId}
          getAuthHeaders={getAuthHeaders}
          single={page.totalCount === 1}
          bottleId={bottleId}
        />
      ))}
      {read.error === null ? null : <p role="status">More captures could not be loaded.</p>}
      {page.nextPageToken === null ? null : (
        <Button
          label={read.error === null ? "More captures" : "Retry more captures"}
          type="button"
          isLoading={read.isRefreshing}
          isDisabled={read.isRefreshing}
          clickAction={async () => retryPage(read.loadMore)}
        />
      )}
    </div>
  );
}

const scopeLabels = {
  both: "This bottle and its current wine",
  bottle: "This bottle · originally added to a different wine",
  wine: "Shared wine at import",
};

function CaptureChoice({
  comparison,
  evidence,
  siteId,
  getAuthHeaders,
  single,
  bottleId,
}: {
  readonly bottleId: string | undefined;
  readonly comparison: EvidenceProps["comparison"];
  readonly evidence: Evidence;
  readonly siteId: string;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly single: boolean;
}): ReactElement {
  const [open, setOpen] = useState(single);
  const [detail, setDetail] = useState<CaptureResource | null>();
  const { captureId, createdAt, imageCount, scope } = evidence;
  useEffect(() => {
    let current = true;
    async function read(): Promise<void> {
      try {
        const capture = await loadCapture(captureId, getAuthHeaders);
        if (current)
          setDetail(capture.siteId === siteId && capture.status === "imported" ? capture : null);
      } catch {
        if (current) setDetail(null);
      }
    }
    if (open) void read();
    return () => {
      current = false;
    };
  }, [captureId, getAuthHeaders, open, siteId]);
  return (
    <details
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (!next) setDetail(undefined);
        setOpen(next);
      }}
    >
      <summary>
        {scopeLabels[scope]} · {photoDate({ id: captureId, createdAt })} · {imageCount}{" "}
        {imageCount === 1 ? "photo" : "photos"}
      </summary>
      {open &&
        (detail === undefined ? (
          <p role="status">Loading capture…</p>
        ) : detail === null ? (
          <p role="status">Capture unavailable. It may have been deleted. Reopen to retry.</p>
        ) : (
          <div className="form-stack">
            {comparison?.(detail, evidence)}
            <p className="field-hint">
              Capture <bdi>{captureId}</bdi> · Imported wine <bdi>{evidence.wineVintageId}</bdi>
            </p>
            {detail.images.length === 0 ? (
              <p>Photos unavailable. Check the capture facts below.</p>
            ) : (
              <div className="label-photos">
                {detail.images.map((image) => (
                  <LabelPhoto
                    key={image.imageAssetId}
                    captureId={captureId}
                    image={image}
                    getAuthHeaders={getAuthHeaders}
                  />
                ))}
              </div>
            )}
            <CaptureFacts capture={detail} bottleId={bottleId} />
          </div>
        ))}
    </details>
  );
}

function LabelPhoto({
  captureId,
  image,
  getAuthHeaders,
}: {
  readonly captureId: string;
  readonly image: CaptureImageResource;
  readonly getAuthHeaders: AuthHeadersProvider;
}): ReactElement {
  const [original, setOriginal] = useState(false);
  const [broken, setBroken] = useState<string>();
  const url = useCaptureImage(
    captureId,
    image.imageAssetId,
    getAuthHeaders,
    original ? "original" : "preview",
  );
  const name = image.originalFilename ?? `Photo ${image.sortOrder + 1}`;
  const action = original ? "Close original" : "Open original";
  return (
    <div className="capture-photo" data-original={original}>
      {url === undefined ? (
        <p role="status">Loading photo…</p>
      ) : url === null || broken === url ? (
        <p>
          {original
            ? "Original photo unavailable."
            : "Preview unavailable. Try the original photo."}
        </p>
      ) : (
        <img
          alt={name}
          src={url}
          onError={() => {
            setBroken(url);
          }}
        />
      )}
      <Button
        type="button"
        variant="secondary"
        label={action}
        aria-label={`${action} photo ${name}`}
        onClick={() => {
          setBroken(undefined);
          setOriginal(!original);
        }}
      />
      {original && typeof url === "string" ? (
        <a href={url} download={name}>
          Download original
        </a>
      ) : null}
    </div>
  );
}

// Older imports can have a reading and a receipt without an explicit review.
// Only infer the current size default from a confirmed, valid bottle draft.
function importEvidence(capture: CaptureResource) {
  const run = capture.latestRun;
  const original = run?.importCandidate;
  const reviewed = capture.reviewCandidate ?? original;
  const choice =
    objectField(objectField(run?.importResult, "matchResult"), "kind") ??
    objectField(run?.matchResult, "kind");
  const splits = objectField(objectField(run?.importResult, "allocation"), "splits");
  const savedReview =
    capture.reviewCandidate !== null &&
    capture.reviewRevision > 0 &&
    run?.status === "imported" &&
    objectField(run.importResult, "kind") === "imported" &&
    (choice === "create_new" || choice === "reuse_wine_vintage");
  const defaultSize =
    savedReview &&
    capture.reviewCandidate?.bottle.volumeMl === undefined &&
    !validationIssues(original).some(({ path }) => path === "bottle.volumeMl");
  return { original, reviewed, choice, savedReview, defaultSize, splits };
}

function CaptureFacts({
  capture,
  bottleId,
}: {
  readonly capture: CaptureResource;
  readonly bottleId: string | undefined;
}): ReactElement {
  const number = bottleId === undefined ? 0 : capture.importedBottleIds.indexOf(bottleId) + 1;
  const { original, reviewed, choice, savedReview, defaultSize, splits } = importEvidence(capture);
  return (
    <div className="label-facts">
      <section>
        {(capture.intakeNote ?? "") ? (
          <p>
            <strong>Note from intake</strong> · {capture.intakeNote}
          </p>
        ) : null}
        <h3>Label reading</h3>
        <FactList candidate={original} includeWine />
        {unclearReadings(original).map(({ label, value }) => (
          <p key={label} className="field-hint">
            Unclear {label} · {value}
          </p>
        ))}
      </section>
      <section>
        <h3>{savedReview ? "Confirmed at import" : "Recorded at import"}</h3>
        <p>
          {capture.quantity} {capture.quantity === 1 ? "bottle" : "bottles"}
        </p>
        {choice === "reuse_wine_vintage" ? (
          <p>Existing wine selected. Its shared wine facts stayed unchanged.</p>
        ) : choice === "create_new" ? (
          <p>New wine record</p>
        ) : (
          <p>Wine selection unavailable.</p>
        )}
        {capture.quantity > 1 ? (
          <p>
            {number > 0 ? `This was bottle ${number} of ${capture.quantity}. ` : null}The main
            bottle number and notes apply only to the first bottle.
          </p>
        ) : null}
        <FactList
          candidate={reviewed}
          firstBottleNote={objectField(capture.latestRun?.importResult, "firstBottleNote")}
          includeWine={choice === "create_new"}
          defaultSize={defaultSize}
        />
        <ImportSplits splits={splits} bottleNumber={number} />
      </section>
    </div>
  );
}

function ImportSplits({
  splits,
  bottleNumber,
}: {
  readonly splits: unknown;
  readonly bottleNumber: number;
}): ReactElement | null {
  if (!Array.isArray(splits) || splits.length < 2) return null;
  let count = 0;
  return (
    <div className="label-splits">
      <p>Split details replace the corresponding values above.</p>
      {splits.map((split: unknown, index) => {
        const quantity = objectField(split, "quantity");
        if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1)
          return <p key={index}>Split quantity unavailable.</p>;
        const first = count + 1;
        count += quantity;
        return (
          <div key={index}>
            <strong>
              {first === count ? `Bottle ${count}` : `Bottles ${first}–${count}`}
              {first <= bottleNumber && bottleNumber <= count ? " · This bottle" : null}
            </strong>
            {objectField(split, "bottle") === undefined ? null : (
              <FactList candidate={split} includeWine={false} />
            )}
          </div>
        );
      })}
    </div>
  );
}

// Only the numeric parser preserves the original field text. Other issues
// contain a serialised wine or bottle object, sometimes once per copied name.
const numericReadings = [
  ["wine", "alcoholPercent", "alcohol content"],
  ["wine", "vintageYear", "vintage year"],
  ["bottle", "volumeMl", "bottle size"],
] as const;
function unclearReadings(original: unknown) {
  const issues = validationIssues(original);
  return numericReadings.flatMap(([section, key, label]) => {
    if (displayField(objectField(objectField(original, section), key)) !== "") return [];
    const raw = issues
      .find(
        ({ path, rawValue }) =>
          path === `${section}.${key}` && !rawValue.trimStart().startsWith("{"),
      )
      ?.rawValue.trim();
    return raw === undefined || raw === "" ? [] : [{ label, value: raw }];
  });
}

const evidenceWineFields = wineFields.map(
  ([key, label]) =>
    [key, key === "designation" ? "Designation" : key === "notes" ? "Wine notes" : label] as const,
);

function FactList({
  candidate,
  includeWine,
  defaultSize = false,
  firstBottleNote,
}: {
  readonly candidate: unknown;
  readonly includeWine: boolean;
  readonly defaultSize?: boolean;
  readonly firstBottleNote?: unknown;
}): ReactElement {
  const wine = objectField(candidate, "wine");
  const designation = objectField(wine, "designation");
  const displayName = objectField(wine, "displayName");
  const baseName = objectField(wine, "baseName");
  const bottle = objectField(candidate, "bottle");
  const recorded: { label: string; value: string }[] = [];
  if (includeWine) {
    recorded.push(...facts(wine, [...evidenceWineFields, ["grapeVarieties", "Grape varieties"]]));
    if (typeof displayName === "string" && displayName !== "" && displayName !== designation)
      recorded.push({ label: "Display name", value: displayName });
    if (
      typeof baseName === "string" &&
      baseName !== "" &&
      baseName !== designation &&
      baseName !== displayName
    )
      recorded.push({ label: "Base name", value: baseName });
    if (objectField(wine, "vintageStatus") === "non_vintage")
      recorded.push({ label: "Vintage", value: "Non-vintage" });
  }
  const volume = displayField(objectField(bottle, "volumeMl"));
  if (defaultSize || volume !== "")
    recorded.push({
      label: "Bottle size",
      value: defaultSize ? "750 mL (default)" : volume + " mL",
    });
  const physical =
    typeof firstBottleNote === "string" && typeof bottle === "object" && bottle !== null
      ? { ...bottle, notes: firstBottleNote }
      : bottle;
  recorded.push(...facts(physical, physicalFields));
  if (recorded.length === 0) return <p>No recorded details.</p>;
  return (
    <dl>
      {recorded.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
