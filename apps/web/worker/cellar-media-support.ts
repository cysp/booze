import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { browserWrite } from "../shared/cellar-change.ts";
import type { MediaContext } from "./cellar-media.ts";
import type { WriterContext } from "./cellar-writer.ts";
import { asD1, seededCellar } from "./d1-support.ts";
import { multipartBucket } from "./multipart-support.ts";
import { cellarReader } from "./cellar-reader.ts";
const scope = { siteId: "personal", userId: "person", subject: "dev:Alice" };
export const pngs = [
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
];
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
    run: async () => assert.fail("Unexpected program"),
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
): ReturnType<typeof browserWrite.parse> {
  const fields = readingId === undefined ? {} : { beverageId: "wine", readingId };
  return browserWrite.parse({
    requestId: crypto.randomUUID(),
    expectedRevision: "r1",
    captureId,
    actions: [{ kind: "create", type: "bottle", fields }],
  });
}
