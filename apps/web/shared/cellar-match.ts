import { type Beverage, releaseName, title } from "./cellar-catalogue.ts";
import type { CellarData } from "./cellar.ts";
import { searchFor } from "./cellar-search.ts";

type Subject = { name: string; regions: { image_index: number }[]; uncertainties: string[] };
export type Label = {
  warnings: string[];
  bottle_same_across_images?: boolean | undefined;
  fields?:
    | {
        vintage: { value: string | null; notes: string[] };
        alcoholPercent?: { value: string | null; notes: string[] } | undefined;
        bottleVolumeMl?: { value: string | null; notes: string[] } | undefined;
        brandName?: { value: string | null; notes: string[] } | undefined;
      }
    | undefined;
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
function contains(text: string, name: string) {
  return (" " + text + " ").includes(" " + name + " ");
}

function hasWords(text: string, phrase: string) {
  const available = text.split(" ");
  for (const word of phrase.split(" ")) {
    const index = available.indexOf(word);
    if (index === -1) return false;
    available[index] = "";
  }
  return true;
}

function citedViews(subject: Subject, label: Label) {
  const indices = new Set(subject.regions.map((r) => r.image_index));
  const views = label.raw_text_by_image.filter((r) => indices.has(r.image_index));
  return views.length === indices.size &&
    new Set(views.map((r) => r.image_index)).size === indices.size
    ? views
    : [];
}

function readStrength(text: string, field = false) {
  const match = text.trim().match(/^(\d+(?:[.,]\d+)?)\s*(%(?:\s*(?:abv|alc\/vol))?)?$/iu);
  if (match?.[1] === undefined || (!field && match[2] === undefined)) return null;
  return Number(match[1].replace(",", "."));
}

function labelStrengths(label: Label) {
  const strengths = new Set<number>();
  const alcoholPercent = label.fields?.alcoholPercent;
  const value = readStrength(alcoholPercent?.value ?? "", true);
  if (value !== null && alcoholPercent?.notes.length === 0) strengths.add(value);
  for (const view of label.raw_text_by_image)
    for (const line of view.text.split(/\r?\n/u)) {
      const strength = readStrength(line);
      if (strength !== null) strengths.add(strength);
    }
  return strengths;
}

function differentBottles(label: Label) {
  return label.raw_text_by_image.length > 1 && label.bottle_same_across_images === false;
}

function observed(subject: Subject, label: Label) {
  // View notes describe the photograph. Unresolved identity risks belong
  // to the subject or, when they affect all subjects, the whole reading.
  const uncertain = label.warnings.length > 0 || subject.uncertainties.length > 0;
  // Whole-label fields cannot be attributed to one of several subjects.
  const mixed = (label.subjects?.length ?? 1) > 1;
  if (mixed) return { mixed, brand: "", vintage: "", uncertain, strengths: new Set<number>() };
  const { brandName, vintage, alcoholPercent } = label.fields ?? {};
  const strengths = labelStrengths(label);
  return {
    mixed,
    strengths,
    brand: brandName?.notes.length === 0 ? (brandName.value ?? "") : "",
    vintage: vintage?.notes.length === 0 ? (vintage.value ?? "") : "",
    uncertain:
      uncertain ||
      differentBottles(label) ||
      strengths.size > 1 ||
      [alcoholPercent, vintage, brandName].some(
        (field) => field !== undefined && field.value !== null && field.notes.length > 0,
      ),
  };
}

const volumes = /\b(\d+(?:[.,]\d+)?)\s*(ml|cl|l)\b/giu;
function printedVolume(
  views: Label["raw_text_by_image"],
  field: NonNullable<Label["fields"]>["bottleVolumeMl"],
) {
  const ml = field?.value?.trim().replace(/\s*ml$/iu, "") ?? "";
  if (field?.notes.length !== 0 || !/^[1-9]\d*$/u.test(ml) || !Number.isSafeInteger(Number(ml)))
    return null;
  let printed = false;
  for (const view of views) {
    for (const [, amount, unit] of view.text.matchAll(volumes)) {
      const scale = unit?.toLowerCase() === "ml" ? 1 : unit?.toLowerCase() === "cl" ? 10 : 1000;
      if (Number(amount?.replace(",", ".")) * scale !== Number(ml)) return null;
      printed = true;
    }
  }
  return printed ? Number(ml) : null;
}

function vintageLines(text: string) {
  // Keep the context on adjacent lines within this photo when excluding non-vintage numbers.
  return text
    .replaceAll(/^(1\d|20)\r?\n(\d{2})$/gmu, "$1$2")
    .replaceAll(volumes, " ")
    .replaceAll(/\b\d{4}\s*(?:m|metres?|meters?)\b/giu, " ")
    .replaceAll(/\b(?:est\.?|established|born|NSW|ACT|VIC|QLD|SA|WA|TAS|NT)\s+\d{4}\b/giu, " ")
    .split(/\r?\n/u)
    .map((line) =>
      wording(line)
        .toUpperCase()
        .replace(/^[-–—] (\d{4}) [-–—]$/u, "$1"),
    );
}

const vintageTokens = /\b(?:1\d{3}|20\d{2}|NV)\b/giu;
function printedVintage(
  views: Label["raw_text_by_image"],
  sources: Label["raw_text_by_image"],
  year: string,
  embedded: boolean,
  verbatim: boolean,
) {
  const lines: string[] = [];
  for (const view of views) {
    const printed = vintageLines(view.text);
    // An uncited view can contradict the vintage but cannot supply it.
    const years = printed.join(" ").match(vintageTokens);
    if (!years) continue;
    if (years.some((token) => token !== year)) return false;
    if (sources.includes(view)) lines.push(...printed);
  }
  if (!contains(lines.join(" "), year)) return false;
  // A number inside a product name needs a separate printed year line.
  if (lines.includes(year)) return true;
  if (embedded) return false;
  return (
    verbatim ||
    lines.some(
      (line) =>
        line.endsWith(" " + year) ||
        line.startsWith(year + " ") ||
        contains(line, "VINTAGE " + year),
    )
  );
}

// A year must be both explicitly extracted and printed. Keep numbers in product names.
function datedName(
  name: string,
  label: Label,
  cited: Label["raw_text_by_image"],
  verbatim: boolean,
) {
  const year = label.fields?.vintage.value?.trim().toUpperCase() ?? "";
  if (!year) return null;
  const words = name.split(/\s+/u);
  const index = words.findIndex((word) => word.toUpperCase() === year);
  const embedded = index > 0 && index < words.length - 1;
  if (index !== -1) words.splice(index, 1);
  const base = words.join(" ");
  const product = wording(base);
  if (!base || contains(product, wording(year))) return null;
  let sources = cited;
  if (cited.length > 1 && label.bottle_same_across_images !== true) {
    sources = cited.filter((view) => hasWords(wording(view.text), product));
  } else if (!verbatim && !hasWords(wording(cited.map((v) => v.text).join(" ")), product))
    return null;
  if (!printedVintage(label.raw_text_by_image, sources, year, embedded, verbatim)) return null;
  return { name: base, vintage: year };
}

export function labelSuggestion(
  label: Label,
): { name?: string; vintage?: string; volumeMl?: number } | undefined {
  const subject = label.subjects?.[0];
  if (
    !subject ||
    label.subjects?.length !== 1 ||
    !label.fields ||
    observed(subject, label).uncertain
  )
    return undefined;
  const name = subject.name.trim();
  const subjectName = wording(name);
  const cited = citedViews(subject, label);
  const verbatim = cited.some((view) => contains(wording(view.text), subjectName));
  const release = datedName(name, label, cited, verbatim);
  const volumeMl = printedVolume(label.raw_text_by_image, label.fields.bottleVolumeMl);
  if (volumeMl === null) return release ?? undefined;
  return verbatim ? { name, ...release, volumeMl } : { ...release, volumeMl };
}

// Non-adjacent words can suggest a comparison for a single label. A shared
// image could instead contain words from two different bottles.
function containsInOrder(text: string, product: string) {
  // Allow intervening words, preserving order and multiplicity.
  const tokens = product.split(" ");
  let i = 0;
  for (const word of text.split(" ")) if (word === tokens[i]) i += 1;
  return i === tokens.length;
}

function compatible(details: Beverage["details"], facts: ReturnType<typeof observed>) {
  if (
    facts.strengths.size > 0 &&
    details?.percentageOfAlcoholByVolume !== undefined &&
    (facts.strengths.size > 1 || !facts.strengths.has(details.percentageOfAlcoholByVolume))
  )
    return false;
  if (
    facts.brand &&
    details?.brand !== undefined &&
    wording(facts.brand) !== wording(details.brand)
  )
    return false;
  if (
    facts.vintage &&
    details?.vintage !== undefined &&
    wording(facts.vintage) !== wording(String(details.vintage))
  )
    return false;
  return true;
}

function candidates(
  name: string,
  facts: ReturnType<typeof observed>,
  catalogue: readonly Beverage[],
) {
  const related: Beverage[] = [];
  const interrupted: Beverage[] = [];
  for (const entry of catalogue) {
    if (!compatible(entry.details, facts)) continue;
    const base = wording(entry.name);
    if (contains(name, base) || contains(base, name)) related.push(entry);
    else if (
      related.length === 0 &&
      !facts.mixed &&
      base.includes(" ") &&
      containsInOrder(name, base)
    )
      interrupted.push(entry);
  }
  // An interrupted product is a manual lead only when literal matches are absent.
  if (related.length === 0) return interrupted;
  // Compare printed qualifiers against recorded values. An incomplete
  // sibling remains possible, even if another entry is a perfect match.
  const excluded = new Set<Beverage>();
  const fields = ["vintage", "edition", "designation"] as const;
  for (const field of fields) {
    const printed = new Set<string>();
    for (const row of related) {
      const value = row.details?.[field];
      if (value !== undefined && contains(name, wording(String(value))))
        printed.add(wording(String(value)));
    }
    if (printed.size === 1)
      for (const row of related) {
        const value = row.details?.[field];
        if (value !== undefined && !printed.has(wording(String(value)))) excluded.add(row);
      }
  }
  return related.filter((row) => !excluded.has(row));
}

function consistent(facts: ReturnType<typeof observed>, match: Beverage, name: string) {
  const details = match.details;
  if (facts.vintage && details?.vintage === undefined) return false;
  if (details?.brand !== undefined && !facts.brand && !contains(name, wording(details.brand)))
    return false;
  return (
    !facts.brand ||
    details?.brand !== undefined ||
    contains(wording(match.name), wording(facts.brand))
  );
}

// A detail view can carry a release qualifier without repeating the name.
function unexplained(text: string, known: ReadonlySet<string>, mixed: boolean) {
  return text.split(/\r?\n/u).some((line) => {
    const words = wording(line);
    // A standalone volume with an optional numeric lot describes the physical unit.
    if (!words || /^\d+(?:[.,]\d+)?\s*(?:ml|cl|l)(?:\s*\/\s*lot\s+\d+)?$/u.test(words))
      return false;
    if (readStrength(words) !== null) return mixed;
    return words.split(" ").some((token) => !known.has(token));
  });
}

// The model may reorder a year and name. Require the product wording and
// the distinguishing facts together on a cited label, in either order.
function supportingView(
  name: string,
  cited: Label["raw_text_by_image"],
  result: Label,
  match: Beverage,
  facts: ReturnType<typeof observed>,
) {
  const product = wording(match.name);
  const details = match.details;
  const designation = wording(details?.designation ?? "");
  const fields = [
    details?.vintage,
    details?.edition,
    designation && !contains(product, designation) ? designation : undefined,
  ]
    .filter((v) => v !== undefined)
    .map((v) => wording(String(v)));
  if (
    facts.uncertain ||
    !contains(name, product) ||
    fields.length === 0 ||
    fields.some((f) => contains(product, f)) ||
    !consistent(facts, match, name)
  )
    return null;
  const { mixed } = facts;
  const terms = new Set([product, ...fields, wording(details?.brand ?? "")].join(" ").split(" "));
  const words = name.split(" ");
  if (words.some((token) => !terms.has(token))) return null;
  const support = cited.find((r) => {
    const text = wording(r.text);
    return (
      contains(text, product) &&
      (mixed ? contains(text, name) : words.every((token) => contains(text, token))) &&
      fields.every((f) => contains(text, f) && (contains(name, f) || wording(facts.vintage) === f))
    );
  });
  if (!support) return null;
  const relevant = mixed ? cited : result.raw_text_by_image;
  if (relevant.some((r) => unexplained(r.text, terms, mixed))) return null;
  return relevant.every((r) =>
    (r.text.match(/\b(?:19|20)\d{2}\b/gu) ?? []).every((year) => year === String(details?.vintage)),
  )
    ? support.image_index
    : null;
}

// A comparison is a question, never a positive match. Do not extract years
// from titles, fill missing qualifiers or guess which subject a year belongs to.
export type Guidance = {
  supportingView?: number;
  compare?: Beverage;
  search?: string;
  repeat: Beverage | undefined;
  field: "designation" | "edition" | "vintage" | undefined;
  options: { id: string; value: string }[];
};
const none: Guidance = { repeat: undefined, field: undefined, options: [] };

// A specific comparison must survive the same search the owner would see.
// Search can withhold a proposed ID, never supply one or establish a repeat.
function comparison(
  lead: Beverage,
  catalogue: readonly Beverage[],
  name: string,
  label: Label,
  vintage: string,
  corrected: boolean,
): Guidance {
  const search = title(lead);
  const year = lead.details?.vintage;
  if (year !== undefined) {
    // The subject and print can rule out a vintage. A number already in
    // the catalogue title (including the maker or edition) is explained.
    const known = wording(search);
    const conflicts = (text: string) =>
      (vintageLines(text).join(" ").match(vintageTokens) ?? []).some(
        (token) => !contains(known, token.toLowerCase()),
      );
    if (conflicts(name) || label.raw_text_by_image.some((r) => conflicts(r.text))) return none;
  }
  const matches = searchFor(search);
  // A year in a maker's name may not be a release search term.
  if (!matches(lead)) return { ...none, search: releaseName(lead) };
  if (
    corrected ||
    (year !== undefined && vintage !== String(year)) ||
    catalogue.some((other) => other.id !== lead.id && matches(other))
  )
    return { ...none, search };
  return { ...none, search, compare: lead };
}

export function guidance(
  subject: Subject,
  label: Label,
  catalogue: readonly Beverage[],
  corrected = false,
): Guidance {
  if (catalogue.length === 0) return none;
  const name = wording(subject.name);
  const cited = citedViews(subject, label);
  if (!name || cited.length === 0) return none;
  const facts = observed(subject, label);
  if (!facts.mixed && differentBottles(label)) return none;
  const matches = facts.mixed ? contains : containsInOrder;
  const possible = candidates(name, facts, catalogue);
  const [only] = possible;
  if (only && possible.length === 1) {
    const product = wording(only.name);
    if (!matches(name, product)) return none;
    const printed = cited.find((r) => matches(wording(r.text), product));
    if (!printed) return none;
    const view = corrected ? null : supportingView(name, cited, label, only, facts);
    return view === null
      ? {
          ...comparison(only, catalogue, name, label, facts.vintage, corrected),
          supportingView: printed.image_index,
        }
      : { ...none, repeat: only, supportingView: view };
  }
  if (corrected || !cited.some((r) => contains(wording(r.text), name))) return none;
  return question(possible, name, label);
}
function question(siblings: readonly Beverage[], name: string, label: Label): Guidance {
  // Do not ask about a subset while an incomplete or different product remains possible.
  if (
    siblings.length < 2 ||
    siblings.length > 3 ||
    (label.subjects?.length ?? 1) > 1 ||
    siblings.some((v) => wording(v.name) !== name) ||
    new Set(siblings.map((v) => wording(v.details?.brand ?? ""))).size !== 1
  )
    return none;
  for (const field of ["designation", "edition", "vintage"] as const) {
    if (field === "vintage" && (label.fields?.vintage.value ?? "") !== "") continue;
    const options = siblings.flatMap((b) => {
      const value = b.details?.[field];
      return value === undefined ? [] : [{ id: b.id, value: String(value) }];
    });
    if (
      options.length === siblings.length &&
      new Set(options.map((o) => wording(o.value))).size === options.length &&
      !label.raw_text_by_image.some((r) =>
        options.some((o) => contains(wording(r.text), wording(o.value))),
      )
    )
      return {
        field,
        options: options.toSorted((a, b) => a.value.localeCompare(b.value)),
        repeat: undefined,
      };
  }
  return none;
}
