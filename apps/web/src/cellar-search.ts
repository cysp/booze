import { catalogueTitle, title, type Beverage, type Bottle } from "./cellar-intake.ts";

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
  const words = [];
  for (const term of text.split(/[\s·]+/u)) {
    if (term === "unreserved") conditions.push((b) => b.status === "inStock" && !b.reserved);
    else if (term === "reserved") conditions.push((b) => b.status === "inStock" && b.reserved);
    else if (term === "opened") conditions.push((b) => b.opened === true);
    else words.push(term);
  }
  const matches = searchFor(words.join(" "));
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
  const years = terms.filter((term) => /^\d{4}$/u.test(term));
  const words = terms.filter((term) => !years.includes(term));
  // Resolve the release terms once, even when a case spans several locations.
  const remaining = new Map<Beverage | undefined, string[] | null>();
  return (v, b, place) => {
    let needed = remaining.get(v);
    if (needed === undefined) {
      const release = v ? catalogueTitle(v) : "";
      const text = v
        ? fold(
            [
              title(v),
              v.details?.origin,
              ...(v.details?.composition ?? []).map((c) => c.variety),
            ].join(" "),
          )
        : "unidentified";
      const numbers: string[] = release.match(/\d+/gu) ?? [];
      needed = years.every((year) => numbers.includes(year))
        ? words.filter((term) => !text.includes(term))
        : null;
      remaining.set(v, needed);
    }
    if (needed === null) return false;
    if (needed.length === 0) return true;
    if (!b) return false;
    const details = fold(
      [
        place,
        b.position,
        b.bottleNumber,
        b.details?.lot,
        b.volumeMl === null ? "" : b.volumeMl + " mL",
        b.reserved ? "reserved" : "",
        b.opened === true ? "opened" : "",
      ].join(" "),
    );
    return needed.every((term) => details.includes(term));
  };
}
