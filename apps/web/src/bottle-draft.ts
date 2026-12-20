import { allocationDraftSchema, type AllocationDraft } from "./allocation-draft.ts";
import { z } from "zod";
import { wineOptionSchema } from "../shared/wine-options.ts";
import type { AwardDraft } from "./bottle-metadata.ts";
import {
  initialFormState,
  type CriticReviewInput,
  type FormState,
  type SiteItem,
} from "./inventory-model.ts";
import { storedAdditionId } from "./useAdditionOperation.ts";

// Only new additions are recoverable. Keep their raw (possibly invalid or
// incomplete) fields so validation and confirmation still run on resume.
const text = z.string();
const optionalText = text.optional();
const formSchema = z.custom<FormState>(
  (form) =>
    typeof form === "object" &&
    form !== null &&
    Object.keys(initialFormState).every((key) => {
      const value: unknown = Reflect.get(form, key);
      if (key === "grapeVarieties")
        return Array.isArray(value) && value.every((part) => typeof part === "string");
      if (key === "vintageStatus")
        return value === "year" || value === "unknown" || value === "non_vintage";
      return typeof value === "string";
    }),
);
const evidence = { sourceUrl: optionalText, provenance: optionalText, notes: optionalText };
const draftSchema = z.object({
  form: formSchema,
  allocation: allocationDraftSchema.optional(),
  wine: wineOptionSchema.optional(),
  criticReviews: z.array(
    z.object({ reviewSourceName: optionalText, ratingText: text, ...evidence }),
  ),
  awards: z.array(
    z.object({
      awardName: text,
      awardLevel: text,
      awardBody: optionalText,
      awardYear: text,
      category: optionalText,
      points: text,
      ...evidence,
    }),
  ),
  operationId: text.optional(),
});

export type BottleDraft = {
  readonly form: FormState;
  readonly allocation?: AllocationDraft | undefined;
  readonly wine: z.infer<typeof wineOptionSchema> | undefined;
  readonly criticReviews: readonly CriticReviewInput[];
  readonly awards: readonly AwardDraft[];
  readonly operationId?: string;
};

function draftKey(scope: string, siteId: string): string {
  return `booze:bottle-draft:v1:${encodeURIComponent(scope)}:${encodeURIComponent(siteId)}`;
}

// Check all of this actor's drafts, including deleted sites that are no
// longer in the directory. Keep operation IDs so later retries remain safe.
export function purgeInaccessibleBottleDrafts(
  scope: string,
  writableSites: readonly SiteItem[],
): void {
  const prefix = draftKey(scope, "");
  const allowed = new Set(writableSites.map((site) => draftKey(scope, site.id)));
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix) === true && !allowed.has(key)) sessionStorage.removeItem(key);
    }
  } catch {
    // Recovery independently checks the current writable directory.
  }
}

export function clearBottleDraft(scope: string, siteId: string): void {
  try {
    sessionStorage.removeItem(draftKey(scope, siteId));
  } catch {
    // The browser may deny all access to tab storage.
  }
}

export function storeBottleDraft(scope: string, draft: BottleDraft): boolean {
  const { siteId } = draft.form;
  try {
    sessionStorage.setItem(draftKey(scope, siteId), JSON.stringify(draft));
    return true;
  } catch {
    clearBottleDraft(scope, siteId);
    return false;
  }
}

function readDraft(scope: string, siteId: string): BottleDraft | undefined {
  try {
    const parsed = draftSchema.safeParse(
      JSON.parse(sessionStorage.getItem(draftKey(scope, siteId)) ?? "null"),
    );
    if (!parsed.success) return undefined;
    const { form, wine, criticReviews, awards, operationId, allocation } = parsed.data;
    if (form.siteId !== siteId || (wine !== undefined && wine.siteId !== siteId)) return undefined;
    return {
      form,
      allocation,
      wine,
      criticReviews,
      awards,
      ...(operationId === undefined ? {} : { operationId }),
    };
  } catch {
    return undefined;
  }
}

// Mark only once the exact payload has a durable operation ID and before the
// request leaves this tab. A missing receipt key must never turn a retry into
// a fresh addition.
export function markBottleDraftSent(scope: string, siteId: string, operationId: string): void {
  const draft = readDraft(scope, siteId);
  if (draft !== undefined) storeBottleDraft(scope, { ...draft, operationId });
}

export function recoverBottleDraft(
  scope: string,
  sites: readonly SiteItem[],
): BottleDraft | undefined {
  for (const site of sites) {
    if (site.role === "viewer") continue;
    const draft = readDraft(scope, site.id);
    if (
      draft !== undefined &&
      (draft.operationId === undefined ||
        draft.operationId === storedAdditionId("bottles", scope, site.id))
    )
      return draft;
  }
  return undefined;
}
