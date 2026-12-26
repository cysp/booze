import type { CellarAction } from "./cellar-change.ts";
import type { Proposal } from "./cellar-facts.ts";

export function identifiable(
  bottles: readonly { id: string; status: string; beverageId: string | null }[],
): Set<string> {
  return new Set(
    bottles.filter((b) => b.status === "inStock" && b.beverageId === null).map((b) => b.id),
  );
}

// Expand one explicit decision per beverage, regardless of sizes or cited views.
export function allocate(proposal: Proposal): CellarAction[] {
  const actions: CellarAction[] = [];
  const locationId = proposal.intent === "add" ? proposal.locationId : null;
  for (const { beverage, bottles } of proposal.groups) {
    if (beverage === undefined) throw new Error("Choose a beverage for each group.");
    const create = typeof beverage === "object" && beverage !== null;
    const beverageId = create ? { created: actions.length } : beverage;
    if (create) actions.push({ kind: "create", type: "beverage", fields: beverage });
    for (const part of bottles) {
      const identity = { beverageId, ...part.source };
      if ("bottleIds" in part) {
        for (const id of part.bottleIds)
          actions.push({
            type: "bottle",
            kind: "update",
            id,
            selection: "identified",
            fields: identity,
          });
      } else {
        for (let i = 0; i < part.quantity; i += 1)
          actions.push({
            type: "bottle",
            kind: "create",
            fields: {
              ...identity,
              locationId,
              ...(part.volumeMl === undefined
                ? {}
                : { netContent: { value: part.volumeMl, unitCode: "MLT" } }),
            },
          });
      }
    }
  }
  return actions;
}
