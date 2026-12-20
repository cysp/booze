import { useEffect, useMemo, useState } from "react";
import type { AuthHeadersProvider } from "./useReadPage.ts";

// Strict previews never fall back to downloading an original. Capture review
// retains its existing default fallback for browsers without transformed images.
export function useCaptureImage(
  captureId: string,
  imageAssetId: string,
  getAuthHeaders: AuthHeadersProvider,
  mode: "default" | "preview" | "original",
): string | null | undefined {
  const request = useMemo(
    () => ({ captureId, imageAssetId, getAuthHeaders, mode }),
    [captureId, imageAssetId, getAuthHeaders, mode],
  );
  const [result, setResult] = useState<{ request: typeof request; url: string | null }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | undefined;
    void (async () => {
      try {
        const body = new URLSearchParams({
          captureId: request.captureId,
          imageAssetId: request.imageAssetId,
        });
        if (request.mode !== "default") body.set(request.mode, "1");
        const headers = await request.getAuthHeaders();
        if (signal.aborted) return;
        const response = await fetch("/api/bottle-capture-image", {
          method: "POST",
          headers,
          body,
          signal,
        });
        if (!response.ok) throw new Error("Photo unavailable");
        const blob = await response.blob();
        if (!signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setResult({ request, url: objectUrl });
        }
      } catch {
        if (!signal.aborted) setResult({ request, url: null });
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl);
    };
  }, [request]);
  return result?.request === request ? result.url : undefined;
}
