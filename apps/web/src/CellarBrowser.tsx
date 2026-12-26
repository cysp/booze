import { useEffect, useRef, useState } from "react";
import { purgeExpiredPhotos } from "./capture-photo-store.ts";
import {
  fresh,
  hasDraft,
  unfinished,
  submitDraft,
  type Draft,
  type Workspace,
} from "./cellar-intake.ts";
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
  const [linked, setLinked] = useState(() =>
    new URLSearchParams(window.location.search).get("captureId"),
  );
  const [screen, setScreen] = useState<Screen>(() => {
    if (pending || draft.upload) return "Add bottles";
    if (linked !== null) return "Photos";
    return hasDraft(draft) ? "Add bottles" : "Stock";
  });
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
    if (
      (draft.captureId === undefined || draft.captureId !== next.captureId) &&
      (unfinished(draft) ||
        draft.launch !== undefined ||
        (draft.find && draft.captureId !== undefined))
    ) {
      setReplacement(next);
      confirmation.current?.showModal();
      return;
    }
    begin(next);
  }
  function begin(next: Draft, save = false) {
    if (linked !== null) {
      setLinked(null);
      const url = new URL(window.location.href);
      url.searchParams.delete("captureId");
      window.history.replaceState(null, "", url);
    }
    if (save) {
      try {
        void cellar.submit(submitDraft(draft, workspace, true), true, next);
      } catch (error) {
        cellar.setMessage(error instanceof Error ? error.message : "Check your choices.");
      }
    } else edit(next);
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
    if (pending) return null;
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
            Replacing this draft discards unsaved edits in this tab. Saved bottles and retained
            photos stay in the cellar.
          </p>
          <div className="actions">
            <button className="primary">Keep draft</button>
            {draft.captureId !== undefined && !draft.find && (
              <button
                disabled={cellar.stale}
                onClick={() => {
                  if (replacement) begin(replacement, true);
                }}
              >
                Save for later and continue
              </button>
            )}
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
            disabled={busy || !!pending || cellar.uploading}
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
          {screen === "Add bottles" && (
            <CellarIntake start={start} cellar={cellar} findMatches={matches} />
          )}
          {screen === "Stock" && (
            <Stock cellar={cellar} start={start} filters={filters} setFilters={setFilters} />
          )}
          {screen === "Photos" && <Reviews cellar={cellar} start={start} linked={linked} />}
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
