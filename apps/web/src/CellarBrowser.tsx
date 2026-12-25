import { useEffect, useRef, useState } from "react";
import { purgeExpiredPhotos } from "./capture-photo-store.ts";
import { fresh, hasDraft, type Draft, type Workspace } from "./cellar-intake.ts";
import { inventory, useCellar } from "./useCellar.ts";
import { initialFilters, locationFilter } from "./cellar-stock.ts";
import { CellarIntake } from "./CellarIntake.tsx";
import { Places, Reviews, Stock } from "./CellarStock.tsx";
import { Photo } from "./CellarLabels.tsx";
import { CellarIcon } from "./CellarIcon.tsx";
// oxlint-disable-next-line import/no-unassigned-import -- Isolated entry stylesheet.
import "./CellarBrowser.css";

function Verification({ workspace }: { workspace: Workspace }) {
  const [selected, select] = useState("");
  const { data, revision } = workspace;
  const photos = data.evidence.filter((p) => !p.withdrawn && p.removal === null);
  const photo = photos.find((p) => p.id === selected);
  return (
    <main className="personal">
      <h1>Read-only verification</h1>
      <p>Changes are paused. Reload this tab after the cellar reopens.</p>
      <section className="panel">
        <h2>{data.bottles.filter((b) => b.status === "inStock").length} in stock</h2>
        <p>Revision {revision}</p>
        {photos.length === 0 ? (
          <p>No retained photos available.</p>
        ) : (
          <label>
            Retained photo
            <select
              value={selected}
              onChange={(event) => {
                select(event.target.value);
              }}
            >
              <option value="">Choose a photo to verify</option>
              {photos.map((item) => (
                <option key={item.id} value={item.id}>
                  {new Date(item.recordedAt).toLocaleString()} · {item.id}
                </option>
              ))}
            </select>
          </label>
        )}
        {photo && (
          <>
            <Photo id={photo.id} index={photo.ordinal + 1} />
            <p>Open the preview to check the original.</p>
          </>
        )}
      </section>
    </main>
  );
}

const screens = ["Stock", "Photos", "Locations", "Add bottles"] as const;
type Screen = (typeof screens)[number];
function Browser({ initial, request }: { initial: Workspace; request: typeof fetch }) {
  const cellar = useCellar(initial, request);
  const { draft, workspace, busy, pending, edit, ids, message } = cellar;
  const blocked = busy || cellar.refreshRequired;
  const [screen, setScreen] = useState<Screen>(() =>
    pending || hasDraft(draft) ? "Add bottles" : "Stock",
  );
  const confirmation = useRef<HTMLDialogElement>(null);
  const [replacement, setReplacement] = useState<Draft>();
  const [filters, setFilters] = useState(initialFilters);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(screen);
  useEffect(() => {
    if (previous.current !== screen) heading.current?.focus();
    previous.current = screen;
  }, [screen]);
  if (workspace.readOnly === true) return <Verification workspace={workspace} />;
  const choosingBottles = screen === "Add bottles" && draft.captureId === undefined;
  const canClear = choosingBottles && !draft.find && !draft.upload;
  function start(next: Draft) {
    if (draft.upload !== undefined) {
      cellar.setMessage("Retry or cancel the upload before starting another bottle.");
      setScreen("Add bottles");
      return;
    }
    if (draft.captureId !== undefined && draft.captureId === next.captureId) {
      const withdrawn = workspace.data.evidence.some(
        (p) => p.withdrawn && draft.evidenceIds.includes(p.id),
      );
      if (draft.launch === undefined || withdrawn)
        edit({
          ...draft,
          launch: undefined,
          readingId: next.readingId,
          evidenceIds: next.evidenceIds,
        });
      setScreen("Add bottles");
      return;
    }
    if (hasDraft(draft)) {
      setReplacement(next);
      confirmation.current?.showModal();
      return;
    }
    begin(next);
  }
  function begin(next: Draft) {
    edit(next);
    setScreen("Add bottles");
  }
  function matches(text: string, beverageId = "") {
    setFilters({ ...initialFilters, query: text, beverageId });
    setScreen("Stock");
  }
  function find() {
    if (draft.find) setScreen("Add bottles");
    else if (!draft.upload && draft.captureId === undefined) begin({ ...draft, find: true });
    else start({ ...fresh(draft.location), find: true });
  }
  function headingAction() {
    if (pending || cellar.refreshRequired) return null;
    if (screen === "Stock")
      return (
        <button className="find-stock" disabled={busy} onClick={find}>
          <CellarIcon name="camera" size={19} /> Find by photo
        </button>
      );
    if (!choosingBottles) return null;
    return (
      <button
        disabled={busy || draft.upload !== undefined}
        onClick={() => {
          begin({ ...draft, find: !draft.find });
        }}
      >
        {draft.find ? "Back to adding" : "Find a bottle"}
      </button>
    );
  }
  return (
    <main className="personal">
      <dialog
        ref={confirmation}
        aria-labelledby="replace-title"
        onClose={() => {
          setReplacement(undefined);
        }}
      >
        <form method="dialog">
          <h2 id="replace-title">Replace your draft?</h2>
          <p>
            Your unsaved edits in this tab will be lost. Saved bottles and retained photos will stay
            in the cellar.
          </p>
          <div className="actions">
            <button className="primary">Keep draft</button>
            <button
              onClick={() => {
                if (replacement) begin(replacement);
              }}
            >
              Replace draft
            </button>
          </div>
        </form>
      </dialog>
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
            className={s === "Add bottles" ? "add-bottles" : undefined}
            disabled={blocked || !!pending}
            aria-current={s === screen ? "page" : undefined}
            onClick={() => {
              setScreen(s);
              if (s === "Photos") void cellar.refresh();
            }}
          >
            {s === "Add bottles" && <CellarIcon name="plus" />}
            {s}
          </button>
        ))}
      </nav>
      <div className="heading">
        <h1 ref={heading} tabIndex={-1}>
          {screen === "Add bottles" && draft.find ? "Find a bottle" : screen}
        </h1>
        {headingAction()}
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
      {cellar.refreshRequired && (
        <button
          disabled={busy}
          onClick={() => {
            void cellar.refresh();
          }}
        >
          Refresh cellar
        </button>
      )}
      {pending && !busy ? (
        <section className="panel">
          <h2>Check the last save</h2>
          <p>Recover the original result before making another change.</p>
          <button
            className="primary"
            onClick={() => {
              void cellar.submit(pending.write, pending.reset);
            }}
          >
            Recover save
          </button>
        </section>
      ) : (
        <fieldset className="body" disabled={blocked}>
          {cellar.stale && (
            <p role="alert">
              The cellar changed. Review the latest details before saving this addition.
            </p>
          )}
          {screen === "Add bottles" && <CellarIntake cellar={cellar} findMatches={matches} />}
          {screen === "Stock" && (
            <Stock cellar={cellar} start={start} filters={filters} setFilters={setFilters} />
          )}
          {screen === "Photos" && <Reviews cellar={cellar} start={start} />}
          {screen === "Locations" && (
            <Places
              cellar={cellar}
              browse={(id) => {
                setFilters({ ...initialFilters, location: locationFilter(id) });
                setScreen("Stock");
              }}
            />
          )}
          {canClear && (
            <button
              onClick={() => {
                start(fresh(draft.location));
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
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    async function open() {
      try {
        const data = await inventory(request);
        if (active) {
          if (data.readOnly !== true) void purgeExpiredPhotos();
          setInitial(data);
        }
      } catch {
        if (active) setFailed(true);
      }
    }
    void open();
    return () => {
      active = false;
    };
  }, [request, attempt]);
  if (initial?.readOnly === true) return <Verification workspace={initial} />;
  return initial ? (
    <Browser key={initial.scope} initial={initial} request={request} />
  ) : (
    <main className="personal">
      <p role="status">
        {failed ? "Cellar unavailable. Check your connection and try again." : "Opening cellar…"}
      </p>
      {failed && (
        <button
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      )}
    </main>
  );
}
