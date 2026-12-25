import {
  initialFilters,
  locationFilter,
  locationNames,
  stock,
  vintage,
  type Filters,
  type StockGroup,
} from "./cellar-stock.ts";
import { CellarIcon } from "./CellarIcon.tsx";
import { useState } from "react";
import { z } from "zod";
import type { CellarAction } from "../shared/cellar-change.ts";
import { api, type Cellar } from "./useCellar.ts";
import {
  distinguish,
  type Workspace,
  fresh,
  repeat,
  title,
  type Draft,
  type Bottle,
} from "./cellar-intake.ts";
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
  const labels = locationNames(data.locations);
  const counts = new Map<string | null, number>();
  for (const b of data.bottles) {
    if (b.status === "inStock") counts.set(b.locationId, (counts.get(b.locationId) ?? 0) + 1);
  }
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

const historyState = z
  .object({
    name: z.string().optional(),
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
  entries: z.array(
    z.object({
      imported: z.boolean().optional(),
      recordedAt: z.string(),
      oldName: z.string().nullable().optional(),
      newName: z.string().nullable().optional(),
      change: z.object({
        type: z.string(),
        before: historyState,
        after: historyState,
        current: z.boolean().optional(),
        kind: z.string().optional(),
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
function locationChange(
  { before, after }: HistoryEntry["change"],
  locations: Workspace["data"]["locations"],
) {
  if (after?.locationId === undefined || after.locationId === before?.locationId) return "";
  const place = locations.find((l) => l.id === after.locationId)?.name;
  if (place !== undefined) return (before ? "Moved to " : "") + place;
  if (!before) return "";
  return after.locationId === null ? "Location cleared" : "Location changed";
}
function reservationChange({ before, after }: HistoryEntry["change"]) {
  if (after?.reserved === true && before?.reserved !== true) return "Reserved";
  if (before?.reserved === true && after?.reserved === false) return "Reservation released";
  return "";
}
function describe(entry: HistoryEntry, locations: Workspace["data"]["locations"]) {
  const { type, before, after, current, kind } = entry.change;
  if (type === "annotation")
    return (current === false ? "Withdrew " : "Recorded ") + (kind ?? "annotation");
  if (type === "beverage")
    return after ? "Catalogue updated · " + (after.name ?? "Beverage") : "Catalogue entry removed";
  const labels = [identityChange(entry), locationChange(entry.change, locations)];
  if (entry.imported === true) labels.unshift("Imported");
  else if (!before) labels.unshift("Added to stock");
  if (after?.status !== undefined && after.status !== (before?.status ?? "inStock"))
    labels.push(statusLabel[after.status]);
  labels.push(reservationChange(entry.change));
  return labels.filter(Boolean).join(" · ") || "Bottle details updated";
}
function History({ cellar, id }: { cellar: Cellar; id: string }) {
  const [rows, setRows] = useState<z.infer<typeof entries>["entries"]>();
  async function load() {
    try {
      const { request } = cellar;
      const response = await request(api + "?bottleId=" + encodeURIComponent(id));
      setRows(entries.parse(await response.json()).entries);
    } catch {
      cellar.setMessage("History unavailable. Try again.");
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
              <time dateTime={r.recordedAt}>{r.recordedAt.slice(0, 10)}</time> ·{" "}
              {describe(r, cellar.workspace.data.locations)}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
function StockActions({
  cellar,
  b,
  start,
  locations,
}: { b: Bottle; locations: Map<string, string> } & Props) {
  const { data } = cellar.workspace;
  const [place, setPlace] = useState(b.locationId ?? "");
  const [identity, setIdentity] = useState(b.beverageId ?? "");
  const nextIdentity = data.beverages.find((v) => v.id === identity);
  const changedIdentity = identity !== (b.beverageId ?? "");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  function update(fields: Extract<CellarAction, { type: "bottle"; kind: "update" }>["fields"]) {
    save(cellar, { kind: "update", type: "bottle", id: b.id, fields });
  }
  return (
    <div className="detail">
      {b.status === "inStock" && (
        <>
          <div className="actions">
            <label>
              Destination
              <select
                value={place}
                onChange={(e) => {
                  setPlace(e.target.value);
                }}
              >
                <option value="">Unplaced</option>
                {data.locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {locations.get(l.id)}
                  </option>
                ))}
              </select>
            </label>
            <button
              disabled={place === (b.locationId ?? "")}
              onClick={() => {
                update({ locationId: place || null });
              }}
            >
              Move
            </button>
          </div>
          {b.reserved ? (
            <button
              onClick={() => {
                update({ reservedFor: null });
              }}
            >
              Release reservation
            </button>
          ) : (
            <div className="actions">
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
                disabled={reason.trim() === ""}
                onClick={() => {
                  update({ reservedFor: reason.trim() });
                }}
              >
                Reserve
              </button>
            </div>
          )}
          <div className="actions identity-change">
            <label>
              Correct identity
              <select
                value={identity}
                onChange={(e) => {
                  setIdentity(e.target.value);
                }}
              >
                <option value="">Unidentified</option>
                {data.beverages.map((v) => (
                  <option key={v.id} value={v.id}>
                    {title(v, cellar.makerStyles)}
                  </option>
                ))}
              </select>
            </label>
            {changedIdentity && (
              <p aria-live="polite">
                Change to{" "}
                <strong>
                  {nextIdentity ? title(nextIdentity, cellar.makerStyles) : "Unidentified"}
                </strong>
              </p>
            )}
            <button
              disabled={!changedIdentity}
              onClick={() => {
                update({ beverageId: identity || null });
              }}
            >
              Save identity
            </button>
          </div>
          <div className="actions">
            <button
              onClick={() => {
                start(repeat(b));
              }}
            >
              Add more
            </button>
            {confirm ? (
              <>
                <button
                  className="primary"
                  onClick={() => {
                    update({ removal: { outcome: "consumed" } });
                  }}
                >
                  Confirm consumed
                </button>
                <button
                  onClick={() => {
                    setConfirm(false);
                  }}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                disabled={b.reserved}
                onClick={() => {
                  setConfirm(true);
                }}
              >
                Drink
              </button>
            )}
          </div>
        </>
      )}
      <History cellar={cellar} id={b.id} />
      <details>
        <summary>Technical details</summary>
        <small>Bottle ID · {b.id}</small>
      </details>
    </div>
  );
}
function BottlePhotos({ data, bottles }: { data: Workspace["data"]; bottles: Bottle[] }) {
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
          <option value="unplaced">Unplaced</option>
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
        {[
          ...places,
          n === 1 && first.position,
          n === 1 && first.bottleNumber,
          n === 1 && first.details?.lot !== undefined ? "Lot " + first.details.lot : "",
        ]
          .filter(Boolean)
          .join(" · ")}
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

function BottlePicker({
  row,
  selected,
  select,
  children,
}: {
  row: StockGroup;
  selected: Bottle | undefined;
  select: (id: string) => void;
  children: React.ReactNode;
}) {
  const places = Map.groupBy(row.bottles, (b) => b.locationId);
  const name = (id: string | null) => row.places.get(id)?.name ?? "Unplaced";
  return (
    <div className="bottle-picker" role="group" aria-label="Choose a bottle">
      {[...places]
        .toSorted(([a], [b]) => name(a).localeCompare(name(b)))
        .map(([id, bottles]) => {
          const choices = distinguish(
            bottles.map((b) => ({
              id: b.id,
              text:
                [
                  b.position,
                  b.bottleNumber,
                  b.details?.lot === undefined ? "" : "Lot " + b.details.lot,
                  b.opened === true && "Opened",
                  b.reserved && "Reserved",
                ]
                  .filter(Boolean)
                  .join(" · ") || "Bottle",
            })),
          );
          return (
            <div key={locationFilter(id)}>
              <div className="picker-place">
                <CellarIcon name="pin" />
                {name(id)}
              </div>
              {choices.map((choice) => {
                const active = choice.id === selected?.id;
                return (
                  <div key={choice.id}>
                    <button
                      className="bottle-choice"
                      value={choice.id}
                      aria-label={name(id) + " · " + choice.text}
                      aria-expanded={active}
                      onClick={() => {
                        select(choice.id);
                      }}
                    >
                      <span>{choice.text}</span>
                      <CellarIcon name="chevron" />
                    </button>
                    {active && <div className="bottle-actions">{children}</div>}
                  </div>
                );
              })}
            </div>
          );
        })}
    </div>
  );
}

export function Stock({
  cellar,
  start,
  filters,
  setFilters,
}: { filters: Filters; setFilters: (next: Filters) => void } & Props): React.ReactElement {
  const { data, revision } = cellar.workspace;
  const [expanded, expand] = useState<{ id: string; selected: boolean } | null>(null);
  const [limit, setLimit] = useState(30);
  const countFilters = [filters.vintage, filters.location, filters.availability].filter(
    Boolean,
  ).length;
  const [showFilters, show] = useState(!!(filters.vintage || filters.availability));
  const { groups, count, windows, locations } = stock(data, filters, cellar.makerStyles);
  const scopedPlace =
    filters.location === "unplaced"
      ? "Unplaced"
      : locations.get(filters.location.slice("id:".length));
  function change(patch: Partial<Filters>) {
    expand(null);
    setLimit(30);
    setFilters({ ...filters, ...patch });
  }
  const searching = filters.query !== "" || countFilters > 0;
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
      <div className="stock-total">
        <h2 aria-live="polite">
          {count} {count === 1 ? "bottle" : "bottles"}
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
      {count === 0 ? (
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
            const chosen =
              expanded?.selected === true || row.bottles.length === 1 ? active : undefined;
            const detail = chosen && (
              <>
                {row.window === null && (
                  <p>{windows(chosen).join(" · ") || "No drinking window recorded"}</p>
                )}
                <BottlePhotos data={data} bottles={[chosen]} />
                <StockActions
                  key={JSON.stringify([chosen.id, revision])}
                  b={chosen}
                  locations={locations}
                  cellar={cellar}
                  start={start}
                />
              </>
            );
            return (
              <div key={row.key} className="stock-row">
                <button
                  className="stock-summary"
                  aria-expanded={!!active}
                  onClick={() => {
                    expand(active ? null : { id: first.id, selected: row.bottles.length === 1 });
                  }}
                >
                  <GroupSummary row={row} first={first} />
                </button>
                {active && (
                  <div className="stock-detail">
                    {row.bottles.length === 1 ? (
                      detail
                    ) : (
                      <>
                        <BottlePicker
                          row={row}
                          selected={chosen}
                          select={(id) => {
                            expand({ id, selected: chosen?.id !== id });
                          }}
                        >
                          {detail}
                        </BottlePicker>
                        {!chosen && <BottlePhotos data={data} bottles={row.bottles} />}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {limit < groups.length && (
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
  const [mode, setMode] = useState("");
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
      <label>
        Manage source
        <select
          value={mode}
          onChange={(e) => {
            setMode(e.target.value);
          }}
        >
          <option value="">Choose an action</option>
          {!photo.withdrawn && <option value="withdraw">Withdraw and keep file</option>}
          {photo.removal !== "removed" && (
            <option value="remove">Permanently remove photo only</option>
          )}
          <option value="removeWithReadings">
            Permanently remove photo and all linked readings
          </option>
        </select>
      </label>
      {mode !== "" && (
        <>
          <p>
            Accepted facts and stock stay unchanged.{" "}
            {mode === "removeWithReadings" &&
              "This also erases joint transcriptions of other views."}
          </p>
          {cellar.draft.captureId === photo.captureId && (
            <p>Finish or clear this photo review in Add bottles first.</p>
          )}
          <button
            disabled={cellar.draft.captureId === photo.captureId}
            onClick={() => {
              void cellar.decide(
                { action: mode, photoId: id, readingIds: readings.map((r) => r.id) },
                cellar.draft,
              );
            }}
          >
            Confirm {mode === "withdraw" ? "withdrawal" : "permanent removal"}
          </button>
        </>
      )}
    </details>
  );
}
const photoTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
export function Reviews({ cellar, start }: Props): React.ReactElement {
  const { data } = cellar.workspace;
  const submissions = Map.groupBy(data.evidence, (photo) => photo.captureId);
  return (
    <div className="panel">
      <button
        onClick={() => {
          void cellar.refresh();
        }}
      >
        Refresh reviews
      </button>
      {submissions.size === 0 && <p>No retained photos yet.</p>}
      {[...submissions].map(([id, photos]) => {
        let latest = "";
        for (const photo of photos) if (photo.recordedAt > latest) latest = photo.recordedAt;
        const count = photos[0]?.bottleIds.length ?? 0;
        const current = data.readings.find((r) => r.captureId === id && r.current);
        const active = photos.filter((p) => !p.withdrawn).map((p) => p.id);
        return (
          <section className="review" key={id}>
            <h2>{count > 0 ? count + " recorded" : "No stock recorded"}</h2>
            <time dateTime={latest}>Last photo added {photoTime.format(new Date(latest))}</time>
            <p>
              {current?.lines?.join(" · ") ??
                (current?.failed === true ? "Recognition failed" : current ? "Reading…" : "Photos")}
            </p>
            {active.length > 0 && (
              <button
                onClick={() => {
                  start({
                    ...fresh(cellar.draft.location),
                    captureId: id,
                    evidenceIds: current?.evidenceIds ?? active.slice(-4),
                    readingId: current?.id,
                  });
                }}
              >
                {count > 0 ? "Identify " + count + " recorded" : "Review addition"}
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
