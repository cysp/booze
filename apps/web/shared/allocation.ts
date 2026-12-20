import { z } from "zod";
import { bottleInputSchema, bottleQuantitySchema, type BottleInput } from "./catalogue-inputs.ts";
import { deliveryFieldsSchema } from "./delivery.ts";
import { entityIdSchema } from "./entity-id.ts";

const splitSchema = z.strictObject({
  quantity: bottleQuantitySchema,
  storageLocationId: entityIdSchema.nullable(),
  positionHint: z.string().trim().max(120).optional(),
  needsPutAway: z.boolean().optional(),
  reservedFor: z.string().trim().min(1).max(160).optional(),
  bottle: bottleInputSchema.strict().optional(),
});

export const allocationSchema = z.strictObject({
  ...deliveryFieldsSchema.shape,
  splits: z.array(splitSchema).min(1).max(24),
});

export type Allocation = z.infer<typeof allocationSchema>;

export function allocationProblem(
  allocation: Allocation,
  quantity: number,
  bottle: BottleInput,
): string | undefined {
  const numbers = new Set([bottle.bottleNumber?.trim()]);
  if (allocation.splits.reduce((sum, split) => sum + split.quantity, 0) !== quantity)
    return "The split quantities must add up to the total.";
  for (const [index, split] of allocation.splits.entries()) {
    const problem = placementProblem(split);
    if (problem !== undefined) return problem;
    if (index === 0 && split.bottle !== undefined)
      return "Use the main bottle details for the first group.";
    const number = split.bottle?.bottleNumber ?? "";
    if (split.quantity > 1 && [number, split.bottle?.notes].some(Boolean))
      return "Split out one bottle for an individual number or note.";
    if (number !== "") {
      if (numbers.has(number)) return "Use each bottle number only once in this addition.";
      numbers.add(number);
    }
  }
  return undefined;
}

export function placementProblem(split: {
  readonly storageLocationId: string | null;
  readonly positionHint?: string | null | undefined;
  readonly needsPutAway?: boolean | undefined;
}): string | undefined {
  if (split.storageLocationId === null && (split.positionHint ?? "") !== "")
    return "Choose a location before adding a position note.";
  if (split.storageLocationId !== null && split.needsPutAway === true)
    return "Choose a location or leave the bottles for putting away.";
  return undefined;
}
