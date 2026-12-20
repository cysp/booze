import type { Allocation } from "./allocation.ts";
import type { WineOption } from "./wine-options.ts";
import type { CaptureReviewCandidate } from "./capture-review.ts";
export type { CaptureReviewCandidate } from "./capture-review.ts";

export type CaptureImportResult =
  | { readonly ok: true; readonly differentAllocation?: boolean }
  | { readonly ok: false; readonly message: string };

export type CaptureImportOptions = {
  readonly quantity?: number;
  readonly allocation?: Allocation;
  readonly expectedReviewRevision: number;
  readonly expectedWine?: WineOption;
  readonly allowUnidentified?: boolean;
};

export type CaptureImportAction = (
  captureId: string,
  wineVintageId?: string,
  options?: CaptureImportOptions,
) => Promise<CaptureImportResult>;

export type CaptureReviewSaveResult =
  | {
      readonly ok: true;
      readonly reviewRevision: number;
      readonly reviewCandidate: CaptureReviewCandidate;
    }
  | { readonly ok: false; readonly message: string };

export type CaptureReviewSaveAction = (
  captureId: string,
  expectedRevision: number,
  candidate: CaptureReviewCandidate,
) => Promise<CaptureReviewSaveResult>;
