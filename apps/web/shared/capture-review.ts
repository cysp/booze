import type { z } from "zod";
import { catalogueCandidateSchema } from "./catalogue-inputs.ts";
import {
  copiedNameFieldsSchema,
  type CaptureReviewCandidateResource,
} from "./capture-resources.ts";
import { hasWineIdentity } from "./wine-identity.ts";

export const captureReviewCandidateSchema = catalogueCandidateSchema.extend({
  copiedNameFields: copiedNameFieldsSchema,
});
export type CaptureReviewCandidate = z.infer<typeof captureReviewCandidateSchema>;

export function isIdentifiedCapture(candidate: CaptureReviewCandidate): boolean {
  return hasWineIdentity(candidate.wine);
}

export function savedReviewResolvesIssue(
  review: CaptureReviewCandidateResource | null,
  path: string,
): boolean {
  if (review === null) return false;
  if (path === "wine.vintageYear" && review.wine.vintageStatus === "non_vintage") return true;
  const [section, field] = path.split(".");
  if ((section !== "wine" && section !== "bottle") || field === undefined) return false;
  return Object.entries(review[section]).some(
    ([name, value]) => name === field && value !== undefined,
  );
}

export const extraWineNames = [
  ["baseName", "Base name"],
  ["displayName", "Display name"],
] as const;

// Extracted runs copy their label reading into these fields. Only the copies still
// following the designation belong to the same edit. Distinct values remain independent.
export function copiedWineNames(
  original: unknown,
  saved: CaptureReviewCandidateResource | null,
): readonly ("baseName" | "displayName")[] {
  if (saved?.copiedNameFields)
    return saved.copiedNameFields.filter((key) => saved.wine[key] === saved.wine.designation);
  const wine =
    original !== null && typeof original === "object" && "wine" in original
      ? original.wine
      : undefined;
  if (
    wine === null ||
    typeof wine !== "object" ||
    !("designation" in wine) ||
    typeof wine.designation !== "string"
  )
    return [];
  return extraWineNames
    .filter(
      ([key]) =>
        Object.getOwnPropertyDescriptor(wine, key)?.value === wine.designation &&
        (saved === null ||
          saved.wine[key] === undefined ||
          saved.wine[key] === saved.wine.designation),
    )
    .map(([key]) => key);
}

// A saved review replaces the initial defaults, including an explicit clear.
// Keep the unedited reading available separately as evidence.
export function firstBottleDefaults(
  saved: unknown,
  intakeNote: string | null | undefined,
): { notes?: string } {
  if (saved === null && typeof intakeNote === "string" && intakeNote.trim() !== "")
    return { notes: intakeNote };
  return {};
}
