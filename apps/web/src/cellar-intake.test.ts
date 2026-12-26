import { describe, it, expect } from "vitest";
import {
  reopen,
  submitDraft,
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
    expect(submitDraft(draft, workspace()).actions).toEqual([
      {
        quantity: 2,
        kind: "create",
        type: "bottle",
        fields: { locationId: "garage", beverageId: null },
      },
    ]);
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
      captureId: draft.captureId,
      actions: [
        { type: "beverage", fields: { name: "Release 0" } },
        { type: "bottle", quantity: 4, fields: { beverageId: { created: 0 } } },
        { type: "beverage", fields: { name: "Release 1" } },
        { type: "bottle", quantity: 3, fields: { beverageId: { created: 2 } } },
        { type: "beverage", fields: { name: "Release 2" } },
        { type: "bottle", quantity: 2, fields: { beverageId: { created: 4 } } },
        { type: "bottle", quantity: 3, fields: { beverageId: null } },
        { type: "note", fields: { text: "glare", evidence: { captureId: draft.captureId } } },
      ],
    });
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
    actions: [
      { fields: { locationId: "garage", beverageId: "wine" }, selectionVersion: next },
      { fields: { beverageId: "other" } },
      { fields: { beverageId: null } },
    ],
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

it("counts expanded quantities, a new release and a note toward the change limit", () => {
  const draft = fresh();
  draft.captureId = crypto.randomUUID();
  draft.note = "Correction";
  draft.groups = [
    { ...group(), beverage: "new", name: "Farm", bottles: [{ ...part(), quantity: "30" }] },
  ];
  expect(submitDraft(draft, workspace()).actions).toHaveLength(3);
  draft.groups.push({ ...group(), beverage: null });
  expect(() => submitDraft(draft, workspace())).toThrow(/32 changes/u);
});
