import { identifiable } from "../shared/cellar-allocation.ts";
import { useResume } from "./useResume.tsx";
import { searchFor } from "./cellar-search.ts";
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
  recordedBottles,
  type Bottle,
  type Allocation,
} from "./cellar-intake.ts";
import type { Cellar } from "./useCellar.ts";
import { CellarLabels, useLabelReview } from "./CellarLabels.tsx";

function recordedChoices(bottles: Bottle[], { catalogue }: Cellar, locations: Map<string, string>) {
  const choices = bottles.map((b) => {
    const beverage = catalogue.get(b.beverageId ?? "");
    const place = locations.get(b.locationId ?? "") ?? "Unplaced";
    const text = [beverage?.title ?? "Unidentified", bottleSummary(b, place)].join(" · ");
    return { id: b.id, text };
  });
  return distinguish(choices);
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
}: {
  cellar: Cellar;
  choices: ReturnType<typeof recordedChoices>;
  eligible: ReadonlySet<string>;
}) {
  const { draft, edit, catalogue } = cellar;
  const options = draft.groups.flatMap((g, i) =>
    g.bottles.map((subset, k) => ({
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
              disabled={disabled}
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

function needsCitation(bottle: Subset, review: Review) {
  const { source } = bottle;
  return (
    source !== undefined &&
    (source.readingId !== review.reading?.readingId ||
      review.result?.subjects?.some((s) =>
        s.regions.some((r) => JSON.stringify(r) === JSON.stringify(source.region)),
      ) !== true)
  );
}

function Group({
  cellar,
  g,
  index,
  identify,
  prompt,
  review,
}: {
  review: Review;
  cellar: Cellar;
  g: Allocation;
  index: number;
  identify: boolean;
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
        bottles: g.bottles.map((b) => (needsCitation(b, review) ? b : { ...b, source: undefined })),
      },
      beverage === g.beverage ? g : { ...group(), search: g.search },
    );
  }
  const { missing, outside } = selection(g, cellar);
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
            {needsCitation(bottle, review) &&
              !cellar.refreshRequired &&
              (review.reading !== undefined ||
                review.disconnected ||
                draft.readingId === undefined ||
                draft.requiresSelection === true) && (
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
                        bottles: g.bottles.map((b, i) =>
                          i === k ? { ...b, source: undefined } : b,
                        ),
                      });
                    }}
                  >
                    Continue without citation
                  </button>
                </div>
              )}
            {!identify && (
              <div className="pair">
                <label>
                  Quantity
                  <input
                    type="number"
                    min="1"
                    max="32"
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

function repeatChoice(draft: Cellar["draft"], review: ReturnType<typeof useLabelReview>) {
  // Free text may correct the reading. Leave the choice to the owner in that case.
  if (draft.note.trim() || (draft.instruction ?? "").trim() || review.notes.length > 0) return null;
  const candidate = review.choices.length === 1 ? review.choices[0]?.repeat : undefined;
  const region = review.result?.subjects?.[0]?.regions.find(
    (r) => r.image_index === review.choices[0]?.supportingView,
  );
  if (!candidate || !region || !review.reading) return null;
  return { candidate, source: { readingId: review.reading.readingId, region } };
}

// The named button is itself the choice. A reading never edits the draft.
function addition(
  { draft, workspace, catalogue }: Cellar,
  review: ReturnType<typeof useLabelReview>,
  identify: boolean,
) {
  const [row] = draft.groups;
  const bottle = row?.bottles[0];
  if (
    identify ||
    draft.find ||
    draft.groups.length !== 1 ||
    row?.beverage !== "" ||
    row.bottles.length !== 1 ||
    !bottle
  ) {
    return {
      proposal: draft,
      undecided: draft.groups.some((g) => g.beverage === "" || (identify && g.beverage === null)),
    };
  }
  const offer = repeatChoice(draft, review);
  if (!offer || draft.upload || row.search || bottle.source) {
    return { proposal: draft, undecided: true };
  }
  const { candidate, source } = offer;
  const name = catalogue.get(candidate.id)?.title ?? candidate.name;
  const suggestion = "Suggested · " + name;
  const location =
    workspace.data.locations.find((l) => l.id === draft.location)?.name ?? "Unplaced";
  const size = bottle.size === "" ? "" : " · " + bottle.size + " mL";
  return {
    proposal: {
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

function actionLabel(identify: boolean, count: number, namedAction: string | undefined) {
  if (namedAction !== undefined) return namedAction;
  return (identify ? "Identify " : "Add ") + count + (count === 1 ? " bottle" : " bottles");
}

export function CellarIntake({
  cellar,
  findMatches,
  start,
}: {
  cellar: Cellar;
  findMatches: (text: string, beverageId?: string) => void;
  start: (draft: Cellar["draft"]) => void;
}): React.ReactElement {
  const { draft, edit, workspace, submit, setMessage } = cellar;
  const { data } = workspace;
  const linked = useMemo(
    () => (draft.captureId === undefined ? undefined : recordedBottles(data).get(draft.captureId)),
    [draft.captureId, data],
  );
  const locations = useMemo(() => locationNames(data.locations), [data.locations]);
  const recorded = linked ?? [];
  const choices = recordedChoices(recorded, cellar, locations);
  const eligible = identifiable(recorded);
  const identify = linked !== undefined;
  const assigned = new Set(draft.groups.flatMap((g) => g.bottles.flatMap((b) => b.selected)));
  const emptySelection = draft.groups.some((g) =>
    g.bottles.some((b) => identify && b.selected.length === 0),
  );
  const review = useLabelReview(cellar);
  const { resume, notice, blocked: opening } = useResume(cellar, start);

  const { proposal, prompt, namedAction, undecided } = addition(cellar, review, identify);
  const needsReview = draft.groups.some(
    (g) => needsConfirmation(g, draft) || g.bottles.some((b) => needsCitation(b, review)),
  );
  const unavailable = [...assigned].some((id) => !eligible.has(id));
  const invalidChoice = draft.groups.some((g) => {
    const { missing, outside } = selection(g, cellar);
    return missing || outside;
  });
  function count(g: Allocation) {
    return g.bottles.reduce((n, b) => n + (identify ? b.selected.length : Number(b.quantity)), 0);
  }
  const total = draft.groups.reduce((sum, g) => sum + count(g), 0);
  const blocked = [
    total < 1,
    undecided,
    unavailable,
    invalidChoice,
    emptySelection,
    opening,
    cellar.stale,
    cellar.refreshRequired,
    draft.upload !== undefined,
    needsReview,
  ].some(Boolean);
  function save() {
    try {
      void submit(submitDraft(proposal, workspace), true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the details.");
    }
  }
  if (linked?.length === 0 && !cellar.refreshRequired)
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
          <CellarLabels start={start} cellar={cellar} review={review} findMatches={findMatches}>
            {!draft.find && (
              <>
                {draft.groups.map((g, i) => (
                  <Group
                    key={i}
                    cellar={cellar}
                    g={g}
                    index={i}
                    identify={identify}
                    prompt={prompt}
                    review={review}
                  />
                ))}
                <button
                  onClick={() => {
                    edit({ ...draft, groups: [...draft.groups, group()] });
                  }}
                >
                  Add another group
                </button>
                {identify && (
                  <RecordedChoices cellar={cellar} choices={choices} eligible={eligible} />
                )}
              </>
            )}
          </CellarLabels>
          {!draft.find && draft.captureId !== undefined && (
            <>
              <label>
                Correction or review note
                <textarea
                  value={draft.note}
                  onChange={(e) => {
                    edit({ ...draft, note: e.target.value });
                  }}
                />
              </label>
              <details>
                <summary>Investigate later</summary>
                <label>
                  Standing instruction for Codex
                  <textarea
                    value={draft.instruction ?? ""}
                    onChange={(e) => {
                      edit({ ...draft, instruction: e.target.value });
                    }}
                  />
                </label>
                <small>
                  This instruction is shared with future chats when you{" "}
                  {identify ? "identify" : "add"} the bottles. No message will be sent.
                </small>
              </details>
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
        <aside className="panel">
          <h2>{identify ? "Identify recorded stock" : "Your addition"}</h2>
          {!identify && (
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
              {!identify && (
                <>
                  {" "}
                  Select <strong>Unidentified</strong> to add without a name.
                </>
              )}
            </p>
          ) : (
            proposal.groups.map((g, i) => (
              <p key={i}>
                <strong>
                  {count(g)} × {label(g, cellar.catalogue)}
                </strong>{" "}
                {!identify &&
                  g.bottles
                    .map((b) =>
                      b.size === ""
                        ? ""
                        : (g.bottles.length > 1 ? b.quantity + " × " : "") + b.size + " mL",
                    )
                    .filter(Boolean)
                    .join(", ")}
              </p>
            ))
          )}
          {identify && (
            <p>{linked.length} already recorded. Only selected identities will change.</p>
          )}
          {cellar.stale && draft.captureId === undefined && (
            <button onClick={cellar.review}>I reviewed the latest cellar</button>
          )}
          <button key={namedAction} className="primary" disabled={blocked} onClick={save}>
            {actionLabel(identify, total, namedAction)}
          </button>
        </aside>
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
