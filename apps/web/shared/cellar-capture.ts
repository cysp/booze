import { z } from "zod";

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export const viewIds = z
  .array(z.uuid())
  .min(1)
  .max(4)
  .refine((ids) => new Set(ids).size === ids.length);
export const capturePlan = z.strictObject({
  mode: z.enum(["read", "keep"]),
  append: z.boolean(),
  version: z.uuid().nullable(),
});
export type CapturePlan = z.infer<typeof capturePlan>;
export const selection = z.strictObject({
  ids: viewIds,
  readingId: z.uuid().nullable(),
  origin: z.enum(["browser", "codex"]),
});
export const uploadReceipt = z.object({
  captureId: z.uuid(),
  evidenceIds: viewIds,
  selection: selection.optional(),
});

// Only temporary requests have a time-bound identity. Deleting a lookup
// leaves no tombstone, so an expired retry must be recognisable on its own.
export function lookupId(now = Date.now()): string {
  const time = now.toString(16).padStart(12, "0");
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + crypto.randomUUID().slice(15);
}
export function freshLookup(id: string, now = Date.now()): boolean {
  const age = now - Number.parseInt(id.slice(0, 13).replace("-", ""), 16);
  return z.uuidv7().safeParse(id).success && age >= -60000 && age <= 900000;
}

export const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const approval = z.strictObject({
  requestId: z.uuid(),
  challenge: digest,
  captureId: z.uuid().nullable(),
  purpose: z.enum(["retain", "find"]),
  plan: capturePlan,
  files: z
    .array(
      z.strictObject({
        digest,
        contentType: z.enum(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]),
        size: z.int().positive().max(MAX_PHOTO_BYTES),
      }),
    )
    .min(1)
    .max(4),
});
