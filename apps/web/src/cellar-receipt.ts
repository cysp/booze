import type { Session, Workspace, Write } from "./cellar-intake.ts";
import { locationNames } from "./cellar-stock.ts";
import { actionSize, type WriteReceipt } from "../shared/cellar-change.ts";

// A malformed or incomplete receipt is an uncertain outcome. Keep the original
// request for exact replay instead of presenting a partial success.
function directIds(action: Write["actions"][number], result: WriteReceipt["results"][number]) {
  const size = actionSize(action);
  if (action.kind === "create") {
    if (!("created" in result) || result.created.length !== size)
      throw new Error("Incomplete creation receipt");
    return result.created;
  }
  if (!("updated" in result)) throw new Error("Missing update receipt");
  const ids = "ids" in action ? action.ids : [action.id];
  const seen = new Set<number>();
  return result.updated.map((member) => {
    const id = ids[member];
    if (id === undefined || seen.has(member)) throw new Error("Invalid updated member");
    seen.add(member);
    return id;
  });
}

export function describeReceipt(
  { revision, results }: WriteReceipt,
  write: Write,
  workspace: Workspace,
): NonNullable<Session["outcome"]> {
  if (results.length !== write.actions.length) throw new Error("Incomplete receipt");
  const ids: string[] = [];
  const identified: string[] = [];
  const destinations = new Set<string | null>();
  let moved = 0;
  let unchanged = 0;
  let changed = false;
  for (const [index, action] of write.actions.entries()) {
    const result = results[index];
    if (!result) throw new Error("Missing action result");
    const affected = directIds(action, result);
    if (affected.length > 0) changed = true;
    if (action.type !== "bottle") continue;
    if (action.kind === "create") {
      ids.push(...affected);
      const location = action.fields.locationId;
      if (typeof location !== "object" || location === null) destinations.add(location ?? null);
    } else if (action.fields.expectedBeverageId === null) {
      identified.push(...affected);
    } else if (action.fields.locationId !== undefined) {
      moved += affected.length;
      unchanged += action.ids.length - affected.length;
    }
  }
  const departure = drinkReceipt(write, revision, changed);
  if (departure) return departure;
  const messages = describeBottles(ids, identified, destinations, workspace, moved, unchanged);
  return {
    ids,
    identified,
    revision,
    message: messages.join(" · ") || (changed ? "Saved." : "No changes."),
  };
}

function drinkReceipt(write: Write, revision: string | null, changed: boolean): Session["outcome"] {
  const [action] = write.actions;
  if (
    !changed ||
    write.actions.length !== 1 ||
    action?.type !== "bottle" ||
    action.kind !== "update"
  )
    return undefined;
  const [id] = action.ids;
  if (action.ids.length !== 1 || id === undefined) return undefined;
  if (action.fields.removal?.outcome === "consumed") {
    if (revision === null) throw new Error("Missing Drink revision");
    return { message: "Consumed 1 bottle.", ids: [], revision, undo: { id, corrects: revision } };
  }
  if (action.fields.restore) return { message: "Restored to stock.", ids: [], revision };
  return undefined;
}

function describeBottles(
  ids: string[],
  identified: string[],
  destinations: Set<string | null>,
  workspace: Workspace,
  moved: number,
  unchanged: number,
) {
  const messages = [];
  if (ids.length > 0) messages.push("Added " + ids.length);
  if (identified.length > 0) messages.push("Identified " + identified.length);
  if (destinations.size === 1 && identified.length === 0) {
    const [location] = destinations;
    const label =
      location === null ? "Unplaced" : locationNames(workspace.data.locations).get(location ?? "");
    if (label !== undefined) messages.push(label);
  }
  if (moved) messages.push("Moved " + moved + (moved === 1 ? " bottle." : " bottles."));
  if (unchanged)
    messages.push(unchanged + (unchanged === 1 ? " was" : " were") + " already there.");
  return messages;
}
