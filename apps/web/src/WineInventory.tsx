// oxlint-disable import/max-dependencies -- Inventory cards compose wine headings, stock controls and bottle selection.
import { Badge, type BadgeVariant } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { useState, type ReactElement } from "react";
import { containsWords } from "../shared/wine-identity.ts";
import { WineHeading } from "./WineHeading.tsx";
import { bottleStatusLabel, StockActions, type StockController } from "./StockActions.tsx";
import { CellarIcon } from "./CellarIcon.tsx";
import { fetchCatalogueQuery } from "./useReadPage.ts";
import { wineInventoryPageSchema, type WineSummary } from "../shared/inventory-queries.ts";
import { BottleChoices, type InventoryContext } from "./BottleChoices.tsx";
import {
  bottleTitle,
  countLabel,
  drinkLabel,
  drinkWindow,
  storagePath,
  wineOrigin,
  type DrinkStatus,
} from "./inventory-model.ts";
import type { RepeatWine } from "./useCatalogueControllers.ts";

export type WineContext = InventoryContext & {
  readonly editableSiteIds: ReadonlySet<string>;
  readonly onRepeat: (wine: RepeatWine) => void;
  readonly onWindow: (wine: WineSummary) => void;
  readonly queue: boolean;
  readonly stock?: StockController | undefined;
};

const titleKey = (wine: WineSummary) =>
  JSON.stringify([wine.siteId, wine.wineryName, bottleTitle(wine)]);

function urgency(status: DrinkStatus): string {
  switch (status) {
    case "past-window":
      return "Past the recorded end year";
    case "drink-soon":
      return "Window ends within two years";
    case "drink-now":
      return "In its drinking window";
    case "hold":
    case "unknown":
      return drinkLabel(status);
    default: {
      const impossible: never = status;
      return impossible;
    }
  }
}

export function WineInventory({
  wines,
  context,
}: {
  readonly wines: readonly WineSummary[];
  readonly context: WineContext;
}): ReactElement {
  // Preserve server order, including across queue page boundaries.
  const groups = Map.groupBy(wines, (wine) =>
    context.queue
      ? wine.drinkStatus
      : JSON.stringify([wine.wineryId, wine.wineryId === null ? wine.siteId : null]),
  );
  const titles = Map.groupBy(wines, titleKey);
  const labels = new Map<string, number>();
  for (const [wine] of groups.values()) {
    if (wine) labels.set(wine.wineryName, (labels.get(wine.wineryName) ?? 0) + 1);
  }
  return (
    <div className="inventory-groups">
      {[...groups].map(([key, group]) => {
        const first = group[0];
        if (!first) return null;
        const producer = first.wineryName || "Unknown winery";
        const label =
          labels.get(first.wineryName) === 1
            ? producer
            : `${producer} (${first.wineryId ?? first.siteId})`;
        return (
          <section className="inventory-group" key={key}>
            <div className="group-heading">
              <h3>{context.queue ? urgency(first.drinkStatus) : label}</h3>
            </div>
            <div className="inventory-list">
              {group.map((wine) => (
                <WineCard
                  key={wine.wineVintageId}
                  wine={wine}
                  context={context}
                  ambiguous={titles.get(titleKey(wine))?.length !== 1}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function WineCard({
  wine,
  ambiguous,
  context,
}: {
  readonly ambiguous: boolean;
  readonly wine: WineSummary;
  readonly context: WineContext;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const { singleBottleId, stock, bottleCount, drinkStatus } = wine;
  const remaining = bottleCount - stock.reduce((sum, row) => sum + row.bottleCount, 0);
  const writable = context.editableSiteIds.has(wine.siteId);
  const facts = wineFacts(wine, context.queue);
  const inspect =
    singleBottleId === null ? (
      <button
        className="browse-action"
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? "Hide bottles" : "Choose a bottle"}
      </button>
    ) : (
      <Button
        label="View details"
        variant="secondary"
        onClick={() => {
          context.onOpenBottle({ id: singleBottleId });
        }}
      />
    );
  return (
    <article
      className="bottle-card"
      data-return-focus=""
      data-wine-id={wine.wineVintageId}
      data-inventory-bottle-ids={singleBottleId ?? undefined}
      tabIndex={-1}
    >
      <WineHeading wine={wine} ambiguous={ambiguous} getAuthHeaders={context.getAuthHeaders} />
      <div className="wine-window">
        {wine.status === "consumed" || wine.status === "removed" ? (
          <Badge label={bottleStatusLabel(wine.status)} variant="neutral" />
        ) : (
          <>
            <Badge label={drinkLabel(drinkStatus)} variant={badgeVariant(drinkStatus)} />
            {drinkStatus === "unknown" ? null : <span>{drinkWindow(wine)}</span>}
            {writable ? (
              <button
                className="edit-window"
                type="button"
                onClick={() => {
                  context.onWindow(wine);
                }}
              >
                {drinkStatus === "unknown" ? "Set window" : "Edit window"}
              </button>
            ) : null}
          </>
        )}
      </div>
      <StockLocations wine={wine} context={context} remaining={remaining} />
      {facts.length === 0 ? null : <p className="bottle-row-meta">{facts}</p>}
      <div className="card-actions">
        {writable && wine.status === "in_stock" && context.stock ? (
          <WineActions
            key={JSON.stringify([
              context.inventoryPath,
              bottleCount,
              stock.map((row) => row.stockKey),
            ])}
            wine={wine}
            inspect={inspect}
            stock={context.stock}
            context={context}
          />
        ) : (
          inspect
        )}
        {writable && wine.status !== "removed" ? (
          <RepeatStock wine={wine} context={context} remaining={remaining} />
        ) : null}
      </div>
      {open && singleBottleId === null ? (
        <div className="bottle-options">
          <BottleChoices context={context} wine={wine} />
        </div>
      ) : null}
    </article>
  );
}

const badgeVariants = {
  "past-window": "red",
  "drink-soon": "yellow",
  "drink-now": "green",
  hold: "teal",
  unknown: "neutral",
} satisfies Record<DrinkStatus, BadgeVariant>;

export function badgeVariant(status: DrinkStatus): BadgeVariant {
  return badgeVariants[status];
}

function RepeatStock({
  wine,
  context,
  remaining,
}: {
  readonly wine: WineSummary;
  readonly context: WineContext;
  readonly remaining: number;
}): ReactElement {
  const { stock } = wine;
  const first = stock[0];
  const mixed = stock.length > 1 || remaining > 0;
  const repeat = (row: WineSummary["stock"][number]) => {
    context.onRepeat({ ...wine, ...row });
  };
  return (
    <>
      {first !== undefined && !mixed ? (
        <Button
          label="Add more"
          variant="ghost"
          onClick={() => {
            repeat(first);
          }}
        />
      ) : null}
      {mixed ? (
        <details className="repeat-stock">
          <summary>Add more</summary>
          <p>Choose a location and size to repeat</p>
          {stock.map((row) => (
            <button
              className="browse-action"
              type="button"
              key={JSON.stringify([row.storageLocationId, row.volumeMl])}
              onClick={() => {
                repeat(row);
              }}
            >
              {storagePath({ ...wine, ...row }, context.locations, context.sites)} · {row.volumeMl}
              ml
            </button>
          ))}
          {remaining > 0 ? (
            <p>For other sizes or locations, choose a bottle and add from its details.</p>
          ) : null}
        </details>
      ) : null}
    </>
  );
}

// Keep the initial card bounded. Fetch another group page only on request,
// retaining the user's checked sources and their original membership keys.
function WineActions({
  inspect,
  wine,
  stock,
  context,
}: {
  readonly wine: WineSummary;
  readonly inspect: ReactElement;
  readonly stock: StockController;
  readonly context: WineContext;
}): ReactElement {
  const [rows, setRows] = useState(wine.stock);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const remaining = wine.bottleCount - rows.reduce((sum, row) => sum + row.bottleCount, 0);
  async function load(): Promise<void> {
    setState("loading");
    try {
      const url = new URL(context.inventoryPath, window.location.origin);
      url.searchParams.delete("pageToken");
      url.searchParams.set("wineVintageId", wine.wineVintageId);
      url.searchParams.set("stockOffset", String(rows.length));
      const response = await fetchCatalogueQuery(url, await context.getAuthHeaders());
      const next = wineInventoryPageSchema.parse(await response.json()).data[0];
      if (
        next?.wineVintageId !== wine.wineVintageId ||
        next.bottleCount !== wine.bottleCount ||
        next.stock.length === 0
      )
        throw new Error("Stock changed");
      const combined = [...rows, ...next.stock];
      if (
        new Set(combined.map((row) => JSON.stringify([row.storageLocationId, row.volumeMl])))
          .size !== combined.length ||
        combined.reduce((sum, row) => sum + row.bottleCount, 0) > wine.bottleCount
      )
        throw new Error("Stock changed");
      setRows(combined);
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <StockActions
      inspect={inspect}
      stock={stock}
      source={{ ...wine, stock: rows }}
      locations={context.locations}
      sites={context.sites}
      more={
        remaining > 0 ? (
          <div>
            {state === "failed" ? (
              <p role="alert">Could not confirm these locations. Retry or refresh the inventory.</p>
            ) : null}
            <Button
              label={state === "failed" ? "Retry locations" : "Show more locations and sizes"}
              variant="ghost"
              isDisabled={state === "loading"}
              clickAction={load}
            />
          </div>
        ) : null
      }
    />
  );
}

function StockLocations({
  wine,
  context,
  remaining,
}: {
  readonly wine: WineSummary;
  readonly context: WineContext;
  readonly remaining: number;
}): ReactElement {
  const { stock, bottleCount } = wine;
  return (
    <ul className="wine-stock">
      {stock.map((row) => (
        <li key={JSON.stringify([row.storageLocationId, row.volumeMl])}>
          <span className="stock-path">
            <CellarIcon name="pin" />
            <span>
              {storagePath(
                {
                  ...wine,
                  ...row,
                  positionHint: row.singleBottle?.positionHint ?? wine.positionHint,
                },
                context.locations,
                context.sites,
              )}
              {(row.singleBottle?.bottleNumber ?? "") ? (
                <strong className="bottle-mark">Bottle {row.singleBottle?.bottleNumber}</strong>
              ) : null}
            </span>
          </span>
          <strong>
            {bottleCount > 1 ? `${row.bottleCount} × ` : ""}
            {row.volumeMl}ml
          </strong>
          <StockStatus row={row} />
        </li>
      ))}
      {remaining > 0 ? (
        <li>{countLabel(remaining, "additional bottle")} · See bottle choices</li>
      ) : null}
    </ul>
  );
}

function wineFacts(wine: WineSummary, queue: boolean): string {
  const title = bottleTitle(wine);
  const producer = queue ? wine.wineryName : "";
  const brand = wine.brandName === wine.wineryName ? null : wine.brandName;
  const facts = [
    producer,
    brand,
    wine.grapeVarieties.join(", "),
    wineOrigin(wine),
    wine.alcoholPercent === null ? null : `${wine.alcoholPercent}%`,
  ].filter((part) => typeof part === "string" && part !== "" && !containsWords(title, part));
  return facts.join(" · ");
}

function StockStatus({ row }: { readonly row: WineSummary["stock"][number] }): ReactElement | null {
  const { ordinaryCount, reservedCount = 0, putAwayCount = 0, bottleCount } = row;
  const protectedCount =
    ordinaryCount === undefined ? 0 : bottleCount - ordinaryCount - reservedCount;
  const status = [
    reservedCount > 0 ? reservedCount + " reserved" : null,
    bottleCount > 1 && protectedCount > 0 ? protectedCount + " individually marked" : null,
    putAwayCount > 0 ? putAwayCount + " to put away" : null,
  ].filter(Boolean);
  return status.length > 0 ? <span className="stock-status">{status.join(" · ")}</span> : null;
}
