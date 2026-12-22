// oxlint-disable import/no-default-export -- Cloudflare Workers requires the module worker as the default export.
// oxlint-disable import/max-dependencies -- Worker composition root explicitly registers every route and workflow.

import { maintenance, unavailable } from "./maintenance.ts";
import { Hono } from "hono";
import { createD1Client } from "@chikachow/booze-db";

import { problemResponse, problemResponseForError } from "./api/http.ts";
import type { Bindings } from "./api/types.ts";
import { BottleCaptureWorkflow } from "./bottle-capture-workflow.ts";
import { reconcileCaptureWorkflows } from "./capture-start.ts";
import { tryDrainR2ObjectDeletionQueue } from "./deletion.ts";
import { bottleCaptureRoutes } from "./routes/bottle-captures.ts";
import { healthRoutes } from "./routes/health.ts";
import { bottleRoutes } from "./routes/bottles.ts";
import { criticReviewRoutes } from "./routes/critic-reviews.ts";
import { labelEvidenceRoutes } from "./routes/label-evidence.ts";
import { mcpRoutes } from "./routes/mcp.ts";
import { stockRoutes } from "./routes/stock.ts";
import { stockActivityRoutes } from "./routes/stock-activity.ts";
import { deliveryRoutes } from "./routes/deliveries.ts";
import { siteRoutes } from "./routes/sites.ts";
import { storageLocationRoutes } from "./routes/storage-locations.ts";

import { wineRoutes } from "./routes/wines.ts";

const app = new Hono<{ Bindings: Bindings }>();

app.route("/", healthRoutes);
app.route("/api", healthRoutes);
app.use("*", async (c, next) => {
  if (await maintenance(c.env.IMAGE_BUCKET)) return unavailable();
  return next();
});
app.route("/api", bottleRoutes);
app.route("/api", wineRoutes);
app.route("/api", bottleCaptureRoutes);
app.route("/api", labelEvidenceRoutes);
app.route("/api", criticReviewRoutes);
app.route("/api", siteRoutes);
app.route("/api", stockRoutes);
app.route("/api", stockActivityRoutes);
app.route("/api", deliveryRoutes);
app.route("/api", storageLocationRoutes);
app.route("/", mcpRoutes);

app.notFound(() => problemResponse({ status: 404, title: "Not found" }));
app.onError(problemResponseForError);

const worker = {
  fetch: app.fetch,
  async scheduled(
    controller: Pick<ScheduledController, "scheduledTime">,
    env: Bindings,
    context: Pick<ExecutionContext, "waitUntil">,
  ): Promise<void> {
    if (await maintenance(env.IMAGE_BUCKET)) return;
    context.waitUntil(
      reconcileCaptureWorkflows({
        database: createD1Client(env.DB),
        workflow: env.BOTTLE_CAPTURE_WORKFLOW,
      }),
    );
    // Capture maintenance runs every five minutes; existing object cleanup stays hourly.
    if (new Date(controller.scheduledTime).getUTCMinutes() === 0) {
      context.waitUntil(
        tryDrainR2ObjectDeletionQueue({ bucket: env.IMAGE_BUCKET, database: env.DB }),
      );
    }
  },
} satisfies ExportedHandler<Bindings>;

export default worker;
export { BottleCaptureWorkflow };
