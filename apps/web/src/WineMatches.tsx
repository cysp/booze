import { Button } from "@astryxdesign/core/Button";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { WineInput } from "../shared/catalogue-inputs.ts";
import { hasWineIdentity, vintageLabel } from "../shared/wine-identity.ts";
import {
  wineMatchFieldLabels,
  wineMatchFields,
  wineMatchesQuerySchema,
  wineMatchesResponseSchema,
  type WineMatch,
} from "../shared/wine-matches.ts";
import { wineOptionLabel, wineOptionSchema, type WineOption } from "../shared/wine-options.ts";
import { loadWine, type WineResource } from "./wine-detail.ts";
import { LabelEvidence } from "./LabelEvidence.tsx";
import type { AuthHeadersProvider } from "./useReadPage.ts";
// oxlint-disable-next-line import/no-unassigned-import -- Vite loads styles for both acquisition forms.
import "./WineMatches.css";

function matchBody(siteId: string, wine: WineInput): string | null {
  if (!hasWineIdentity(wine)) return null;
  // Only identity fields belong in this read. Notes, measurements and evidence
  // must neither trigger a new comparison nor prevent reuse of a stored wine.
  const parsed = wineMatchesQuerySchema.safeParse({
    siteId,
    wine: {
      wineryName: wine.wineryName,
      brandName: wine.brandName,
      designation: wine.designation,
      appellation: wine.appellation,
      grapeVarieties: wine.grapeVarieties?.filter((part) => part.trim() !== ""),
      vintageYear: wine.vintageYear,
      vintageStatus: wine.vintageStatus,
    },
  });
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

function useMatches(
  body: string | null,
  getAuthHeaders: AuthHeadersProvider,
  retry: number,
  delay: number,
) {
  // Each committed query owns its result, even across an A → B → A edit.
  const request = useMemo(
    () => ({ body, getAuthHeaders, retry, delay }),
    [body, getAuthHeaders, retry, delay],
  );
  const [result, setResult] = useState<{
    readonly request: typeof request;
    readonly data: readonly WineMatch[] | null;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    async function read(): Promise<void> {
      // A stalled advisory read must leave the same escape route as a failed one.
      deadline = setTimeout(() => {
        controller.abort();
        setResult({ request, data: null });
      }, 5000);
      try {
        const headers = await request.getAuthHeaders();
        if (signal.aborted) return;
        const response = await fetch("/api/wines/matches", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: request.body,
          signal,
        });
        if (!response.ok) throw new Error("Match lookup failed");
        const { data } = wineMatchesResponseSchema.parse(await response.json());
        if (!signal.aborted) setResult({ request, data });
      } catch {
        if (!signal.aborted) setResult({ request, data: null });
      } finally {
        clearTimeout(deadline);
      }
    }
    const timer =
      request.body === null
        ? undefined
        : setTimeout(() => {
            void read();
          }, request.delay);
    return () => {
      clearTimeout(timer);
      clearTimeout(deadline);
      controller.abort();
    };
  }, [request]);
  return result?.request === request ? result.data : undefined;
}

type MatchLookup = {
  readonly matches: readonly WineMatch[];
  readonly state: "inactive" | "checking" | "failed" | "clear" | "found";
  readonly retry: () => void;
};
export function useWineMatches(
  siteId: string,
  wine: WineInput | undefined,
  getAuthHeaders: AuthHeadersProvider,
  {
    excludedId,
    editing = true,
  }: { readonly excludedId?: string | undefined; readonly editing?: boolean } = {},
): MatchLookup {
  const [retry, setRetry] = useState(0);
  const body = wine === undefined ? null : matchBody(siteId, wine);
  const data = useMatches(body, getAuthHeaders, retry, editing ? 250 : 0);
  const matches =
    data?.filter((match) => match.siteId === siteId && match.wineVintageId !== excludedId) ?? [];
  return {
    matches,
    state:
      body === null
        ? "inactive"
        : data === undefined
          ? "checking"
          : data === null
            ? "failed"
            : matches.length > 0
              ? "found"
              : "clear",
    retry: () => {
      setRetry((value) => value + 1);
    },
  };
}

export function WineMatches({
  reviewing = false,
  lookup,
  intake,
  wine,
  getAuthHeaders,
  disabled,
  onSelect,
}: {
  readonly reviewing?: boolean;
  readonly lookup: MatchLookup;
  readonly wine: WineInput;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly disabled: boolean;
  readonly intake?:
    | {
        readonly id: string;
        readonly unmatched: ReactElement;
        readonly onConfirm: (option: WineOption) => Promise<void>;
      }
    | undefined;
  readonly onSelect: ((wine: WineOption) => void) | undefined;
}): ReactElement | null {
  const { matches, state, retry } = lookup;
  const selectionLabel = reviewing ? "Review reassignment" : "Use this wine";
  if (state === "inactive") return intake?.unmatched ?? null;
  if (state === "checking")
    return (
      <p className="field-hint" role="status">
        Checking for similar wines…
      </p>
    );
  if (state === "failed")
    return (
      <div className="form-stack">
        {intake?.unmatched}
        <p role="status">
          Couldn’t check for similar wines.
          {reviewing ? null : " You can still search or create a separate record."}
        </p>
        <Button
          label="Retry wine matches"
          variant="secondary"
          isDisabled={disabled}
          onClick={retry}
        />
      </div>
    );
  if (matches.length === 0)
    return (
      intake?.unmatched ?? (
        <p className="field-hint" role="status">
          No similar wines found.
        </p>
      )
    );
  return (
    <section className="form-stack wine-matches" aria-label="Possible matches">
      {matches.some((match) => match.wineVintageId === intake?.id) ? null : intake?.unmatched}
      <div>
        <p role="status">
          <strong>Possible matches ({matches.length})</strong>
        </p>
        <p className="field-hint">
          {onSelect === undefined
            ? "These wines have similar identifying details."
            : reviewing
              ? "Compare the records before reassigning this bottle. Both wines keep their own facts and evidence."
              : "Choose a wine to keep its shared details, or continue with a separate record."}
        </p>
      </div>
      <ul>
        {matches.map((match) => (
          <li key={match.wineVintageId}>
            <div>
              <strong>{wineOptionLabel(match)}</strong>
              <p className="field-hint">
                {match.region !== null && match.region !== "" ? `${match.region} · ` : ""}Record ID{" "}
                <bdi>{match.wineVintageId}</bdi>
              </p>
              <p>
                Matches on{" "}
                {match.matchedFields
                  .map((field) => wineMatchFieldLabels[field].toLowerCase())
                  .join(", ")}
              </p>
              <WineDifferences draft={wine} stored={match} matched={match.matchedFields} />
              <WineComparison match={match} getAuthHeaders={getAuthHeaders} />
            </div>
            {intake?.id === match.wineVintageId &&
            matches.length === 1 &&
            match.matchedFields.includes("vintage") ? (
              <Button
                type="button"
                variant="primary"
                label={"Add to " + wineOptionLabel(match)}
                isDisabled={disabled}
                onClick={() => {
                  void intake.onConfirm(wineOptionSchema.parse(match));
                }}
              />
            ) : onSelect === undefined ? null : (
              <Button
                label={selectionLabel}
                aria-label={`${selectionLabel}: ${wineOptionLabel(match)}, ${match.wineVintageId}`}
                isDisabled={disabled}
                variant="secondary"
                type="button"
                onClick={() => {
                  onSelect(wineOptionSchema.parse(match));
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WineDifferences({
  draft,
  stored,
  matched = [],
}: {
  readonly draft: WineInput;
  readonly stored: WineOption;
  readonly matched?: WineMatch["matchedFields"];
}): ReactElement {
  return (
    <>
      {wineMatchFields.map((field) => {
        if (matched.includes(field)) return null;
        const entered = fieldValue(draft, field);
        const known = fieldValue(stored, field);
        if (entered === known) return null;
        return (
          <p key={field}>
            {wineMatchFieldLabels[field]} — entered {entered || "unknown"}, stored{" "}
            {known || "unknown"}
          </p>
        );
      })}
    </>
  );
}

function fieldValue(wine: WineInput, field: (typeof wineMatchFields)[number]): string {
  if (field === "vintage") return vintageLabel(wine);
  if (field === "grapeVarieties")
    return (
      wine.grapeVarieties
        ?.map((part) => part.trim())
        .filter(Boolean)
        .join(" / ") ?? ""
    );
  return wine[field]?.trim() ?? "";
}

export function WineComparison({
  match,
  getAuthHeaders,
}: {
  readonly match: WineOption;
  readonly getAuthHeaders: AuthHeadersProvider;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const { siteId, wineVintageId } = match;
  const request = useMemo(
    () => ({ siteId, wineVintageId, getAuthHeaders }),
    [siteId, wineVintageId, getAuthHeaders],
  );
  const [result, setResult] = useState<{ request: typeof request; detail: WineResource | null }>();
  const detail = result?.request === request ? result.detail : undefined;
  useEffect(() => {
    let active = true;
    async function read(): Promise<void> {
      try {
        const wine = await loadWine(request.siteId, request.wineVintageId, request.getAuthHeaders);
        if (active) setResult({ request, detail: wine });
      } catch {
        if (active) setResult({ request, detail: null });
      }
    }
    if (open) void read();
    return () => {
      active = false;
    };
  }, [open, request]);
  return (
    <details
      className="capture-disclosure"
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        setOpen(event.currentTarget.open);
        setResult(undefined);
      }}
    >
      <summary>Compare stock and evidence</summary>
      {detail === undefined ? (
        <p role="status">Loading wine details…</p>
      ) : detail === null ? (
        <p role="status">Details unavailable. Reopen to retry.</p>
      ) : (
        <>
          <p>
            {detail.inStockBottleCount} in stock · {detail.bottleCount} linked
          </p>
          <p>
            {[
              detail.wineryName,
              detail.brandName,
              detail.designation,
              detail.appellation,
              detail.region,
              detail.country,
              detail.classification,
              detail.wineColor,
              detail.wineType,
              detail.alcoholPercent === null ? null : String(detail.alcoholPercent) + "% ABV",
              ...detail.grapeVarieties,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <LabelEvidence
            siteId={detail.siteId}
            wineVintageId={detail.id}
            getAuthHeaders={getAuthHeaders}
          />
          {detail.description !== null && detail.description !== "" ? (
            <p>{detail.description}</p>
          ) : null}
          {detail.wineNotes !== null && detail.wineNotes !== "" ? (
            <p>Wine notes · {detail.wineNotes}</p>
          ) : null}
          {detail.labelText !== null && detail.labelText !== "" ? (
            <p>Label · {detail.labelText}</p>
          ) : null}
          {detail.sourceUrl !== null && detail.sourceUrl !== "" ? (
            <p>Source · {detail.sourceUrl}</p>
          ) : null}
          {detail.criticReviews.map((review) => (
            <p key={review.id}>
              {review.reviewSourceName} · {review.ratingText}
            </p>
          ))}
          {detail.awards.map((award) => (
            <p key={award.id}>
              {award.awardName} · {award.awardLevel}
            </p>
          ))}
        </>
      )}
    </details>
  );
}
