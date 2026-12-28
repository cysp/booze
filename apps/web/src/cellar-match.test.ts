import { expect, test } from "vitest";
import { guidance, labelSuggestion } from "../shared/cellar-match.ts";
import type { Beverage } from "./cellar-intake.ts";
test("a draft suggestion needs explicit, corroborated single-beverage facts", () => {
  const subject = { name: "Farm Red 2020", regions: [{ image_index: 1 }], uncertainties: [] };
  const facts = {
    vintage: { value: "2020", notes: [] },
    bottleVolumeMl: { value: "750", notes: [] },
  };
  const view = { image_index: 1, text: "Farm Red 2020\n750 mL", notes: [] };
  const label = { subjects: [subject], warnings: [], raw_text_by_image: [view], fields: facts };
  expect(labelSuggestion(label)).toEqual({ name: "Farm Red", vintage: "2020", volumeMl: 750 });
  const front = "2020 Farm Red";
  expect(
    labelSuggestion({
      ...label,
      subjects: [{ ...subject, name: front }],
      raw_text_by_image: [{ ...view, text: front }],
    }),
  ).toEqual({ name: "Farm Red", vintage: "2020" });
  expect(
    labelSuggestion({ ...label, fields: { ...facts, vintage: { value: null, notes: [] } } }),
  ).toEqual({ name: subject.name, volumeMl: 750 });
  const magnum = {
    ...label,
    fields: { ...facts, bottleVolumeMl: { value: "1500", notes: [] } },
    raw_text_by_image: [{ ...view, text: subject.name + "\n1500 ml" }],
  };
  expect(labelSuggestion(magnum)).toEqual({ name: "Farm Red", vintage: "2020", volumeMl: 1500 });
  expect(
    labelSuggestion({
      ...label,
      bottle_same_across_images: true,
      raw_text_by_image: [
        { ...view, text: subject.name + "\n750" },
        { image_index: 2, text: "mL", notes: [] },
      ],
    })?.volumeMl,
  ).toBeUndefined();
  expect(
    labelSuggestion({
      ...label,
      raw_text_by_image: [{ ...view, text: view.text + "\n375 ml / lot 2" }],
    })?.volumeMl,
  ).toBeUndefined();
  for (const uncertain of [
    { subjects: [subject, subject] },
    { warnings: ["conflict"] },
    { subjects: [{ ...subject, uncertainties: ["glare"] }] },
    { fields: { ...facts, vintage: { value: "2020", notes: ["maybe"] } } },
    { raw_text_by_image: [{ ...view, text: "Other Red 2020" }] },
  ]) {
    expect(labelSuggestion({ ...label, ...uncertain })).toBeUndefined();
  }
  expect(
    labelSuggestion({ ...label, fields: { vintage: { value: null, notes: [] } } }),
  ).toBeUndefined();
  expect(
    labelSuggestion({
      ...label,
      raw_text_by_image: [{ ...view, text: view.text + "\n2021\n375 ml" }],
    }),
  ).toBeUndefined();
  expect(
    labelSuggestion({ ...label, raw_text_by_image: [{ ...view, text: subject.name }] }),
  ).toEqual({ name: "Farm Red", vintage: "2020" });
  const back = { image_index: 2, text: "Winery address", notes: [] };
  const extra = { ...label, raw_text_by_image: [view, back] };
  expect(labelSuggestion(extra)?.vintage).toBe("2020");
  expect(
    labelSuggestion({ ...extra, raw_text_by_image: [view, { ...back, text: "2021" }] })?.vintage,
  ).toBeUndefined();
  // The uncited photo cannot turn a measurement, founding date or product number into a vintage.
  for (const [name, text] of [
    [subject.name, "Farm Red\nEst. 2020"],
    [subject.name, "Farm Red\n2020 mL"],
    ["Farm 2020 Red", "Farm 2020 Red"],
  ] as const) {
    expect(
      labelSuggestion({
        ...extra,
        bottle_same_across_images: true,
        subjects: [{ ...subject, name }],
        raw_text_by_image: [
          { ...view, text },
          { ...back, text: "2020" },
        ],
      })?.vintage,
    ).toBeUndefined();
  }
});
const suggest = (name: string, text: string, value = "2020") =>
  labelSuggestion({
    warnings: [],
    subjects: [{ name, regions: [{ image_index: 1 }], uncertainties: [] }],
    raw_text_by_image: [{ image_index: 1, text, notes: [] }],
    fields: { vintage: { value, notes: [] } },
  });
test("a draft can separate a printed vintage from reordered wording without guessing an embedded year", () => {
  const expected = { name: "Farm Reserve Red", vintage: "2020" };
  expect(suggest("Farm Reserve Red 2020", "Farm Reserve Red 2020 Australia")).toEqual(expected);
  expect(suggest("Farm Reserve Red", "Farm Reserve Red 2020 Australia")).toEqual(expected);
  expect(suggest("Farm Reserve Red 2020", "Reserve\nFarm\nRed 2020")).toEqual(expected);
  expect(suggest("Farm 2020 Reserve Red", "Farm\n2020\nReserve Red")).toEqual(expected);
  expect(suggest("Farm Reserve Red 2020", "Reserve\nFarm\nRed\n2020\nEst. 1851")).toEqual(expected);
  expect(
    suggest("Farm Reserve Red 2020", "Farm Reserve Red\n2020\nNSW 2800\n02 4878 5236"),
  ).toEqual(expected);
  expect(suggest("Farm Red 2800", "Farm Red\nNSW 2800", "2800")).toBeUndefined();
  expect(suggest("Farm Red NV", "Farm Red NV\n1890", "NV")).toBeUndefined();
  expect(suggest("Farm Red NV", "NV\nFarm Red", "NV")).toEqual({ name: "Farm Red", vintage: "NV" });
  for (const [name, text] of [
    ["Farm Red 2020", "2020\nOther Red"],
    ["Farm Red 2020", "Farm Red\nEst. 2020"],
    ["Farm Red 2020", "2020\nFarm Red\n2021"],
    ["Farm Red 2020", "Farm Red\n2020\nNSW 2800\n2019"],
    ["Farm Red 2020", "Farm Red\n2020 mL"],
    ["Farm 2020 Red", "Farm 2020 Red"],
    ["Farm Red 2020", "Farm 2020 Red"],
    ["Farm 2020 Red 2020", "Farm Red\n2020"],
  ] as const)
    expect(suggest(name, text)).toBeUndefined();
});
test("only a separately supported year can come from stacked digits or a decorated year line", () => {
  const expected = { name: "Farm Red", vintage: "2020" };
  expect(suggest("Farm Red 2020", "20\n20\nRED\nFARM")).toEqual(expected);
  expect(suggest("Farm Red 2020", "Farm\nRed\n— 2020 —")).toEqual(expected);
  expect(suggest("Farm Red 2020", "Farm Red\n20 20")).toBeUndefined();
  expect(suggest("Farm Red 2020", "Farm Red\n20\n21\n2020")).toBeUndefined();
  expect(suggest("Farm Red 2020", "Farm Red\n20\n20 mL")).toBeUndefined();
  expect(suggest("Farm Red", "Farm Red\n20\n20", "")).toBeUndefined();
  expect(suggest("Farm Red 2020", "Farm Red\n2020\n18\n99")).toBeUndefined();
  expect(suggest("Farm Red 1899", "Farm Red\n18\n99", "1899")?.vintage).toBe("1899");
});
test("address, establishment and measurement numbers neither supply nor contradict a vintage", () => {
  for (const text of [
    "Mascot NSW 2020",
    "Sydney NSW 2000",
    "Sydney NSW\n2000",
    "Mascot NSW\n20\n20",
    "Est.\n20\n20",
    "Established\n2020",
    "Born 2020",
    "Altitude 2020\nmetres",
    "20\n20\nm",
    "Est. 1851",
  ]) {
    expect(suggest("Farm Red 2020", "Farm Red\n" + text), text).toBeUndefined();
    expect(suggest("Farm Red 2021", "Farm Red\n2021\n" + text, "2021"), text).toEqual({
      name: "Farm Red",
      vintage: "2021",
    });
  }
});
test("size can stand alone when the title was rearranged, but must agree with every printed size", () => {
  const subject = { name: "Farm Red 2020", regions: [{ image_index: 1 }], uncertainties: [] };
  const suggestion = (text: string, value = "750") =>
    labelSuggestion({
      subjects: [subject],
      warnings: [],
      bottle_same_across_images: true,
      raw_text_by_image: [
        { image_index: 1, text: "Farm 2020 Red", notes: [] },
        { image_index: 2, text, notes: [] },
      ],
      fields: {
        vintage: { value: "2020", notes: [] },
        bottleVolumeMl: { value, notes: [] },
      },
    });
  expect(suggestion("75 cL\n0,75 L\n750 mL")).toEqual({ volumeMl: 750 });
  expect(suggestion("75 cL", "75 cL")).toEqual({ volumeMl: 750 });
  expect(suggestion("0.75 L", "0.75 L")).toEqual({ volumeMl: 750 });
  expect(suggestion("0 mL", "0 mL")).toBeUndefined();
  expect(suggestion("75 cL", "750 mL")).toEqual({ volumeMl: 750 });
  expect(suggestion("375 mL", "375ml")).toEqual({ volumeMl: 375 });
  expect(suggestion("750 mL", "750 cL")).toBeUndefined();
  expect(suggestion("750 mL\n375 mL", "750 mL")).toBeUndefined();
  expect(suggestion("750", "750 mL")).toBeUndefined();
  expect(suggestion("750 mL\n1.5L")).toBeUndefined();
  expect(suggestion("750")).toBeUndefined();
});
const region = { image_index: 1, x: 10, y: 10, width: 65, height: 70 };
const wine = { id: "wine", name: "Farm Red", details: { vintage: 2020 } };
test("descriptions and missing optional facts do not hide a supported release", () => {
  const subject = { name: "Farm Red 2020", regions: [region], uncertainties: [] };
  const view = {
    image_index: 1,
    text: "Farm Red\n2020\n750 mL",
    notes: ["Single front label visible on bottle."],
  };
  const label = {
    subjects: [subject],
    warnings: [],
    raw_text_by_image: [view],
    fields: {
      vintage: { value: "2020", notes: [] },
      alcoholPercent: { value: null, notes: ["Not visible on front label."] },
      bottleVolumeMl: { value: "750", notes: ["Last digit uncertain"] },
    },
  };
  expect(guidance(subject, label, [wine]).repeat).toBe(wine);
  expect(labelSuggestion(label)).toEqual({ name: "Farm Red", vintage: "2020" });

  const obscured = { ...subject, uncertainties: ["Glare could hide an edition"] };
  expect(guidance(obscured, label, [wine]).repeat).toBeUndefined();
  expect(labelSuggestion({ ...label, subjects: [obscured] })).toBeUndefined();
  const unrelated = {
    ...label,
    bottle_same_across_images: false,
    raw_text_by_image: [view, { ...view, image_index: 2, text: "750 mL" }],
  };
  expect(guidance(subject, unrelated, [wine]).repeat).toBeUndefined();
  expect(labelSuggestion(unrelated)).toBeUndefined();
  for (const fields of [
    { vintage: { value: "2020", notes: ["Possibly 2021"] } },
    { ...label.fields, brandName: { value: "Farm", notes: ["Producer unclear"] } },
    { ...label.fields, alcoholPercent: { value: "12", notes: ["Possibly 17"] } },
  ]) {
    expect(guidance(subject, { ...label, fields }, [wine]).repeat).toBeUndefined();
    expect(labelSuggestion({ ...label, fields })).toBeUndefined();
  }
});

test("a standalone printed strength is a fact, including alc/vol, never a release qualifier", () => {
  const name = "Mallow Ridge Silver Creek Riesling 2022";
  const bottle = {
    ...wine,
    name: "Mallow Ridge Silver Creek Riesling",
    details: {
      vintage: 2022,
      percentageOfAlcoholByVolume: 12.5,
    },
  };
  const view = {
    image_index: 1,
    text: "Mallow Ridge\nSilver Creek Riesling\n2022\n750 mL\n12.5% alc/vol",
    notes: ["Single front label visible on bottle."],
  };
  const label = { warnings: [], raw_text_by_image: [view] };
  const subject = { name, regions: [region], uncertainties: [] };
  expect(guidance(subject, label, [bottle]).repeat).toBe(bottle);
  for (const extra of ["12% ALC/VOL", "Black Label"]) {
    const second = { image_index: 2, text: extra, notes: [] };
    expect(
      guidance(subject, { ...label, raw_text_by_image: [view, second] }, [bottle]).repeat,
    ).toBeUndefined();
  }
});
function choose(
  name: string,
  views: string[],
  catalogue: Beverage[],
  uncertainties: string[] = [],
  warnings: string[] = [],
) {
  return guidance(
    { name, regions: [region], uncertainties },
    {
      warnings,
      raw_text_by_image: views.map((text, i) => ({ text, image_index: i + 1, notes: [] })),
    },
    catalogue,
  ).repeat?.id;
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
  const ordinary = { name: "Harbour Gin", id: "plain", details: null };
  expect(
    choose(
      "Harbour Gin",
      ["Harbour Gin"],
      [ordinary, { ...ordinary, id: "navy", details: { edition: "Navy" } }],
    ),
  ).toBeUndefined();
});

test("a catalogue name in the cited label is a lead, even if the subject is not verbatim", () => {
  const white = { id: "one", name: "Valley White", details: { vintage: 2021 } };
  const subject = { name: "Hill Valley White 2021", regions: [region], uncertainties: [] };
  const label = {
    warnings: [],
    fields: { vintage: { value: "2021", notes: [] }, brandName: { value: "Hill", notes: [] } },
    raw_text_by_image: [{ image_index: 1, text: "Hill\nValley White\n’21", notes: [] }],
  };
  const other = { ...white, id: "other", details: { vintage: 2020 } };
  const result = guidance(subject, label, [other, white]);
  expect(result.repeat).toBeUndefined();
  expect(result.compare).toBe(white);
  expect(guidance(subject, label, [other]).compare).toBeUndefined();
  expect(
    guidance(subject, label, [{ ...white, details: { brand: "Ridge" } }]).compare,
  ).toBeUndefined();
  expect(guidance(subject, { ...label, raw_text_by_image: [] }, [white]).compare).toBeUndefined();
  expect(guidance(subject, label, [white, { ...white, id: "copy" }]).compare).toBeUndefined();
});

test("a dated comparison needs an unambiguous vintage and a unique catalogue result", () => {
  const subject = { name: "Estate Farm Red", regions: [region], uncertainties: [] };
  const label = {
    warnings: [],
    raw_text_by_image: [{ image_index: 1, text: subject.name, notes: [] }],
  };
  const dated = { ...label, fields: { vintage: { value: "2020", notes: [] } } };
  const other = { ...wine, id: "another", name: "Farm Réd Reserve" };
  expect(guidance(subject, dated, [wine]).compare).toBe(wine);
  for (const decision of [
    guidance(subject, label, [wine]),
    guidance(subject, dated, [wine, other]),
    guidance(subject, { ...dated, fields: { vintage: { value: "2020", notes: ["Glare"] } } }, [
      wine,
    ]),
  ]) {
    expect(decision.repeat).toBeUndefined();
    expect(decision.compare).toBeUndefined();
    expect(decision.search).toBe("Farm Red · 2020");
  }
});

test("two views of one bottle can support a draft but cannot assemble a catalogue name", () => {
  const subject = {
    name: "Farm by Valley Red 2020",
    regions: [region, { ...region, image_index: 2 }],
    uncertainties: [],
  };
  const front = { image_index: 1, text: "Farm\nby Valley", notes: [] };
  const back = { image_index: 2, text: "Red 2020\nAt 1030 metres", notes: [] };
  const label = {
    bottle_same_across_images: true,
    subjects: [subject],
    warnings: [],
    raw_text_by_image: [front, back],
    fields: { vintage: { value: "2020", notes: [] } },
  };
  for (const raw_text_by_image of [
    [front, back],
    [back, front],
  ]) {
    const reading = { ...label, raw_text_by_image };
    expect(labelSuggestion(reading)).toEqual({ name: "Farm by Valley Red", vintage: "2020" });
    const choice = guidance(subject, reading, [wine]);
    expect(choice.compare).toBeUndefined();
    expect(choice.repeat).toBeUndefined();
  }
  for (const reading of [
    { ...label, bottle_same_across_images: false },
    { ...label, bottle_same_across_images: undefined },
    { ...label, subjects: [subject, subject] },
    { ...label, warnings: ["Possibly different bottles"] },
    { ...label, raw_text_by_image: [front, { ...back, text: "Other 2020" }] },
  ]) {
    expect(labelSuggestion(reading)).toBeUndefined();
    expect(guidance(subject, reading, [wine]).compare).toBeUndefined();
  }
  const partial = { ...subject, regions: [region] };
  const uncited = { ...label, subjects: [partial] };
  expect(labelSuggestion(uncited)).toBeUndefined();
  expect(guidance(partial, uncited, [wine]).compare).toBeUndefined();
  expect(
    labelSuggestion({
      ...label,
      bottle_same_across_images: undefined,
      raw_text_by_image: [
        { ...front, text: "Farm by Valley Red" },
        { ...back, text: "2020" },
      ],
    }),
  ).toBeUndefined();
  for (const [a, b] of [
    ["Farm by Valley Red\n20", "20"],
    ["Farm by Valley Red 2020", "2021"],
    ["Farm by Valley Red", "Altitude 2020 metres"],
    ["Farm by Valley Red", "Established\n2020"],
    ["Farm by Valley Red", "Mascot NSW 2020"],
  ] as const) {
    expect(
      labelSuggestion({
        ...label,
        raw_text_by_image: [
          { ...front, text: a },
          { ...back, text: b },
        ],
      }),
    ).toBeUndefined();
  }
});
test("a second view cannot rescue reversed or duplicated product wording", () => {
  const subject = {
    name: "Farm Red 2020",
    regions: [region, { ...region, image_index: 2 }],
    uncertainties: [],
  };
  const label = {
    bottle_same_across_images: true,
    subjects: [subject],
    warnings: [],
    raw_text_by_image: [
      { image_index: 1, text: "Red Farm", notes: [] },
      { image_index: 2, text: "2020", notes: [] },
    ],
  };
  expect(guidance(subject, label, [wine]).compare).toBeUndefined();
  const doubled = { ...subject, name: "Farm Farm Red 2020" };
  expect(
    guidance(doubled, { ...label, subjects: [doubled] }, [{ ...wine, name: "Farm Farm Red" }])
      .compare,
  ).toBeUndefined();
});
test("an interrupted product can support comparison on one cited label", () => {
  const release = { ...wine, name: "Hill Top Red" };
  const subject = { name: "Hill Top Valley Red 2020", regions: [region], uncertainties: [] };
  const view = { image_index: 1, text: "Hill Top\nValley\nRed\n2020", notes: [] };
  const label = {
    warnings: [],
    raw_text_by_image: [view],
    fields: { vintage: { value: "2020", notes: [] } },
  };
  const compare = guidance(subject, label, [release]);
  expect(compare.compare).toBe(release);
  expect(compare.repeat).toBeUndefined();
  const printed = { ...subject, name: "Hill Top Red 2020" };
  expect(guidance(printed, label, [release]).compare).toBe(release);
  const split = {
    ...label,
    raw_text_by_image: [
      { ...view, text: "Hill Top" },
      { ...view, image_index: 2, text: "Red 2020" },
    ],
  };
  expect(
    guidance({ ...subject, regions: [region, { ...region, image_index: 2 }] }, split, [release])
      .compare,
  ).toBeUndefined();
  expect(
    guidance(subject, { ...label, subjects: [subject, printed] }, [release]).compare,
  ).toBeUndefined();
  expect(
    guidance(subject, label, [{ ...release, details: { vintage: 2021 } }]).compare,
  ).toBeUndefined();
  expect(
    guidance(subject, label, [release, { ...release, id: "unspecified", details: null }]).compare,
  ).toBeUndefined();
  expect(
    guidance({ ...subject, name: "Hill Top Redder 2020" }, label, [release]).compare,
  ).toBeUndefined();
});
test("a conflicting printed year vetoes a comparison even when the structured vintage is missing", () => {
  const subject = { name: "Farm Red 2021", regions: [region], uncertainties: [] };
  const reading = {
    warnings: [],
    subjects: [subject],
    fields: { vintage: { value: null, notes: [] } },
    raw_text_by_image: [{ image_index: 1, text: subject.name, notes: [] }],
  };
  expect(guidance(subject, reading, [wine]).compare).toBeUndefined();
});
test.each([
  ["another bottle", ["Farm Red", "Other 2020"], false],
  ["a conflicting printed year", ["Farm Red 2021"], true],
  ["a contradictory second view", ["Farm Red 2020", "20\n21"], true],
] as const)("a structured year cannot override %s", (_, views, same) => {
  const subject = { name: "Farm Red", regions: [region], uncertainties: [] };
  const label = {
    warnings: [],
    subjects: [subject],
    bottle_same_across_images: same,
    fields: { vintage: { value: "2020", notes: [] } },
    raw_text_by_image: views.map((text, i) => ({ image_index: i + 1, text, notes: [] })),
  };
  const result = guidance(subject, label, [wine]);
  expect(result.repeat).toBeUndefined();
  expect(result.compare).toBeUndefined();
});
test("an explicitly recorded numeric brand is not a conflicting vintage", () => {
  const release = { ...wine, details: { ...wine.details, brand: "1889" } };
  const name = "1889 Farm Red 2020";
  expect(choose(name, [name], [release])).toBe("wine");
});
test("a comparison cannot rearrange or reuse product words to create a rival", () => {
  const subject = { name: "Farm Red 2020", regions: [region], uncertainties: [] };
  const label = {
    warnings: [],
    raw_text_by_image: [{ image_index: 1, text: subject.name, notes: [] }],
  };
  for (const name of ["Red Farm", "Farm Farm Red"]) {
    const other = { ...wine, name, id: "other" };
    expect(guidance(subject, label, [other]).compare).toBeUndefined();
    expect(guidance(subject, label, [wine, other]).repeat).toBe(wine);
  }
});
test("a shorter interrupted name cannot displace an exact supported release", () => {
  const reserve = { ...wine, id: "reserve", name: "Farm Reserve Red" };
  const name = "Farm Reserve Red 2020";
  expect(choose(name, [name], [wine, reserve])).toBe("reserve");
  expect(choose(name, [name], [reserve, wine])).toBe("reserve");
});
test("an interrupted name cannot qualify for a named Add even if the same words are on the label", () => {
  const subject = { name: "Farm Ridge Red 2020", regions: [region], uncertainties: [] };
  const row = { ...wine, details: { ...wine.details, brand: "Ridge" } };
  const label = {
    warnings: [],
    raw_text_by_image: [{ image_index: 1, text: "Ridge Farm Red 2020", notes: [] }],
  };
  const choice = guidance(subject, label, [row]);
  expect(choice.search).toBe("Ridge · Farm Red · 2020");
  expect(choice.compare).toBeUndefined();
  expect(choice.repeat).toBeUndefined();
  const dated = { ...label, fields: { vintage: { value: "2020", notes: [] } } };
  expect(guidance(subject, dated, [row]).compare).toBe(row);
});
test("a redundant designation cannot veto independent evidence for the release", () => {
  const row = { ...wine, details: { vintage: 2020, designation: "Red" } };
  const full = { ...row, details: { vintage: 2020, designation: "Farm Red" } };
  for (const release of [row, full]) {
    expect(choose("Farm Red 2020", ["2020\nFarm Red"], [release])).toBe("wine");
    expect(choose("Farm Red 2020", ["Farm Red"], [release])).toBeUndefined();
    expect(choose("Farm Red 2020", ["Farm Red 2020", "Black Label"], [release])).toBeUndefined();
    expect(
      choose(
        "Farm Red 2020",
        ["Farm Red 2020"],
        [release, { ...wine, id: "unknown", details: null }],
      ),
    ).toBeUndefined();
    expect(
      choose(
        "Farm Red 2020",
        ["Farm Red 2020"],
        [{ ...release, details: { ...release.details, edition: "Reserve" } }],
      ),
    ).toBeUndefined();
  }
});

test("a rearranged year cannot be borrowed from another subject on the same view", () => {
  const subject = { name: "Farm Red 2020", regions: [region], uncertainties: [] };
  const other = { ...subject, name: "2020" };
  const label = {
    warnings: [],
    subjects: [subject, other],
    raw_text_by_image: [{ image_index: 1, text: "2020\nFarm Red", notes: [] }],
  };
  expect(guidance(subject, label, [wine]).repeat).toBeUndefined();
});

test("a duplicate designation alone does not qualify a plain name for a repeat offer", () => {
  expect(
    choose("Rosé", ["Rosé"], [{ id: "rose", name: "Rosé", details: { designation: "Rosé" } }]),
  ).toBeUndefined();
});

test("typed discovery rules cannot identify a label with omitted accents or reordered terms", () => {
  const release = { ...wine, name: "Farm Rosé" };
  for (const text of ["Farm Rose 2020", "Rosé Farm 2020"]) {
    expect(choose(text, [text], [release])).toBeUndefined();
  }
  expect(choose("Farm Rosé 2020", ["Farm Rosé 2020"], [release])).toBe("wine");
});
test("a digit in a name and a sibling with missing details cannot prove a release", () => {
  const plain = { ...wine, details: null };
  expect(choose("House 1890", ["House 1890"], [{ ...plain, name: "House 1890" }])).toBeUndefined();
  expect(
    choose("Farm Red 2020", ["Farm Red 2020"], [wine, { ...plain, id: "unknown" }]),
  ).toBeUndefined();
});
test("only compatible releases appear in a comparison", () => {
  const front = { name: "Farm Red", regions: [region], uncertainties: [] };
  const reading = {
    warnings: [],
    raw_text_by_image: [{ image_index: 1, text: "Farm Red 2020", notes: [] }],
    fields: { vintage: { value: "2020", notes: [] } },
  };
  const black = { ...wine, details: { designation: "Black", vintage: 2020 } };
  const gold = { ...wine, id: "gold", details: { designation: "Gold", vintage: 2021 } };
  expect(guidance(front, reading, [black, gold]).alternatives).toEqual([]);
  expect(guidance(front, reading, [wine, gold]).repeat?.id).toBe(wine.id);
  expect(
    guidance(front, reading, [wine, gold, { ...wine, id: "missing", details: null }]).repeat,
  ).toBeUndefined();
  expect(
    guidance(front, reading, [
      black,
      { ...gold, details: { designation: "Gold", vintage: 2020 } },
    ]).alternatives.map((o) => o.id),
  ).toEqual(["wine", "gold"]);
});
test("comparison includes incomplete and differently labelled siblings", () => {
  const subject = { name: "Farm Red", regions: [region], uncertainties: [] };
  const front = {
    warnings: [],
    subjects: [subject],
    raw_text_by_image: [{ image_index: 1, text: subject.name, notes: [] }],
  };
  const other = { ...wine, id: "other", details: { vintage: 2021 } };
  const siblings = [wine, other];
  const many = [2019, 2020, 2021, 2022].map((vintage) => ({
    ...wine,
    id: String(vintage),
    details: { vintage },
  }));
  const broad = guidance(subject, front, many);
  expect(broad.alternatives).toEqual([]);
  expect(Array.from(broad.vintages?.keys() ?? [])).toEqual(["2019", "2020", "2021", "2022"]);
  expect(guidance(subject, front, [...many, { ...wine, details: null }]).vintages).toBeUndefined();
  expect(guidance(subject, front, many, true).vintages).toBeUndefined();
  expect(guidance(subject, front, siblings).alternatives).toEqual(siblings);
  for (const options of [
    [...siblings, { ...wine, name: "Farm Red Reserve", id: "reserve", details: null }],
    [wine, { ...other, details: { ...other.details, brand: "Another" } }],
    [...siblings, { ...wine, id: "missing", details: null }],
  ])
    expect(guidance(subject, front, options).alternatives).toEqual(options);
  expect(
    guidance(subject, { ...front, subjects: [subject, { ...subject, name: "Second" }] }, siblings)
      .alternatives,
  ).toEqual([]);
  expect(
    guidance(
      subject,
      { ...front, raw_text_by_image: [{ image_index: 1, text: "Farm Red 2020", notes: [] }] },
      siblings,
    ).repeat,
  ).toBeUndefined();
});
test("a repeat cites the supporting view and a contradictory strength vetoes it", () => {
  const subject = {
    name: "Farm Red",
    regions: [region, { ...region, image_index: 2 }],
    uncertainties: [],
  };
  const label = {
    warnings: [],
    raw_text_by_image: [
      { image_index: 1, text: "Farm Red", notes: [] },
      { image_index: 2, text: "Farm Red 2020\n58.8% ABV", notes: [] },
    ],
    fields: { vintage: { value: "2020", notes: [] }, alcoholPercent: { value: "58.8", notes: [] } },
  };
  const bottle = (strength: number) => ({
    ...wine,
    details: { ...wine.details, percentageOfAlcoholByVolume: strength },
  });
  expect(guidance(subject, label, [bottle(40)]).repeat).toBeUndefined();
  expect(guidance(subject, label, [bottle(58.8)])).toMatchObject({
    repeat: wine,
    supportingView: 2,
  });
});
test("extra release wording keeps a comparison candidate without naming an Add", () => {
  const subject = { name: "Farm Red", regions: [region], uncertainties: [] };
  for (const text of [
    "Farm Red Black Label 2020",
    "Farm Red\nBlack Label\n2020",
    "Farm Red 2020\nBlack Label",
    "Reserve Farm Red 2020",
    "Farm Red 2020\nThe founder was born 1731.",
  ]) {
    const result = guidance(
      subject,
      {
        warnings: [],
        fields: { vintage: { value: "2020", notes: [] } },
        raw_text_by_image: [{ text, image_index: 1, notes: [] }],
      },
      [wine],
    );
    expect(result.repeat).toBeUndefined();
    expect(result.compare?.id).toBe("wine");
    const named = guidance(
      { ...subject, name: text },
      { warnings: [], raw_text_by_image: [{ image_index: 1, text, notes: [] }] },
      [wine],
    );
    expect(named.search).toBe("Farm Red · 2020");
    expect(named.compare).toBeUndefined();
  }
});

test("strength contradictions and extra wording on another view veto the shortcut", () => {
  const release = { ...wine, details: { vintage: 2020, percentageOfAlcoholByVolume: 40 } };
  const subject = {
    name: "Farm Red 2020",
    regions: [region, { ...region, image_index: 2 }],
    uncertainties: [],
  };
  const result = (text: string, value: string | null) =>
    guidance(
      subject,
      {
        warnings: [],
        fields: { vintage: { value: "2020", notes: [] }, alcoholPercent: { value, notes: [] } },
        raw_text_by_image: [
          { image_index: 1, text: subject.name, notes: [] },
          { image_index: 2, text, notes: [] },
        ],
      },
      [release],
    );
  for (const value of ["58.8% ABV", null, "40"])
    expect(result("58.8% ABV", value).repeat).toBeUndefined();
  expect(result("40% ABV", "58,8% ABV").repeat).toBeUndefined();
  expect(result("40% ABV", null).repeat?.id).toBe("wine");
  expect(result("Black Label", null).compare?.id).toBe("wine");
});
