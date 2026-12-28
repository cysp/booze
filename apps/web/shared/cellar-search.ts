import { catalogueTitle, title, type Beverage } from "./cellar-catalogue.ts";
import type { CellarData } from "./cellar.ts";

type Bottle = CellarData["bottles"][number];

// Search is for discovery only. Label recognition must keep its exact wording checks.
function fold(text: string) {
  return text.toLowerCase().normalize("NFD").replaceAll(/\p{M}/gu, "");
}

export function stockSearch(
  query: string,
): (v: Beverage | undefined, b: Bottle, place: string) => boolean {
  const conditions: ((b: Bottle) => boolean)[] = [];
  const text = fold(query).replaceAll(
    /(?<![^\s·])(\d+(?:\.\d+)?)\s*ml(?=[\s·]|$)/gu,
    (_, amount: string) => {
      const ml = Number(amount);
      conditions.push((b) => b.volumeMl === ml);
      return " ";
    },
  );
  // A printed number may itself look like a vintage. Explicit number
  // prefixes refer to the physical bottle, irrespective of stored punctuation.
  const terms = text.replaceAll(
    /(?<![^\s·])(?:#\s*|no(?:\.\s*|\s+))(\d+)(?=[\s·]|$)/gu,
    (_, number: string) => {
      const matches = (value: string) => value.trim().replace(/^(?:#|no\.?)\s*/iu, "") === number;
      conditions.push(
        (b) =>
          (b.bottleNumber !== null && matches(b.bottleNumber)) ||
          b.details?.identifiers?.some((id) => id.scope === "instance" && matches(id.value)) ===
            true,
      );
      return " ";
    },
  );
  const matches = searchFor(terms);
  return (v: Beverage | undefined, b: Bottle, place: string) =>
    conditions.every((test) => test(b)) && matches(v, b, place);
}

export function searchFor(
  query: string,
): (v: Beverage | undefined, b?: Bottle, place?: string) => boolean {
  const terms = fold(query)
    .split(/[\s·]+/u)
    .filter(Boolean);
  if (terms.length === 0) return () => true;
  const year = /^\d{4}$/u;
  // Resolve the release terms once, even when a case spans several locations.
  const remaining = new Map<Beverage | undefined, string[]>();
  return (v, b, place) => {
    let needed = remaining.get(v);
    if (needed === undefined) {
      const release = v ? catalogueTitle(v) : "";
      const text = v
        ? fold(
            [
              title(v),
              v.details?.origin,
              ...(v.details?.identifiers ?? []).map((id) => id.value),
              ...(v.details?.composition ?? []).map((c) => c.variety),
            ].join(" "),
          )
        : "unidentified";
      const numbers: string[] = release.match(/\d+/gu) ?? [];
      // Four digits must match a release year or an entire recorded
      // identifier. A bottle number that looks like a vintage needs a prefix.
      needed = terms.filter((term) =>
        year.test(term)
          ? !numbers.includes(term) &&
            v?.details?.identifiers?.some((id) => id.value.trim() === term) !== true
          : !text.includes(term),
      );
      remaining.set(v, needed);
    }
    if (needed.length === 0) return true;
    if (!b) return false;
    const details = fold(
      [
        place,
        b.position,
        b.bottleNumber,
        b.details?.lot,
        ...(b.details?.identifiers ?? []).map((id) => id.value),
        b.volumeMl === null ? "" : b.volumeMl + " mL",
      ].join(" "),
    );
    return needed.every((term) =>
      year.test(term)
        ? b.details?.identifiers?.some((id) => id.value.trim() === term) === true
        : details.includes(term),
    );
  };
}
