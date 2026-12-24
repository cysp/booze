import type { CellarData } from "../shared/cellar.ts";
import { catalogueTitle, releaseName, title, type Beverage } from "./cellar-intake.ts";

type Subject = { name: string; regions: { image_index: number }[]; uncertainties: string[] };
export type Label = {
  warnings: string[];
  fields?: { vintage: { value: string | null; notes: string[] } } | undefined;
  subjects?: Subject[] | undefined;
  raw_text_by_image: NonNullable<CellarData["readings"][number]["images"]>;
};

// The catalogue inserts a middle dot between fields. Preserve punctuation in
// the printed wording, including decimal points, accents and edition numbers.
export function wording(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replaceAll(/\s+·\s+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}
export function matchesTitle(v: Beverage | undefined, query: string, details = ""): boolean {
  const search = wording(query);
  if (!search) return true;
  const matches = (text: string) => wording(text + " " + details).includes(search);
  if (!v) return matches("Unidentified");
  return matches(title(v)) || matches(catalogueTitle(v)) || matches(releaseName(v));
}
function contains(text: string, name: string) {
  return (" " + text + " ").includes(" " + name + " ");
}

function supported(subject: Subject, result: Label, name: string) {
  const views = new Set(subject.regions.map((r) => r.image_index));
  const cited = result.raw_text_by_image.filter((r) => views.has(r.image_index));
  if (cited.length !== views.size || new Set(cited.map((r) => r.image_index)).size !== views.size)
    return false;
  if (!cited.some((r) => contains(wording(r.text), name))) return false;
  // Other views of one bottle can contradict the suggested year. Keep
  // evidence for distinct subjects separate in mixed submissions.
  const mixed = (result.subjects?.length ?? 1) > 1;
  const year = result.fields?.vintage;
  if (
    !mixed &&
    year &&
    (year.notes.length > 0 || (year.value !== null && !contains(name, wording(year.value))))
  )
    return false;
  const relevant = mixed ? cited : result.raw_text_by_image;
  return relevant.every(
    (r) =>
      r.notes.length === 0 &&
      (r.text.match(/\b(?:19|20)\d{2}\b/gu) ?? []).every((value) => contains(name, value)),
  );
}

export function offer(
  subject: Subject,
  result: Label,
  catalogue: readonly Beverage[],
): Beverage | undefined {
  const name = wording(subject.name);
  if (
    !name ||
    subject.uncertainties.length > 0 ||
    result.warnings.length > 0 ||
    !supported(subject, result, name)
  )
    return undefined;
  // Display deduplication must not turn a repeated qualifier into an exact match.
  const printed = (b: Beverage) => wording(catalogueTitle(b));
  const possible = catalogue.filter((b) => contains(printed(b), name));
  const [match] = possible;
  if (!match || possible.length !== 1 || printed(match) !== name) return undefined;
  // A plain name may be the only sibling left after another edition is
  // removed. Prefer comparison unless a separate qualifier or printed
  // number distinguishes this name. Never assign meaning to that number.
  const details = match.details;
  if (
    details?.vintage === undefined &&
    details?.edition === undefined &&
    details?.designation === undefined &&
    !/\d/u.test(name)
  )
    return undefined;
  const brand = match.details?.brand;
  if (brand !== undefined && !contains(name, wording(brand))) return undefined;
  return match;
}
