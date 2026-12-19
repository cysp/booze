import { additionReceipts, type BoozeDatabase } from "@chikachow/booze-db";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";

export type AdditionOperation = {
  readonly userId: string;
  readonly kind: "bottles" | "capture";
  readonly operationId: string;
  readonly siteId: string;
  readonly fingerprint: string;
};

export async function getAdditionReceipt<Result>(
  database: BoozeDatabase,
  operation: AdditionOperation,
  resultSchema: z.ZodType<Result>,
): Promise<Result | undefined> {
  const [receipt] = await database
    .select()
    .from(additionReceipts)
    .where(
      and(
        eq(additionReceipts.userId, operation.userId),
        eq(additionReceipts.kind, operation.kind),
        eq(additionReceipts.operationId, operation.operationId),
      ),
    )
    .limit(1);
  if (receipt === undefined) return undefined;
  if (receipt.siteId !== operation.siteId || receipt.fingerprint !== operation.fingerprint) {
    throw new HTTPException(409, {
      message: "This addition ID was already used with different details. Start a new addition.",
    });
  }
  return resultSchema.parse(JSON.parse(receipt.resultJson));
}

export function additionReceiptStatement(
  database: BoozeDatabase,
  operation: AdditionOperation,
  result: unknown,
  condition?: SQL,
): Parameters<BoozeDatabase["batch"]>[0][number] {
  // A false condition must abort the whole batch. Skipping the INSERT would
  // leave the following stock writes without a durable receipt.
  const json = JSON.stringify(result);
  return database.insert(additionReceipts).values({
    ...operation,
    resultJson: condition === undefined ? json : sql`case when ${condition} then ${json} end`,
  });
}
