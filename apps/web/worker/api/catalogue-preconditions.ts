import { wineVintages } from "@chikachow/booze-db";
import { and, exists, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { wineOptionSchema, type WineOption } from "../../shared/wine-options.ts";
import type { OperationContext } from "../operation-transaction.ts";
import { authorisedWineQuery, type bottleColumns, wineColumns } from "./catalogue-projections.ts";

// Compare the values returned by the authorised reads, including normalized
// vintages and the empty string used for an unknown producer. IS matches NULL.
export function unchangedValue(
  column: (typeof bottleColumns)[keyof typeof bottleColumns] | typeof wineVintages.id,
  value: string | number | null | readonly string[],
): SQL {
  return sql`${"sql" in column ? column.sql : column} is ${Array.isArray(value) ? JSON.stringify(value) : value}`;
}

export function unchangedDestination(
  context: Pick<OperationContext, "database" | "userId">,
  siteId: string,
  wineVintageId: string | undefined,
  target: WineOption,
): SQL {
  if (target.wineVintageId !== wineVintageId || target.siteId !== siteId)
    throw new HTTPException(400, {
      message: "The expected wine must match the selected destination.",
    });
  const columns = { ...wineColumns, wineVintageId: wineVintages.id };
  const keys = wineOptionSchema.unwrap().keyof().options;
  return exists(
    authorisedWineQuery({
      ...context,
      columns: { id: wineVintages.id },
      where: and(
        ...keys.map((key) =>
          target[key] === undefined ? undefined : unchangedValue(columns[key], target[key]),
        ),
      ),
    }),
  );
}

// Only a constraint that proves rollback can let a stock write start over.
// A query wrapper can include the same text among its bound values.
export function receiptGuardFailed(
  error: unknown,
  column:
    | "addition_receipts.result_json"
    | "bottle_capture_runs.capture_id"
    | "stock_operations.after_json",
): boolean {
  const seen = new Set<Error>();
  let cause = error;
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    const match =
      /^(?:D1_ERROR: )?NOT NULL constraint failed: ([a-z_.]+)(?:: SQLITE_CONSTRAINT(?: \(extended: SQLITE_CONSTRAINT_NOTNULL\))?)?$/u.exec(
        cause.message,
      );
    if (match?.[1] === column) return true;
    cause = cause.cause;
  }
  return false;
}
