import { expandIntake, reviewedSelection } from "./cellar-intake.ts";
import {
  cellarBottles,
  cellarAnnotations,
  cellarAnnotationTargets,
  cellarBeverages,
  cellarLocations,
  cellarOperations as log,
  type BoozeDatabase,
} from "@chikachow/booze-db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { additionFingerprint } from "../shared/addition-operation.ts";
import type { CellarChange } from "../shared/cellar-change.ts";

import {
  cellarPermissionGuard,
  inPersonalCellar,
  requirePersonalCellar,
  type PersonalCellar,
} from "./api/auth.ts";
import {
  ChangeError,
  calculateEffects,
  effectsKey,
  maximumActions,
  reviewEffects,
  validateActions,
  type Effect,
} from "./cellar-effects.ts";
import {
  annotationSubjects,
  cellarReader,
  maximumResultBytes,
  ProgramLimit,
  type RunProgram,
} from "./cellar-reader.ts";

import { changeFacts, mediaGuard } from "./cellar-prior.ts";

export { ChangeError };
export type WriterContext = {
  db: BoozeDatabase;
  scope: PersonalCellar;
  run: RunProgram;
  client?: "mcp" | "http";
};
type Retry = { requestFingerprint: string; inputFingerprint: string };
const receiptEffects = z.array(
  z.object({
    index: z.int().nonnegative(),
    type: z.enum(["bottle", "beverage", "location", "annotation"]),
    id: z.string(),
    before: z.record(z.string(), z.unknown()).nullable(),
  }),
);
function receipt(id: string, revision: number, effects: z.infer<typeof receiptEffects>) {
  return {
    operationId: effects.length === 0 ? null : id,
    revision: "r" + revision,
    changed: effects.length,
    created: effects.flatMap((e) =>
      e.before === null ? [{ index: e.index, type: e.type, id: e.id }] : [],
    ),
  };
}

async function recover({ db, scope }: WriterContext, retry: Retry) {
  const row = await db
    .select()
    .from(log)
    .where(
      and(
        inPersonalCellar(scope, log.siteId),
        eq(log.userId, scope.userId),
        eq(log.requestFingerprint, retry.requestFingerprint),
      ),
    )
    .get();
  if (!row) return null;
  if (row.inputFingerprint !== retry.inputFingerprint) throw new ChangeError("retryConflict");
  const effects = receiptEffects.safeParse(
    row.effectsJson === null ? [] : JSON.parse(row.effectsJson),
  );
  if (!effects.success) throw new Error("Invalid receipt");
  return receipt(row.id, row.revision ?? row.baseRevision, effects.data);
}

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
function bound(value: unknown, maximum: number) {
  const text = JSON.stringify(value);
  if (bytes(text) > maximum) throw new ChangeError("limit");
  return text;
}

// A different retry key never settles the losing request, including any
// unrelated creations. Offer only the actual winning operation and stock.
async function checkClaim({ db, scope }: Pick<WriterContext, "db" | "scope">, captureId: string) {
  const existing = await db
    .select({ id: log.id, json: log.effectsJson })
    .from(log)
    .where(and(inPersonalCellar(scope, log.siteId), eq(log.captureId, captureId)))
    .get();
  if (existing?.json !== undefined && existing.json !== null) {
    const effects = receiptEffects.parse(JSON.parse(existing.json));
    throw new ChangeError("captureClaimed", undefined, {
      operationId: existing.id,
      bottleIds: effects.filter((e) => e.type === "bottle" && e.before === null).map((e) => e.id),
    });
  }
}
async function linkSubmission(
  db: BoozeDatabase,
  scope: PersonalCellar,
  effects: Effect[],
  captureId: string | undefined,
  views: ReturnType<typeof reviewedSelection>,
  legacy?: ReturnType<typeof validateActions>,
) {
  if (captureId !== undefined) {
    await checkClaim({ db, scope }, captureId);
    let added = false;
    for (const e of effects)
      if (e.type === "bottle" && e.before === null) {
        e.captureId = captureId;
        added = true;
      }
    if (!added) throw new ChangeError("invalid");
  }
  const guard = mediaGuard(scope, effects, captureId, views, legacy);
  if (guard) {
    const [check] = await db.all<{ ok: number }>(sql`select ${guard} as ok`);
    if (check?.ok !== 1) throw new ChangeError("unavailable");
  }
  return guard;
}

function claimOf(request: CellarChange) {
  if ("intake" in request)
    return !request.intake.saveForLater && request.intake.proposal.intent === "add"
      ? request.intake.captureId
      : undefined;
  return request.captureId;
}
function linkReview(effects: Effect[], request: CellarChange, continued: Set<string>) {
  if (
    !("intake" in request) ||
    typeof request.intake.baseReviewId !== "string" ||
    continued.size === 0
  )
    return;
  for (const effect of effects)
    if (effect.type === "bottle" && typeof effect.id === "string" && continued.has(effect.id))
      effect.continuedReviewId = request.intake.baseReviewId;
}
function browserActions(client: WriterContext["client"], request: CellarChange) {
  return client !== "mcp" && "actions" in request ? request.actions : undefined;
}
async function prepare({ db, scope, run, client }: WriterContext, request: CellarChange) {
  // Read only the requested arrays for the guest. Once targets are known, check
  // them (including private reasons) under the same authority and revision.
  const snapshot = "code" in request ? await cellarReader(db, scope)(request.datasets) : undefined;
  if (snapshot && snapshot.revision !== request.expectedRevision) throw new ChangeError("stale");
  const guided = "intake" in request ? await expandIntake({ db, scope }, request) : undefined;
  const actions = validateActions(
    "intake" in request
      ? guided?.actions
      : "actions" in request
        ? request.actions
        : await run(request.code, snapshot?.data ?? {}),
  );
  if (
    !("intake" in request) &&
    actions.some((a) => a.kind === "create" && a.type === "note" && a.fields.review !== undefined)
  )
    throw new ChangeError("invalid");
  const facts = await changeFacts(db, scope, actions, request.expectedRevision);
  const effects = calculateEffects(actions, facts.inventory);
  if (guided) linkReview(effects, request, guided.continued);
  const views = "intake" in request ? reviewedSelection(request.intake) : undefined;
  const guard = await linkSubmission(
    db,
    scope,
    effects,
    claimOf(request),
    views,
    browserActions(client, request),
  );
  const links = effects.filter(
    (e) =>
      e.type === "annotation" &&
      (e.after === null || (e.before === null && e.after.subjects.length > 0)),
  );
  if (effects.length + links.length > maximumActions) throw new ChangeError("limit");
  return {
    actions,
    effects,
    views,
    guard,
    asOf: snapshot?.asOf ?? facts.asOf,
    coverage: snapshot?.coverage ?? {},
  };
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
    if ("detach" in effect) return effect;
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
    const { locationId, beverageId } = effect.after;
    return {
      ...effect,
      id,
      after: {
        ...effect.after,
        beverageId: beverageId === null ? null : existing(beverageId),
        locationId: locationId === null ? null : existing(locationId),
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
  if ("detach" in effect) {
    const unlink = db
      .delete(cellarAnnotationTargets)
      .where(
        and(
          eq(cellarAnnotationTargets.siteId, siteId),
          eq(cellarAnnotationTargets.annotationId, id),
          inArray(cellarAnnotationTargets.beverageId, effect.detach),
        ),
      );
    if (effect.after) return [unlink];
    return [
      unlink,
      db
        .delete(cellarAnnotations)
        .where(and(eq(cellarAnnotations.siteId, siteId), eq(cellarAnnotations.id, id))),
    ];
  }
  const { after } = effect;
  const bodyJson = JSON.stringify(after.body);
  if (effect.before !== null)
    return [
      db
        .update(cellarAnnotations)
        .set({ bodyJson, withdrawnAt: after.current ? null : sql`CURRENT_TIMESTAMP` })
        .where(and(eq(cellarAnnotations.siteId, siteId), eq(cellarAnnotations.id, id))),
    ];
  const record = db
    .insert(cellarAnnotations)
    .values({ siteId, id, kind: after.kind, author: userId, bodyJson });
  if (after.subjects.length === 0) return [record];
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
  planned: Effect[],
  media: ReturnType<typeof mediaGuard>,
) {
  const { siteId, userId } = scope;
  const effects = resolve(planned);
  const id = crypto.randomUUID();
  const base = Number(request.expectedRevision.slice(1));
  const revision = effects.length === 0 ? null : base + 1;
  const result = receipt(id, revision ?? base, effects);
  bound(result, maximumResultBytes);
  const effectsJson = effects.length === 0 ? null : bound(effects, 65536);
  // A failed prerequisite produces NULL for a NOT NULL column and aborts
  // the entire batch. No-op receipts must pass the same revision check.
  const guardedBase = sql`case when
   ${media ?? sql`1`} and
   (select coalesce(max(revision),0) from cellar_operations where site_id=${siteId})=${base}
   and not exists (
     select 1 from json_each(${effectsJson}) e
     left join cellar_bottles b on b.site_id=${siteId} and b.id=json_extract(e.value,'$.id')
     left join cellar_beverages v on v.site_id=${siteId} and v.id=json_extract(e.value,'$.id')
     left join cellar_locations l on l.site_id=${siteId} and l.id=json_extract(e.value,'$.id')
     left join cellar_annotations a on a.site_id=${siteId} and a.id=json_extract(e.value,'$.id')
     where json_type(e.value,'$.before')!='null' and case json_extract(e.value,'$.type')
     when 'annotation' then (
       a.kind is not json_extract(e.value,'$.before.kind')
       or (a.withdrawn_at is null) is not json_extract(e.value,'$.before.current')
       or json(a.body_json) is not json_extract(e.value,'$.before.body')
       or ${annotationSubjects(sql`a.site_id`, sql`a.id`)} is not json_extract(e.value,'$.before.subjects')
     )
     when 'location' then l.name is not json_extract(e.value,'$.before.name')
     when 'beverage' then v.name is not json_extract(e.value,'$.before.name') or json(v.details_json) is not json_extract(e.value,'$.before.details')
     when 'bottle' then (
       b.status is not json_extract(e.value,'$.before.status')
       or json(b.details_json) is not json_extract(e.value,'$.before.details')
       or json(b.purchase_json) is not json_extract(e.value,'$.before.purchase')
       or b.beverage_id is not json_extract(e.value,'$.before.beverageId')
       or b.bottle_number is not json_extract(e.value,'$.before.bottleNumber')
       or b.volume_ml is not json_extract(e.value,'$.before.volumeMl') or b.location_id is not json_extract(e.value,'$.before.locationId')
       or b.position is not json_extract(e.value,'$.before.position')
       or b.reserved_for is not json_extract(e.value,'$.before.reservedFor')
     ) else 1 end
   ) then ${base} end`;
  const operation = db.insert(log).values({
    id,
    siteId,
    userId,
    ...retry,
    client: client ?? "http",
    captureId: claimOf(request) ?? null,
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
  );
  await db.batch(batch);
  return result;
}

export async function previewChange(
  context: WriterContext,
  request: CellarChange,
): Promise<{
  revision: string;
  asOf: string;
  coverage: Record<string, number | undefined>;
  result: { effectsKey: string; effects: object[] };
}> {
  const { actions, effects, asOf, coverage, views } = await prepare(context, request);
  const revision = request.expectedRevision;
  const key = await effectsKey(
    context.scope,
    await additionFingerprint(request.requestId),
    revision,
    actions,
    effects,
    views,
  );
  const summary = {
    revision,
    asOf,
    coverage,
    result: { effectsKey: key, effects: reviewEffects(effects) },
  };
  if (bytes(JSON.stringify(summary)) <= maximumResultBytes) return summary;
  if ("intake" in request) {
    // Group only identical new bottles. Keep the complete effect key and
    // every original action position, including references to new releases.
    const grouped = new Map<string, number[]>();
    const compact: object[] = [];
    for (const [index, e] of effects.entries()) {
      // Guided Identify changes only beverageId. Omit unchanged stock fields,
      // preserving each exact target, source and action position.
      if (
        e.type === "bottle" &&
        e.before !== null &&
        request.intake.proposal.intent === "identify"
      ) {
        const { id, type, selection, readingId, region } = e;
        compact.push({
          index: e.index,
          id,
          type,
          selection,
          protected: e.protected,
          readingId,
          region,
          before: { beverageId: e.before.beverageId },
          after: { beverageId: e.after.beverageId },
        });
        continue;
      }
      if (e.type !== "bottle" || e.before !== null) {
        const v = summary.result.effects[index];
        if (v) compact.push(v);
        continue;
      }
      const { id: _, index: i, ...values } = e;
      const signature = JSON.stringify(values);
      const existing = grouped.get(signature);
      if (existing) existing.push(i);
      else {
        const indices = [i];
        grouped.set(signature, indices);
        compact.push({ ...values, indices });
      }
    }
    summary.result.effects = compact;
    if (bytes(JSON.stringify(summary)) <= maximumResultBytes) return summary;
    if (context.client === "mcp") throw new ProgramLimit("resultBytes");
  }
  throw new ChangeError("limit");
}

export async function writeChange(
  context: WriterContext,
  request: CellarChange,
): Promise<ReturnType<typeof receipt>> {
  const retry = {
    requestFingerprint: await additionFingerprint(request.requestId),
    inputFingerprint: await additionFingerprint(
      "intake" in request ? [context.client ?? "http", request] : request,
    ),
  };
  const previous = await recover(context, retry);
  if (previous) return previous;
  try {
    const { actions, effects, views, guard } = await prepare(context, request);
    if (
      request.expectedEffects === undefined &&
      effects.some(
        (e) =>
          e.after === null ||
          (context.client === "mcp" &&
            e.type === "annotation" &&
            "instruction" in e.after.body &&
            e.after.body.instruction === true),
      )
    )
      throw new ChangeError("reviewRequired");
    if (
      request.expectedEffects !== undefined &&
      request.expectedEffects !==
        (await effectsKey(
          context.scope,
          retry.requestFingerprint,
          request.expectedRevision,
          actions,
          effects,
          views,
        ))
    )
      throw new ChangeError("reviewChanged");
    return await commit(context, request, retry, effects, guard);
  } catch (error) {
    // A racing winner can appear between the first lookup and even the snapshot read.
    const winner = await recover(context, retry);
    if (winner) return winner;
    const captureId = claimOf(request);
    if (
      captureId !== undefined &&
      !(error instanceof ChangeError && error.message === "captureClaimed")
    )
      await checkClaim(context, captureId);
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
