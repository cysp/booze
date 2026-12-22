import { Button } from "@astryxdesign/core/Button";
import { useState, type ReactElement } from "react";
import type { RackBottle, RackCheck } from "../shared/rack-check.ts";
import { markings, type Comparison, type CountDraft } from "./rack-count.ts";
import type { LocationItem } from "./inventory-model.ts";
import type { StockController } from "./useStockController.ts";

type Props = {
  readonly row: Comparison;
  readonly rack: RackCheck;
  readonly draft: CountDraft;
  readonly identified: ReadonlySet<string>;
  readonly locations: readonly LocationItem[];
  readonly stock: StockController;
};

function place(id: string | null, locations: readonly LocationItem[]): string {
  return id === null
    ? "No specific location"
    : (locations.find((l) => l.id === id)?.label ?? "Another location");
}
export function RackCorrection({
  row,
  rack,
  draft,
  locations,
  stock,
  identified,
}: Props): ReactElement | null {
  const [choice, setChoice] = useState<RackBottle | null>(null);
  const { line, elsewhere, extra, current } = row;
  if (row.state === "matched" || row.state === "unchecked") return null;
  if (row.state === "ambiguous") return <p>Review the identified bottles and count first.</p>;

  const scope = place(rack.rackId, locations);
  const possible = current.filter((b) => b.reservedFor === null && !identified.has(b.id));
  const first = possible.find((item) => item.ordinary);
  function confirm(item: RackBottle) {
    const move = item.storageLocationId !== rack.rackId;
    const description = [
      move ? "Move here" : "Mark missing",
      row.label,
      line.volumeMl + " ml",
      scope,
      markings(item),
    ].join(" · ");
    setChoice(null);
    void stock.send({
      rackId: rack.rackId,
      description,
      confirmation: move ? "Moved one bottle to " + scope + "." : "One bottle marked missing.",
      command: {
        siteId: rack.siteId,
        operationId: crypto.randomUUID(),
        filters: {},
        expectedRack: { rackId: rack.rackId, stockKey: rack.stockKey },
        lines: [{ id: item.id, stockRevision: item.stockRevision }],
        action: move
          ? { kind: "move", storageLocationId: rack.rackId }
          : { kind: "remove", reason: "missing" },
      },
    });
  }
  if (!rack.canEdit) return <p>Ask an editor to check this difference.</p>;
  if (choice) {
    const move = choice.storageLocationId !== rack.rackId;
    return (
      <div className="rack-confirm">
        <strong>
          {move
            ? `Move one from ${place(choice.storageLocationId, locations)} to ${scope}?`
            : `Mark one bottle missing from ${scope}?`}
        </strong>
        <p>{markings(choice)}</p>
        <p>
          {move
            ? "This clears its old position. Reservations stay with the bottle."
            : "This removes it from stock as missing. It won’t count as consumed."}
        </p>
        <div className="rack-actions">
          <Button
            label={move ? "Confirm move" : "Confirm missing"}
            isDisabled={stock.blocked}
            onClick={() => {
              confirm(choice);
            }}
          />
          <Button
            label="Cancel"
            variant="ghost"
            onClick={() => {
              setChoice(null);
            }}
          />
        </div>
      </div>
    );
  }
  if (elsewhere.length > 0)
    return (
      <>
        {elsewhere.map((item) => (
          <div className="rack-identity" key={item.id}>
            <p>
              {row.changedIdentities.has(item.id) ? "Changed since identified · " : null}Listed in{" "}
              {place(item.storageLocationId, locations)} · {markings(item)}
            </p>
            <Button
              label="Move here"
              variant="secondary"
              isDisabled={stock.blocked}
              onClick={() => {
                setChoice(item);
              }}
            />
          </div>
        ))}
      </>
    );
  const receipts = stock.reviewReceipt ? (
    <Button
      variant="ghost"
      label="Pause and check receipts"
      onClick={() => {
        stock.reviewReceipt?.("", {
          siteId: rack.siteId,
          rackId: rack.rackId,
          seen: [...identified],
          stockKey: rack.stockKey,
        });
      }}
    />
  ) : null;
  if (extra > 0)
    return (
      <p>
        Check other locations under Edit count. If you confirm a new bottle, pause and use Add
        bottle. {receipts}
      </p>
    );
  if (draft.unknown.length > 0)
    return <p>Check unidentified bottles before marking any missing.</p>;
  if (possible.length === 0)
    return (
      <>
        <p>These bottles are reserved or identified. Check their details in Inventory.</p>
        {receipts}
      </>
    );
  return (
    <details>
      <summary>Investigate shortage</summary>
      <p>
        Check for a move or a receiving error first. A count alone cannot identify a missing bottle.
      </p>
      {receipts}
      {first ? (
        <Button
          variant="secondary"
          label="Mark one interchangeable bottle missing"
          isDisabled={stock.blocked}
          onClick={() => {
            setChoice(first);
          }}
        />
      ) : null}
      {possible
        .filter((item) => !item.ordinary)
        .map((item) => (
          <div key={item.id} className="rack-identity">
            <p>{markings(item)}</p>
            <button
              type="button"
              disabled={stock.blocked}
              onClick={() => {
                setChoice(item);
              }}
            >
              Mark this bottle missing
            </button>
          </div>
        ))}
    </details>
  );
}
