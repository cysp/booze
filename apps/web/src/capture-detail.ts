import { z } from "zod";
import { captureResourceSchema, type CaptureResource } from "../shared/capture-resources.ts";
import { fetchCatalogueDetail, type AuthHeadersProvider } from "./useReadPage.ts";

const captureResponseSchema = z.object({ data: captureResourceSchema });
export class UnavailableCaptureError extends Error {}

export async function loadCapture(
  id: string,
  getAuthHeaders: AuthHeadersProvider,
): Promise<CaptureResource> {
  const response = await fetchCatalogueDetail("/api/bottle-captures", id, await getAuthHeaders());
  if (response.status === 404 || response.status === 403)
    throw new UnavailableCaptureError("This capture is unavailable.");
  if (!response.ok) throw new Error("Capture details could not be refreshed.");
  const payload: unknown = await response.json();
  const capture = captureResponseSchema.parse(payload).data;
  if (capture.id !== id) throw new Error("The requested capture could not be loaded.");
  return capture;
}

const photoTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function photoDate(capture: Pick<CaptureResource, "id" | "createdAt">): string {
  // SQLite CURRENT_TIMESTAMP is UTC without a zone. Keep ISO timestamps intact.
  const timestamp = capture.createdAt;
  const date = new Date(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(timestamp)
      ? timestamp.replace(" ", "T") + "Z"
      : timestamp,
  );
  return Number.isNaN(date.getTime()) ? `Photos · ${capture.id.slice(-8)}` : photoTime.format(date);
}
