import type { z } from "zod";
import {
  bottleInputSchema,
  winePatchInputSchema,
  type BottleInput,
  type WinePatchInput,
} from "./catalogue-inputs.ts";
import { bottleResourceSchema, type BottleResource } from "./catalogue-resources.ts";
import { wineOptionSchema, type WineOption } from "./wine-options.ts";

// Expectations describe stored values, including legacy facts outside new-entry limits.
// Count, reviews and awards already have dedicated shared-edit preconditions.
export const expectedBottleFactsSchema = bottleResourceSchema
  .unwrap()
  .omit({
    wineBottleCount: true,
    criticReviews: true,
    awards: true,
    siteName: true,
    storageLocationName: true,
    storageLocationPath: true,
    supplier: true,
    acquiredAt: true,
    reservedFor: true,
    needsPutAway: true,
  })
  .partial()
  .required({ id: true, siteId: true, wineVintageId: true })
  .extend({ targetWine: wineOptionSchema.optional() })
  .strict();

export type ExpectedBottleFacts = z.infer<typeof expectedBottleFactsSchema>;
type Fact = Exclude<keyof ExpectedBottleFacts, "targetWine">;

type Edit = {
  readonly status?: string | undefined;
  readonly storageLocationId?: string | null | undefined;
  readonly positionHint?: string | undefined;
  readonly bottle?: BottleInput | undefined;
  readonly wine?: WinePatchInput | undefined;
  readonly expectedLinkedBottleIds?: readonly string[] | undefined;
  readonly wineEditScope?: "shared" | "bottle" | undefined;
};

const wineIdentity = [
  "wineryName",
  "brandName",
  "baseName",
  "designation",
  "displayName",
  "appellation",
  "region",
  "grapeVarieties",
] as const;

// Both ends of each coupled fact must still match. A new wine cloned from
// this bottle depends on all its source facts, even those omitted from a patch.
export function expectedBottleFields(action: Edit | "delete"): ReadonlySet<Fact> {
  const deleting = action === "delete";
  const patch = deleting ? {} : action;
  const fields = new Set<Fact>(["id", "siteId", "wineVintageId"]);
  const moving = patch.storageLocationId !== undefined || patch.positionHint !== undefined;
  if (deleting || moving || patch.status !== undefined) fields.add("status");
  if (deleting || moving) fields.add("storageLocationId").add("positionHint");
  if (deleting) fields.add("createdAt");
  for (const key of bottleInputSchema.keyof().options) {
    if (deleting || patch.bottle?.[key] !== undefined)
      fields.add(key === "notes" ? "bottleNotes" : key);
  }
  addWineFields(
    fields,
    patch,
    deleting || patch.expectedLinkedBottleIds !== undefined || patch.wineEditScope === "bottle",
  );
  return fields;
}

function addWineFields(fields: Set<Fact>, patch: Edit, includeIdentity: boolean): void {
  const cloning = patch.wineEditScope === "bottle" && patch.wine !== undefined;
  for (const key of winePatchInputSchema.keyof().options) {
    if (cloning || patch.wine?.[key] !== undefined) fields.add(key === "notes" ? "wineNotes" : key);
  }
  if (includeIdentity || wineIdentity.some((key) => fields.has(key))) {
    for (const key of wineIdentity) fields.add(key);
    fields.add("wineryId");
  }
  if (includeIdentity || fields.has("vintageStatus") || fields.has("vintageYear"))
    fields.add("vintageStatus").add("vintageYear");
  if (fields.has("drinkFromYear") || fields.has("drinkToYear"))
    fields.add("drinkFromYear").add("drinkToYear");
  if (cloning || patch.wine?.grapeVarieties !== undefined) fields.add("grapeConstituents");
}

export function expectedBottleFacts(
  item: BottleResource,
  action: Edit | "delete",
  targetWine?: WineOption,
): ExpectedBottleFacts {
  const expected: ExpectedBottleFacts = {
    id: item.id,
    siteId: item.siteId,
    wineVintageId: item.wineVintageId,
  };
  // A removal during review must retain its undo and remain read-only.
  // Add this on the client so earlier HTTP edits retain their existing contract.
  if (action !== "delete" && action.wineEditScope !== undefined) expected.status = item.status;
  for (const key of expectedBottleFields(action)) Object.assign(expected, { [key]: item[key] });
  if (
    item.stockRevision !== undefined &&
    (action === "delete" ||
      action.status !== undefined ||
      action.storageLocationId !== undefined ||
      action.positionHint !== undefined)
  )
    expected.stockRevision = item.stockRevision;
  if (targetWine !== undefined) expected.targetWine = targetWine;
  return expected;
}
