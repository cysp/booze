import { clean, makerStyles, stockTitle, title } from "../shared/cellar-catalogue.ts";
import { canonicalAdditionInput } from "../shared/addition-operation.ts";
import { z } from "zod";
import { cellarDatasets, type CellarData } from "../shared/cellar.ts";
import { maximumActions, cellarWrite, cellarAction } from "../shared/cellar-change.ts";
import { cellarCommand, type CellarCommand, type CommandInput } from "../shared/cellar-command.ts";
import { capturePlan } from "../shared/cellar-capture.ts";
import { labelRegion } from "../shared/cellar-facts.ts";

export const snapshot = z.object({
  scope: z.string(),
  readOnly: z.boolean().optional(),
  revision: z.string().nullable(),
  data: cellarDatasets.pick({
    bottles: true,
    locations: true,
    beverages: true,
    assessments: true,
    readings: true,
    evidence: true,
  }),
});
export const stockSnapshot = snapshot.extend({
  data: snapshot.shape.data.omit({ readings: true, evidence: true }),
});
export type Workspace = z.infer<typeof snapshot>;
export type Bottle = CellarData["bottles"][number];
export type Beverage = CellarData["beverages"][number];
export type Write = z.infer<typeof cellarWrite>;
export type Submission = CellarCommand | Write;

const citation = z.object({ readingId: z.uuid(), region: labelRegion }).optional();
const row = z.object({
  quantity: z.string(),
  size: z.string(),
  sizeReadingId: z.uuid().optional(),
  location: z.string(),
  source: citation,
});
export type Row = z.infer<typeof row>;
export function part(location = ""): Row {
  return { quantity: "1", size: "", location };
}
const selection = z.object({
  expectedBeverageId: z.string().nullable(),
  selected: z.array(z.string()),
  source: citation,
});
export const newBeverage = { create: true } as const;
const allocation = z.object({
  search: z.string(),
  // An empty control is undecided. Null deliberately leaves a bottle unidentified.
  beverage: z.union([z.string(), z.object({ create: z.literal(true) })]).nullable(),
  selectionVersion: z.uuid().optional(),
  previewUpload: z.uuid().optional(),
  name: z.string(),
  vintage: z.string().optional(),
  brand: z.string().optional(),
  designation: z.string().optional(),
  edition: z.string().optional(),
  bottles: z.array(row),
  existing: selection.optional(),
});
export type Allocation = z.infer<typeof allocation>;
export function isNewBeverage(value: Allocation["beverage"]): value is typeof newBeverage {
  return value !== null && typeof value === "object";
}
export function group(location = ""): Allocation {
  return { search: "", beverage: "", name: "", bottles: [part(location)] };
}
export function identify(selected: string[] = []): Allocation {
  return { ...group(), bottles: [], existing: { selected, expectedBeverageId: null } };
}
export const draftSchema = z.object({
  refreshRequired: z.boolean().optional(),
  location: z.string(),
  locationEdited: z.boolean().optional(),
  groups: z.array(allocation).nonempty(),
  active: z.int().nonnegative(),
  captureId: z.uuid().optional(),
  linkedCount: z.int().optional(),
  reusePhotos: z.literal(true).optional(),
  beveragesSaved: z.literal(true).optional(),
  claim: z.object({ operationId: z.string().optional(), ids: z.array(z.string()) }).optional(),
  evidenceIds: z.array(z.uuid()),
  readingId: z.uuid().optional(),
  find: z.boolean(),
  temporary: z.boolean().optional(),
  version: z.uuid().optional(),
  requiresSelection: z.boolean().optional(),
  predecessor: z.uuid().nullable().optional(),
  upload: z
    .object({
      id: z.uuid(),
      extend: z.boolean(),
      replaceId: z.uuid().optional(),
      purpose: z.enum(["find", "retain"]),
      localId: z.uuid().optional(),
      competing: z.object({ count: z.int().positive(), reviewed: z.boolean() }).optional(),
      mode: capturePlan.shape.mode,
    })
    .optional(),
  launch: z.uuid().optional(),
});
export type Draft = z.infer<typeof draftSchema>;
export function fresh(location = ""): Draft {
  return { location, groups: [group(location)], active: 0, evidenceIds: [], find: false };
}
export function repeat(bottles: readonly Bottle[], workingLocation: string): Draft {
  const [first] = bottles;
  if (!first || !bottles.every((b) => b.beverageId === first.beverageId))
    throw new Error("Choose one beverage.");
  const location = bottles.every((b) => b.locationId === first.locationId)
    ? (first.locationId ?? "")
    : workingLocation;
  const size = bottles.every((b) => b.volumeMl === first.volumeMl)
    ? (first.volumeMl?.toString() ?? "")
    : "";
  return {
    ...fresh(location),
    groups: [{ ...group(), beverage: first.beverageId, bottles: [{ ...part(location), size }] }],
  };
}
export function correctIdentity(b: Bottle, workingLocation: string): Draft {
  return {
    ...fresh(workingLocation),
    groups: [
      {
        ...group(),
        beverage: b.beverageId ?? "",
        bottles: [],
        existing: { selected: [b.id], expectedBeverageId: b.beverageId },
      },
    ],
  };
}

export function split(rows: Row[], index: number): Row[] {
  const original = rows[index];
  const count = Number(original?.quantity);
  if (!original || !Number.isSafeInteger(count) || count < 2) return rows;
  return rows.toSpliced(
    index,
    1,
    { ...original, quantity: String(count - 1) },
    { ...original, quantity: "1", source: undefined },
  );
}

export function setAll(draft: Draft, location: string): Draft {
  return {
    ...draft,
    location,
    locationEdited: true,
    groups: draft.groups.map((g) => ({
      ...g,
      bottles: g.bottles.map((b) => ({ ...b, location })),
    })),
  };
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
    ...(b.details?.identifiers ?? []).map((id) => id.scope === "instance" && id.value),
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

// Keep the claim even when every original bottle has been voided.
export function recordedBottles(data: Workspace["data"]): Map<string, Bottle[]> {
  const records = new Map<string, Bottle[]>();
  const bottles = new Map(data.bottles.map((b) => [b.id, b]));
  for (const { captureId, bottleIds } of data.evidence) {
    if (bottleIds.length === 0) continue;
    const targets = records.get(captureId) ?? [];
    for (const id of bottleIds) {
      const b = bottles.get(id);
      if (b && b.status !== "void" && !targets.includes(b)) targets.push(b);
    }
    records.set(captureId, targets);
  }
  return records;
}

export function label(g: Allocation, catalogue: CatalogueDisplay): string {
  if (g.beverage === "") return identityLabels.choose;
  if (isNewBeverage(g.beverage))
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
  if (g.beverage === null)
    return g.selectionVersion !== undefined && g.selectionVersion !== draft.version;
  if (g.beverage === "") return false;
  return (
    (g.previewUpload !== undefined && g.previewUpload !== draft.upload?.id) ||
    (g.selectionVersion !== undefined && g.selectionVersion !== manualSelection(draft, g.beverage))
  );
}

export function identifiable(bottles: readonly Bottle[]): Set<string> {
  return new Set(
    bottles.filter((b) => b.status === "inStock" && b.beverageId === null).map((b) => b.id),
  );
}

// A cited identity and an accepted size can both rely on the same reading.
// A split carries the size dependency even when the original keeps the region.
function bottleSource(draft: Draft, identity: Row["source"], sizeReadingId: string | undefined) {
  if (
    (identity !== undefined && identity.readingId !== draft.readingId) ||
    (sizeReadingId !== undefined &&
      (sizeReadingId !== draft.readingId || draft.version === undefined))
  )
    throw new Error("Check the changed photos before saving.");
  return identity ?? (sizeReadingId === undefined ? undefined : { readingId: sizeReadingId });
}

type Registration = CommandInput<"register_bottles">["entries"][number];
function citationFor(draft: Draft, g: Allocation, b: Row | NonNullable<Allocation["existing"]>) {
  const source = bottleSource(
    draft,
    g.beverage === null ? undefined : b.source,
    "selected" in b ? undefined : b.sizeReadingId,
  );
  const selectionVersion = source ? (draft.version ?? source.readingId) : g.selectionVersion;
  if (selectionVersion === undefined) return selectionVersion;
  if (draft.captureId === undefined) throw new Error("Check the changed photos before saving.");
  return { captureId: draft.captureId, selectionVersion, ...source };
}

function addEntry(
  draft: Draft,
  g: Allocation,
  b: Row,
  beverage: Registration["beverage"],
): Registration {
  const quantity = Number(b.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maximumActions)
    throw new Error("Choose a quantity from 1 to " + maximumActions + ".");
  if (b.size !== "" && (!Number.isFinite(Number(b.size)) || Number(b.size) <= 0))
    throw new Error("Enter a positive size in mL.");
  return {
    beverage,
    action: {
      add: {
        quantity,
        ...(b.location !== "" && { locationId: b.location }),
        ...(b.size !== "" && { volumeMl: Number(b.size) }),
      },
    },
    evidence: citationFor(draft, g, b),
  };
}

export function groupEntries(draft: Draft, g: Allocation, claimed: boolean): Registration[] {
  const { existing } = g;
  if ((existing || claimed || g.bottles.length === 0) && (existing?.selected.length ?? 0) === 0)
    throw new Error("Select the exact bottles to identify.");
  if (g.beverage === "" || (existing?.expectedBeverageId === null && g.beverage === null))
    throw new Error("Choose a beverage for each group.");
  if (g.beverage === existing?.expectedBeverageId) throw new Error("Choose a different identity.");
  if (needsConfirmation(g, draft)) throw new Error("Check the changed photos before saving.");
  const beverage = entryBeverage(g);
  const entries: Registration[] = [];
  if (!claimed)
    for (const b of g.bottles) {
      entries.push(addEntry(draft, g, b, beverage));
    }
  if (existing)
    entries.push({
      beverage,
      action: { identify: { bottleIds: existing.selected } },
      evidence: citationFor(draft, g, existing),
    });
  return entries;
}

// Only a beverage shared by several entries or needed for reassignment
// requires an earlier save. Keep its draft position through exact recovery.
export function prerequisiteGroups(draft: Draft): number[] {
  return draft.groups.flatMap((g, i) =>
    isNewBeverage(g.beverage) &&
    ((g.existing && g.existing.expectedBeverageId !== null) ||
      (draft.claim ? 0 : g.bottles.length) + Number(!!g.existing) > 1)
      ? [i]
      : [],
  );
}

export function submitDraft(
  draft: Draft,
  workspace: Workspace,
  revision = workspace.revision,
): CellarCommand {
  if (draft.find || draft.upload) throw new Error("Finish the photo review first.");
  const targets = new Map(
    workspace.data.bottles.filter((b) => b.status === "inStock").map((b) => [b.id, b.beverageId]),
  );
  const entries: Registration[] = [];
  const shared = prerequisiteGroups(draft);
  let count = 0;
  for (const [i, g] of draft.groups.entries()) {
    if (g.existing)
      for (const id of g.existing.selected) {
        if (targets.get(id) !== g.existing.expectedBeverageId || !targets.delete(id))
          throw new Error("Select the exact bottles to identify. One or more are unavailable.");
      }
    const rows = groupEntries(draft, g, !!draft.claim);
    count += rows.reduce(
      (n, item) =>
        n +
        ("add" in item.action ? item.action.add.quantity : item.action.identify.bottleIds.length),
      0,
    );
    if (isNewBeverage(g.beverage) && !shared.includes(i)) count += 1;
    entries.push(...rows);
  }
  if (count > maximumActions)
    throw new Error("Use at most " + maximumActions + " changes including new beverages.");
  const base = { requestId: crypto.randomUUID(), expectedRevision: revision };
  if (shared.length > 0)
    return cellarCommand.parse({
      command: "edit_beverages",
      arguments: {
        ...base,
        changes: draft.groups.flatMap((g, i) =>
          shared.includes(i) ? [{ create: release(g) }] : [],
        ),
      },
    });
  const correction = draft.groups.find((g) => typeof g.existing?.expectedBeverageId === "string");
  if (correction?.existing) {
    if (entries.length !== 1) throw new Error("Correct one identity at a time.");
    return cellarCommand.parse({
      command: "change_bottles",
      arguments: {
        ...base,
        changes: [
          {
            target: { bottleIds: correction.existing.selected },
            action: {
              reassign: {
                expectedBeverageId: correction.existing.expectedBeverageId,
                beverageId: correction.beverage,
              },
            },
          },
        ],
      },
    });
  }
  return cellarCommand.parse({ command: "register_bottles", arguments: { ...base, entries } });
}

export const saved = z.object({
  draft: draftSchema,
  revision: z.string().nullable(),
  outcome: z
    .object({
      message: z.string(),
      rejectedEdit: cellarAction.optional(),
      ids: z.array(z.string()),
      identified: z.array(z.string()).optional(),
      undo: z.object({ id: z.string(), corrects: z.string() }).optional(),
      revision: z.string().nullable().optional(),
    })
    .optional(),
  pending: z
    .object({ write: z.union([cellarCommand, cellarWrite]), reset: z.boolean() })
    .optional(),
});
export type Session = z.infer<typeof saved>;
export function restore(workspace: Workspace, key: string): Session {
  const raw = sessionStorage.getItem(key);
  if (raw !== null) return saved.parse(JSON.parse(raw));
  const previous =
    sessionStorage.getItem("booze:cellar:2:" + workspace.scope) ??
    sessionStorage.getItem("booze:cellar:1:" + workspace.scope);
  return {
    draft: fresh(),
    revision: workspace.revision,
    ...(previous === null
      ? {}
      : {
          outcome: {
            message:
              "This tab has data from an earlier version. Check Stock before repeating any changes. If a save was interrupted, check its history first.",
            ids: [],
          },
        }),
  };
}

export const resumed = z.object({
  temporary: z.boolean().optional(),
  operationId: z.string().optional(),
  bottles: z.array(z.object({ id: z.string() })).optional(),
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
    canonicalAdditionInput(draft.groups) !== canonicalAdditionInput([group(draft.location)])
  );
}

export function withoutPhotos(draft: Draft): Draft {
  return {
    ...draft,
    find: false,
    temporary: undefined,
    linkedCount: undefined,
    reusePhotos: undefined,
    claim: undefined,
    requiresSelection: undefined,
    evidenceIds: [],
    captureId: undefined,
    readingId: undefined,
    launch: undefined,
    version: undefined,
    predecessor: undefined,
  };
}

export function reviewedViews(review: z.infer<typeof resumed>): Partial<Draft> {
  return {
    temporary: review.temporary,
    linkedCount: review.bottles?.length,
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
    return local;
  return {
    ...(local.captureId === captureId
      ? local
      : {
          ...fresh(local.location),
          find: review.temporary === true && review.operationId === undefined,
        }),
    captureId,
    ...reviewedViews(review),
    ...((local.captureId !== captureId ||
      (review.operationId !== undefined && !local.reusePhotos)) &&
    review.bottles?.length !== undefined &&
    review.bottles.length > 0
      ? {
          claim: { ids: review.bottles.map((b) => b.id) },
          find: local.captureId === captureId && local.find,
        }
      : {}),
  };
}

function entryBeverage(g: Allocation) {
  if (isNewBeverage(g.beverage)) {
    if (!g.name.trim()) throw new Error("Describe the new beverage.");
    return { create: release(g) };
  }
  return g.beverage === null ? null : { id: g.beverage };
}
