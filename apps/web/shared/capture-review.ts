import { catalogueCandidateSchema, type CatalogueCandidate } from "./catalogue-inputs.ts";
import type { CaptureReviewCandidateResource } from "./capture-resources.ts";
import { hasWineIdentity } from "./wine-identity.ts";

export const captureReviewCandidateSchema = catalogueCandidateSchema;
export type CaptureReviewCandidate = CatalogueCandidate;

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
