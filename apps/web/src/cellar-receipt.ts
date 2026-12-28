import type { z } from "zod";
import type { CatalogueDisplay, Session, Workspace, Write } from "./cellar-intake.ts";
import { catalogueTitle } from "../shared/cellar-catalogue.ts";
import { locationNames } from "./cellar-stock.ts";

import type { writeReceipt } from "../shared/cellar-change.ts";
type Receipt = z.infer<typeof writeReceipt>;

const key = (beverage: string, size: number, location: string | null) =>
  JSON.stringify([beverage, size, location]);

function stockCounts(
  ack: Receipt,
  write: Write,
  workspace: Workspace,
  catalogue: CatalogueDisplay,
  deferred: boolean,
) {
  const current = write.expectedRevision === workspace.revision;
  if (!current && !deferred) return [];
  const places = locationNames(workspace.data.locations);
  const descriptions = new Set<string>();
  const counts = new Map<string, { label: string; added: number; before: number }>();
  function release(index: number) {
    const action = write.actions[index];
    if (action?.type !== "bottle") return null;
    const reference = action.fields.beverageId;
    if (reference === null || reference === undefined) return null;
    const id =
      typeof reference === "string"
        ? reference
        : ack.created.find((c) => c.type === "beverage" && c.index === reference.created)?.id;
    const entry = typeof reference === "object" ? write.actions[reference.created] : undefined;
    const name =
      entry?.type === "beverage" && entry.kind === "create"
        ? catalogueTitle({ name: entry.fields.name, details: entry.fields.details ?? null })
        : catalogue.get(id ?? "")?.title;
    return id === undefined || name === undefined ? null : { id, name };
  }
  function include(index: number, size: number | undefined, location: string | null) {
    const beverage = release(index);
    const place = location === null ? "Unplaced" : places.get(location);
    if (!beverage || place === undefined) return;
    const { name, id } = beverage;
    if (size === undefined || !current) {
      descriptions.add(
        [name, size === undefined ? "" : size + " mL", place].filter(Boolean).join(" · "),
      );
      return;
    }
    const group = key(id, size, location);
    const count = counts.get(group) ?? {
      label: name + " · " + size + " mL · " + place,
      added: 0,
      before: 0,
    };
    count.added += 1;
    counts.set(group, count);
  }
  function addedBottle(index: number) {
    const a = write.actions[index];
    if (a?.kind !== "create" || a.type !== "bottle" || a.fields.removal) return;
    const location = a.fields.locationId ?? null;
    if (typeof location === "string" || location === null)
      include(index, a.fields.netContent?.value, location);
  }
  function identified(index: number, members: number[]) {
    const a = write.actions[index];
    if (a?.kind !== "update" || a.type !== "bottle" || a.fields.expectedBeverageId !== null) return;
    for (const member of members) {
      const bottle = workspace.data.bottles.find((b) => b.id === a.ids[member]);
      if (bottle?.status === "inStock")
        include(index, bottle.volumeMl ?? undefined, bottle.locationId);
    }
  }
  for (const { index, type } of ack.created) if (type === "bottle") addedBottle(index);
  for (const { index, members } of ack.updated) identified(index, members);
  if (counts.size === 0) return [...descriptions];
  for (const b of workspace.data.bottles) {
    if (b.status !== "inStock" || b.beverageId === null || b.volumeMl === null) continue;
    const count = counts.get(key(b.beverageId, b.volumeMl, b.locationId));
    if (count) count.before += 1;
  }
  return [
    ...descriptions,
    ...[...counts.values()].map(
      ({ label, before, added }) => label + " · " + before + " → " + (before + added) + " in stock",
    ),
  ];
}

export function describeReceipt(
  ack: Receipt,
  write: Write,
  workspace: Workspace,
  catalogue: CatalogueDisplay,
  deferred = false,
): NonNullable<Session["outcome"]> {
  const ids = ack.created.filter((c) => c.type === "bottle").map((c) => c.id);
  const messages: string[] = [];
  const report = (verb: string, n: number) => {
    if (n) messages.push(verb + " " + n + (n === 1 ? " bottle." : " bottles."));
  };
  report("Added", ids.length);
  let identified = 0;
  for (const { index, members } of ack.updated) {
    const a = write.actions[index];
    if (a?.kind !== "update" || a.type !== "bottle") continue;
    for (const m of members) {
      const id = a.ids[m];
      if (id !== undefined) ids.push(id);
    }
    if (a.fields.expectedBeverageId === null) identified += members.length;
    if (a.fields.locationId !== undefined) {
      report("Moved", members.length);
      const unchanged = a.ids.length - members.length;
      if (unchanged)
        messages.push(unchanged + (unchanged === 1 ? " was" : " were") + " already there.");
    }
  }
  report("Identified", identified);
  return {
    ids,
    operationId: ack.operationId,
    revision: ack.revision,
    message: messages.join(" ") || (ack.changed ? "Saved." : "No changes."),
    counts: stockCounts(ack, write, workspace, catalogue, deferred),
  };
}
