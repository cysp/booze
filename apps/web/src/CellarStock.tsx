import {
  initialFilters,
  locationFilter,
  locationLabel,
  locationNames,
  stock,
  vintage,
  type Filters,
  type StockGroup,
} from "./cellar-stock.ts";
import { CellarIcon } from "./CellarIcon.tsx";
import { useMemo, useId, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { cellarDatasets } from "../shared/cellar.ts";
import type { CellarAction } from "../shared/cellar-change.ts";
import {
  api,
  media,
  reviewsQuery,
  useWorkspaceView,
  usePhotoLinks,
  type Cellar,
} from "./useCellar.ts";
import {
  hasDraft,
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
function saveBottle(
  cellar: Cellar,
  id: string,
  action:
    | { set: { locationId?: string | null; reservedFor?: string | null } }
    | { remove: { outcome: "consumed" } },
) {
  void cellar.submit(
    {
      command: "change_bottles",
      arguments: {
        requestId: crypto.randomUUID(),
        expectedRevision: cellar.workspace.revision,
        changes: [{ target: { bottleIds: [id] }, action }],
      },
    },
    false,
  );
}
function Place({ cellar, id, name }: { cellar: Cellar; id?: string; name: string }) {
  const edit = cellar.outcome?.rejectedEdit;
  const [typed, setValue] = useState<string>();
  const value =
    typed ??
    (edit?.type === "location" && (edit.kind === "create" ? undefined : edit.id) === id
      ? edit.fields.name
      : name);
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
          void cellar.submit(
            {
              command: "edit_locations",
              arguments: {
                requestId: crypto.randomUUID(),
                expectedRevision: cellar.workspace.revision,
                changes: [id === undefined ? { create: fields } : { rename: { id, ...fields } }],
              },
            },
            false,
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
  const [selected, edit] = useState<string>();
  const rejected = cellar.outcome?.rejectedEdit;
  const editing =
    selected ??
    (rejected?.type === "location" && rejected.kind === "update" ? rejected.id : undefined);
  const labels = locationNames(data.locations);
  const counts = cellar.counts.locations;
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
                      cellar.discardEdit();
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
export function departure(value: Bottle["removal"], status?: Bottle["status"]): string {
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
  if (status === undefined && event?.outcome === undefined)
    return ["Corrected departure", cleared ? "Date cleared" : event?.occurredOn]
      .filter(Boolean)
      .join(" · ");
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
  if (status !== undefined && status === before?.status) return "";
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
type Action = { kind: "move" | "reserve"; value: string };

export function rejectedBottle(edit: CellarAction | undefined): (Action & { id: string }) | null {
  if (edit?.type !== "bottle" || edit.kind !== "update" || edit.ids.length !== 1) return null;
  const { locationId, reservedFor } = edit.fields;
  const [id] = edit.ids;
  if (id === undefined) return null;
  if (locationId === null || typeof locationId === "string")
    return { id, kind: "move" as const, value: locationId ?? "" };
  if (typeof reservedFor === "string") return { id, kind: "reserve" as const, value: reservedFor };
  return null;
}
type BottleProps = Props & { b: Bottle; locations: Map<string, string>; close: () => void };

function BottleAction({
  cellar,
  b,
  locations,
  action,
  cancel,
}: Pick<BottleProps, "cellar" | "b" | "locations"> & { action: Action; cancel: () => void }) {
  const [value, setValue] = useState(action.value);
  function update(fields: { locationId?: string | null; reservedFor?: string | null }) {
    saveBottle(cellar, b.id, { set: fields });
    cancel();
  }
  return (
    <>
      {action.kind === "move" && (
        <>
          <label>
            Destination
            <select
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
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
            disabled={value === (b.locationId ?? "")}
            onClick={() => {
              update({ locationId: value || null });
            }}
          >
            Confirm move
          </button>
        </>
      )}
      {action.kind === "reserve" &&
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
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                }}
              />
            </label>
            <button
              className="primary"
              disabled={!value.trim()}
              onClick={() => {
                update({ reservedFor: value.trim() });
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

export function BottleSheet({
  cellar,
  b,
  start,
  locations,
  close,
  onDrink,
  description,
  windows,
}: BottleProps & {
  description: string;
  onDrink: () => void;
  windows: string[];
}): React.ReactElement {
  const sheet = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [action, choose] = useState<Action | null>(() => {
    const edit = rejectedBottle(cellar.outcome?.rejectedEdit);
    if (edit?.id !== b.id) return null;
    if (edit.kind === "reserve") return b.reserved ? null : edit;
    return edit.value === "" || locations.has(edit.value) ? edit : null;
  });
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
              cellar.discardEdit();
              choose(null);
            }}
          />
        ) : (
          <>
            {b.status === "inStock" && (
              <>
                <small id="drink-effect">
                  Drink records this bottle as consumed and removes it from stock.
                </small>
                <div className="bottle-menu">
                  <button
                    className="primary"
                    disabled={b.reserved}
                    aria-describedby="drink-effect"
                    onClick={() => {
                      onDrink();
                      saveBottle(cellar, b.id, { remove: { outcome: "consumed" } });
                    }}
                  >
                    Drink
                  </button>
                  <button
                    onClick={() => {
                      choose({ kind: "move", value: b.locationId ?? "" });
                    }}
                  >
                    Move
                  </button>
                  <button
                    onClick={() => {
                      choose({ kind: "reserve", value: "" });
                    }}
                  >
                    {b.reserved ? "Release reservation" : "Reserve"}
                  </button>
                  {b.beverageId !== null && (
                    <button
                      onClick={() => {
                        close();
                        start(repeat([b], cellar.draft.location));
                      }}
                    >
                      Add more
                    </button>
                  )}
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
            <BottlePhotos cellar={cellar} bottles={[b]} />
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
function BottlePhotos({ cellar, bottles }: { cellar: Cellar; bottles: Bottle[] }) {
  const [shown, show] = useState(false);
  const [first] = bottles;
  const query =
    first && shown
      ? "photoBottle=" + encodeURIComponent(first.id) + (bottles.length > 1 ? "&group=1" : "")
      : undefined;
  const view = usePhotoLinks(cellar, query);
  const { data } = view;
  if (!shown)
    return (
      <button
        onClick={() => {
          show(true);
        }}
      >
        Show photos
      </button>
    );
  if (!data)
    return view.failed ? (
      <p role="alert">
        Photos unavailable. <button onClick={view.retry}>Retry photos</button>
      </p>
    ) : (
      <p role="status">Checking bottle photos…</p>
    );
  const ids = new Set(bottles.map((b) => b.id));
  const photos = data.evidence.filter((p) => p.bottleIds.some((id) => ids.has(id)));
  if (photos.length === 0) return <p role="status">No linked photos.</p>;
  return (
    <section aria-label="Bottle photos">
      <div className="images">
        {photos.map((photo, i) => (
          <Photo key={photo.id} id={photo.id} index={i + 1} />
        ))}
      </div>
      {photos.some((p) => p.bottleIds.length > 1) && (
        <small>Shared photos may show other bottles from this scan.</small>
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

function AddMore({
  row,
  summaryId,
  start,
  workingLocation,
}: {
  row: StockGroup;
  summaryId: string;
  start: Props["start"];
  workingLocation: string;
}) {
  const [first] = row.bottles;
  if (!first || first.status !== "inStock" || first.beverageId === null) return null;
  if (row.places.size === 1)
    return (
      <button
        className="stock-repeat"
        aria-describedby={summaryId}
        onClick={() => {
          start(repeat(row.bottles, workingLocation));
        }}
      >
        Add more
      </button>
    );
  return (
    <select
      className="stock-repeat"
      aria-label="Add more"
      aria-describedby={summaryId}
      value=""
      onChange={(event) => {
        const value = event.target.value;
        const bottles =
          value === "other"
            ? row.bottles
            : row.bottles.filter((b) => locationFilter(b.locationId) === value);
        start(repeat(bottles, workingLocation));
      }}
    >
      <option value="" disabled>
        Add more
      </option>
      {[...row.places]
        .toSorted(([, a], [, b]) => a.name.localeCompare(b.name))
        .map(([id, place]) => (
          <option key={locationFilter(id)} value={locationFilter(id)}>
            {place.name}
          </option>
        ))}
      <option value="other">Choose in form</option>
    </select>
  );
}
function BottlePicker({
  places,
  select,
}: {
  places: ReturnType<typeof bottlePlaces>;
  select: (id: string) => void;
}) {
  return (
    <div className="bottle-picker" role="group" aria-label="Choose a bottle">
      {places.map(({ id, name, choices }) => (
        <div key={locationFilter(id)}>
          <div className="picker-place">
            <CellarIcon name="pin" />
            {name}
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

type Expanded = { id: string; selected: boolean };
function stockSelection(
  data: Workspace["data"],
  groups: StockGroup[],
  locations: Map<string, string>,
  expanded: Expanded | null,
) {
  // Keep an exact, still-current edit visible even if the bottle moved
  // out of the filtered list or is beyond the first page after recovery.
  const activeRow = expanded && groups.find((row) => row.bottles.some((b) => b.id === expanded.id));
  const places = activeRow ? bottlePlaces(activeRow) : [];
  const chosen =
    expanded?.selected === true ? data.bottles.find((b) => b.id === expanded.id) : undefined;
  const place = places.find((p) => p.id === chosen?.locationId);
  const choice = place?.choices.find((c) => c.id === chosen?.id);
  const description =
    place && choice
      ? place.name + " · " + choice.text
      : chosen
        ? bottleSummary(chosen, locations.get(chosen.locationId ?? "") ?? "Unplaced")
        : "";
  return { activeRow, places, chosen, description };
}

export function Stock({
  cellar,
  start,
  filters,
  setFilters,
}: { filters: Filters; setFilters: (next: Filters) => void } & Props): React.ReactElement {
  const { revision } = cellar.workspace;
  const listId = useId();
  const { data, ready, status, failed, canLookup, setExact } = useStockView(cellar, filters);
  const [expanded, expand] = useState<Expanded | null>(null);
  // Recovery or a failed refresh can unmount Stock while saving.
  const { outcome, busy } = cellar;
  useLayoutEffect(() => {
    const edit = rejectedBottle(outcome?.rejectedEdit);
    if (edit && !busy) expand({ id: edit.id, selected: true });
  }, [outcome, busy]);
  const [limit, setLimit] = useState(30);
  const countFilters = [filters.vintage, filters.location, filters.availability].filter(
    Boolean,
  ).length;
  const [showFilters, show] = useState(!!(filters.vintage || filters.availability));
  const { groups, count, inStock, windows, locations } = useMemo(
    () => stock(data, filters, cellar.catalogue),
    [data, filters, cellar.catalogue],
  );
  const { activeRow, places, chosen, description } = stockSelection(
    data,
    groups,
    locations,
    expanded,
  );
  const scopedPlace = locationLabel(filters.location, locations);
  const candidate = cellar.catalogue.get(filters.beverageId);
  function change(patch: Partial<Filters>) {
    cellar.discardEdit();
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
            {groups.slice(0, limit).map((row, index) => {
              const [first] = row.bottles;
              if (!first) return null;
              const active = row === activeRow;
              const single = row.bottles.length === 1;
              const summaryId = listId + "-" + index;
              return (
                <div key={row.key} className="stock-row">
                  <button
                    id={summaryId}
                    className="stock-summary"
                    aria-haspopup={single ? "dialog" : undefined}
                    aria-expanded={single ? undefined : active}
                    onClick={() => {
                      cellar.discardEdit();
                      expand(active ? null : { id: first.id, selected: single });
                    }}
                  >
                    <GroupSummary row={row} first={first} />
                  </button>
                  {(!active || !chosen) && (
                    <AddMore
                      row={row}
                      summaryId={summaryId}
                      start={start}
                      workingLocation={cellar.draft.location}
                    />
                  )}
                  {active && !single && (
                    <div className="stock-detail">
                      <BottlePicker
                        places={places}
                        select={(id) => {
                          expand({ id, selected: true });
                        }}
                      />
                      {!chosen && <BottlePhotos cellar={cellar} bottles={row.bottles} />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      {chosen && (
        <BottleSheet
          key={JSON.stringify([chosen.id, revision])}
          cellar={cellar}
          b={chosen}
          start={start}
          locations={locations}
          description={description}
          windows={windows(chosen)}
          onDrink={() => {
            expand(null);
          }}
          close={() => {
            cellar.discardEdit();
            expand(
              activeRow && activeRow.bottles.length > 1 ? { id: chosen.id, selected: false } : null,
            );
          }}
        />
      )}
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

function PhotoTools({
  cellar,
  photo,
  index,
  readings,
}: {
  cellar: Cellar;
  photo: Workspace["data"]["evidence"][number];
  index: number;
  readings: Workspace["data"]["readings"];
}) {
  const { id } = photo;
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
  const [filter, setFilter] = useState(linked);
  const linkedId = filter === null ? undefined : z.uuid().safeParse(filter).data;
  const autoOpen = linkedId !== undefined && !cellar.outcome && !hasDraft(cellar.draft);
  const { resume, notice, blocked } = useResume(cellar, start, autoOpen ? linkedId : undefined);
  const { data, failed, retry } = useWorkspaceView(
    cellar,
    filter === null ? reviewsQuery : undefined,
  );
  if (filter !== null)
    return (
      <div className="panel">
        {notice}
        {!blocked &&
          (linkedId === undefined ? (
            <p>This review is unavailable.</p>
          ) : (
            <button
              onClick={() => {
                void resume(linkedId);
              }}
            >
              Open linked review
            </button>
          ))}
        <button
          disabled={blocked}
          onClick={() => {
            setFilter(null);
          }}
        >
          Show all photos
        </button>
      </div>
    );
  if ((!data && !failed) || cellar.busy) return <p role="status">Loading reviews…</p>;
  if (!data)
    return (
      <div className="panel">
        <p role="alert">Could not load photos.</p>
        <button onClick={retry}>Refresh reviews</button>
      </div>
    );
  const targets = recordedBottles(data);
  const unknowns = data.bottles.some((b) => b.status === "inStock" && b.beverageId === null);
  const submissions = Map.groupBy(data.evidence, (photo) => photo.captureId);
  const readings = Map.groupBy(data.readings, (r) => r.captureId);
  return (
    <div className="panel">
      <button disabled={blocked} onClick={retry}>
        Refresh reviews
      </button>
      {notice}
      {submissions.size === 0 && <p>No retained photos yet.</p>}
      {[...submissions].map(([id, photos]) => {
        let latest = "";
        for (const photo of photos) if (photo.recordedAt > latest) latest = photo.recordedAt;
        const { title, action } = photoReview(
          targets.get(id),
          photos.some((p) => !p.withdrawn),
          unknowns,
        );
        const linkedReadings = readings.get(id) ?? [];
        const current = linkedReadings.find((r) => r.current);
        return (
          <section className="review" key={id}>
            <h2>{title}</h2>
            <time dateTime={latest}>Last photo added {photoTime.format(new Date(latest))}</time>
            <p>
              {current?.lines?.join(" · ") ??
                (current?.failed === true ? "Recognition failed" : current ? "Reading…" : "Photos")}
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
                photo={p}
                readings={linkedReadings.filter((r) => r.evidenceIds.includes(p.id))}
                index={i + 1}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}
