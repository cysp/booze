import { useEffect, useEffectEvent, useRef, useState } from "react";

import { reopen, type Draft } from "./cellar-intake.ts";
import { loadReview, sameWorkspace, type Cellar } from "./useCellar.ts";

export function useResume(
  cellar: Cellar,
  start: (next: Draft) => void,
  linked?: string,
): { resume: (id: string) => Promise<void>; notice: React.ReactElement | null; blocked: boolean } {
  const [loading, setLoading] = useState(false);

  const pendingReview = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pendingReview.current?.abort();
    },
    [],
  );
  const openLinked = useEffectEvent((id: string) => {
    void resume(id);
  });
  useEffect(() => {
    if (linked !== undefined) openLinked(linked);
  }, [linked]);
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
      if (!sameWorkspace(cellar.workspace, body)) {
        await cellar.refresh();
        cellar.setMessage("Cellar changed. Reopen the latest review.");
        return;
      }
      cellar.setCapture(body.data);
      if (body.data.requiresSelection)
        cellar.setMessage("Review retained photos before replacing the selection.");
      if (id === cellar.draft.captureId) cellar.review();
      start(reopen(cellar.draft, body.data));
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
