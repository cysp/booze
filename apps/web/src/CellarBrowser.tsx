// oxlint-disable import/max-dependencies -- Compose the cellar screens and shared navigation.
import { useEffect, useRef, useState } from "react";
import { purgeExpiredPhotos } from "./capture-photo-store.ts";
import { fresh, hasDraft, unfinished, type Draft, type Workspace } from "./cellar-intake.ts";
import {
  inventory,
  rejectedBottle,
  useCellar,
  useWorkspaceView,
  type Cellar,
} from "./useCellar.ts";
import { initialFilters, locationFilter, type Filters } from "./cellar-stock.ts";
import { CellarIntake } from "./CellarIntake.tsx";
import { Places, Reviews, Stock } from "./CellarStock.tsx";
import { CellarChoices } from "./CellarChoices.tsx";
import { linkedBottles } from "../shared/bottle-link.ts";
import { Photo } from "./CellarLabels.tsx";
import { CellarIcon } from "./CellarIcon.tsx";
// oxlint-disable-next-line import/no-unassigned-import -- Isolated entry stylesheet.
import "./CellarBrowser.css";

function Verification({ workspace, request }: Pick<Cellar, "workspace" | "request">) {
  const view = useWorkspaceView({ workspace, request }, "photos=1");
  const [selected, select] = useState("");
  const { data, revision } = workspace;
  const photos = view.data?.evidence.filter((p) => !p.withdrawn && p.removal === null);
  const photo = photos?.find((p) => p.id === selected);
  return (
    <main className="personal">
      <h1>Read-only verification</h1>
      <p>Changes are paused. Reload this tab after the cellar reopens.</p>
      <section className="panel">
        <h2>{data.bottles.filter((b) => b.status === "inStock").length} in stock</h2>
        <p>Revision {revision}</p>
        {photos === undefined ? (
          view.failed ? (
            <p role="alert">
              Photos unavailable. <button onClick={view.retry}>Retry</button>
            </p>
          ) : (
            <p role="status">Loading photos…</p>
          )
        ) : photos.length === 0 ? (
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

const screens = ["Stock", "Tonight", "Photos", "Locations", "Add bottles"] as const;
type Screen = (typeof screens)[number] | "Linked bottles";

// A mixed link may still need a second read after Stock refreshes. Keep
// the rejected form until the owner can review it or explicitly discard it.
function interruptedEdit(cellar: Cellar, screen: Screen) {
  const edit = cellar.outcome?.rejectedEdit;
  if (edit?.type === "location") return cellar.refreshFailed;
  return (cellar.refreshFailed || screen === "Linked bottles") && rejectedBottle(edit) !== null;
}

function Navigation({
  cellar,
  recovering,
  screen,
  open,
  selection,
}: {
  cellar: Cellar;
  recovering: boolean;
  screen: Screen;
  open: (screen: Screen) => Promise<void>;
  selection: string[] | null | undefined;
}) {
  const { busy, pending } = cellar;
  const blocked = busy || !!pending || cellar.uploading || cellar.refreshRequired;
  return (
    <>
      <nav aria-label="Cellar">
        {screens.map((s) => (
          <button
            key={s}
            className={s === "Add bottles" ? "add-bottles" : undefined}
            disabled={blocked || (recovering && s !== screen)}
            aria-current={s === screen ? "page" : undefined}
            onClick={() => {
              void open(s);
            }}
          >
            {s === "Add bottles" && <CellarIcon name="plus" />}
            {s}
          </button>
        ))}
      </nav>
      {selection !== undefined &&
        screen !== "Linked bottles" &&
        !pending &&
        !cellar.refreshRequired && (
          <button
            disabled={blocked || recovering}
            onClick={() => {
              void open("Linked bottles");
            }}
          >
            View linked bottles
          </button>
        )}
    </>
  );
}

function SaveStatus({
  cellar,
  recovering,
  receipt,
  view,
  openStock,
}: {
  cellar: Cellar;
  recovering: boolean;
  receipt: React.Ref<HTMLDivElement>;
  view: (ids: string[]) => void;
  openStock: () => void;
}) {
  const { busy, message, outcome } = cellar;
  const undo = outcome?.undo;
  const added = outcome?.ids ?? [];
  const identified = outcome?.identified ?? [];
  const mixed = added.length > 0 && identified.length > 0;
  return (
    <>
      <div ref={receipt} tabIndex={-1} role="status" className="status">
        {busy && !message ? "Saving or refreshing…" : message}
      </div>
      {undo && (
        <div className="actions">
          <button
            className="primary"
            aria-describedby="undo-target"
            disabled={busy}
            onClick={() => {
              openStock();
              void cellar.submit(
                {
                  command: "change_bottles",
                  arguments: {
                    requestId: crypto.randomUUID(),
                    expectedRevision: cellar.refreshFailed
                      ? undo.corrects
                      : cellar.workspace.revision,
                    changes: [
                      {
                        target: { bottleIds: [undo.id] },
                        action: { restore: { corrects: undo.corrects } },
                      },
                    ],
                  },
                },
                false,
              );
            }}
          >
            Undo
          </button>
          <small id="undo-target">
            {undo.label !== undefined && undo.label + " · "}Bottle ID · {undo.id}
          </small>
        </div>
      )}
      {added.length > 0 && (
        <button
          disabled={busy || cellar.refreshRequired}
          onClick={() => {
            view(added);
          }}
        >
          {mixed ? "View added bottles" : "View bottles"}
        </button>
      )}
      {identified.length > 0 && (
        <button
          disabled={busy || cellar.refreshRequired}
          onClick={() => {
            view(identified);
          }}
        >
          {mixed ? "View identified bottles" : "View bottles"}
        </button>
      )}
      {(cellar.refreshRequired || cellar.refreshFailed) && (
        <button
          disabled={busy}
          onClick={() => {
            void cellar.refresh();
          }}
        >
          Refresh cellar
        </button>
      )}
      {recovering && (
        <button disabled={busy} onClick={cellar.discardEdit}>
          Discard edit
        </button>
      )}
    </>
  );
}

function title(screen: Screen, draft: Draft) {
  if (screen !== "Add bottles") return screen;
  if (draft.find) return "Find a bottle";
  const [group] = draft.groups;
  if (draft.groups.length === 1 && group?.existing && group.bottles.length === 0)
    return group.existing.expectedBeverageId === null ? "Identify bottles" : "Correct identity";
  return screen;
}

function choosing(screen: Screen, draft: Draft) {
  return (
    screen === "Add bottles" &&
    draft.captureId === undefined &&
    typeof draft.groups[0]?.existing?.expectedBeverageId !== "string"
  );
}

function Browser({ initial, request }: { initial: Workspace; request: typeof fetch }) {
  const cellar = useCellar(initial, request);
  const { draft, workspace, busy, pending, edit } = cellar;
  const [selection] = useState(() => linkedBottles(new URL(window.location.href)));
  const [linked, setLinked] = useState(() =>
    selection === undefined ? new URLSearchParams(window.location.search).get("captureId") : null,
  );
  const [screen, selectScreen] = useState<Screen>(() => {
    if (pending || draft.upload || cellar.refreshRequired) return "Add bottles";
    const rejected = cellar.outcome?.rejectedEdit;
    if (rejected) return rejected.type === "location" ? "Locations" : "Stock";
    if (selection === undefined && linked !== null) return "Photos";
    if (hasDraft(draft)) return "Add bottles";
    return selection === undefined ? "Stock" : "Linked bottles";
  });
  const confirmation = useRef<HTMLDialogElement>(null);
  const [replacement, setReplacement] = useState<Draft>();
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [tonight, setTonight] = useState({ saveLast: false, all: false });
  const recovering = interruptedEdit(cellar, screen);
  function setScreen(next: Screen) {
    cellar.discardEdit();
    if (next !== "Stock" && filters.ids) setFilters(initialFilters);
    selectScreen(next);
  }
  async function open(next: Screen) {
    // Initial arrival already read Stock. A link opened later may have waited
    // behind a draft or another task. Never mount its actions on cached facts.
    if (next === "Linked bottles" && selection) await cellar.refresh();
    else if (next !== "Add bottles" && cellar.deferred) void cellar.refresh();
    if (next !== screen) setScreen(next);
  }
  function view(ids: string[]) {
    setFilters({ ...initialFilters, ids: new Set(ids) });
    setScreen("Stock");
    if (cellar.deferred) void cellar.refresh();
  }
  const receipt = useRef<HTMLDivElement>(null);
  function showReceipt() {
    receipt.current?.focus({ preventScroll: true });
    receipt.current?.scrollIntoView?.({ block: "start" });
  }
  const drink = cellar.outcome?.undo?.corrects;
  useEffect(() => {
    if (drink !== undefined) showReceipt();
  }, [drink]);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(screen);
  useEffect(() => {
    if (previous.current !== screen) heading.current?.focus();
    previous.current = screen;
  }, [screen]);
  if (workspace.readOnly === true) return <Verification workspace={workspace} request={request} />;
  const choosingBottles = choosing(screen, draft);
  const canClear = choosingBottles && !draft.find && !draft.upload;
  function start(next: Draft) {
    if (draft.upload !== undefined) {
      cellar.setMessage("Retry or cancel the upload before starting another bottle.");
      setScreen("Add bottles");
      return;
    }
    if (
      (draft.captureId === undefined || draft.captureId !== next.captureId) &&
      (cellar.refreshRequired ||
        unfinished(draft) ||
        draft.launch !== undefined ||
        draft.temporary === true ||
        (draft.find && draft.captureId !== undefined))
    ) {
      setReplacement(next);
      confirmation.current?.showModal();
      return;
    }
    begin(next);
  }
  function begin(next: Draft) {
    if (linked !== null) {
      setLinked(null);
      const url = new URL(window.location.href);
      url.searchParams.delete("captureId");
      window.history.replaceState(null, "", url);
    }
    if (cellar.refreshRequired) cellar.setMessage("");
    edit(next);
    setScreen("Add bottles");
  }
  function matches(text: string, beverageId = "") {
    setFilters({ ...initialFilters, query: text, beverageId });
    setScreen("Stock");
    if (cellar.deferred) void cellar.refresh();
  }
  function find() {
    if (draft.find) setScreen("Add bottles");
    else if (!draft.upload && choosing("Add bottles", draft)) begin({ ...draft, find: true });
    else start({ ...fresh(draft.location), find: true });
  }
  function choices() {
    if (screen !== "Tonight" && screen !== "Linked bottles") return null;
    return (
      <CellarChoices
        key={screen}
        cellar={cellar}
        start={start}
        linked={screen === "Tonight" ? undefined : selection}
        filters={tonight}
        change={setTonight}
      />
    );
  }
  function headingAction() {
    if (pending || cellar.refreshRequired || recovering) return null;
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
        {!cellar.deferred && <span>{cellar.counts.total} in stock</span>}
      </header>
      <Navigation
        cellar={cellar}
        recovering={recovering}
        screen={screen}
        open={open}
        selection={selection}
      />
      <div className="heading">
        <h1 ref={heading} tabIndex={-1}>
          {title(screen, draft)}
        </h1>
        {headingAction()}
      </div>
      <SaveStatus
        cellar={cellar}
        recovering={recovering}
        receipt={receipt}
        view={view}
        openStock={() => {
          setScreen("Stock");
        }}
      />
      {pending && !busy ? (
        <section className="panel">
          <h2>Check the last save</h2>
          <p>Recover the original result before making another change.</p>
          <button
            disabled={busy}
            className="primary"
            onClick={() => {
              showReceipt();
              if (!pending.reset)
                setScreen(
                  (
                    "command" in pending.write
                      ? pending.write.command === "edit_locations"
                      : pending.write.actions[0]?.type === "location"
                  )
                    ? "Locations"
                    : "Stock",
                );
              void cellar.submit(pending.write, pending.reset);
            }}
          >
            Recover save
          </button>
        </section>
      ) : cellar.deferred && screen !== "Add bottles" ? null : (
        <fieldset className="body" disabled={busy && !cellar.preparing}>
          {screen === "Add bottles" && cellar.stale && (
            <p role="alert">
              The cellar changed. Check the latest details. Save will use these choices.
            </p>
          )}
          {screen === "Add bottles" && (
            <CellarIntake
              start={start}
              cancel={() => {
                edit(fresh(draft.location));
                setScreen("Stock");
                if (cellar.deferred) void cellar.refresh();
              }}
              cellar={cellar}
              findMatches={matches}
              showReceipt={showReceipt}
            />
          )}
          {screen === "Stock" && (
            <Stock cellar={cellar} start={start} filters={filters} setFilters={setFilters} />
          )}
          {choices()}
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
          {(canClear || cellar.refreshRequired) && (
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
  if (initial?.readOnly === true) return <Verification workspace={initial} request={request} />;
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
