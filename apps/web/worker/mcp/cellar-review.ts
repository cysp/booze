import { z } from "zod";
import { ChangeError } from "../cellar-effects.ts";
import type { Media } from "../cellar-media-api.ts";
import { maximumResultBytes, ProgramLimit } from "../cellar-reader.ts";
import type { requestReading } from "../cellar-reading.ts";
import { captureReview, reviewQuery } from "../cellar-review.ts";

export { reviewQuery };
export type MediaAccess = Media & { origin: string };

export function reviewUrl(media: MediaAccess, captureId: string): string {
  return media.origin + "/?captureId=" + captureId;
}

export async function reviewResponse(
  media: MediaAccess,
  input: z.infer<typeof reviewQuery>,
  signal: AbortSignal,
): Promise<ReturnType<typeof boundedReply>> {
  return boundedReply(await captureReview(media, input, signal));
}

function boundedReply(value: object) {
  const text = JSON.stringify(value);
  if (new TextEncoder().encode(text).byteLength > maximumResultBytes)
    throw new ProgramLimit("resultBytes");
  // Omit undefined fields from both representations before SDK validation.
  return {
    structuredContent: z.looseObject({}).parse(JSON.parse(text)),
    content: [{ type: "text" as const, text }],
  };
}

// Acceptance belongs to one attempt. The optional review follows the capture
// and can change or fail independently, including during an exact retry.
export async function recognitionResponse(
  media: MediaAccess,
  attempt: Awaited<ReturnType<typeof requestReading>>,
  signal: AbortSignal,
): Promise<ReturnType<typeof boundedReply>> {
  const { captureId, readingId } = attempt;
  const receipt = { ...attempt, accepted: true };
  let snapshot;
  try {
    snapshot = await captureReview(media, { captureId, waitFor: readingId }, signal);
  } catch (error) {
    return boundedReply({
      ...receipt,
      reviewError:
        error instanceof ChangeError && error.message === "stale" ? "stale" : "unavailable",
      result: { captureId, reading: { id: readingId, status: "unknown" } },
    });
  }

  const { result } = snapshot;
  const current = "reading" in result ? result.reading : null;
  const matches = current?.id === readingId && "status" in current;
  const reading = { id: readingId, status: matches ? current.status : "superseded" };
  try {
    return boundedReply({
      ...receipt,
      ...snapshot,
      result: matches ? result : { captureId, reading },
    });
  } catch (error) {
    if (!(error instanceof ProgramLimit)) throw error;
    return boundedReply({
      ...receipt,
      reviewError: "resultBytes",
      reviewUrl: reviewUrl(media, captureId),
      result: {
        captureId,
        reading,
        hasLinkedNotes: matches && "hasLinkedNotes" in result ? result.hasLinkedNotes : undefined,
      },
    });
  }
}
