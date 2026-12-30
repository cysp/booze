import { bottleSummary } from "../shared/cellar-bottle.ts";
import { useResume } from "./useResume.tsx";
import { maximumActions } from "../shared/cellar-change.ts";
import { searchFor } from "../shared/cellar-search.ts";
import { identityLabels, locationNames } from "../shared/cellar-catalogue.ts";
import { useMemo } from "react";
import {
  submitDraft,
  manualSelection,
  needsConfirmation,
  fresh,
  group,
  identify,
  groupEntries,
  prerequisiteGroups,
  split,
  setAll,
  type Row,
  isNewBeverage,
  newBeverage,
  part,
  label,
  distinguish,
  identifiable,
  type Bottle,
  type Allocation,
} from "./cellar-intake.ts";
import { useCaptureReview, type Cellar } from "./useCellar.ts";
import { CellarLabels, useLabelReview } from "./CellarLabels.tsx";

function recordedChoices(
  { catalogue, workspace }: Cellar,
  locations: Map<string, string>,
  linked: string[] | undefined,
  eligible: ReadonlySet<string>,
) {
  const originals = new Set(linked);
  const fromScan: Bottle[] = [];
  const others: Bottle[] = [];
  for (const b of workspace.data.bottles) {
    if (originals.has(b.id) && b.status !== "void") fromScan.push(b);
    else if (eligible.has(b.id)) others.push(b);
  }
  // Label both sets before assigning ordinals to otherwise identical rows.
  const mixed = linked !== undefined && others.length > 0;
  return distinguish(
    [...fromScan, ...others].map((b) => {
      const beverage = catalogue.get(b.beverageId ?? "");
      const place = locations.get(b.locationId ?? "") ?? "Unplaced";
      const prefix = originals.has(b.id) ? "From this scan" : "Other stock";
      const text = [mixed && prefix, beverage?.title ?? "Unidentified", bottleSummary(b, place)]
        .filter(Boolean)
        .join(" · ");
      return { id: b.id, text };
    }),
  );
}

function selection(g: Allocation, cellar: Cellar) {
  if (typeof g.beverage !== "string" || g.beverage === "")
    return { missing: false, outside: false };
  const record = cellar.catalogue.get(g.beverage)?.v;
  return { missing: !record, outside: !!record && g.search !== "" && !searchFor(g.search)(record) };
}

type Citable = Pick<Row, "source">;
type Review = ReturnType<typeof useLabelReview>;

function citedSubject({ source }: Citable, review: Review) {
  return source && source.readingId === review.reading?.readingId
    ? review.result?.subjects?.find((s) =>
        s.regions.some((r) => JSON.stringify(r) === JSON.stringify(source.region)),
      )
    : undefined;
}

function needsCitation(bottle: Citable, review: Review) {
  return bottle.source !== undefined && !citedSubject(bottle, review);
}

function canCheckCitation(cellar: Cellar, review: Review) {
  const { draft } = cellar;
  return (
    !cellar.refreshRequired &&
    (review.reading !== undefined ||
      review.disconnected ||
      draft.readingId === undefined ||
      draft.requiresSelection === true)
  );
}

function Amount({ bottle, update }: { bottle: Row; update: (patch: Partial<Row>) => void }) {
  return (
    <div className="pair">
      <label>
        Quantity
        <input
          type="number"
          min="1"
          max={maximumActions}
          inputMode="numeric"
          value={bottle.quantity}
          onChange={(e) => {
            update({ quantity: e.target.value });
          }}
        />
      </label>
      <label>
        Size (mL)
        <input
          type="number"
          min="0"
          inputMode="decimal"
          placeholder="Optional"
          value={bottle.size}
          onChange={(e) => {
            update({ size: e.target.value, sizeReadingId: undefined });
          }}
        />
      </label>
    </div>
  );
}

type Editor = {
  cellar: Cellar;
  g: Allocation;
  change: (patch: Partial<Allocation>) => void;
  review: Review;
  claimed: boolean;
};

function ExistingBottles({
  cellar,
  g,
  change,
  choices,
  eligible,
  claimed,
}: Editor & {
  choices: ReturnType<typeof recordedChoices>;
  eligible: ReadonlySet<string>;
}) {
  const { existing } = g;
  const selected = existing?.selected ?? [];
  const assigned = new Set(
    cellar.draft.groups.flatMap((other) => (other === g ? [] : (other.existing?.selected ?? []))),
  );
  const available = (id: string) => eligible.has(id) && !assigned.has(id);
  const update = (ids: string[]) => {
    change({ existing: { expectedBeverageId: null, ...existing, selected: ids } });
  };
  if (!existing && !claimed)
    return eligible.size > 0 ? (
      <button
        disabled={cellar.preparing || cellar.refreshFailed}
        onClick={() => {
          update([]);
        }}
      >
        Identify existing bottles
      </button>
    ) : null;
  return (
    <fieldset className="assignments">
      <legend>Choose recorded bottles</legend>
      {selected.some((id) => !available(id)) && (
        <div role="alert">
          Some selected bottles are no longer available.
          <button
            onClick={() => {
              update(selected.filter((id) => available(id)));
            }}
          >
            Clear unavailable selections
          </button>
        </div>
      )}
      {choices.map(({ id, text }) => (
        <label key={id} className="choice">
          <input
            type="checkbox"
            value={id}
            checked={selected.includes(id)}
            disabled={!available(id) && !selected.includes(id)}
            onChange={(e) => {
              update(
                e.target.checked ? [...selected, id] : selected.filter((value) => value !== id),
              );
            }}
          />
          {text}
          {assigned.has(id) && " · Already selected"}
        </label>
      ))}
      {!claimed && g.bottles.length > 0 && (
        <button
          onClick={() => {
            change({ existing: undefined });
          }}
        >
          Remove identification
        </button>
      )}
    </fieldset>
  );
}

function correction(g: Allocation) {
  return typeof g.existing?.expectedBeverageId === "string";
}

function CurrentStock({ cellar, g }: Pick<Editor, "cellar" | "g">) {
  if (
    cellar.stale ||
    cellar.deferred ||
    cellar.refreshRequired ||
    typeof g.beverage !== "string" ||
    !cellar.catalogue.has(g.beverage)
  )
    return null;
  const count = cellar.counts.beverages.get(g.beverage) ?? 0;
  return <small>{count} already in stock for this beverage</small>;
}

// Stored IDs are opaque. Only the DOM needs to separate them from menu actions.
const idPrefix = "id:";
function optionValue(id: string) {
  return id === "" ? "" : idPrefix + id;
}
function optionId(value: string) {
  return value.slice(idPrefix.length);
}

function useCatalogue(cellar: Cellar, g: Allocation, review: Review) {
  const { data } = cellar.workspace;
  const years = g.beverage === "" ? review.choices[0]?.vintages : undefined;
  const vintage = years ? (g.vintage ?? "").trim().toUpperCase() : "";
  // Printed wording may include a producer the catalogue doesn't record.
  // Reuse the comparison until the owner edits the suggested search.
  const compared =
    g.search === review.result?.subjects?.[0]?.name ? years?.get(vintage) : undefined;
  const options = useMemo(() => {
    const matches = searchFor(g.search);
    const records =
      compared ??
      data.beverages.filter(
        (v) =>
          v.id === g.beverage ||
          (matches(v) && (!vintage || String(v.details?.vintage) === vintage)),
      );
    return records.map((v) => (
      <option key={v.id} value={optionValue(v.id)}>
        {cellar.catalogue.get(v.id)?.title}
      </option>
    ));
  }, [data.beverages, cellar.catalogue, g.search, g.beverage, vintage, compared]);
  return { options, compared };
}
function identityValue(value: string | null, allowUnknown: boolean) {
  if (value === null) return allowUnknown ? "unidentified" : "";
  return optionValue(value);
}
function identityChoice(value: string): Allocation["beverage"] {
  if (value === "new") return newBeverage;
  if (value === "unidentified") return null;
  return optionId(value);
}
function initialDescription(g: Allocation, review: Review, wording: string) {
  if (!review.reading) return { name: wording, vintage: g.vintage };
  const edits = [...g.bottles, ...(g.existing ? [g.existing] : [])];
  const subject = edits.map((b) => citedSubject(b, review)).find((s) => s !== undefined);
  const description = subject ? review.description(subject) : undefined;
  const suggestedSearch =
    subject && review.choices[review.result?.subjects?.indexOf(subject) ?? -1]?.search;
  const name = wording && wording !== suggestedSearch ? wording : (description?.name ?? wording);
  return { name, vintage: g.vintage ?? description?.vintage };
}
function PhotoLink({ cellar, g, change }: Pick<Editor, "cellar" | "g" | "change">) {
  const { draft } = cellar;
  if (
    g.beverage !== null ||
    draft.version === undefined ||
    draft.evidenceIds.length === 0 ||
    draft.requiresSelection === true
  )
    return null;
  const linkedBySize = g.bottles.filter((b) => b.sizeReadingId !== undefined).length;
  return (
    <>
      {linkedBySize > 0 && (
        <p>Sizes taken from the reading automatically link those bottles to the photos.</p>
      )}
      {linkedBySize < g.bottles.length && (
        <label>
          <input
            type="checkbox"
            checked={g.selectionVersion === draft.version}
            onChange={(event) => {
              change({ selectionVersion: event.target.checked ? draft.version : undefined });
            }}
          />
          {linkedBySize
            ? "Also link the remaining unidentified bottles"
            : "Link these photos to the unidentified bottles"}
        </label>
      )}
    </>
  );
}
function Identity({ cellar, g, change, review, claimed }: Editor) {
  const { draft } = cellar;
  const { missing, outside } = selection(g, cellar);
  const { options, compared } = useCatalogue(cellar, g, review);
  const wording = g.search.trim();
  const description = initialDescription(g, review, wording);
  function choose(beverage: Allocation["beverage"]) {
    const named = beverage !== null && beverage !== "";
    const create = isNewBeverage(beverage);
    const keepSource = named && (g.beverage === "" || create);
    change({
      beverage,
      ...(create && !g.name ? description : {}),
      ...(compared?.some((v) => v.id === beverage) === true ? { search: "" } : {}),
      previewUpload:
        named && draft.evidenceIds.length === 0 && cellar.previews.length > 0
          ? draft.upload?.id
          : undefined,
      selectionVersion: manualSelection(draft, beverage),
      bottles: keepSource ? g.bottles : g.bottles.map((b) => ({ ...b, source: undefined })),
      existing: keepSource || !g.existing ? g.existing : { ...g.existing, source: undefined },
    });
  }
  if (isNewBeverage(g.beverage))
    return (
      <>
        <label>
          Description
          <input
            value={g.name}
            onChange={(e) => {
              change({ name: e.target.value });
            }}
            placeholder="Producer and wine or drink name"
          />
        </label>
        <label>
          Vintage or NV
          <input
            value={g.vintage ?? ""}
            placeholder="Optional"
            onChange={(e) => {
              change({ vintage: e.target.value });
            }}
          />
        </label>
        <details>
          <summary>Release details</summary>
          {(["brand", "designation", "edition"] as const).map((field) => (
            <label key={field}>
              {field[0]?.toUpperCase()}
              {field.slice(1)}
              <input
                value={g[field] ?? ""}
                onChange={(e) => {
                  change({ [field]: e.target.value });
                }}
              />
            </label>
          ))}
        </details>
        <button
          onClick={() => {
            change({ beverage: "" });
          }}
        >
          Back to search
        </button>
      </>
    );
  const allowUnknown = !claimed && g.existing?.expectedBeverageId !== null;
  const disabled = cellar.preparing || cellar.refreshFailed;
  const describe = g.name
    ? "Resume description"
    : wording
      ? "Describe “" + description.name + "” as new"
      : identityLabels.describe;
  return (
    <>
      <label>
        Search catalogue
        <input
          type="search"
          value={g.search}
          onChange={(e) => {
            change({ search: e.target.value });
          }}
        />
      </label>
      <label>
        {correction(g) ? "Correct identity" : "Identity"}
        <select
          disabled={disabled}
          value={identityValue(g.beverage, allowUnknown)}
          onChange={(e) => {
            choose(identityChoice(e.target.value));
          }}
        >
          <option value="">{identityLabels.choose}</option>
          {allowUnknown && <option value="unidentified">{identityLabels.unidentified}</option>}
          <option value="new">{identityLabels.describe}</option>
          {missing && (
            <option value={identityValue(g.beverage, allowUnknown)} disabled>
              {identityLabels.unavailable}
            </option>
          )}
          {options}
        </select>
      </label>
      <PhotoLink cellar={cellar} g={g} change={change} />
      {!claimed && g.bottles.length > 0 && <CurrentStock cellar={cellar} g={g} />}
      {wording && g.beverage === "" && (
        <button
          disabled={disabled}
          onClick={() => {
            choose(newBeverage);
          }}
        >
          {describe}
        </button>
      )}
      {missing && (
        <p role="alert">This beverage is no longer available. Choose another identity.</p>
      )}
      {outside && (
        <div className="selection-warning">
          <p role="alert">
            <strong>{label(g, cellar.catalogue)}</strong> is outside the search results. Choose
            another identity or keep this one.
          </p>
          <button
            onClick={() => {
              change({ search: "" });
            }}
          >
            Keep selection
          </button>
        </div>
      )}
    </>
  );
}

function Citation({
  cellar,
  g,
  review,
  bottle,
  update,
}: Editor & { bottle: Citable; update: (source?: Row["source"]) => void }) {
  if (!bottle.source) return null;
  const { region } = bottle.source;
  return (
    <>
      <small>
        Reading image {region.image_index} · {region.x}% across, {region.y}% down
      </small>
      {needsCitation(bottle, review) && canCheckCitation(cellar, review) && (
        <div className="selection-warning">
          <p role="alert">
            This citation could not be confirmed. Check the label or continue without it.
          </p>
          {g.beverage !== null &&
            g.beverage !== "" &&
            review.result?.subjects?.map((subject) =>
              subject.regions.map((r) => (
                <button
                  key={JSON.stringify([subject.name, r])}
                  onClick={() => {
                    if (review.reading) update({ readingId: review.reading.readingId, region: r });
                  }}
                >
                  Cite {subject.name} · View {r.image_index} · {r.x}% across, {r.y}% down ·{" "}
                  {r.width}% wide, {r.height}% high
                </button>
              )),
            )}
          <button
            onClick={() => {
              update();
            }}
          >
            Continue without citation
          </button>
        </div>
      )}
    </>
  );
}

function Destination({
  locations,
  value,
  set,
  label: caption,
}: {
  locations: Map<string, string>;
  value: string | null;
  set: (id: string) => void;
  label: string;
}) {
  return (
    <label>
      {caption}
      <select
        value={value === null ? "mixed" : optionValue(value)}
        onChange={(e) => {
          set(optionId(e.target.value));
        }}
      >
        {value === null && (
          <option value="mixed" disabled>
            Different locations
          </option>
        )}
        <option value="">Unplaced</option>
        {value !== null && value !== "" && !locations.has(value) && (
          <option value={optionValue(value)} disabled>
            Unavailable location
          </option>
        )}
        {[...locations].map(([id, name]) => (
          <option key={id} value={optionValue(id)}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

function needsSizeCheck(bottle: Row, review: Review) {
  return (
    bottle.sizeReadingId !== undefined &&
    (review.reading?.readingId !== bottle.sizeReadingId || review.volumeMl !== Number(bottle.size))
  );
}

function SizeOffer({
  cellar,
  review,
  bottle,
  rowCount,
  update,
}: {
  cellar: Cellar;
  review: Review;
  bottle: Row;
  rowCount: number;
  update: (patch: Partial<Row>) => void;
}) {
  if (needsSizeCheck(bottle, review) && canCheckCitation(cellar, review)) {
    return (
      <div role="alert">
        Check the size from the earlier label. Enter a different size or keep this one.
        <button
          onClick={() => {
            update({ sizeReadingId: undefined });
          }}
        >
          Keep {bottle.size} mL
        </button>
      </div>
    );
  }
  const { volumeMl, reading } = review;
  if (
    rowCount !== 1 ||
    bottle.size !== "" ||
    volumeMl === undefined ||
    !reading ||
    cellar.draft.version === undefined
  )
    return null;
  return (
    <button
      onClick={() => {
        update({ size: String(volumeMl), sizeReadingId: reading.readingId });
      }}
    >
      Use {volumeMl} mL
    </button>
  );
}

function NewRows(props: Editor & { locations: Map<string, string>; rowCount: number }) {
  const { g, cellar, change, review, locations, rowCount } = props;
  const { draft, edit } = cellar;
  return (
    <>
      {g.bottles.map((bottle, k) => {
        function update(patch: Partial<Row>, extra: Partial<Allocation> = {}) {
          change({ ...extra, bottles: g.bottles.with(k, { ...bottle, ...patch }) });
        }
        const count = Number(bottle.quantity);
        return (
          <div className="new-row" key={k}>
            <Amount bottle={bottle} update={update} />
            <SizeOffer
              cellar={cellar}
              review={review}
              bottle={bottle}
              rowCount={rowCount}
              update={update}
            />
            <Destination
              label={rowCount === 1 ? "Location" : "Location for these bottles"}
              value={bottle.location}
              locations={locations}
              set={(location) => {
                if (rowCount === 1) edit(setAll(draft, location));
                else update({ location });
              }}
            />
            <Citation
              {...props}
              bottle={bottle}
              update={(source) => {
                update({ source }, { selectionVersion: manualSelection(draft, g.beverage) });
              }}
            />
            <div className="actions">
              {Number.isSafeInteger(count) && count > 1 && (
                <button
                  onClick={() => {
                    change({ bottles: split(g.bottles, k) });
                  }}
                >
                  Split
                </button>
              )}
              {(g.bottles.length > 1 || g.existing) && (
                <button
                  onClick={() => {
                    change({ bottles: g.bottles.toSpliced(k, 1) });
                  }}
                >
                  Remove size
                </button>
              )}
            </div>
          </div>
        );
      })}
      <button
        onClick={() => {
          change({ bottles: [...g.bottles, part(draft.location)] });
        }}
      >
        {g.bottles.length > 0 ? "Add another size" : "Add new bottles too"}
      </button>
    </>
  );
}

function actionLabel(added: number, identified: number, hasAdd: boolean) {
  if (hasAdd && identified) return "Add " + added + " and identify " + identified;
  const count = hasAdd ? added : identified;
  return (hasAdd ? "Add " : "Identify ") + count + (count === 1 ? " bottle" : " bottles");
}

function useCaptureContext(cellar: Cellar, recorded: boolean) {
  const { draft } = cellar;
  const { loading, failed, corrections } = useCaptureReview(cellar);
  const review = useLabelReview(cellar, corrections, loading, recorded);
  const warning = failed && (
    <p role="alert">
      Could not check previous corrections. Enter details manually or{" "}
      <button
        onClick={() => {
          void cellar.refresh();
        }}
      >
        Refresh cellar
      </button>
    </p>
  );
  const staleCapture =
    (cellar.stale || review.disconnected || review.reading?.current === false) &&
    !cellar.refreshRequired
      ? draft.captureId
      : undefined;
  const canStartNext = draft.captureId !== undefined && !draft.upload && !cellar.refreshRequired;
  return {
    review,
    warning,
    readOnly: recorded && !draft.upload && draft.temporary !== true,
    loading,
    canStartNext,
    staleCapture,
  };
}

function issue(
  g: Allocation,
  cellar: Cellar,
  claimed: boolean,
  review: Review,
  locations: Map<string, string>,
  eligible: Set<string>,
) {
  const { missing, outside } = selection(g, cellar);
  if (missing || outside) return "Check the selected beverage.";
  if (!claimed && g.bottles.some((b) => b.location !== "" && !locations.has(b.location)))
    return "Check the location.";
  if (g.existing?.selected.some((id) => !eligible.has(id)) === true)
    return "Check the selected bottles.";
  if (
    (!claimed && g.bottles.some((b) => needsCitation(b, review) || needsSizeCheck(b, review))) ||
    (g.existing && needsCitation(g.existing, review))
  )
    return "Check the cited label.";
  try {
    groupEntries(cellar.draft, g, claimed);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Check the details.";
  }
}

function summary(g: Allocation, cellar: Cellar, locations: Map<string, string>, claimed: boolean) {
  const identity = label(g, cellar.catalogue);
  const rows = claimed
    ? []
    : g.bottles.map((b) =>
        [
          b.quantity + " × " + identity,
          b.size !== "" && b.size + " mL",
          locations.get(b.location) ?? "Unplaced",
        ]
          .filter(Boolean)
          .join(" · "),
      );
  if (g.existing || claimed)
    rows.push(
      (correction(g) ? "Correct" : "Identify") +
        " " +
        (g.existing?.selected.length ?? 0) +
        " · " +
        identity,
    );
  return rows.join(", ");
}

type SummaryProps = Editor & {
  locations: Map<string, string>;
  eligible: Set<string>;
  target: Bottle | undefined;
  choices: ReturnType<typeof recordedChoices>;
};
function ActiveChoice(props: SummaryProps & { cancel: () => void }) {
  const { cellar, g, change, claimed, locations, eligible, target, choices, cancel } = props;
  const { draft, edit } = cellar;
  const { existing } = g;
  const { groups, active } = draft;
  const correcting = correction(g);
  return (
    <fieldset className="group">
      <legend>{groups.length > 1 ? "Group " + (active + 1) : "Beverage"}</legend>
      {correcting && target && (
        <p>
          {cellar.catalogue.get(target.beverageId ?? "")?.title} ·{" "}
          {bottleSummary(target, locations.get(target.locationId ?? "") ?? "Unplaced")}
        </p>
      )}
      <Identity {...props} />
      {needsConfirmation(g, draft) && (
        <div role="alert">
          The photos or reading behind this choice changed. Check the identity before saving.
          <button
            onClick={() => {
              change({
                previewUpload: undefined,
                selectionVersion: manualSelection(draft, g.beverage),
              });
            }}
          >
            Confirm my choice
          </button>
        </div>
      )}
      {!correcting && <ExistingBottles {...props} choices={choices} eligible={eligible} />}
      {existing && (
        <Citation
          {...props}
          bottle={existing}
          update={(source) => {
            change({
              existing: { ...existing, source },
              selectionVersion: manualSelection(draft, g.beverage),
            });
          }}
        />
      )}
      {groups.length > 1 && (
        <button
          onClick={() => {
            edit({
              ...draft,
              groups: groups.toSpliced(active, 1),
              active: Math.max(0, active - 1),
            });
          }}
        >
          Remove group
        </button>
      )}
      {!claimed && groups.length === 1 && existing && g.bottles.length === 0 && (
        <button onClick={cancel}>Cancel</button>
      )}
    </fieldset>
  );
}

function validCorrection(g: Allocation, target: Bottle | undefined) {
  return new Set(
    target && target.status === "inStock" && target.beverageId === g.existing?.expectedBeverageId
      ? [target.id]
      : [],
  );
}

function SaveDraft({
  draft,
  blocked,
  save,
  loading,
  correcting,
  caption,
}: {
  draft: Cellar["draft"];
  blocked: boolean;
  save: () => void;
  loading: boolean;
  correcting: boolean;
  caption: string;
}) {
  const shared = prerequisiteGroups(draft).length > 0;
  return (
    <>
      {shared && <p>Save shared beverages first, then confirm the bottles separately.</p>}
      <button className="primary" disabled={blocked} onClick={save}>
        {loading
          ? "Checking photos…"
          : shared
            ? "Save beverages first"
            : correcting
              ? "Save identity"
              : caption}
      </button>
    </>
  );
}
function Summary({
  cellar,
  g,
  claimed,
  review,
  locations,
  eligible,
  target,
  canStartNext,
  loading,
  start,
  showReceipt,
  newRows,
}: SummaryProps & {
  canStartNext: boolean;
  loading: boolean;
  start: (draft: Cellar["draft"]) => void;
  showReceipt: () => void;
  newRows: Row[];
}) {
  const { draft, edit, submit, setMessage } = cellar;
  const { groups, active } = draft;
  const correcting = correction(g);
  const available = correcting ? validCorrection(g, target) : eligible;
  const added = newRows.reduce((total, row) => total + (Number(row.quantity) || 0), 0);
  const assigned = groups.flatMap((entry) => entry.existing?.selected ?? []);
  const issues = groups.map((entry) => issue(entry, cellar, claimed, review, locations, available));
  const blocked =
    loading ||
    issues.some(Boolean) ||
    (cellar.stale && draft.captureId !== undefined) ||
    cellar.preparing ||
    cellar.refreshFailed ||
    cellar.refreshRequired ||
    !!draft.upload;

  function save() {
    showReceipt();
    try {
      void submit(submitDraft(draft, cellar.workspace, cellar.revision), true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the details.");
    }
  }

  function add(entry: Allocation) {
    edit({ ...draft, groups: [...groups, entry], active: groups.length });
  }

  return (
    <aside className="panel">
      <h2>
        {correcting
          ? "Correct this bottle"
          : newRows.length > 0
            ? "Your addition"
            : "Identify recorded stock"}
      </h2>
      {newRows.length > 1 && (
        <Destination
          label="Set all"
          locations={locations}
          value={newRows.every((b) => b.location === draft.location) ? draft.location : null}
          set={(location) => {
            edit(setAll(draft, location));
          }}
        />
      )}
      {groups.map((entry, i) => {
        const text = summary(entry, cellar, locations, claimed);
        return i === active ? (
          <div key={i}>
            <strong>{text}</strong>
            {issues[i] !== null && <p>{issues[i]}</p>}
          </div>
        ) : (
          <button
            key={i}
            onClick={() => {
              edit({ ...draft, active: i });
            }}
          >
            Edit group {i + 1} · {text}
            {issues[i] !== null && " · " + issues[i]}
          </button>
        );
      })}
      {claimed && <p>Only selected identities will change.</p>}
      <SaveDraft
        draft={draft}
        blocked={blocked}
        save={save}
        loading={loading}
        correcting={correcting}
        caption={actionLabel(added, assigned.length, newRows.length > 0)}
      />
      {!correcting && (
        <div className="actions">
          <button
            onClick={() => {
              add(claimed ? identify() : group(draft.location));
            }}
          >
            Add another group
          </button>
          {!claimed && eligible.size > 0 && (
            <button
              onClick={() => {
                add(identify());
              }}
            >
              Identify another beverage
            </button>
          )}
          {canStartNext && (
            <button
              onClick={() => {
                start(fresh(draft.location));
              }}
            >
              Next bottle
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

function PreviousLinks({
  draft,
  start,
}: {
  draft: Cellar["draft"];
  start: (draft: Cellar["draft"]) => void;
}) {
  return (
    <>
      {draft.beveragesSaved && <p>Shared beverages saved. Bottle changes still pending.</p>}
      {(draft.linkedCount ?? 0) > 0 && (
        <p>Photos already linked to {draft.linkedCount} bottles. Check Stock before adding more.</p>
      )}
      {draft.claim && !draft.upload && draft.evidenceIds.length > 0 && (
        <button
          onClick={() => {
            start({
              ...draft,
              reusePhotos: true,
              claim: undefined,
              groups: [group(draft.location)],
              active: 0,
            });
          }}
        >
          Use photos for a new addition
        </button>
      )}
    </>
  );
}
export function CellarIntake({
  showReceipt,
  cellar,
  findMatches,
  start,
  cancel,
}: {
  cellar: Cellar;
  showReceipt: () => void;
  findMatches: (text: string, beverageId?: string) => void;
  start: (draft: Cellar["draft"]) => void;
  cancel: () => void;
}): React.ReactElement {
  const { draft, edit, workspace } = cellar;
  const { data } = workspace;
  const { resume, notice, blocked: opening } = useResume(cellar, start);
  const locations = useMemo(() => locationNames(data.locations), [data.locations]);
  const linked = draft.claim?.ids;
  const claimed = linked !== undefined;
  const { groups, active } = draft;
  const g = groups[active];
  if (!g) throw new Error("Missing active beverage.");
  const correcting = correction(g);
  const eligible = useMemo(
    () => (correcting ? new Set<string>() : identifiable(data.bottles)),
    [correcting, data.bottles],
  );
  const target = correcting
    ? data.bottles.find((b) => b.id === g.existing?.selected[0])
    : undefined;
  const choices =
    !correcting && (claimed || g.existing)
      ? recordedChoices(cellar, locations, linked, eligible)
      : [];
  const newRows = claimed ? [] : groups.flatMap((entry) => entry.bottles);
  const change = (patch: Partial<Allocation>) => {
    edit({ ...draft, groups: groups.with(active, { ...g, ...patch }) });
  };
  const recorded = claimed && choices.length === 0 && !cellar.refreshRequired;
  const { review, warning, readOnly, loading, canStartNext, staleCapture } = useCaptureContext(
    cellar,
    recorded,
  );
  const props = { g, cellar, review, change, claimed, locations, eligible, target, choices };
  const labels = loading ? (
    <p role="status">Checking previous photo review…</p>
  ) : (
    <CellarLabels
      readOnly={readOnly}
      claimed={claimed}
      cellar={cellar}
      review={review}
      findMatches={findMatches}
    />
  );
  const reviewControls = (
    <>
      {notice}
      <PreviousLinks draft={draft} start={start} />
      {staleCapture !== undefined && !opening && (
        <button
          disabled={!!draft.upload}
          onClick={() => {
            void resume(staleCapture);
          }}
        >
          Review latest choices
        </button>
      )}
    </>
  );
  if (recorded)
    return (
      <fieldset disabled={opening}>
        <RecordedScan draft={draft} start={start}>
          {reviewControls}
          {warning}
          {labels}
        </RecordedScan>
      </fieldset>
    );
  return (
    <fieldset className="layout" disabled={opening}>
      <div className="panel">
        {reviewControls}
        <div className="body">
          {warning}
          {!draft.find && !claimed && !correcting && (
            <NewRows {...props} locations={locations} rowCount={newRows.length} />
          )}
          {!correcting && labels}
          {!draft.find && <ActiveChoice {...props} cancel={cancel} />}
        </div>
      </div>
      {draft.find ? (
        <aside className="panel">
          <h2>Find a bottle</h2>
          <p>Temporary photos expire unless you keep them. A lookup never adds stock.</p>
        </aside>
      ) : (
        <Summary
          loading={loading}
          {...props}
          start={start}
          canStartNext={canStartNext}
          showReceipt={showReceipt}
          newRows={newRows}
        />
      )}
    </fieldset>
  );
}

function RecordedScan({
  draft,
  start,
  children,
}: {
  draft: Cellar["draft"];
  start: (draft: Cellar["draft"]) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="panel">
      <h2>No bottles available to identify</h2>
      <p>This addition is already recorded.</p>
      {children}
      {!draft.upload && (
        <button
          onClick={() => {
            start(fresh(draft.location));
          }}
        >
          Next bottle
        </button>
      )}
    </div>
  );
}
