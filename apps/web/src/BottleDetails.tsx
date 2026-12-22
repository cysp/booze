// oxlint-disable import/max-dependencies -- Details compose record facts, label evidence, and focused stock and editing actions.
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { BottleHistory } from "./BottleHistory.tsx";
import {
  EventDate,
  datedAction,
  bottleStatusLabel,
  StockActions,
  physicalStockStatus,
  type StockController,
} from "./StockActions.tsx";
import { WineReview, type Proposal } from "./WineReview.tsx";
import { WineDecision } from "./WineDecision.tsx";
import { BottleModal } from "./BottleModal.tsx";
import { DestructiveActionDialog } from "./DestructiveActionDialog.tsx";
import type {
  BottleActionKind,
  BottleModalSubmit,
  BottleModalSubmitResult,
} from "./bottle-payload.ts";
import {
  storageLocationLabel,
  storagePath,
  drinkWindow,
  bottleTitle,
  type InventoryItem,
  type LocationItem,
  type SiteItem,
} from "./inventory-model.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";

type DetailAction = BottleActionKind | "consume" | "restore" | "delete";
type BottleDetailsProps = {
  readonly item: InventoryItem;
  readonly canEdit: boolean;
  readonly stock?: StockController;
  readonly isSaving: boolean;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly onClose: () => void;
  readonly onAddMore: (item: InventoryItem) => void;
  readonly onDelete: () => Promise<boolean>;
  readonly onStatusChange: (status: "in_stock" | "consumed") => Promise<boolean>;
  readonly onSubmit: (submission: BottleModalSubmit) => Promise<BottleModalSubmitResult>;
};

export function BottleDetails({
  item,
  canEdit,
  stock,
  isSaving,
  getAuthHeaders,
  locations,
  sites,
  onClose,
  onAddMore,
  onDelete,
  onStatusChange,
  onSubmit,
}: BottleDetailsProps): ReactElement {
  const [action, setAction] = useState<DetailAction | null>(null);
  const [proposal, setProposal] = useState<Proposal>();
  const returnAction = useRef<DetailAction | "review" | null>(null);
  function returnToDetails(): void {
    setProposal(undefined);
    setAction(null);
    focusAction(returnAction.current);
  }
  function chooseAction(next: DetailAction): void {
    returnAction.current = next;
    setAction(next);
  }

  const editable = canEdit && ["in_stock", "consumed"].includes(item.status);
  if (proposal && editable)
    return (
      <WineDecision
        item={item}
        initial={proposal}
        getAuthHeaders={getAuthHeaders}
        isSaving={isSaving}
        onClose={returnToDetails}
        onSubmit={onSubmit}
      />
    );
  if (action === "delete")
    return (
      <DestructiveActionDialog
        actionLabel="Delete bottle"
        description={`${item.wineryName} · ${bottleTitle(item)} · ${storagePath(item, locations, sites)} · ${item.volumeMl} ml. This permanently removes bottle ${item.id} and its extraction record. The shared wine facts, reviews and awards remain stored. Deleting a bottle can prevent further receipt corrections. For a counting error, use Receipts instead. This action cannot be undone.`}
        failureMessage="Bottle was not deleted. Reopen the bottle to check its latest details before retrying."
        isOpen
        title="Delete this bottle?"
        onAction={onDelete}
        onOpenChange={(open) => {
          if (!open) returnToDetails();
        }}
        onSuccess={onClose}
      />
    );
  if (action === "consume" || action === "restore")
    return (
      <BottleStatusAction
        key={action}
        consume={action === "consume"}
        canDate={stock !== undefined && item.stockRevision !== undefined}
        item={item}
        locations={locations}
        sites={sites}
        onClose={returnToDetails}
        onAction={async (occurredOn) => {
          if (action === "consume" && stock && item.stockRevision !== undefined) {
            if (stock.blocked) return false;
            void stock.change(
              item.siteId,
              `Drink one · ${bottleTitle(item)} · ${item.id}`,
              [{ id: item.id, stockRevision: item.stockRevision }],
              datedAction({ kind: "drink" }, occurredOn),
              `Marked ${bottleTitle(item)} as consumed.`,
            );
            onClose();
            return true;
          }
          return onStatusChange(action === "consume" ? "consumed" : "in_stock");
        }}
      />
    );
  if (action !== null)
    return (
      <BottleModal
        key={action}
        action={{ kind: action, item }}
        getAuthHeaders={getAuthHeaders}
        isSaving={isSaving}
        locations={locations}
        sites={sites}
        onClose={returnToDetails}
        onSubmit={onSubmit}
      />
    );
  return (
    <Dialog
      aria-label="Bottle details"
      isOpen
      maxHeight="calc(100dvh - 32px)"
      width="min(920px, calc(100vw - 32px))"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogHeader
        title="Bottle details"
        subtitle={`${item.vintageLabel} ${item.displayName}`}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      />
      <div
        className="form-stack bottle-details"
        tabIndex={-1}
        aria-label="Bottle details"
        role="group"
      >
        <BottleOverview item={item} locations={locations} sites={sites} />
        {editable ? (
          <>
            <div className="dialog-actions bottle-quick-actions" aria-label="Bottle actions">
              {item.status === "in_stock" ? (
                <Button
                  data-bottle-action="move"
                  label="Move"
                  onClick={() => {
                    chooseAction("move");
                  }}
                />
              ) : null}
              {item.status === "consumed" ? (
                <Button
                  data-bottle-action="restore"
                  label="Restore to inventory"
                  onClick={() => {
                    chooseAction("restore");
                  }}
                />
              ) : (
                <Button
                  isDisabled={stockBlocked(stock)}
                  data-bottle-action="consume"
                  label="Mark consumed"
                  onClick={() => {
                    chooseAction("consume");
                  }}
                />
              )}
              <Button
                label="Add more"
                aria-label="Add more of this wine"
                variant="ghost"
                onClick={() => {
                  onAddMore(item);
                }}
              />
            </div>
            {stock && item.status === "in_stock" ? (
              <StockActions
                source={item}
                locations={locations}
                sites={sites}
                stock={stock}
                onClose={onClose}
              />
            ) : null}
            <details className="action-disclosure">
              <summary>Manage bottle</summary>
              <div className="card-actions">
                <Button
                  data-bottle-action="edit-bottle"
                  label="Edit bottle facts"
                  onClick={() => {
                    chooseAction("edit-bottle");
                  }}
                />
                <Button
                  data-bottle-action="correct-wine"
                  label="Correct shared wine"
                  onClick={() => {
                    chooseAction("correct-wine");
                  }}
                />
                <Button
                  data-bottle-action="reassign"
                  label="Reassign this bottle"
                  onClick={() => {
                    chooseAction("reassign");
                  }}
                />
              </div>
              <p className="field-hint">
                To fix the wine for all {item.wineBottleCount} linked{" "}
                {item.wineBottleCount === 1 ? "bottle" : "bottles"}, choose Correct shared wine. If
                only this bottle is misidentified, choose Reassign this bottle.
              </p>
              <Button
                data-bottle-action="delete"
                label="Delete bottle"
                variant="ghost"
                className="delete-trigger"
                onClick={() => {
                  chooseAction("delete");
                }}
              />
            </details>
          </>
        ) : null}
        <BottleHistory
          stock={stock}
          key={item.id}
          bottleId={item.id}
          siteId={item.siteId}
          getAuthHeaders={getAuthHeaders}
          locations={locations}
        />
        <WineReview
          key={"review-" + item.id}
          item={item}
          getAuthHeaders={getAuthHeaders}
          propose={
            editable
              ? (next) => {
                  returnAction.current = "review";
                  setProposal(next);
                }
              : undefined
          }
        />
        <FactSection
          title="Physical bottle"
          facts={[
            ["Status", bottleStatusLabel(item.status)],
            ["Acquired", item.acquiredAt],
            ["Supplier", item.supplier],
            ["Site", item.siteName],
            ["Location", storageLocationLabel(item, locations) ?? "No storage location"],
            ["Position note", item.positionHint],
            ["Bottle size (ml)", item.volumeMl],
            ["Drink window", drinkWindow(item)],
            ["Bottle number", item.bottleNumber],
            ["Bottle ID", item.id],
            ["Barcode", item.barcode],
            ["Lot code", item.lotCode],
            ["Bottle notes", item.bottleNotes],
            ["Added", item.createdAt],
          ]}
        />
        <WineFacts item={item} />
        <details className="form-section">
          <summary>Record details</summary>
          <FactSection
            title="Catalogue record"
            facts={[
              ["Site ID", item.siteId],
              ["Location ID", item.storageLocationId],
              ["Wine record ID", item.wineVintageId],
              ["Winery ID", item.wineryId],
              ["Display name", item.displayName],
              ["Base name", item.baseName],
              ["Vintage status", item.vintageStatus],
              ["Vintage year", item.vintageYear],
            ]}
          />
          {item.criticReviews.map((review) => (
            <FactSection
              key={review.id}
              title={`${review.reviewSourceName} record`}
              facts={[
                ["Review ID", review.id],
                ["Source ID", review.reviewSourceId],
                ["Site ID", review.siteId],
                ["Wine record ID", review.wineVintageId],
              ]}
            />
          ))}
          {item.awards.map((award) => (
            <FactSection
              key={award.id}
              title={`${award.awardName} record`}
              facts={[
                ["Award ID", award.id],
                ["Site ID", award.siteId],
                ["Wine record ID", award.wineVintageId],
              ]}
            />
          ))}
        </details>
        <section className="form-section">
          <h3>Critic reviews</h3>
          {item.criticReviews.length === 0 ? (
            <p>No critic reviews recorded.</p>
          ) : (
            item.criticReviews.map((review) => (
              <FactSection
                key={review.id}
                title={`${review.reviewSourceName}: ${review.ratingText}`}
                facts={[
                  ["Source", review.reviewSourceName],
                  ["Rating", review.ratingText],
                  ["Rating value", review.ratingValue],
                  ["Rating scale", review.ratingScale],
                  ["Source URL", sourceValue(review.sourceUrl)],
                  ["Reviewed", review.reviewedAt],
                  ["Provenance", review.provenance],
                  ["Notes", review.notes],
                  ["Created", review.createdAt],
                  ["Updated", review.updatedAt],
                ]}
              />
            ))
          )}
        </section>
        <section className="form-section">
          <h3>Awards</h3>
          {item.awards.length === 0 ? (
            <p>No awards recorded.</p>
          ) : (
            item.awards.map((award) => (
              <FactSection
                key={award.id}
                title={`${award.awardName}: ${award.awardLevel}`}
                facts={[
                  ["Competition or source", award.awardName],
                  ["Award", award.awardLevel],
                  ["Year", award.awardYear],
                  ["Award body", award.awardBody],
                  ["Category", award.category],
                  ["Points", award.points],
                  ["Source URL", sourceValue(award.sourceUrl)],
                  ["Provenance", award.provenance],
                  ["Notes", award.notes],
                  ["Created", award.createdAt],
                  ["Updated", award.updatedAt],
                ]}
              />
            ))
          )}
        </section>
      </div>
    </Dialog>
  );
}

function FactSection({
  title,
  facts,
}: {
  readonly title: string;
  readonly facts: readonly (readonly [string, ReactNode])[];
}): ReactElement | null {
  const recorded = facts.filter(
    ([, value]) => value !== null && value !== undefined && value !== "",
  );
  if (recorded.length === 0) return null;
  return (
    <section className="form-section">
      <h3>{title}</h3>
      <dl className="bottle-details-facts">
        {recorded.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function sourceValue(value: string | null): ReactNode {
  if (value === null || value === "") return null;
  return /^https?:\/\//iu.test(value) ? (
    <a href={value} target="_blank" rel="noopener noreferrer">
      {value}
    </a>
  ) : (
    <>{value}</>
  );
}

function BottleStatusAction({
  canDate,
  consume,
  item,
  locations,
  sites,
  onAction,
  onClose,
}: {
  readonly consume: boolean;
  readonly canDate: boolean;
  readonly item: InventoryItem;
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly onAction: (occurredOn: string) => Promise<boolean>;
  readonly onClose: () => void;
}): ReactElement {
  const [occurredOn, setDate] = useState("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const label = consume ? "Mark consumed" : "Restore to inventory";
  async function submit(): Promise<void> {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      if (await onAction(occurredOn)) onClose();
      else
        setError(
          "Bottle status was not updated. Reopen the bottle to check its latest details before retrying.",
        );
    } catch {
      setError("Bottle status was not updated. Check your connection and try again.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }
  return (
    <Dialog
      aria-label={label}
      isOpen
      width="min(520px, calc(100vw - 32px))"
      onOpenChange={(open) => {
        if (!open && !pendingRef.current) onClose();
      }}
    >
      <DialogHeader
        title={label}
        onOpenChange={(open) => {
          if (!open && !pendingRef.current) onClose();
        }}
      />
      <div className="selected-wine">
        <strong>
          {item.wineryName} · {bottleTitle(item)}
        </strong>
        <p>
          {storagePath(item, locations, sites)} · {item.volumeMl} ml
        </p>
        <p className="field-hint">
          Bottle ID <bdi>{item.id}</bdi>
        </p>
      </div>
      <p>
        {consume && typeof item.reservedFor === "string"
          ? physicalStockStatus(item) + ". Consuming releases this reservation. "
          : null}
        {consume
          ? "This physical bottle will leave in-stock inventory and remain available in consumed history. Its wine facts and source evidence stay stored."
          : "This physical bottle will return to in-stock inventory with its existing wine facts, location and notes."}
      </p>
      {consume && canDate ? <EventDate kind="drink" value={occurredOn} onChange={setDate} /> : null}
      {error === null ? null : <Banner role="alert" status="error" title={error} />}
      <div className="dialog-actions">
        <Button label="Cancel" isDisabled={pending} onClick={onClose} />
        <Button
          label={label}
          isDisabled={pending}
          isLoading={pending}
          variant="primary"
          onClick={() => {
            void submit();
          }}
        />
      </div>
    </Dialog>
  );
}

function stockBlocked(stock: StockController | undefined): boolean {
  return stock?.blocked === true;
}

function focusAction(action: DetailAction | "review" | null): void {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLElement>(`[data-bottle-action='${action ?? ""}']`);
      const disclosure = trigger?.closest("details");
      if (disclosure) disclosure.open = true;
      (trigger ?? document.querySelector<HTMLElement>(".bottle-details"))?.focus();
    });
  });
}

function WineFacts({ item }: Pick<BottleDetailsProps, "item">): ReactElement {
  return (
    <>
      <FactSection
        title="Wine facts"
        facts={[
          ["Linked bottles", item.wineBottleCount],
          ["Winery", item.wineryName],
          ["Label / brand", item.brandName],
          ["Designation", item.designation],
          ["Vintage", item.vintageLabel],
          [
            "Grape varieties",
            (
              item.grapeConstituents?.map(({ name, percentage, blendText }) =>
                [name, percentage === null ? null : `${percentage}%`, blendText]
                  .filter(Boolean)
                  .join(" "),
              ) ?? item.grapeVarieties
            ).join(", "),
          ],
          ["Country", item.country],
          ["Region", item.region],
          ["Appellation", item.appellation],
          ["Classification", item.classification],
          ["Style", item.wineType],
          ["Colour", item.wineColor],
          ["Producer address", item.addressQualification],
          ["Alcohol (%)", item.alcoholPercent],
        ]}
      />
      <FactSection
        title="Wine reference and source evidence"
        facts={[
          ["Description", item.description],
          ["Drinking advice", item.drinkingAdvice],
          ["Label text", item.labelText],
          ["Wine notes", item.wineNotes],
          ["Source URL", sourceValue(item.sourceUrl)],
        ]}
      />
    </>
  );
}

function BottleOverview({
  item,
  locations,
  sites,
}: Pick<BottleDetailsProps, "item" | "locations" | "sites">): ReactElement {
  return (
    <div className="bottle-overview">
      <strong>{storagePath(item, locations, sites)}</strong>
      <p>
        {[
          (item.bottleNumber ?? "") ? "Bottle " + item.bottleNumber : null,
          item.volumeMl + " ml",
          item.status === "in_stock" ? physicalStockStatus(item) : bottleStatusLabel(item.status),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </div>
  );
}
