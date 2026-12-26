import { canonicalAdditionInput } from "../shared/addition-operation.ts";
import { z } from "zod";
import { cellarDatasets, type CellarData } from "../shared/cellar.ts";
import { browserWrite, guidedWrite, type GuidedWrite } from "../shared/cellar-change.ts";
import { allocate, identifiable } from "../shared/cellar-allocation.ts";
import { labelRegion, type Proposal } from "../shared/cellar-facts.ts";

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
export type Write = z.infer<typeof browserWrite> | GuidedWrite;

const subset = z.object({
  quantity: z.string(),
  size: z.string(),
  selected: z.array(z.string()),
  source: z.object({ readingId: z.uuid(), region: labelRegion }).optional(),
});
export function part(): z.infer<typeof subset> {
  return { quantity: "1", size: "", selected: [] };
}
const allocation = z.object({
  search: z.string(),
  // An empty control is undecided. Null is an explicit choice to leave the bottles unidentified.
  beverage: z.string().nullable(),
  selectionVersion: z.uuid().optional(),
  previewUpload: z.uuid().optional(),
  name: z.string(),
  vintage: z.string().optional(),
  brand: z.string().optional(),
  designation: z.string().optional(),
  edition: z.string().optional(),
  bottles: z.array(subset).min(1),
});
export type Allocation = z.infer<typeof allocation>;
export function group(): Allocation {
  return { search: "", beverage: "", name: "", bottles: [part()] };
}
// A tab can reload the new client with an unsettled write. Lift the old
// flat controls locally without rewriting the pending request or its ID.
const tabGroup = z.union([
  allocation,
  allocation
    .omit({ bottles: true })
    .extend(subset.shape)
    .transform(({ quantity, size, selected, source, ...choice }) => ({
      ...choice,
      bottles: [{ quantity, size, selected, source }],
    })),
]);
export const draftSchema = z.object({
  refreshRequired: z.boolean().optional(),
  location: z.string(),
  locationEdited: z.boolean().optional(),
  groups: z.array(tabGroup).nonempty(),
  note: z.string(),
  instruction: z.string().optional(),
  captureId: z.uuid().optional(),
  evidenceIds: z.array(z.uuid()),
  readingId: z.uuid().optional(),
  find: z.boolean(),
  version: z.uuid().optional(),
  requiresSelection: z.boolean().optional(),
  predecessor: z.uuid().nullable().optional(),
  upload: z
    .object({
      id: z.uuid(),
      extend: z.boolean(),
      localId: z.uuid().optional(),
      competing: z.int().positive().optional(),
      mode: z.enum(["keep", "read"]).optional(),
    })
    .optional(),
  launch: z.uuid().optional(),
});
export type Draft = z.infer<typeof draftSchema>;
export function fresh(location = ""): Draft {
  return { location, groups: [group()], note: "", evidenceIds: [], find: false };
}
export function repeat(b: Bottle): Draft {
  const draft = fresh(b.locationId ?? "");
  draft.groups = [
    {
      ...group(),
      beverage: b.beverageId,
      bottles: [{ ...part(), size: b.volumeMl?.toString() ?? "" }],
    },
  ];
  return draft;
}
function release(g: Allocation) {
  const v = g.vintage?.trim().toUpperCase() ?? "";
  if (v !== "" && !/^(?:NV|[1-9][0-9]{3})$/u.test(v))
    throw new Error("Enter a four-digit vintage or NV.");
  const details = {
    ...(v === "" ? {} : { vintage: v === "NV" ? ("NV" as const) : Number(v) }),
    ...(g.brand?.trim() !== undefined && g.brand.trim() !== "" ? { brand: g.brand.trim() } : {}),
    ...(g.edition?.trim() !== undefined && g.edition.trim() !== ""
      ? { edition: g.edition.trim() }
      : {}),
    ...(g.designation?.trim() !== undefined && g.designation.trim() !== ""
      ? { designation: g.designation.trim() }
      : {}),
  };
  return { name: g.name.trim(), ...(Object.keys(details).length > 0 ? { details } : {}) };
}
function catalogueFields(v: Beverage): string[] {
  return [v.name, v.details?.vintage, v.details?.edition, v.details?.designation]
    .filter((x) => x !== undefined)
    .map(String);
}
export { catalogueTitle } from "../shared/cellar-match.ts";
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
  if (g.beverage === "") return identityLabels.choose;
  if (g.beverage === "new")
    return [g.name.trim() || "New beverage", g.vintage, g.edition, g.designation]
      .filter(Boolean)
      .join(" · ");
  return g.beverage === null
    ? identityLabels.unidentified
    : (catalogue.get(g.beverage)?.title ?? identityLabels.unavailable);
}
export function manualSelection(
  draft: Draft,
  beverage: Allocation["beverage"],
): string | undefined {
  return beverage === null ||
    beverage === "" ||
    draft.requiresSelection === true ||
    draft.evidenceIds.length === 0
    ? undefined
    : (draft.version ?? draft.readingId ?? draft.evidenceIds[0]);
}
export function needsConfirmation(g: Allocation, draft: Draft): boolean {
  if (g.beverage === null || g.beverage === "") return false;
  return (
    (g.previewUpload !== undefined && g.previewUpload !== draft.upload?.id) ||
    (g.selectionVersion !== undefined && g.selectionVersion !== manualSelection(draft, g.beverage))
  );
}

function draftProposal(draft: Draft, identify: boolean): Proposal {
  const { groups, location } = draft;
  function decision(g: Allocation) {
    if (g.beverage === "" || g.beverage === null)
      throw new Error("Choose a beverage for each group.");
    if (g.beverage === "new" && !g.name.trim()) throw new Error("Describe the new beverage.");
    if (
      needsConfirmation(g, draft) ||
      g.bottles.some((b) => b.source !== undefined && b.source.readingId !== draft.readingId)
    )
      throw new Error("Check the changed photos before saving.");
    return g.beverage === "new" ? release(g) : g.beverage;
  }
  let count = draft.note.trim() ? 1 : 0;
  if (draft.captureId !== undefined && (draft.instruction ?? "").trim() !== "") count += 1;
  for (const g of groups) {
    if (g.beverage === "new") count += 1;
    for (const b of g.bottles) count += identify ? b.selected.length : Number(b.quantity);
  }
  if (count > 32)
    throw new Error("Use at most 32 changes including new beverages, notes and instructions.");
  return identify
    ? {
        intent: "identify",
        groups: groups.map((g) => ({
          beverage: decision(g),
          selectionVersion: g.selectionVersion,
          bottles: g.bottles.map((b) => ({
            bottleIds: b.selected,
            source: b.source,
          })),
        })),
      }
    : {
        intent: "add",
        locationId: location || null,
        groups: groups.map((g) => ({
          beverage: g.beverage === null ? null : decision(g),
          selectionVersion: g.selectionVersion,
          bottles: g.bottles.map((b) => {
            const quantity = Number(b.quantity);
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 32)
              throw new Error("Choose a quantity from 1 to 32.");
            if (b.size !== "" && (!Number.isFinite(Number(b.size)) || Number(b.size) <= 0))
              throw new Error("Enter a positive size in mL.");
            return {
              quantity,
              ...(b.size === "" ? {} : { volumeMl: Number(b.size) }),
              source: g.beverage === null ? undefined : b.source,
            };
          }),
        })),
      };
}
// Manual additions have no capture or claim. Existing pending action
// batches can still replay exactly, even after upgrading the browser.
export function batch(draft: Draft, workspace: Workspace): z.infer<typeof browserWrite> {
  if (draft.find || draft.upload || draft.captureId !== undefined)
    throw new Error("Finish the photo review first.");
  const actions = allocate(draftProposal(draft, false));
  const text = draft.note.trim();
  if (text !== "") actions.push({ kind: "create", type: "note", fields: { text } });
  return browserWrite.parse({
    actions,
    expectedRevision: workspace.revision,
    requestId: crypto.randomUUID(),
  });
}
export const saved = z.object({
  draft: draftSchema,
  revision: z.string(),
  outcome: z.object({ message: z.string(), ids: z.array(z.string()) }).optional(),
  pending: z.object({ write: z.union([browserWrite, guidedWrite]), reset: z.boolean() }).optional(),
});
export type Session = z.infer<typeof saved>;
export function restore(workspace: Workspace, key: string): Session {
  const raw = sessionStorage.getItem(key);
  return raw === null
    ? { draft: fresh(), revision: workspace.revision }
    : saved.parse(JSON.parse(raw));
}

export function submitDraft(draft: Draft, workspace: Workspace): Write {
  const { captureId } = draft;
  if (captureId === undefined) return batch(draft, workspace);
  if (draft.find || draft.upload) throw new Error("Finish the photo review first.");
  const linked = recordedBottles(workspace.data).get(captureId);
  const identify = linked !== undefined;
  if (linked) {
    const eligible = identifiable(linked);
    for (const g of draft.groups)
      for (const b of g.bottles)
        if (b.selected.length === 0 || b.selected.some((id) => !eligible.delete(id)))
          throw new Error("Select the exact bottles to identify. One or more are unavailable.");
  }
  const choice = draftProposal(draft, identify);
  const request = guidedWrite.safeParse({
    requestId: crypto.randomUUID(),
    expectedRevision: workspace.revision,
    intake: {
      captureId,
      proposal: choice,
      note: draft.note.trim() || undefined,
      instruction: (draft.instruction ?? "").trim() || undefined,
    },
  });
  if (!request.success)
    throw new Error("Check the quantity, selected bottles and size in each group.");
  return request.data;
}
export const resumed = z.object({
  temporary: z.boolean().optional(),
  captureId: z.uuid(),
  version: z.uuid().optional(),
  evidenceIds: z.array(z.uuid()),
  requiresSelection: z.boolean(),
  reading: z.object({ id: z.uuid() }).nullable(),
});
export function hasDraft(draft: Draft): boolean {
  return (
    draft.find ||
    draft.upload !== undefined ||
    draft.captureId !== undefined ||
    draft.launch !== undefined ||
    draft.evidenceIds.length > 0 ||
    unfinished(draft)
  );
}
export function unfinished(draft: Draft): boolean {
  return (
    draft.locationEdited === true ||
    draft.note.trim() !== "" ||
    (draft.instruction ?? "").trim() !== "" ||
    canonicalAdditionInput(draft.groups) !== canonicalAdditionInput([group()])
  );
}

export function reviewedViews(review: z.infer<typeof resumed>): Partial<Draft> {
  return {
    find: review.temporary === true,
    evidenceIds: review.evidenceIds,
    requiresSelection: review.requiresSelection,
    version: review.version,
    readingId: review.reading?.id,
    launch: undefined,
    predecessor: undefined,
  };
}
export function reopen(local: Draft, review: z.infer<typeof resumed>): Draft {
  const { captureId } = review;
  // An unresolved launch can only be retried against its original inputs.
  // A newer attempt in the review already answers the request to read them.
  if (
    local.captureId === captureId &&
    local.launch !== undefined &&
    !review.requiresSelection &&
    local.version === review.version &&
    (local.predecessor ?? null) === (review.reading?.id ?? null) &&
    local.evidenceIds.join() === review.evidenceIds.join()
  )
    return { ...local, find: review.temporary === true };
  return {
    ...(local.captureId === captureId ? local : fresh(local.location)),
    captureId,
    ...reviewedViews(review),
  };
}
