import { searchFor } from "./cellar-search.ts";
import { locationNames } from "./cellar-stock.ts";
import {
  distinguish,
  batch,
  bottleSummary,
  group,
  fresh,
  label,
  type Allocation,
  type Bottle,
  recordedBottles,
} from "./cellar-intake.ts";
import type { Cellar } from "./useCellar.ts";
import { CellarLabels, useReading, type ReadingReview } from "./CellarLabels.tsx";

function recordedChoices(bottles: Bottle[], { catalogue }: Cellar, locations: Map<string, string>) {
  const choices = bottles.map((b) => {
    const beverage = catalogue.get(b.beverageId ?? "");
    const place = locations.get(b.locationId ?? "") ?? "Unplaced";
    const text = [beverage?.title ?? "Unidentified", bottleSummary(b, place)].join(" · ");
    return { id: b.id, text };
  });
  return distinguish(choices);
}

function catalogueChoices(g: Allocation, data: Cellar["workspace"]["data"]) {
  const search = searchFor(g.search);
  const selected = data.beverages.find((v) => v.id === g.beverage);
  const missing = !!g.beverage && g.beverage !== "new" && !selected;
  const outside = !!selected && !search(selected);
  return {
    g,
    matches: data.beverages.filter((v) => v === selected || search(v)),
    outside,
    missing,
  };
}

function Group({
  cellar,
  index,
  choices,
  catalogue,
  review,
}: {
  catalogue: ReturnType<typeof catalogueChoices>;
  review: ReadingReview;
  cellar: Cellar;
  index: number;
  choices: { id: string; text: string }[];
}) {
  const { draft, edit } = cellar;
  const { g, matches, outside, missing } = catalogue;
  const { reading } = review;
  const needsCitation = review.needsCitationReview(g);
  const checkingCitation =
    !reading && !review.disconnected && g.source?.readingId === draft.readingId;
  function change(patch: Partial<Allocation>) {
    edit({
      ...draft,
      groups: draft.groups.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  }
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
          value={g.beverage}
          onChange={(e) => {
            const beverage = e.target.value;
            change({
              beverage,
              ...(beverage === "" && !needsCitation ? { source: undefined } : {}),
            });
          }}
        >
          <option value="">Unidentified</option>
          <option value="new">Describe a new beverage</option>
          {missing && (
            <option value={g.beverage} disabled>
              Unavailable beverage
            </option>
          )}
          {matches.map((v) => (
            <option key={v.id} value={v.id}>
              {cellar.catalogue.get(v.id)?.title}
            </option>
          ))}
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
        <label>
          Description
          <input
            value={g.name}
            onChange={(e) => {
              change({ name: e.target.value });
            }}
            placeholder="Producer, name, year or edition"
          />
        </label>
      )}
      {g.source && !checkingCitation && (
        <>
          {g.beverage === "" && (
            <small>
              Unidentified bottles keep the photos. Choose an identity to cite a reading on this
              bottle.
            </small>
          )}
          {needsCitation ? (
            <div className="selection-warning">
              <p role="alert">
                This citation could not be confirmed. Choose a current label or continue without it.
              </p>
              {reading?.current === true &&
                reading.result?.subjects?.map((s) =>
                  s.regions.map((region) => (
                    <button
                      key={JSON.stringify([s.name, region])}
                      onClick={() => {
                        change({ source: { readingId: reading.readingId, region } });
                      }}
                    >
                      Cite {s.name} · View {region.image_index} · {region.x}% across, {region.y}%
                      down · {region.width}% wide, {region.height}% high
                    </button>
                  )),
                )}
              <button
                onClick={() => {
                  change({ source: undefined });
                }}
              >
                Continue without citation
              </button>
            </div>
          ) : (
            <small>
              From view {g.source.region.image_index} · {g.source.region.x}% across,{" "}
              {g.source.region.y}% down
            </small>
          )}
        </>
      )}
      {choices.length > 0 ? (
        <fieldset>
          <legend>Choose recorded bottles</legend>
          {choices.map(({ id, text }) => (
            <label className="choice" key={id}>
              <input
                type="checkbox"
                value={id}
                checked={g.selected.includes(id)}
                onChange={(e) => {
                  change({
                    selected: e.target.checked
                      ? [...g.selected, id]
                      : g.selected.filter((value) => value !== id),
                  });
                }}
              />
              {text}
            </label>
          ))}
        </fieldset>
      ) : (
        <div className="pair">
          <label>
            Quantity
            <input
              type="number"
              min="1"
              max="32"
              inputMode="numeric"
              value={g.quantity}
              onChange={(e) => {
                change({ quantity: e.target.value });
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
              value={g.size}
              onChange={(e) => {
                change({ size: e.target.value });
              }}
            />
          </label>
        </div>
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

function IntakeSummary({
  cellar,
  locations,
  recorded,
  needsReview,
  unavailable,
}: {
  cellar: Cellar;
  locations: Map<string, string>;
  recorded: number;
  needsReview: boolean;
  unavailable: boolean;
}) {
  const { draft, edit, workspace, submit, setMessage } = cellar;
  const identify = recorded > 0;
  function count(g: Allocation) {
    return identify ? g.selected.length : Number(g.quantity);
  }
  const blocked =
    needsReview ||
    unavailable ||
    cellar.stale ||
    cellar.refreshRequired ||
    draft.upload !== undefined;
  const total = draft.groups.reduce((sum, g) => sum + count(g), 0);
  function save(later: boolean) {
    try {
      void submit(batch(draft, workspace, later), true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the details.");
    }
  }
  return (
    <aside className="panel">
      <h2>{identify ? "Identify recorded stock" : "Your addition"}</h2>
      {!identify && (
        <label>
          Location
          <select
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
      {draft.groups.map((g, i) => (
        <p key={i}>
          <strong>
            {count(g)} × {label(g, cellar.catalogue)}
          </strong>{" "}
          {g.size !== "" && !identify && g.size + " mL"}
        </p>
      ))}
      {identify && <p>{recorded} already recorded. Only selected identities will change.</p>}
      {needsReview && <p>Review your identity selection before saving.</p>}
      {cellar.stale && <button onClick={cellar.review}>I reviewed the latest cellar</button>}
      <button
        className="primary"
        disabled={blocked || total < 1}
        onClick={() => {
          save(false);
        }}
      >
        {identify ? "Identify" : "Add"} {total} {total === 1 ? "bottle" : "bottles"}
      </button>
      {draft.captureId !== undefined && (
        <button
          disabled={blocked}
          onClick={() => {
            save(true);
          }}
        >
          Save for later
        </button>
      )}
    </aside>
  );
}

export function CellarIntake({
  cellar,
  findMatches,
}: {
  cellar: Cellar;
  findMatches: (text: string, beverageId?: string) => void;
}): React.ReactElement {
  const {
    draft,
    edit,
    workspace: { data },
  } = cellar;
  const review = useReading(cellar);
  const linked =
    draft.captureId === undefined ? undefined : recordedBottles(data).get(draft.captureId);
  if (linked?.length === 0)
    return (
      <div className="panel">
        <h2>No bottles available to identify</h2>
        <p>This addition is already recorded.</p>
        <button
          onClick={() => {
            edit(fresh(draft.location));
          }}
        >
          Next bottle
        </button>
      </div>
    );
  const locations = locationNames(data.locations);
  const choices = recordedChoices(linked ?? [], cellar, locations);
  const eligible = new Set(choices.map((c) => c.id));
  const unavailable = draft.groups.some((g) => g.selected.some((id) => !eligible.has(id)));
  const options = draft.groups.map((g) => catalogueChoices(g, data));
  return (
    <div className="layout">
      <div className="panel">
        {unavailable && (
          <div role="alert">
            Some selected bottles are no longer available.
            <button
              onClick={() => {
                edit({
                  ...draft,
                  groups: draft.groups.map((g) => ({
                    ...g,
                    selected: g.selected.filter((id) => eligible.has(id)),
                  })),
                });
              }}
            >
              Clear unavailable selections
            </button>
          </div>
        )}
        <CellarLabels cellar={cellar} review={review} findMatches={findMatches} />
        {!draft.find && (
          <>
            {options.map((option, i) => (
              <Group
                key={i}
                cellar={cellar}
                review={review}
                index={i}
                choices={choices}
                catalogue={option}
              />
            ))}
            <button
              onClick={() => {
                edit({ ...draft, groups: [...draft.groups, group()] });
              }}
            >
              Add another group
            </button>
            {draft.captureId !== undefined && (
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
                    Saving shares this instruction with future chats. No message will be sent.
                  </small>
                </details>
              </>
            )}
          </>
        )}
      </div>
      {draft.find ? (
        <aside className="panel">
          <h2>Find a bottle</h2>
          <p>Temporary photos expire unless you keep them. A lookup never adds stock.</p>
        </aside>
      ) : (
        <IntakeSummary
          cellar={cellar}
          locations={locations}
          recorded={choices.length}
          needsReview={options.some((o) => o.outside || o.missing)}
          unavailable={unavailable || draft.groups.some(review.needsCitationReview)}
        />
      )}
    </div>
  );
}
