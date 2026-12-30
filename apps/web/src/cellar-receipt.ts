import {
  prerequisiteGroups,
  type Draft,
  type Session,
  type Workspace,
  type Write,
} from "./cellar-intake.ts";
import {
  commandReceipt,
  type CellarCommand,
  type CommandReceipt,
} from "../shared/cellar-command.ts";
import { locationNames } from "../shared/cellar-catalogue.ts";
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
  workspace: Workspace | undefined,
  moved: number,
  unchanged: number,
) {
  const messages = [];
  if (ids.length > 0) messages.push("Added " + ids.length);
  if (identified.length > 0) messages.push("Identified " + identified.length);
  if (workspace && destinations.size === 1 && identified.length === 0) {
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

function requireIds(ids: string[] | undefined, expected?: string[]) {
  if (
    !ids ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => expected !== undefined && !expected.includes(id))
  )
    throw new Error("Invalid receipt IDs");
  return ids;
}

function applyBeverages(draft: Draft, results: CommandReceipt["results"]): Draft {
  const positions = prerequisiteGroups(draft);
  if (positions.length !== results.length) throw new Error("Missing beverage");
  const groups = [...draft.groups];
  for (const [i, index] of positions.entries()) {
    const ids = requireIds(results[i]?.beverageIds);
    const group = groups[index];
    if (!group || ids.length !== 1 || ids[0] === undefined) throw new Error("Missing beverage");
    groups[index] = { ...group, beverage: ids[0] };
  }
  return { ...draft, groups, beveragesSaved: true };
}

function stockOutcome(
  write: Extract<CellarCommand, { command: "change_bottles" }>,
  ack: CommandReceipt,
) {
  const { results, revision } = ack;
  let moved = 0;
  let unchanged = 0;
  let changed = false;
  for (const [i, { target, action }] of write.arguments.changes.entries()) {
    const result = results[i];
    if (!("bottleIds" in target) || result?.selection !== "exact")
      throw new Error("Missing exact selection");
    const ids = requireIds(result.bottleIds, target.bottleIds);
    if (ids.length > 0) changed = true;
    if ("set" in action && action.set.locationId !== undefined) {
      moved += ids.length;
      unchanged += target.bottleIds.length - ids.length;
    }
    if ("remove" in action || "restore" in action) {
      if (revision === null || ids.length !== 1 || ids[0] === undefined)
        throw new Error("Missing departure");
      if ("restore" in action) return { message: "Restored to stock.", ids: [], revision };
      return {
        message: "Consumed 1 bottle.",
        ids: [],
        revision,
        undo: { id: ids[0], corrects: revision },
      };
    }
  }
  return {
    message:
      describeBottles([], [], new Set(), undefined, moved, unchanged).join(" · ") ||
      (changed ? "Saved." : "No changes."),
    ids: [],
    revision,
  };
}

export function confirmCommand(
  write: CellarCommand,
  response: unknown,
  workspace: Workspace,
  draft: Draft,
): {
  outcome: NonNullable<Session["outcome"]>;
  draft?: Draft;
} {
  const ack = commandReceipt.parse(response);
  const { results, revision } = ack;
  const args = write.arguments;
  const count =
    "entries" in args ? args.entries.length : "changes" in args ? args.changes.length : 1;
  if (write.command !== ack.command || args.requestId !== ack.requestId || results.length !== count)
    throw new Error("Mismatched receipt");
  if (write.command === "edit_beverages") {
    if (revision === null) throw new Error("Missing beverage revision");
    return {
      draft: applyBeverages(draft, results),
      outcome: {
        revision,
        ids: [],
        message: "Beverages saved. Review and save the bottles to finish.",
      },
    };
  }
  if (write.command === "edit_locations") {
    const changed = write.arguments.changes.some((change, i) => {
      const ids = requireIds(
        results[i]?.locationIds,
        "rename" in change ? [change.rename.id] : undefined,
      );
      if ("create" in change && ids.length !== 1) throw new Error("Missing location");
      return ids.length > 0;
    });
    return { outcome: { message: changed ? "Saved." : "No changes.", ids: [], revision } };
  }
  if (write.command === "change_bottles") return { outcome: stockOutcome(write, ack) };
  if (write.command !== "register_bottles" || revision === null)
    throw new Error("Unexpected receipt");
  return registered(write.arguments.entries, results, revision, workspace);
}
function registered(
  entries: Extract<CellarCommand, { command: "register_bottles" }>["arguments"]["entries"],
  results: CommandReceipt["results"],
  revision: string,
  workspace: Workspace,
) {
  const ids: string[] = [];
  const identified: string[] = [];
  const destinations = new Set<string | null>();
  for (const [i, { action, beverage }] of entries.entries()) {
    const result = results[i];
    if (beverage && "create" in beverage && result?.beverageIds?.length !== 1)
      throw new Error("Missing new beverage");
    if ("add" in action) {
      const added = requireIds(result?.bottleIds);
      if (added.length !== action.add.quantity) throw new Error("Incomplete addition");
      ids.push(...added);
      destinations.add(action.add.locationId ?? null);
    } else {
      const assigned = requireIds(result?.bottleIds, action.identify.bottleIds);
      if (result?.selection !== "exact" || assigned.length !== action.identify.bottleIds.length)
        throw new Error("Incomplete identification");
      identified.push(...assigned);
    }
  }
  requireIds([...ids, ...identified]);
  return {
    outcome: {
      revision,
      ids,
      identified,
      message: describeBottles(ids, identified, destinations, workspace, 0, 0).join(" · "),
    },
  };
}
