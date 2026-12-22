import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { useRef, useState, type ReactElement } from "react";
import {
  counts,
  eligible,
  receiptPage,
  type ReceiptReview,
  type ReceiptMember,
  type ReceiptRack,
  type Correction,
} from "../shared/receiving.ts";
import { countLabel, siteLabel, type LocationItem, type SiteItem } from "./inventory-model.ts";
import { bottleStatusLabel } from "./StockActions.tsx";
import { useReadPage, type AuthHeadersProvider } from "./useReadPage.ts";
import type { StockController } from "./useStockController.ts";
import { ReadPageStatus } from "./ReadPageStatus.tsx";
// oxlint-disable-next-line import/no-unassigned-import -- Only loaded for receipt review.
import "./Receipts.css";

type Props = {
  readonly bottleId: string;
  readonly rack?: ReceiptRack | undefined;
  readonly sites: readonly SiteItem[];
  readonly locations: readonly LocationItem[];
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly stock: StockController;
  readonly onClose: () => void;
};
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
function when(value: string) {
  const date = new Date(value.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/u, "$1T$2Z"));
  return Number.isNaN(date.getTime()) ? value : timestamp.format(date);
}
function source(row: ReceiptReview, sites: readonly SiteItem[]) {
  const site = sites.find((s) => s.id === row.siteId);
  return [
    sites.length > 1 && site ? siteLabel(site, sites) : null,
    row.supplier,
    row.captureId === null ? "Manual" : "From photos",
    when(row.recordedAt),
    "Ref " + row.id.slice(-8),
  ]
    .filter(Boolean)
    .join(" · ");
}
export function Receipts(props: Props): ReactElement {
  const { bottleId, sites, getAuthHeaders, onClose } = props;
  const [selected, setSelected] = useState(bottleId);
  const ref = useRef<HTMLDivElement>(null);
  const read = useReadPage({
    active: true,
    path:
      "/api/receipts?" +
      new URLSearchParams({
        ...(selected ? { bottleId: selected, limit: "1" } : { limit: "15" }),
        ...(props.rack ? { siteId: props.rack.siteId } : {}),
      }).toString(),
    schema: receiptPage,
    getAuthHeaders,
    requireStablePages: true,
  });
  const { page } = read;
  function close(open: boolean) {
    if (!open) onClose();
  }
  const title = selected ? "Review receipt" : "Receipts";
  const row = page?.data[0];
  return (
    <Dialog
      isOpen
      aria-label={title}
      width="min(560px, calc(100vw - 24px))"
      maxHeight="calc(100dvh - 24px)"
      onOpenChange={close}
    >
      <DialogHeader title={title} onOpenChange={close} />
      <div className="receipts" key={selected}>
        {typeof read.error === "string" ? (
          <>
            <p role="alert">Receipts unavailable. Check your connection and access.</p>
            <Button
              label="Retry"
              clickAction={async () => {
                await read.refresh();
              }}
            />
          </>
        ) : page === null ? (
          <p role="status">Checking receipts…</p>
        ) : row === undefined ? (
          <p>
            {selected
              ? "No complete receipt for this bottle. Check the original addition before adjusting stock."
              : "No complete receipts yet."}
          </p>
        ) : selected ? (
          <Review {...props} key={row.revision} row={row} />
        ) : (
          <>
            <p className="field-hint">
              Choose an addition to check the quantity received. Only complete receipts are listed.
            </p>
            <div ref={ref}>
              {page.data.map((r) => (
                <button
                  type="button"
                  className="receipt-link"
                  key={r.id}
                  onClick={() => {
                    setSelected(r.id);
                  }}
                >
                  <strong>{r.wine}</strong>
                  <span className="field-hint">{source(r, sites)}</span>
                  <span>
                    {counts(r).received} received · {counts(r).inStock} in stock
                    {r.corrections.length > 0 ? " · Corrected" : ""}
                  </span>
                </button>
              ))}
            </div>
            <ReadPageStatus
              itemLabel="receipts"
              visibleCount={page.data.length}
              totalCount={page.totalCount}
              hasMore={page.nextPageToken !== null}
              isLoading={read.isRefreshing}
              onLoadMore={read.loadMore}
              getRevealFocusTarget={(i) => ref.current?.querySelectorAll("button")[i] ?? null}
            />
          </>
        )}
        {selected ? (
          <Button
            label="All receipts"
            variant="ghost"
            onClick={() => {
              setSelected("");
            }}
          />
        ) : null}
      </div>
    </Dialog>
  );
}

function destination(b: ReceiptMember, locations: readonly LocationItem[]) {
  if (b.needsPutAway) return "To put away";
  if (b.storageLocationId === null) return "No location";
  return locations.find((l) => l.id === b.storageLocationId)?.label ?? "Unknown location";
}
function description(b: ReceiptMember, locations: readonly LocationItem[]) {
  return [
    b.volumeMl + " ml",
    destination(b, locations),
    b.positionHint,
    b.reservedFor !== null && "Reserved · " + b.reservedFor,
    b.bottleNumber !== null && "#" + b.bottleNumber,
    b.lotCode,
    b.barcode,
    b.notes,
  ]
    .filter(Boolean)
    .join(" · ");
}

// Only propose untouched, interchangeable records in a single group. Exact
// selections are still shown before confirmation, in original receipt order.
function suggestion(row: ReceiptReview, n: number) {
  const ordinary = row.members.filter(
    (b) =>
      eligible(b, row, "void") &&
      b.reservedFor === null &&
      b.notes === null &&
      b.positionHint === null &&
      b.bottleNumber === null &&
      b.stockRevision === 0,
  );
  const groups = new Set(
    ordinary.map((b) =>
      JSON.stringify([b.storageLocationId, b.needsPutAway, b.volumeMl, b.lotCode, b.barcode]),
    ),
  );
  return groups.size === 1 && ordinary.length >= n ? ordinary.slice(-n).map((b) => b.id) : [];
}
function Review({
  row,
  rack,
  bottleId,
  sites,
  locations,
  stock,
  onClose,
}: Props & { readonly row: ReceiptReview }): ReactElement {
  const { received, inStock } = counts(row);
  const allowed = sites.some((s) => s.id === row.siteId && s.role !== "viewer");
  const options = locations.filter((l) => l.siteId === row.siteId);
  const summary = (
    <>
      <h3>{row.wine}</h3>
      <p className="field-hint">
        {source(row, sites)}
        {row.acquiredAt === null ? "" : " · Acquired " + row.acquiredAt}
      </p>
      <dl className="receipt-counts">
        {[
          ["Original", row.original],
          ["Received", received],
          ["In stock", inStock],
        ].map(([title, count]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      <details className="receipt-ids">
        <summary>Receipt and bottle IDs</summary>
        <p>
          Receipt · <bdi>{row.id}</bdi>
        </p>
        {row.captureId === null ? null : (
          <p>
            Original capture · <bdi>{row.captureId}</bdi>
          </p>
        )}
        <ol>
          {row.members.map((member) => (
            <li key={member.id}>
              {bottleId === member.id ? <strong>Opened here · </strong> : null}
              <bdi>{member.id}</bdi>
              {rack?.seen.includes(member.id) === true ? " · Seen" : ""}
            </li>
          ))}
        </ol>
      </details>
    </>
  );
  return (
    <>
      {summary}
      {row.corrections.length > 0 ? (
        <details>
          <summary>{countLabel(row.corrections.length, "correction")}</summary>
          {row.corrections.map((c, i) => (
            <div key={i} className="receipt-item">
              <span>
                {c.previous} → {c.received} ·{" "}
                {c.reason === "duplicate"
                  ? "Duplicate"
                  : c.reason === "mistake"
                    ? "Reinstated"
                    : "Count corrected"}
                <span className="field-hint">
                  {when(c.recordedAt)} · Records{" "}
                  {row.members
                    .flatMap((b, index) => (c.ids.includes(b.id) ? [index + 1] : []))
                    .join(", ")}
                </span>
              </span>
            </div>
          ))}
        </details>
      ) : null}

      {allowed ? (
        stock.blocked ? (
          <p>Finish the pending stock change first.</p>
        ) : (
          <CorrectionForm rack={rack} row={row} options={options} stock={stock} onClose={onClose} />
        )
      ) : (
        <p>Ask an editor to correct a receiving error.</p>
      )}
      {(!allowed || stock.blocked) && (
        <details>
          <summary>Bottles on this receipt</summary>
          <Members row={row} options={options} />
        </details>
      )}
    </>
  );
}
type ReviewProps = { readonly row: ReceiptReview; readonly options: readonly LocationItem[] };
function Members({
  row,
  options,
  choice,
}: ReviewProps & {
  readonly choice?: {
    ids: string[];
    available: ReceiptMember[];
    setSelection: (ids: string[]) => void;
  };
}): ReactElement {
  const ids = choice?.ids ?? [];
  return (
    <div>
      {row.members.map((b, index) => {
        const editable = choice !== undefined && choice.available.includes(b);
        const checked = ids.includes(b.id);
        const label = (
          <span>
            <strong>
              {index + 1} · {b.status === "voided" ? "Voided" : bottleStatusLabel(b.status)}
              {b.wineVintageId === row.wineVintageId ? "" : " · Reassigned"}
              {index >= row.original ? " · Added later" : ""}
            </strong>
            <span className="field-hint">
              {description(b, options)} · ID {b.id.slice(-8)}
            </span>
          </span>
        );
        return editable ? (
          <label key={b.id} className="receipt-item">
            <input
              type="checkbox"
              checked={checked}
              onChange={() => {
                choice.setSelection(checked ? ids.filter((id) => id !== b.id) : [...ids, b.id]);
              }}
            />
            {label}
          </label>
        ) : (
          <div className="receipt-item" key={b.id}>
            {label}
          </div>
        );
      })}
    </div>
  );
}
function correctionChoice(
  row: ReceiptReview,
  value: string,
  selection: string[] | undefined,
  volume: string,
  place: string,
  rack?: ReceiptRack,
) {
  const { received } = counts(row);
  const target = Number(value);
  const delta = target - received;
  const n = Math.abs(delta);
  const valid = /^\d{1,2}$/u.test(value) && target <= 24;
  const kind = delta < 0 ? "void" : received < row.members.length ? "restore" : "add";
  const suggested =
    kind === "void" && valid && n > 0 && rack === undefined ? suggestion(row, n) : [];
  const ids = selection ?? suggested;
  const available =
    kind === "add"
      ? []
      : row.members.filter((b) => eligible(b, row, kind) && rack?.seen.includes(b.id) !== true);
  const change: Correction["change"] =
    kind === "add"
      ? { kind, volumeMl: Number(volume), storageLocationId: place || null }
      : { kind, ids };
  const possible =
    kind === "add"
      ? /^\d{1,5}$/u.test(volume) && Number(volume) > 0 && Number(volume) <= 30000
      : ids.length === n;
  const action = kind === "void" ? "Void" : kind === "restore" ? "Reinstate" : "Add";

  return { delta, target, n, valid, kind, ids, available, possible, action, change };
}
function CorrectionForm({
  row,
  rack,
  options,
  stock,
  onClose,
}: ReviewProps & Pick<Props, "stock" | "onClose" | "rack">): ReactElement {
  const { received, inStock } = counts(row);
  const [value, setValue] = useState(String(received));
  const [selection, setSelection] = useState<string[]>();
  const [volume, setVolume] = useState(String(row.members[0]?.volumeMl ?? 750));
  const [place, setPlace] = useState("");
  const [duplicate, setDuplicate] = useState(false);
  const { delta, target, n, valid, kind, ids, available, possible, action, change } =
    correctionChoice(row, value, selection, volume, place, rack);
  function submit() {
    if (!valid || !possible || !delta || stock.blocked) return;
    onClose();
    void stock.send({
      description: row.wine + " · " + received + " to " + target + " received",
      command: {
        operationId: crypto.randomUUID(),
        rack,
        receiptId: row.id,
        siteId: row.siteId,
        revision: row.revision,
        received: target,
        reason: target === 0 && duplicate ? "duplicate" : kind === "restore" ? "mistake" : "count",
        change,
      },
    });
  }

  const inspect = (
    <details>
      <summary>Bottles on this receipt</summary>
      <Members row={row} options={options} />
    </details>
  );
  function fields() {
    if (!valid) return <p role="alert">Enter a whole number from 0 to 24.</p>;
    if (delta === 0) return inspect;
    if (kind === "add")
      return (
        <>
          <label className="receipt-field">
            Size in ml
            <input
              inputMode="numeric"
              value={volume}
              onChange={(e) => {
                setVolume(e.target.value);
              }}
            />
          </label>
          {possible ? null : <p role="alert">Enter a size from 1 to 30,000 ml.</p>}
          <label>
            Location
            <select
              value={place}
              onChange={(e) => {
                setPlace(e.target.value);
              }}
            >
              <option value="">No specific location</option>
              {options.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <p>
            New bottles keep the original wine, supplier and acquisition date. Markings,
            reservations and photo links stay with the original records.
          </p>

          {inspect}
        </>
      );
    if (n > available.length)
      return (
        <>
          <p role="alert">
            {kind === "restore"
              ? "Reinstate the voided records before adding more bottles."
              : "Only in-stock bottles still assigned to this wine can be voided."}
          </p>

          {inspect}
        </>
      );
    const members = (
      <Members row={row} options={options} choice={{ ids, available, setSelection }} />
    );
    const proposed = available.filter((b) => ids.includes(b.id));
    return (
      <>
        {target === 0 ? (
          <label className="receipt-item">
            <input
              type="checkbox"
              checked={duplicate}
              onChange={(e) => {
                setDuplicate(e.target.checked);
              }}
            />
            This was a duplicate addition
          </label>
        ) : null}

        <p>
          <strong>
            {action} {countLabel(n, "record")} · {ids.length} selected
          </strong>
        </p>
        {possible && selection === undefined && proposed[0] ? (
          <p>
            {description(proposed[0], options)} · Records{" "}
            {row.members.flatMap((b, i) => (ids.includes(b.id) ? [i + 1] : [])).join(", ")}
          </p>
        ) : null}
        <details key={value} open={selection !== undefined || !possible}>
          <summary>{possible ? "Review selected records" : "Select the exact records"}</summary>
          {members}
        </details>
      </>
    );
  }
  return (
    <>
      <label className="receipt-field">
        How many did you receive?
        <input
          inputMode="numeric"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setSelection(undefined);
            setDuplicate(false);
          }}
        />
      </label>
      <p className="field-hint">
        Include bottles already drunk or removed. Enter zero to reverse the addition.
      </p>

      {rack ? (
        <p>
          Count paused. Identified bottles are protected. Resume the rack to recheck your
          observations.
        </p>
      ) : null}
      {fields()}
      {valid && delta !== 0 && possible ? (
        <div className="receipt-confirm">
          <p aria-live="polite">
            <strong>
              {target} received · {inStock + delta} in stock
            </strong>
          </p>
          <p>
            {kind === "void"
              ? "Only void records entered in error. History stays intact. Nothing will count as lost or drunk."
              : kind === "restore"
                ? "The selected records return to stock with their listed details."
                : "This adds stock to the original receipt."}
          </p>
          <Button
            variant="primary"
            label={action + " " + countLabel(n, "record")}
            onClick={submit}
          />
        </div>
      ) : null}
    </>
  );
}
