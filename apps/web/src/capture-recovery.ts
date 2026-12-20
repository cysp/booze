import { wineOptionSchema } from "../shared/wine-options.ts";
import { z } from "zod";
import type { CaptureSummary } from "../shared/capture-read-resources.ts";
import { reviewAllocationSchema, type ReviewAllocation } from "./allocation-draft.ts";
import type { ReviewDraft } from "./CaptureReview.tsx";
import type { CaptureFormState } from "./inventory-model.ts";
import { storedAdditionId } from "./useAdditionOperation.ts";
import { deletePhotos, loadPhotos, savePhotos } from "./capture-photo-store.ts";

export type ReviewEdit = {
  readonly summary: CaptureSummary;
  readonly allocation?: ReviewAllocation | undefined;
  readonly draft: ReviewDraft;
  readonly savedDraft: ReviewDraft;
  readonly revision: number;
  readonly pending: boolean;
};

const text = z.string();
const selection = z.object({
  id: z.uuid(),
  detailsOnly: z.boolean().optional(),
  operationId: text.optional(),
  reselect: z.boolean().optional(),
  form: z
    .object({
      siteId: text,
      site: text,
      storageLocationId: text,
      location: text,
      position: text,
      quantity: text,
      search: text.optional(),
      description: text.optional(),
      wine: wineOptionSchema.optional(),
      delivery: z
        .object({
          deliveryId: z.uuid(),
          acquiredAt: z.iso.date().optional(),
          supplier: text.optional(),
        })
        .optional(),
    })
    .refine((form) => !form.wine || form.wine.siteId === form.siteId),
});
function photoKey(scope: string): string {
  return `booze:capture:photos:v1:${encodeURIComponent(scope)}`;
}
function reviewKey(scope: string): string {
  return `booze:capture:reviews:v1:${encodeURIComponent(scope)}`;
}

function read(key: string): unknown {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): boolean {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // Don't offer an older edit when the new one didn't fit.
    if (value !== null) write(key, null);
    return false;
  }
}

export function persistReviews(scope: string, reviews: ReadonlyMap<string, ReviewEdit>): boolean {
  const edits = [...reviews.values()].filter(
    (edit) => edit.draft !== edit.savedDraft || edit.allocation !== undefined,
  );
  return write(reviewKey(scope), edits.length > 0 ? edits : null) || edits.length === 0;
}

export async function recoverReviews(
  scope: string,
  writable: ReadonlySet<string>,
): Promise<Map<string, ReviewEdit>> {
  const edits = new Map<string, ReviewEdit>();
  const stored = read(reviewKey(scope));
  if (!Array.isArray(stored)) return edits;
  const [{ captureSummarySchema }, { wineFields, bottleFields }] = await Promise.all([
    import("../shared/capture-read-resources.ts"),
    import("./review-fields.ts"),
  ]);
  // Preserve raw strings, including unfinished numbers, but don't let a
  // partial record turn absent facts into explicit clears.
  const wine = [...wineFields.map(([key]) => key), "vintageStatus"];
  const bottle = bottleFields.map(([key]) => key);
  const draft = z.object({
    grapeVarieties: z.array(text),
    wine: z
      .record(text, text)
      .refine(
        (fields) =>
          wine.every((key) => Object.hasOwn(fields, key)) &&
          Object.keys(fields).every(
            (key) => key === "baseName" || key === "displayName" || wine.includes(key),
          ),
      ),
    bottle: z
      .record(text, text)
      .refine(
        (fields) =>
          bottle.every((key) => Object.hasOwn(fields, key)) &&
          Object.keys(fields).length === bottle.length,
      ),
    copiedNames: z.array(z.enum(["baseName", "displayName"])),
    unresolvedNumbers: z.array(text),
  });
  const schema = z.object({
    summary: captureSummarySchema,
    allocation: reviewAllocationSchema.optional(),
    draft,
    savedDraft: draft,
    revision: z.number().int().nonnegative(),
  });
  for (const item of stored) {
    const parsed = schema.safeParse(item);
    if (parsed.success && writable.has(parsed.data.summary.siteId))
      edits.set(parsed.data.summary.id, {
        ...parsed.data,
        draft:
          JSON.stringify(parsed.data.draft) === JSON.stringify(parsed.data.savedDraft)
            ? parsed.data.savedDraft
            : parsed.data.draft,
        pending: false,
      });
  }
  return edits;
}

function readSelection(scope: string) {
  return selection.safeParse(read(photoKey(scope))).data;
}

export function storeIntakeDetails(scope: string, form: CaptureFormState): boolean {
  return write(photoKey(scope), { id: crypto.randomUUID(), detailsOnly: true, form });
}

export function clearIntakeDetails(scope: string): void {
  const saved = readSelection(scope);
  if (saved?.detailsOnly === true && saved.operationId === undefined) write(photoKey(scope), null);
}

// A stable handle across changes to quantity or location avoids re-copying
// photos. Never reattach a selection once its upload has been acknowledged.
const handles = new WeakMap<readonly File[], string | null>();

export function clearCapturePhotos(scope: string, files?: readonly File[]): void {
  const current = readSelection(scope);
  const id = files === undefined ? current?.id : handles.get(files);
  if (files !== undefined) handles.set(files, null);
  if (id === undefined || id === null) return;
  if (current?.id === id) write(photoKey(scope), null);
  if (current?.detailsOnly !== true || current.id !== id) void deletePhotos(id);
}

// Write the exact receipt identity before POST. Never restore a previously
// submitted selection as a new operation if the receipt key disappears.
export function markCapturePending(
  scope: string,
  files: readonly File[],
  operationId: string,
  form?: CaptureFormState,
): void {
  const saved = readSelection(scope);
  if (!saved || saved.id !== handles.get(files)) return;
  if (!write(photoKey(scope), { ...saved, form: form ?? saved.form, operationId }))
    clearCapturePhotos(scope, files);
}

export async function persistPhotos(
  scope: string,
  form: CaptureFormState,
  files: readonly File[],
  operationId?: string,
  reselect?: boolean,
  edited = false,
): Promise<boolean> {
  const handle = handles.get(files);
  if (handle === null) return false;
  if (files.length === 0) {
    // A failed read retains its handle. Removal and access loss create a new empty selection.
    if (handle !== undefined) return true;
    const current = readSelection(scope);
    if (current && current.detailsOnly !== true) clearCapturePhotos(scope);
    // Removing reselected bytes does not abandon an uncertain receipt.
    if (operationId !== undefined)
      return write(photoKey(scope), {
        id: crypto.randomUUID(),
        form,
        operationId,
        reselect: true,
        detailsOnly: true,
      });
    if (edited) return storeIntakeDetails(scope, form);
    if (current?.detailsOnly === true) write(photoKey(scope), null);
    return true;
  }
  if (handle === undefined) clearCapturePhotos(scope);
  else if (readSelection(scope)?.id !== handle) return false;
  const id = handle ?? crypto.randomUUID();
  if (!write(photoKey(scope), { id, form, operationId, reselect })) {
    clearCapturePhotos(scope, files);
    return false;
  }
  if (handle !== undefined) return true;
  handles.set(files, id);
  try {
    await savePhotos(id, files);
    return true;
  } catch {
    clearCapturePhotos(scope, files);
    return false;
  }
}

export async function recoverPhotos(
  scope: string,
  writable: ReadonlySet<string>,
): Promise<{
  files: readonly File[];
  form: CaptureFormState;
  operationId: string | undefined;
  reselect: boolean;
} | null> {
  const saved = readSelection(scope);
  if (!saved) return null;
  const pending = saved.operationId !== undefined;
  if (
    !writable.has(saved.form.siteId) ||
    (pending && saved.operationId !== storedAdditionId("capture", scope, saved.form.siteId))
  )
    return null;
  if (saved.detailsOnly === true)
    return { files: [], form: saved.form, operationId: saved.operationId, reselect: pending };
  try {
    const files = await loadPhotos(saved.id);
    if (readSelection(scope)?.id !== saved.id) return null;
    handles.set(files, saved.id);
    return {
      files,
      form: saved.form,
      operationId: saved.operationId,
      reselect: saved.reselect === true,
    };
  } catch {
    // A later read may succeed. Keep the original selection until it is replaced or cleared.
    const files: readonly File[] = [];
    handles.set(files, saved.id);
    return { files, form: saved.form, operationId: saved.operationId, reselect: true };
  }
}

export function hasCaptureDraft(scope: string): boolean {
  return readSelection(scope) !== undefined || read(reviewKey(scope)) !== null;
}
