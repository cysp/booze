import type { CellarCommand, CommandInput, CommandReceipt } from "../shared/cellar-command.ts";
import type { CellarAction } from "../shared/cellar-change.ts";
import { ChangeError, type Effect } from "./cellar-effects.ts";
import { allocate } from "./cellar-allocation.ts";
import type { WriterContext } from "./cellar-writer.ts";

type Change = CommandInput<"change_bottles">["changes"][number];
type StockEdit = Extract<CellarAction, { kind: "update"; type: "bottle" }>["fields"];
function volume(value: number | null | undefined) {
  return value === undefined
    ? {}
    : { netContent: value === null ? null : { value, unitCode: "MLT" as const } };
}
function stockEdit(action: Change["action"]): StockEdit {
  if ("set" in action) {
    const { volumeMl, ...fields } = action.set;
    return { ...fields, ...volume(volumeMl) };
  }
  if ("remove" in action) {
    const { releaseReservation, ...removal } = action.remove;
    return { removal, ...(releaseReservation && { reservedFor: null }) };
  }
  if ("void" in action) {
    const { releaseReservation, ...decision } = action.void;
    return { void: decision, ...(releaseReservation && { reservedFor: null }) };
  }
  if ("correctRemoval" in action) return { editRemoval: action.correctRemoval };
  if ("restore" in action) return action;
  return action.reassign;
}

type RegistrationEvidence = NonNullable<
  CommandInput<"register_bottles">["entries"][number]["evidence"]
>;
type Plan = {
  actions: CellarAction[];
  positions: number[];
  evidence: Map<number, RegistrationEvidence>;
  receipt: (revision: string | null, effects: Effect<string>[]) => CommandReceipt;
};

// Keep references to earlier creations inside the transaction engine. Public
// error positions and receipts refer to the owner's entries, even for a merge
// or a registration that creates a beverage as well as its bottles.
export async function planCommand(context: WriterContext, request: CellarCommand): Promise<Plan> {
  const actions: CellarAction[] = [];
  const positions: number[] = [];
  const evidence = new Map<number, RegistrationEvidence>();
  const results: CommandReceipt["results"] = [];
  function append(index: number, action: CellarAction) {
    positions.push(index);
    actions.push(action);
    results[index] ??= {};
  }
  function register(entries: CommandInput<"register_bottles">["entries"]) {
    for (const [i, { beverage, action, evidence: source }] of entries.entries()) {
      if (beverage === null && "identify" in action) throw new ChangeError("invalid", i);
      const beverageId =
        beverage === null ? null : "id" in beverage ? beverage.id : { created: actions.length };
      if (beverage && "create" in beverage)
        append(i, { kind: "create", type: "beverage", fields: beverage.create });
      if (source) evidence.set(actions.length, source);
      if (source?.region && source.readingId === undefined) throw new ChangeError("invalid", i);
      if ("add" in action) {
        const { quantity, volumeMl, ...fields } = action.add;
        append(i, {
          kind: "create",
          type: "bottle",
          quantity,
          fields: { ...fields, beverageId, ...volume(volumeMl) },
        });
      } else {
        results[i] = { selection: "exact" };
        append(i, {
          kind: "update",
          type: "bottle",
          ids: action.identify.bottleIds,
          fields: { expectedBeverageId: null, beverageId },
        });
      }
    }
  }
  function annotate(entries: CommandInput<"annotate">["entries"]) {
    for (const [i, entry] of entries.entries()) {
      results[i] = { annotationIds: [] };
      if ("note" in entry) append(i, { kind: "create", type: "note", fields: entry.note });
      else if ("observation" in entry)
        append(i, { kind: "create", type: "observation", fields: entry.observation });
      else if ("assessment" in entry)
        append(i, { kind: "create", type: "assessment", fields: entry.assessment });
      else if ("editNote" in entry) {
        const { id, ...fields } = entry.editNote;
        append(i, { kind: "update", type: "note", id, fields });
      } else {
        const { id, type, ...withdraw } = entry.withdraw;
        append(i, { kind: "update", type, id, fields: { withdraw } });
      }
    }
  }
  switch (request.command) {
    case "register_bottles":
      register(request.arguments.entries);
      break;
    case "annotate":
      annotate(request.arguments.entries);
      break;
    case "change_bottles": {
      const { changes } = request.arguments;
      const allocations = await allocate(context, changes);
      for (const [i, { target, action }] of changes.entries()) {
        const ids = "bottleIds" in target ? target.bottleIds : allocations.get(i);
        if (!ids) throw new ChangeError("unavailable", i);
        const automatic = "match" in target;
        results[i] = { selection: automatic ? "allocated" : "exact", bottleIds: [] };
        append(i, {
          type: "bottle",
          kind: "update",
          ids,
          selection: automatic ? "allocated" : "identified",
          fields: stockEdit(action),
        });
      }
      break;
    }
    case "edit_beverages":
      for (const [i, change] of request.arguments.changes.entries()) {
        results[i] = { beverageIds: [] };
        if ("create" in change)
          append(i, { kind: "create", type: "beverage", fields: change.create });
        else {
          const { id, ...fields } = change.edit;
          append(i, { kind: "update", type: "beverage", id, fields });
        }
      }
      break;
    case "edit_locations":
      for (const [i, change] of request.arguments.changes.entries()) {
        results[i] = { locationIds: [] };
        if ("create" in change)
          append(i, { kind: "create", type: "location", fields: change.create });
        else
          append(i, {
            kind: "update",
            type: "location",
            id: change.rename.id,
            fields: { name: change.rename.name },
          });
      }
      break;
    case "repair_beverages": {
      const { action } = request.arguments;
      if ("merge" in action) {
        const { intoId, fromIds, ...fields } = action.merge;
        append(0, {
          kind: "update",
          type: "beverage",
          ids: fromIds,
          fields: { mergeInto: intoId },
        });
        if (Object.keys(fields).length > 0)
          append(0, { kind: "update", type: "beverage", id: intoId, fields });
      } else
        for (const id of action.delete.ids)
          append(0, { kind: "update", type: "beverage", id, fields: { delete: true } });
      break;
    }
    default:
      throw new ChangeError("invalid");
  }
  function receipt(revision: string | null, effects: Effect<string>[]): CommandReceipt {
    for (const { index, id, type } of effects) {
      const result = results[positions[index] ?? -1];
      if (!result) throw new Error("Missing command entry");
      const key = (
        {
          bottle: "bottleIds",
          beverage: "beverageIds",
          annotation: "annotationIds",
          location: "locationIds",
        } as const
      )[type];
      (result[key] ??= []).push(id);
    }
    return { requestId: request.arguments.requestId, command: request.command, revision, results };
  }
  return { actions, positions, evidence, receipt };
}
