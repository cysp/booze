import assert from "node:assert/strict";
import test from "node:test";
import { calculateEffects, validateActions, reviewEffects, effectsKey } from "./cellar-effects.ts";

const rack = { kind: "create", type: "location", fields: { name: "Fridge" } };
const add = { kind: "create", type: "bottle", fields: {} };
const move = { kind: "update", type: "bottle", id: "one", fields: { locationId: { created: 0 } } };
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
const plan = (input: unknown) => calculateEffects(validateActions(input), inventory);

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
    [rack, { ...move, id: "two" }],
    [rack, { ...move, id: "foreign" }],
    [{ ...move, fields: { locationId: "else" } }],
  ])
    assert.throws(() => plan(actions), { name: "ChangeError" });
  assert.deepEqual(plan([same]), []);
});

await test("moves clear positions, preserve reservations and compare exact effects without revealing reasons", async () => {
  const actions = validateActions([rack, move, add]);
  const effects = calculateEffects(actions, inventory);
  const common = {
    beverageId: null,
    volumeMl: null,
    details: null,
    purchase: null,
    bottleNumber: null,
    status: "inStock",
  };
  assert.deepEqual(effects[1], {
    selection: "identified",
    index: 1,
    type: "bottle",
    id: "one",
    protected: true,
    before: { ...common, locationId: "garage", position: "left", reservedFor: "dinner" },
    after: { ...common, locationId: { created: 0 }, position: null, reservedFor: "dinner" },
  });
  assert.doesNotMatch(JSON.stringify(reviewEffects(effects)), /dinner|reservedFor/u);
  const key = async (input: unknown, state: Parameters<typeof calculateEffects>[1] = inventory) =>
    effectsKey(
      { siteId: "s", subject: "Alice", userId: "u" },
      "retry",
      "r1",
      validateActions(input),
      calculateEffects(validateActions(input), state),
    );
  const baseline = await key(actions);
  assert.equal(
    await key([rack, { fields: move.fields, id: "one", kind: "update", type: "bottle" }, add]),
    baseline,
  );
  assert.notEqual(
    await key(actions, { ...inventory, reservations: [{ id: "one", reservedFor: "other" }] }),
    baseline,
  );
  assert.notEqual(
    await key(actions, { ...inventory, bottles: [{ ...bottle, position: null }] }),
    baseline,
  );
  assert.notEqual(await key([{ ...rack, fields: { name: "Other" } }, move, add]), baseline);
  assert.notEqual(await key([rack, add, move]), baseline);
});
