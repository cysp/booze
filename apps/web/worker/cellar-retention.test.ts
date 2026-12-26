// oxlint-disable import/max-dependencies -- Exercise the same mixed capture through the Worker and owner archive.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createD1Client } from "@chikachow/booze-db";
import { exportOwner } from "../scripts/cellar-transfer/export.ts";
import { readExport } from "../scripts/cellar-transfer/format.ts";
import { contentDigest } from "../shared/addition-operation.ts";
import { labelExtractionFixture } from "../test/label-extraction.ts";
import { cleanup, files } from "./cellar-media-support.ts";
import { cellarReader } from "./cellar-reader.ts";
import { captureReview } from "./cellar-review.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { multipartBucket } from "./multipart-support.ts";

await test("only the kept front and its reading reach ordinary reads, export and storage after expiry", async (t) => {
  const raw = migratedDatabase();
  const directory = mkdtempSync(path.join(tmpdir(), "cellar-retention-"));
  t.after(() => {
    raw.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const scope = { siteId: "s", userId: "u", subject: "dev:Owner" };
  const { bucket, objects } = multipartBucket();
  const db = createD1Client(asD1(raw));
  const ctx = { db, scope, bucket };
  raw.exec(`
    insert into users(id,clerk_user_id) values('u','dev:Owner');
    insert into sites(id,name) values('s','Personal');
    insert into site_memberships(site_id,user_id,role) values('s','u','owner');
  `);
  // Seed the mixed state independently of admission, Keep and Workflow code.
  const captureId = crypto.randomUUID();
  const front = crypto.randomUUID();
  const back = crypto.randomUUID();
  const single = crypto.randomUUID();
  const joint = crypto.randomUUID();
  const insert = raw.prepare(`insert into cellar_evidence
    (site_id,id,source,capture_id,ordinal,sequence,details_json,ready_at)
    values('s',?,?,?,0,?,?,CURRENT_TIMESTAMP)`);
  for (const [id, readingId, ids, sequence] of [
    [front, single, [front], 1],
    [back, joint, [front, back], 3],
  ] as const) {
    const file = files[ids.length - 1];
    assert.ok(file);
    const bytes = await file.arrayBuffer();
    await bucket.put("sites/s/cellar/" + id, bytes, {
      httpMetadata: { contentType: file.type },
      customMetadata: { captureWriteId: id },
    });
    insert.run(
      id,
      id === front ? "photo" : "lookup",
      captureId,
      sequence,
      JSON.stringify({
        selection: { ids, readingId, origin: "browser" },
        digest: await contentDigest(bytes),
        size: file.size,
        contentType: file.type,
        parent: id === front ? null : captureId,
        lookup: id === back,
      }),
    );
    insert.run(
      readingId,
      "reading",
      captureId,
      sequence + 1,
      JSON.stringify({
        version: id,
        evidenceIds: ids,
        ownerId: scope.userId,
        model: "fixture",
        extractorId: "fixture-v1",
        result: labelExtractionFixture(),
      }),
    );
  }

  const { result } = await captureReview(ctx, { captureId });
  const { data } = await cellarReader(db, scope)(["evidence", "readings"]);
  const destination = path.join(directory, "owner");
  const archive = await exportOwner(raw, scope, bucket, destination).then(
    () => readExport(destination).data.readings.map((r) => r.id),
    String,
  );
  raw.exec("pragma query_only=off");
  await cleanup(ctx, "2999-01-01");
  const survivors = raw.prepare("select id from cellar_evidence order by sequence").all();
  assert.deepEqual(
    {
      ordinary: data.readings?.map((r) => r.id),
      photos: data.evidence?.map((p) => p.id),
      archive,
      temporary: "temporary" in result && result.temporary,
      survivors: survivors.map((r) => r["id"]),
      originals: [...objects.keys()],
    },
    {
      ordinary: [single],
      photos: [front],
      archive: [single],
      temporary: true,
      survivors: [front, single],
      originals: ["sites/s/cellar/" + front],
    },
  );
  assert.partialDeepStrictEqual(result, {
    version: back,
    evidenceIds: [front, back],
    reading: { id: joint, status: "ready" },
  });
});
