import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { cellarDatasets, dataset, type CellarData } from "../../shared/cellar.ts";
import { combinedText } from "../../worker/cellar-reading.ts";
import { cellarExtraction, extractorResultSchema } from "../../worker/bottle-ocr.ts";
export const sha = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");
export const original = z.object({
  id: z.uuid(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  size: z.int().positive(),
  contentType: z.string(),
});
export const manifest = z.object({
  format: z.literal("booze-owner-v2"),
  revision: z.string().min(1).nullable(),
  asOf: z.iso.datetime(),
  dataSha256: z.string(),
  coverage: z.record(dataset, z.int().nonnegative()),
  readings: z.array(z.uuid()),
  removed: z.array(z.uuid()),
  files: z.array(
    original.extend({
      id: z.union([original.shape.id, z.string().regex(/^unassigned-[a-f0-9]{64}$/u)]),
    }),
  ),
});
// Only the historical structured output. Exclude the enclosing provider
// diagnostics, raw responses and suggested import.
const imageText = z.strictObject({
  generatedAt: z.string(),
  models: z.strictObject({ combiner: z.string(), extractors: z.record(z.string(), z.string()) }),
  extractors: z.record(z.string(), extractorResultSchema),
  combined: z.strictObject({
    model_role: z.literal("combiner"),
    canonical_label_text_lines: extractorResultSchema.shape.canonical_label_text_lines,
    canonical_fields: z.record(z.string(), z.json()),
    overall_confidence: z.number(),
    field_disagreements: z.array(z.string()),
    human_review_reasons: z.array(z.string()),
    requires_human_review: z.boolean(),
  }),
});
const extractedReading = cellarExtraction.partial({ subjects: true });
export const provenance = z.object({
  id: z.uuid(),
  recordedAt: z.string(),
  readyAt: z.string().nullable(),
  withdrawnAt: z.string().nullable(),
  extractorId: z.string().nullable(),
  promptVersion: z.string().nullable(),
  schemaVersion: z.string().nullable(),
  result: z.union([extractedReading, combinedText.extend({ imageText })]).nullable(),
});
export const archive = z.object({
  revision: z.string().min(1).nullable(),
  data: cellarDatasets,
  effects: z.array(
    z.object({
      id: z.string(),
      revision: z.int().positive(),
      author: z.string(),
      client: z.string(),
      changes: z.array(z.object({ type: z.string(), id: z.string() }).loose()),
    }),
  ),
  provenance: z.array(provenance),
  imports: z.array(
    z.object({ id: z.string(), source: z.string(), details: z.record(z.string(), z.unknown()) }),
  ),
  legacy: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
});

function verifyLinks(data: CellarData) {
  const bottles = new Set(data.bottles.map((b) => b.id));
  const beverages = new Set(data.beverages.map((b) => b.id));
  const locations = new Set(data.locations.map((b) => b.id));
  const subjects = {
    bottle: bottles,
    beverage: beverages,
    location: locations,
    annotation: new Set(data.annotations.map((a) => a.id)),
  };
  for (const b of data.bottles) {
    assert.ok(b.beverageId === null || beverages.has(b.beverageId));
    assert.ok(b.locationId === null || locations.has(b.locationId));
  }
  for (const row of [...data.purchases, ...data.reservations]) assert.ok(bottles.has(row.id));
  for (const p of data.evidence) for (const id of p.bottleIds) assert.ok(bottles.has(id));
  const link = verifyReadings(data);
  for (const a of data.annotations) {
    for (const s of a.subjects) assert.ok(subjects[s.type].has(s.id));
    if (a.kind === "note" && a.body.evidence) {
      const e = a.body.evidence;
      link(e.captureId, e.readingId, e.region?.image_index);
    }
  }
  verifyHistory(data, subjects, link);
}

// Current links must resolve first. Walk backwards so only a documented
// deletion can explain a historical subject missing from the current rows.
function verifyHistory(
  data: CellarData,
  subjects: Record<"beverage" | "bottle" | "location" | "annotation", Set<string>>,
  link: ReturnType<typeof verifyReadings>,
) {
  const prior = new Set(data.history.map((op) => op.id));
  for (const op of data.history.toReversed()) {
    prior.delete(op.id);
    for (const c of op.changes) {
      const records = subjects[c.type];
      if (c.after === null) {
        assert.ok(c.before && !records.has(c.id));
        if (c.type === "annotation") assert.equal(c.before.kind, "note");
        records.add(c.id);
      } else assert.ok(records.has(c.id), "Missing historical subject");
      if (c.type === "bottle") {
        // A scan claim outlives its temporary photos. Only a citation requires a stored reading.
        if (c.readingId !== undefined) link(c.captureId, c.readingId, c.region?.image_index);
        const correction = c.void ?? c.restore;
        if (correction) assert.ok(prior.has(correction.corrects));
      }
      if (c.type === "annotation") {
        if (c.corrects !== undefined) assert.ok(prior.has(c.corrects));
        if (c.evidence)
          link(c.evidence.captureId, c.evidence.readingId, c.evidence.region?.image_index);
      }
    }
  }
}

const byFileId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
export function verifyFiles(
  directory: string,
  info: z.infer<typeof manifest>,
): z.infer<typeof archive> {
  const bytes = readFileSync(path.join(directory, "cellar.json"));
  assert.equal(sha(bytes), info.dataSha256, "Damaged owner data");
  const bundle = archive.parse(JSON.parse(bytes.toString("utf8")));
  const { data } = bundle;
  assert.equal(bundle.revision, info.revision);
  assert.equal(info.revision, data.operations.at(-1)?.id ?? null);
  assert.ok(
    bundle.effects.every((o, i) => o.revision === i + 1),
    "Missing committed revision",
  );
  assert.ok(
    data.evidence.every((p) => p.removal === null || (p.removal === "removed" && p.withdrawn)),
  );
  for (const name of dataset.options) assert.equal(data[name].length, info.coverage[name], name);
  assert.deepEqual(
    data.history.map((h) => h.id),
    data.operations.map((o) => o.id),
  );
  assert.deepEqual(
    bundle.effects.map((e) => e.id),
    data.operations.map((o) => o.id),
  );
  assert.deepEqual(
    data.readings.map((r) => r.id),
    info.readings,
  );
  assert.deepEqual(
    bundle.provenance.map((p) => p.id),
    info.readings,
  );
  assert.deepEqual(
    data.evidence.filter((p) => p.removal === "removed").map((p) => p.id),
    info.removed,
  );
  const linked = new Set(
    bundle.legacy["bottle_capture_images"]?.map((row) => row["image_asset_id"]),
  );
  const loose = (bundle.legacy["image_assets"] ?? [])
    .filter((row) => !linked.has(row["id"]))
    .map((row) => ({
      id: "unassigned-" + sha(z.string().parse(row["id"])),
      sha256: row["sha256"],
      size: row["size_bytes"],
      contentType: row["content_type"],
    }));
  const retained = data.evidence.filter((p) => p.removal === null);
  assert.deepEqual(
    retained.map((p) => [p.id, p.sizeBytes, p.contentType]),
    info.files.slice(0, retained.length).map((f) => [f.id, f.size, f.contentType]),
  );

  assert.deepEqual(
    info.files.slice(retained.length).toSorted(byFileId),
    loose.toSorted(byFileId),
    "Unassigned original inventory",
  );
  verifyLinks(data);
  const media = path.join(directory, "originals");
  assert.deepEqual(readdirSync(media).toSorted(), info.files.map((f) => f.id).toSorted());
  for (const file of info.files) {
    const body = readFileSync(path.join(media, file.id));
    assert.equal(body.length, file.size);
    assert.equal(sha(body), file.sha256, "Damaged original");
  }
  return bundle;
}

export function readExport(directory: string): z.infer<typeof archive> {
  return verifyFiles(
    directory,
    manifest.parse(JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8"))),
  );
}

function verifyReadings(data: CellarData) {
  const photos = new Map(data.evidence.map((p) => [p.id, p.captureId]));
  const readings = new Map(data.readings.map((r) => [r.id, r]));
  const captures = new Set(photos.values());
  for (const p of data.evidence) {
    if (!p.selection) continue;
    const { ids, readingId } = p.selection;
    assert.ok(
      p.ordinal === 0 && ids.includes(p.id) && ids.every((id) => photos.get(id) === p.captureId),
      "Invalid selection",
    );
    if (readingId !== null) {
      const reading = readings.get(readingId);
      assert.ok(
        reading &&
          reading.captureId === p.captureId &&
          reading.evidenceIds.length === ids.length &&
          reading.evidenceIds.every((id, i) => id === ids[i]),
        "Invalid selected reading",
      );
    }
  }
  for (const r of data.readings) {
    assert.ok(
      r.evidenceIds.length > 0 && r.evidenceIds.every((id) => photos.get(id) === r.captureId),
      "Unresolved original",
    );
    for (const s of r.subjects ?? [])
      for (const region of s.regions) assert.ok(region.image_index <= r.evidenceIds.length);
  }
  function link(captureId?: string, readingId?: string, image?: number) {
    if (captureId !== undefined) assert.ok(captures.has(captureId), "Missing capture");
    if (readingId === undefined) return;
    const r = readings.get(readingId);
    assert.ok(r && (captureId === undefined || r.captureId === captureId), "Missing reading");
    if (image !== undefined) assert.ok(image <= r.evidenceIds.length);
  }
  return link;
}
