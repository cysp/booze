import { Badge, type BadgeVariant } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { useState, type ReactElement } from "react";
import { CellarIcon } from "./CellarIcon.tsx";
import type { WineSummary } from "../shared/inventory-queries.ts";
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
  readonly queue: boolean;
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
  const producer = context.queue ? wine.wineryName : "";
  const brand = wine.brandName === wine.wineryName ? null : wine.brandName;
  const facts = [
    producer,
    brand,
    wine.grapeVarieties.join(", "),
    wineOrigin(wine),
    wine.alcoholPercent === null ? null : `${wine.alcoholPercent}%`,
  ].filter(Boolean);
  return (
    <article
      className="bottle-card"
      data-return-focus=""
      data-wine-id={wine.wineVintageId}
      data-inventory-bottle-ids={singleBottleId ?? undefined}
      tabIndex={-1}
    >
      <div className="wine-heading">
        <h4>{bottleTitle(wine)}</h4>
        <strong>{countLabel(bottleCount, "bottle")}</strong>
      </div>
      {ambiguous ? (
        <p className="field-hint">
          Record ID <bdi>{wine.wineVintageId}</bdi>
        </p>
      ) : null}
      <div className="wine-window">
        {wine.status === "consumed" ? (
          <Badge label="Consumed" variant="neutral" />
        ) : (
          <>
            <Badge
              label={drinkStatus === "unknown" ? "No window" : drinkLabel(drinkStatus)}
              variant={badgeVariant(drinkStatus)}
            />
            {drinkStatus === "unknown" ? null : <span>{drinkWindow(wine)}</span>}
          </>
        )}
      </div>
      <ul className="wine-stock">
        {stock.map((row) => (
          <li key={JSON.stringify([row.storageLocationId, row.volumeMl])}>
            <span className="stock-path">
              <CellarIcon name="pin" />
              <span>{storagePath({ ...wine, ...row }, context.locations, context.sites)}</span>
            </span>
            <strong>
              {bottleCount > 1 ? `${row.bottleCount} × ` : ""}
              {row.volumeMl}ml
            </strong>
          </li>
        ))}
        {remaining > 0 ? (
          <li>{countLabel(remaining, "additional bottle")} · See bottle choices</li>
        ) : null}
      </ul>
      {facts.length === 0 ? null : <p className="bottle-row-meta">{facts.join(" · ")}</p>}
      <div className="card-actions">
        {singleBottleId === null ? (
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
        )}
        {writable ? <RepeatStock wine={wine} context={context} remaining={remaining} /> : null}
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
