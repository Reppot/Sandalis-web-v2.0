import assert from "node:assert/strict";
import test from "node:test";

const selection = await import("../../src/features/reports/model/stockpileDestination.ts").catch(() => null);
const stockpiles = [
  { id: "deadlands-1", name: "Main", region: "Deadlands" },
  { id: "callahans-1", name: "Main", region: "Callahan's Passage" },
];

test("an explicit stockpile ID wins when names are duplicated", () => {
  assert.ok(selection, "stockpile destination rules must exist");
  assert.equal(selection.defaultStockpileSelection(stockpiles, { stockpile: "Main", stockpile_id: "callahans-1" }), "callahans-1");
});

test("a legacy order selects a name only when it is unique", () => {
  assert.ok(selection, "stockpile destination rules must exist");
  assert.equal(selection.defaultStockpileSelection([{ id: "one", name: "Depot" }], { stockpile: "Depot" }), "one");
  assert.equal(selection.defaultStockpileSelection(stockpiles, { stockpile: "Main" }), "");
});

test("an unspecified destination requires a choice instead of selecting the first stockpile", () => {
  assert.ok(selection, "stockpile destination rules must exist");
  assert.equal(selection.defaultStockpileSelection(stockpiles, {}), "");
  assert.equal(selection.defaultStockpileSelection([], {}), "other");
});
