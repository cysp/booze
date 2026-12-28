import {
  initialFilters,
  locationFilter,
  locationLabel,
  stock,
  vintage,
  type Filters,
  type StockGroup,
} from "./cellar-stock.ts";
import { CellarIcon } from "./CellarIcon.tsx";
import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { cellarDatasets } from "../shared/cellar.ts";
import type { CellarAction } from "../shared/cellar-change.ts";
import { api, media, reviewsQuery, useWorkspaceView, type Cellar } from "./useCellar.ts";
import {
  correctIdentity,
  distinguish,
  markings,
  bottleSummary,
  recordedBottles,
  identifiable,
  type Workspace,
  repeat,
  type Draft,
  type Bottle,
} from "./cellar-intake.ts";
import { useResume } from "./useResume.tsx";
import { Photo } from "./CellarLabels.tsx";

type Props = { cellar: Cellar; start: (draft: Draft) => void };
function save(cellar: Cellar, action: CellarAction) {
  void cellar.submit(
    {
      requestId: crypto.randomUUID(),
      expectedRevision: cellar.workspace.revision,
      actions: [action],
    },
    false,
  );
}
function Place({ cellar, id, name }: { cellar: Cellar; id?: string; name: string }) {
  const [value, setValue] = useState(name);
  return (
    <div className="actions">
      <label>
        {id === undefined ? "New location" : "Location name"}
        <input
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
          }}
        />
      </label>
      <button
        disabled={value.trim() === "" || value === name}
        onClick={() => {
          const fields = { name: value.trim() };
          save(
            cellar,
            id === undefined
              ? { type: "location", kind: "create", fields }
              : { type: "location", kind: "update", id, fields },
          );
        }}
      >
        {id === undefined ? "Create location" : "Rename"}
      </button>
    </div>
  );
}
export function Places({
  cellar,
  browse,
}: {
  cellar: Cellar;
  browse: (id: string | null) => void;
}): React.ReactElement {
  const { data, revision } = cellar.workspace;
  const [editing, edit] = useState<string>();
  const { locations: labels, locationCounts: counts } = stock(
    data,
    initialFilters,
    cellar.catalogue,
  );
  const places = [
    ...data.locations.toSorted((a, b) => a.name.localeCompare(b.name)),
    { id: null, name: "Unplaced" },
  ];
  return (
    <>
      <div className="stock-list">
        {places.map(({ id, name }) => {
          const label = id === null ? name : (labels.get(id) ?? name);
          const n = counts.get(id) ?? 0;
          return (
            <div className="stock-row" key={locationFilter(id)}>
              <div className="place-row">
                <button
                  className="browse-place"
                  onClick={() => {
                    browse(id);
                  }}
                >
                  <CellarIcon name={id === null ? "pin" : "storage"} size={20} />
                  <strong>{label}</strong>{" "}
                  <span>
                    {n} {n === 1 ? "bottle" : "bottles"}
                  </span>
                  <CellarIcon name="arrow" />
                </button>
                {id !== null && (
                  <button
                    className="edit-place"
                    aria-label={"Rename " + label}
                    aria-expanded={editing === id}
                    onClick={() => {
                      edit(editing === id ? undefined : id);
                    }}
                  >
                    <CellarIcon name="edit" size={18} />
                  </button>
                )}
              </div>
              {id !== null && editing === id && (
                <Place key={name} cellar={cellar} id={id} name={name} />
              )}
            </div>
          );
        })}
      </div>
      <Place key={revision} cellar={cellar} name="" />
    </>
  );
}

const removal = cellarDatasets.shape.bottles.element.shape.removal;
const historyState = z
  .object({
    name: z.string().optional(),
    removal,
    beverageId: z.string().nullable().optional(),
    status: z.enum(["inStock", "removed", "void", "consumed"]).optional(),
    reserved: z.boolean().optional(),
    locationId: z.string().nullable().optional(),
  })
  .nullish();
const statusLabel = {
  inStock: "Restored to stock",
  removed: "Removed",
  void: "Voided",
  consumed: "Consumed",
};
const entries = z.object({
  revision: z.string().nullable(),
  entries: z.array(
    z.object({
      imported: z.boolean().optional(),
      recordedAt: z.string(),
      oldName: z.string().nullable().optional(),
      newName: z.string().nullable().optional(),
      locationName: z.string().nullable().optional(),
      change: z.object({
        type: z.string(),
        removal,
        editRemoval: z.object({}).optional(),
        restore: z.object({}).optional(),
        before: historyState,
        after: historyState,
        current: z.boolean().optional(),
        kind: z.string().optional(),
        event: z.string().optional(),
        mergeInto: z.string().optional(),
      }),
    }),
  ),
});
type HistoryEntry = z.infer<typeof entries>["entries"][number];
function identityChange({ change: { before, after }, oldName, newName }: HistoryEntry) {
  if (after?.beverageId === undefined || after.beverageId === before?.beverageId) return "";
  if (typeof oldName === "string" && typeof newName === "string") return oldName + " → " + newName;
  if (typeof newName === "string") return newName;
  if (!before) return "";
  return after.beverageId === null ? "Identity cleared" : "Identity changed";
}
function locationChange({ change: { before, after }, locationName }: HistoryEntry) {
  if (after?.locationId === undefined || after.locationId === before?.locationId) return "";
  if (after.locationId === null) return before ? "Location cleared" : "";
  return (
    (before ? "Moved to " : "") + (locationName ?? "Unknown location (" + after.locationId + ")")
  );
}
function reservationChange({ before, after }: HistoryEntry["change"]) {
  if (after?.reserved === true && before?.reserved !== true) return "Reserved";
  if (before?.reserved === true && after?.reserved === false) return "Reservation released";
  return "";
}
const departureLabel = {
  consumed: "Consumed",
  gift: "Given away",
  sale: "Sold",
  loss: "Lost",
  breakage: "Broken",
};
function departure(value: Bottle["removal"], status?: Bottle["status"]) {
  const outcome = value?.outcome;
  const label =
    outcome === undefined
      ? status === "consumed"
        ? "Consumed"
        : "Removed"
      : departureLabel[outcome];
  return value?.occurredOn === undefined ? label : label + " on " + value.occurredOn;
}
function correctedDeparture(
  before: Bottle["removal"],
  event: Bottle["removal"],
  status?: Bottle["status"],
) {
  const cleared = before?.occurredOn !== undefined && event?.occurredOn === undefined;
  return "Corrected departure · " + departure(event, status) + (cleared ? " · Date cleared" : "");
}
function transition({
  before,
  after,
  removal: original,
  editRemoval,
  restore,
}: HistoryEntry["change"]) {
  const status = after?.status;
  const event = after?.removal ?? original;
  if (editRemoval) return correctedDeparture(before?.removal, event, status ?? before?.status);
  if (status === "void") return "Voided";
  if (status === "consumed" || status === "removed" || event)
    return (restore ? "Reversed void · " : "") + departure(event, status);
  if (status === "inStock" && before?.status && before.status !== "inStock")
    return "Restored to stock";
  return "";
}
function describeAnnotation({ imported, change }: HistoryEntry) {
  const { event, kind = "annotation", current } = change;
  if (event === "retargeted") return "Changed " + kind + " links";
  if (event === "withdrawn") return "Withdrew " + kind;
  if (event === "deleted") return "Deleted " + kind;
  if (event === "edited") return "Edited " + kind;
  if (imported === true) return (current === false ? "Imported withdrawn " : "Imported ") + kind;
  return current === false ? "Withdrew " + kind : "Added " + kind;
}
function describe(entry: HistoryEntry) {
  const { type, before, after, mergeInto } = entry.change;
  if (type === "annotation") return describeAnnotation(entry);
  if (type === "beverage") {
    if (mergeInto !== undefined)
      return "Merged catalogue entry · " + (before?.name ?? "Beverage") + " → " + mergeInto;
    return after ? "Catalogue updated · " + (after.name ?? "Beverage") : "Catalogue entry removed";
  }
  if (type === "location")
    return (before ? "Location renamed · " : "Location created · ") + (after?.name ?? "Unknown");
  const labels = [identityChange(entry), locationChange(entry)];
  if (entry.imported === true) labels.unshift("Imported");
  else if (!before)
    labels.unshift(
      after?.status === "consumed" || after?.status === "removed"
        ? "Registered past bottle"
        : "Added to stock",
    );
  labels.push(transition(entry.change), reservationChange(entry.change));
  return labels.filter(Boolean).join(" · ") || "Bottle details updated";
}
function History({ cellar, id }: { cellar: Cellar; id: string }) {
  const [rows, setRows] = useState<z.infer<typeof entries>["entries"]>();
  const pending = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => pending.current?.abort(), [id, cellar.workspace.revision]);
  async function load() {
    pending.current?.abort();
    const check = new AbortController();
    pending.current = check;
    try {
      const { request } = cellar;
      const response = await request(api + "?bottleId=" + encodeURIComponent(id), {
        signal: check.signal,
        cache: "no-store",
      });
      if (!response.ok) throw new Error("History unavailable");
      const history = entries.parse(await response.json());
      if (check.signal.aborted) return;
      if (history.revision !== cellar.workspace.revision) {
        setRows(undefined);
        await cellar.refresh();
        if (!check.signal.aborted)
          cellar.setMessage("Cellar changed. Review this bottle before viewing history.");
        return;
      }
      setRows(history.entries);
    } catch {
      if (!check.signal.aborted) cellar.setMessage("History unavailable. Try again.");
    }
  }
  return (
    <>
      <button
        onClick={() => {
          void load();
        }}
      >
        Show history
      </button>
      {rows && (
        <ol>
          {rows.map((r, i) => (
            <li key={i}>
              Recorded <time dateTime={r.recordedAt}>{r.recordedAt.slice(0, 10)}</time> ·{" "}
              {describe(r)}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
type Action = "reserve" | "move";
type BottleProps = Props & { b: Bottle; locations: Map<string, string>; close: () => void };

function BottleAction({
  cellar,
  b,
  locations,
  action,
  cancel,
}: Pick<BottleProps, "cellar" | "b" | "locations"> & { action: Action; cancel: () => void }) {
  const [place, setPlace] = useState(b.locationId ?? "");
  const [reason, setReason] = useState("");
  function update(fields: Extract<CellarAction, { type: "bottle"; kind: "update" }>["fields"]) {
    save(cellar, { kind: "update", type: "bottle", ids: [b.id], selection: "identified", fields });
    cancel();
  }
  return (
    <>
      {action === "move" && (
        <>
          <label>
            Destination
            <select
              value={place}
              onChange={(e) => {
                setPlace(e.target.value);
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
          <button
            className="primary"
            disabled={place === (b.locationId ?? "")}
            onClick={() => {
              update({ locationId: place || null });
            }}
          >
            Confirm move
          </button>
        </>
      )}
      {action === "reserve" &&
        (b.reserved ? (
          <button
            className="primary"
            onClick={() => {
              update({ reservedFor: null });
            }}
          >
            Confirm release
          </button>
        ) : (
          <>
            <label>
              Reserve for
              <input
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            </label>
            <button
              className="primary"
              disabled={!reason.trim()}
              onClick={() => {
                update({ reservedFor: reason.trim() });
              }}
            >
              Confirm reservation
            </button>
          </>
        ))}
      <button onClick={cancel}>Cancel</button>
    </>
  );
}

function BottleSheet({
  cellar,
  b,
  start,
  locations,
  close,
  drink,
  description,
  windows,
  photos,
}: BottleProps & {
  description: string;
  drink: () => void;
  windows: string[];
  photos: ReturnType<typeof useWorkspaceView>;
}) {
  const sheet = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [action, choose] = useState<Action | null>(null);
  const release = cellar.catalogue.get(b.beverageId ?? "");
  useLayoutEffect(() => {
    const dialog = sheet.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (content.current) {
      content.current.scrollTop = 0;
      content.current.focus({ preventScroll: true });
    }
  }, [action]);
  return (
    <dialog
      ref={sheet}
      className="bottle-sheet"
      aria-labelledby="bottle-name bottle-release"
      aria-describedby="bottle-description"
      onCancel={close}
    >
      <div className="bottle-heading">
        <button className="close-bottle" onClick={close}>
          Close
        </button>
        <h2 id="bottle-name">{release?.name ?? "Unidentified"}</h2>
        <small id="bottle-release">
          {[release?.maker, b.volumeMl === null ? "Size unknown" : b.volumeMl + " mL"]
            .filter(Boolean)
            .join(" · ")}
        </small>
        <p id="bottle-description">{description}</p>
        {b.status === "inStock" && windows.length > 0 && <small>{windows.join(" · ")}</small>}
      </div>
      <div className="detail" ref={content} tabIndex={-1}>
        <div role="status">{cellar.busy ? "Saving or refreshing…" : cellar.message}</div>
        {action && b.status === "inStock" ? (
          <BottleAction
            cellar={cellar}
            b={b}
            locations={locations}
            action={action}
            cancel={() => {
              choose(null);
            }}
          />
        ) : (
          <>
            {b.status === "inStock" && (
              <>
                <div className="bottle-menu">
                  <button className="primary" disabled={b.reserved} onClick={drink}>
                    Drink
                  </button>
                  <button
                    onClick={() => {
                      choose("move");
                    }}
                  >
                    Move
                  </button>
                  <button
                    onClick={() => {
                      choose("reserve");
                    }}
                  >
                    {b.reserved ? "Release reservation" : "Reserve"}
                  </button>
                  <button
                    onClick={() => {
                      close();
                      start(repeat([b], cellar.draft.location));
                    }}
                  >
                    Add more
                  </button>
                </div>
                <button
                  className="correct-bottle"
                  onClick={() => {
                    close();
                    start(correctIdentity(b, cellar.draft.location));
                  }}
                >
                  <CellarIcon name="edit" />{" "}
                  {b.beverageId === null ? "Identify" : "Correct identity"}
                </button>
              </>
            )}
            <BottlePhotos view={photos} bottles={[b]} />
            <History cellar={cellar} id={b.id} />
            <details>
              <summary>Technical details</summary>
              <small>Bottle ID · {b.id}</small>
            </details>
          </>
        )}
      </div>
    </dialog>
  );
}
function BottlePhotos({
  view,
  bottles,
}: {
  view: ReturnType<typeof useWorkspaceView>;
  bottles: Bottle[];
}) {
  const { data } = view;
  if (!data)
    return view.failed ? (
      <p role="alert">
        Photos unavailable. <button onClick={view.retry}>Retry photos</button>
      </p>
    ) : (
      <p role="status">Checking bottle photos…</p>
    );
  const ids = new Set(bottles.map((b) => b.id));
  const photos = data.evidence.filter(
    (p) => !p.withdrawn && p.removal === null && p.bottleIds.some((id) => ids.has(id)),
  );
  if (photos.length === 0) return null;
  return (
    <section aria-label="Bottle photos">
      <div className="images">
        {photos.map((photo, i) => (
          <Photo key={photo.id} id={photo.id} index={i + 1} />
        ))}
      </div>
      {photos.some((p) => p.bottleIds.length > 1) && (
        <small>Shared photos may show other bottles from the same addition.</small>
      )}
    </section>
  );
}

function StockFilters({
  data,
  locations,
  filters,
  change,
}: {
  data: Workspace["data"];
  locations: Map<string, string>;
  filters: Filters;
  change: (patch: Partial<Filters>) => void;
}) {
  const years = [...new Set(data.beverages.map(vintage))]
    .filter((y) => y !== "Unknown")
    .toSorted((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  years.push("Unknown");
  return (
    <div className="stock-filters">
      <label>
        Location
        <select
          value={filters.location}
          onChange={(e) => {
            change({ location: e.target.value });
          }}
        >
          <option value="">All locations</option>
          <option value={locationFilter(null)}>Unplaced</option>
          {data.locations.map((l) => (
            <option key={l.id} value={locationFilter(l.id)}>
              {locations.get(l.id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Vintage
        <select
          value={filters.vintage}
          onChange={(e) => {
            change({ vintage: e.target.value });
          }}
        >
          <option value="">All vintages</option>
          {years.map((year) => (
            <option key={year}>{year}</option>
          ))}
        </select>
      </label>
      <label>
        Availability
        <select
          value={filters.availability}
          onChange={(e) => {
            change({ availability: e.target.value });
          }}
        >
          <option value="">In stock</option>
          <option value="unreserved">Unreserved</option>
          <option value="reserved">Reserved</option>
          <option value="opened">Opened</option>
          <option value="past">Past stock</option>
          <option value="all">Include past stock</option>
        </select>
      </label>
    </div>
  );
}

function GroupSummary({ row, first }: { row: StockGroup; first: Bottle }) {
  const n = row.bottles.length;
  const size = first.volumeMl === null ? "Size unknown" : first.volumeMl + " mL";
  const places = [...row.places.values()]
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((p) => (row.places.size > 1 ? p.name + "\u00A0×\u00A0" + p.count : p.name));
  const flags = [
    first.status === "inStock" ? "" : statusLabel[first.status],
    row.reserved ? (n === 1 ? "Reserved" : row.reserved + " reserved") : "",
    row.opened ? (n === 1 ? "Opened" : row.opened + " opened") : "",
    first.status === "inStock" ? (row.window ?? "Windows vary") : "",
  ].filter(Boolean);
  return (
    <>
      <span className="stock-title">
        <strong>{row.name}</strong>
        <span>{[row.maker, size].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="stock-place">
        {[...places, n === 1 && markings(first)].filter(Boolean).join(" · ")}
      </span>
      <span className="stock-flags">{flags.join(" · ")}</span>
      <span className="stock-number">
        <span className="sr-only">Quantity </span>
        {n}
      </span>
      <CellarIcon name="chevron" />
    </>
  );
}

function bottlePlaces(row: StockGroup) {
  return [...Map.groupBy(row.bottles, (b) => b.locationId)]
    .map(([id, bottles]) => ({
      id,
      name: row.places.get(id)?.name ?? "Unplaced",
      bottles,
      choices: distinguish(
        bottles.map((b) => ({
          id: b.id,
          text:
            b.status === "inStock"
              ? bottleSummary(b) || "Bottle"
              : [markings(b), b.status === "void" ? "Voided" : departure(b.removal, b.status)]
                  .filter(Boolean)
                  .join(" · "),
        })),
      ),
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

function BottlePicker({
  places,
  select,
  row,
  add,
}: {
  places: ReturnType<typeof bottlePlaces>;
  select: (id: string) => void;
  row: StockGroup;
  add: (bottles: Bottle[]) => void;
}) {
  const current = row.bottles[0]?.status === "inStock";
  return (
    <div className="bottle-picker" role="group" aria-label="Choose a bottle">
      {current && (
        <button
          onClick={() => {
            add(row.bottles);
          }}
        >
          Add more
        </button>
      )}
      {places.map(({ id, name, choices, bottles }) => (
        <div key={locationFilter(id)}>
          <div className="picker-place">
            <CellarIcon name="pin" />
            {name}
            {current && places.length > 1 && (
              <button
                aria-label={"Add more in " + name}
                onClick={() => {
                  add(bottles);
                }}
              >
                Add more here
              </button>
            )}
          </div>
          {choices.map((choice) => (
            <button
              key={choice.id}
              className="bottle-choice"
              value={choice.id}
              aria-label={name + " · " + choice.text}
              aria-haspopup="dialog"
              onClick={() => {
                select(choice.id);
              }}
            >
              <span>{choice.text}</span>
              <CellarIcon name="arrow" />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function useStockView(cellar: Cellar, filters: Filters) {
  const [exact, setExact] = useState(false);
  const query =
    exact && !filters.ids
      ? "exactId=" + encodeURIComponent(filters.query)
      : filters.availability === "all" || filters.availability === "past"
        ? "availability=" + filters.availability
        : undefined;
  const view = useWorkspaceView(cellar, query);
  const ready = query === undefined || view.data !== undefined;
  const data = view.data ?? cellar.workspace.data;
  const term = filters.query;
  return {
    data,
    ready,
    canLookup:
      filters.ids === undefined &&
      term !== "" &&
      !exact &&
      !data.bottles.some((b) => b.id === term),
    status: view.failed ? "Stock unavailable" : "Loading stock…",
    setExact,
    failed: view.failed,
  };
}

function stockTotal(count: number, inStock: number, availability: string) {
  return availability === "all"
    ? inStock + " in stock · " + (count - inStock) + " past"
    : count + (count === 1 ? " bottle" : " bottles");
}

export function Stock({
  cellar,
  start,
  filters,
  setFilters,
}: { filters: Filters; setFilters: (next: Filters) => void } & Props): React.ReactElement {
  const { revision } = cellar.workspace;
  const { data, ready, status, failed, canLookup, setExact } = useStockView(cellar, filters);
  const [expanded, expand] = useState<{ id: string; selected: boolean } | null>(null);
  const photos = useWorkspaceView(cellar, expanded ? "photos=1" : undefined);
  const [limit, setLimit] = useState(30);
  const countFilters = [filters.vintage, filters.location, filters.availability].filter(
    Boolean,
  ).length;
  const [showFilters, show] = useState(!!(filters.vintage || filters.availability));
  const { groups, count, inStock, windows, locations } = stock(data, filters, cellar.catalogue);
  const scopedPlace = locationLabel(filters.location, locations);
  const candidate = cellar.catalogue.get(filters.beverageId);
  function change(patch: Partial<Filters>) {
    expand(null);
    setLimit(30);
    setExact(false);
    setFilters(patch === initialFilters ? initialFilters : { ...filters, ...patch });
  }
  const searching = [filters.query, countFilters, filters.beverageId, filters.ids].some(Boolean);
  return (
    <section className="inventory" aria-label="Inventory">
      <div className="stock-search">
        <label>
          <CellarIcon name="search" size={19} />
          <span className="sr-only">Search stock</span>
          <input
            type="search"
            placeholder="Search stock"
            value={filters.query}
            onChange={(e) => {
              change({ query: e.target.value });
            }}
          />
        </label>
        <button
          aria-expanded={showFilters}
          onClick={() => {
            show(!showFilters);
          }}
        >
          <CellarIcon name="filters" /> Filters{countFilters > 0 ? " (" + countFilters + ")" : ""}
        </button>
      </div>
      {showFilters && (
        <StockFilters data={data} locations={locations} filters={filters} change={change} />
      )}
      {filters.beverageId && (
        <div className="actions">
          <strong>{candidate?.title ?? "Catalogue entry unavailable"}</strong>
          <button
            onClick={() => {
              change({ beverageId: "" });
            }}
          >
            Clear photo match
          </button>
        </div>
      )}
      {filters.ids && <strong>Saved bottles</strong>}
      {canLookup && (
        <button
          onClick={() => {
            change({ ...initialFilters, query: filters.query });
            setExact(true);
          }}
        >
          Look up exact bottle ID
        </button>
      )}
      <div className="stock-total">
        <h2 aria-live="polite">
          {ready ? stockTotal(count, inStock, filters.availability) : status}
          {scopedPlace !== undefined && " · " + scopedPlace}
        </h2>
        {searching && (
          <button
            onClick={() => {
              change(initialFilters);
            }}
          >
            Clear all
          </button>
        )}
      </div>
      {failed && (
        <p role="alert">
          Could not load this selection.{" "}
          <button
            onClick={() => {
              void cellar.refresh();
            }}
          >
            Refresh cellar
          </button>
        </p>
      )}
      {ready &&
        (count === 0 ? (
          <p className="stock-empty">
            {searching
              ? "No bottles match. Try a different search or clear the filters."
              : "No bottles in stock. Choose Add bottles to get started."}
          </p>
        ) : (
          <div className="stock-list">
            <div className="stock-columns" aria-hidden="true">
              <span>Beverage</span>
              <span>Location</span>
              <span>Notes</span>
              <span>Qty</span>
            </div>
            {groups.slice(0, limit).map((row) => {
              const [first] = row.bottles;
              if (!first) return null;
              const active = row.bottles.find((b) => b.id === expanded?.id);
              const single = row.bottles.length === 1;
              const places = active ? bottlePlaces(row) : [];
              const chosen = expanded?.selected === true ? active : undefined;
              const place = places.find((p) => p.id === chosen?.locationId);
              const choice = place?.choices.find((c) => c.id === chosen?.id);
              return (
                <div key={row.key} className="stock-row">
                  <button
                    className="stock-summary"
                    aria-haspopup={single ? "dialog" : undefined}
                    aria-expanded={single ? undefined : !!active}
                    onClick={() => {
                      expand(active ? null : { id: first.id, selected: single });
                    }}
                  >
                    <GroupSummary row={row} first={first} />
                  </button>
                  {active && !single && (
                    <div className="stock-detail">
                      <BottlePicker
                        places={places}
                        row={row}
                        add={(bottles) => {
                          start(repeat(bottles, cellar.draft.location));
                        }}
                        select={(id) => {
                          expand({ id, selected: true });
                        }}
                      />
                      {!chosen && <BottlePhotos view={photos} bottles={row.bottles} />}
                    </div>
                  )}
                  {chosen && place && choice && (
                    <BottleSheet
                      key={JSON.stringify([chosen.id, revision])}
                      cellar={cellar}
                      b={chosen}
                      start={start}
                      locations={locations}
                      description={place.name + " · " + choice.text}
                      photos={photos}
                      windows={windows(chosen)}
                      drink={() => {
                        expand(null);
                        save(cellar, {
                          kind: "update",
                          type: "bottle",
                          ids: [chosen.id],
                          selection: "identified",
                          fields: { removal: { outcome: "consumed" } },
                        });
                      }}
                      close={() => {
                        expand(single ? null : { id: chosen.id, selected: false });
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      {ready && limit < groups.length && (
        <button
          className="more-stock"
          onClick={() => {
            setLimit(limit + 30);
          }}
        >
          Show more bottles
        </button>
      )}
    </section>
  );
}

function PhotoTools({ cellar, id, index }: { cellar: Cellar; id: string; index: number }) {
  const { data } = cellar.workspace;
  const photo = data.evidence.find((e) => e.id === id);
  const readings = data.readings.filter((r) => r.evidenceIds.includes(id));
  const [impact, setImpact] = useState<string[]>();
  async function inspect() {
    try {
      const { request } = cellar;
      const response = await request(media + "?photoId=" + id, { cache: "no-store" });
      if (!response.ok) throw new Error("Review unavailable");
      const { readingIds } = z
        .object({ photoId: z.literal(id), readingIds: z.array(z.uuid()) })
        .parse(await response.json());
      setImpact(readingIds);
    } catch {
      cellar.setMessage("Could not check linked readings. Try again.");
    }
  }
  if (!photo) return null;
  return (
    <details>
      <summary>
        View {index} {photo.withdrawn && "· Withdrawn"}{" "}
        {photo.removal === "removed" && "· File removed"}
      </summary>
      {!photo.withdrawn && <Photo id={id} index={index} />}
      <p>{readings.length} linked readings</p>
      {readings.map((r) => (
        <p key={r.id}>
          {r.evidenceIds.length} views · {r.lines?.join(" · ") ?? "No transcription"}
        </p>
      ))}
      {photo.removal !== "removed" &&
        (cellar.draft.captureId === photo.captureId ? (
          <p>Finish or clear this photo review in Add bottles first.</p>
        ) : impact ? (
          <>
            <p role="alert">
              Permanently remove this photo and {impact.length} linked readings? This also erases
              joint transcriptions. Accepted facts and stock stay unchanged.
            </p>
            {impact.map((readingId) => (
              <p key={readingId}>Reading {readingId}</p>
            ))}
            <button
              disabled={!!cellar.draft.upload}
              onClick={() => {
                setImpact(undefined);
                void cellar.decide(
                  { action: "removeWithReadings", photoId: id, readingIds: impact },
                  cellar.draft,
                );
              }}
            >
              Confirm permanent removal
            </button>
            <button
              onClick={() => {
                setImpact(undefined);
              }}
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            onClick={() => {
              void inspect();
            }}
          >
            Remove photo
          </button>
        ))}
    </details>
  );
}
function photoReview(recorded: Bottle[] | undefined, available: boolean, unknowns: boolean) {
  if (!recorded)
    return { title: "No stock recorded", action: available ? "Review addition" : null };
  if (recorded.length === 0)
    return {
      title: unknowns ? "Original bottles voided" : "No bottles available to identify",
      action: available && unknowns ? "Identify other bottles" : null,
    };
  const remaining = identifiable(recorded).size;
  const title = recorded.length + " recorded";
  return {
    title,
    action: remaining > 0 ? "Identify " + remaining + " recorded" : "Review " + title,
  };
}
const photoTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
export function Reviews({
  cellar,
  start,
  linked,
}: Props & { linked: string | null }): React.ReactElement {
  const { data } = cellar.workspace;
  const targets = recordedBottles(data);
  const unknowns = data.bottles.some((b) => b.status === "inStock" && b.beverageId === null);
  const [filter, setFilter] = useState(linked);
  const { resume, notice, blocked } = useResume(cellar, start, reviewsQuery);
  const submissions = Map.groupBy(data.evidence, (photo) => photo.captureId);
  if (cellar.busy) return <p role="status">Loading reviews…</p>;
  return (
    <div className="panel">
      <button
        onClick={() => {
          void cellar.refresh(reviewsQuery);
        }}
      >
        Refresh reviews
      </button>
      {notice}
      {filter !== null && (
        <>
          {submissions.has(filter) ? (
            <p>Linked photo review</p>
          ) : z.uuid().safeParse(filter).success ? (
            <button
              disabled={blocked}
              onClick={() => {
                void resume(filter);
              }}
            >
              Open linked review
            </button>
          ) : (
            <p>This review is unavailable.</p>
          )}
          <button
            onClick={() => {
              setFilter(null);
            }}
          >
            Show all photos
          </button>
        </>
      )}
      {submissions.size === 0 && <p>No retained photos yet.</p>}
      {[...submissions]
        .filter(([id]) => filter === null || filter === id)
        .map(([id, photos]) => {
          let latest = "";
          for (const photo of photos) if (photo.recordedAt > latest) latest = photo.recordedAt;
          const { title, action } = photoReview(
            targets.get(id),
            photos.some((p) => !p.withdrawn),
            unknowns,
          );
          const current = data.readings.find((r) => r.captureId === id && r.current);
          return (
            <section className="review" key={id}>
              <h2>{title}</h2>
              <time dateTime={latest}>Last photo added {photoTime.format(new Date(latest))}</time>
              <p>
                {current?.lines?.join(" · ") ??
                  (current?.failed === true
                    ? "Recognition failed"
                    : current
                      ? "Reading…"
                      : "Photos")}
              </p>
              {action !== null && (
                <button
                  disabled={blocked}
                  onClick={() => {
                    void resume(id);
                  }}
                >
                  {action}
                </button>
              )}
              {photos.map((p, i) => (
                <PhotoTools
                  key={p.id + String(p.withdrawn) + String(p.removal)}
                  cellar={cellar}
                  id={p.id}
                  index={i + 1}
                />
              ))}
            </section>
          );
        })}
    </div>
  );
}
