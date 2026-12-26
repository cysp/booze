// oxlint-disable import/max-dependencies -- The upload boundary combines permission, manifest, storage and launch checks.
import { z } from "zod";
import { sql, and } from "drizzle-orm";
import { cellarEvidence as evidence } from "@chikachow/booze-db";
import { additionFingerprint, contentDigest } from "../shared/addition-operation.ts";
import { approval, digest, capturePlan, freshLookup } from "../shared/cellar-capture.ts";
import { inPersonalCellar } from "./api/auth.ts";
import { readCaptureFormData } from "./api/request-body.ts";
import { photo, reservePhotos, stagePhotos, verifyManifest, retainLookup } from "./cellar-media.ts";
import { readingRequest, requestReading } from "./cellar-reading.ts";
import { dispatch, type Media } from "./cellar-media-api.ts";
import { ChangeError } from "./cellar-effects.ts";
import { requireOpen } from "./maintenance.ts";

export const prepare = z.strictObject({ prepare: approval });
export const recognise = readingRequest.required({ version: true, predecessor: true });
export const retain = z.strictObject({ retain: z.uuid() });
export const mediaCommand = z.union([retain, recognise, prepare]);
const grant = z.strictObject({
  client: z.string(),
  subject: z.string(),
  origin: z.string(),
  challenge: digest,
  expires: z.int(),
});
type Grant = z.infer<typeof grant>;
export type MediaAccess = Media & { client: string; origin: string; directUpload: boolean };

// The only authority stored alongside an unpublished batch is the challenge.
// No secret, URL, filename or bearer token enters the operation log.
export async function authorise(
  ctx: MediaAccess,
  input: z.infer<typeof mediaCommand>,
): Promise<{ requestId: string; expires: number } | { captureId: string; readingId?: string }> {
  if ("retain" in input) return retainLookup(ctx, input.retain);
  if (!("prepare" in input)) {
    if (!ctx.workflow) throw new ChangeError("unavailable");
    return requestReading(ctx, ctx.workflow, input);
  }
  if (!ctx.directUpload) throw new ChangeError("unavailable");
  return prepareGrant(ctx, input.prepare);
}
async function prepareGrant(ctx: MediaAccess, batch: z.infer<typeof approval>) {
  const { requestId, challenge, captureId, purpose, plan, files } = batch;
  if (
    (plan.mode !== "keep" && !ctx.workflow) ||
    (purpose === "find" && (captureId !== null || !freshLookup(requestId))) ||
    (captureId === null && (plan.append || plan.version !== null))
  )
    throw new ChangeError("invalid");
  const { db, scope, origin, client } = ctx;
  const fingerprint = await additionFingerprint([scope.userId, requestId]);
  const details = files.map((f) =>
    JSON.stringify(
      photo.parse({
        ...f,
        parent: captureId,
        guide: plan,
        origin: "codex",
        lookup: purpose === "find",
      }),
    ),
  );
  const { rows, lookup } = await reservePhotos(ctx, fingerprint, details, captureId, purpose, plan);
  verifyManifest(rows, details);
  if (rows.some((r) => r.withdrawnAt !== null || r.readyAt !== null))
    throw new ChangeError("unavailable");
  const now = Date.now();
  const next: Grant = { client, origin, subject: scope.subject, challenge, expires: now + 120000 };
  const [row] = await db
    .update(evidence)
    .set({ detailsJson: sql`json_set(details_json,'$.grant',json(${JSON.stringify(next)}))` })
    .where(
      and(
        lookup,
        sql`ordinal=0 and ready_at is null and withdrawn_at is null and
 (json_type(details_json,'$.grant') is null or (json_extract(details_json,'$.grant.expires')<=${now} and json_extract(details_json,'$.grant.challenge')<>${challenge}))`,
      ),
    )
    .returning();
  const current = z
    .object({ grant })
    .parse(JSON.parse((row ?? rows[0])?.detailsJson ?? "null")).grant;
  if (
    current.challenge !== challenge ||
    current.client !== client ||
    current.origin !== origin ||
    current.subject !== scope.subject ||
    current.expires <= now
  )
    throw new ChangeError("retryConflict");
  return { requestId, expires: current.expires };
}

export async function transferApproved(
  ctx: Media,
  request: Request,
  clients: string[],
): ReturnType<typeof stagePhotos> {
  const proof = request.headers.get("x-cellar-proof");
  const key = z.uuid().safeParse(request.headers.get("x-cellar-request-id"));
  if (
    !key.success ||
    proof === null ||
    !digest.safeParse(proof).success ||
    request.headers.get("content-type")?.split(";")[0] !== "multipart/form-data"
  )
    throw new ChangeError("invalid");
  const { scope, db } = ctx;
  const fingerprint = await additionFingerprint([scope.userId, key.data]);
  const challenge = await contentDigest(new TextEncoder().encode(proof));
  const authority = sql`exists(select 1 from cellar_evidence u where u.site_id=${scope.siteId} and u.request_fingerprint=${fingerprint} and u.ordinal=0 and u.ready_at is null and u.withdrawn_at is null
 and json_extract(u.details_json,'$.grant.challenge')=${challenge} and json_extract(u.details_json,'$.grant.expires')>unixepoch('subsec')*1000)`;
  const [row] = await db.all<{
    details: string;
  }>(sql`select details_json details from cellar_evidence where ${inPersonalCellar(scope, sql`site_id`)}
 and request_fingerprint=${fingerprint} and ordinal=0 and ${authority}`);
  if (!row) throw new ChangeError("unavailable");
  const approved = photo.extend({ grant, guide: capturePlan }).parse(JSON.parse(row.details));
  if (
    approved.grant.origin !== new URL(request.url).origin ||
    !clients.includes(approved.grant.client) ||
    approved.grant.subject !== scope.subject ||
    approved.grant.expires <= Date.now()
  )
    throw new ChangeError("unavailable");
  const form = await readCaptureFormData(request);
  const files = form.getAll("files");
  if ([...form.keys()].some((k) => k !== "files") || !files.every((f) => typeof f !== "string"))
    throw new ChangeError("invalid");
  await requireOpen(ctx.bucket);
  const result = await stagePhotos(
    ctx,
    key.data,
    files,
    approved.parent,
    approved.lookup ? "find" : "retain",
    approved.guide,
    { authority },
  );
  await dispatch(ctx, result.selection?.readingId);
  return result;
}
