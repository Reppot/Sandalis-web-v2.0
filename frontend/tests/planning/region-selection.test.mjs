import assert from "node:assert/strict";
import test from "node:test";

const selection = await import("../../src/features/planning/model/regionSelection.ts").catch(() => null);

test("selected regions survive the transition from local map keys to War API keys", () => {
  assert.ok(selection, "the selected-region mapping must be available");
  const slugs = new Set(["lochmor", "allodsbight", "fishermansrow", "callahanspassage"]);
  const offline = [
    { key: "LochmorHex", slug: "lochmor" },
    { key: "AllodSBightHex", slug: "allodsbight" },
    { key: "FishermanSRowHex", slug: "fishermansrow" },
    { key: "CallahanSPassageHex", slug: "callahanspassage" },
  ];
  const live = [
    { key: "LochMorHex", slug: "lochmor" },
    { key: "AllodsBightHex", slug: "allodsbight" },
    { key: "FishermansRowHex", slug: "fishermansrow" },
    { key: "CallahansPassageHex", slug: "callahanspassage" },
    { key: "DeadLandsHex", slug: "deadlands" },
  ];

  assert.deepEqual(selection.selectedKeysForRegions(offline, slugs), offline.map((region) => region.key).sort());
  assert.deepEqual(selection.selectedKeysForRegions(live, slugs), [
    "AllodsBightHex", "CallahansPassageHex", "FishermansRowHex", "LochMorHex",
  ]);
});

test("refreshing a stale overview retains only structures from the same war", () => {
  assert.ok(selection, "the selected-region mapping must be available");
  const marker = { kind: "town_hall", team: "wardens" };
  const previous = {
    war_number: 141, phase: "conquest", availability: "live",
    regions: [{ key: "LochmorHex", slug: "lochmor", items: [marker] }],
  };
  const overview = {
    war_number: 141, phase: "conquest", availability: "stale",
    regions: [{ key: "LochMorHex", slug: "lochmor", items: [] }],
  };
  const retained = selection.keepStaleOverviewItems(previous, overview);
  assert.deepEqual(retained.regions[0].items, [marker]);
  assert.equal(retained.regions[0].key, "LochMorHex");
  assert.deepEqual(selection.keepStaleOverviewItems(previous, { ...overview, war_number: 142 }).regions[0].items, []);
  assert.deepEqual(selection.keepStaleOverviewItems(previous, { ...overview, phase: "resistance" }).regions[0].items, []);
  assert.deepEqual(selection.keepStaleOverviewItems(previous, { ...overview, availability: "live" }).regions[0].items, []);
});
