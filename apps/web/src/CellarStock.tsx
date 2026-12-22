import { wording } from "./cellar-match.ts";
import { useState } from "react";
import { z } from "zod";
import type { CellarAction } from "../shared/cellar-change.ts";
import { api, type Cellar } from "./useCellar.ts";
import { fresh, repeat, title, type Draft, type Bottle } from "./cellar-intake.ts";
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
export function Places({ cellar }: { cellar: Cellar }): React.ReactElement {
  return (
    <div className="panel">
      <Place key={cellar.workspace.revision} cellar={cellar} name="" />
      {cellar.workspace.data.locations.map((l) => (
        <Place key={l.id + l.name} cellar={cellar} {...l} />
      ))}
    </div>
  );
}

const entries = z.object({
  entries: z.array(
    z.object({
      imported: z.boolean().optional(),
      recordedAt: z.string(),
      oldName: z.string().nullable().optional(),
      newName: z.string().nullable().optional(),
      change: z.object({
        type: z.string(),
        after: z
          .object({
            status: z.string().optional(),
            reserved: z.boolean().optional(),
            locationId: z.string().nullable().optional(),
          })
          .optional(),
      }),
    }),
  ),
});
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
          {rows.map((r, i) => {
            const after = r.change.after;
            const place = cellar.workspace.data.locations.find((l) => l.id === after?.locationId);
            return (
              <li key={i}>
                {[
                  r.recordedAt.slice(0, 10),
                  r.imported === true ? "Imported" : "",
                  r.change.type,
                  r.oldName,
                  r.newName,
                  after?.status,
                  after?.reserved === true ? "reserved" : "",
                  place?.name,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
function StockActions({ cellar, b, start }: { b: Bottle } & Props) {
  const { data } = cellar.workspace;
  const [place, setPlace] = useState(b.locationId ?? "");
  const [identity, setIdentity] = useState(b.beverageId ?? "");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  function update(fields: Extract<CellarAction, { type: "bottle"; kind: "update" }>["fields"]) {
    save(cellar, { kind: "update", type: "bottle", id: b.id, fields });
  }
  return (
    <div className="detail">
      <small>Bottle {b.id}</small>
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
                    {l.name}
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
          <div className="actions">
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
                    {title(v)}
                  </option>
                ))}
              </select>
            </label>
            <button
              disabled={identity === (b.beverageId ?? "")}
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
    </div>
  );
}
export function Stock({
  cellar,
  start,
  query,
  search,
}: { query: string; search: (text: string) => void } & Props): React.ReactElement {
  const { data, revision } = cellar.workspace;
  const [past, setPast] = useState(false);
  const [expanded, expand] = useState<string>();
  const [limit, setLimit] = useState(30);
  const beverages = new Map(data.beverages.map((v) => [v.id, title(v)]));
  const locations = new Map(data.locations.map((l) => [l.id, l.name]));
  const rows = data.bottles
    .filter((b) => past || b.status === "inStock")
    .map((b) => ({
      b,
      name: beverages.get(b.beverageId ?? "") ?? "Unidentified",
      place: locations.get(b.locationId ?? "") ?? "Unplaced",
    }))
    .filter(({ b, name, place }) =>
      wording(
        [name, place, b.position, b.id, b.bottleNumber, b.reserved ? "reserved" : ""].join(" "),
      ).includes(wording(query)),
    );
  return (
    <div className="panel">
      <label>
        Search stock
        <input
          type="search"
          value={query}
          onChange={(e) => {
            search(e.target.value);
          }}
        />
      </label>
      <label className="choice">
        <input
          type="checkbox"
          checked={past}
          onChange={(e) => {
            setPast(e.target.checked);
          }}
        />
        Include past stock
      </label>
      <h2>
        {rows.length} {rows.length === 1 ? "bottle" : "bottles"}
      </h2>
      {rows.slice(0, limit).map(({ b, name, place }) => (
        <details
          key={b.id}
          name="stock"
          onToggle={(e) => {
            const open = e.currentTarget.open;
            expand((current) => (open ? b.id : current === b.id ? undefined : current));
          }}
        >
          <summary>
            <strong>{name}</strong>
            <span>
              {[
                place,
                b.position,
                b.bottleNumber ?? b.id.slice(0, 8),
                b.volumeMl === null ? "" : b.volumeMl + " mL",
                b.reserved ? "Reserved" : "",
                b.status === "inStock" ? "" : b.status,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </summary>
          {expanded === b.id && (
            <>
              {data.assessments
                .filter(
                  (a) =>
                    a.current &&
                    (a.subject.id === b.id || a.subject.id === b.beverageId) &&
                    a.drinkingWindow !== null,
                )
                .map((a) => (
                  <p key={a.id}>
                    Drinking window {a.drinkingWindow?.fromYear ?? "?"}–
                    {a.drinkingWindow?.toYear ?? "?"}
                  </p>
                ))}
              <StockActions key={revision} b={b} cellar={cellar} start={start} />
            </>
          )}
        </details>
      ))}
      {limit < rows.length && (
        <button
          onClick={() => {
            setLimit(limit + 30);
          }}
        >
          Show more bottles
        </button>
      )}
    </div>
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
          <button
            onClick={() => {
              const draft =
                cellar.draft.captureId === photo.captureId
                  ? fresh(cellar.draft.location)
                  : cellar.draft;
              void cellar.decide(
                { action: mode, photoId: id, readingIds: readings.map((r) => r.id) },
                draft,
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
