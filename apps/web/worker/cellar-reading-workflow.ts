import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { createD1Client } from "@chikachow/booze-db";
import { requireOpen } from "./maintenance.ts";
import { requirePersonalCellar } from "./api/auth.ts";
import { extractBottleLabelEvidence } from "./bottle-ocr.ts";
import { failReading, publishReading, type LabelReader } from "./cellar-reading.ts";

type Env = {
  DB: D1Database;
  IMAGE_BUCKET: R2Bucket;
  IMAGES?: ImagesBinding;
  CELLAR_SITE_ID: string;
  CELLAR_OWNER_SUBJECT: string;
  CF_AIG_TOKEN?: string;
  AI_GATEWAY_URL?: string;
};

// A single durable step returns only whether it published. Photos, provider
// diagnostics and removable readings never become Workflow checkpoints.
export class CellarReadingWorkflow extends WorkflowEntrypoint<Env, { readingId: string }> {
  protected readonly read: LabelReader = async (imageContent) =>
    extractBottleLabelEvidence({
      gatewayToken: this.env.CF_AIG_TOKEN,
      ...(this.env.AI_GATEWAY_URL === undefined ? {} : { gatewayUrl: this.env.AI_GATEWAY_URL }),
      imageContent,
    });
  public override async run(
    event: Readonly<WorkflowEvent<{ readingId: string }>>,
    step: WorkflowStep,
  ): Promise<boolean> {
    if (event.instanceId !== event.payload.readingId) return false;
    const context = async () => {
      await requireOpen(this.env.IMAGE_BUCKET);
      const db = createD1Client(this.env.DB.withSession("first-primary"));
      const scope = await requirePersonalCellar(db, this.env.CELLAR_OWNER_SUBJECT, this.env);
      return { db, scope, bucket: this.env.IMAGE_BUCKET, images: this.env.IMAGES };
    };
    try {
      // A failed step can already have sent the photos, even if publication failed.
      return await step.do(
        "read retained labels",
        { retries: { limit: 0, delay: 0 } },
        async () => {
          try {
            return await publishReading(await context(), event.instanceId, this.read);
          } catch {
            throw new Error("Could not read retained labels");
          }
        },
      );
    } catch {
      await step.do("record unsuccessful reading", async () => {
        await failReading(await context(), event.instanceId);
      });
      return false;
    }
  }
}
