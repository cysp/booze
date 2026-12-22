import { Button } from "@astryxdesign/core/Button";
import { useRef, useState, type ReactElement } from "react";
import {
  bottleHistoryPageSchema,
  type BottleHistoryPage,
  type BottleChange,
  type Placement,
} from "../shared/bottle-history.ts";
import { countLabel, type LocationItem } from "./inventory-model.ts";
import { bottleStatusLabel, type StockController } from "./StockActions.tsx";
import { ReadPageStatus } from "./ReadPageStatus.tsx";
import { useReadPage, type AuthHeadersProvider } from "./useReadPage.ts";
// oxlint-disable-next-line import/no-unassigned-import -- Loaded with the bottle editor.
import "./BottleHistory.css";

type Props = {
  readonly stock?: StockController | undefined;
  readonly siteId: string;
  readonly bottleId: string;
  readonly locations: readonly LocationItem[];
  readonly getAuthHeaders: AuthHeadersProvider;
};

const calendar = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeZone: "UTC" });
const timestamp = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short" });
function dates(value: string | null, recordedAt: string): ReactElement {
  // Calendar dates have no timezone. SQLite CURRENT_TIMESTAMP is UTC.
  const date = value === null ? null : new Date(value + "T00:00:00Z");
  const time = new Date(recordedAt.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/u, "$1T$2Z"));
  return (
    <p className="field-hint">
      {date === null
        ? "Event date unknown"
        : Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
          ? value
          : calendar.format(date)}
      {" · Entered "}
      {Number.isNaN(time.getTime()) ? recordedAt : timestamp.format(time)}
    </p>
  );
}

function placement(
  row: Placement | BottleChange["before"],
  locations: readonly LocationItem[],
): string {
  if (row.needsPutAway) return "To put away";
  if (row.storageLocationId === null) return "No location";
  const name =
    locations.find((location) => location.id === row.storageLocationId)?.label ??
    "Unknown location";
  return [name, row.positionHint].filter(Boolean).join(" · ");
}

function Acquisition({
  row,
  locations,
}: {
  readonly row: BottleHistoryPage["acquisition"];
  readonly locations: readonly LocationItem[];
}): ReactElement {
  const { initial } = row;
  const reserved = initial?.reservedFor ?? null;
  return (
    <div className="history-origin">
      <strong>{row.delivery ? "Received in a delivery" : "Acquisition"}</strong>
      {dates(row.acquiredAt, row.recordedAt)}
      {row.supplier === null ? null : <p>{row.supplier}</p>}
      {initial ? (
        <p>
          {initial.split
            ? `Split allocation · ${initial.groupSize} of ${countLabel(initial.quantity, "bottle")} · `
            : ""}
          {placement(initial, locations)}
        </p>
      ) : (
        <p>Initial location unknown</p>
      )}
      {reserved === null ? null : <p>Reserved · {reserved}</p>}
    </div>
  );
}

function statusChange(change: BottleChange): string {
  const { before, after, reversal } = change;
  if (reversal)
    return before.status === "consumed"
      ? "Consumption undone"
      : `Removal undone · ${bottleStatusLabel(before.status ?? "removed")}`;
  if (after.status === "in_stock") return "Restored to inventory";
  return after.status === "consumed"
    ? "Consumed"
    : `Removed · ${bottleStatusLabel(after.status ?? "removed")}`;
}

function describe(change: BottleChange, locations: readonly LocationItem[]): string[] {
  const { before, after, reversal, selection, reassignment } = change;
  const lines: string[] = [];
  if (reassignment) {
    lines.push(
      "Wine reassigned",
      `${reassignment.from ?? "Previous wine"} → ${reassignment.to ?? "New wine"}`,
    );
  }
  if (before.status !== after.status) lines.push(statusChange(change));
  if (selection === "location") lines.push("Storage location deleted", "Placement cleared");
  else if (
    before.storageLocationId === undefined ||
    before.storageLocationId !== after.storageLocationId ||
    before.positionHint !== after.positionHint ||
    (before.status === after.status && before.needsPutAway !== after.needsPutAway)
  ) {
    const move = selection === "rack" ? "Rack move" : "Move";
    lines.push(
      reversal ? move + " undone" : selection === "rack" ? "Moved with rack" : "Moved",
      placement(before, locations) + " → " + placement(after, locations),
    );
  }
  if (before.reservedFor !== after.reservedFor) {
    const released = after.reservedFor === null;
    const label = reversal
      ? released
        ? "Reservation undone"
        : "Reservation restored"
      : released
        ? "Reservation released"
        : "Reserved";
    lines.push([label, after.reservedFor ?? before.reservedFor].filter(Boolean).join(" · "));
  }
  return lines;
}

export function BottleHistory(props: Props): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="capture-disclosure bottle-history"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>Bottle history</summary>
      {open ? <HistoryList {...props} /> : null}
    </details>
  );
}

function HistoryList({ stock, siteId, bottleId, locations, getAuthHeaders }: Props): ReactElement {
  const list = useRef<HTMLOListElement>(null);
  const params = new URLSearchParams({ siteId, bottleId, limit: "10" });
  const read = useReadPage({
    active: true,
    getAuthHeaders,
    path: "/api/bottles/history?" + params.toString(),
    requireStablePages: true,
    schema: bottleHistoryPageSchema,
  });
  const { page } = read;
  if (!page)
    return read.error === null ? (
      <p role="status">Loading bottle history…</p>
    ) : (
      <div>
        <p role="status">
          {read.pageChanged
            ? "History changed. Reload to see the latest entries."
            : "Bottle history unavailable."}
        </p>
        <Button
          label="Retry history"
          isDisabled={read.isRefreshing}
          clickAction={async () => {
            try {
              await read.refresh();
            } catch {
              /* The read retains the error. */
            }
          }}
        />
      </div>
    );
  const siteLocations = locations.filter((row) => row.siteId === siteId);
  return (
    <>
      <Acquisition row={page.acquisition} locations={siteLocations} />
      {stock?.reviewReceipt ? (
        <Button
          variant="secondary"
          label="Review receipt and corrections"
          onClick={() => {
            stock.reviewReceipt?.(bottleId);
          }}
        />
      ) : null}
      {page.totalCount === 0 ? (
        <p>No later changes recorded.</p>
      ) : (
        <>
          <p className="field-hint">Latest entries first. Names reflect the current catalogue.</p>
          <ol ref={list}>
            {page.data.map((change) => {
              const [title, ...details] = describe(change, siteLocations);
              return (
                <li key={change.id} tabIndex={-1}>
                  <strong>{title}</strong>
                  {dates(change.occurredOn, change.recordedAt)}
                  {details.map((line, index) => (
                    <p key={index}>{line}</p>
                  ))}
                  {change.selection === "quantity" ? (
                    <p className="field-hint">Selected by quantity</p>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {page.totalCount > 10 ? (
            <ReadPageStatus
              itemLabel="changes"
              visibleCount={page.data.length}
              totalCount={page.totalCount}
              hasMore={page.nextPageToken !== null}
              isLoading={read.isRefreshing}
              onLoadMore={read.loadMore}
              getRevealFocusTarget={(index) => list.current?.querySelectorAll("li")[index] ?? null}
            />
          ) : null}
        </>
      )}
    </>
  );
}
