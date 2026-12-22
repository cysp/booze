import type { Allocation } from "../shared/allocation.ts";
import type { WineOption } from "../shared/wine-options.ts";
import type { BottleInput, WineInput, WinePatchInput } from "../shared/catalogue-inputs.ts";
import {
  formStateForItem,
  parseOptionalDecimal,
  parseOptionalVolumeMl,
  parseOptionalYear,
  type BottlePatch,
  type CaptureFormState,
  type CriticReviewInput,
  type FormState,
  type InventoryItem,
  type WineAwardInput,
} from "./inventory-model.ts";

export type BottleActionKind = "move" | "edit-bottle" | "correct-wine" | "reassign";
export type BottleAddAction = {
  readonly kind: "add";
  readonly form: FormState;
  readonly scope?: string;
  readonly intake?: CaptureFormState;
  readonly wine?: WineOption | undefined;
};
export type BottleFormAction =
  | BottleAddAction
  | { readonly kind: BottleActionKind; readonly item: InventoryItem };

type WineEvidence = {
  readonly criticReviews?: readonly CriticReviewInput[] | undefined;
  readonly awards?: readonly WineAwardInput[] | undefined;
  readonly allowUnidentified?: boolean | undefined;
};

export type BottleAddSubmit = WineEvidence & {
  readonly allocation?: Allocation;
  readonly expectedOperationId?: string;
  readonly kind: "add";
  readonly form: FormState;
  readonly targetWine?: WineOption | undefined;
};
type Edit =
  | {
      readonly kind: "move";
      readonly storageLocationId: string | null;
      readonly positionHint: string;
    }
  | { readonly kind: "edit-bottle"; readonly bottle: BottleInput }
  | (WineEvidence &
      Pick<
        BottlePatch,
        "expectedCriticReviews" | "expectedAwards" | "expectedLinkedBottleIds" | "reviewedCaptureId"
      > & {
        readonly kind: "correct-wine";
        readonly wine?: WinePatchInput | undefined;
      })
  | { readonly kind: "reassign"; readonly targetWine: WineOption }
  | (WineEvidence & { readonly kind: "reassign"; readonly wine: WineInput });
export type BottleEditSubmit = Edit & { readonly original: InventoryItem };
export type BottleModalSubmit = BottleAddSubmit | BottleEditSubmit;
export type BottleModalSubmitResult =
  | { readonly ok: true }
  | {
      readonly message: string;
      readonly retryRead?: () => Promise<BottleModalFailure>;
      readonly conflict?: { readonly latest: InventoryItem; readonly load: () => void };
      readonly ok: false;
      readonly retryOperationId?: string | undefined;
    };

export type BottleModalFailure = Extract<BottleModalSubmitResult, { ok: false }>;
export function bottleCreatePayload(
  submission: BottleAddSubmit,
): BottlePatch & { readonly expectedWine?: WineOption } {
  const { form } = submission;
  const bottle = newBottleFacts(form);
  const storage = {
    storageLocationId: form.storageLocationId === "" ? null : form.storageLocationId,
    positionHint: form.position,
  };
  const { targetWine } = submission;
  if (targetWine !== undefined) {
    // Pre-upgrade selections lack these keys. Keep their original request
    // shape stable whether they were first submitted before or after reload.
    const legacySelection =
      targetWine.appellation === undefined &&
      targetWine.designation === undefined &&
      targetWine.brandName === undefined;
    return {
      ...storage,
      bottle,
      wineVintageId: targetWine.wineVintageId,
      ...(legacySelection ? {} : { expectedWine: targetWine }),
    };
  }
  return {
    ...storage,
    bottle,
    wine: newWineFacts(form),
    allowUnidentified: submission.allowUnidentified,
    criticReviews: submission.criticReviews,
    awards: submission.awards,
    ...(form.labelExtractionJson.trim() === ""
      ? {}
      : { labelExtraction: { extractedFieldsJson: form.labelExtractionJson } }),
  };
}

export function bottleEditPayload(submission: BottleEditSubmit): BottlePatch {
  const item = submission.original;
  switch (submission.kind) {
    case "move":
      return {
        ...(submission.storageLocationId === item.storageLocationId
          ? {}
          : {
              storageLocationId: submission.storageLocationId,
              positionHint: submission.positionHint,
            }),
        ...(submission.positionHint === (item.positionHint ?? "")
          ? {}
          : { positionHint: submission.positionHint }),
      };
    case "edit-bottle":
      return Object.keys(submission.bottle).length === 0 ? {} : { bottle: submission.bottle };
    case "correct-wine":
      if (
        (submission.wine === undefined || Object.keys(submission.wine).length === 0) &&
        submission.criticReviews === undefined &&
        submission.awards === undefined
      )
        return {};
      return {
        wineEditScope: "shared",
        expectedWineVintageId: item.wineVintageId,
        expectedLinkedBottleIds: submission.expectedLinkedBottleIds,
        reviewedCaptureId: submission.reviewedCaptureId,
        expectedAffectedBottleCount: item.wineBottleCount,
        expectedCriticReviews: submission.expectedCriticReviews,
        expectedAwards: submission.expectedAwards,
        wine: submission.wine,
        allowUnidentified: submission.allowUnidentified,
        criticReviews: submission.criticReviews,
        awards: submission.awards,
      };
    case "reassign":
      return {
        wineEditScope: "bottle",
        expectedWineVintageId: item.wineVintageId,
        ...("targetWine" in submission
          ? { wineVintageId: submission.targetWine.wineVintageId }
          : {
              wine: submission.wine,
              allowUnidentified: submission.allowUnidentified,
              ...newWineEvidence(submission),
            }),
      };
    default: {
      const exhaustive: never = submission;
      return exhaustive;
    }
  }
}

export function bottleFormSubmission(
  action: BottleFormAction,
  draft: FormState,
  evidence: WineEvidence,
  targetWine?: WineOption,
): BottleModalSubmit {
  if (action.kind === "add") return { kind: "add", form: draft, ...evidence, targetWine };
  return { original: action.item, ...editSubmission(action, draft, evidence, targetWine) };
}

function editSubmission(
  action: Exclude<BottleFormAction, BottleAddAction>,
  draft: FormState,
  evidence: WineEvidence,
  targetWine?: WineOption,
): Edit {
  switch (action.kind) {
    case "move":
      return {
        kind: "move",
        storageLocationId: draft.storageLocationId || null,
        positionHint: draft.position,
      };
    case "edit-bottle":
      return {
        kind: "edit-bottle",
        bottle: changedBottleFacts(draft, formStateForItem(action.item)),
      };
    case "correct-wine":
      return {
        kind: "correct-wine",
        wine: changedWineFacts(draft, formStateForItem(action.item)),
        ...(evidence.criticReviews === undefined
          ? {}
          : { expectedCriticReviews: action.item.criticReviews }),
        ...(evidence.awards === undefined ? {} : { expectedAwards: action.item.awards }),
        ...evidence,
      };
    case "reassign":
      return targetWine === undefined
        ? { kind: "reassign", wine: newWineFacts(draft), ...evidence }
        : { kind: "reassign", targetWine };
    default: {
      const exhaustive: never = action.kind;
      return exhaustive;
    }
  }
}

function newBottleFacts(form: FormState): BottleInput {
  return {
    bottleNumber: form.bottleNumber,
    volumeMl: parseOptionalVolumeMl(form.bottleVolumeMl),
    barcode: form.barcode,
    lotCode: form.lotCode,
    notes: form.bottleNotes,
  };
}

const wineTextFields = [
  "wineryName",
  "brandName",
  "designation",
  "country",
  "region",
  "appellation",
  "classification",
  "wineType",
  "wineColor",
  "addressQualification",
  "description",
  "drinkingAdvice",
  "labelText",
  "sourceUrl",
] as const;

function newWineFacts(form: FormState): WineInput {
  return {
    ...Object.fromEntries(wineTextFields.map((name) => [name, form[name]])),
    wineryName: form.wineryName,
    vintageStatus: form.vintageStatus,
    vintageYear: form.vintageStatus === "year" ? parseOptionalYear(form.vintageYear) : null,
    grapeVarieties: form.grapeVarieties
      .map((value) => value.trim())
      .filter((value) => value !== ""),
    alcoholPercent: parseOptionalDecimal(form.alcoholPercent) ?? null,
    drinkFromYear: parseOptionalYear(form.drinkFromYear) ?? null,
    drinkToYear: parseOptionalYear(form.drinkToYear) ?? null,
    notes: form.wineNotes,
  };
}

// Compare raw drafts first: unchanged stored values never pass through new-entry parsing.
function changedBottleFacts(current: FormState, original: FormState): BottleInput {
  return {
    ...(current.bottleNumber === original.bottleNumber
      ? {}
      : { bottleNumber: current.bottleNumber }),
    ...(current.bottleVolumeMl === original.bottleVolumeMl
      ? {}
      : { volumeMl: parseOptionalVolumeMl(current.bottleVolumeMl) }),
    ...(current.barcode === original.barcode ? {} : { barcode: current.barcode }),
    ...(current.lotCode === original.lotCode ? {} : { lotCode: current.lotCode }),
    ...(current.bottleNotes === original.bottleNotes ? {} : { notes: current.bottleNotes }),
  };
}

function changedWineFacts(current: FormState, original: FormState): WinePatchInput {
  return {
    ...Object.fromEntries(
      wineTextFields
        .filter((name) => current[name] !== original[name])
        .map((name) => [name, current[name]]),
    ),
    ...(JSON.stringify(current.grapeVarieties) === JSON.stringify(original.grapeVarieties)
      ? {}
      : {
          grapeVarieties: current.grapeVarieties
            .map((value) => value.trim())
            .filter((value) => value !== ""),
        }),
    ...(current.wineNotes === original.wineNotes ? {} : { notes: current.wineNotes }),
    ...(current.alcoholPercent === original.alcoholPercent
      ? {}
      : { alcoholPercent: parseOptionalDecimal(current.alcoholPercent) ?? null }),
    ...(current.vintageStatus === original.vintageStatus &&
    current.vintageYear === original.vintageYear
      ? {}
      : {
          vintageStatus: current.vintageStatus,
          vintageYear:
            current.vintageStatus === "year"
              ? (parseOptionalYear(current.vintageYear) ?? null)
              : null,
        }),
    ...(current.drinkFromYear === original.drinkFromYear &&
    current.drinkToYear === original.drinkToYear
      ? {}
      : {
          drinkFromYear: parseOptionalYear(current.drinkFromYear) ?? null,
          drinkToYear: parseOptionalYear(current.drinkToYear) ?? null,
        }),
  };
}

function newWineEvidence(evidence: WineEvidence): WineEvidence {
  const criticReviews = evidence.criticReviews?.filter((review) => review.id === undefined);
  const awards = evidence.awards?.filter((award) => award.id === undefined);
  return {
    ...(criticReviews?.length === 0 ? {} : { criticReviews }),
    ...(awards?.length === 0 ? {} : { awards }),
  };
}
