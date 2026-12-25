import { expect, test } from "vitest";
import { offer } from "./cellar-match.ts";
import type { Beverage } from "./cellar-intake.ts";
const region = { image_index: 1, x: 10, y: 10, width: 65, height: 70 };
const wine = { id: "wine", name: "Farm Red", bottleIds: [], details: { vintage: 2020 } };
function choose(
  name: string,
  views: string[],
  catalogue: Beverage[],
  uncertainties: string[] = [],
  warnings: string[] = [],
) {
  return offer(
    { name, regions: [region], uncertainties },
    {
      warnings,
      raw_text_by_image: views.map((text, i) => ({ text, image_index: i + 1, notes: [] })),
    },
    catalogue,
  )?.id;
}
test("printed wording can match a structured release without copying display punctuation", () => {
  expect(choose("Farm Red 2020", ["Farm Red\n2020"], [wine])).toBe("wine");
  expect(
    choose(
      "Farm Red 2020",
      ["Farm Red\n2020"],
      [wine, { ...wine, id: "copy", name: "Farm Red 2020", details: null }],
    ),
  ).toBeUndefined();
});
test("an exact display name alone cannot authorize a repeat offer", () => {
  const label = "Farm Red · 2020";
  for (const views of [
    ["Farm Red"],
    ["Farm Red 2020", "Farm Red 2021"],
    ["Farm Red 2021", label],
    ["Farm Red 20200"],
  ]) {
    expect(choose(label, views, [wine])).toBeUndefined();
  }
  expect(choose(label, [label], [wine], ["glare"])).toBeUndefined();
  expect(choose(label, [label], [wine], [], ["conflict"])).toBeUndefined();
  expect(
    choose(label, [label], [{ ...wine, details: { vintage: 2020, brand: "Hill" } }]),
  ).toBeUndefined();
});
test("a partial name shared with another edition is not enough", () => {
  const ordinary = { name: "Harbour Gin", id: "plain", details: null, bottleIds: [] };
  expect(
    choose(
      "Harbour Gin",
      ["Harbour Gin"],
      [ordinary, { ...ordinary, id: "navy", details: { edition: "Navy" } }],
    ),
  ).toBeUndefined();
});

test("a duplicate designation alone does not qualify a plain name for a repeat offer", () => {
  expect(
    choose(
      "Rosé",
      ["Rosé"],
      [{ id: "rose", name: "Rosé", details: { designation: "Rosé" }, bottleIds: [] }],
    ),
  ).toBeUndefined();
});

test("typed discovery rules cannot identify a label with omitted accents or reordered terms", () => {
  const release = { ...wine, name: "Farm Rosé" };
  for (const text of ["Farm Rose 2020", "Rosé Farm 2020"]) {
    expect(choose(text, [text], [release])).toBeUndefined();
  }
  expect(choose("Farm Rosé 2020", ["Farm Rosé 2020"], [release])).toBe("wine");
});
