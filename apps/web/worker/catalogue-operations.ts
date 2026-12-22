// oxlint-disable import/max-dependencies -- Complete bottle operations own wine preparation, related facts, authorization, and atomic audit.
import { retainedImports } from "./api/label-evidence.ts";
import { physicalBottle, wineBottleCount } from "./api/physical-stock.ts";
import {
  bottleLocations,
  bottles,
  criticReviews,
  grapeVarieties,
  labelExtractions,
  mcpToolAuditEvents,
  storageLocations,
  wineAwards,
  wineries,
  wineVintages,
  wineConstituents,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, eq, exists, getTableColumns, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  expectedBottleFactsSchema,
  expectedBottleFields,
  type ExpectedBottleFacts,
} from "../shared/bottle-expectations.ts";
import { wineOptionSchema } from "../shared/wine-options.ts";
import { allocationSchema } from "../shared/allocation.ts";
import { additionFingerprint, additionOperationIdSchema } from "../shared/addition-operation.ts";
import {
  bottleInputSchema,
  bottleQuantitySchema,
  wineInputSchema,
  winePatchInputSchema,
} from "../shared/catalogue-inputs.ts";
import {
  criticReviewResourceSchema,
  wineAwardResourceSchema,
} from "../shared/catalogue-resources.ts";
import { entityIdSchema } from "../shared/entity-id.ts";
import {
  changesWineIdentity,
  formatWineDisplayName,
  hasWineIdentity,
} from "../shared/wine-identity.ts";
import { additionReceiptStatement, getAdditionReceipt } from "./addition-receipts.ts";
import { requireSitePermission } from "./api/auth.ts";
import { createBottleStatements, prepareWineVintage } from "./api/catalogue.ts";
import { authorisedBottleQuery, bottleColumns } from "./api/catalogue-projections.ts";
import {
  unchangedDestination,
  unchangedValue,
  receiptGuardFailed,
} from "./api/catalogue-preconditions.ts";
import { retryCatalogueTransaction } from "./api/catalogue-transaction.ts";
import { criticReviewInputSchema, prepareCriticReviewStatements } from "./api/critic-reviews.ts";
import { optionalText } from "./api/ids.ts";
import { prepareWineAwardStatements } from "./api/wine-awards.ts";
import {
  commitOperation,
  createOperationAudit,
  operationAuditResultSchema,
  operationConstraintFailed,
  type OperationContext,
  type OperationStatement,
} from "./operation-transaction.ts";

const wineAwardInputSchema = z.object({
  id: entityIdSchema.optional(),
  awardName: z.string().trim().min(1).max(180),
  awardLevel: z.string().trim().min(1).max(80),
  awardYear: z.number().int().min(1800).max(2200).optional(),
  awardBody: z.string().trim().max(180).optional(),
  category: z.string().trim().max(180).optional(),
  points: z.number().min(0).max(1000).optional(),
  sourceUrl: z.url().trim().max(500).optional().or(z.literal("")),
  provenance: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1_000).optional(),
});

export const createBottleSchema = z.object({
  operationId: additionOperationIdSchema,
  allocation: allocationSchema.optional(),
  siteId: entityIdSchema,
  storageLocationId: entityIdSchema.nullable().optional(),
  positionHint: z.string().trim().max(120).optional(),
  quantity: bottleQuantitySchema.default(1),
  wine: wineInputSchema.optional(),
  wineVintageId: entityIdSchema.optional(),
  expectedWine: wineOptionSchema.optional(),
  allowUnidentified: z.boolean().optional(),
  bottle: bottleInputSchema.default({}),
  labelExtraction: z
    .object({
      extractedFieldsJson: z.string().trim().min(1).max(80_000),
      rawTextJson: z.string().trim().max(80_000).optional(),
      confidence: z.number().min(0).max(1).optional(),
      requiresReview: z.boolean().optional(),
    })
    .optional(),
  criticReviews: z.array(criticReviewInputSchema).max(24).optional(),
  awards: z.array(wineAwardInputSchema).max(24).optional(),
});

export const patchBottleSchema = z.object({
  expected: expectedBottleFactsSchema.optional(),
  status: z.enum(["in_stock", "consumed"]).optional(),
  storageLocationId: entityIdSchema.nullable().optional(),
  positionHint: z.string().trim().max(120).optional(),
  bottle: bottleInputSchema.optional(),
  wine: winePatchInputSchema.optional(),
  wineVintageId: entityIdSchema.optional(),
  wineEditScope: z.enum(["shared", "bottle"]).optional(),
  expectedWineVintageId: entityIdSchema.optional(),
  reviewedCaptureId: entityIdSchema.optional(),
  expectedLinkedBottleIds: z.array(entityIdSchema).min(1).readonly().optional(),
  expectedAffectedBottleCount: z.number().int().min(1).optional(),
  expectedCriticReviews: z.array(criticReviewResourceSchema).readonly().optional(),
  expectedAwards: z.array(wineAwardResourceSchema).readonly().optional(),
  allowUnidentified: z.boolean().optional(),
  labelExtraction: createBottleSchema.shape.labelExtraction,
  criticReviews: z.array(criticReviewInputSchema).max(24).optional(),
  awards: z.array(wineAwardInputSchema).max(24).optional(),
});

export const bottleAdditionResultSchema = z.object({
  allocation: allocationSchema.optional(),
  bottleIds: z.array(z.string()).min(1).readonly(),
  siteId: z.string(),
  storageLocationId: z.string().nullable(),
  wineryId: z.string().nullable(),
  wineVintageId: z.string(),
});

export const bottleOperationFactsSchema = z.object({
  bottleId: z.string(),
  siteId: z.string(),
  wineVintageId: z.string(),
  status: z.string(),
  storageLocationId: z.string().nullable(),
  positionHint: z.string().nullable(),
  reservedFor: z.string().optional(),
  needsPutAway: z.boolean().optional(),
  wineBottleCount: z.number().int().min(0).optional(),
  bottle: z.record(z.string(), z.unknown()).optional(),
  wine: z.record(z.string(), z.unknown()).optional(),
  grapeConstituents: z.array(z.record(z.string(), z.unknown())).optional(),
  criticReviews: z.array(z.record(z.string(), z.unknown())).optional(),
  awards: z.array(z.record(z.string(), z.unknown())).optional(),
  labelExtractionIds: z.array(z.string()).optional(),
});

export type BottleOperationFacts = z.infer<typeof bottleOperationFactsSchema>;
export type BottleOperationResult = {
  readonly before: BottleOperationFacts;
  readonly after: BottleOperationFacts | null;
  readonly changed: boolean;
  readonly affectedRecordCount: number;
};

export async function addBottles(
  context: OperationContext,
  input: z.infer<typeof createBottleSchema>,
): Promise<z.infer<typeof bottleAdditionResultSchema>> {
  const payload = createBottleSchema.parse(input);
  const { database, userId } = context;
  const { siteId } = payload;
  await requireSitePermission({ ...context, siteId, permission: "site.content.write" });
  const operation = {
    userId,
    kind: "bottles" as const,
    operationId: payload.operationId,
    siteId,
    fingerprint: await additionFingerprint(payload),
  };
  const replay = await getAdditionReceipt(database, operation, bottleAdditionResultSchema);
  if (replay !== undefined) {
    await requireSitePermission({ ...context, siteId, permission: "site.content.write" });
    return replay;
  }
  const destination =
    payload.expectedWine === undefined
      ? undefined
      : unchangedDestination(context, siteId, payload.wineVintageId, payload.expectedWine);
  const { allocation } = payload;
  const storageLocationId =
    allocation === undefined
      ? (payload.storageLocationId ?? null)
      : allocation.splits.every(
            (split) => split.storageLocationId === allocation.splits[0]?.storageLocationId,
          )
        ? (allocation.splits[0]?.storageLocationId ?? null)
        : null;
  if (allocation === undefined && storageLocationId !== null)
    await assertStorageLocationInSite({ database, siteId, storageLocationId });
  return retryCatalogueTransaction(async () => {
    const vintage = await prepareCreatedWine({ database, siteId, payload });
    const creation = createBottleStatements({
      allocation,
      database,
      siteId,
      wineVintageId: vintage.wineVintageId,
      storageLocationId,
      positionHint: optionalText(payload.positionHint),
      bottle: payload.bottle,
      quantity: payload.quantity,
    });
    const { bottleIds } = creation;
    const statements = [...vintage.statements, ...creation.statements];
    if (payload.labelExtraction !== undefined)
      statements.push(
        ...createLabelExtractionStatements({
          database,
          bottleIds,
          wineVintageId: vintage.wineVintageId,
          labelExtraction: payload.labelExtraction,
        }),
      );
    if (payload.criticReviews !== undefined)
      statements.push(
        ...(await prepareCriticReviewStatements({
          database,
          reviews: payload.criticReviews,
          overwriteExisting: false,
          removeMissing: false,
          siteId,
          userId,
          wineVintageId: vintage.wineVintageId,
        })),
      );
    if (payload.awards !== undefined)
      statements.push(
        ...(await prepareWineAwardStatements({
          database,
          awards: payload.awards,
          overwriteExisting: false,
          removeMissing: false,
          siteId,
          userId,
          wineVintageId: vintage.wineVintageId,
        })),
      );
    const result = {
      ...(allocation === undefined ? {} : { allocation }),
      bottleIds,
      siteId,
      storageLocationId,
      wineryId: vintage.wineryId,
      wineVintageId: vintage.wineVintageId,
    };
    const audit = createOperationAudit({
      context,
      siteId,
      action: "cellar.add_bottles",
      targetKind: "bottle",
      targetId: bottleIds[0] ?? vintage.wineVintageId,
      input: bottleAuditInput(payload),
      before: sql`'{}'`,
    });
    try {
      await commitOperation(context, siteId, [
        additionReceiptStatement(
          database,
          operation,
          result,
          and(destination, creation.locationsGuard),
        ),
        audit.begin,
        ...statements,
        audit.finish(sql`${JSON.stringify(result)}`, sql`${bottleIds.length}`),
      ]);
    } catch (error) {
      // Only a durable receipt proves an uncertain acknowledgement committed.
      const committed = await getAdditionReceipt(database, operation, bottleAdditionResultSchema);
      if (committed !== undefined) {
        await requireSitePermission({ ...context, siteId, permission: "site.content.write" });
        return committed;
      }
      if (
        creation.locationsGuard !== undefined &&
        receiptGuardFailed(error, "addition_receipts.result_json")
      )
        throw new HTTPException(422, {
          cause: error,
          message:
            "Check that each location and the selected wine are still available in this site.",
        });
      if (destination !== undefined && receiptGuardFailed(error, "addition_receipts.result_json"))
        throw selectedWineChanged(422, error);
      throw error;
    }
    return result;
  });
}

export async function editBottle(
  context: OperationContext,
  bottleId: string,
  input: z.infer<typeof patchBottleSchema>,
): Promise<BottleOperationResult> {
  const payload = patchBottleSchema.parse(input);
  return commitBottleEdit(context, bottleId, payload, "cellar.edit_bottle");
}

export async function moveBottle(
  context: OperationContext,
  bottleId: string,
  input: {
    readonly storageLocationId: string | null;
    readonly positionHint?: string | null;
    readonly expectedStockRevision?: number | undefined;
  },
): Promise<BottleOperationResult> {
  return commitBottleEdit(
    context,
    bottleId,
    {
      storageLocationId: input.storageLocationId,
      ...(input.positionHint === undefined ? {} : { positionHint: input.positionHint ?? "" }),
    },
    "cellar.set_bottle_location",
    input.expectedStockRevision,
  );
}

export async function consumeBottle(
  context: OperationContext,
  bottleId: string,
  expectedStockRevision?: number,
): Promise<BottleOperationResult> {
  return commitBottleEdit(
    context,
    bottleId,
    { status: "consumed" },
    "cellar.mark_bottle_consumed",
    expectedStockRevision,
  );
}

export async function restoreBottle(
  context: OperationContext,
  bottleId: string,
  expectedStockRevision?: number,
): Promise<BottleOperationResult> {
  return commitBottleEdit(
    context,
    bottleId,
    { status: "in_stock" },
    "cellar.restore_bottle",
    expectedStockRevision,
  );
}

async function commitBottleEdit(
  context: OperationContext,
  bottleId: string,
  payload: BottlePatch,
  action: string,
  expectedStockRevision?: number,
): Promise<BottleOperationResult> {
  const { database, userId } = context;
  const existing = await getBottleSiteAndVintage({ database, bottleId });
  const siteId = existing.siteId;
  await requireSitePermission({ ...context, siteId, permission: "site.content.write" });
  const moving = payload.storageLocationId !== undefined || payload.positionHint !== undefined;
  if (payload.storageLocationId !== undefined && payload.storageLocationId !== null)
    await assertStorageLocationInSite({
      database,
      siteId,
      storageLocationId: payload.storageLocationId,
    });
  return retryCatalogueTransaction(async () => {
    const vintage = await prepareEditedWine({ database, userId, payload, existing, bottleId });
    const audit = createOperationAudit({
      context,
      siteId,
      action,
      targetKind: "bottle",
      targetId: bottleId,
      input: {
        bottleId,
        ...bottleAuditInput(payload),
        expected: undefined,
        expectedLinkedBottleIds: undefined,
      },
      before: bottleSnapshot(bottleId, payload),
    });
    const statements: OperationStatement[] = [...vintage.statements];
    if (payload.labelExtraction !== undefined && !hasWineEdits(payload))
      statements.unshift(
        wineEditGuard({
          database,
          bottleId,
          siteId,
          expectedWineVintageId: existing.wineVintageId,
          expectedCount: undefined,
          expectedIdentity: undefined,
        }),
      );
    statements.push(
      database
        .update(bottles)
        .set(
          bottleUpdateValues(
            payload,
            vintage.wineVintageId === existing.wineVintageId ? undefined : vintage.wineVintageId,
          ),
        )
        .where(eq(bottles.id, bottleId)),
    );
    if (payload.storageLocationId === null) {
      statements.push(
        database.delete(bottleLocations).where(eq(bottleLocations.bottleId, bottleId)),
      );
    } else if (payload.storageLocationId !== undefined) {
      const positionHint =
        payload.positionHint === undefined
          ? sql`(select case when storage_location_id = ${payload.storageLocationId} then position_hint else null end from bottle_locations where bottle_id = ${bottleId})`
          : optionalText(payload.positionHint);
      statements.push(
        database
          .insert(bottleLocations)
          .values({ bottleId, siteId, storageLocationId: payload.storageLocationId, positionHint })
          .onConflictDoUpdate({
            target: bottleLocations.bottleId,
            set: {
              storageLocationId: payload.storageLocationId,
              positionHint,
              updatedAt: sql`CURRENT_TIMESTAMP`,
            },
          }),
      );
    } else if (payload.positionHint !== undefined)
      statements.push(
        database
          .update(bottleLocations)
          .set({
            positionHint: optionalText(payload.positionHint),
            updatedAt: sql`CURRENT_TIMESTAMP`,
          })
          .where(eq(bottleLocations.bottleId, bottleId)),
      );
    if (payload.labelExtraction !== undefined)
      statements.push(
        ...createLabelExtractionStatements({
          database,
          bottleIds: [bottleId],
          wineVintageId: vintage.wineVintageId,
          labelExtraction: payload.labelExtraction,
        }),
      );
    if (payload.criticReviews !== undefined)
      statements.push(
        ...(await prepareCriticReviewStatements({
          database,
          reviews: payload.criticReviews,
          siteId,
          userId,
          wineVintageId: vintage.wineVintageId,
        })),
      );
    if (payload.awards !== undefined)
      statements.push(
        ...(await prepareWineAwardStatements({
          database,
          awards: payload.awards,
          expected: payload.wineEditScope === "shared" ? payload.expectedAwards : [],
          siteId,
          userId,
          wineVintageId: vintage.wineVintageId,
        })),
      );
    try {
      const results = await commitOperation(context, siteId, [
        bottleGuard({
          database,
          bottleId,
          siteId,
          moving,
          storageLocationId: payload.storageLocationId,
          unchanged: guardEdit(context, bottleId, payload, expectedStockRevision),
        }),
        audit.begin,
        ...statements,
        audit.finish(bottleSnapshot(bottleId, payload)),
        // No-op writes must leave pending stock choices and Undo valid.
        database
          .update(bottles)
          .set({ stockRevision: sql`${bottles.stockRevision}+1` })
          .where(
            and(
              eq(bottles.id, bottleId),
              exists(
                database
                  .select({ id: mcpToolAuditEvents.id })
                  .from(mcpToolAuditEvents)
                  .where(
                    and(
                      eq(mcpToolAuditEvents.id, audit.id),
                      eq(mcpToolAuditEvents.affectedRecordCount, 1),
                    ),
                  ),
              ),
            ),
          ),
        audit.read,
      ]);
      return bottleResult(results.at(-1));
    } catch (error) {
      if (operationConstraintFailed(error, "NOT NULL constraint failed: bottles.wine_vintage_id"))
        throw new HTTPException(409, {
          message: staleWineMessage(payload),
          cause: error,
        });
      if (operationConstraintFailed(error, "NOT NULL constraint failed: bottles.site_id")) {
        if (payload.expected !== undefined) throw bottleChanged(error);
        const current = await getBottleSiteAndVintage({ database, bottleId });
        if (moving && current.status !== "in_stock")
          throw new HTTPException(400, {
            message: "Only in-stock bottles can be moved",
            cause: error,
          });
        if (payload.storageLocationId !== undefined && payload.storageLocationId !== null)
          await assertStorageLocationInSite({
            database,
            siteId,
            storageLocationId: payload.storageLocationId,
          });
        throw bottleChanged(error);
      }
      throw error;
    }
  });
}

function bottleChanged(cause?: unknown): HTTPException {
  return new HTTPException(409, {
    message:
      "The bottle or wine changed. Refresh and review the current details before trying again.",
    cause,
  });
}

export async function deleteBottle(
  context: OperationContext,
  bottleId: string,
  expected?: ExpectedBottleFacts,
): Promise<BottleOperationResult> {
  const { database } = context;
  const { siteId } = await getBottleSiteAndVintage({ database, bottleId });
  await requireSitePermission({ ...context, siteId, permission: "site.content.write" });
  const audit = createOperationAudit({
    context,
    siteId,
    action: "cellar.delete_bottle",
    targetKind: "bottle",
    targetId: bottleId,
    input: { bottleId },
    before: bottleSnapshot(bottleId),
  });
  try {
    const results = await commitOperation(context, siteId, [
      bottleGuard({
        database,
        bottleId,
        siteId,
        moving: false,
        unchanged: unchangedBottleFacts(context, bottleId, "delete", expected),
      }),
      audit.begin,
      database.delete(labelExtractions).where(eq(labelExtractions.bottleId, bottleId)),
      database.delete(bottleLocations).where(eq(bottleLocations.bottleId, bottleId)),
      database.delete(bottles).where(eq(bottles.id, bottleId)),
      audit.finish(sql`'{}'`),
      audit.read,
    ]);
    return bottleResult(results.at(-1));
  } catch (error) {
    if (operationConstraintFailed(error, "NOT NULL constraint failed: bottles.site_id"))
      throw bottleChanged(error);
    throw error;
  }
}

function bottleResult(rows: unknown): BottleOperationResult {
  const [event] = z.array(operationAuditResultSchema).parse(rows);
  if (event === undefined) throw new Error("Bottle operation did not return its committed audit");
  const after: unknown = JSON.parse(event.afterJson);
  return {
    before: bottleOperationFactsSchema.parse(JSON.parse(event.beforeJson)),
    after:
      typeof after === "object" && after !== null && Object.keys(after).length === 0
        ? null
        : bottleOperationFactsSchema.parse(after),
    changed: event.affectedRecordCount !== 0,
    affectedRecordCount: event.affectedRecordCount,
  };
}

function unchangedBlend(expected: NonNullable<ExpectedBottleFacts["grapeConstituents"]>): SQL {
  // Compare measurements as numbers, independent of JSON spelling (100 vs 100.0).
  return sql`(with observed as (select value from json_each(${JSON.stringify(expected)})),
    stored as (select g.name, c.percentage, c.blend_text from wine_constituents c
      join grape_varieties g on g.id = c.grape_variety_id
      where c.site_id = ${bottles.siteId} and c.wine_vintage_id = ${bottles.wineVintageId})
    select (select count(*) from stored) = (select count(*) from observed)
      and not exists(select * from stored except select json_extract(value,'$.name'),
        json_extract(value,'$.percentage'), json_extract(value,'$.blendText') from observed))`;
}

function guardEdit(
  context: OperationContext,
  bottleId: string,
  payload: BottlePatch,
  revision: number | undefined,
): SQL {
  const facts = unchangedBottleFacts(context, bottleId, payload, payload.expected);
  const guardReservation =
    payload.status === "consumed" && (revision ?? payload.expected?.stockRevision) === undefined;
  return sql`${facts}
    and (${revision ?? null} is null or stock_revision = ${revision ?? null})
    and (${payload.status ?? null} is null or status in ('in_stock','consumed'))
    and (${guardReservation ? 1 : 0}=0 or reserved_for is null)`;
}

function unchangedBottleFacts(
  context: OperationContext,
  bottleId: string,
  action: BottlePatch | "delete",
  expected: ExpectedBottleFacts | undefined,
): SQL {
  if (expected === undefined) return sql`1`;
  const conditions = [eq(bottles.id, bottleId)];
  const required = expectedBottleFields(action);
  for (const key of expectedBottleFactsSchema.keyof().options) {
    if (key === "targetWine") continue;
    if (expected[key] === undefined) {
      if (required.has(key))
        throw new HTTPException(400, {
          message: `Missing expected.${key}. Refresh the bottle details.`,
        });
      continue;
    }
    conditions.push(
      key === "grapeConstituents"
        ? unchangedBlend(expected[key])
        : unchangedValue(bottleColumns[key], expected[key]),
    );
  }
  const source = exists(
    authorisedBottleQuery({
      ...context,
      columns: { id: bottles.id },
      where: and(...conditions),
    }),
  );
  // Independently authorised source and destination predicates are siblings.
  // Nesting the wine query in the bottle query exceeds D1's expression depth.
  if (expected.targetWine === undefined) return source;
  return sql`${source} and ${unchangedDestination(context, expected.siteId, action === "delete" ? undefined : action.wineVintageId, expected.targetWine)}`;
}

function bottleGuard({
  database,
  bottleId,
  siteId,
  moving,
  storageLocationId,
  unchanged,
}: {
  readonly unchanged: SQL;
  readonly database: BoozeDatabase;
  readonly bottleId: string;
  readonly siteId: string;
  readonly moving: boolean;
  readonly storageLocationId?: string | null | undefined;
}): OperationStatement {
  return database
    .insert(bottles)
    .values({
      id: bottleId,
      siteId: sql`(select site_id from bottles where id = ${bottleId} and site_id = ${siteId}
      and status<>'voided' and ${unchanged}
      and (${moving ? 1 : 0} = 0 or status = 'in_stock')
      and (${storageLocationId ?? null} is null or exists (select 1 from storage_locations where id = ${storageLocationId ?? null} and site_id = ${siteId})))`,
      wineVintageId: sql`(select wine_vintage_id from bottles where id = ${bottleId})`,
    })
    .onConflictDoNothing({ target: bottles.id });
}

function bottleAuditInput(
  payload: BottlePatch | z.infer<typeof createBottleSchema>,
): Readonly<Record<string, unknown>> {
  return {
    ...payload,
    ...(payload.labelExtraction === undefined
      ? {}
      : {
          labelExtraction: {
            confidence: payload.labelExtraction.confidence ?? null,
            requiresReview: payload.labelExtraction.requiresReview ?? false,
          },
        }),
  };
}

function jsonRow(
  table:
    | typeof bottles
    | typeof wineVintages
    | typeof wineConstituents
    | typeof criticReviews
    | typeof wineAwards,
  keys?: readonly string[],
): SQL {
  const fields = Object.entries(getTableColumns(table)).filter(
    ([key]) =>
      key !== "createdAt" && key !== "updatedAt" && (keys === undefined || keys.includes(key)),
  );
  if (fields.length === 0) return sql`json_object()`;
  // D1 permits 32 arguments per function call. Aggregate key/value rows so a
  // wide wine keeps all fields, including SQL NULL, in its audit snapshot.
  const rows = fields.map(([key, column]) => sql`(${key}, ${column})`);
  return sql`(with audit_fields(name, value) as (values ${sql.join(rows, sql`, `)}) select json_group_object(name, value) from audit_fields)`;
}

function bottleSnapshot(bottleId: string, payload: BottlePatch = {}): SQL {
  const fields = [
    sql`'bottleId', ${bottles.id}`,
    sql`'siteId', ${bottles.siteId}`,
    sql`'wineVintageId', ${bottles.wineVintageId}`,
    sql`'status', ${bottles.status}`,
    sql`'storageLocationId', ${bottleLocations.storageLocationId}`,
    sql`'positionHint', ${bottleLocations.positionHint}`,
  ];
  if (payload.bottle !== undefined)
    fields.push(sql`'bottle', json(${jsonRow(bottles, Object.keys(payload.bottle))})`);
  if (hasWineEdits(payload))
    fields.push(
      sql`'wineBottleCount', ${wineBottleCount(sql`${bottles.siteId}`, sql`${bottles.wineVintageId}`)}`,
    );
  if (payload.wine !== undefined) {
    const keys = [
      ...Object.keys(payload.wine),
      "wineryId",
      "baseName",
      "displayName",
      "vintageLabel",
      "vintageYear",
      "vintageStatus",
    ];
    fields.push(sql`'wine', json(${jsonRow(wineVintages, keys)})`);
  }
  if (
    payload.wine?.grapeVarieties !== undefined ||
    (payload.wineEditScope === "bottle" && payload.wine !== undefined)
  )
    fields.push(
      sql`'grapeConstituents', json((select json_group_array(json(row_json)) from (select ${jsonRow(wineConstituents)} row_json from ${wineConstituents} where ${wineConstituents.wineVintageId} = ${bottles.wineVintageId} order by ${wineConstituents.grapeVarietyId})))`,
    );
  if (payload.criticReviews !== undefined)
    fields.push(
      sql`'criticReviews', json((select json_group_array(json(row_json)) from (select ${jsonRow(criticReviews)} row_json from ${criticReviews} where ${criticReviews.wineVintageId} = ${bottles.wineVintageId} order by ${criticReviews.id})))`,
    );
  if (payload.awards !== undefined)
    fields.push(
      sql`'awards', json((select json_group_array(json(row_json)) from (select ${jsonRow(wineAwards)} row_json from ${wineAwards} where ${wineAwards.wineVintageId} = ${bottles.wineVintageId} order by ${wineAwards.id})))`,
    );
  if (payload.labelExtraction !== undefined)
    fields.push(
      sql`'labelExtractionIds', json((select json_group_array(id) from (select id from label_extractions where bottle_id = ${bottles.id} order by id)))`,
    );
  return sql`(select json_patch(json_object(${sql.join(fields, sql`, `)}),json_object('reservedFor',${bottles.reservedFor},'needsPutAway',json(case when ${bottles.needsPutAway} then 'true' end))) from ${bottles}
    join ${wineVintages} on ${wineVintages.id} = ${bottles.wineVintageId}
    left join ${bottleLocations} on ${bottleLocations.bottleId} = ${bottles.id} where ${bottles.id} = ${bottleId})`;
}

async function getBottleSiteAndVintage({
  database,
  bottleId,
}: {
  readonly database: BoozeDatabase;
  readonly bottleId: string;
}): Promise<{ readonly siteId: string; readonly wineVintageId: string; readonly status: string }> {
  const rows = await database
    .select({
      siteId: bottles.siteId,
      wineVintageId: bottles.wineVintageId,
      status: bottles.status,
    })
    .from(bottles)
    .where(and(physicalBottle, eq(bottles.id, bottleId)))
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    throw new HTTPException(404, { message: "Bottle not found" });
  }
  return row;
}

async function assertStorageLocationInSite({
  database,
  siteId,
  storageLocationId,
}: {
  readonly database: BoozeDatabase;
  readonly siteId: string;
  readonly storageLocationId: string;
}): Promise<void> {
  const rows = await database
    .select({ id: storageLocations.id })
    .from(storageLocations)
    .where(and(eq(storageLocations.id, storageLocationId), eq(storageLocations.siteId, siteId)))
    .limit(1);

  if (rows[0] === undefined) {
    throw new HTTPException(400, { message: "Storage location is not in the bottle site" });
  }
}

function createLabelExtractionStatements({
  database,
  bottleIds,
  wineVintageId,
  labelExtraction,
}: {
  readonly database: BoozeDatabase;
  readonly bottleIds: readonly string[];
  readonly wineVintageId: string;
  readonly labelExtraction: NonNullable<z.infer<typeof createBottleSchema>["labelExtraction"]>;
}): Parameters<BoozeDatabase["batch"]>[0][number][] {
  return bottleIds.map((bottleId) =>
    database.insert(labelExtractions).values({
      id: crypto.randomUUID(),
      bottleId,
      wineVintageId,
      provider: null,
      model: null,
      rawTextJson: optionalText(labelExtraction.rawTextJson),
      extractedFieldsJson: labelExtraction.extractedFieldsJson,
      confidence: labelExtraction.confidence ?? null,
      requiresReview: labelExtraction.requiresReview ?? false,
    }),
  );
}

async function wineInputForVintage({
  database,
  wineVintageId,
}: {
  readonly database: BoozeDatabase;
  readonly wineVintageId: string;
}) {
  const rows = await database
    .select({ wine: wineVintages, wineryName: wineries.name })
    .from(wineVintages)
    .leftJoin(wineries, eq(wineVintages.wineryId, wineries.id))
    .where(eq(wineVintages.id, wineVintageId))
    .limit(1);
  const row = rows[0];
  if (row === undefined) throw new HTTPException(404, { message: "Wine vintage not found" });
  return {
    ...row.wine,
    wineryName: row.wineryName ?? "",
    vintageStatus: row.wine.vintageYear === null ? row.wine.vintageStatus : ("year" as const),
    grapeVarieties: (
      await database
        .select({ name: grapeVarieties.name })
        .from(wineConstituents)
        .innerJoin(grapeVarieties, eq(wineConstituents.grapeVarietyId, grapeVarieties.id))
        .where(eq(wineConstituents.wineVintageId, wineVintageId))
    ).map((grape) => grape.name),
    designation: row.wine.designation,
  };
}

function bottleUpdateValues(
  payload: z.infer<typeof patchBottleSchema>,
  wineVintageId: string | undefined,
) {
  return {
    ...(payload.storageLocationId === undefined ? {} : { needsPutAway: false }),
    ...(payload.status === "consumed" ? { reservedFor: null, needsPutAway: false } : {}),
    ...(payload.status === undefined ? {} : { status: payload.status }),
    ...(payload.bottle?.bottleNumber === undefined
      ? {}
      : { bottleNumber: optionalText(payload.bottle.bottleNumber) }),
    ...(payload.bottle?.volumeMl === undefined ? {} : { volumeMl: payload.bottle.volumeMl }),
    ...(payload.bottle?.barcode === undefined
      ? {}
      : { barcode: optionalText(payload.bottle.barcode) }),
    ...(payload.bottle?.lotCode === undefined
      ? {}
      : { lotCode: optionalText(payload.bottle.lotCode) }),
    ...(payload.bottle?.notes === undefined ? {} : { notes: optionalText(payload.bottle.notes) }),
    ...(wineVintageId === undefined ? {} : { wineVintageId }),
    updatedAt: sql`CURRENT_TIMESTAMP`,
  };
}

function selectedWineChanged(status: 409 | 422, cause?: unknown): HTTPException {
  return new HTTPException(status, {
    cause,
    message: "The selected wine changed. Refresh and choose the wine again before saving.",
  });
}

async function existingWine({
  database,
  siteId,
  wineVintageId,
  conflictStatus,
}: {
  readonly conflictStatus: 409 | 422 | undefined;
  readonly database: BoozeDatabase;
  readonly siteId: string;
  readonly wineVintageId: string;
}) {
  const rows = await database
    .select({ wineryId: wineVintages.wineryId })
    .from(wineVintages)
    .where(and(eq(wineVintages.siteId, siteId), eq(wineVintages.id, wineVintageId)))
    .limit(1);
  const row = rows[0];
  if (row === undefined) {
    if (conflictStatus !== undefined) throw selectedWineChanged(conflictStatus);
    throw new HTTPException(404, { message: "Wine not found in this site" });
  }
  return { wineryId: row.wineryId, wineVintageId, statements: [] };
}

// The browser sends the collection it displayed when opening an editor.
// Compare stored facts inside the same transaction that replaces those rows.
function unchangedEvidence(
  table: typeof criticReviews | typeof wineAwards,
  wineId: string,
  expected: readonly unknown[] | undefined,
): SQL {
  if (expected === undefined) return sql`1`;
  const columns = Object.entries(getTableColumns(table)).filter(
    ([key]) => key !== "createdByUserId",
  );
  const stored = sql.join(
    columns.map(([, column]) => sql`${column}`),
    sql`, `,
  );
  const observed = sql.join(
    columns.map(([key]) => sql`json_extract(value, ${"$." + key})`),
    sql`, `,
  );
  return sql`(with observed as (select value from json_each(${JSON.stringify(expected)})),
    current_rows as (select ${stored} from ${table} where ${table.wineVintageId} = ${wineId})
    select (select count(*) from current_rows) = (select count(*) from observed)
      and not exists(select * from current_rows except select ${observed} from observed))`;
}

// Count plus set inclusion proves equality even when two bottles traded
// assignments between reading the scope and committing the correction.
function reviewedScope(userId: string, existing: CurrentBottle, payload: BottlePatch): SQL {
  const ids = payload.expectedLinkedBottleIds;
  const capture = payload.reviewedCaptureId;
  if (ids === undefined && capture === undefined) return sql`1`;
  if (
    payload.wineEditScope !== "shared" ||
    payload.wine === undefined ||
    payload.expected === undefined ||
    ids === undefined ||
    ids.length !== payload.expectedAffectedBottleCount ||
    new Set(ids).size !== ids.length
  )
    throw new HTTPException(400, {
      message: "Review the linked bottles before correcting this wine.",
    });
  const { siteId, wineVintageId } = existing;
  const source =
    capture === undefined
      ? sql`1`
      : sql`exists(with ${retainedImports(userId, sql`select ${siteId},${wineVintageId}`)}
 select 1 from links where captureId=${capture} and siteId=${siteId} and wineVintageId=${wineVintageId})`;
  return sql`not exists(select id from bottles where site_id=${siteId} and wine_vintage_id=${wineVintageId} and status<>'voided'
 except select value from json_each(${JSON.stringify(ids)})) and ${source}`;
}

function wineEditGuard({
  database,
  bottleId,
  siteId,
  expectedWineVintageId,
  expectedCount,
  review,
  expectedIdentity,
  evidence,
}: {
  readonly database: BoozeDatabase;
  readonly bottleId: string;
  readonly siteId: string;
  readonly expectedWineVintageId: string;
  readonly review?: SQL;
  readonly expectedCount: number | undefined;
  readonly evidence?: Pick<BottlePatch, "expectedCriticReviews" | "expectedAwards">;
  readonly expectedIdentity: Awaited<ReturnType<typeof wineInputForVintage>> | undefined;
}) {
  // A stale selection yields NULL for a required column before the ID conflict
  // no-op, rolling back every dependent statement in the D1 batch.
  return database
    .insert(bottles)
    .values({
      id: bottleId,
      siteId,
      wineVintageId: sql`(select id from wine_vintages where id = ${expectedWineVintageId} and site_id = ${siteId}
      and exists (select 1 from bottles where id = ${bottleId} and wine_vintage_id = ${expectedWineVintageId})
      and (${expectedCount ?? null} is null or ${wineBottleCount(siteId, expectedWineVintageId)} = ${expectedCount ?? null})
      and ${review ?? sql`1`}
      and ${unchangedEvidence(criticReviews, expectedWineVintageId, evidence?.expectedCriticReviews)}
      and ${unchangedEvidence(wineAwards, expectedWineVintageId, evidence?.expectedAwards)}
      and ${expectedIdentity === undefined ? sql`1` : unchangedWineIdentity(expectedIdentity)})`,
    })
    .onConflictDoNothing({ target: bottles.id });
}

function unchangedWineIdentity(wine: Awaited<ReturnType<typeof wineInputForVintage>>) {
  // Titles and cloned composition depend on these facts as a group. Reject
  // mixed identity snapshots while allowing newer constituent measurements.
  return sql`winery_id is ${wine.wineryId} and brand_name is ${wine.brandName}
    and designation is ${wine.designation} and appellation is ${wine.appellation} and region is ${wine.region}
    and display_name is ${wine.displayName}
    and (select count(*) from wine_constituents where wine_vintage_id = ${wine.id}) = ${wine.grapeVarieties.length}
    and not exists (select 1 from wine_constituents c join grape_varieties g on c.grape_variety_id = g.id
      where c.wine_vintage_id = ${wine.id} and g.name not in (select value from json_each(${JSON.stringify(wine.grapeVarieties)})))`;
}

type BottlePatch = z.infer<typeof patchBottleSchema>;
type CurrentBottle = { readonly siteId: string; readonly wineVintageId: string };

async function prepareCreatedWine({
  database,
  siteId,
  payload,
}: {
  readonly database: BoozeDatabase;
  readonly siteId: string;
  readonly payload: z.infer<typeof createBottleSchema>;
}) {
  if (payload.wineVintageId === undefined) {
    if (payload.wine === undefined)
      throw new HTTPException(400, { message: "Enter wine details or select an existing wine" });
    requireIdentifiedWine(payload.wine, payload.allowUnidentified);
    return prepareWineVintage({ database, siteId, wine: payload.wine });
  }
  if (payload.criticReviews !== undefined || payload.awards !== undefined) {
    throw new HTTPException(400, {
      message: "Use Correct wine details to change an existing wine's reviews or awards",
    });
  }
  return existingWine({
    database,
    siteId,
    wineVintageId: payload.wineVintageId,
    conflictStatus: payload.expectedWine === undefined ? undefined : 422,
  });
}

function hasWineEdits(payload: BottlePatch): boolean {
  return (
    payload.wine !== undefined ||
    payload.wineVintageId !== undefined ||
    payload.criticReviews !== undefined ||
    payload.awards !== undefined
  );
}

function requireDisplayedEvidence(payload: BottlePatch): void {
  if (
    payload.wineEditScope === "shared" &&
    ((payload.criticReviews !== undefined && payload.expectedCriticReviews === undefined) ||
      (payload.awards !== undefined && payload.expectedAwards === undefined))
  ) {
    throw new HTTPException(409, {
      message: "Reload the bottle details before replacing shared critic reviews or awards.",
    });
  }
}

function validateWineEditScope(payload: BottlePatch, existing: CurrentBottle) {
  if (!hasWineEdits(payload)) return;
  if (payload.wineEditScope === undefined || payload.expectedWineVintageId === undefined) {
    throw new HTTPException(400, {
      message:
        "Choose Correct wine details or This bottle is a different wine before changing wine facts",
    });
  }
  if (payload.expectedWineVintageId !== existing.wineVintageId) {
    throw new HTTPException(409, { message: "This bottle's wine changed. Refresh before saving." });
  }
  if (payload.wineEditScope === "shared" && payload.expectedAffectedBottleCount === undefined) {
    throw new HTTPException(400, {
      message: "Confirm the number of bottles affected by this wine correction",
    });
  }
  requireDisplayedEvidence(payload);
  const changesMetadata = payload.criticReviews !== undefined || payload.awards !== undefined;
  if (
    payload.wineVintageId !== undefined &&
    (payload.wineEditScope !== "bottle" || payload.wine !== undefined || changesMetadata)
  ) {
    throw new HTTPException(400, {
      message: "Reassigning to an existing wine cannot also change its shared details",
    });
  }
  if (
    payload.wineEditScope === "bottle" &&
    payload.wine === undefined &&
    payload.wineVintageId === undefined &&
    changesMetadata
  ) {
    throw new HTTPException(400, {
      message:
        "Choose shared wine correction or enter the different wine's details before changing reviews or awards",
    });
  }
}

function requireIdentifiedWine(
  wine: Parameters<typeof hasWineIdentity>[0],
  allowUnidentified: boolean | undefined,
  edit?: BottlePatch,
) {
  if (!hasWineIdentity(wine) && allowUnidentified !== true) {
    // Two individually valid edits can remove the last producer or descriptor
    // together. A valid draft against the displayed identity needs comparison.
    if (edit?.expected !== undefined && hasWineIdentity({ ...edit.expected, ...edit.wine }))
      throw bottleChanged();
    throw new HTTPException(400, {
      message: "Confirm saving as unidentified wine, or enter a producer and wine details",
    });
  }
}

function correctedWineInput(
  previous: Awaited<ReturnType<typeof wineInputForVintage>>,
  updates: NonNullable<BottlePatch["wine"]>,
) {
  const identityChanged = changesWineIdentity(updates);
  const wine = {
    ...previous,
    ...updates,
    ...(identityChanged ? { displayName: updates.displayName, baseName: updates.baseName } : {}),
    ...(updates.vintageYear !== undefined && updates.vintageStatus === undefined
      ? { vintageStatus: updates.vintageYear === null ? ("unknown" as const) : ("year" as const) }
      : {}),
    wineryName: updates.wineryName ?? previous.wineryName,
  };
  if (identityChanged && optionalText(updates.displayName) === null) {
    wine.displayName = formatWineDisplayName(wine);
  }
  return wine;
}

async function prepareEditedWine({
  userId,
  database,
  payload,
  existing,
  bottleId,
}: {
  readonly database: BoozeDatabase;
  readonly payload: BottlePatch;
  readonly existing: CurrentBottle;
  readonly userId: string;
  readonly bottleId: string;
}) {
  validateWineEditScope(payload, existing);
  const review = reviewedScope(userId, existing, payload);
  const previous =
    payload.wine === undefined
      ? undefined
      : await wineInputForVintage({ database, wineVintageId: existing.wineVintageId });
  const guard = hasWineEdits(payload)
    ? [
        wineEditGuard({
          database,
          bottleId,
          siteId: existing.siteId,
          expectedWineVintageId: existing.wineVintageId,
          evidence: payload,
          review,
          expectedCount:
            payload.wineEditScope === "shared" ? payload.expectedAffectedBottleCount : undefined,
          expectedIdentity:
            payload.wineEditScope === "bottle" ||
            changesWineIdentity(payload.wine) ||
            payload.wine?.region !== undefined
              ? previous
              : undefined,
        }),
      ]
    : [];
  if (payload.wineVintageId !== undefined) {
    const target = await existingWine({
      database,
      siteId: existing.siteId,
      wineVintageId: payload.wineVintageId,
      conflictStatus: payload.expected?.targetWine === undefined ? undefined : 409,
    });
    return { ...target, statements: guard };
  }
  if (payload.wine === undefined || previous === undefined)
    return { wineVintageId: existing.wineVintageId, statements: guard };
  const wine = correctedWineInput(previous, payload.wine);
  if (payload.wineEditScope === "bottle" || changesWineIdentity(payload.wine))
    requireIdentifiedWine(wine, payload.allowUnidentified, payload);
  const vintage = await prepareWineVintage({
    database,
    siteId: existing.siteId,
    wine: {
      ...wine,
      ...(payload.wineEditScope === "bottle" && payload.wine.grapeVarieties === undefined
        ? { grapeVarieties: undefined }
        : {}),
    },
    overwriteExisting: true,
    updates: payload.wine,
    sourceWineVintageId: existing.wineVintageId,
    ...(payload.wineEditScope === "shared"
      ? { existingWineVintageId: existing.wineVintageId }
      : {}),
  });
  return { ...vintage, statements: [...guard, ...vintage.statements] };
}

function staleWineMessage(payload: BottlePatch): string {
  return payload.expectedLinkedBottleIds === undefined
    ? "The wine or affected bottle count changed. Refresh before saving."
    : "The wine, linked bottles or label evidence changed. Check the latest details.";
}
