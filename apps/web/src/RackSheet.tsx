import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState, type ReactElement } from "react";
import type { RackCheck, RackBottle } from "../shared/rack-check.ts";

import type { LocationItem } from "./inventory-model.ts";
import {
  matchesGroup,
  trackedBottles,
  compare,
  markings,
  groupKey,
  identify,
  updateLine,
  type CountDraft,
  type Comparison,
} from "./rack-count.ts";
import type { StockController } from "./useStockController.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import { RackFind } from "./RackFind.tsx";
import { RackCorrection } from "./RackCorrection.tsx";

type Props = {
  readonly rack: RackCheck;
  readonly draft: CountDraft;
  readonly review: boolean;
  readonly saved: boolean;
  readonly locations: readonly LocationItem[];
  readonly stock: StockController;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly onFound: (item: RackBottle) => void;
  readonly onEdit: (draft: CountDraft) => void;
  readonly onReview: () => void;
  readonly onCount: () => void;
  readonly onRefresh: () => void;
  readonly onPause: () => void;
};

function differences(row: Comparison): string {
  const { extra, missing, elsewhere } = row;
  if (row.state === "unchecked") return "Not counted";
  if (row.state === "ambiguous") return "Check identified bottles";
  return (
    [
      missing > 0 ? `${missing} missing` : null,
      extra > 0 ? `${extra} extra` : null,
      elsewhere.length > 0 ? `${elsewhere.length} misplaced` : null,
    ]
      .filter(Boolean)
      .join(" · ") || "Matches"
  );
}

export function RackSheet(props: Props): ReactElement {
  const {
    draft,
    rack,
    review,
    onEdit,
    onPause,
    onReview,
    onRefresh,
    onCount,
    locations,
    getAuthHeaders,
  } = props;
  const [filter, setFilter] = useState("");
  const rows = compare(draft, rack);
  const identified = trackedBottles(draft);
  const byId = new Map(rack.bottles.map((item) => [item.id, item]));
  const titles = Map.groupBy(rows, title);
  const counted = rows.filter((row) => row.line.observed !== null).length;
  const bottles = rows.reduce((sum, row) => sum + (row.line.observed ?? 0), 0);
  const unknown = draft.unknown.reduce((sum, item) => sum + item.quantity, 0);
  const exceptions = rows.filter((row) => row.state !== "matched" || row.changed);
  const matches = rows.filter((row) => row.state === "matched").length;

  const display = review ? exceptions : rows.filter((row) => matchesGroup(title(row), filter));
  return (
    <>
      <div className="rack-summary">
        <strong>{review ? "Review count" : `${counted} of ${rows.length} counted`}</strong>
        <span>
          {bottles} seen · {rows.reduce((n, row) => n + row.current.length, 0)} listed
        </span>
        {unknown > 0 ? <span>Plus {unknown} unidentified</span> : null}
        {review ? (
          <span>
            {matches} matched · {rows.length - counted} unchecked
          </span>
        ) : null}
      </div>
      <div className="rack-actions">
        {review ? (
          <>
            <Button label="Edit count" variant="secondary" onClick={onCount} />
            <Button label="Recheck" variant="secondary" onClick={onRefresh} />
          </>
        ) : (
          <Button label="Review count" onClick={onReview} />
        )}
        <Button label="Pause" variant="ghost" onClick={onPause} />
      </div>
      {review ? (
        <p className="field-hint">
          Since {new Date(draft.started).toLocaleString()}. Counts include identified bottles. Only
          confirmed corrections change stock.
        </p>
      ) : (
        <>
          <p className="field-hint">
            Enter what you see. Leave unchecked groups blank. Use 0 when none are here.{" "}
            {props.saved ? "Saved in this tab." : null}
          </p>
          {rows.length > 5 ? (
            <TextInput label="Find a group" value={filter} onChange={setFilter} />
          ) : null}
        </>
      )}
      {display.length === 0 ? (
        <p>
          {review
            ? unknown === 0
              ? "No differences to review."
              : "Check unidentified bottles below."
            : rows.length === 0
              ? "No stock listed directly here."
              : "No groups match your search."}
        </p>
      ) : null}
      {display.map((row) => (
        <Group
          key={groupKey(row.line)}
          {...props}
          row={row}
          identified={identified}
          byId={byId}
          duplicate={(titles.get(title(row))?.length ?? 0) > 1}
        />
      ))}
      {draft.unknown.map((item, index) => (
        <div key={index} className="rack-row">
          <strong>
            {item.quantity} unidentified · {item.label}
          </strong>
          {review ? null : (
            <Button
              label="Remove observation"
              variant="ghost"
              onClick={() => {
                onEdit({ ...draft, unknown: draft.unknown.filter((_, i) => i !== index) });
              }}
            />
          )}
        </div>
      ))}
      {review ? null : (
        <RackFind
          identified={identified}
          onFound={props.onFound}
          draft={draft}
          locations={locations}
          getAuthHeaders={getAuthHeaders}
          onEdit={onEdit}
        />
      )}
      {display.length > 2 ? (
        <Button
          variant="secondary"
          label={review ? "Back to counting" : "Review all groups"}
          onClick={review ? onCount : onReview}
        />
      ) : null}
    </>
  );
}

function title(row: Comparison) {
  return row.label + " · " + row.line.volumeMl + " ml";
}
function Group(
  props: Props & {
    readonly identified: ReadonlySet<string>;
    readonly byId: ReadonlyMap<string, RackBottle>;
    readonly row: Comparison;
    readonly duplicate: boolean;
  },
): ReactElement {
  const { row, review, draft, rack, onEdit, duplicate } = props;
  const { line, current, arrived, left, revised, changed, label } = row;
  const total = current.length;
  const [expanded, setExpanded] = useState(false);
  function count(value: number | null) {
    onEdit(updateLine(draft, { ...line, observed: value }));
  }
  function unsee(id: string) {
    onEdit(updateLine(draft, { ...line, seen: line.seen.filter((seen) => seen.id !== id) }));
  }
  return (
    <section aria-label={title(row)} className="rack-row">
      <h3>{label}</h3>
      <p>
        {line.volumeMl} ml · {total} listed
        {duplicate ? (
          <span>
            {" "}
            · Record <bdi>{line.wineVintageId}</bdi>
          </span>
        ) : null}
      </p>
      {changed ? (
        <p className="rack-change">
          Started with {line.opening.length} ·{" "}
          {[
            arrived > 0 ? `${arrived} arrived` : null,
            left.length > 0 ? `${left.length} left` : null,
            revised > 0 ? `${revised} updated` : null,
            label === line.label ? null : "Previously " + line.label,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {review ? (
        <p className="rack-result">
          <strong>{differences(row)}</strong>
          {line.observed === null ? null : ` · ${line.observed} seen`}
        </p>
      ) : (
        <>
          <div className="rack-input">
            <label>
              Seen{" "}
              <input
                type="text"
                inputMode="numeric"
                value={line.observed ?? ""}
                placeholder="—"
                onChange={(e) => {
                  const value = e.currentTarget.value;
                  if (/^\d{0,9}$/u.test(value)) count(value === "" ? null : Number(value));
                }}
              />
            </label>
            <Button
              variant="secondary"
              label={total === 0 ? "None here" : `Saw all ${total}`}
              onClick={() => {
                count(total);
              }}
            />
          </div>
          {line.observed === null ? null : <p className="rack-result">{differences(row)}</p>}
        </>
      )}
      {line.seen.map(({ id }) => {
        const item = props.byId.get(id);
        if (
          review &&
          rack.canEdit &&
          row.state === "different" &&
          row.elsewhere.some((b) => b.id === id)
        )
          return null;
        return (
          <div key={id} className="rack-identity">
            <p>
              {row.changedIdentities.has(id) ? "Changed since identified · " : null}
              {row.unresolved.includes(id)
                ? "Unavailable or reassigned"
                : item?.storageLocationId === rack.rackId
                  ? "Identified here"
                  : item?.storageLocationId === null
                    ? "No specific location"
                    : "Listed in " +
                      (props.locations.find((l) => l.id === item?.storageLocationId)?.label ??
                        "another location")}{" "}
              · {item ? markings(item) : id}
            </p>
            {review ? null : (
              <button
                type="button"
                onClick={() => {
                  unsee(id);
                }}
              >
                Unlink from count
              </button>
            )}
          </div>
        );
      })}
      {review ? (
        <RackCorrection {...props} />
      ) : current.length > 0 ? (
        <details
          onToggle={(e) => {
            setExpanded(e.currentTarget.open);
          }}
        >
          <summary>Identify a bottle · {current.length}</summary>
          <p className="field-hint">
            Included in Seen. Identifying a bottle sets a minimum count. Unlinking keeps the count.
          </p>
          {expanded &&
            current.map((item) => (
              <div className="rack-identity" key={item.id}>
                <p>{markings(item)}</p>
                <button
                  type="button"
                  disabled={props.identified.has(item.id)}
                  onClick={() => {
                    onEdit(identify(draft, item));
                  }}
                >
                  Seen here
                </button>
              </div>
            ))}
        </details>
      ) : null}
    </section>
  );
}
