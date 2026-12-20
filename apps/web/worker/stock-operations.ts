// oxlint-disable import/max-dependencies -- Stock selection and the atomic receipt use the same inventory and operation modules as the ID routes.
import { bottleLocations, bottles, stockOperations } from "@chikachow/booze-db";
import { and, eq, or, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { canonicalAdditionInput } from "../shared/addition-operation.ts";
import {
  stockCommandSchema,
  type RackPreview,
  type StockAction,
  type StockCommand,
  type StockLine,
  type StockReceipt,
} from "../shared/stock-actions.ts";
import { requireSitePermission } from "./api/auth.ts";
import { receiptGuardFailed } from "./api/catalogue-preconditions.ts";
import { authorisedBottleQuery } from "./api/catalogue-projections.ts";
import { inventoryLocationWhere, inventorySelection } from "./api/inventory.ts";
import { inventoryQuerySchema } from "./api/read-query-inputs.ts";
import { ordinaryBottle, stockKey, stockOrder } from "./api/stock-key.ts";
import {
  commitOperation,
  createOperationAudit,
  type OperationContext,
  type OperationStatement,
} from "./operation-transaction.ts";

const snapshot = z.object({
  id: z.string(),
  stockRevision: z.number().int(),
  wineVintageId: z.string(),
  volumeMl: z.number(),
  storageLocationId: z.string().nullable(),
  positionHint: z.string().nullable(),
  status: z.string(),
  reservedFor: z.string().nullable(),
  needsPutAway: z.boolean(),
});
type Snapshot = z.infer<typeof snapshot>;
type Candidate = Snapshot & { ordinary: number };
type Selection = {
  before: Snapshot[];
  after: Snapshot[];
  guard: SQL;
};
type ActionCommand = Extract<StockCommand, { action: StockAction }>;

// https://developers.cloudflare.com/d1/platform/limits/ caps a single row,
// including the two snapshots on both the receipt and the audit event.
// Even empty strings require two serialized objects for every moved bottle.
const maximumRowBytes = 2_000_000;
const shortestSnapshot: Snapshot = {
  id: "",
  stockRevision: 0,
  wineVintageId: "",
  volumeMl: 0,
  storageLocationId: "",
  positionHint: "",
  status: "",
  reservedFor: "",
  needsPutAway: true,
};
const rackMoveLimit = Math.floor(maximumRowBytes / (2 * JSON.stringify(shortestSnapshot).length));

function checkReceiptSize(...values: string[]) {
  // Allow for fixed UUIDs, timestamps and SQLite record headers. The audit
  // stores the first bottle ID twice, the receipt stores the request instead.
  const encoder = new TextEncoder();
  const bytes = values.reduce((sum, value) => sum + encoder.encode(value).byteLength, 0);
  if (bytes + 512 > maximumRowBytes)
    throw new HTTPException(422, {
      message: "This selection is too large. Choose fewer bottles and try again.",
    });
}

function changed(): HTTPException {
  return new HTTPException(409, {
    message: "The selected stock or location changed. Refresh and choose again.",
  });
}

function invalid(message: string): HTTPException {
  return new HTTPException(400, { message });
}

async function readOperation(context: OperationContext, operationId: string) {
  const [operation] = await context.database
    .select()
    .from(stockOperations)
    .where(
      and(eq(stockOperations.userId, context.userId), eq(stockOperations.operationId, operationId)),
    );
  return operation;
}

function receipt(command: StockCommand, quantity: number): StockReceipt {
  return { operationId: command.operationId, siteId: command.siteId, quantity };
}

export async function applyStock(
  context: OperationContext,
  input: StockCommand,
): Promise<StockReceipt> {
  const command = stockCommandSchema.parse(input);
  const { siteId, operationId } = command;
  const { database, userId } = context;
  const requestJson = canonicalAdditionInput(command);
  const authorise = async () =>
    requireSitePermission({ database, userId, siteId, permission: "site.content.write" });
  async function replay(): Promise<StockReceipt | undefined> {
    const previous = await readOperation(context, operationId);
    if (previous === undefined) return undefined;
    await authorise();
    if (previous.siteId !== siteId || previous.requestJson !== requestJson)
      throw new HTTPException(409, {
        message: "This operation ID was used with different details.",
      });
    return receipt(command, z.array(snapshot).parse(JSON.parse(previous.beforeJson)).length);
  }
  await authorise();
  const previous = await replay();
  if (previous !== undefined) return previous;
  try {
    const selection =
      "undoOf" in command
        ? await undoSelection(context, command)
        : await selectStock(context, command);
    const { before, after, guard } = selection;
    const first = before[0];
    if (first === undefined) throw changed();
    const beforeJson = JSON.stringify(before);
    const afterJson = JSON.stringify(after);
    checkReceiptSize(userId, siteId, beforeJson, afterJson, requestJson, first.id, first.id);
    const changes = after.filter(
      (row, index) => row.stockRevision !== before[index]?.stockRevision,
    );
    const changedBefore = before.filter(
      (row, index) => row.stockRevision !== after[index]?.stockRevision,
    );
    const audit = createOperationAudit({
      context,
      siteId,
      action: "undoOf" in command ? "cellar.undo_stock" : "cellar.stock_" + command.action.kind,
      targetKind: "bottle",
      targetId: changes[0]?.id ?? first.id,
      input: { operationId },
      before: sql`${JSON.stringify(changedBefore)}`,
    });
    // A failed guard must abort every subsequent write. An INSERT ... WHERE
    // alone would silently omit the receipt and still mutate the bottles.
    const destinations = sql`not exists (
      select 1 from json_each(${JSON.stringify(changes)}) target
      where json_extract(target.value, '$.storageLocationId') is not null
        and not exists (select 1 from storage_locations location
          where location.site_id = ${siteId}
            and location.id = json_extract(target.value, '$.storageLocationId'))
    )`;
    await commitOperation(context, siteId, [
      database.insert(stockOperations).values({
        userId,
        operationId,
        siteId,
        requestJson,
        beforeJson,
        undoOf: "undoOf" in command ? command.undoOf : null,
        afterJson: sql`case when (${guard}) and ${destinations} then ${afterJson} end`,
      }),
      audit.begin,
      ...writeChanges(context, siteId, selection, changes),
      audit.finish(sql`${JSON.stringify(changes)}`, sql`${changes.length}`),
    ]);
    return receipt(command, before.length);
  } catch (error) {
    // Covers a lost acknowledgement and a retry overtaken during selection.
    const committed = await replay();
    if (committed !== undefined) return committed;
    if (receiptGuardFailed(error, "stock_operations.after_json")) throw changed();
    throw error;
  }
}

function groupKey(row: Pick<Snapshot, "wineVintageId" | "storageLocationId" | "volumeMl">) {
  return JSON.stringify([row.wineVintageId, row.storageLocationId, row.volumeMl]);
}

function stockCandidates(context: OperationContext, siteId: string, where: SQL | undefined) {
  return authorisedBottleQuery({
    ...context,
    columns: {
      id: bottles.id,
      stockRevision: bottles.stockRevision,
      wineVintageId: bottles.wineVintageId,
      volumeMl: bottles.volumeMl,
      storageLocationId: bottleLocations.storageLocationId,
      positionHint: bottleLocations.positionHint,
      status: bottles.status,
      reservedFor: bottles.reservedFor,
      needsPutAway: bottles.needsPutAway,
      ordinary: sql<number>`${ordinaryBottle()}`.as("ordinary"),
    },
    where: and(where, eq(bottles.siteId, siteId), eq(bottles.status, "in_stock")),
  }).orderBy(...stockOrder());
}

export async function previewRack(
  context: OperationContext,
  siteId: string,
  rackId: string,
): Promise<RackPreview> {
  await requireSitePermission({ ...context, siteId, permission: "site.content.write" });
  const candidates = stockCandidates(
    context,
    siteId,
    eq(bottleLocations.storageLocationId, rackId),
  );
  const rows = (await candidates.limit(rackMoveLimit + 1)).map(({ resource }) => resource);
  if (rows.length === 0) throw changed();
  if (rows.length > rackMoveLimit)
    throw new HTTPException(422, { message: "Move this rack in smaller groups." });
  const before = rows.map((row) => snapshot.parse(row));
  // The actual destination is unknown until confirmation. Reject selections
  // that would exceed the limit even for the shortest destination ID.
  checkReceiptSize(
    JSON.stringify(before),
    JSON.stringify(before.map((row) => applyAction(row, { kind: "move", storageLocationId: "" }))),
  );
  return {
    line: { pick: "rack", rackId, quantity: rows.length, stockKey: await stockKey(rows) },
    wineCount: new Set(rows.map((row) => row.wineVintageId)).size,
    sizes: [...Map.groupBy(rows, (row) => row.volumeMl)]
      .map(([volumeMl, group]) => ({ volumeMl, quantity: group.length }))
      .toSorted((a, b) => a.volumeMl - b.volumeMl),
    reserved: rows.filter((row) => row.reservedFor !== null).length,
    marked: rows.filter((row) => row.ordinary === 0).length,
    positioned: rows.filter((row) => (row.positionHint ?? "") !== "").length,
  };
}

function rackSelection(context: OperationContext, command: ActionCommand, rackId: string) {
  const { siteId, action, lines } = command;
  const filters = inventoryQuerySchema
    .pick({ siteId: true, storageLocationId: true, includeNested: true, status: true })
    .strict()
    .parse(command.filters);
  if (
    lines.length !== 1 ||
    action.kind !== "move" ||
    action.storageLocationId === null ||
    action.storageLocationId === rackId ||
    filters.status !== "in_stock" ||
    (filters.siteId ?? siteId) !== siteId ||
    (filters.includeNested === undefined && (filters.storageLocationId ?? rackId) !== rackId)
  )
    throw invalid("Choose a complete rack and a different destination.");
  return stockCandidates(
    context,
    siteId,
    and(eq(bottleLocations.storageLocationId, rackId), inventoryLocationWhere(filters)),
  ).limit(rackMoveLimit + 1);
}

function selectionQuery(context: OperationContext, command: ActionCommand) {
  const { siteId, lines, action, expectedRack } = command;
  if (expectedRack) {
    const line = lines[0];
    if (
      !line ||
      lines.length !== 1 ||
      !("id" in line) ||
      Object.keys(command.filters).length > 0 ||
      !(
        (action.kind === "move" && action.storageLocationId === expectedRack.rackId) ||
        (action.kind === "remove" && action.reason === "missing")
      )
    )
      throw invalid("Check one bottle at a time against the reviewed rack.");
    // The existing commit guard replays this union. Both the exact source
    // and the complete destination must still match, even for an empty rack.
    return stockCandidates(
      context,
      siteId,
      or(eq(bottleLocations.storageLocationId, expectedRack.rackId), eq(bottles.id, line.id)),
    );
  }
  const rack = lines.find((line) => "rackId" in line);
  if (rack !== undefined) return rackSelection(context, command, rack.rackId);
  const filters = inventoryQuerySchema.strict().parse(command.filters);
  const { where } = inventorySelection(context.database, context.userId, filters, new Date());
  const matching = sql`exists (select 1 from json_each(${JSON.stringify(lines)}) line where
        json_extract(line.value, '$.id') = ${bottles.id} or (
          json_extract(line.value, '$.wineVintageId') = ${bottles.wineVintageId}
          and json_extract(line.value, '$.volumeMl') = ${bottles.volumeMl}
          and json_extract(line.value, '$.storageLocationId') is ${bottleLocations.storageLocationId}
        ))`;
  return stockCandidates(context, siteId, and(where, matching));
}

async function selectLines({ lines, action }: ActionCommand, rows: Candidate[]) {
  const groups = Map.groupBy(rows, groupKey);
  const before: Snapshot[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if ("id" in line) {
      if (lines.length !== 1 || action.kind === "count")
        throw invalid("Choose one specific bottle or a stock group.");
      const row = rows[0];
      if (row?.id !== line.id || row.stockRevision !== line.stockRevision) throw changed();
      before.push(snapshot.parse(row));
    } else if ("rackId" in line) {
      if (rows.length > rackMoveLimit)
        throw new HTTPException(422, { message: "Move this rack in smaller groups." });
      if (rows.length !== line.quantity || (await stockKey(rows)) !== line.stockKey)
        throw changed();
      return rows.map((row) => snapshot.parse(row));
    } else {
      const key = groupKey(line);
      if (seen.has(key)) throw invalid("Choose each stock group once.");
      seen.add(key);
      if (action.kind === "count" && (lines.length !== 1 || line.pick !== "all"))
        throw invalid("Count one complete stock group.");
      const group = groups.get(key);
      if (group === undefined || (await stockKey(group)) !== line.stockKey) throw changed();
      const chosen = pick(group, line, action);
      before.push(...chosen.map((row) => snapshot.parse(row)));
    }
  }
  return before;
}

async function selectStock(context: OperationContext, command: ActionCommand): Promise<Selection> {
  const candidates = selectionQuery(context, command);
  const rows = (await candidates).map(({ resource }) => resource);
  let eligible = rows;
  if (command.expectedRack) {
    const { rackId, stockKey: expectedKey } = command.expectedRack;
    const rack = rows.filter((row) => row.storageLocationId === rackId);
    if ((await stockKey(rack)) !== expectedKey) throw changed();
    const line = command.lines[0];
    eligible = rows.filter((row) => line !== undefined && "id" in line && row.id === line.id);
    if ((eligible[0]?.storageLocationId === rackId) !== (command.action.kind === "remove"))
      throw changed();
  }
  const selected = await selectLines(command, eligible);
  const before = selected.filter(
    (row) => command.action.kind !== "move" || applyAction(row, command.action) !== row,
  );
  if (before.length === 0)
    throw new HTTPException(422, { message: "These bottles are already at this destination." });
  // Reuse the authorised filter inside the transaction. Check the complete
  // group, including protected and unselected rows, even for Drink one.
  const expected = JSON.stringify(rows.map((row) => [row.id, row.stockRevision]));
  const guard = sql`with current_stock as ${candidates},
    expected as (select json_extract(value, '$[0]') as id, json_extract(value, '$[1]') as revision from json_each(${expected}))
    select (select count(*) from current_stock) = (select count(*) from expected)
    and not exists (select id, stock_revision from current_stock except select id, revision from expected)`;
  return { before, after: before.map((row) => applyAction(row, command.action)), guard };
}

function pick(
  group: Candidate[],
  line: Extract<StockLine, { wineVintageId: string }>,
  action: StockAction,
) {
  if ((line.pick === "reserved") !== (action.kind === "release"))
    throw invalid("Choose the reserved bottles to release them.");
  let chosen = group;
  if (line.pick === "reserved") chosen = group.filter((row) => row.reservedFor !== null);
  if (line.pick === "ordinary")
    chosen = group.filter((row) => row.ordinary === 1).slice(0, line.quantity);
  if (chosen.length !== line.quantity) throw changed();
  if (
    (action.kind === "drink" || action.kind === "remove") &&
    chosen.some((row) => row.reservedFor !== null)
  )
    throw new HTTPException(409, {
      message: "Select the reserved bottle individually or release its reservation.",
    });
  return chosen;
}

function applyAction(row: Snapshot, action: StockAction): Snapshot {
  const next = { ...row, stockRevision: row.stockRevision + 1 };
  switch (action.kind) {
    case "count":
      return row;
    case "drink":
    case "remove":
      return {
        ...next,
        status: action.kind === "drink" ? "consumed" : action.reason,
        reservedFor: null,
        needsPutAway: false,
      };
    case "reserve":
      if (row.reservedFor !== null) throw changed();
      return { ...next, reservedFor: action.reservedFor };
    case "release":
      if (row.reservedFor === null) throw changed();
      return { ...next, reservedFor: null };
    case "move": {
      const needsPutAway = action.needsPutAway ?? false;
      if (action.storageLocationId === row.storageLocationId && needsPutAway === row.needsPutAway)
        return row;
      return {
        ...next,
        storageLocationId: action.storageLocationId,
        positionHint: null,
        needsPutAway,
      };
    }
    default:
      throw invalid("Unknown stock action.");
  }
}

async function undoSelection(
  context: OperationContext,
  command: Extract<StockCommand, { undoOf: string }>,
): Promise<Selection> {
  const original = await readOperation(context, command.undoOf);
  if (original === undefined || original.siteId !== command.siteId || original.undoOf !== null)
    throw changed();
  const before = z.array(snapshot).parse(JSON.parse(original.afterJson));
  const restore = z.array(snapshot).parse(JSON.parse(original.beforeJson));
  const after = before.map((row, index) => {
    const prior = restore[index];
    if (prior?.id !== row.id) throw new Error("Invalid saved stock selection");
    return row.stockRevision === prior.stockRevision
      ? row
      : { ...prior, stockRevision: row.stockRevision + 1 };
  });
  // Undo concerns the changed IDs alone. It must not depend on the old
  // search or on the continued existence of unrelated stock in the group.
  const changedRows = before.filter(
    (row, index) => row.stockRevision !== after[index]?.stockRevision,
  );
  const guard = sql`not exists (
    select 1 from stock_operations where user_id = ${context.userId} and undo_of = ${command.undoOf}
  ) and not exists (
    select 1 from json_each(${JSON.stringify(changedRows)}) target
    where not exists (select 1 from bottles bottle
      where bottle.id = json_extract(target.value, '$.id')
        and bottle.site_id = ${command.siteId}
        and bottle.stock_revision = json_extract(target.value, '$.stockRevision'))
  )`;
  return { before, after, guard };
}

function writeChanges(
  context: OperationContext,
  siteId: string,
  selection: Selection,
  changes: Snapshot[],
): OperationStatement[] {
  if (changes.length === 0) return [];
  const { database } = context;
  const writes: OperationStatement[] = [
    database
      .update(bottles)
      .set({
        status: sql`json_extract(target.value, '$.status')`,
        reservedFor: sql`json_extract(target.value, '$.reservedFor')`,
        needsPutAway: sql`json_extract(target.value, '$.needsPutAway')`,
        stockRevision: sql`${bottles.stockRevision} + 1`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      // Materialise the selected IDs once. With a bare json_each join SQLite
      // scans the entire JSON document once per bottle at this site.
      .from(sql`(select value from json_each(${JSON.stringify(changes)})
        group by json_extract(value, '$.id')) as target`)
      .where(
        sql`${bottles.siteId} = ${siteId} and ${bottles.id} = json_extract(target.value, '$.id')`,
      ),
  ];
  const moved = selection.after.filter(
    (row, index) => row.storageLocationId !== selection.before[index]?.storageLocationId,
  );
  if (moved.length > 0) {
    const locations = JSON.stringify(moved);
    writes.push(
      database.delete(bottleLocations)
        .where(sql`${bottleLocations.siteId} = ${siteId} and ${bottleLocations.bottleId}
        in (select json_extract(value, '$.id') from json_each(${locations}))`),
      database.insert(bottleLocations).select(sql`
        select json_extract(value, '$.id'), ${siteId}, json_extract(value, '$.storageLocationId'),
          json_extract(value, '$.positionHint'), CURRENT_TIMESTAMP from json_each(${locations})
        where json_extract(value, '$.storageLocationId') is not null`),
    );
  }
  return writes;
}
