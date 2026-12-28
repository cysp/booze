import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { cellarAction } from "../shared/cellar-change.ts";
import { calculateEffects } from "./cellar-effects.ts";

const rack = { kind: "create", type: "location", fields: { name: "Fridge" } };
const add = { kind: "create", type: "bottle", fields: {} };
const move = {
  kind: "update",
  type: "bottle",
  ids: ["one"],
  fields: { locationId: { created: 0 } },
};
const bottle = {
  id: "one",
  status: "inStock",
  locationId: "garage",
  position: "left",
  beverageId: null,
  bottleNumber: null,
  volumeMl: null,
  reserved: true,
  eligibleForAllocation: false,
} as const;
const inventory = {
  locations: [{ id: "garage", name: "Garage" }],
  bottles: [bottle, { ...bottle, id: "two", status: "consumed" as const }],
  reservations: [{ id: "one", reservedFor: "dinner" }],
};
const plan = (input: unknown) => calculateEffects(z.array(cellarAction).parse(input), inventory);

await test("rejects invalid authority, links, unavailable targets and repeated edits including no-ops", () => {
  const same = { ...move, fields: { locationId: "garage" } };
  for (const actions of [
    [{ ...add, id: "supplied" }],
    [{ ...rack, fields: { name: "Rack", id: "supplied" } }],
    [{ ...add, fields: { ownerId: "x" } }],
    [{ ...move, fields: { reservedFor: " " } }],
    [{ ...move, fields: {} }],
    [{ ...move, fields: { status: "inStock" } }],
    [move, rack],
    [add, move],
    [same, move],
    [same, same],
    [{ ...add, fields: move.fields }],
    [{ ...add, fields: { locationId: { created: 1 } } }, rack],
    [rack, { ...move, ids: ["two"] }],
    [rack, { ...move, ids: ["foreign"] }],
    [{ ...move, fields: { locationId: "else" } }],
  ])
    assert.throws(
      () => plan(actions),
      /unrecognized|invalid|duplicate|unavailable|expected|input/iu,
    );
  assert.deepEqual(plan([same]), []);
});

await test("moves clear positions, preserve reservations and compare exact effects without revealing reasons", async () => {
  const actions = z.array(cellarAction).parse([rack, move, add]);
  const effects = calculateEffects(actions, inventory);
  const common = {
    beverageId: null,
    volumeMl: null,
    details: null,
    purchase: null,
    removal: null,
    bottleNumber: null,
    status: "inStock",
  };
  assert.deepEqual(effects[1], {
    selection: "identified",
    index: 1,
    member: 0,
    type: "bottle",
    id: "one",
    protected: true,
    before: { ...common, locationId: "garage", position: "left", reservedFor: "dinner" },
    after: { ...common, locationId: { created: 0 }, position: null, reservedFor: "dinner" },
  });
});
