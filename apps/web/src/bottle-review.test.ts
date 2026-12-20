import { describe, expect, it } from "vitest";
import { reviewEdit, type EditDraft } from "./bottle-review.ts";
import { awardInputsForItem, criticReviewInputsForItem } from "./bottle-metadata.ts";
import { formStateForItem, type InventoryItem } from "./inventory-model.ts";
import { inventoryItemFixture } from "./test/catalogue-fixtures.ts";
function edit(item: InventoryItem): EditDraft {
  return {
    form: formStateForItem(item),
    criticReviews: criticReviewInputsForItem(item),
    awards: awardInputsForItem(item),
  };
}
const item = inventoryItemFixture();
describe("editing against the facts reviewed", () => {
  it("keeps both drinking endpoints and vintage status/year together while preserving unrelated fields", () => {
    const draft = edit(item);
    draft.form.drinkFromYear = "2028";
    draft.form.vintageStatus = "non_vintage";
    draft.form.vintageYear = "";
    draft.form.wineNotes = "My note";
    const latest = inventoryItemFixture({
      drinkToYear: 2040,
      vintageYear: 2022,
      country: "New Zealand",
      alcoholPercent: 150,
    });
    const review = reviewEdit("correct-wine", item, draft, latest, new Map());
    expect(review.resolved).toBeUndefined();
    expect(review.differences.filter((row) => row.choice).map((row) => row.label)).toEqual([
      "Vintage",
      "Drinking window",
    ]);
    expect(
      reviewEdit(
        "correct-wine",
        item,
        draft,
        latest,
        new Map([
          ["Vintage", "latest"],
          ["Drinking window", "mine"],
        ]),
      ).resolved?.form,
    ).toEqual({
      ...formStateForItem(latest),
      drinkFromYear: "2028",
      drinkToYear: "2032",
      wineNotes: "My note",
    });
  });
  it("keeps an exact location with its position even on identical rack names", () => {
    const draft = edit(item);
    draft.form.position = "Top";
    const latest = inventoryItemFixture({ storageLocationId: "another" });
    const review = reviewEdit("move", item, draft, latest, new Map());
    expect(review.differences[0]?.latest).toContain("another");
    expect(review.resolved).toBeUndefined();
    expect(
      reviewEdit("move", item, draft, latest, new Map([["Location and position", "mine"]]))
        .resolved,
    ).toEqual(draft);
  });
  it("recognises convergence and keeps a separate new wine draft intact", () => {
    const latest = inventoryItemFixture({
      bottleNotes: "new",
      barcode: "123",
      wineVintageId: "new wine",
    });
    const draft = edit(item);
    draft.form.bottleNotes = "new";
    expect(reviewEdit("edit-bottle", item, draft, latest, new Map()).resolved).toEqual(
      edit(latest),
    );
    expect(reviewEdit("reassign", item, draft, latest, new Map()).resolved).toEqual(draft);
  });
  it("shows a reservation-only conflict while preserving a pending move", () => {
    const draft = edit(item);
    draft.form.position = "Shelf 3";
    const latest = inventoryItemFixture({ reservedFor: "Wedding", stockRevision: 4 });
    const result = reviewEdit("move", item, draft, latest, new Map());
    expect(result.differences).toContainEqual({
      label: "Reserved for",
      before: "Not recorded",
      latest: "Wedding",
    });
    expect(result.resolved).toEqual(draft);
  });
  it("requires a new choice if blend measurements change under a removed grape", () => {
    const latest = inventoryItemFixture({
      grapeConstituents: [{ name: "Shiraz", percentage: 70, blendText: "estate" }],
    });
    const draft = edit(item);
    draft.form.grapeVarieties = ["Cabernet"];
    const review = reviewEdit("correct-wine", item, draft, latest, new Map());
    expect(review.resolved).toBeUndefined();
    expect(review.differences).toContainEqual({
      label: "Blend measurements",
      before: "Not recorded",
      latest: "Shiraz 70% estate",
    });
  });
  it("resolves reviews by source and awards by name, level and nullable year, retaining concurrent additions", () => {
    const common = {
      siteId: item.siteId,
      wineVintageId: item.wineVintageId,
      sourceUrl: null,
      notes: null,
      provenance: null,
      createdAt: "then",
      updatedAt: "then",
    };
    const guide = {
      ...common,
      id: "x",
      reviewSourceId: "guide",
      reviewSourceName: "Guide",
      ratingText: "90",
      ratingScale: null,
      ratingValue: null,
      reviewedAt: null,
    };
    const award = {
      ...common,
      id: "a",
      awardName: "Show",
      awardLevel: "Gold",
      awardYear: null,
      awardBody: null,
      category: null,
      points: 92,
    };
    const original = inventoryItemFixture({ criticReviews: [guide], awards: [award] });
    const latest = inventoryItemFixture({
      criticReviews: [
        { ...guide, id: "y", reviewSourceId: "other", reviewSourceName: "Other" },
        { ...guide, ratingText: "95" },
      ],
      awards: [
        { ...award, id: "b", awardYear: 2021 },
        { ...award, points: 98 },
      ],
    });
    const labelled = reviewEdit(
      "correct-wine",
      original,
      {
        ...edit(original),
        criticReviews: criticReviewInputsForItem(original).map((row) => ({
          ...row,
          notes: "Label",
        })),
      },
      { ...original, criticReviews: [{ ...guide, provenance: "Label" }] },
      new Map(),
    );
    expect(labelled.differences[0]?.latest).toContain("Provenance: Label");
    expect(labelled.differences[0]?.choice?.mine).toContain("Notes: Label");
    const draft = {
      ...edit(original),
      criticReviews: [],
      awards: awardInputsForItem(original).map((row) => ({ ...row, points: "94.50" })),
    };
    const review = reviewEdit("correct-wine", original, draft, latest, new Map());
    expect(review.resolved).toBeUndefined();
    expect(review.differences.filter((change) => change.choice)).toHaveLength(2);
    const result = reviewEdit(
      "correct-wine",
      original,
      draft,
      latest,
      new Map(
        review.differences.flatMap((row) =>
          row.choice ? [[row.choice.key, "mine"] as const] : [],
        ),
      ),
    );
    expect(result.resolved?.criticReviews).toEqual(criticReviewInputsForItem(latest).slice(0, 1));
    expect(result.resolved?.awards).toEqual([
      awardInputsForItem(latest)[0],
      { ...awardInputsForItem(latest)[1], points: "94.50" },
    ]);
  });
});
