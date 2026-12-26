import { useEffect, useRef, useState } from "react";

import { reopen, type Draft } from "./cellar-intake.ts";
import { loadReview, type Cellar } from "./useCellar.ts";

export function useResume(
  cellar: Cellar,
  start: (next: Draft) => void,
): { resume: (id: string) => Promise<void>; notice: React.ReactElement; blocked: boolean } {
  const [conflictChoice, setConflict] = useState<{ here: Draft; there: Draft }>();
  const [loading, setLoading] = useState(false);

  const pendingReview = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pendingReview.current?.abort();
    },
    [],
  );
  function accept(next: Draft) {
    setConflict(undefined);
    if (next.captureId === cellar.draft.captureId) cellar.review();
    start(next);
  }
  async function resume(id: string) {
    if (loading || cellar.uploading) return;
    if (cellar.draft.upload) {
      start(cellar.draft);
      return;
    }
    const controller = new AbortController();
    pendingReview.current = controller;
    setLoading(true);
    setConflict(undefined);
    const { request } = cellar;
    try {
      const body = await loadReview(request, id, controller.signal);
      if (controller.signal.aborted) return;
      if (body.revision !== cellar.workspace.revision) {
        await cellar.refresh();
        cellar.setMessage("Cellar changed. Reopen the latest review.");
        return;
      }
      const { draft, conflict } = reopen(cellar.draft, body.result);
      if (conflict) {
        setConflict({ here: draft, there: conflict });
        return;
      }
      if (body.result.requiresSelection)
        cellar.setMessage("Review retained photos before replacing the selection.");
      accept(draft);
    } catch {
      if (!controller.signal.aborted)
        cellar.setMessage(
          "Review unavailable. Check your connection and retry. Temporary photos may have expired.",
        );
    } finally {
      setLoading(false);
    }
  }
  const notice = (
    <>
      {" "}
      {loading && <p role="status">Opening review…</p>}
      {conflictChoice && (
        <section className="review" role="alert">
          <h2>A saved choice changed elsewhere</h2>
          <p>Choose which version to review. Stock is unchanged.</p>
          <button
            onClick={() => {
              accept(conflictChoice.here);
            }}
          >
            Keep my edits
          </button>
          <button
            onClick={() => {
              accept(conflictChoice.there);
            }}
          >
            Use saved choices
          </button>
        </section>
      )}
    </>
  );
  return { resume, notice, blocked: loading || !!conflictChoice };
}
