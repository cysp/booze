import { describe, it, expect } from "vitest";
import {
  reopen,
  submitDraft,
  batch,
  group,
  part,
  fresh,
  repeat,
  restore,
  snapshot,
  type Workspace,
} from "./cellar-intake.ts";

function workspace(): Workspace {
  return snapshot.parse({
    scope: "owner",
    revision: "r3",
    data: {
      locations: [],
      bottles: [],
      beverages: [],
      readings: [],
      evidence: [],
      annotations: [],
      assessments: [],
    },
  });
}
describe("physical additions", () => {
  it("does not use search words as identity or copy individual details", () => {
    const draft = fresh("garage");
    draft.groups = [
      {
        ...group(),
        search: "South",
        beverage: null,
        bottles: [
          {
            ...part(),
            quantity: "2",
            source: {
              readingId: crypto.randomUUID(),
              region: { image_index: 1, x: 0, y: 0, width: 60, height: 80 },
            },
          },
        ],
      },
    ];
    expect(batch(draft, workspace()).actions).toEqual(
      Array.from({ length: 2 }, () => ({
        kind: "create",
        type: "bottle",
        fields: { locationId: "garage", beverageId: null },
      })),
    );
    expect(
      repeat({
        id: "x",
        beverageId: "v",
        volumeMl: 750,
        position: "back",
        bottleNumber: "9",
        details: { lot: "lot" },
        reserved: true,
        opened: true,
        status: "inStock",
        locationId: "garage",
        eligibleForAllocation: false,
      }),
    ).toEqual({
      ...fresh("garage"),
      groups: [{ ...group(), beverage: "v", bottles: [{ ...part(), size: "750" }] }],
    });
  });
  it("sends one reviewed mixed claim or just a note, including the same immutable citation", () => {
    const draft = fresh();
    draft.captureId = crypto.randomUUID();
    draft.note = "glare";
    draft.groups = ["4", "3", "2", "3"].map((quantity, i) => ({
      ...group(),
      bottles: [{ ...part(), quantity }],
      beverage: i === 3 ? null : "new",
      name: "Release " + i,
    }));
    const write = submitDraft(draft, workspace(), false);
    const deferred = submitDraft(draft, workspace(), true);
    expect(write).toMatchObject({
      intake: {
        captureId: draft.captureId,
        proposal: {
          intent: "add",
          groups: [
            { bottles: [{ quantity: 4 }] },
            { bottles: [{ quantity: 3 }] },
            { bottles: [{ quantity: 2 }] },
            { bottles: [{ quantity: 3 }], beverage: null },
          ],
        },
        note: "glare",
      },
    });
    expect(deferred).toMatchObject({
      intake: { ...("intake" in write ? write.intake : {}), saveForLater: true },
    });
    expect(deferred).not.toHaveProperty("actions");
  });
  it("adopts disjoint changes, asks about different answers and keeps the local note", () => {
    const captureId = crypto.randomUUID();
    function saved(year?: number, quantity = 6) {
      return {
        captureId,
        reading: null,
        requiresSelection: false,
        evidenceIds: [],
        saved: {
          id: crypto.randomUUID(),
          proposal: {
            intent: "add" as const,
            locationId: "garage",
            groups: [
              {
                bottles: [{ quantity }],
                beverage: { name: "Farm Red", details: { vintage: year } },
              },
            ],
          },
        },
      };
    }
    const base = saved();
    const local = reopen(fresh(), base).draft;
    const row = local.groups[0];
    if (!row) throw new Error();
    row.vintage = "2020";
    local.note = "Check foil";
    expect(reopen(local, base).conflict).toBeUndefined();
    const merged = reopen(local, saved(undefined, 5));
    expect(merged.conflict).toBeUndefined();
    expect(merged.draft.groups[0]).toMatchObject({ bottles: [{ quantity: "5" }], vintage: "2020" });
    expect(reopen(local, saved(2020)).conflict).toBeUndefined();
    const both = reopen(local, saved(2021));
    expect(both.draft.groups[0]?.vintage).toBe("2020");
    expect(both.conflict?.groups[0]?.vintage).toBe("2021");
    expect(both.conflict?.note).toBe("Check foil");
  });
  it("keeps exact pending writes separate from local edits and other owners", () => {
    const draft = fresh();
    draft.groups = [{ ...group(), beverage: null }];
    const write = batch(draft, workspace());
    const state = { draft, revision: "r3", pending: { write, reset: true } };
    sessionStorage.setItem("first", JSON.stringify(state));
    expect(restore(workspace(), "first")).toEqual(state);
    expect(restore(workspace(), "second").pending).toBeUndefined();
  });
});
it("preserves unanswered and deliberate unknown choices across save and reopen", () => {
  const draft = fresh();
  draft.captureId = crypto.randomUUID();
  draft.groups = [group(), { ...group(), beverage: null }];
  const deferred = submitDraft(draft, workspace(), true);
  if (!("intake" in deferred)) throw new Error();
  const proposal = deferred.intake.proposal;
  expect(proposal.groups[0]).not.toHaveProperty("beverage");
  expect(proposal.groups[1]?.beverage).toBeNull();
  const resumed = reopen(fresh(), {
    captureId: draft.captureId,
    reading: null,
    evidenceIds: [],
    requiresSelection: false,
    saved: { id: crypto.randomUUID(), proposal },
  }).draft;
  expect(resumed.groups.map((g) => g.beverage)).toEqual(["", null]);
  expect(() => submitDraft(resumed, workspace(), false)).toThrow(/Choose a beverage/u);
});
it("keeps each conflicting identity together with its own evidence", () => {
  const captureId = crypto.randomUUID();
  const source = {
    readingId: crypto.randomUUID(),
    region: { image_index: 1, x: 0, y: 0, width: 70, height: 70 },
  };
  const local = fresh();
  local.captureId = captureId;
  local.groups = [{ ...group(), beverage: "manual" }];
  const remote = {
    captureId,
    evidenceIds: [],
    requiresSelection: false,
    reading: { id: source.readingId },
    saved: {
      id: crypto.randomUUID(),
      proposal: {
        intent: "add" as const,
        locationId: null,
        groups: [{ beverage: "other", bottles: [{ quantity: 6, source }] }],
      },
    },
  };
  const { draft, conflict } = reopen(local, remote);
  expect(draft.groups[0]?.beverage).toBe("manual");
  expect(draft.groups[0]?.bottles[0]?.source).toBeUndefined();
  expect(draft.groups[0]?.bottles[0]?.quantity).toBe("6");
  expect(conflict?.groups[0]?.bottles[0]?.source).toEqual(source);
});
it("adopts the remaining target and its committed release on the same saved review", () => {
  const id = crypto.randomUUID();
  const captureId = crypto.randomUUID();
  const review = { captureId, reading: null, evidenceIds: [], requiresSelection: false };
  const local = reopen(fresh(), {
    ...review,
    saved: {
      id,
      proposal: {
        intent: "identify",
        groups: [{ beverage: { name: "Estate" }, bottles: [{ bottleIds: ["a", "b"] }] }],
      },
    },
  }).draft;
  local.note = "Confirm foil";
  const resumed = reopen(local, {
    ...review,
    saved: {
      id,
      proposal: {
        intent: "identify",
        groups: [{ beverage: "created", bottles: [{ bottleIds: ["b"] }] }],
      },
    },
  });
  expect(resumed.conflict).toBeUndefined();
  expect(resumed.draft.groups).toMatchObject([
    { beverage: "created", bottles: [{ selected: ["b"] }] },
  ]);
  expect(resumed.draft.note).toBe("Confirm foil");
});
it("recovers an in-flight save when an older tab reloads into grouped sizes", () => {
  const draft = {
    ...fresh("rack"),
    groups: [{ quantity: "6", size: "750", selected: [], name: "", search: "", beverage: "wine" }],
  };
  const pending = {
    write: {
      requestId: crypto.randomUUID(),
      expectedRevision: "r2",
      actions: [{ kind: "create", type: "bottle", fields: { beverageId: "wine" } }],
    },
    reset: true,
  };
  sessionStorage.setItem("reload", JSON.stringify({ draft, pending, revision: "r2" }));
  const restored = restore(workspace(), "reload");
  expect(restored.pending).toEqual(pending);
  expect(restored.draft.groups).toMatchObject([
    { beverage: "wine", bottles: [{ quantity: "6", size: "750" }] },
  ]);
});

it("rechecks only the named choice made against a replaced photo", () => {
  const captureId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const next = crypto.randomUUID();
  const draft = {
    ...fresh("garage"),
    captureId,
    version,
    evidenceIds: [version],
    groups: [
      { ...group(), beverage: "wine", selectionVersion: version },
      { ...group(), beverage: "other" },
      { ...group(), beverage: null },
    ],
  };
  const saved = submitDraft(draft, workspace(), true);
  if (!("intake" in saved)) throw new Error();
  const resumed = reopen(fresh(), {
    captureId,
    evidenceIds: [next],
    version: next,
    reading: null,
    requiresSelection: false,
    saved: { id: crypto.randomUUID(), proposal: saved.intake.proposal },
  }).draft;
  expect(resumed.groups.map((g) => g.selectionVersion)).toEqual([version, undefined, undefined]);
  expect(() => submitDraft(resumed, workspace(), false)).toThrow(/changed photos/u);
  const [named, ...rest] = resumed.groups;
  if (!named) throw new Error();
  resumed.groups = [{ ...named, selectionVersion: next }, ...rest];
  const result = submitDraft(resumed, workspace(), false);
  expect(result).toMatchObject({
    intake: {
      proposal: {
        locationId: "garage",
        groups: [
          { beverage: "wine", selectionVersion: next },
          { beverage: "other" },
          { beverage: null },
        ],
      },
    },
  });
});

it("keeps an Identify choice with its exact targets when another client replaces them", () => {
  const captureId = crypto.randomUUID();
  const review = (target: string) => ({
    captureId,
    reading: null,
    evidenceIds: [],
    requiresSelection: false,
    saved: {
      id: crypto.randomUUID(),
      proposal: { intent: "identify" as const, groups: [{ bottles: [{ bottleIds: [target] }] }] },
    },
  });
  const local = reopen(fresh(), review("a")).draft;
  const remote = review("b");
  const unchanged = reopen(local, remote);
  expect(unchanged.conflict).toBeUndefined();
  expect(unchanged.draft.groups[0]?.bottles[0]?.selected).toEqual(["b"]);
  local.groups = local.groups.map((g) => ({ ...g, beverage: "wine" }));
  const { draft, conflict } = reopen(local, remote);
  expect(conflict?.groups).toMatchObject([{ beverage: "", bottles: [{ selected: ["b"] }] }]);
  expect(draft.groups).toMatchObject([{ beverage: "wine", bottles: [{ selected: ["a"] }] }]);
});

it("distinguishes an inherited location from explicitly choosing Unplaced on first save", () => {
  const captureId = crypto.randomUUID();
  const remote = {
    captureId,
    reading: null,
    requiresSelection: false,
    evidenceIds: [],
    saved: {
      id: crypto.randomUUID(),
      proposal: {
        intent: "add" as const,
        locationId: "cellar",
        groups: [{ bottles: [{ quantity: 6 }] }],
      },
    },
  };
  const inherited = reopen({ ...fresh("garage"), captureId }, remote);
  expect(inherited.conflict).toBeUndefined();
  expect(inherited.draft.location).toBe("cellar");
  const explicit = reopen({ ...fresh(), captureId, locationEdited: true }, remote);
  expect(explicit.draft.location).toBe("");
  expect(explicit.conflict?.location).toBe("cellar");
});
