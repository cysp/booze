// oxlint-disable import/max-dependencies -- Compose the scoped decision, inventory read and conflict handling.
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { useState, type ReactElement } from "react";
import { currentValue } from "./wine-comparison.ts";
import { inventoryPageSchema } from "../shared/inventory-queries.ts";
import { wineOptionLabel } from "../shared/wine-options.ts";
import type {
  BottleEditSubmit,
  BottleModalFailure,
  BottleModalSubmitResult,
} from "./bottle-payload.ts";
import { countLabel, type InventoryItem } from "./inventory-model.ts";
import { bottleStatusLabel } from "./StockActions.tsx";
import { useReadPage, retryPage, type AuthHeadersProvider } from "./useReadPage.ts";
import { FactPair, PossibleWines, type Proposal } from "./WineReview.tsx";

type Props = {
  readonly item: InventoryItem;
  readonly initial: Proposal;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly isSaving: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (submission: BottleEditSubmit) => Promise<BottleModalSubmitResult>;
};

export function WineDecision({
  item: opened,
  initial,
  getAuthHeaders,
  isSaving,
  onClose,
  onSubmit,
}: Props): ReactElement {
  const [item, setItem] = useState(opened);
  const [revision, setRevision] = useState(0);
  const [proposal, setProposal] = useState(initial);
  const [failure, setFailure] = useState<BottleModalFailure>();
  const [pending, setPending] = useState(false);
  const busy = isSaving || pending;
  const disabled = busy || !!failure;
  const shared = !("target" in proposal);
  async function save(submission: BottleEditSubmit): Promise<void> {
    if (disabled) return;
    setPending(true);
    const result = await onSubmit(submission);
    setPending(false);
    if (result.ok) onClose();
    else setFailure(result);
  }
  function close(open: boolean): void {
    if (!busy && !open) onClose();
  }
  return (
    <Dialog
      aria-label="Review wine change"
      isOpen
      maxHeight="calc(100dvh - 32px)"
      width="min(560px, calc(100vw - 32px))"
      onOpenChange={close}
    >
      <DialogHeader
        title={shared ? "Correct shared wine" : "Reassign this bottle"}
        subtitle={wineOptionLabel(item)}
        onOpenChange={close}
      />
      <div className="form-stack wine-review">
        {shared ? (
          <SharedDecision
            key={revision}
            item={item}
            proposal={proposal}
            getAuthHeaders={getAuthHeaders}
            disabled={disabled}
            busy={busy}
            save={save}
            setProposal={setProposal}
          />
        ) : (
          <>
            <section className="wine-difference">
              <h3>Only this bottle</h3>
              <bdi>{item.id}</bdi>
              <p>
                From <strong>{wineOptionLabel(item)}</strong>
                <br />
                <bdi className="field-hint">{item.wineVintageId}</bdi>
              </p>
              <p>
                To <strong>{wineOptionLabel(proposal.target)}</strong>
                <br />
                <bdi className="field-hint">{proposal.target.wineVintageId}</bdi>
              </p>
            </section>
            <p>
              Both wine records keep their facts, reviews and evidence. Other bottles stay where
              they are.
            </p>
            <Button
              label="Reassign only this bottle"
              isDisabled={disabled}
              isLoading={busy}
              variant="primary"
              clickAction={async () =>
                save({ kind: "reassign", original: item, targetWine: proposal.target })
              }
            />
          </>
        )}
        {failure ? (
          <div role="alert">
            <p>{failure.message}</p>
            {failure.conflict ? (
              <ChangedReview
                latest={failure.conflict.latest}
                original={item}
                proposal={proposal}
                onRefresh={() => {
                  if (failure.conflict) {
                    setItem(failure.conflict.latest);
                    setRevision((n) => n + 1);
                    setFailure(undefined);
                  }
                }}
                onRestart={() => {
                  failure.conflict?.load();
                  onClose();
                }}
              />
            ) : null}
            {failure.retryRead ? (
              <Button
                label="Retry loading details"
                clickAction={async () => {
                  setFailure(await failure.retryRead?.());
                }}
              />
            ) : null}
          </div>
        ) : null}
        <Button
          label={proposal === initial ? "Back to bottle" : "Back to correction"}
          variant="secondary"
          isDisabled={busy}
          onClick={() => {
            if (proposal === initial) onClose();
            else {
              setFailure(undefined);
              setProposal(initial);
            }
          }}
        />
      </div>
    </Dialog>
  );
}

function SharedDecision({
  item,
  getAuthHeaders,
  proposal,
  busy,
  disabled,
  save,
  setProposal,
}: Pick<Props, "item" | "getAuthHeaders"> & {
  readonly proposal: Extract<Proposal, { label: string }>;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly save: (submission: BottleEditSubmit) => Promise<void>;
  readonly setProposal: (proposal: Proposal) => void;
}): ReactElement {
  const params = new URLSearchParams({
    siteId: item.siteId,
    wineVintageId: item.wineVintageId,
    status: "any",
    limit: "100",
  });
  const read = useReadPage({
    path: "/api/bottles?" + params.toString(),
    getAuthHeaders,
    schema: inventoryPageSchema,
    active: true,
    requireStablePages: true,
  });
  const { page } = read;
  const ids = page?.data.map((bottle) => bottle.id) ?? [];
  const ready =
    read.error === null &&
    !read.pageChanged &&
    page !== null &&
    page.nextPageToken === null &&
    page.totalCount === item.wineBottleCount &&
    ids.length === page.totalCount &&
    new Set(ids).size === ids.length &&
    ids.includes(item.id) &&
    page.data.every(
      (bottle) => bottle.siteId === item.siteId && bottle.wineVintageId === item.wineVintageId,
    );
  return (
    <>
      <section className="wine-difference">
        <h3>{proposal.label}</h3>
        <FactPair before={proposal.before} after={proposal.after} source="Proposed" />
        <p className="field-hint">
          {proposal.captureId === undefined ? (
            <>Restore the value before {proposal.recordedAt} UTC</>
          ) : (
            <>
              Compared with capture <bdi>{proposal.captureId}</bdi>
            </>
          )}
        </p>
      </section>
      <div>
        <strong>{countLabel(item.wineBottleCount, "linked bottle")}</strong>
        <p>
          Only the shared {proposal.label.toLowerCase()} changes. Original photos, readings and
          bottle history stay intact.
        </p>
      </div>
      {read.error !== null || read.pageChanged ? (
        <div>
          <p role="alert">Could not verify the affected bottles.</p>
          <Button
            label="Reload scope"
            onClick={() => {
              void retryPage(read.refresh);
            }}
          />
        </div>
      ) : page === null ? (
        <p role="status">Checking linked bottles…</p>
      ) : (
        <>
          <ul className="linked-bottles">
            {page.data.map((bottle) => (
              <li key={bottle.id}>
                <strong>
                  {bottle.id === item.id ? "This bottle · " : ""}
                  {bottleStatusLabel(bottle.status)}
                </strong>
                <p>
                  {[
                    bottle.bottleNumber,
                    bottle.volumeMl === null ? null : String(bottle.volumeMl) + " ml",
                    bottle.storageLocationName,
                    bottle.positionHint,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <bdi className="field-hint">{bottle.id}</bdi>
              </li>
            ))}
          </ul>
          {page.nextPageToken === null ? (
            ready ? null : (
              <p role="alert">
                The linked bottles changed. Reopen bottle details to review the current wine.
              </p>
            )
          ) : (
            <Button
              label="More linked bottles"
              isDisabled={read.isRefreshing}
              onClick={() => {
                void retryPage(read.loadMore);
              }}
            />
          )}
        </>
      )}
      <PossibleWines
        item={item}
        patch={proposal.patch}
        getAuthHeaders={getAuthHeaders}
        propose={disabled ? undefined : setProposal}
      >
        {ready ? (
          <Button
            label={"Correct " + countLabel(ids.length, "bottle")}
            isDisabled={disabled}
            isLoading={busy}
            variant="primary"
            clickAction={async () =>
              save({
                kind: "correct-wine",
                original: item,
                wine: proposal.patch,
                expectedLinkedBottleIds: ids,
                reviewedCaptureId: proposal.captureId,
              })
            }
          />
        ) : null}
      </PossibleWines>
    </>
  );
}

function ChangedReview({
  latest,
  original,
  proposal,
  onRefresh,
  onRestart,
}: {
  readonly latest: InventoryItem;
  readonly original: InventoryItem;
  readonly proposal: Proposal;
  readonly onRefresh: () => void;
  readonly onRestart: () => void;
}): ReactElement {
  const shared = !("target" in proposal);
  const current = shared ? currentValue(latest, proposal.patch) : null;
  const sameWine = latest.wineVintageId === original.wineVintageId;
  const refresh =
    shared &&
    sameWine &&
    current === proposal.before &&
    ["in_stock", "consumed"].includes(latest.status);
  return (
    <section className="wine-difference">
      <h3>Latest details</h3>
      <p>
        {wineOptionLabel(latest)} · {bottleStatusLabel(latest.status)} ·{" "}
        {countLabel(latest.wineBottleCount, "linked bottle")}
      </p>
      <bdi className="field-hint">{latest.wineVintageId}</bdi>
      {shared ? (
        <p>
          {proposal.label} now {current} · Proposed {proposal.after}
        </p>
      ) : null}
      {refresh ? (
        <Button label="Review updated scope" onClick={onRefresh} />
      ) : (
        <p>
          Start a new comparison before saving. Check the assignment, evidence and selected wine
          again.
        </p>
      )}
      <Button variant="secondary" label="Discard and open latest details" onClick={onRestart} />
    </section>
  );
}
