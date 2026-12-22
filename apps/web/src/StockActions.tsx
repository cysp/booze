import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useId, useState, type ReactElement } from "react";
import type { WineSummary } from "../shared/inventory-queries.ts";
import { stockActionSchema, type StockAction, type StockLine } from "../shared/stock-actions.ts";
import { bottleLocationOptions, resolveBottleLocation } from "./bottle-location.ts";
import {
  bottleTitle,
  countLabel,
  storagePath,
  storageLocationLabel,
  type InventoryItem,
  type LocationItem,
  type SiteItem,
} from "./inventory-model.ts";
import type { StockController } from "./useStockController.ts";

export type { StockController };
export function physicalStockStatus(
  item: Pick<InventoryItem, "reservedFor" | "needsPutAway">,
): string {
  return [
    (item.reservedFor ?? "") === ""
      ? null
      : item.reservedFor === "Reserved"
        ? "Reserved"
        : `Reserved for ${item.reservedFor}`,
    item.needsPutAway === true ? "To put away" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

type StockProps = {
  readonly source: WineSummary | InventoryItem;
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly stock: StockController;
  readonly onClose?: () => void;
  readonly inspect?: ReactElement;
  readonly more?: ReactElement | null;
};

type Group = WineSummary["stock"][number] & {
  readonly stockKey: string;
  readonly ordinaryCount: number;
  readonly reservedCount: number;
};
type Kind = StockAction["kind"];
type Choice = { readonly quantity: string; readonly all: boolean };
const labels = {
  move: "Move",
  reserve: "Reserve",
  release: "Release",
  drink: "Drink",
  remove: "Remove",
  count: "Report discrepancy",
} satisfies Record<Kind, string>;
export const reasons = [
  { value: "given_away", label: "Given away" },
  { value: "broken", label: "Broken or discarded" },
  { value: "sold", label: "Sold or returned" },
  { value: "missing", label: "Missing" },
] as const;

export function bottleStatusLabel(status: string): string {
  if (status === "in_stock") return "In stock";
  if (status === "consumed") return "Consumed";
  if (status === "removed") return "Removed";
  return reasons.find((reason) => reason.value === status)?.label ?? status;
}

function groupLine(wineVintageId: string, group: Group, kind: Kind, choice: Choice): StockLine {
  const { storageLocationId, volumeMl, stockKey } = group;
  const pick =
    kind === "release" ? "reserved" : kind === "count" || choice.all ? "all" : "ordinary";
  return {
    wineVintageId,
    storageLocationId,
    volumeMl,
    stockKey,
    pick,
    quantity:
      pick === "reserved"
        ? group.reservedCount
        : pick === "all"
          ? group.bottleCount
          : wholeNumber(choice.quantity),
  };
}

function wholeNumber(text: string): number {
  const digits = text.trim().normalize("NFKC");
  return /^\d+$/u.test(digits) ? Number(digits) : Number.NaN;
}

function availableActions(source: StockProps["source"], groups: readonly Group[]): Kind[] {
  const reserved =
    "stock" in source
      ? groups.some((row) => row.reservedCount > 0)
      : (source.reservedFor ?? "") !== "";
  const canReserve =
    "stock" in source
      ? groups.some((row) => row.ordinaryCount > 0 || row.reservedCount === 0)
      : !reserved;
  const actions: Kind[] = ["move"];
  if (canReserve) actions.push("reserve");
  if (reserved) actions.push("release");
  if ("stock" in source && canReserve) actions.push("drink");
  if (canReserve || !("stock" in source)) actions.push("remove");
  if ("stock" in source) actions.push("count");
  return actions;
}

export function StockActions(props: StockProps): ReactElement | null {
  const { source, locations, sites, stock } = props;
  const [selected, setSelected] = useState<Kind | null>(null);
  const groups =
    "stock" in source
      ? source.stock.filter(
          (row): row is Group =>
            row.stockKey !== undefined &&
            row.ordinaryCount !== undefined &&
            row.reservedCount !== undefined,
        )
      : [];
  if ("stock" in source ? groups.length === 0 : source.stockRevision === undefined)
    return props.inspect ?? null;
  const first = groups[0];
  const complete = "stock" in source && first?.bottleCount === source.bottleCount;
  const actions = availableActions(source, groups);
  return (
    <>
      {"stock" in source ? (
        <QuickDrink
          source={source}
          stock={stock}
          groups={groups}
          locations={locations}
          sites={sites}
        />
      ) : null}
      {props.inspect}
      <details
        className="action-disclosure stock-actions"
        onToggle={(event) => {
          if (!event.currentTarget.open) setSelected(null);
        }}
      >
        <summary>Manage stock</summary>
        {props.more}
        <div className="stock-options">
          {actions.map((kind) => (
            <Button
              key={kind}
              label={labels[kind]}
              variant={selected === kind ? "secondary" : "ghost"}
              aria-pressed={selected === kind}
              onClick={() => {
                setSelected(kind);
              }}
            />
          ))}
        </div>
        {selected === null ? null : (
          <StockForm key={selected} {...props} groups={groups} single={complete} kind={selected} />
        )}
      </details>
    </>
  );
}

function StockForm({
  source,
  locations,
  sites,
  stock,
  onClose,
  groups,
  single,
  kind,
}: StockProps & {
  readonly groups: readonly Group[];
  readonly single: boolean;
  readonly kind: Kind;
}): ReactElement {
  const id = useId();
  const [choices, setChoices] = useState<ReadonlyMap<number, Choice>>(() =>
    single ? new Map([[0, { quantity: "1", all: false }]]) : new Map(),
  );
  const [value, setValue] = useState("");
  const [occurredOn, setDate] = useState("");
  const [note, setNote] = useState("");
  const exact = "stock" in source ? null : source;
  const { lines, paths, invalid, total } = selectedLines({
    source,
    locations,
    sites,
    kind,
    groups,
    choices,
  });
  const options = bottleLocationOptions(
    sites.filter((site) => site.id === source.siteId),
    locations,
  );
  options.push({ label: "Put away later", value: "later" });
  const destination = options.find((option) => option.value === value);
  const { action, detail } = stockAction(kind, value, note, destination, sites, locations, total);
  const summary =
    kind === "count" ? "Save discrepancy report" : `${labels[kind]} ${countLabel(total, "bottle")}`;
  const isCount = kind === "count";

  const valid = !invalid && lines.length > 0 && action !== undefined;
  return (
    <div className="stock-form">
      {exact === null ? (
        <>
          {stock.filtered ? (
            <p className="field-hint">
              Only matching bottles are included. Clear filters and leave the drink queue before
              counting the entire location.
            </p>
          ) : null}
          {single ? null : (
            <p>
              {isCount
                ? "Choose one location and size."
                : "Choose one or more locations and sizes."}
            </p>
          )}
          {groups.map((group, index) => {
            const choice = choices.get(index);

            const path = `${storagePath({ ...source, ...group }, locations, sites)} · ${group.volumeMl} ml · ${countLabel(group.bottleCount, "bottle")}`;
            function choose(next: Choice | null): void {
              const updated = isCount ? new Map<number, Choice>() : new Map(choices);
              if (next === null) updated.delete(index);
              else updated.set(index, next);
              setChoices(updated);
            }
            return (
              <SourceChoice
                key={group.stockKey}
                id={id}
                kind={kind}
                group={group}
                index={index}
                single={single}
                path={path}
                choice={choice}
                choose={choose}
              />
            );
          })}
        </>
      ) : (
        <p>
          {storagePath(exact, locations, sites)} · {exact.volumeMl} ml · Bottle ID{" "}
          <bdi>{exact.id}</bdi>
          {physicalStockStatus(exact) === "" ? "" : ` · ${physicalStockStatus(exact)}`}
        </p>
      )}
      {kind === "move" ? (
        <Selector
          label="Move to"
          htmlName={`${id}.destination`}
          placeholder="Choose a destination"
          description="Moving to a different location clears position notes."
          options={options}
          value={value}
          onChange={setValue}
        />
      ) : null}
      {kind === "reserve" ? (
        <TextInput
          label="Reserve for"
          htmlName={`${id}.reserve`}
          value={value}
          onChange={setValue}
          description="Optional. Up to 160 characters."
        />
      ) : null}
      {kind === "remove" ? (
        <Selector
          label="Removal reason"
          htmlName={`${id}.reason`}
          placeholder="Choose a reason"
          options={[...reasons]}
          value={value}
          onChange={setValue}
        />
      ) : null}
      <EventDate kind={kind} value={occurredOn} onChange={setDate} />
      {isCount ? (
        <>
          <TextInput
            label="Counted bottles"
            htmlName={`${id}.observed`}
            value={value}
            onChange={setValue}
            inputMode="numeric"
          />
          <TextInput
            label="Note (optional)"
            htmlName={`${id}.note`}
            value={note}
            onChange={setNote}
            description="Up to 1,000 characters."
          />
          <p>
            {total > 0 && Number.isSafeInteger(wholeNumber(value))
              ? `Recorded ${total}, counted ${wholeNumber(value)}. `
              : ""}
            Reporting leaves stock unchanged.
          </p>
        </>
      ) : null}
      {invalid ? (
        <p role="alert">Choose an available quantity or select individual bottles.</p>
      ) : null}
      <Button
        label={valid ? summary : "Confirm selection"}
        variant="secondary"
        isDisabled={!valid || stock.blocked}
        onClick={(event) => {
          if (!valid) return;
          const description = [summary, detail, bottleTitle(source), ...paths, exact?.id]
            .filter(Boolean)
            .join(" · ");
          void stock.change(
            source.siteId,
            description,
            lines,
            datedAction(action, occurredOn),
            confirmation(action, total, bottleTitle(source), locations),
          );
          const details = event.currentTarget.closest("details");
          if (details) details.open = false;
          onClose?.();
        }}
      />
    </div>
  );
}

function confirmation(
  action: StockAction,
  total: number,
  title: string,
  locations: readonly LocationItem[],
): string {
  const stock = `${countLabel(total, "bottle")} of ${title}`;
  switch (action.kind) {
    case "move": {
      if (action.needsPutAway === true) return `Set aside ${stock} to put away.`;
      const target = locations.find((location) => location.id === action.storageLocationId);
      return target ? `Moved ${stock} to ${target.label}.` : `Cleared the location for ${stock}.`;
    }
    case "reserve":
      return `Reserved ${stock}.`;
    case "release":
      return `Released ${stock}.`;
    case "drink":
      return `Marked ${stock} as consumed.`;
    case "remove":
      return `Removed ${stock}.`;
    case "count":
      return "Report saved. Stock is unchanged. Check the bottles before adding stock or recording a removal.";
    default: {
      const impossible: never = action;
      return impossible;
    }
  }
}

type Selection = Pick<StockProps, "source" | "locations" | "sites"> & {
  readonly kind: Kind;
  readonly groups: readonly Group[];
  readonly choices: ReadonlyMap<number, Choice>;
};

function selectedLines({ source, locations, sites, kind, groups, choices }: Selection) {
  const exact = "stock" in source ? null : source;
  const lines: StockLine[] = [];
  let invalid = false;
  if (exact?.stockRevision !== undefined)
    lines.push({ id: exact.id, stockRevision: exact.stockRevision });
  const paths: string[] = [];
  for (const [index, choice] of choices) {
    const group = groups[index];
    if (group === undefined) continue;
    const line = groupLine(source.wineVintageId, group, kind, choice);
    if ("quantity" in line) {
      const max = line.pick === "ordinary" ? group.ordinaryCount : group.bottleCount;
      if (!(line.quantity >= 1 && line.quantity <= max)) invalid = true;
      paths.push(
        `${line.quantity} × ${group.volumeMl} ml · ${storagePath({ ...source, ...group }, locations, sites)}`,
      );
    }
    lines.push(line);
  }
  const total = lines.reduce((sum, line) => sum + ("quantity" in line ? line.quantity : 1), 0);

  return { lines, paths, invalid, total };
}

function stockAction(
  kind: Kind,
  value: string,
  note: string,
  destination: { readonly label: string } | undefined,
  sites: readonly SiteItem[],
  locations: readonly LocationItem[],
  total: number,
): { readonly action?: StockAction | undefined; readonly detail?: string } {
  switch (kind) {
    case "move": {
      if (!destination) return {};
      const { storageLocationId } = resolveBottleLocation(value, sites, locations);
      return {
        action: {
          kind,
          storageLocationId: storageLocationId || null,
          needsPutAway: value === "later",
        },
        detail: destination.label,
      };
    }
    case "reserve":
      return {
        action: stockActionSchema.safeParse({ kind, reservedFor: value.trim() || "Reserved" }).data,
        detail: value,
      };
    case "count": {
      const observed = wholeNumber(value);
      if (observed === total) return {};
      return {
        action: stockActionSchema.safeParse({ kind, observed, note }).data,
        detail: [`Counted ${value}`, note].filter(Boolean).join(" · "),
      };
    }
    case "remove": {
      const reason = reasons.find((option) => option.value === value);
      return reason ? { action: { kind, reason: reason.value }, detail: reason.label } : {};
    }
    case "drink":
    case "release":
      return { action: { kind } };
    default: {
      const impossible: never = kind;
      return impossible;
    }
  }
}

function SourceChoice({
  id,
  kind,
  group,
  index,
  single,
  path,
  choice,
  choose,
}: {
  readonly id: string;
  readonly kind: Kind;
  readonly group: Group;
  readonly index: number;
  readonly single: boolean;
  readonly path: string;
  readonly choice: Choice | undefined;
  readonly choose: (next: Choice | null) => void;
}): ReactElement {
  const isCount = kind === "count";
  const allAllowed = kind === "move" || group.reservedCount === 0;
  const eligible =
    kind === "release" ? group.reservedCount > 0 : isCount || allAllowed || group.ordinaryCount > 0;
  return (
    <div className="stock-source" key={group.stockKey}>
      {single ? (
        <strong>{path}</strong>
      ) : (
        <label>
          <input
            type={isCount ? "radio" : "checkbox"}
            name={id}
            disabled={!eligible}
            checked={choice !== undefined}
            onChange={(event) => {
              choose(event.target.checked ? { quantity: "1", all: false } : null);
            }}
          />
          {path}
        </label>
      )}
      {eligible ? null : <p className="field-hint">Choose an individual bottle for this action.</p>}
      {choice !== undefined && eligible && !isCount && kind !== "release" ? (
        <>
          {group.ordinaryCount > 0 && !choice.all ? (
            <TextInput
              label="Quantity"
              htmlName={`${id}.quantity.${index}`}
              inputMode="numeric"
              autoComplete="off"
              description={`${group.ordinaryCount} available without individual selection. Oldest acquired first.`}
              value={choice.quantity}
              onChange={(quantity) => {
                choose({ ...choice, quantity });
              }}
            />
          ) : null}
          {allAllowed ? (
            <label>
              <input
                type="checkbox"
                checked={choice.all}
                onChange={(event) => {
                  choose({ ...choice, all: event.target.checked });
                }}
              />
              All {group.bottleCount} matching bottles
              {group.bottleCount > group.ordinaryCount
                ? " including individually marked bottles"
                : ""}
              {group.reservedCount > 0 ? ` and ${group.reservedCount} reserved` : ""}
            </label>
          ) : null}
        </>
      ) : null}
      {kind === "release" && choice !== undefined ? (
        <p>
          Release all {group.reservedCount} reservations here. To release just one, choose a bottle.
        </p>
      ) : null}
    </div>
  );
}

export function datedAction(action: StockAction, occurredOn: string): StockAction {
  return (action.kind === "drink" || action.kind === "remove") && occurredOn !== ""
    ? { ...action, occurredOn }
    : action;
}

export function EventDate({
  kind,
  value,
  onChange,
}: {
  readonly kind: Kind;
  readonly value: string;
  readonly onChange: (date: string) => void;
}): ReactElement | null {
  if (kind !== "drink" && kind !== "remove") return null;
  return (
    <label className="event-date">
      {kind === "drink" ? "Consumed on" : "Removed on"} (optional)
      <input
        type="date"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

function QuickDrink({
  source,
  groups,
  stock,
  locations,
  sites,
}: Pick<StockProps, "locations" | "sites" | "stock"> & {
  readonly source: WineSummary;
  readonly groups: readonly Group[];
}): ReactElement | null {
  if (groups.reduce((sum, row) => sum + row.bottleCount, 0) !== source.bottleCount) return null;
  const eligible = groups.filter((row) => row.ordinaryCount > 0);
  const first = eligible[0];
  if (!first) return null;
  function sourceLabel(group: Group): string {
    return (
      (storageLocationLabel(group, locations) ?? "No location") + " · " + group.volumeMl + "ml"
    );
  }
  function drink(group: Group): void {
    const path = storagePath({ ...source, ...group }, locations, sites);
    const line = groupLine(source.wineVintageId, group, "drink", { quantity: "1", all: false });
    void stock.change(
      source.siteId,
      `Drink one · ${bottleTitle(source)} · ${path} · ${group.volumeMl} ml`,
      [line],
      { kind: "drink" },
      confirmation({ kind: "drink" }, 1, bottleTitle(source), locations),
    );
  }
  if (groups.length === 1)
    return (
      <Button
        label="Drink one"
        variant="secondary"
        isDisabled={stock.blocked}
        onClick={() => {
          drink(first);
        }}
      />
    );
  if (eligible.length === 1)
    return (
      <button
        type="button"
        className="browse-action drink-source"
        disabled={stock.blocked}
        onClick={() => {
          drink(first);
        }}
      >
        Drink one <span>{sourceLabel(first)}</span>
      </button>
    );
  return (
    <details className="drink-sources">
      <summary className="browse-action">Drink from…</summary>
      <p>Choose where to take one unreserved, unmarked bottle.</p>
      {eligible.map((row) => (
        <button
          key={row.stockKey}
          type="button"
          className="browse-action"
          disabled={stock.blocked}
          onClick={() => {
            drink(row);
          }}
        >
          Drink one · {sourceLabel(row)}
        </button>
      ))}
    </details>
  );
}
