import { Button } from "@astryxdesign/core/Button";
import { useEffect, useState, type ReactElement } from "react";

type Reveal =
  | { readonly status: "idle" }
  | { readonly status: "loading" | "waitingForRow" | "failed"; readonly firstIndex: number };

export function ReadPageStatus({
  itemLabel,
  visibleCount,
  totalCount,
  hasMore,
  isLoading,
  onLoadMore,
  getRevealFocusTarget,
}: {
  readonly itemLabel: string;
  readonly visibleCount: number;
  readonly totalCount: number;
  readonly hasMore: boolean;
  readonly isLoading: boolean;
  readonly onLoadMore: () => Promise<unknown>;
  readonly getRevealFocusTarget: (firstRevealedIndex: number) => HTMLElement | null;
}): ReactElement {
  const [reveal, setReveal] = useState<Reveal>({ status: "idle" });

  useEffect(() => {
    if (reveal.status === "idle") return;
    if (visibleCount < reveal.firstIndex) {
      setReveal({ status: "idle" });
    } else if (reveal.status === "waitingForRow") {
      if (visibleCount > reveal.firstIndex) {
        const target = getRevealFocusTarget(reveal.firstIndex);
        if (target !== null) {
          target.focus();
          setReveal({ status: "idle" });
        }
      } else if (!hasMore && !isLoading) {
        setReveal({ status: "idle" });
      }
    }
  }, [getRevealFocusTarget, hasMore, isLoading, reveal, visibleCount]);

  async function loadMore(): Promise<void> {
    const request = { status: "loading", firstIndex: visibleCount } as const;
    setReveal(request);
    let next: Reveal;
    try {
      next =
        (await onLoadMore()) === "superseded"
          ? { status: "idle" }
          : { status: "waitingForRow", firstIndex: request.firstIndex };
    } catch {
      next = { status: "failed", firstIndex: request.firstIndex };
    }
    setReveal((current) => (current === request ? next : current));
  }
  return (
    <div className="inventory-pagination">
      <p
        aria-live="polite"
        role="status"
      >{`Showing ${visibleCount} of ${totalCount} matching ${itemLabel}`}</p>
      {reveal.status === "failed" ? (
        <p role="alert">More {itemLabel} could not be loaded. Try again.</p>
      ) : null}
      {hasMore ? (
        <Button
          label="Load more"
          isLoading={isLoading}
          onClick={() => {
            void loadMore();
          }}
        />
      ) : null}
    </div>
  );
}
