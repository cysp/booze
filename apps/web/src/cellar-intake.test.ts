import { describe, it, expect } from "vitest";
import {
  reopen,
  submitDraft,
  group,
  part,
  fresh,
  newBeverage,
  repeat,
  correctIdentity,
  identify,
  setAll,
  split,
  unfinished,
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
            ...part("garage"),
            quantity: "2",
            source: {
              readingId: crypto.randomUUID(),
              region: { image_index: 1, x: 0, y: 0, width: 60, height: 80 },
            },
          },
        ],
      },
    ];
    expect(submitDraft(draft, workspace())).toMatchObject({
      command: "register_bottles",
      arguments: {
        entries: [{ beverage: null, action: { add: { locationId: "garage", quantity: 2 } } }],
      },
    });
    expect(
      repeat(
        [
          {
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
          },
        ],
        "",
      ),
    ).toEqual({
      ...fresh("garage"),
      groups: [{ ...group(), beverage: "v", bottles: [{ ...part("garage"), size: "750" }] }],
    });
  });
  it("sends one mixed registration with evidence only where cited", () => {
    const draft = fresh();
    draft.captureId = crypto.randomUUID();
    draft.groups = ["4", "3", "2", "3"].map((quantity, i) => ({
      ...group(),
      bottles: [{ ...part(), quantity }],
      beverage: i === 3 ? null : newBeverage,
      name: "Release " + i,
    }));
    const write = submitDraft(draft, workspace());
    expect(write).toMatchObject({
      command: "register_bottles",
      arguments: {
        entries: [4, 3, 2, 3].map((quantity, i) => ({
          beverage: i === 3 ? null : { create: { name: "Release " + i } },
          action: { add: { quantity } },
        })),
      },
    });
    expect(JSON.stringify(write)).not.toContain("captureId");
  });
  it("keeps exact pending writes separate from local edits and other owners", () => {
    const draft = fresh();
    draft.groups = [{ ...group(), beverage: null }];
    const write = submitDraft(draft, workspace());
    const state = { draft, revision: "r3", pending: { write, reset: true } };
    sessionStorage.setItem("first", JSON.stringify(state));
    expect(restore(workspace(), "first")).toEqual(state);
    expect(restore(workspace(), "second").pending).toBeUndefined();
  });
});
it("preserves unanswered and explicit unidentified choices locally and only submits decisions", () => {
  const draft = fresh();
  draft.captureId = crypto.randomUUID();
  draft.groups = [group(), { ...group(), beverage: null }];
  sessionStorage.setItem("mixed", JSON.stringify({ draft, revision: "r3" }));
  const local = restore(workspace(), "mixed").draft;
  expect(local.groups.map((g) => g.beverage)).toEqual(["", null]);
  expect(() => submitDraft(local, workspace())).toThrow(/Choose a beverage/u);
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
      { ...group("garage"), beverage: "wine", selectionVersion: version },
      { ...group(), beverage: "other" },
      { ...group(), beverage: null },
    ],
  };
  const resumed = reopen(draft, {
    captureId,
    evidenceIds: [next],
    version: next,
    reading: null,
    requiresSelection: false,
  });
  expect(resumed.groups.map((g) => g.selectionVersion)).toEqual([version, undefined, undefined]);
  expect(() => submitDraft(resumed, workspace())).toThrow(/changed photos/u);
  const [named, ...rest] = resumed.groups;
  if (!named) throw new Error();
  resumed.groups = [{ ...named, selectionVersion: next }, ...rest];
  const result = submitDraft(resumed, workspace());
  expect(result).toMatchObject({
    arguments: {
      entries: [
        {
          beverage: { id: "wine" },
          action: { add: { locationId: "garage" } },
          evidence: { captureId, selectionVersion: next },
        },
        { beverage: { id: "other" } },
        { beverage: null },
      ],
    },
  });
});

it("keeps an uncertain reading request only while the selection and predecessor still match", () => {
  const captureId = crypto.randomUUID();
  const version = crypto.randomUUID();
  const predecessor = crypto.randomUUID();
  const draft = {
    ...fresh(),
    captureId,
    version,
    evidenceIds: [version],
    launch: crypto.randomUUID(),
    predecessor,
  };
  const review = {
    captureId,
    version,
    evidenceIds: [version],
    requiresSelection: false,
    reading: { id: predecessor },
  };
  expect(reopen(draft, review)).toMatchObject(draft);
  const id = crypto.randomUUID();
  expect(reopen(draft, { ...review, reading: { id } })).toMatchObject({
    readingId: id,
    launch: undefined,
    predecessor: undefined,
  });
  expect(
    reopen(draft, { ...review, requiresSelection: true, evidenceIds: [], reading: null }).launch,
  ).toBeUndefined();
});

it("counts expanded quantities, a new release toward the change limit", () => {
  const draft = fresh();
  draft.captureId = crypto.randomUUID();
  draft.groups = [
    { ...group(), beverage: newBeverage, name: "Farm", bottles: [{ ...part(), quantity: "31" }] },
  ];
  expect(submitDraft(draft, workspace())).toMatchObject({
    arguments: {
      entries: [{ beverage: { create: { name: "Farm" } }, action: { add: { quantity: 31 } } }],
    },
  });
  draft.groups.push({ ...group(), beverage: null });
  expect(() => submitDraft(draft, workspace())).toThrow(/32 changes/u);
});

it("keeps one choice for split rows and a grouped identification, independent of matching descriptions", () => {
  const w = workspace();
  const sample = {
    id: "b1",
    beverageId: null,
    volumeMl: 500,
    position: "top",
    bottleNumber: null,
    reserved: true,
    status: "inStock" as const,
    locationId: "bar",
    eligibleForAllocation: false,
  };
  w.data.bottles = [sample, { ...sample, id: "b2" }];
  const draft = fresh("garage");
  expect(unfinished(draft)).toBe(false);
  const rows = split([{ ...part("garage"), quantity: "6", size: "375" }], 0);
  expect(rows.map((b) => [b.quantity, b.size, b.location])).toEqual([
    ["5", "375", "garage"],
    ["1", "375", "garage"],
  ]);
  const release = { ...identify(["b1", "b2"]), beverage: newBeverage, name: "Farm", bottles: rows };
  draft.groups = [release, { ...group("garage"), beverage: newBeverage, name: "Farm" }];
  const all = setAll(draft, "bar");
  expect(all.groups.flatMap((g) => g.bottles.map((b) => b.location))).toEqual([
    "bar",
    "bar",
    "bar",
  ]);
  expect(all.location).toBe("bar");
  if (!rows[0] || !rows[1]) throw new Error();
  Object.assign(rows[1], { quantity: "2", size: "750", location: "fridge" });
  Object.assign(rows[0], { quantity: "4" });
  expect(submitDraft(draft, w)).toMatchObject({
    command: "edit_beverages",
    arguments: { changes: [{ create: { name: "Farm" } }] },
  });
  draft.groups[0] = { ...release, beverage: "farm" };
  expect(submitDraft(draft, w)).toMatchObject({
    command: "register_bottles",
    arguments: {
      entries: [
        {
          beverage: { id: "farm" },
          action: { add: { quantity: 4, locationId: "garage", volumeMl: 375 } },
        },
        {
          beverage: { id: "farm" },
          action: { add: { quantity: 2, locationId: "fridge", volumeMl: 750 } },
        },
        { beverage: { id: "farm" }, action: { identify: { bottleIds: ["b1", "b2"] } } },
        { beverage: { create: { name: "Farm" } }, action: { add: { locationId: "garage" } } },
      ],
    },
  });
  draft.groups.push({ ...identify(["b2"]), beverage: "wine" });
  expect(() => submitDraft(draft, w)).toThrow(/unavailable/u);
  draft.groups.pop();
  draft.groups.push({ ...group(), beverage: "wine", bottles: [{ ...part(), quantity: "0" }] });
  expect(() => submitDraft(draft, w)).toThrow(/quantity/u);
});

it("copies only unambiguous shared facts and pins the assignment on corrections", () => {
  const w = workspace();
  const b = {
    id: "x",
    beverageId: "wine",
    volumeMl: 750,
    position: "left",
    bottleNumber: "9",
    reserved: true,
    status: "inStock" as const,
    locationId: "garage",
    eligibleForAllocation: false,
  };
  w.data.bottles = [b];
  expect(
    repeat([b, { ...b, id: "other", volumeMl: 375, locationId: "another" }], "bar"),
  ).toMatchObject({
    location: "bar",
    groups: [{ beverage: "wine", bottles: [{ quantity: "1", location: "bar", size: "" }] }],
  });
  const d = correctIdentity(b, "bar");
  expect(() => submitDraft(d, w)).toThrow(/different/u);
  const [g] = d.groups;
  if (!g) throw new Error();
  g.beverage = null;
  expect(submitDraft(d, w)).toMatchObject({
    command: "change_bottles",
    arguments: {
      changes: [
        {
          target: { bottleIds: ["x"] },
          action: { reassign: { expectedBeverageId: "wine", beverageId: null } },
        },
      ],
    },
  });
  w.data.bottles = [{ ...b, beverageId: "changed" }];
  expect(() => submitDraft(d, w)).toThrow(/unavailable/u);
});

it("keeps a deliberate addition on a previously linked capture through a reload", () => {
  const captureId = crypto.randomUUID(),
    version = crypto.randomUUID();
  const draft = {
    ...fresh(),
    reusePhotos: true as const,
    captureId,
    version,
    evidenceIds: [version],
    groups: [{ ...group(), beverage: "new-wine", selectionVersion: version }],
  };
  const review = {
    captureId,
    version,
    evidenceIds: [version],
    reading: null,
    requiresSelection: false,
    operationId: "previous",
    bottles: [{ id: "old", status: "inStock", beverageId: null }],
  };
  const resumed = reopen(draft, review);
  expect(submitDraft(resumed, workspace())).toMatchObject({
    arguments: { entries: [{ beverage: { id: "new-wine" }, action: { add: { quantity: 1 } } }] },
  });
});
