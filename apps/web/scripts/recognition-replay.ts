// Offline only. Callers supply independently checked facts and retain answers
// outside the app. Never pass the tested archive's catalogue, notes or stock to
// the matcher. The old single-bottle format has no subject regions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { z } from "zod";
import { readExport, manifest, type archive } from "./cellar-transfer/format.ts";
import { guidance, wording } from "../shared/cellar-match.ts";
import { catalogueTitle, type Beverage } from "../src/cellar-intake.ts";

type Bundle = z.infer<typeof archive>;
type Observation = Saved["result"];
type Input = {
  data: Pick<Bundle["data"], "readings" | "evidence">;
  provenance: Bundle["provenance"];
  files: Pick<z.infer<typeof manifest>["files"][number], "id" | "sha256">[];
};
type Check = {
  reading: string;
  family: string;
  split: "development" | "held-out";
  sample: "ordinary" | "challenge";
  // Acceptable IDs include equivalent duplicates. [] means a verified new
  // product. null leaves the identity question unscored.
  acceptable: string[] | null;
  visible: string | null;
  // The checked front photo in a joint request, and a separate reading.
  front?: { photo: string; reading: string; visible: string | null };
};
export type Trial = {
  // Only frozen, independently checked facts. Record the capture IDs from
  // which each fact derives, or [] for an independent non-photo source.
  catalogue: readonly { beverage: Omit<Beverage, "bottleIds">; derivedFrom: readonly string[] }[];
  earlier: readonly { reading: string; beverageId: string }[];
  cases: readonly Check[];
};

// SQLite CURRENT_TIMESTAMP is UTC. Unknown times cannot establish priority.
function instant(value: string | null) {
  if (value === null) return Number.NaN;
  return Date.parse(
    value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/u, "$1T$2Z"),
  );
}

function observation(input: Input, id: string) {
  const r = input.data.readings.find((row) => row.id === id);
  const p = input.provenance.find((row) => row.id === id);
  if (
    r?.ready !== true ||
    r.failed ||
    !p?.result ||
    p.result.model_role === "combiner" ||
    p.withdrawnAt !== null ||
    r.evidenceIds.length === 0
  )
    return null;
  const hashes = [];
  for (const photo of r.evidenceIds) {
    const image = input.data.evidence.find((e) => e.id === photo);
    const file = input.files.find((f) => f.id === photo);
    if (
      !image ||
      image.withdrawn ||
      image.removal !== null ||
      image.captureId !== r.captureId ||
      !file
    )
      return null;
    hashes.push(file.sha256);
  }
  return {
    capture: r.captureId,
    hashes,
    result: p.result,
    recordedAt: instant(p.recordedAt),
    readyAt: instant(p.readyAt),
    configuration: [r.model, p.extractorId, p.promptVersion, p.schemaVersion],
  };
}
type Saved = NonNullable<ReturnType<typeof observation>>;

function single(result: Observation) {
  if (result.subjects !== undefined)
    return result.subjects.length === 1 ? (result.subjects[0] ?? null) : null;
  if (!result.bottle_same_across_images) return null;
  const { wineryName, brandName, displayName, vintage } = result.fields;
  const fields = [brandName.value === null ? wineryName : brandName, displayName, vintage];
  const name = fields
    .map((f) => f.value)
    .filter((v) => v !== null)
    .join(" ");
  if (name.trim() === "") return null;
  return {
    name,
    regions: result.raw_text_by_image.map(({ image_index }) => ({ image_index })),
    uncertainties: fields.flatMap((f) => f.notes),
  };
}

function references(input: Input, trial: Trial, blocked: Set<string>, earliest: number) {
  const catalogue = trial.catalogue
    .filter((v) => !v.derivedFrom.some((id) => blocked.has(id)))
    .map(({ beverage }) => ({ ...beverage, bottleIds: [] }));
  const extended: Beverage[] = [...catalogue];
  for (const prior of trial.earlier) {
    const r = observation(input, prior.reading);
    if (!r || blocked.has(r.capture) || !(r.recordedAt <= r.readyAt && r.readyAt < earliest))
      continue;
    const subject = single(r.result);
    const record = catalogue.find((b) => b.id === prior.beverageId);
    if (
      !subject ||
      !record ||
      extended.some(
        (v) => v.id === record.id && wording(catalogueTitle(v)) === wording(subject.name),
      )
    )
      continue;
    // Deliberately test the risk of accepting wording from a previous
    // independent encounter as an alias. Never persist it or use it live.
    const suffix = wording(catalogueTitle(record).slice(record.name.length).replace(/^ · /u, ""));
    const printed = wording(subject.name);
    if (!suffix || !printed.endsWith(" " + suffix)) continue;
    const alias = { ...record, name: printed.slice(0, -suffix.length).trim() };
    if (guidance(subject, r.result, [alias]).repeat) extended.push(alias);
  }
  return { catalogue, extended };
}

type Outcome = "correct" | "wrong" | "withheld" | "unscored";
function score(
  id: string | undefined,
  acceptable: string[] | null,
  visible: string | null,
): Outcome {
  if (acceptable === null) return "unscored";
  if (id === undefined) return "withheld";
  return visible !== null && acceptable.includes(id) ? "correct" : "wrong";
}
function evaluate(
  saved: Saved,
  check: Check,
  refs: ReturnType<typeof references>,
  visible: string | null,
) {
  const subject = single(saved.result);
  const choose = (records: Beverage[]) =>
    subject ? guidance(subject, saved.result, records).repeat?.id : undefined;
  const id = choose(refs.catalogue);
  const prior = choose(refs.extended);
  const without = refs.catalogue.filter((b) => check.acceptable?.includes(b.id) !== true);
  const paired = without.length !== refs.catalogue.length;
  const supported =
    visible !== null && subject !== null && wording(subject.name) === wording(visible);
  return {
    reading:
      visible === null
        ? subject && subject.uncertainties.length === 0
          ? "unsupported"
          : "uncertain"
        : supported
          ? "correct"
          : "missed",
    offer: score(id, check.acceptable, visible),
    withPrior: score(prior, check.acceptable, visible),
    changed: id !== prior,
    absent: paired ? score(choose(without), [], visible) : ("unscored" as const),
    supportedRepeat: paired && visible !== null,
  };
}

function compareFront(
  input: Input,
  check: Check,
  saved: Saved,
  refs: ReturnType<typeof references>,
) {
  if (!check.front) return null;
  const front = observation(input, check.front.reading);
  const pos =
    input.data.readings
      .find((r) => r.id === check.reading)
      ?.evidenceIds.indexOf(check.front.photo) ?? -1;
  if (
    !front ||
    front.hashes.length !== 1 ||
    saved.hashes.length < 2 ||
    front.hashes[0] !== saved.hashes[pos] ||
    front.configuration.some((v, i) => v === null || v !== saved.configuration[i])
  )
    return "missing";
  return evaluate(front, check, refs, check.front.visible);
}

function partition(input: Input, trial: Trial) {
  const groups = new Map<string, string>();
  const blocked = new Set<string>();
  const tested = new Set<string>();
  for (const check of trial.cases) {
    for (const id of [check.reading, check.front?.reading]) {
      if (id === undefined) continue;
      assert.ok(!tested.has(id), "Repeated test observation");
      tested.add(id);
      const saved = observation(input, id);
      if (!saved) continue;
      for (const key of [
        "family:" + check.family,
        "capture:" + saved.capture,
        ...(check.acceptable ?? []).map((target) => "target:" + target),
        ...saved.hashes,
      ]) {
        assert.equal(groups.get(key) ?? check.split, check.split, "Split leakage");
        groups.set(key, check.split);
      }
      blocked.add(saved.capture);
    }
  }
  for (const file of input.files) {
    const photo = input.data.evidence.find((e) => e.id === file.id);
    if (photo && groups.has(file.sha256)) blocked.add(photo.captureId);
  }
  return blocked;
}

type Row = Pick<Check, "sample" | "split"> &
  Partial<ReturnType<typeof evaluate>> & {
    excluded?: string;
    front?: ReturnType<typeof compareFront>;
  };
export function replay(input: Input, trial: Trial): Row[] {
  const blocked = partition(input, trial);
  return trial.cases.map((check) => {
    const saved = observation(input, check.reading);
    const group = { sample: check.sample, split: check.split };
    if (
      !saved &&
      input.provenance.some((p) => p.id === check.reading && p.result?.model_role === "combiner")
    )
      return { ...group, excluded: "combined transcription only" as const };
    if (!saved) return { ...group, excluded: "unavailable reading or original" as const };
    if ((saved.result.subjects?.length ?? 0) > 1)
      return { ...group, excluded: "mixed subjects" as const };
    const front = check.front ? observation(input, check.front.reading) : undefined;
    const earliest = front ? Math.min(front.recordedAt, saved.recordedAt) : saved.recordedAt;
    const refs = references(input, trial, blocked, earliest);
    const targets = check.acceptable ?? [];
    if (targets.length > 0 && !refs.catalogue.some((b) => targets.includes(b.id)))
      return { ...group, excluded: "no independent target" };
    return {
      ...group,
      ...evaluate(saved, check, refs, check.visible),
      front: compareFront(input, check, saved, refs),
    };
  });
}

export function replayExport(directory: string, trial: Trial): Row[] {
  const bundle = readExport(directory);
  const { files } = manifest.parse(
    JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8")),
  );
  return replay({ ...bundle, files }, trial);
}
