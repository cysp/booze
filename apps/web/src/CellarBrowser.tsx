import { useEffect, useRef, useState } from "react";
import { purgeExpiredPhotos } from "./capture-photo-store.ts";
import { fresh, type Draft, type Workspace } from "./cellar-intake.ts";
import { inventory, useCellar } from "./useCellar.ts";
import { CellarIntake } from "./CellarIntake.tsx";
import { Places, Reviews, Stock } from "./CellarStock.tsx";
import { CellarIcon } from "./CellarIcon.tsx";
// oxlint-disable-next-line import/no-unassigned-import -- Isolated entry stylesheet.
import "./CellarBrowser.css";

const screens = ["Add bottles", "Stock", "Photos", "Locations"] as const;
type Screen = (typeof screens)[number];
function Browser({ initial, request }: { initial: Workspace; request: typeof fetch }) {
  const cellar = useCellar(initial, request);
  const { draft, workspace, busy, pending, edit, ids, message } = cellar;
  const [screen, setScreen] = useState<Screen>("Add bottles");
  const [query, search] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(screen);
  useEffect(() => {
    if (previous.current !== screen) heading.current?.focus();
    previous.current = screen;
  }, [screen]);
  function start(next: Draft) {
    edit(next);
    setScreen("Add bottles");
  }
  function matches(text: string) {
    search(text);
    setScreen("Stock");
  }
  return (
    <main className="personal">
      <header>
        <strong>
          <CellarIcon name="storage" size={26} /> Booze
        </strong>
        <span>{workspace.data.bottles.filter((b) => b.status === "inStock").length} in stock</span>
      </header>
      <nav aria-label="Cellar">
        {screens.map((s) => (
          <button
            key={s}
            disabled={busy || !!pending}
            aria-current={s === screen ? "page" : undefined}
            onClick={() => {
              setScreen(s);
              if (s === "Photos") void cellar.refresh();
            }}
          >
            {s}
          </button>
        ))}
      </nav>
      <div className="heading">
        <h1 ref={heading} tabIndex={-1}>
          {screen === "Add bottles" && draft.find ? "Find a bottle" : screen}
        </h1>
        {screen === "Add bottles" && draft.captureId === undefined && !pending && (
          <button
            disabled={busy || draft.upload !== undefined}
            onClick={() => {
              start({ ...draft, find: !draft.find });
            }}
          >
            {draft.find ? "Back to adding" : "Find a bottle"}
          </button>
        )}
      </div>
      <div role="status" className="status">
        {busy ? "Saving or refreshing…" : message}
      </div>
      {ids.length > 0 && (
        <details>
          <summary>Recorded bottle IDs</summary>
          {ids.map((id) => (
            <div key={id}>{id}</div>
          ))}
        </details>
      )}
      {pending && !busy ? (
        <section className="panel">
          <h2>Check the last save</h2>
          <p>Recover the original result before making another change.</p>
          <button
            disabled={busy}
            className="primary"
            onClick={() => {
              void cellar.submit(pending.write, pending.reset);
            }}
          >
            Recover save
          </button>
        </section>
      ) : (
        <fieldset className="body" disabled={busy}>
          {cellar.stale && (
            <p role="alert">
              The cellar changed. Review the latest details before saving this addition.
            </p>
          )}
          {screen === "Add bottles" && <CellarIntake cellar={cellar} findMatches={matches} />}
          {screen === "Stock" && (
            <Stock cellar={cellar} start={start} query={query} search={search} />
          )}
          {screen === "Photos" && <Reviews cellar={cellar} start={start} />}
          {screen === "Locations" && <Places cellar={cellar} />}
          {screen === "Add bottles" && !draft.find && draft.captureId === undefined && (
            <button
              onClick={() => {
                edit(fresh(draft.location));
              }}
            >
              Clear form
            </button>
          )}
        </fieldset>
      )}
    </main>
  );
}

export function CellarBrowser({ request = fetch }: { request?: typeof fetch }): React.ReactElement {
  const [initial, setInitial] = useState<Workspace>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    async function open() {
      try {
        const data = await inventory(request);
        if (active) setInitial(data);
      } catch {
        if (active) setFailed(true);
      }
    }
    void purgeExpiredPhotos();
    void open();
    return () => {
      active = false;
    };
  }, [request]);
  return initial ? (
    <Browser key={initial.scope} initial={initial} request={request} />
  ) : (
    <main className="personal">
      <p role="status">
        {failed ? "Cellar unavailable. Check sign-in and reload." : "Opening cellar…"}
      </p>
    </main>
  );
}
