import { createD1Client } from "@chikachow/booze-db";
import { Hono } from "hono";
import { requireAuthenticatedUser } from "../api/auth.ts";
import { labelEvidenceQuerySchema, queryLabelEvidence } from "../api/label-evidence.ts";
import { readRequestJson } from "../api/request-body.ts";
import type { Bindings } from "../api/types.ts";

export const labelEvidenceRoutes = new Hono<{ Bindings: Bindings }>().post(
  "/label-evidence",
  async (context) => {
    const database = createD1Client(context.env.DB);
    const { userId } = await requireAuthenticatedUser({
      database,
      request: context.req.raw,
      headers: context.req.raw.headers,
      secretKey: context.env.CLERK_SECRET_KEY,
    });
    const input = labelEvidenceQuerySchema.parse(await readRequestJson(context.req.raw));
    return context.json(await queryLabelEvidence(database, userId, input));
  },
);
