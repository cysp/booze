import { useMemo, useState } from "react";
import { locationNames } from "../shared/cellar-catalogue.ts";
import { cellarYear, tonight, windowIndex, type Choice } from "../shared/cellar-tonight.ts";
import { CellarIcon } from "./CellarIcon.tsx";
import { BottleSheet, departure, rejectedBottle } from "./CellarStock.tsx";
import { bottleSummary, markings, type Bottle, type Draft } from "./cellar-intake.ts";
import { useWorkspaceView, type Cellar } from "./useCellar.ts";

function describe(b: Bottle, locations: Map<string, string>) {
  if (b.status !== "inStock")
    return [markings(b), b.status === "void" ? "Voided" : departure(b.removal, b.status)]
      .filter(Boolean)
      .join(" · ");
  return bottleSummary(b, locations.get(b.locationId ?? "") ?? "Unplaced");
}

function Reasons({ choice }: { choice: Choice }) {
  return (
    <>
      <span className="choice-reason">
        {choice.opened && "Already open · "}
        {choice.window}
      </span>
      <small>
        {choice.last ? (
          <strong>{choice.last}</strong>
        ) : (
          choice.available + " available across the cellar"
        )}
      </small>
    </>
  );
}

function ChoiceControls({
  linked,
  empty,
  saveLast,
  toggle,
}: {
  linked: boolean;
  empty: boolean;
  saveLast: boolean;
  toggle: () => void;
}) {
  return (
    <>
      {linked ? (
        <p>Original selection in order, with current cellar details.</p>
      ) : (
        <button className="save-last" aria-pressed={saveLast} onClick={toggle}>
          <span aria-hidden="true">{saveLast ? "✓" : ""}</span>
          Save my last bottles
        </button>
      )}
      {empty && (
        <p role="status">
          {saveLast
            ? "No choices with another bottle in stock. Turn off the filter or browse Stock."
            : "No choices tonight. Check Stock for reserved or unidentified bottles and those with a later drinking window."}
        </p>
      )}
    </>
  );
}

type Filters = { saveLast: boolean; all: boolean };
export function CellarChoices({
  cellar,
  start,
  linked,
  filters: { saveLast, all },
  change,
}: {
  cellar: Cellar;
  start: (draft: Draft) => void;
  linked: string[] | null | undefined;
  filters: Filters;
  change: (next: Filters) => void;
}): React.ReactElement {
  const { data, revision } = cellar.workspace;
  const [selected, select] = useState(() => {
    // A failed refresh unmounts the view. The original target may no longer
    // be a suggestion, even when the owner can still finish the edit.
    const edit = rejectedBottle(cellar.outcome?.rejectedEdit);
    if (edit && (linked === undefined || linked?.includes(edit.id) === true)) return edit.id;
    return linked?.length === 1 ? linked[0] : null;
  });
  const year = cellarYear(new Date());
  const choices = useMemo(
    () => (linked === undefined ? tonight(data, year, saveLast, cellar.catalogue) : []),
    [data, year, linked, saveLast, cellar.catalogue],
  );

  // Most links need no second read. When an ID has left stock, resolve the
  // whole selection at the same revision, including voids. Never substitute.
  const current = useMemo(() => new Map(data.bottles.map((b) => [b.id, b])), [data]);
  const query =
    linked?.some((id) => !current.has(id)) === true
      ? new URLSearchParams(linked.map((id) => ["exactId", id])).toString()
      : undefined;
  const view = useWorkspaceView(cellar, query);
  if (linked === null)
    return (
      <p role="alert">
        This bottle link is invalid or incomplete. Open Stock or request a new link.
      </p>
    );
  if (query !== undefined && !view.data)
    return view.failed ? (
      <p role="alert">
        Could not confirm these bottles. <button onClick={view.retry}>Retry</button>
      </p>
    ) : (
      <p role="status">Checking linked bottles…</p>
    );

  const bottles = view.data ? new Map(view.data.bottles.map((b) => [b.id, b])) : current;
  const chosen = bottles.get(selected ?? "");
  const locations = locationNames(data.locations);
  const visible = all ? choices : choices.slice(0, 3);
  const ids = linked ?? visible.map((c) => c.bottleId);
  return (
    <section
      className="cellar-choices"
      aria-label={linked ? "Original selection" : "Tonight’s choices"}
    >
      <ChoiceControls
        linked={linked !== undefined}
        empty={ids.length === 0}
        saveLast={saveLast}
        toggle={() => {
          change({ saveLast: !saveLast, all: false });
        }}
      />
      <ol className="choice-list">
        {ids.map((id, i) => {
          const b = bottles.get(id);
          const choice = visible[i];
          return (
            <li key={id}>
              {b ? (
                <button
                  aria-haspopup="dialog"
                  onClick={() => {
                    select(id);
                  }}
                >
                  <span className="choice-number">{i + 1}</span>
                  <span className="choice-details">
                    <span className="choice-title">
                      {cellar.catalogue.get(b.beverageId ?? "")?.title ?? "Unidentified"}
                    </span>
                    <span className="choice-place">
                      {b.status === "inStock" && <CellarIcon name="pin" />}
                      {describe(choice?.opened === true ? { ...b, opened: false } : b, locations)}
                    </span>
                    {choice && <Reasons choice={choice} />}
                  </span>
                  <CellarIcon name="arrow" />
                </button>
              ) : (
                <p>{i + 1} · Bottle unavailable in this cellar.</p>
              )}
            </li>
          );
        })}
      </ol>
      {choices.length > 3 && (
        <button
          aria-expanded={all}
          onClick={() => {
            change({ saveLast, all: !all });
          }}
        >
          {all ? "Show top three" : "See other choices (" + (choices.length - 3) + ")"}
        </button>
      )}
      {chosen && (
        <BottleSheet
          key={JSON.stringify([chosen.id, revision])}
          cellar={cellar}
          b={chosen}
          start={start}
          locations={locations}
          description={describe(chosen, locations)}
          windows={windowIndex((view.data ?? data).assessments)(chosen).map((w) => w.label)}
          onDrink={() => {
            select(null);
          }}
          close={() => {
            cellar.discardEdit();
            select(null);
          }}
        />
      )}
    </section>
  );
}
