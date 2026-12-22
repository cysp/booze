import { bottles, mcpToolAuditEvents } from "@chikachow/booze-db";
import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { additionFingerprint, canonicalAdditionInput } from "../shared/addition-operation.ts";
import {
  correctionResult,
  counts,
  eligible,
  type ReceiptReview,
  type Correction,
  type CorrectionResult,
} from "../shared/receiving.ts";
import { requireSitePermission } from "./api/auth.ts";
import { createBottleStatements } from "./api/catalogue.ts";
import {
  commitOperation,
  operationConstraintFailed,
  type OperationContext,
  type OperationStatement,
} from "./operation-transaction.ts";
import {
  correctionTool,
  receiptSnapshots,
  reviewReceipt,
  receiptRackGuard,
} from "./api/receipts.ts";
function conflict(): HTTPException {
  return new HTTPException(409, {
    message:
      "The receipt or stock changed. Review the current bottles before correcting the quantity.",
  });
}
async function rackGuard(
  context: OperationContext,
  { rack, siteId, change }: Correction,
): Promise<SQL> {
  if (!rack) return sql`1`;
  if (
    rack.siteId !== siteId ||
    (change.kind === "void" && change.ids.some((id) => rack.seen.includes(id)))
  )
    throw conflict();
  const guard = await receiptRackGuard(context, rack);
  if (guard === null) throw conflict();
  return guard;
}
function plan(
  context: OperationContext,
  row: ReceiptReview,
  deliveryId: string | null,
  command: Correction,
) {
  const { change, received, siteId } = command;
  const { received: previous, inStock } = counts(row);
  const difference = received - previous;
  if (difference === 0 || inStock + difference < 0) throw conflict();
  let ids: string[];
  let guard: SQL | undefined;
  let statements: OperationStatement[];
  if (change.kind === "add") {
    if (difference < 0 || previous !== row.members.length) throw conflict();
    const creation = createBottleStatements({
      database: context.database,
      siteId,
      wineVintageId: row.wineVintageId,
      quantity: difference,
      storageLocationId: change.storageLocationId,
      positionHint: null,
      bottle: { volumeMl: change.volumeMl },
      allocation: {
        deliveryId: deliveryId ?? undefined,
        acquiredAt: row.acquiredAt ?? undefined,
        supplier: row.supplier ?? undefined,
        splits: [{ quantity: difference, storageLocationId: change.storageLocationId }],
      },
    });
    ids = [...creation.bottleIds];
    statements = creation.statements;
    guard = creation.locationsGuard;
  } else {
    ids = change.ids;
    if (
      change.kind !== (difference < 0 ? "void" : "restore") ||
      ids.length !== Math.abs(difference) ||
      row.members.filter((b) => ids.includes(b.id) && eligible(b, row, change.kind)).length !==
        ids.length
    )
      throw conflict();
    statements = [
      context.database
        .update(bottles)
        .set({
          status: difference < 0 ? "voided" : "in_stock",
          stockRevision: sql`stock_revision+1`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(inArray(bottles.id, ids)),
    ];
  }
  const result = {
    siteId,
    operationId: command.operationId,
    receiptId: row.id,
    received,
    inStock: inStock + difference,
  };
  return {
    result,
    statements,
    guard: guard ?? sql`1`,
    outcome: {
      ...result,
      previous,
      reason: command.reason,
      ids,
      added: change.kind === "add" ? ids : [],
    },
  };
}

export async function correctReceipt(
  context: OperationContext,
  command: Correction,
): Promise<CorrectionResult> {
  const { database, userId } = context;
  const { siteId, receiptId } = command;
  const access = async () =>
    requireSitePermission({ ...context, siteId, permission: "site.content.write" });
  await access();
  // One immutable event is both the correction and its acknowledgement.
  const id = "receipt:" + (await additionFingerprint([userId, command.operationId]));
  const inputJson = canonicalAdditionInput(command);
  async function replay() {
    const [existing] = await database
      .select()
      .from(mcpToolAuditEvents)
      .where(eq(mcpToolAuditEvents.id, id));
    if (!existing) return null;
    await access();
    if (
      existing.userId !== userId ||
      existing.siteId !== siteId ||
      existing.inputJson !== inputJson
    )
      throw conflict();
    return correctionResult.strip().parse(JSON.parse(existing.afterJson));
  }
  const prior = await replay();
  if (prior) return prior;
  const query = receiptSnapshots(userId, receiptId);
  try {
    const [snapshot] = await database.all<{ facts: string }>(query);
    if (!snapshot) throw conflict();
    const row = await reviewReceipt(snapshot.facts);
    if (row.siteId !== siteId || row.id !== receiptId || row.revision !== command.revision)
      throw conflict();
    const { deliveryId } = z
      .object({ deliveryId: z.string().nullable() })
      .parse(JSON.parse(snapshot.facts));
    const { guard, statements, result, outcome } = plan(context, row, deliveryId, command);
    const rack = await rackGuard(context, command);
    // Compare the complete projection inside the write transaction. A stale
    // review must abort every statement, including a supplementary addition.
    await commitOperation(context, siteId, [
      database.insert(mcpToolAuditEvents).values({
        id,
        userId,
        siteId,
        toolName: correctionTool,
        targetKind: "receipt",
        targetMcpId: receiptId,
        targetPersistedId: receiptId,
        inputJson,
        beforeJson: sql`case when (${rack}) and (${guard}) and (select facts from (${query}))=${snapshot.facts} then ${snapshot.facts} end`,
        afterJson: JSON.stringify(outcome),
        affectedRecordCount: outcome.ids.length,
      }),
      ...statements,
    ]);
    return result;
  } catch (error) {
    const committed = await replay();
    if (committed) return committed;
    if (
      operationConstraintFailed(
        error,
        "NOT NULL constraint failed: mcp_tool_audit_events.before_json",
      )
    )
      throw conflict();
    throw error;
  }
}
