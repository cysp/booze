import { describe, it, expect } from "vitest";
import { batch, group, fresh, repeat, restore, snapshot, type Workspace } from "./cellar-intake.ts";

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
        quantity: "2",
        source: {
          readingId: crypto.randomUUID(),
          region: { image_index: 1, x: 0, y: 0, width: 60, height: 80 },
        },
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
    ).toEqual({ ...fresh("garage"), groups: [{ ...group(), beverage: "v", size: "750" }] });
  });
  it("sends one reviewed mixed claim or just a note, including the same immutable citation", () => {
    const draft = fresh();
    draft.captureId = crypto.randomUUID();
    draft.note = "glare";
    draft.groups = ["4", "3", "2", "3"].map((quantity, i) => ({
      ...group(),
      quantity,
      beverage: i === 3 ? "" : "new",
      name: "Release " + i,
    }));
    const write = batch(draft, workspace());
    expect(write.captureId).toBe(draft.captureId);
    expect(write.actions.filter((a) => a.type === "bottle")).toHaveLength(12);
    const review = batch(draft, workspace(), true);
    expect(review.captureId).toBeUndefined();
    expect(review.actions).toMatchObject([
      { type: "note", fields: { evidence: { captureId: draft.captureId } } },
    ]);
  });
  it("keeps exact pending writes separate from local edits and other owners", () => {
    const draft = fresh();
    const write = batch(draft, workspace());
    const state = { draft, revision: "r3", pending: { write, reset: true } };
    sessionStorage.setItem("first", JSON.stringify(state));
    expect(restore(workspace(), "first")).toEqual(state);
    expect(restore(workspace(), "second").pending).toBeUndefined();
  });
});
