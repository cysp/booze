import type { CellarData } from "./cellar.ts";

export type Beverage = Pick<CellarData["beverages"][number], "id" | "name" | "details">;

function catalogueFields(v: Pick<Beverage, "name" | "details">): string[] {
  return [v.name, v.details?.vintage, v.details?.edition, v.details?.designation]
    .filter((x) => x !== undefined)
    .map(String);
}
export function catalogueTitle(v: Pick<Beverage, "name" | "details">): string {
  return catalogueFields(v).join(" · ");
}

function producers(v: Beverage) {
  return (
    v.details?.parties
      ?.filter((p) => p.role.trim().toLowerCase() === "producer")
      .map((p) => p.name) ?? []
  );
}

export function clean(value: string): string {
  return value.trim().normalize("NFC");
}

export type MakerStyles = ReadonlyMap<string, string>;

// Prefer styling already used in the catalogue. No guessed spelling becomes a stored fact.
export function makerStyles(beverages: readonly Beverage[]): MakerStyles {
  const styles = new Map<string, string>();
  for (const v of beverages) {
    for (const name of [v.details?.brand, ...producers(v)]) {
      if (name === undefined) continue;
      const text = clean(name);
      const key = text.toLowerCase();
      if (key !== text && text !== text.toUpperCase()) {
        styles.set(key, text);
      } else if (!styles.has(key) && /^\p{L}+(?: \p{L}+)+$/u.test(text)) {
        const words = text.split(" ").map((word) => {
          if (word.length <= 3 && word === word.toUpperCase()) return word;
          return word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase();
        });
        styles.set(key, words.join(" "));
      }
    }
  }
  return styles;
}

function makerNames(v: Beverage, styles?: MakerStyles) {
  const printed =
    " " +
    catalogueFields(v)
      .map((field) => clean(field))
      .join(" ")
      .toLowerCase() +
    " ";
  const makers = new Map<string, string>();
  for (const name of [v.details?.brand, ...producers(v)]) {
    if (name === undefined) continue;
    const text = clean(name);
    const key = text.toLowerCase();
    if (!printed.includes(" " + key + " ") && !makers.has(key))
      makers.set(key, styles?.get(key) ?? text);
  }
  return [...makers.values()];
}
export function title(v: Beverage, styles?: MakerStyles): string {
  return [
    ...makerNames(v, styles),
    ...new Set(catalogueFields(v).map((field) => clean(field))),
  ].join(" · ");
}

export function releaseName(v: Beverage): string {
  const fields = [v.name, v.details?.edition, v.details?.designation]
    .filter((x) => x !== undefined)
    .map((field) => clean(field));
  const name = [...new Set(fields)].join(" · ");
  const year = v.details?.vintage?.toString();
  return year !== undefined && !name.split(/\s+/u).includes(year) ? name + "\u00A0" + year : name;
}

export function stockTitle(
  v: Beverage,
  styles: MakerStyles,
): { name: string; maker: string; sortBy: string } {
  const name = releaseName(v);
  const producer = producers(v)[0] ?? v.details?.brand;
  return {
    name,
    maker: makerNames(v, styles).join(" · "),
    sortBy: clean(producer ?? name).toLowerCase(),
  };
}

export const identityLabels = {
  choose: "Choose a beverage",
  unidentified: "Unidentified",
  describe: "Describe a new beverage",
  unavailable: "Unavailable beverage",
};

// Resolve collisions against the entire catalogue, never a filtered subset.
export function catalogueDisplay(beverages: Beverage[]): CatalogueDisplay {
  const styles = makerStyles(beverages);
  const entries = beverages.map((v) => ({ v, title: title(v, styles), ...stockTitle(v, styles) }));
  type Entry = (typeof entries)[number];
  // Stock folds a vintage into the name and puts makers on a separate line.
  function keys(entry: Entry) {
    return [
      "choice " + entry.title,
      "stock " + entry.name + (entry.maker ? " " + entry.maker + " ·" : ""),
    ].map((text) => clean(text).replaceAll(/\s+/gu, " "));
  }
  function collisions() {
    const used = new Map<string, Entry | null>([
      ...Object.values(identityLabels).map((text) => ["choice " + text, null] as const),
      ["stock " + identityLabels.unidentified, null],
    ]);
    const matches = new Set<Entry>();
    for (const entry of entries) {
      for (const key of keys(entry)) {
        const prior = used.get(key);
        if (prior) matches.add(prior);
        if (prior !== undefined) matches.add(entry);
        used.set(key, entry);
      }
    }
    return { used, matches };
  }
  function append(entry: Entry, text: string) {
    return {
      ...entry,
      title: entry.title + " · " + text,
      maker: [entry.maker, text].filter(Boolean).join(" · "),
    };
  }
  for (const entry of collisions().matches) {
    const details = entry.v.details;
    const extra = [details?.origin, ...(details?.composition ?? []).map((c) => c.variety)]
      .filter(Boolean)
      .join(" · ");
    if (extra) Object.assign(entry, append(entry, extra));
  }
  const { used, matches } = collisions();
  for (const entry of matches) {
    const id = "Catalogue " + entry.v.id;
    let candidate = append(entry, id);
    // A literal title or maker can already contain the generated suffix.
    let suffix = 1;
    while (keys(candidate).some((key) => used.has(key))) {
      candidate = append(entry, id + " (" + suffix + ")");
      suffix += 1;
    }
    Object.assign(entry, candidate);
    for (const key of keys(entry)) used.set(key, entry);
  }
  return new Map(entries.map((entry) => [entry.v.id, entry]));
}
export type CatalogueDisplay = ReadonlyMap<
  string,
  { v: Beverage; title: string; name: string; maker: string; sortBy: string }
>;

// A matching location name alone cannot identify a destination.
export function locationNames(locations: CellarData["locations"]): Map<string, string> {
  const labels = new Map<string, string>();
  const names = Map.groupBy(locations, (l) => l.name);
  for (const [name, duplicates] of names) {
    let suffix = 1;
    for (const location of duplicates) {
      let label = name;
      if (duplicates.length > 1 || name === "Unplaced") {
        // A name like "Rack (1)" may already have been entered by the owner.
        do {
          label = name + " (" + suffix + ")";
          suffix += 1;
        } while (names.has(label));
      }
      labels.set(location.id, label);
    }
  }
  return labels;
}
