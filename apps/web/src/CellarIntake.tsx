import { useResume } from "./useResume.tsx";
import { maximumActions } from "../shared/cellar-change.ts";
import { searchFor } from "../shared/cellar-search.ts";
import { locationNames } from "./cellar-stock.ts";
import { useMemo } from "react";
import {
  submitDraft,
  manualSelection,
  needsConfirmation,
  fresh,
  group,
  identityLabels,
  part,
  label,
  distinguish,
  bottleSummary,
  claimedIds,
  identifiable,
  type Bottle,
  type Allocation,
} from "./cellar-intake.ts";
import { useWorkspaceView, type Cellar } from "./useCellar.ts";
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
  if (g.beverage === null || g.beverage === "" || g.beverage === "new")
    return { missing: false, outside: false };
  const record = cellar.catalogue.get(g.beverage)?.v;
  return { missing: !record, outside: !!record && g.search !== "" && !searchFor(g.search)(record) };
}

// A physical bottle has at most one destination, including when a
// group has separate subsets citing different views.
function RecordedChoices({
  cellar,
  choices,
  eligible,
  claimed,
}: {
  cellar: Cellar;
  choices: ReturnType<typeof recordedChoices>;
  claimed: boolean;
  eligible: ReadonlySet<string>;
}) {
  const { draft, edit, catalogue } = cellar;
  const options = draft.groups.flatMap((g, i) =>
    !claimed && g.identify !== true
      ? []
      : g.bottles.map((subset, k) => ({
          subset,
          value: i + "-" + k,
          title:
            "Group " +
            (i + 1) +
            " · " +
            label(g, catalogue) +
            (g.bottles.length > 1 ? " · Subset " + (k + 1) : ""),
        })),
  );
  const selected = new Map(
    options.flatMap((o) => o.subset.selected.map((id) => [id, o.value] as const)),
  );
  function assign(id: string, value: string) {
    edit({
      ...draft,
      groups: draft.groups.map((g, i) => ({
        ...g,
        bottles: g.bottles.map((b, k) => {
          if (i + "-" + k === value) return { ...b, selected: [...b.selected, id] };
          return b.selected.includes(id)
            ? { ...b, selected: b.selected.filter((item) => item !== id) }
            : b;
        }),
      })),
    });
  }
  const single = options.length === 1 ? options[0] : undefined;
  return (
    <fieldset className="assignments">
      <legend>Choose recorded bottles</legend>
      {choices.map(({ id, text }) => {
        const value = selected.get(id) ?? "";
        const disabled = !eligible.has(id);
        if (single)
          return (
            <label key={id} className="choice">
              <input
                type="checkbox"
                value={id}
                checked={value !== ""}
                disabled={disabled && !value}
                onChange={(e) => {
                  assign(id, e.target.checked ? single.value : "");
                }}
              />
              {text}
            </label>
          );
        return (
          <label key={id}>
            {text}
            <select
              value={value}
              disabled={disabled && !value}
              onChange={(e) => {
                assign(id, e.target.value);
              }}
            >
              <option value="">Leave unchanged</option>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.title}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </fieldset>
  );
}

type Subset = Allocation["bottles"][number];
type Review = ReturnType<typeof useLabelReview>;

function citedSubject({ source }: Subset, review: Review) {
  return source && source.readingId === review.reading?.readingId
    ? review.result?.subjects?.find((s) =>
        s.regions.some((r) => JSON.stringify(r) === JSON.stringify(source.region)),
      )
    : undefined;
}

function needsCitation(bottle: Subset, review: Review) {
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

function Amount({ bottle, update }: { bottle: Subset; update: (patch: Partial<Subset>) => void }) {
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
            update({ size: e.target.value });
          }}
        />
      </label>
    </div>
  );
}

// Keep the fields above the changing photo controls while the owner is typing.
// Mixed additions instead put the same fields beside each subset.
function SingleAmount({ cellar, hasIdentify }: { cellar: Cellar; hasIdentify: boolean }) {
  const { draft, edit } = cellar;
  const [g] = draft.groups;
  const bottle = g?.bottles[0];
  if (draft.find || hasIdentify || !g || !bottle || draft.groups.length > 1 || g.bottles.length > 1)
    return null;
  return (
    <Amount
      bottle={bottle}
      update={(patch) => {
        edit({ ...draft, groups: [{ ...g, bottles: [{ ...bottle, ...patch }] }] });
      }}
    />
  );
}

function Group({
  cellar,
  g,
  index,
  identify,
  claimed,
  locations,
  prompt,
  review,
}: {
  review: Review;
  cellar: Cellar;
  g: Allocation;
  index: number;
  identify: boolean;
  claimed: boolean;
  locations: Map<string, string>;
  prompt: string | undefined;
}) {
  const {
    draft,
    edit,
    workspace: { data },
  } = cellar;
  function change(patch: Partial<Allocation>, base = g) {
    edit({
      ...draft,
      groups: draft.groups.map((row, i) => (i === index ? { ...base, ...patch } : row)),
    });
  }
  function choose(patch: Partial<Allocation>) {
    const beverage = patch.beverage === undefined ? g.beverage : patch.beverage;
    // A retake or correction can replace the label while the catalogue is open.
    const subject =
      patch.beverage === "new"
        ? g.bottles.map((b) => citedSubject(b, review)).find((s) => s !== undefined)
        : undefined;
    const description = subject && review.description(subject);
    change(
      {
        ...patch,
        previewUpload:
          beverage !== null &&
          beverage !== "" &&
          draft.evidenceIds.length === 0 &&
          cellar.previews.length > 0
            ? draft.upload?.id
            : undefined,
        selectionVersion: manualSelection(draft, beverage),
        bottles:
          description || (beverage === "new" && g.beverage === "new")
            ? g.bottles
            : g.bottles.map((b) => (needsCitation(b, review) ? b : { ...b, source: undefined })),
      },
      beverage === g.beverage
        ? g
        : { ...group(), identify: g.identify, search: g.search, ...description },
    );
  }
  const multiple = g.bottles.length > 1 || draft.groups.length > 1;
  const { missing, outside } = selection(g, cellar);
  const waiting = cellar.preparing || cellar.refreshFailed;
  const options = useMemo(() => {
    const matches = searchFor(g.search);
    return data.beverages
      .filter((v) => v.id === g.beverage || matches(v))
      .map((v) => (
        <option key={v.id} value={v.id}>
          {cellar.catalogue.get(v.id)?.title}
        </option>
      ));
  }, [data.beverages, cellar.catalogue, g.search, g.beverage]);
  return (
    <fieldset className="group">
      <legend>{draft.groups.length > 1 ? "Group " + (index + 1) : "Beverage"}</legend>
      {!claimed &&
        (identify || data.bottles.some((b) => b.status === "inStock" && b.beverageId === null)) && (
          <label className="choice">
            <input
              type="checkbox"
              disabled={waiting}
              checked={identify}
              onChange={(event) => {
                change({
                  identify: event.target.checked,
                  bottles: g.bottles.map((b) => ({ ...b, selected: [] })),
                });
              }}
            />
            Identify existing bottles
          </label>
        )}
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
        Identity
        <select
          disabled={waiting}
          value={g.beverage ?? (identify ? "" : "unidentified")}
          onChange={(e) => {
            choose({ beverage: e.target.value === "unidentified" ? null : e.target.value });
          }}
        >
          <option value="">{prompt ?? identityLabels.choose}</option>
          {!identify && <option value="unidentified">{identityLabels.unidentified}</option>}
          <option value="new">{identityLabels.describe}</option>
          {missing && (
            <option value={g.beverage ?? ""} disabled>
              {identityLabels.unavailable}
            </option>
          )}
          {options}
        </select>
      </label>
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
      {g.beverage === "new" && (
        <>
          <label>
            Description
            <input
              value={g.name}
              onChange={(e) => {
                choose({ name: e.target.value });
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
                choose({ vintage: e.target.value });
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
                    choose({ [field]: e.target.value });
                  }}
                />
              </label>
            ))}
          </details>
        </>
      )}
      {needsConfirmation(g, draft) && (
        <div role="alert">
          The photos or reading behind this choice changed. Check the identity before saving.
          <button
            onClick={() => {
              choose({});
            }}
          >
            Confirm my choice
          </button>
        </div>
      )}
      {g.bottles.map((bottle, k) => {
        function update(patch: Partial<typeof bottle>) {
          change({ bottles: g.bottles.map((b, i) => (i === k ? { ...b, ...patch } : b)) });
        }
        return (
          <div key={k}>
            {identify && g.bottles.length > 1 && (
              <strong>
                Subset {k + 1} · {bottle.selected.length} selected
              </strong>
            )}
            {bottle.source && (
              <small>
                Reading image {bottle.source.region.image_index} · {bottle.source.region.x}% across,{" "}
                {bottle.source.region.y}% down
              </small>
            )}
            {needsCitation(bottle, review) && canCheckCitation(cellar, review) && (
              <div className="selection-warning">
                <p role="alert">
                  This citation could not be confirmed. Check the label or continue without it.
                </p>
                {g.beverage !== "" &&
                  g.beverage !== null &&
                  review.result?.subjects?.map((subject) =>
                    subject.regions.map((region) => (
                      <button
                        key={JSON.stringify([subject.name, region])}
                        onClick={() => {
                          if (review.reading)
                            update({ source: { readingId: review.reading.readingId, region } });
                        }}
                      >
                        Cite {subject.name} · View {region.image_index} · {region.x}% across,{" "}
                        {region.y}% down · {region.width}% wide, {region.height}% high
                      </button>
                    )),
                  )}
                <button
                  onClick={() => {
                    change({
                      selectionVersion: manualSelection(draft, g.beverage),
                      bottles: g.bottles.map((b, i) => (i === k ? { ...b, source: undefined } : b)),
                    });
                  }}
                >
                  Continue without citation
                </button>
              </div>
            )}
            {!identify && multiple && <Amount bottle={bottle} update={update} />}
            {!identify && (multiple || bottle.location !== undefined) && (
              <label>
                Location for these bottles
                <select
                  value={bottle.location === undefined ? "" : "id:" + bottle.location}
                  onChange={(e) => {
                    update({ location: e.target.value ? e.target.value.slice(3) : undefined });
                  }}
                >
                  <option value="">Use main location</option>
                  <option value="id:">Unplaced</option>
                  {[...locations].map(([id, name]) => (
                    <option key={id} value={"id:" + id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {g.bottles.length > 1 && (
              <button
                onClick={() => {
                  change({ bottles: g.bottles.filter((_, i) => i !== k) });
                }}
              >
                Remove {identify ? "subset" : "size"}
              </button>
            )}
          </div>
        );
      })}
      {!identify && (
        <button
          onClick={() => {
            change({ bottles: [...g.bottles, part()] });
          }}
        >
          Add another size
        </button>
      )}
      {draft.groups.length > 1 && (
        <button
          onClick={() => {
            edit({ ...draft, groups: draft.groups.filter((_, i) => i !== index) });
          }}
        >
          Remove group
        </button>
      )}
    </fieldset>
  );
}

function repeatChoice(review: ReturnType<typeof useLabelReview>) {
  const candidate = review.choices.length === 1 ? review.choices[0]?.repeat : undefined;
  const region = review.result?.subjects?.[0]?.regions.find(
    (r) => r.image_index === review.choices[0]?.supportingView,
  );
  if (!candidate || !region || !review.reading) return null;
  return { candidate, source: { readingId: review.reading.readingId, region } };
}

// The named button is itself the choice. A reading never edits the draft.
function addition(
  { draft, catalogue }: Cellar,
  locations: Map<string, string>,
  review: ReturnType<typeof useLabelReview>,
  claimed: boolean,
) {
  const [row] = draft.groups;
  if (!row) return { decision: draft, undecided: true };
  const bottle = row.bottles[0];
  if (
    claimed ||
    row.identify === true ||
    draft.find ||
    draft.groups.length !== 1 ||
    row.beverage !== "" ||
    row.bottles.length !== 1 ||
    !bottle
  ) {
    return {
      decision: draft,
      undecided: draft.groups.some(
        (g) => g.beverage === "" || ((claimed || g.identify === true) && g.beverage === null),
      ),
    };
  }
  const offer = repeatChoice(review);
  if (!offer || draft.upload || row.search || bottle.source) {
    return { decision: draft, undecided: true };
  }
  const { candidate, source } = offer;
  const name = catalogue.get(candidate.id)?.title ?? candidate.name;
  const suggestion = "Suggested · " + name;
  const location = locations.get(bottle.location ?? draft.location) ?? "Unplaced";
  const size = bottle.size === "" ? "" : " · " + bottle.size + " mL";
  return {
    decision: {
      ...draft,
      groups: [{ ...row, beverage: candidate.id, bottles: [{ ...bottle, source }] }],
    },
    prompt: Array.from(catalogue.values()).some((v) => v.title === suggestion)
      ? undefined
      : suggestion,
    namedAction: "Add " + bottle.quantity + " × " + name + size + " · " + location,
    undecided: false,
  };
}

function actionLabel(added: number, identified: number, hasAdd: boolean) {
  if (hasAdd && identified) return "Add " + added + " and identify " + identified;
  const count = hasAdd ? added : identified;
  return (hasAdd ? "Add " : "Identify ") + count + (count === 1 ? " bottle" : " bottles");
}

function useCaptureContext(cellar: Cellar) {
  const { draft, workspace } = cellar;
  const known = workspace.photosLoaded === true || draft.captureId === cellar.freshCapture;
  const needsContext = draft.captureId !== undefined && !cellar.refreshRequired && !known;
  const context = useWorkspaceView(cellar, needsContext ? "photos=1" : undefined, draft.captureId);
  const data = known ? workspace.data : context.data;
  const review = useLabelReview(cellar, data?.annotations);
  const loading = needsContext && !data && !context.failed;
  const warning = context.failed && (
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
  const canStartNext = draft.captureId !== undefined && !draft.upload && !cellar.refreshRequired;
  return {
    workspace: data ? { ...workspace, data } : workspace,
    review,
    warning,
    loading,
    canStartNext,
  };
}

export function CellarIntake({
  showReceipt,
  cellar,
  findMatches,
  start,
}: {
  cellar: Cellar;
  showReceipt: () => void;
  findMatches: (text: string, beverageId?: string) => void;
  start: (draft: Cellar["draft"]) => void;
}): React.ReactElement {
  const { draft, edit, submit, setMessage } = cellar;
  const { workspace, review, warning, loading, canStartNext } = useCaptureContext(cellar);
  const { data } = workspace;
  const linked = claimedIds(draft, data);
  const locations = useMemo(() => locationNames(data.locations), [data.locations]);
  const claimed = linked !== undefined;
  const identifies = (g: Allocation) => claimed || g.identify === true;
  const hasIdentify = draft.groups.some(identifies);
  const hasAdd = draft.groups.some((g) => !identifies(g));
  const eligible = useMemo(
    () => identifiable(hasIdentify ? data.bottles : []),
    [hasIdentify, data.bottles],
  );
  const assigned = new Set(draft.groups.flatMap((g) => g.bottles.flatMap((b) => b.selected)));
  const choices = hasIdentify ? recordedChoices(cellar, locations, linked, eligible) : [];
  const emptySelection = draft.groups.some(
    (g) => identifies(g) && g.bottles.some((b) => b.selected.length === 0),
  );
  const { resume, notice, blocked: opening } = useResume(cellar, start);

  const { decision, prompt, namedAction, undecided } = addition(cellar, locations, review, claimed);
  const needsReview = draft.groups.some(
    (g) => needsConfirmation(g, draft) || g.bottles.some((b) => needsCitation(b, review)),
  );
  const unavailable = [...assigned].some((id) => !eligible.has(id));
  const invalidChoice = draft.groups.some((g) => {
    const { missing, outside } = selection(g, cellar);
    return missing || outside;
  });
  function count(g: Allocation) {
    return g.bottles.reduce(
      (n, b) => n + (identifies(g) ? b.selected.length : Number(b.quantity)),
      0,
    );
  }
  const added = draft.groups.reduce((sum, g) => sum + (identifies(g) ? 0 : count(g)), 0);
  const blocked = [
    added + assigned.size < 1,
    undecided,
    unavailable,
    invalidChoice,
    emptySelection,
    opening,
    cellar.stale && draft.captureId !== undefined,
    cellar.preparing,
    cellar.refreshFailed,
    cellar.refreshRequired,
    draft.upload !== undefined,
    needsReview,
  ].some(Boolean);
  function save() {
    showReceipt();
    try {
      void submit(submitDraft(decision, workspace, cellar.revision), true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the details.");
    }
  }
  if (loading) return <p role="status">Checking previous photo review…</p>;
  if (claimed && choices.length === 0 && !cellar.refreshRequired)
    return (
      <div className="panel">
        <h2>No bottles available to identify</h2>
        <p>This addition is already recorded.</p>
        <button
          onClick={() => {
            start(fresh(draft.location));
          }}
        >
          Next bottle
        </button>
      </div>
    );
  return (
    <div className="layout">
      <div className="panel">
        {notice}
        <ReviewChanges
          cellar={cellar}
          resume={resume}
          opening={opening}
          unavailable={unavailable}
          eligible={eligible}
        />
        <fieldset className="body" disabled={opening}>
          <SingleAmount cellar={cellar} hasIdentify={hasIdentify} />
          {warning}
          <CellarLabels cellar={cellar} review={review} findMatches={findMatches} />
          {!draft.find && (
            <>
              {draft.groups.map((g, i) => (
                <Group
                  key={i}
                  cellar={cellar}
                  g={g}
                  index={i}
                  identify={identifies(g)}
                  claimed={claimed}
                  locations={locations}
                  prompt={prompt}
                  review={review}
                />
              ))}

              {hasIdentify && (
                <RecordedChoices
                  cellar={cellar}
                  choices={choices}
                  eligible={eligible}
                  claimed={claimed}
                />
              )}
            </>
          )}
        </fieldset>
      </div>
      {draft.find ? (
        <aside className="panel">
          <h2>Find a bottle</h2>
          <p>Temporary photos expire unless you keep them. A lookup never adds stock.</p>
        </aside>
      ) : (
        <aside className="panel" data-repeat={namedAction !== undefined}>
          <h2>{hasAdd ? "Your addition" : "Identify recorded stock"}</h2>
          {hasAdd && (
            <label>
              Location
              <select
                disabled={opening}
                value={draft.location}
                onChange={(e) => {
                  edit({ ...draft, location: e.target.value, locationEdited: true });
                }}
              >
                <option value="">Unplaced</option>
                {[...locations].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {undecided ? (
            <p>
              Choose a beverage for each group.
              {hasAdd && (
                <>
                  {" "}
                  Select <strong>Unidentified</strong> to add without a name.
                </>
              )}
            </p>
          ) : (
            decision.groups.map((g, i) => (
              <p key={i}>
                <strong>
                  {count(g)} × {label(g, cellar.catalogue)}
                </strong>{" "}
                {!identifies(g) &&
                  g.bottles
                    .map((b) =>
                      [
                        g.bottles.length > 1 ? b.quantity + " ×" : "",
                        b.size === "" ? "" : b.size + " mL",
                        b.location === undefined ? "" : (locations.get(b.location) ?? "Unplaced"),
                      ]
                        .filter(Boolean)
                        .join(" "),
                    )
                    .filter(Boolean)
                    .join(", ")}
              </p>
            ))
          )}
          {claimed && <p>This scan has already been used. Only selected identities will change.</p>}
          <button key={namedAction} className="primary" disabled={blocked} onClick={save}>
            {namedAction ?? actionLabel(added, assigned.size, hasAdd)}
          </button>
        </aside>
      )}
      {!draft.find && (
        <fieldset className="body extras" disabled={opening}>
          <div className="actions">
            <button
              onClick={() => {
                edit({ ...draft, groups: [...draft.groups, group()] });
              }}
            >
              Add another group
            </button>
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
          <label>
            Correction or review note
            <textarea
              value={draft.note}
              onChange={(e) => {
                edit({ ...draft, note: e.target.value });
              }}
            />
          </label>
        </fieldset>
      )}
    </div>
  );
}

function ReviewChanges({
  cellar,
  resume,
  opening,
  unavailable,
  eligible,
}: {
  cellar: Cellar;
  resume: (id: string) => Promise<void>;
  opening: boolean;
  unavailable: boolean;
  eligible: ReadonlySet<string>;
}) {
  const { draft, edit } = cellar;
  const staleCapture = cellar.stale && !cellar.refreshRequired ? draft.captureId : undefined;
  return (
    <>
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
      {unavailable && staleCapture === undefined && (
        <div role="alert">
          Some selected bottles are no longer available.
          <button
            onClick={() => {
              edit({
                ...draft,
                groups: draft.groups.map((g) => ({
                  ...g,
                  bottles: g.bottles.map((b) => ({
                    ...b,
                    selected: b.selected.filter((id) => eligible.has(id)),
                  })),
                })),
              });
            }}
          >
            Clear unavailable selections
          </button>
        </div>
      )}
    </>
  );
}
