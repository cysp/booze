import { Button } from "@astryxdesign/core/Button";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { wineOptionLabel, type WineOption } from "../shared/wine-options.ts";
import { reviewEdit, type EditDraft, type Decisions, type Difference } from "./bottle-review.ts";
import { BlendImpact } from "./BottleChanges.tsx";
import type { BottleActionKind } from "./bottle-payload.ts";
import type { InventoryItem } from "./inventory-model.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import { WineRecordPicker } from "./WineRecordPicker.tsx";
// oxlint-disable-next-line import/no-unassigned-import -- Styles belong to this editing flow.
import "./BottleEditReview.css";

type Props = {
  readonly kind: BottleActionKind;
  readonly original: InventoryItem;
  readonly latest: InventoryItem;
  readonly draft: EditDraft;
  readonly target: WineOption | undefined;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly onApply: (draft: EditDraft, target: WineOption | undefined) => void;
  readonly onDiscard: () => void;
};

function reviewRequirements(
  { kind, latest, target }: Pick<Props, "kind" | "latest" | "target">,
  review: ReturnType<typeof reviewEdit>,
  selection: WineOption | "separate" | undefined,
  confirmed: boolean,
  blendAccepted: boolean,
) {
  const movedOut = kind === "move" && latest.status !== "in_stock";
  const reselect = kind === "reassign" ? target : undefined;
  const newWine = kind === "reassign" && (reselect === undefined || selection === "separate");
  const confirmBlend = newWine && review.checkBlend;
  const blocked =
    movedOut ||
    (review.checkScope && !confirmed) ||
    (reselect !== undefined && selection === undefined) ||
    (confirmBlend && !blendAccepted);
  return { movedOut, reselect, newWine, confirmBlend, blocked };
}

export function BottleEditReview({
  kind,
  original,
  latest,
  draft,
  target,
  getAuthHeaders,
  onApply,
  onDiscard,
}: Props): ReactElement {
  const [decisions, choose] = useState<Decisions>(new Map());
  const [selection, select] = useState<WineOption | "separate">();
  const [blendAccepted, acceptBlend] = useState(false);
  const [confirmed, confirm] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const review = reviewEdit(kind, original, draft, latest, decisions);

  const { differences, resolved, reassigned, checkScope } = review;
  const shared = kind === "correct-wine";
  const { movedOut, reselect, newWine, confirmBlend, blocked } = reviewRequirements(
    { kind, latest, target },
    review,
    selection,
    confirmed,
    blendAccepted,
  );
  const wine = selection === "separate" ? undefined : selection;
  return (
    <section className="edit-review" aria-label="Changes since you opened this bottle">
      <h3 ref={title} tabIndex={-1}>
        Review changes
      </h3>
      <p>
        Your edits are still here. Choose what to keep, then check the updated draft before saving.
      </p>
      {checkScope ? (
        <Scope
          reassigned={reassigned}
          original={original}
          latest={latest}
          shared={shared}
          confirmed={confirmed}
          confirm={confirm}
        />
      ) : null}
      <Differences differences={differences} decisions={decisions} choose={choose} />
      {shared || newWine ? (
        <BlendImpact
          original={latest}
          grapes={resolved?.form.grapeVarieties ?? draft.form.grapeVarieties}
          reassign={!shared}
        />
      ) : null}
      {reselect ? (
        <>
          <p>
            Choose the destination again. You previously selected {wineOptionLabel(reselect)} (
            {reselect.wineVintageId}).
          </p>
          <label>
            <input
              type="checkbox"
              checked={newWine}
              onChange={(event) => {
                select(event.target.checked ? "separate" : undefined);
              }}
            />
            Return to my separate wine draft
          </label>
          {newWine ? null : (
            <WineRecordPicker
              label="Confirm destination"
              siteId={latest.siteId}
              excludedId={latest.wineVintageId}
              selected={wine?.wineVintageId ?? ""}
              getAuthHeaders={getAuthHeaders}
              onChange={(_id, option) => {
                select(option);
              }}
            />
          )}
        </>
      ) : null}
      {confirmBlend ? (
        <label>
          <input
            type="checkbox"
            checked={blendAccepted}
            onChange={(event) => {
              acceptBlend(event.target.checked);
            }}
          />
          Use the latest blend measurements for the new wine.
        </label>
      ) : null}
      {movedOut ? (
        <p role="alert">
          Only in-stock bottles can be moved. Check the latest status before moving this bottle.
        </p>
      ) : null}
      <div className="dialog-actions">
        <Button
          variant="primary"
          label="Update draft"
          isDisabled={!resolved || blocked}
          onClick={() => {
            if (resolved) onApply(resolved, wine);
          }}
        />
        <Button label="Discard edits and view latest" variant="ghost" onClick={onDiscard} />
      </div>
    </section>
  );
}

function Scope({
  reassigned,
  original,
  latest,
  shared,
  confirmed,
  confirm,
}: Pick<Props, "original" | "latest"> & {
  readonly reassigned: boolean;
  readonly shared: boolean;
  readonly confirmed: boolean;
  readonly confirm: (checked: boolean) => void;
}): ReactElement {
  return (
    <div className="edit-scope">
      {reassigned ? (
        <p>
          This bottle changed from {wineOptionLabel(original)} to{" "}
          <strong>{wineOptionLabel(latest)}</strong>.
        </p>
      ) : null}
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => {
            confirm(e.target.checked);
          }}
        />
        {shared
          ? `Apply my corrections to this wine and its ${latest.wineBottleCount} linked ${latest.wineBottleCount === 1 ? "bottle" : "bottles"}, including consumed stock.`
          : "Continue with the current wine assignment."}
      </label>
    </div>
  );
}

function Differences({
  differences,
  decisions,
  choose,
}: {
  readonly differences: readonly Difference[];
  readonly decisions: Decisions;
  readonly choose: (next: Decisions) => void;
}): ReactElement {
  return (
    <>
      {" "}
      {differences.map(({ label, before, latest: stored, choice, hint }, index) => (
        <div className="edit-difference" key={choice?.key ?? index}>
          <strong>{label}</strong>
          <p>
            {before} → {stored}
          </p>
          {hint === undefined ? null : <p>{hint}</p>}
          {choice ? (
            <fieldset>
              <legend>Choose {label.toLowerCase()}</legend>
              {(["mine", "latest"] as const).map((side) => (
                <label key={side}>
                  <input
                    type="radio"
                    name={choice.key}
                    checked={decisions.get(choice.key) === side}
                    onChange={() => {
                      choose(new Map(decisions).set(choice.key, side));
                    }}
                  />
                  <span>
                    <strong>{side === "mine" ? "Mine" : "Latest"}</strong>
                    {side === "mine" ? choice.mine : stored}
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
        </div>
      ))}
    </>
  );
}
