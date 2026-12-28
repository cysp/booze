import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";

import {
  BottleOcrError,
  cellarExtraction,
  defaultBottleExtractorConfig,
  extractBottleLabelEvidence,
} from "./bottle-ocr.ts";

const textFields = [
  "brandName",
  "displayName",
  "vintage",
  "wineType",
  "wineColor",
  "country",
  "region",
  "appellation",
  "classification",
  "alcoholPercent",
  "bottleVolumeMl",
  "addressQualification",
  "description",
  "drinkingAdvice",
];

function extraction() {
  return {
    model_role: "extractor",
    subjects: [],
    bottle_same_across_images: true,
    raw_text_by_image: [
      { image_index: 1, text: "Front label", notes: [] as unknown[] },
      { image_index: 2, text: "Back label", notes: [] as unknown[] },
    ],
    canonical_label_text_lines: ["Front label", "Back label"],
    fields: {
      ...Object.fromEntries(
        textFields.map((field) => [
          field,
          {
            value: null,
            confidence: 0,
            evidence: [],
            notes: [] as unknown[],
          },
        ]),
      ),
      wineryName: { value: null, confidence: 0, evidence: [] as string[], notes: [] as unknown[] },
      grapeVarieties: { value: [], confidence: 0, evidence: [], notes: [] as unknown[] },
    },
    overall_confidence: 0,
    warnings: [] as string[],
  };
}

await describe("OCR extractor response validation", async () => {
  await it("omits maxItems throughout the provider schema and discards provider diagnostics", async (t) => {
    const payload = extraction();
    const rawResponse = {
      provider: "fixture-provider",
      id: "fixture-request",
      choices: [{ message: { content: JSON.stringify(payload) } }],
    };
    const requests: RequestInit[] = [];
    t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
      requests.push(init);
      return Response.json(rawResponse);
    });
    const result = await extractBottleLabelEvidence({
      gatewayToken: "test-token",
      gatewayUrl: "https://ocr.invalid/chat/completions",
      imageContent: [],
    });
    assert.equal(requests.length, 1);
    const [init] = requests;
    assert.ok(typeof init?.body === "string");
    const request = z
      .object({
        model: z.string(),
        max_tokens: z.number(),
        temperature: z.never().optional(),
        provider: z.strictObject({
          require_parameters: z.literal(true),
          only: z.tuple([z.literal("google-ai-studio")]),
          allow_fallbacks: z.literal(false),
        }),
        response_format: z.object({
          type: z.literal("json_schema"),
          json_schema: z.object({
            strict: z.literal(true),
            schema: z.record(z.string(), z.unknown()),
          }),
        }),
      })
      .parse(JSON.parse(init.body));
    assert.equal(request.model, "google/gemini-3.5-flash-lite");
    assert.equal(request.max_tokens, 6_000);
    assert.equal(init.redirect, "error");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("cf-aig-authorization"), "Bearer test-token");
    assert.equal(headers.get("cf-aig-no-wholesale"), "true");
    assert.equal(headers.get("cf-aig-collect-log"), "false");
    assert.equal(headers.get("cf-aig-collect-log-payload"), "false");
    assert.equal(headers.get("cf-aig-max-attempts"), "1");
    assert.equal(headers.get("cf-aig-skip-cache"), "true");
    const schema = request.response_format.json_schema.schema;
    const wireSchema = JSON.stringify(schema);
    assert.equal("$schema" in schema, false);
    const properties = z.record(z.string(), z.unknown()).parse(schema["properties"]);
    assert.deepEqual(properties["model_role"], { type: "string", enum: ["extractor"] });
    const fields = z
      .object({ properties: z.record(z.string(), z.unknown()) })
      .parse(properties["fields"]).properties;
    assert.ok(!("lotCode" in fields) && !("barcode" in fields));
    const winery = z
      .object({
        properties: z.record(z.string(), z.unknown()),
        additionalProperties: z.literal(false),
        required: z.array(z.string()),
      })
      .parse(fields["wineryName"]);
    assert.deepEqual(winery.properties["value"], { type: ["string", "null"] });
    assert.deepEqual(winery.properties["confidence"], { type: "number", minimum: 0, maximum: 1 });
    assert.deepEqual(winery.properties["notes"], { type: "array", items: { type: "string" } });
    // Validate the mock provider payload through the wire schema as well as
    // the production response parser, without making a hosted model call.
    assert.equal(z.fromJSONSchema(schema).safeParse(payload).success, true);
    assert.equal(
      z.fromJSONSchema(schema).safeParse({ ...payload, overall_confidence: 1.1 }).success,
      false,
    );
    assert.equal(
      wireSchema.includes('"maxItems":'),
      false,
      "maxItems anywhere in the Gemini schema can prevent inference",
    );
    assert.deepEqual(result.configuration, defaultBottleExtractorConfig);
    assert.equal("rawResponse" in result, false);
  });

  await it("preserves archived readings with structured codes and new transcriptions without them", () => {
    const payload = extraction();
    const raw_text_by_image = [{ image_index: 1, text: "Lot X42 9330011223344", notes: [] }];
    const code = { value: "X42", confidence: 1, evidence: ["X42"], notes: [] };
    for (const fields of [
      payload.fields,
      { ...payload.fields, lotCode: code, barcode: { ...code, value: "9330011223344" } },
    ]) {
      const reading = { ...payload, raw_text_by_image, fields };
      assert.deepEqual(cellarExtraction.parse(reading), reading);
    }
  });

  await it("preserves nine notes on the second image instead of failing the capture", async (t) => {
    const payload = extraction();
    const notes = Array.from({ length: 9 }, (_, i) => `Observation ${i + 1}`);
    const secondImage = payload.raw_text_by_image[1];
    assert.ok(secondImage);
    secondImage.notes = notes;
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify(payload) } }],
      }),
    );

    const { result } = await extractBottleLabelEvidence({
      gatewayToken: "test-token",
      gatewayUrl: "https://ocr.invalid/chat/completions",
      imageContent: [],
    });
    assert.deepEqual(result.raw_text_by_image[1]?.notes, notes);
  });
  await it("preserves field notes beyond the old local limit", async (t) => {
    const payload = extraction();
    const notes = Array.from({ length: 17 }, (_, i) => `Uncertainty ${i + 1}`);
    payload.fields.wineryName.notes = notes;
    payload.fields.grapeVarieties.notes = notes;
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify(payload) } }],
      }),
    );
    const { result } = await extractBottleLabelEvidence({
      gatewayToken: "test-token",
      gatewayUrl: "https://ocr.invalid/chat/completions",
      imageContent: [],
    });
    assert.deepEqual(result.fields.wineryName.notes, notes);
    assert.deepEqual(result.fields.grapeVarieties.notes, notes);
  });

  await it("enforces array ceilings locally even when Gemini accepts the response", async (t) => {
    const payload = extraction();
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    );
    const input = { gatewayToken: "test", imageContent: [] };
    payload.warnings = Array.from({ length: 13 }, () => "conflict");
    await assert.rejects(extractBottleLabelEvidence(input), /schema-invalid.*warnings/u);
    payload.warnings = [];
    payload.fields.wineryName.evidence = Array.from({ length: 33 }, () => "text");
    await assert.rejects(
      extractBottleLabelEvidence(input),
      /schema-invalid.*fields.wineryName.evidence/u,
    );
  });

  await it("still rejects non-text notes and invalid confidence", async (t) => {
    for (const malformed of ["notes", "confidence"]) {
      const payload = extraction();
      const image = payload.raw_text_by_image[1];
      assert.ok(image);
      if (malformed === "notes") image.notes = [42];
      else payload.overall_confidence = 1.1;
      t.mock.method(globalThis, "fetch", async () =>
        Response.json({
          choices: [{ message: { content: JSON.stringify(payload) } }],
        }),
      );
      await assert.rejects(
        extractBottleLabelEvidence({
          gatewayToken: "test-token",
          gatewayUrl: "https://ocr.invalid/chat/completions",
          imageContent: [],
        }),
        (error: unknown) =>
          error instanceof BottleOcrError &&
          error.status === 502 &&
          error.message.includes(
            malformed === "notes" ? "raw_text_by_image.1.notes.0" : "overall_confidence",
          ),
      );
      t.mock.restoreAll();
    }
  });
});
await it("requests grouped subjects and validates their image regions", async (t) => {
  const payload = {
    ...extraction(),
    subjects: [
      {
        name: "Tea",
        uncertainties: ["Year obscured"],
        regions: [{ image_index: 1, x: 10, y: 15, width: 40, height: 75 }],
      },
    ],
  };
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    assert.ok(typeof init?.body === "string");
    const { response_format: format } = z
      .object({
        model: z.literal("google/gemini-3.5-flash-lite"),
        response_format: z.object({
          json_schema: z.object({ schema: z.record(z.string(), z.unknown()) }),
        }),
      })
      .parse(JSON.parse(init.body));
    const wire = z.fromJSONSchema(format.json_schema.schema);
    assert.equal(wire.safeParse(payload).success, true);
    assert.equal(wire.safeParse({ ...extraction(), subjects: undefined }).success, false);
    return Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] });
  });
  const input = {
    gatewayToken: "fixture",
    gatewayUrl: "https://ocr.invalid/chat/completions",
    imageContent: [],
  };
  const result = await extractBottleLabelEvidence(input);
  assert.equal(result.model, "google/gemini-3.5-flash-lite");
  assert.equal(result.extractorId, "google-gemini-3.5-flash-lite/cellar-v1");
  assert.deepEqual(result.result.subjects, payload.subjects);
  assert.equal(result.configuration.promptVersion, "cellar-labels-v3");
  const [subject] = payload.subjects;
  const box = subject?.regions[0];
  assert.ok(box);
  // Each individual coordinate can be valid even though the box crosses an edge.
  box.width = 95;
  box.height = 99;
  subject.regions.push({ image_index: 2, x: 99, y: 99, width: 100, height: 100 });
  assert.equal(cellarExtraction.safeParse(payload).success, false);
  const clipped = (await extractBottleLabelEvidence(input)).result;
  assert.deepEqual(clipped.subjects, [
    {
      ...subject,
      regions: [
        { ...box, width: 90, height: 85 },
        { image_index: 2, x: 99, y: 99, width: 1, height: 1 },
      ],
    },
  ]);
  assert.deepEqual(clipped.raw_text_by_image, payload.raw_text_by_image);
  assert.equal(cellarExtraction.safeParse(clipped).success, true);
  t.mock.restoreAll();
  for (const invalid of [
    { image_index: 0 },
    { x: 100 },
    { y: -1 },
    { width: 101 },
    { height: 0 },
  ]) {
    const bad = { ...subject, regions: [{ ...box, ...invalid }] };
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ choices: [{ message: { content: { ...payload, subjects: [bad] } } }] }),
    );
    await assert.rejects(extractBottleLabelEvidence(input), /schema-invalid.*regions/u);
    t.mock.restoreAll();
  }
});
