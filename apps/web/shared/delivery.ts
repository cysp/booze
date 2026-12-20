import { z } from "zod";

const count = z.number().int().nonnegative();
export const deliveryProgressSchema = z.object({
  deliveryId: z.uuid(),
  added: count,
  pending: count,
  putAway: count,
});
export const deliveryFieldsSchema = z.object({
  deliveryId: z.uuid().optional(),
  acquiredAt: z.iso.date().optional(),
  supplier: z.string().trim().min(1).max(160).optional(),
});
