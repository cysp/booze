import { describe, expect, it } from "vitest";
import { rackCheckSchema } from "../shared/rack-check.ts";
import { inventoryItemFixture } from "./test/catalogue-fixtures.ts";
import { compare, identify, reconcile, trackedBottles, matchesGroup } from "./rack-count.ts";

const first = { ...inventoryItemFixture(), ordinary: true, stockRevision: 0, reservedFor: null };
function check(...bottles: unknown[]) {
  return rackCheckSchema.parse({
    rackId: "location-left",
    siteId: "site-owner",
    canEdit: true,
    stockKey: "key",
    bottles,
  });
}
describe("comparing a physical count with live stock", () => {
  it("separates wine identities and sizes even with identical labels and keeps blank distinct from zero", () => {
    const rack = check(
      first,
      { ...first, id: "2", volumeMl: 1500 },
      { ...first, id: "3", wineVintageId: "similar" },
    );
    const draft = reconcile(rack, null);
    expect(draft.lines).toHaveLength(3);
    expect(compare(draft, rack).map((row) => row.state)).toEqual([
      "unchecked",
      "unchecked",
      "unchecked",
    ]);
    expect(
      compare({ ...draft, lines: draft.lines.map((line) => ({ ...line, observed: 0 })) }, rack).map(
        (row) => row.missing,
      ),
    ).toEqual([1, 1, 1]);
    expect(matchesGroup("Château de la Loire · 750 ml", "750 loire chateau")).toBe(true);
  });
  it("retains the opening membership on an equal-count swap and posts only identified IDs", () => {
    const rack = check(first, { ...first, id: "2" });
    const draft = reconcile(rack, null);
    const live = check({ ...first, stockRevision: 1 }, { ...first, id: "3" });
    const resumed = reconcile(live, {
      ...draft,
      lines: draft.lines.map((line) => ({ ...line, observed: 2 })),
    });
    expect(compare(resumed, live)[0]).toMatchObject({
      changed: true,
      state: "matched",
      arrived: 1,
      left: ["2"],
      revised: 1,
    });
    expect([...trackedBottles(resumed)]).toEqual([]);
  });
  it("counts an identified outsider once, exposing a hidden shortage and subsequent source changes", () => {
    const outside = { ...first, id: " 17 / ", storageLocationId: "B", bottleNotes: "blue" };
    const rack = check(first, outside);
    const draft = identify(reconcile(rack, null), outside);
    expect(identify(draft, outside)).toEqual(draft);
    expect([...trackedBottles(draft)]).toEqual([outside.id]);
    const moved = check(first, {
      ...outside,
      stockRevision: 1,
      storageLocationId: "C",
      bottleNotes: "red",
    });
    expect(compare(draft, moved)[0]).toMatchObject({
      changed: true,
      changedIdentities: new Set([outside.id]),
      missing: 1,
      elsewhere: [{ bottleNotes: "red" }],
      line: { observed: 1 },
    });
    expect(compare(draft, check(first))[0]).toMatchObject({
      state: "ambiguous",
      missing: 0,
      extra: 0,
    });
    expect(compare(draft, check(first, { ...outside, volumeMl: 375 }))[0]?.state).toBe("ambiguous");
  });
  it("shows renamed stock when the whole group was listed elsewhere", () => {
    const outsider = { ...first, storageLocationId: null };
    const draft = identify(reconcile(check(), null), outsider);
    const review = compare(draft, check({ ...outsider, displayName: "New name" }));
    expect(review[0]?.label).toContain("New name");
    expect(review[0]?.changed).toBe(true);
  });
});
