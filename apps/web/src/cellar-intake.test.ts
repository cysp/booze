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
  it("sends one mixed claim with the correction", () => {
    const draft = fresh();
    draft.captureId = crypto.randomUUID();
    draft.note = "glare";
    draft.groups = ["4", "3", "2", "3"].map((quantity, i) => ({
      ...group(),
      bottles: [{ ...part(), quantity }],
      beverage: i === 3 ? null : "new",
      name: "Release " + i,
    }));
    const write = submitDraft(draft, workspace());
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
it("preserves unanswered and explicit unidentified choices locally and only submits decisions", () => {
  const draft = fresh();
  draft.captureId = crypto.randomUUID();
  draft.groups = [group(), { ...group(), beverage: null }];
  sessionStorage.setItem("mixed", JSON.stringify({ draft, revision: "r3" }));
  const local = restore(workspace(), "mixed").draft;
  expect(local.groups.map((g) => g.beverage)).toEqual(["", null]);
  expect(() => submitDraft(local, workspace())).toThrow(/Choose a beverage/u);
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

it("counts a new release, correction and instruction toward the guided change limit", () => {
  const draft = fresh();
  draft.captureId = crypto.randomUUID();
  draft.note = "Correction";
  draft.groups = [
    { ...group(), beverage: "new", name: "Farm", bottles: [{ ...part(), quantity: "30" }] },
  ];
  expect(submitDraft(draft, workspace())).toHaveProperty("intake.note", draft.note);
  draft.instruction = "Check the year";
  expect(() => submitDraft(draft, workspace())).toThrow(/32 changes/u);
});
