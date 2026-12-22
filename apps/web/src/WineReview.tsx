import { Button } from "@astryxdesign/core/Button";
import { useLayoutEffect, useRef, useState, type ReactElement } from "react";

import {
  wineChangesPageSchema,
  type RecordedFacts,
  type WineChange,
} from "../shared/wine-changes.ts";
import { wineOptionSchema, type WineOption } from "../shared/wine-options.ts";
import { countLabel, type InventoryItem } from "./inventory-model.ts";
import { EvidenceList } from "./LabelEvidence.tsx";
import { useReadPage, retryPage, type AuthHeadersProvider } from "./useReadPage.ts";
import { loadWine } from "./wine-detail.ts";
import { compareCapture, compareChange, type Comparison } from "./wine-comparison.ts";
import { WineMatches, useWineMatches } from "./WineMatches.tsx";

export type Proposal =
  | { readonly target: WineOption }
  | (Comparison & { readonly patch: RecordedFacts } & (
        | { readonly captureId: string; readonly recordedAt?: never }
        | { readonly recordedAt: string; readonly captureId?: never }
      ));
export function FactPair({
  before,
  after,
  source,
}: {
  readonly before: string;
  readonly after: string;
  readonly source: string;
}): ReactElement {
  return (
    <div className="fact-pair">
      <div>
        Catalogue<strong>{before}</strong>
      </div>
      <div>
        {source}
        <strong>{after}</strong>
      </div>
    </div>
  );
}
type Props = {
  readonly item: InventoryItem;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly propose: ((proposal: Proposal) => void) | undefined;
};

export function WineReview(props: Props): ReactElement {
  const [open, setOpen] = useState(false);
  const { item, getAuthHeaders, propose } = props;
  return (
    <details
      className="label-evidence capture-disclosure wine-review"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary data-bottle-action="review">
        <span>Label photos and review</span>
        <span className="field-hint">Compare wines · Changes and reversals</span>
      </summary>
      {open ? (
        <div className="form-stack">
          <ReviewSection title="Wine changes">
            <WineChanges {...props} />
          </ReviewSection>
          <ReviewSection title="Compare similar wines">
            <PossibleWines {...props} />
          </ReviewSection>
          <EvidenceList
            siteId={item.siteId}
            wineVintageId={item.wineVintageId}
            bottleId={item.id}
            getAuthHeaders={getAuthHeaders}
            comparison={(capture, evidence) => {
              if (evidence.scope === "bottle" || evidence.wineVintageId !== item.wineVintageId)
                return (
                  <p>
                    This label belongs to the previous assignment. Check the original wine before
                    making changes.
                  </p>
                );
              const differences = compareCapture(item, capture);
              if (differences.length === 0) return null;
              const reviewed = capture.reviewCandidate !== null;
              return (
                <div className="form-stack">
                  {differences.map(({ label, before, after, patch }) => (
                    <section className="wine-difference" key={label}>
                      <h3>{label}</h3>
                      <FactPair
                        before={before}
                        after={after}
                        source={reviewed ? "Import review" : "Label reading"}
                      />
                      {propose && !patch ? (
                        <p>
                          Use Manage bottle for this correction. The current value cannot be
                          restored here.
                        </p>
                      ) : null}
                      {propose && patch ? (
                        <Button
                          type="button"
                          label={"Review " + label.toLowerCase()}
                          variant="secondary"
                          onClick={() => {
                            propose({ label, before, after, patch, captureId: evidence.captureId });
                          }}
                        />
                      ) : null}
                    </section>
                  ))}
                  <p className="field-hint">
                    Check the photo before deciding. One label may differ from other bottles.
                  </p>
                </div>
              );
            }}
          />
        </div>
      ) : null}
    </details>
  );
}

function ReviewSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactElement;
}): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <details
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>{title}</summary>
      {open ? children : null}
    </details>
  );
}

export function PossibleWines({
  item,
  getAuthHeaders,
  propose,
  patch,
  children,
}: Props & {
  readonly patch?: RecordedFacts;
  readonly children?: ReactElement | null;
}): ReactElement {
  const wine = { ...item, ...patch };
  const lookup = useWineMatches(item.siteId, wine, getAuthHeaders, {
    excludedId: item.wineVintageId,
    editing: false,
  });
  if (lookup.state === "inactive")
    return (
      <>
        <p>Too few identifying facts to suggest matches.</p>
        {children}
      </>
    );
  return (
    <>
      <WineMatches
        reviewing
        lookup={lookup}
        wine={wine}
        getAuthHeaders={getAuthHeaders}
        disabled={false}
        onSelect={
          propose === undefined
            ? undefined
            : (target) => {
                propose({ target });
              }
        }
      />
      {lookup.state === "checking" ? null : children}
    </>
  );
}

function WineChanges(props: Props): ReactElement {
  const { item, getAuthHeaders } = props;
  const params = new URLSearchParams({
    siteId: item.siteId,
    bottleId: item.id,
    wineVintageId: item.wineVintageId,
    limit: "10",
  });
  const read = useReadPage({
    path: "/api/bottles/wine-changes?" + params.toString(),
    schema: wineChangesPageSchema,
    getAuthHeaders,
    active: true,
    requireStablePages: true,
  });
  const { page } = read;
  if (read.error !== null || read.pageChanged)
    return (
      <div>
        <p role="alert">Refresh to check the latest changes.</p>
        <Button
          label="Refresh changes"
          onClick={() => {
            void retryPage(read.refresh);
          }}
        />
      </div>
    );
  if (!page) return <p role="status">Loading wine changes…</p>;
  return (
    <div className="form-stack">
      <p className="field-hint">
        This bottle’s assignments and shared corrections to vintage, country, classification, style,
        colour and alcohol.
      </p>
      {page.totalCount === 0 ? <p>No recorded changes to these facts.</p> : null}
      {page.data.map((change) => (
        <Change key={change.id} change={change} {...props} />
      ))}
      {page.nextPageToken === null ? null : (
        <Button
          label="More changes"
          isDisabled={read.isRefreshing}
          onClick={() => {
            void retryPage(read.loadMore);
          }}
        />
      )}
    </div>
  );
}

function Change({
  item,
  getAuthHeaders,
  propose,
  change,
}: Props & { readonly change: WineChange }): ReactElement {
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
    },
    [change, item, getAuthHeaders],
  );

  const { from, to, recordedAt, comparedCaptureId } = change;
  const reassigned = from !== to;
  return (
    <section className="wine-difference">
      <h3>{reassigned ? "This bottle" : countLabel(change.affected, "linked bottle")}</h3>
      <p className="field-hint">{recordedAt} UTC</p>
      {comparedCaptureId === null ? null : (
        <p className="field-hint">
          Compared with capture <bdi>{comparedCaptureId}</bdi>
        </p>
      )}
      {reassigned ? (
        <>
          <p>
            From <bdi>{from}</bdi> to <bdi>{to}</bdi>
          </p>
          {failed ? <p role="alert">The previous wine could not be loaded.</p> : null}
          {propose && item.wineVintageId === to ? (
            <Button
              label="Review previous wine"
              variant="secondary"
              clickAction={async () => {
                request.current?.abort();
                const controller = new AbortController();
                request.current = controller;
                try {
                  const wine = await loadWine(item.siteId, from, getAuthHeaders);
                  if (controller.signal.aborted) return;
                  propose({ target: wineOptionSchema.parse({ ...wine, wineVintageId: wine.id }) });
                } catch {
                  if (!controller.signal.aborted) setFailed(true);
                }
              }}
            />
          ) : null}
        </>
      ) : (
        compareChange(item, change).map(({ label, before, after, patch }) => (
          <div className="form-stack" key={label}>
            <p>
              <strong>{label}</strong> · {before} → {after}
            </p>
            {propose && patch ? (
              <Button
                variant="secondary"
                label={"Review restoring " + before}
                onClick={() => {
                  propose({ label, before: after, after: before, patch, recordedAt });
                }}
              />
            ) : null}
          </div>
        ))
      )}
    </section>
  );
}
