import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { ReactElement } from "react";
import { emptyGroup, type PreparedAllocation, type ReviewAllocation } from "./allocation-draft.ts";
import { compareLocationPath, type LocationItem } from "./inventory-model.ts";

type Destination = Pick<
  ReviewAllocation,
  "storageLocationId" | "position" | "needsPutAway" | "reserved" | "reservedFor"
>;
type Locations = { readonly locations: readonly LocationItem[]; readonly siteId: string };
type DestinationProps = Locations & {
  readonly group: Destination;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<Destination>) => void;
};
function DestinationPicker({
  group,
  disabled,
  locations,
  siteId,
  onChange,
}: DestinationProps): ReactElement {
  const choices = locations
    .filter((location) => location.siteId === siteId)
    .toSorted(compareLocationPath);
  return (
    <>
      <Selector
        label="Destination"
        isDisabled={disabled}
        options={[
          { label: "No specific location", value: "none" },
          ...choices.map((location) => ({ label: location.label, value: `id:${location.id}` })),
        ]}
        value={group.storageLocationId === "" ? "none" : `id:${group.storageLocationId}`}
        placeholder="Saved location unavailable"
        onChange={(value: string) => {
          onChange({
            storageLocationId: value === "none" ? "" : value.slice(3),
            position: "",
            needsPutAway: false,
          });
        }}
      />
      {group.storageLocationId === "" ? null : (
        <TextInput
          label="Position note"
          value={group.position}
          isDisabled={disabled}
          onChange={(position) => {
            onChange({ position });
          }}
        />
      )}
    </>
  );
}

function GroupOptions({
  group,
  disabled,
  onChange,
}: Pick<DestinationProps, "group" | "disabled" | "onChange">) {
  return (
    <div className="field-row">
      {group.storageLocationId === "" ? (
        <CheckboxInput
          label="Needs putting away"
          value={group.needsPutAway}
          isDisabled={disabled}
          onChange={(needsPutAway) => {
            onChange({ needsPutAway });
          }}
        />
      ) : null}
      <CheckboxInput
        label="Reserve"
        value={group.reserved}
        isDisabled={disabled}
        onChange={(reserved) => {
          onChange({ reserved });
        }}
      />
      {group.reserved ? (
        <TextInput
          label="Reserved for"
          placeholder="Optional reason"
          value={group.reservedFor}
          isDisabled={disabled}
          onChange={(reservedFor) => {
            onChange({ reservedFor });
          }}
        />
      ) : null}
    </div>
  );
}

type Split = ReviewAllocation["extra"][number];
function SplitFields({
  group,
  index,
  disabled,
  siteId,
  locations,
  change,
  remove,
}: Locations & {
  readonly group: Split;
  readonly index: number;
  readonly disabled: boolean;
  readonly change: (patch: Partial<Split>) => void;
  readonly remove: () => void;
}) {
  const labels = {
    volumeMl: "Size (mL)",
    barcode: "Barcode",
    lotCode: "Lot code",
    bottleNumber: "Bottle number",
    notes: "Bottle notes",
  };
  const field = (key: keyof typeof labels) => (
    <TextInput
      key={key}
      label={labels[key]}
      value={group[key]}
      isDisabled={disabled}
      onChange={(value) => {
        change({ [key]: value });
      }}
    />
  );
  const individual =
    group.quantity.trim() === "1" || group.bottleNumber !== "" || group.notes !== "";
  return (
    <section className="form-section" aria-label={`Split ${index + 1}`}>
      <div className="field-row">
        <TextInput
          label="Split quantity"
          inputMode="numeric"
          value={group.quantity}
          isDisabled={disabled}
          onChange={(quantity) => {
            change({ quantity });
          }}
        />
        <DestinationPicker
          group={group}
          disabled={disabled}
          siteId={siteId}
          locations={locations}
          onChange={change}
        />
      </div>
      <GroupOptions group={group} disabled={disabled} onChange={change} />
      <details className="action-disclosure">
        <summary>{individual ? "Individual bottle details" : "Size, lot and barcode"}</summary>
        <p className="field-hint">Leave size, lot and barcode blank to use the main details.</p>
        <div className="field-row">
          {field("volumeMl")}
          {field("lotCode")}
          {field("barcode")}
          {individual ? (
            <>
              {field("bottleNumber")}
              {field("notes")}
            </>
          ) : null}
        </div>
      </details>
      <Button label="Remove split" variant="ghost" isDisabled={disabled} onClick={remove} />
    </section>
  );
}

function acquisitionSummary(draft: ReviewAllocation, compact: boolean) {
  const facts = [draft.supplier, draft.acquiredAt];
  if (compact && draft.reserved)
    facts.push(draft.reservedFor.trim() ? `Reserved for ${draft.reservedFor.trim()}` : "Reserved");
  if (compact && !draft.storageLocationId && draft.needsPutAway) facts.push("Needs putting away");
  return ["Acquisition details", ...facts].filter(Boolean).join(" · ");
}

export function AllocationFields({
  draft,
  plan,
  locations,
  siteId,
  disabled,
  review = false,
  onChange,
}: Locations & {
  readonly draft: ReviewAllocation;
  readonly plan: PreparedAllocation;
  readonly disabled: boolean;
  readonly review?: boolean;
  readonly onChange: (draft: ReviewAllocation) => void;
}): ReactElement {
  function change(patch: Partial<ReviewAllocation>) {
    onChange({ ...draft, ...patch });
  }
  const first = locations.find(
    (location) => location.id === draft.storageLocationId && location.siteId === siteId,
  );
  const destination =
    first?.label ?? (draft.needsPutAway ? "Needs putting away" : "No specific location");
  const compact = !review && plan.total === 1 && draft.extra.length === 0;
  const options = <GroupOptions group={draft} disabled={disabled} onChange={change} />;
  return (
    <section
      className={compact ? "allocation-fields" : "form-section allocation-fields"}
      aria-label="Bottle allocation"
    >
      {review ? (
        <div className="field-row">
          <TextInput
            label="Quantity to add"
            inputMode="numeric"
            value={draft.quantity}
            isDisabled={disabled}
            onChange={(quantity) => {
              change({ quantity });
            }}
          />
          <DestinationPicker
            group={draft}
            disabled={disabled}
            siteId={siteId}
            locations={locations}
            onChange={change}
          />
        </div>
      ) : null}
      {plan.total > 1 ? (
        <p className="field-hint">Bottle number and bottle notes apply to the first bottle only.</p>
      ) : null}
      {draft.extra.length > 0 && plan.remaining > 0 ? (
        <strong>
          {plan.remaining} of {plan.total} · {destination}
        </strong>
      ) : null}
      {compact ? null : options}
      {draft.extra.map((group, index) => (
        <SplitFields
          key={index}
          group={group}
          index={index}
          disabled={disabled}
          siteId={siteId}
          locations={locations}
          change={(patch) => {
            change({
              extra: draft.extra.map((item, n) => (n === index ? { ...item, ...patch } : item)),
            });
          }}
          remove={() => {
            change({ extra: draft.extra.filter((_, n) => n !== index) });
          }}
        />
      ))}
      {plan.remaining > 1 ? (
        <Button
          label="Split quantity"
          variant="secondary"
          isDisabled={disabled}
          onClick={() => {
            change({
              extra: [
                ...draft.extra,
                {
                  ...emptyGroup,
                  storageLocationId: draft.storageLocationId,
                  needsPutAway: draft.needsPutAway,
                },
              ],
            });
          }}
        />
      ) : null}
      <details className="action-disclosure">
        <summary>{acquisitionSummary(draft, compact)}</summary>
        {compact ? options : null}
        <div className="field-row">
          <TextInput
            label="Supplier"
            value={draft.supplier}
            isDisabled={disabled}
            onChange={(supplier) => {
              change({ supplier });
            }}
          />
          <label>
            Acquired on
            <input
              type="date"
              value={draft.acquiredAt}
              disabled={disabled}
              onChange={(event) => {
                change({ acquiredAt: event.target.value });
              }}
            />
          </label>
        </div>
      </details>
      {plan.problem !== undefined && (review || plan.total > 0) ? (
        <p role="alert">{plan.problem}</p>
      ) : null}
    </section>
  );
}
