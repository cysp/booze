import { z } from "zod";
import { entityIdSchema as id } from "./entity-id.ts";
import { readPageSchema } from "./read-pagination.ts";

const quantity = z.number().int().min(0).max(24);
const text = z.string().nullable();
const member = z.object({
  id,
  wineVintageId: id,
  status: z.string(),
  stockRevision: z.number().int(),
  storageLocationId: text,
  positionHint: text,
  needsPutAway: z.boolean(),
  reservedFor: text,
  volumeMl: z.number().int(),
  bottleNumber: text,
  barcode: text,
  lotCode: text,
  notes: text,
});
export type ReceiptMember = z.infer<typeof member>;
export const receiptFacts = z.object({
  id,
  siteId: id,
  wineVintageId: id,
  wine: z.string(),
  supplier: text,
  acquiredAt: text,
  recordedAt: z.string(),
  original: quantity,
  captureId: text,
  members: z.array(member).min(1).max(24),
  corrections: z.array(
    z.object({
      recordedAt: z.string(),
      previous: quantity,
      received: quantity,
      reason: z.string(),
      ids: z.array(id),
    }),
  ),
});
export const receiptReview = receiptFacts.extend({ revision: id });
export type ReceiptReview = z.infer<typeof receiptReview>;
export const receiptPage = readPageSchema.extend({ data: z.array(receiptReview) });
const rackReview = z.strictObject({
  siteId: id,
  rackId: id,
  seen: z.array(id),
  stockKey: id,
});
export type ReceiptRack = z.infer<typeof rackReview>;
const correctionInput = z.strictObject({
  operationId: z.uuid(),
  siteId: id,
  receiptId: id,
  rack: rackReview.optional(),
  revision: id,
  received: quantity,
  reason: z.enum(["count", "duplicate", "mistake"]),
  change: z.union([
    z.strictObject({ kind: z.enum(["void", "restore"]), ids: z.array(id).min(1).max(24) }),
    z.strictObject({
      kind: z.literal("add"),
      volumeMl: z.number().int().positive().max(30000),
      storageLocationId: id.nullable(),
    }),
  ]),
});
export type Correction = z.infer<typeof correctionSchema>;
export const correctionSchema = correctionInput.refine(({ change, reason, received }) => {
  if (reason === "mistake") return change.kind === "restore";
  if (reason === "duplicate") return change.kind === "void" && received === 0;
  return true;
}, "Correction reason does not match the change.");
export const correctionResult = correctionInput
  .pick({ siteId: true, operationId: true, receiptId: true, received: true })
  .extend({ inStock: quantity });
export type CorrectionResult = z.infer<typeof correctionResult>;

export function counts({ members }: Pick<ReceiptReview, "members">): {
  received: number;
  inStock: number;
} {
  return {
    received: members.filter((b) => b.status !== "voided").length,
    inStock: members.filter((b) => b.status === "in_stock").length,
  };
}
export function eligible(
  row: ReceiptMember,
  receipt: ReceiptReview,
  kind: "void" | "restore",
): boolean {
  return (
    row.wineVintageId === receipt.wineVintageId &&
    row.status === (kind === "void" ? "in_stock" : "voided")
  );
}
