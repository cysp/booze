import { useEffect, useRef, useState } from "react";

import { reopen, type Draft } from "./cellar-intake.ts";
import { loadReview, type Cellar } from "./useCellar.ts";

export function useResume(
  cellar: Cellar,
  start: (next: Draft) => void,
  query?: string,
): { resume: (id: string) => Promise<void>; notice: React.ReactElement | null; blocked: boolean } {
  const [loading, setLoading] = useState(false);

  const pendingReview = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pendingReview.current?.abort();
    },
    [],
  );
  async function resume(id: string) {
    if (loading || cellar.uploading) return;
    if (cellar.draft.upload) {
      start(cellar.draft);
      return;
    }
    const controller = new AbortController();
    pendingReview.current = controller;
    setLoading(true);
    const { request } = cellar;
    try {
      const body = await loadReview(request, id, controller.signal);
      if (controller.signal.aborted) return;
      if (body.revision !== cellar.workspace.revision) {
        await cellar.refresh(query);
        cellar.setMessage("Cellar changed. Reopen the latest review.");
        return;
      }
      if (body.result.requiresSelection)
        cellar.setMessage("Review retained photos before replacing the selection.");
      if (id === cellar.draft.captureId) cellar.review();
      start(reopen(cellar.draft, body.result));
    } catch (error) {
      if (!controller.signal.aborted && !cellar.recoverMissing(error, id))
        cellar.setMessage(
          "Review unavailable. Check your connection and retry. Temporary photos may have expired.",
        );
    } finally {
      setLoading(false);
    }
  }
  return {
    resume,
    notice: loading ? <p role="status">Opening review…</p> : null,
    blocked: loading,
  };
}
