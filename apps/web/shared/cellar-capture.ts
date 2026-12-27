import { z } from "zod";

export const MAX_CAPTURE_FILES = 4;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export const viewIds = z
  .array(z.uuid())
  .min(1)
  .max(MAX_CAPTURE_FILES)
  .refine((ids) => new Set(ids).size === ids.length);
export const capturePlan = z.strictObject({
  mode: z.enum(["read", "skip"]),
  append: z.boolean(),
  replaceId: z.uuid().optional(),
  version: z.uuid().nullable(),
});
export type CapturePlan = z.infer<typeof capturePlan>;
export const retain = z.strictObject({
  captureId: z.uuid(),
  version: z.uuid(),
  evidenceIds: viewIds,
  readingId: z.uuid().nullable(),
});
export const selection = z.strictObject({
  ids: viewIds,
  readingId: z.uuid().nullable(),
  origin: z.enum(["browser", "codex"]),
});
export const versionedSelection = selection.extend({ version: z.uuid() });
export const uploadReceipt = z.object({
  captureId: z.uuid(),
  evidenceIds: viewIds,
  selection: versionedSelection.optional(),
});

// Only temporary requests have a time-bound identity. Deleting a lookup
// leaves no tombstone, so an expired retry must be recognisable on its own.
export function lookupId(now = Date.now()): string {
  const time = now.toString(16).padStart(12, "0");
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + crypto.randomUUID().slice(15);
}
export function lookupWindow(id: string): { earliest: number; latest: number } {
  const timestamp = Number.parseInt(id.slice(0, 13).replace("-", ""), 16);
  return { earliest: timestamp - 60000, latest: timestamp + 900000 };
}
export function freshLookup(id: string, now = Date.now()): boolean {
  const { earliest, latest } = lookupWindow(id);
  return z.uuidv7().safeParse(id).success && earliest <= now && now <= latest;
}
