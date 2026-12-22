import { z } from "zod";
import { wineOptionSchema } from "./wine-options.ts";

export const drinkingWindowSchema = z
  .strictObject({
    drinkFromYear: z.number().int().min(1800).max(2200).nullable(),
    drinkToYear: z.number().int().min(1800).max(2200).nullable(),
  })
  .refine(
    ({ drinkFromYear, drinkToYear }) =>
      drinkFromYear === null || drinkToYear === null || drinkFromYear <= drinkToYear,
    { message: "drinkFromYear must be less than or equal to drinkToYear" },
  );

// Browser edits originate from a wine detail, never a filtered stock count.
// Earlier years may be outside today's entry limits and remain comparable.
export const windowExpectationSchema = wineOptionSchema.unwrap().required().extend({
  drinkFromYear: z.number().nullable(),
  drinkToYear: z.number().nullable(),
  bottleCount: z.number().int().nonnegative(),
});
export type WindowExpectation = z.infer<typeof windowExpectationSchema>;
export const windowUpdateSchema = z.strictObject({
  expected: windowExpectationSchema,
  window: drinkingWindowSchema,
});
