import {
  sites,
  cellarBottles,
  cellarAnnotations,
  cellarAnnotationTargets,
  cellarBeverages,
  cellarLocations,
  cellarOperations as log,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { additionFingerprint } from "../shared/addition-operation.ts";
import { maximumActions, type CellarChange, type WriteReceipt } from "../shared/cellar-change.ts";

import {
  cellarPermissionGuard,
  inPersonalCellar,
  requirePersonalCellar,
  type PersonalCellar,
} from "./api/auth.ts";
import {
  ChangeError,
  calculateEffects,
  limitError,
  validateActions,
  type Effect,
} from "./cellar-effects.ts";
import { currentRevision, maximumResultBytes } from "./cellar-reader.ts";

import { changeFacts, mediaGuard } from "./cellar-prior.ts";

export { ChangeError };
export type WriterContext = {
  db: BoozeDatabase;
  scope: PersonalCellar;
  client?: "mcp" | "http";
};
type Retry = { requestFingerprint: string; inputFingerprint: string };
const receiptEffects = z.array(
  z.object({
    index: z.int().nonnegative(),
    captureId: z.string().optional(),
    member: z.int().nonnegative().optional(),
    indirect: z.boolean().optional(),
    type: z.enum(["bottle", "beverage", "location", "annotation"]),
    id: z.string(),
    before: z.record(z.string(), z.unknown()).nullable(),
  }),
);
function receipt(
  request: CellarChange,
  id: string,
  effects: z.infer<typeof receiptEffects>,
): WriteReceipt {
  const results: WriteReceipt["results"] = request.actions.map((action) =>
    action.kind === "create" ? { created: [] } : { updated: [] },
  );
  for (const effect of effects) {
    if (effect.indirect === true) continue;
    const result = results[effect.index];
    if (!result) throw new Error("Invalid receipt");
    if ("created" in result) result.created.push(effect.id);
    else result.updated.push(effect.member ?? 0);
  }
  return { revision: effects.length > 0 ? id : request.expectedRevision, results };
}

// Anchor the whole decision in the same read that checks for a settled key.
// Only a fresh request depends on the current head. Replays always win.
async function recover({ db, scope }: WriterContext, retry: Retry, request: CellarChange) {
  const row = await db
    .select({
      head: currentRevision(scope.siteId),
      id: log.id,
      input: log.inputFingerprint,
      effects: log.effectsJson,
    })
    .from(sites)
    .leftJoin(
      log,
      and(
        eq(log.siteId, sites.id),
        eq(log.userId, scope.userId),
        eq(log.requestFingerprint, retry.requestFingerprint),
      ),
    )
    .where(inPersonalCellar(scope, sites.id))
    .get();
  if (!row) {
    await requirePersonalCellar(db, scope.subject, {
      CELLAR_OWNER_SUBJECT: scope.subject,
      CELLAR_SITE_ID: scope.siteId,
    });
    throw new ChangeError("unavailable");
  }
  if (row.id === null) return { head: row.head };
  if (row.input !== retry.inputFingerprint) throw new ChangeError("retryConflict");
  const effects = receiptEffects.parse(row.effects === null ? [] : JSON.parse(row.effects));
  return { head: row.head, saved: receipt(request, row.id, effects) };
}

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
function bound(value: unknown, maximum: number, resource: string) {
  const text = JSON.stringify(value);
  if (bytes(text) > maximum) throw limitError(resource);
  return text;
}

async function claimFor(
  { db, scope }: WriterContext,
  captureId: string,
  adding: boolean,
  newerThan?: string | null,
) {
  const existing = await db
    .select({ id: log.id, json: log.effectsJson })
    .from(log)
    .where(
      and(
        inPersonalCellar(scope, log.siteId),
        eq(log.captureId, captureId),
        typeof newerThan === "string"
          ? sql`${log.revision}>(select revision from cellar_operations where site_id=${scope.siteId} and id=${newerThan})`
          : undefined,
      ),
    )
    .get();
  if (!existing) return captureId;
  if (!adding) return null;
  const bottles = receiptEffects
    .parse(JSON.parse(existing.json ?? "[]"))
    .filter((e) => e.type === "bottle" && e.captureId === captureId);
  throw new ChangeError("captureClaimed", undefined, {
    operationId: existing.id,
    bottleIds: bottles.map((e) => e.id),
    createdCount: bottles.filter((e) => e.before === null).length,
  });
}

function checkMutationLimit(effects: Effect[]) {
  const links = effects.filter(
    (e) =>
      e.type === "annotation" &&
      ("indirect" in e || (e.before === null && e.after.subjects.length > 0)),
  );
  if (effects.length + links.length > maximumActions) throw limitError("mutations");
}

async function prepare({ db, scope }: WriterContext, request: CellarChange) {
  const { actions, captureId } = request;
  validateActions(actions);
  const inventory = await changeFacts(db, scope, actions, request.expectedRevision);
  const effects = calculateEffects(actions, inventory);
  let version;
  let used = false;
  for (const effect of effects) {
    if (effect.type !== "bottle" || effect.indirect) continue;
    const action = actions[effect.index];
    if (action?.type !== "bottle") throw new ChangeError("invalid", effect.index);
    const assignment =
      effect.after.beverageId !== null &&
      (effect.before === null || effect.before.beverageId === null);
    if (effect.readingId !== undefined && !assignment)
      throw new ChangeError("invalid", effect.index);
    if (action.selectionVersion !== undefined) {
      if (captureId === undefined || !assignment) throw new ChangeError("invalid", effect.index);
      if (version !== undefined && version !== action.selectionVersion)
        throw new ChangeError("stale", effect.index);
      version = action.selectionVersion;
    }
    if (captureId !== undefined && (effect.before === null || assignment)) {
      used = true;
      effect.captureId = captureId;
    }
  }
  if (captureId !== undefined && !used) throw new ChangeError("invalid");
  checkMutationLimit(effects);
  const guard = await mediaGuard(db, scope, effects, captureId, version);
  return { effects, guard };
}

function resolve(effects: Effect[]): Effect<string>[] {
  const ids = new Map<number, string>();
  function existing(id: Effect["id"]) {
    if (typeof id === "string") return id;
    const assigned = ids.get(id.created);
    if (assigned === undefined) throw new ChangeError("invalid");
    return assigned;
  }
  return effects.map((effect) => {
    if (effect.type === "annotation" && "indirect" in effect) return effect;
    if (effect.before === null) ids.set(effect.index, crypto.randomUUID());
    const id = existing(effect.id);
    if (effect.type === "annotation")
      return {
        ...effect,
        id,
        after: {
          ...effect.after,
          subjects: effect.after.subjects.map((s) => ({ ...s, id: existing(s.id) })),
        },
      };
    if (effect.type !== "bottle") return { ...effect, id };
    const { locationId, beverageId, ...facts } = effect.after;
    return {
      ...effect,
      id,
      after: {
        ...facts,
        ...(beverageId !== undefined && {
          beverageId: beverageId === null ? null : existing(beverageId),
        }),
        ...(locationId !== undefined && {
          locationId: locationId === null ? null : existing(locationId),
        }),
      },
    };
  });
}

function mutations(
  db: BoozeDatabase,
  scope: PersonalCellar,
  effect: Effect<string>,
): ReturnType<typeof cellarPermissionGuard>[] {
  const { siteId, userId } = scope;
  if (effect.type !== "annotation") return [mutation(db, siteId, effect)];
  const { id } = effect;
  const { after } = effect;
  let record;
  if ("indirect" in effect) {
    record = db
      .delete(cellarAnnotationTargets)
      .where(
        and(
          eq(cellarAnnotationTargets.siteId, siteId),
          eq(cellarAnnotationTargets.annotationId, id),
        ),
      );
  } else {
    const bodyJson = JSON.stringify(effect.after.body);
    if (effect.before !== null)
      return [
        db
          .update(cellarAnnotations)
          .set({ bodyJson, withdrawnAt: after.current ? null : sql`CURRENT_TIMESTAMP` })
          .where(and(eq(cellarAnnotations.siteId, siteId), eq(cellarAnnotations.id, id))),
      ];
    record = db
      .insert(cellarAnnotations)
      .values({ siteId, id, kind: after.kind, author: userId, bodyJson });
    if (after.subjects.length === 0) return [record];
  }
  const links = db.insert(cellarAnnotationTargets).values(
    after.subjects.map((s, ordinal) => ({
      siteId,
      annotationId: id,
      ordinal,
      bottleId: s.type === "bottle" ? s.id : null,
      beverageId: s.type === "beverage" ? s.id : null,
      locationId: s.type === "location" ? s.id : null,
    })),
  );
  return [record, links];
}

function mutation(
  db: BoozeDatabase,
  siteId: string,
  effect: Exclude<Effect<string>, { type: "annotation" }>,
) {
  const { id } = effect;
  if (effect.type === "location")
    return effect.before === null
      ? db.insert(cellarLocations).values({ siteId, id, ...effect.after })
      : db
          .update(cellarLocations)
          .set(effect.after)
          .where(and(eq(cellarLocations.siteId, siteId), eq(cellarLocations.id, id)));
  if (effect.after === null)
    return db
      .delete(cellarBeverages)
      .where(and(eq(cellarBeverages.siteId, siteId), eq(cellarBeverages.id, id)));
  const { details } = effect.after;
  const detailsJson = details === null ? null : JSON.stringify(details);
  if (effect.type === "beverage") {
    const fields = { name: effect.after.name, detailsJson };
    return effect.before === null
      ? db.insert(cellarBeverages).values({ siteId, id, ...fields })
      : db
          .update(cellarBeverages)
          .set(fields)
          .where(and(eq(cellarBeverages.siteId, siteId), eq(cellarBeverages.id, id)));
  }
  const {
    locationId,
    beverageId,
    volumeMl,
    bottleNumber,
    status,
    position,
    reservedFor,
    purchase,
    removal,
  } = effect.after;
  const changes = {
    locationId,
    beverageId,
    volumeMl,
    bottleNumber,
    status,
    position,
    reservedFor,
    detailsJson,
    purchaseJson: purchase === null ? null : JSON.stringify(purchase),
    removalJson: removal === null ? null : JSON.stringify(removal),
  };
  return effect.before === null
    ? db.insert(cellarBottles).values({ siteId, id, ...changes })
    : db
        .update(cellarBottles)
        .set(changes)
        .where(and(eq(cellarBottles.siteId, siteId), eq(cellarBottles.id, id)));
}

async function commit(
  { db, scope, client }: WriterContext,
  request: CellarChange,
  retry: Retry,
  { effects: planned, guard: media }: Awaited<ReturnType<typeof prepare>>,
  claim: string | null,
) {
  const { siteId, userId } = scope;
  const effects = resolve(planned);
  const id = crypto.randomUUID();
  const result = receipt(request, id, effects);
  bound(result, maximumResultBytes, "receiptBytes");
  const effectsJson = effects.length === 0 ? null : bound(effects, 65536, "effectBytes");
  // A failed prerequisite produces NULL for a NOT NULL column and aborts
  // the entire batch. No-op receipts must pass the same revision check.
  const sequence = sql`(select coalesce(max(revision),0) from cellar_operations where site_id=${siteId})`;
  const revision = effects.length === 0 ? null : sql`${sequence}+1`;
  const guardedBase = sql`case when ${media ?? sql`1`} and ${currentRevision(siteId)} is ${request.expectedRevision} then ${sequence} end`;
  const operation = db.insert(log).values({
    id,
    siteId,
    userId,
    ...retry,
    client: client ?? "http",
    captureId: claim,
    baseRevision: guardedBase,
    revision,
    effectsJson,
  });
  const statements = effects.flatMap((e) => mutations(db, scope, e));
  const guard = cellarPermissionGuard(db, scope);
  const batch = [guard, operation, ...statements] as const;
  bound(
    batch.map((statement) => statement.toSQL()),
    128 * 1024,
    "batchBytes",
  );
  await db.batch(batch);
  return result;
}

export async function writeChange(
  context: WriterContext,
  request: CellarChange,
): Promise<ReturnType<typeof receipt>> {
  const retry = {
    requestFingerprint: await additionFingerprint(request.requestId),
    inputFingerprint: await additionFingerprint(request),
  };
  const previous = await recover(context, retry, request);
  if (previous.saved) return previous.saved;
  const { captureId } = request;
  const adding = request.actions.some((a) => a.kind === "create" && a.type === "bottle");
  try {
    if (previous.head !== request.expectedRevision) throw new ChangeError("stale");
    const claim = captureId === undefined ? null : await claimFor(context, captureId, adding);
    const prepared = await prepare(context, request);
    return await commit(context, request, retry, prepared, claim);
  } catch (error) {
    // A racing winner can appear between the first lookup and even the snapshot read.
    const winner = await recover(context, retry, request);
    if (winner.saved) return winner.saved;

    if (
      captureId !== undefined &&
      (adding || winner.head !== request.expectedRevision) &&
      !(error instanceof ChangeError && error.message === "captureClaimed")
    )
      // An Identify can follow an earlier claim. Only report a competing
      // winner if it committed after this client's inspected revision.
      await claimFor(context, captureId, true, adding ? undefined : request.expectedRevision);
    if (
      operationConstraintFailed(
        error,
        "NOT NULL constraint failed: cellar_operations.base_revision",
      )
    )
      throw new ChangeError("stale");
    if (operationConstraintFailed(error, "NOT NULL constraint failed: site_memberships.role")) {
      const { subject, siteId } = context.scope;
      await requirePersonalCellar(context.db, subject, {
        CELLAR_OWNER_SUBJECT: subject,
        CELLAR_SITE_ID: siteId,
      });
    }
    throw error;
  }
}

function operationConstraintFailed(error: unknown, constraint: string): boolean {
  const seen = new Set<Error>();
  let cause = error;
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    if (cause.message.includes(constraint)) return true;
    cause = cause.cause;
  }
  return false;
}
