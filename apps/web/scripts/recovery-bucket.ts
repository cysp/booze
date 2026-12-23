import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { maintenanceKey } from "../worker/maintenance.ts";

const inventory = z.array(
  z.object({
    key: z.string().min(1),
    size: z.int().nonnegative(),
    digest: z.string(),
    httpMetadata: z.strictObject({
      contentType: z.string().optional(),
      contentLanguage: z.string().optional(),
      contentDisposition: z.string().optional(),
      contentEncoding: z.string().optional(),
      cacheControl: z.string().optional(),
      cacheExpiry: z.coerce.date().optional(),
    }),
    customMetadata: z.record(z.string(), z.string()),
  }),
);

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

// The manifest order identifies numbered files on disk. Compare a separate
// copy by key because R2 and local storage can enumerate keys differently.
function byKey(entries: z.infer<typeof inventory>) {
  const keys = new Set(entries.map((entry) => entry.key));
  assert.equal(keys.size, entries.length, "Duplicate object key");
  return entries.toSorted((a, b) => {
    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
  });
}

// The application treats an unreadable marker as closed. For an operator
// about to change data we need positive evidence of the exact marker.
export async function checkMarker(bucket: R2Bucket, mode: "closed" | "verify"): Promise<void> {
  const marker = await bucket.head(maintenanceKey);
  assert.equal(marker?.size, 0);
  assert.deepEqual(marker?.customMetadata ?? {}, mode === "verify" ? { mode } : {});
}

// Scan the whole bucket, including historical keys. Use numbered files so
// arbitrary object keys are never interpreted as local filesystem paths.
export async function inventoryBucket(
  bucket: Pick<R2Bucket, "list" | "get">,
  directory?: string,
  limit = 1000,
): Promise<z.infer<typeof inventory>> {
  if (directory !== undefined) mkdirSync(directory, { mode: 0o700 });
  const entries = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await bucket.list({ limit, ...(cursor === undefined ? {} : { cursor }) });
    for (const listed of page.objects) {
      if (listed.key === maintenanceKey) continue;
      const object = await bucket.get(listed.key);
      assert.ok(object, "Object disappeared during inventory");
      assert.equal(object.etag, listed.etag);
      const bytes = new Uint8Array(await object.arrayBuffer());
      assert.equal(bytes.length, listed.size);
      if (directory !== undefined)
        writeFileSync(path.join(directory, String(entries.length)), bytes, {
          flag: "wx",
          mode: 0o600,
        });
      entries.push({
        key: listed.key,
        size: bytes.length,
        digest: digest(bytes),
        httpMetadata: object.httpMetadata ?? {},
        customMetadata: object.customMetadata ?? {},
      });
    }
    if (!page.truncated) break;
    assert.ok(page.cursor && page.cursor !== cursor, "R2 inventory did not advance");
    cursor = page.cursor;
  }
  const ordered = byKey(entries);
  if (directory !== undefined)
    writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(entries), {
      flag: "wx",
      mode: 0o600,
    });
  return ordered;
}

// Only restore into empty, closed rehearsal storage. Never copy the source
// maintenance marker, which controls access independently of the backup.
export async function restoreBucketCopy(bucket: R2Bucket, directory: string): Promise<void> {
  await checkMarker(bucket, "closed");
  assert.deepEqual(await inventoryBucket(bucket), []);
  const entries = inventory.parse(
    JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8")),
  );
  const expected = byKey(entries);
  for (const [i, entry] of entries.entries()) {
    assert.notEqual(entry.key, maintenanceKey);
    const bytes = readFileSync(path.join(directory, String(i)));
    assert.equal(bytes.length, entry.size);
    assert.equal(digest(bytes), entry.digest, "Backup object digest mismatch");
    const stored = await bucket.put(entry.key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: Object.fromEntries(Object.entries(entry.httpMetadata)),
      customMetadata: entry.customMetadata,
    });
    assert.notEqual(stored, null, "Refusing to overwrite an object");
  }
  assert.deepEqual(await inventoryBucket(bucket), expected);
  await checkMarker(bucket, "closed");
}
