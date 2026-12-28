import { test, expect } from "vitest";
import type { Workspace, Write } from "./cellar-intake.ts";
import { describeReceipt } from "./cellar-receipt.ts";

const workspace: Workspace = {
  revision: null,
  scope: "test",
  data: {
    beverages: [],
    locations: [],
    bottles: [],
    annotations: [],
    readings: [],
    assessments: [],
    evidence: [],
  },
};
const write: Write = {
  requestId: crypto.randomUUID(),
  expectedRevision: null,
  actions: [
    { kind: "update", type: "bottle", ids: ["a", "b", "c"], fields: { locationId: "shelf" } },
    { kind: "update", type: "bottle", ids: ["d"], fields: { locationId: "shelf" } },
  ],
};
test("a partly effective move counts changed members, including the last no-op action in the total", () => {
  const receipt = describeReceipt(
    { revision: "moved", results: [{ updated: [0, 2] }, { updated: [] }] },
    write,
    workspace,
  );
  expect(receipt.message).toContain("Moved 2 bottles.");
  expect(receipt.message).toContain("2 were already there.");
});
test("incomplete or impossible member results cannot confirm a write", () => {
  for (const results of [
    [{ updated: [0] }],
    [{ updated: [3] }, { updated: [] }],
    [{ updated: [1, 1] }, { updated: [] }],
  ])
    expect(() => describeReceipt({ revision: "moved", results }, write, workspace)).toThrow();
});
