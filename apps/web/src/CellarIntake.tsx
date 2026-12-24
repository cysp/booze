import { matchesTitle } from "./cellar-match.ts";
import { batch, bottleSummary, group, label, title, type Allocation } from "./cellar-intake.ts";
import type { Cellar } from "./useCellar.ts";
import { CellarLabels } from "./CellarLabels.tsx";

function recordedChoices(ids: string[], { workspace: { data }, makerStyles }: Cellar) {
  const counts = new Map<string, number>();
  const choices = ids.map((id) => {
    const b = data.bottles.find((row) => row.id === id);
    const v = data.beverages.find((row) => row.id === b?.beverageId);
    const place = data.locations.find((l) => l.id === b?.locationId)?.name ?? "Unplaced";
    const text = [v ? title(v, makerStyles) : "Unidentified", bottleSummary(b, place)].join(" · ");
    const index = (counts.get(text) ?? 0) + 1;
    counts.set(text, index);
    return { id, text, index };
  });
  return choices.map(({ id, text, index }) => {
    const total = counts.get(text) ?? 1;
    return { id, text: total > 1 ? `${text} · ${index} of ${total}` : text };
  });
}

function Group({
  cellar,
  g,
  index,
  choices,
}: {
  cellar: Cellar;
  g: Allocation;
  index: number;
  choices: { id: string; text: string }[];
}) {
  const {
    draft,
    edit,
    workspace: { data },
  } = cellar;
  function change(patch: Partial<Allocation>) {
    edit({
      ...draft,
      groups: draft.groups.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  }
  const matches = data.beverages.filter((v) => v.id === g.beverage || matchesTitle(v, g.search));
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
            change({ beverage, ...(beverage === "" ? { source: undefined } : {}) });
          }}
        >
          <option value="">Unidentified</option>
          <option value="new">Describe a new beverage</option>
          {matches.map((v) => (
            <option key={v.id} value={v.id}>
              {title(v, cellar.makerStyles)}
            </option>
          ))}
        </select>
      </label>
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
      {g.source && (
        <small>
          From view {g.source.region.image_index} · {g.source.region.x}% across, {g.source.region.y}
          % down
        </small>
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
export function CellarIntake({
  cellar,
  findMatches,
}: {
  cellar: Cellar;
  findMatches: (text: string) => void;
}): React.ReactElement {
  const { draft, edit, workspace, submit, setMessage } = cellar;
  const { data } = workspace;
  const linked = data.evidence.find((e) => e.captureId === draft.captureId)?.bottleIds ?? [];
  const choices = recordedChoices(linked, cellar);
  const identify = linked.length > 0;
  function count(g: Allocation) {
    return identify ? g.selected.length : Number(g.quantity);
  }
  const total = draft.groups.reduce((sum, g) => sum + count(g), 0);
  function save(later: boolean) {
    try {
      void submit(batch(draft, workspace, later), true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the details.");
    }
  }
  return (
    <div className="layout">
      <div className="panel">
        <CellarLabels cellar={cellar} findMatches={findMatches} />
        {!draft.find && (
          <>
            {draft.groups.map((g, i) => (
              <Group key={i} cellar={cellar} g={g} index={i} choices={choices} />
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
                {data.locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {draft.groups.map((g, i) => (
            <p key={i}>
              <strong>
                {count(g)} × {label(g, data, cellar.makerStyles)}
              </strong>{" "}
              {g.size !== "" && !identify && g.size + " mL"}
            </p>
          ))}
          {identify && (
            <p>{linked.length} already recorded. Only selected identities will change.</p>
          )}
          {cellar.stale && <button onClick={cellar.review}>I reviewed the latest cellar</button>}
          <button
            className="primary"
            disabled={cellar.stale || draft.upload !== undefined || total < 1}
            onClick={() => {
              save(false);
            }}
          >
            {identify ? "Identify" : "Add"} {total} {total === 1 ? "bottle" : "bottles"}
          </button>
          {draft.captureId !== undefined && (
            <button
              disabled={cellar.stale || draft.upload !== undefined}
              onClick={() => {
                save(true);
              }}
            >
              Save for later
            </button>
          )}
        </aside>
      )}
    </div>
  );
}
