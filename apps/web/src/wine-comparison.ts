import { winePatchInputSchema } from "../shared/catalogue-inputs.ts";
import type { CaptureResource } from "../shared/capture-resources.ts";
import type { RecordedFacts, WineChange } from "../shared/wine-changes.ts";
import { vintageLabel, wineVintageStatus } from "../shared/wine-identity.ts";
import { objectField, validationIssues } from "./capture-facts.ts";

const fields = [
  ["vintageYear", "Vintage"],
  ["country", "Country"],
  ["classification", "Classification"],
  ["wineType", "Style"],
  ["wineColor", "Colour"],
  ["alcoholPercent", "Alcohol (%)"],
] as const;
type Key = (typeof fields)[number][0];
export type Comparison = {
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly patch?: RecordedFacts | undefined;
};

function fact(wine: RecordedFacts, key: Key): RecordedFacts | undefined {
  if (key === "vintageYear") {
    if (wine.vintageYear === undefined && wine.vintageStatus === undefined) return undefined;
    return { vintageYear: wine.vintageYear ?? null, vintageStatus: wineVintageStatus(wine) };
  }
  return wine[key] === undefined ? undefined : { [key]: wine[key] };
}
function value(wine: RecordedFacts, key: Key): string {
  return key === "vintageYear" ? vintageLabel(wine) : String(wine[key] ?? "Not recorded");
}

function sameFact(a: RecordedFacts | undefined, b: RecordedFacts, key: Key): boolean {
  return (
    a !== undefined &&
    a[key] === b[key] &&
    (key !== "vintageYear" || a.vintageStatus === b.vintageStatus)
  );
}

function reversible(prior: RecordedFacts | undefined, key: Key): boolean {
  if (!prior || prior[key] === "") return false;
  const parsed = winePatchInputSchema.safeParse(prior);
  return parsed.success && sameFact(parsed.data, prior, key);
}

export function currentValue(wine: RecordedFacts, patch: RecordedFacts): string {
  const field = fields.find(([key]) => patch[key] !== undefined);
  if (!field) throw new Error("Choose a wine fact to review");
  return value(wine, field[0]);
}

// A saved review supersedes the reading in full. Never fill its omissions
// from rejected readings or treat a missing observation as a proposed deletion.
export function compareCapture(current: RecordedFacts, capture: CaptureResource): Comparison[] {
  const original = capture.latestRun?.importCandidate;
  const reviewed = capture.reviewCandidate;
  const source = reviewed?.wine ?? objectField(original, "wine");
  const issues = reviewed === null ? validationIssues(original) : [];
  return fields.flatMap(([key, label]) => {
    if (
      issues.some(
        ({ path }) =>
          path === "wine." + key || (key === "vintageYear" && path === "wine.vintageStatus"),
      )
    )
      return [];
    const raw =
      key === "vintageYear"
        ? {
            vintageYear: objectField(source, key),
            vintageStatus: objectField(source, "vintageStatus"),
          }
        : { [key]: objectField(source, key) };
    const parsed = winePatchInputSchema.safeParse(raw);
    if (!parsed.success) return [];
    const patch = fact(parsed.data, key);
    if (
      !patch ||
      !winePatchInputSchema.safeParse(patch).success ||
      (key === "vintageYear" ? patch.vintageStatus === "unknown" : !String(patch[key] ?? "").trim())
    )
      return [];
    const before = value(current, key);
    const after = value(patch, key);
    return before === after
      ? []
      : [{ label, before, after, patch: reversible(fact(current, key), key) ? patch : undefined }];
  });
}

export function compareChange(current: RecordedFacts, change: WineChange): Comparison[] {
  return fields.flatMap(([key, label]) => {
    const prior = fact(change.before, key);
    const saved = fact(change.after, key);
    if (!prior || !saved || sameFact(prior, saved, key)) return [];
    const restorable =
      sameFact(fact(current, key), saved, key) && reversible(prior, key) && reversible(saved, key);
    return [
      {
        label,
        before: value(prior, key),
        after: value(saved, key),
        patch: restorable ? prior : undefined,
      },
    ];
  });
}
