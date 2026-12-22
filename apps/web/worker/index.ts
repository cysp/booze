// oxlint-disable import/no-default-export -- Cloudflare Worker entry point.
import { maintenance, unavailable } from "./maintenance.ts";
import { createD1Client } from "@chikachow/booze-db";
import { requirePersonalCellar } from "./api/auth.ts";
import { expireUploads } from "./cellar-media.ts";
import { launchPending, type ReadingWorkflow } from "./cellar-reading.ts";
import { cellarRoutes } from "./routes/cellar.ts";
import { runProgram, type ProgramBindings } from "./cellar-sandbox.ts";

export { CellarReadingWorkflow } from "./cellar-reading-workflow.ts";
export type CellarBindings = ProgramBindings & {
  CLERK_SECRET_KEY?: string;
  CLERK_OAUTH_ISSUER?: string;
  DB: D1Database;
  IMAGE_BUCKET: R2Bucket;
  CELLAR_READING_WORKFLOW?: ReadingWorkflow;
  IMAGES?: ImagesBinding;
  CELLAR_OWNER_SUBJECT: string;
  CELLAR_SITE_ID: string;
};
export default {
  scheduled: async (event: ScheduledController, env: CellarBindings): Promise<void> => {
    if (await maintenance(env.IMAGE_BUCKET)) return;
    const db = createD1Client(env.DB.withSession("first-primary"));
    const scope = await requirePersonalCellar(db, env.CELLAR_OWNER_SUBJECT, env);
    const ctx = { db, scope, bucket: env.IMAGE_BUCKET };
    // Recover abandoned uploads after a day.
    const cutoff = new Date(event.scheduledTime - 86400000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    await expireUploads(ctx, cutoff);
    if (env.CELLAR_READING_WORKFLOW) await launchPending(ctx, env.CELLAR_READING_WORKFLOW);
  },
  async fetch(request: Request, env: CellarBindings): Promise<Response> {
    if (
      (env.CLERK_SECRET_KEY ?? "") === "" ||
      (env.CLERK_OAUTH_ISSUER ?? "") === "" ||
      !env.CELLAR_READING_WORKFLOW
    )
      return unavailable();
    return serveCellar(request, env);
  },
};
export async function serveCellar(request: Request, env: CellarBindings): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && ["/healthz", "/api/healthz"].includes(url.pathname))
    return Response.json({ ok: true });
  if (await maintenance(env.IMAGE_BUCKET)) return unavailable();
  // Only opt in to generated programs with both bindings. Browser intake is independent.
  if (url.pathname === "/mcp" && (!("CELLAR_LOADER" in env) || !("PROGRAMS" in env)))
    return new Response(null, { status: 404 });
  return cellarRoutes(async (code, data) => runProgram(env, code, data)).fetch(request, env);
}
