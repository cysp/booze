import { pngs } from "../test/photos.ts";
export { pngs };
import type { TestContext } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { cellarWrite } from "../shared/cellar-change.ts";
import { expireUploads, finishRemoval, type MediaContext } from "./cellar-media.ts";
import type { WriterContext } from "./cellar-writer.ts";
import { asD1, seededCellar } from "./d1-support.ts";
import { multipartBucket } from "./multipart-support.ts";
import { cellarReader } from "./cellar-reader.ts";
const scope = { siteId: "personal", userId: "person", subject: "dev:Alice" };
export const skipReading = { mode: "skip", append: false, version: null } as const;
export const files = pngs.map(
  (s) =>
    new File([Uint8Array.from(atob(s), (c) => c.codePointAt(0) ?? 0)], "PRIVATE.png", {
      type: "image/png",
    }),
);
export function fixture(
  t: TestContext,
  hooks: Parameters<typeof multipartBucket>[0] = {},
): {
  raw: ReturnType<typeof seededCellar>;
  storage: ReturnType<typeof multipartBucket>;
  read: ReturnType<typeof cellarReader>;
  ctx: MediaContext & WriterContext;
  env: {
    CELLAR_SITE_ID: string;
    CELLAR_OWNER_SUBJECT: string;
    DB: D1Database;
    IMAGE_BUCKET: R2Bucket;
  };
} {
  const raw = seededCellar(t);
  const adapter = asD1(raw);
  const db = createD1Client(adapter);
  const storage = multipartBucket(hooks);
  const ctx = {
    scope,
    db,
    bucket: storage.bucket,
  };
  const env = {
    CELLAR_OWNER_SUBJECT: scope.subject,
    CELLAR_SITE_ID: scope.siteId,
    DB: adapter,
    IMAGE_BUCKET: storage.bucket,
  };
  return { ctx, raw, storage, env, read: cellarReader(db, scope) };
}

export function bottleClaim(
  captureId: string | undefined,
  readingId?: string,
): ReturnType<typeof cellarWrite.parse> {
  const fields = readingId === undefined ? {} : { beverageId: "wine", readingId };
  return cellarWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "change",
    captureId,
    actions: [{ kind: "create", type: "bottle", fields }],
  });
}

export async function cleanup(ctx: MediaContext, cutoff: string): Promise<void> {
  await expireUploads(ctx, cutoff);
  await finishRemoval(ctx);
}
