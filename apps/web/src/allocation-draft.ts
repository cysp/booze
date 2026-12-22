import { z } from "zod";
import { allocationProblem, allocationSchema, type Allocation } from "../shared/allocation.ts";
import { validateBottleQuantity } from "../shared/quantity.ts";
import { parseOptionalVolumeMl } from "./inventory-model.ts";

const text = z.string();
const flags = {
  needsPutAway: z.boolean(),
  reserved: z.boolean(),
  reservedFor: text,
};
const destination = {
  storageLocationId: text,
  position: text,
  quantity: text,
};
const extra = z.object({
  ...destination,
  ...flags,
  volumeMl: text,
  lotCode: text,
  barcode: text,
  bottleNumber: text,
  notes: text,
});
export const allocationDraftSchema = z.object({
  ...flags,
  deliveryId: z.uuid().optional(),
  acquiredAt: text,
  supplier: text,
  extra: z.array(extra).max(23),
});
export const reviewAllocationSchema = allocationDraftSchema.extend(destination);
export type AllocationDraft = z.infer<typeof allocationDraftSchema>;
export type ReviewAllocation = z.infer<typeof reviewAllocationSchema>;
type Group = z.infer<typeof extra>;
export const emptyGroup: Group = {
  storageLocationId: "",
  position: "",
  quantity: "1",
  needsPutAway: false,
  reserved: false,
  reservedFor: "",
  volumeMl: "",
  lotCode: "",
  barcode: "",
  bottleNumber: "",
  notes: "",
};

export function initialAllocation({
  deliveryId,
  acquiredAt,
  supplier,
}: {
  readonly deliveryId?: string | null | undefined;
  readonly acquiredAt?: string | null | undefined;
  readonly supplier?: string | null | undefined;
}): AllocationDraft {
  return {
    deliveryId: deliveryId ?? undefined,
    acquiredAt: acquiredAt ?? "",
    supplier: supplier ?? "",
    needsPutAway: false,
    reserved: false,
    reservedFor: "",
    extra: [],
  };
}

function splitDestination(
  group: Pick<
    ReviewAllocation,
    "storageLocationId" | "position" | "reserved" | "reservedFor" | "needsPutAway"
  >,
) {
  return {
    storageLocationId: group.storageLocationId || null,
    ...(group.storageLocationId !== "" && group.position.trim() !== ""
      ? { positionHint: group.position }
      : {}),
    ...(group.storageLocationId === "" && group.needsPutAway ? { needsPutAway: true } : {}),
    ...(group.reserved ? { reservedFor: group.reservedFor.trim() || "Reserved" } : {}),
  };
}

function extraSplit(group: Group) {
  const count = validateBottleQuantity(group.quantity);
  const bottle = {
    ...(group.volumeMl.trim() === ""
      ? {}
      : { volumeMl: parseOptionalVolumeMl(group.volumeMl) ?? Number.NaN }),
    ...(group.lotCode.trim() === "" ? {} : { lotCode: group.lotCode }),
    ...(group.barcode.trim() === "" ? {} : { barcode: group.barcode }),
    ...(group.bottleNumber.trim() === "" ? {} : { bottleNumber: group.bottleNumber }),
    ...(group.notes.trim() === "" ? {} : { notes: group.notes }),
  };
  return {
    quantity: count.ok ? count.value : 0,
    ...splitDestination(group),
    ...(Object.keys(bottle).length === 0 ? {} : { bottle }),
  };
}

export type PreparedAllocation = {
  readonly remaining: number;
  readonly total: number;
  readonly allocation?: Allocation;
  readonly problem?: string;
};

// Both inline entry and the detailed editor must rebuild the same splits on retry.
export function manualAllocation(
  allocation: AllocationDraft,
  form: Pick<ReviewAllocation, "quantity" | "storageLocationId" | "position">,
  bottleNumber: string,
  notes: string,
): { group: ReviewAllocation; plan: PreparedAllocation } {
  const group = {
    ...allocation,
    quantity: form.quantity,
    storageLocationId: form.storageLocationId,
    position: form.position,
  };
  return { group, plan: prepareAllocation(group, bottleNumber, notes) };
}

export function prepareAllocation(
  draft: ReviewAllocation,
  bottleNumber: string,
  notes: string,
  changedDestination = false,
): PreparedAllocation {
  const count = validateBottleQuantity(draft.quantity);
  if (!count.ok) return { remaining: 0, total: 0, problem: count.message };
  const total = count.value;
  const extraSplits = draft.extra.map(extraSplit);
  const remaining = total - extraSplits.reduce((sum, group) => sum + group.quantity, 0);
  const result = { remaining, total };
  if (remaining < 1)
    return {
      ...result,
      problem: "Keep at least one bottle in the first group. Reduce a split or increase the total.",
    };
  if (extraSplits.some((split) => split.quantity === 0))
    return { ...result, problem: "Enter a whole quantity from 1 to 24 for each split." };
  const { deliveryId, acquiredAt, supplier } = draft;
  const first = splitDestination(draft);
  const hasIndividualDetails = total > 1 && (bottleNumber.trim() !== "" || notes.trim() !== "");
  // Leave ordinary legacy requests unchanged, including their retry fingerprints.
  if (
    deliveryId === undefined &&
    !changedDestination &&
    acquiredAt === "" &&
    supplier.trim() === "" &&
    extraSplits.length === 0 &&
    first.needsPutAway !== true &&
    first.reservedFor === undefined &&
    !hasIndividualDetails
  )
    return result;
  const parsed = allocationSchema.safeParse({
    deliveryId,
    acquiredAt: acquiredAt || undefined,
    supplier: supplier.trim() || undefined,
    splits: [{ quantity: remaining, ...first }, ...extraSplits],
  });
  if (!parsed.success) return { ...result, problem: allocationError(parsed.error) };
  const problem = allocationProblem(parsed.data, total, { bottleNumber, notes });
  return problem === undefined ? { ...result, allocation: parsed.data } : { ...result, problem };
}

function allocationError(error: z.ZodError) {
  const issue = error.issues[0];
  const problem =
    issue?.path.includes("volumeMl") === true
      ? "Enter a size from 1 to 30,000 mL for each split, or leave it blank."
      : issue?.path.includes("acquiredAt") === true
        ? "Enter a valid acquisition date as YYYY-MM-DD."
        : `Check ${issue?.path.join(" ") ?? "the split"}. ${issue?.message ?? ""}`;
  return problem;
}
