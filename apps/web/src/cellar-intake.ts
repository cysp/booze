import { z } from "zod";
import { cellarDatasets, type CellarData } from "../shared/cellar.ts";
import { browserWrite, type CellarAction } from "../shared/cellar-change.ts";
import { labelRegion } from "../shared/cellar-facts.ts";

export const snapshot = z.object({
  scope: z.string(),
  readOnly: z.boolean().optional(),
  revision: z.string(),
  data: cellarDatasets.pick({
    bottles: true,
    locations: true,
    beverages: true,
    assessments: true,
    annotations: true,
    readings: true,
    evidence: true,
  }),
});
export type Workspace = z.infer<typeof snapshot>;
export type Bottle = CellarData["bottles"][number];
export type Beverage = CellarData["beverages"][number];
export type Write = z.infer<typeof browserWrite>;

const allocation = z.object({
  quantity: z.string(),
  search: z.string(),
  beverage: z.string(),
  name: z.string(),
  size: z.string(),
  selected: z.array(z.string()),
  source: z.object({ readingId: z.uuid(), region: labelRegion }).optional(),
});
export type Allocation = z.infer<typeof allocation>;
export function group(): Allocation {
  return { quantity: "1", search: "", beverage: "", name: "", size: "", selected: [] };
}
export const draftSchema = z.object({
  location: z.string(),
  locationEdited: z.boolean().optional(),
  groups: z.array(allocation).nonempty(),
  note: z.string(),
  instruction: z.string().optional(),
  captureId: z.uuid().optional(),
  evidenceIds: z.array(z.uuid()),
  readingId: z.uuid().optional(),
  find: z.boolean(),
  upload: z.object({ id: z.uuid(), extend: z.boolean() }).optional(),
  launch: z.uuid().optional(),
});
export type Draft = z.infer<typeof draftSchema>;
export function fresh(location = ""): Draft {
  return { location, groups: [group()], note: "", evidenceIds: [], find: false };
}
// A successful save remembers the working location without starting a new addition.
export function hasDraft(draft: Draft): boolean {
  const [g] = draft.groups;
  return (
    draft.locationEdited === true ||
    draft.find ||
    draft.captureId !== undefined ||
    draft.upload !== undefined ||
    draft.launch !== undefined ||
    draft.evidenceIds.length > 0 ||
    draft.note !== "" ||
    (draft.instruction ?? "") !== "" ||
    draft.groups.length > 1 ||
    !g ||
    g.quantity !== "1" ||
    g.name !== "" ||
    g.search !== "" ||
    g.size !== "" ||
    g.beverage !== "" ||
    g.selected.length > 0 ||
    g.source !== undefined
  );
}
export function repeat(b: Bottle): Draft {
  const draft = fresh(b.locationId ?? "");
  draft.groups = [{ ...group(), beverage: b.beverageId ?? "", size: b.volumeMl?.toString() ?? "" }];
  return draft;
}
function catalogueFields(v: Beverage): string[] {
  return [v.name, v.details?.vintage, v.details?.edition, v.details?.designation]
    .filter((x) => x !== undefined)
    .map(String);
}
export function catalogueTitle(v: Beverage): string {
  return catalogueFields(v).join(" · ");
}
function producers(v: Beverage) {
  return (
    v.details?.parties
      ?.filter((p) => p.role.trim().toLowerCase() === "producer")
      .map((p) => p.name) ?? []
  );
}

function clean(value: string) {
  return value.trim().normalize("NFC");
}

export type MakerStyles = ReadonlyMap<string, string>;

// Prefer styling already used in the catalogue. No guessed spelling becomes a stored fact.
export function makerStyles(beverages: Beverage[]): MakerStyles {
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
      ["choice Unidentified", null],
      ["stock Unidentified", null],
      ["choice Describe a new beverage", null],
      ["choice Unavailable beverage", null],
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
  return new Map(entries.map(({ v, ...display }) => [v.id, display]));
}
export type CatalogueDisplay = ReadonlyMap<
  string,
  { title: string; name: string; maker: string; sortBy: string }
>;

// Ordinals distinguish otherwise identical display labels within the current list only.
export function distinguish(
  choices: { id: string; text: string }[],
): { id: string; text: string }[] {
  const counts = new Map<string, number>();
  const indexed = choices.map(({ id, text }) => {
    const index = (counts.get(text) ?? 0) + 1;
    counts.set(text, index);
    return { id, text, index };
  });
  return indexed.map(({ id, text, index }) => {
    const total = counts.get(text) ?? 1;
    if (total === 1) return { id, text };
    const ordinal = `${index} of ${total}`;
    let unique = `${text} · ${ordinal}`;
    let suffix = 1;
    while (counts.has(unique)) {
      unique = `${text} · ${ordinal} (${suffix})`;
      suffix += 1;
    }
    counts.set(unique, 1);
    return { id, text: unique };
  });
}

export function markings(b: Bottle): string {
  return [
    b.position !== null && "Position " + b.position,
    b.bottleNumber !== null &&
      (/^no\.?\s|^#/iu.test(b.bottleNumber) ? b.bottleNumber : "No. " + b.bottleNumber),
    b.details?.lot !== undefined && "Lot " + b.details.lot,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function bottleSummary(b: Bottle, place?: string): string {
  return [
    place,
    markings(b),
    place !== undefined && b.volumeMl !== null && b.volumeMl + " mL",
    b.opened === true && "Opened",
    b.reserved && "Reserved",
    b.status === "inStock" ? "" : b.status,
  ]
    .filter(Boolean)
    .join(" · ");
}

// An empty list is a claimed capture with no eligible targets. Only an
// unclaimed capture can create new stock.
export function recordedBottles(data: Workspace["data"]): Map<string, Bottle[]> {
  const records = new Map<string, Bottle[]>();
  const bottles = new Map(data.bottles.map((b) => [b.id, b]));
  for (const { captureId, bottleIds } of data.evidence) {
    if (bottleIds.length === 0 || records.has(captureId)) continue;
    const targets: Bottle[] = [];
    for (const id of bottleIds) {
      const b = bottles.get(id);
      if (b && b.status !== "void") targets.push(b);
    }
    records.set(captureId, targets);
  }
  return records;
}

export function label(g: Allocation, catalogue: CatalogueDisplay): string {
  if (g.beverage === "new") return g.name.trim() || "New beverage";
  return catalogue.get(g.beverage)?.title ?? (g.beverage ? "Unavailable beverage" : "Unidentified");
}
function appendStock(
  actions: CellarAction[],
  groups: Allocation[],
  identify: boolean,
  location: string,
) {
  const chosen = new Set<string>();
  const names = new Map<string, number>();
  for (const g of groups) {
    const n = identify ? g.selected.length : Number(g.quantity);
    if (!Number.isInteger(n) || n < 1 || n > 32)
      throw new Error(
        identify ? "Select the exact bottles to identify." : "Choose a quantity from 1 to 32.",
      );
    if (identify && g.beverage === "")
      throw new Error("Choose an identity for the selected bottles.");
    const volume = Number(g.size);
    if (g.size !== "" && (!Number.isFinite(volume) || volume <= 0))
      throw new Error("Enter a positive size in mL.");
    const beverageId = resolveBeverage(g, names, actions);
    const identity = { beverageId, ...(beverageId === null ? {} : g.source) };
    if (identify) {
      for (const id of g.selected) {
        if (chosen.has(id)) throw new Error("Each bottle must belong to one group.");
        chosen.add(id);
        actions.push({ kind: "update", type: "bottle", id, fields: identity });
      }
    } else {
      for (let i = 0; i < n; i += 1)
        actions.push({
          kind: "create",
          type: "bottle",
          fields: {
            ...identity,
            locationId: location || null,
            ...(volume > 0 ? { netContent: { value: volume, unitCode: "MLT" } } : {}),
          },
        });
    }
  }
}
function resolveBeverage(g: Allocation, names: Map<string, number>, actions: CellarAction[]) {
  const name = g.name.trim();
  let beverageId: string | { created: number } | null = g.beverage || null;
  if (g.beverage === "new") {
    if (name === "") throw new Error("Describe the new beverage.");
    const index = names.get(name) ?? actions.length;
    if (!names.has(name)) actions.push({ kind: "create", type: "beverage", fields: { name } });
    names.set(name, index);
    beverageId = { created: index };
  }
  return beverageId;
}
function appendNotes(
  actions: CellarAction[],
  draft: Draft,
  data: Workspace["data"],
  identify: boolean,
  later: boolean,
) {
  const { captureId, groups, location, note } = draft;
  function addNote(text: string, source?: Allocation["source"]) {
    actions.push({
      kind: "create",
      type: "note",
      fields: { text, ...(captureId === undefined ? {} : { evidence: { captureId, ...source } }) },
    });
  }
  const summary = [note.trim()];
  if (later) {
    const catalogue = catalogueDisplay(data.beverages);
    const place = data.locations.find((l) => l.id === location)?.name;
    for (const g of groups) {
      const line = [
        identify ? g.selected.join(", ") : g.quantity,
        label(g, catalogue),
        g.size === "" ? "" : g.size + " mL",
        place,
      ]
        .filter(Boolean)
        .join(" · ");
      if (groups.length > 1 && g.source) addNote(line, g.source);
      else summary.push(line);
    }
  }
  const text = summary.filter(Boolean).join("\n");
  if (text) addNote(text, groups.length === 1 ? groups[0]?.source : undefined);
  const instruction = draft.instruction?.trim() ?? "";
  if (instruction && captureId !== undefined) {
    actions.push({
      kind: "create",
      type: "note",
      fields: { text: instruction, instruction: true, evidence: { captureId } },
    });
  }
}
export function batch(draft: Draft, workspace: Workspace, later = false): Write {
  const { data, revision } = workspace;
  const { captureId, groups, location } = draft;
  if (draft.find || draft.upload) throw new Error("Finish the photo review first.");
  const linked = captureId === undefined ? undefined : recordedBottles(data).get(captureId);
  const identify = linked !== undefined;
  if (groups.some((g) => g.selected.some((id) => linked?.some((b) => b.id === id) !== true)))
    throw new Error("A selected bottle is unavailable. Review your selection.");
  const actions: CellarAction[] = [];
  if (!later) appendStock(actions, groups, identify, location);
  appendNotes(actions, draft, data, identify, later);
  if (actions.length > 32)
    throw new Error(
      "Use at most 32 changes in a single save, including new beverages, notes and instructions.",
    );
  return browserWrite.parse({
    actions,
    expectedRevision: revision,
    requestId: crypto.randomUUID(),
    ...(!later && !identify && captureId !== undefined ? { captureId } : {}),
  });
}
export const saved = z.object({
  draft: draftSchema,
  revision: z.string(),
  outcome: z.object({ message: z.string(), ids: z.array(z.string()) }).optional(),
  pending: z.object({ write: browserWrite, reset: z.boolean() }).optional(),
});
export type Session = z.infer<typeof saved>;
export function restore(workspace: Workspace, key: string): Session {
  const raw = sessionStorage.getItem(key);
  return raw === null
    ? { draft: fresh(), revision: workspace.revision }
    : saved.parse(JSON.parse(raw));
}
