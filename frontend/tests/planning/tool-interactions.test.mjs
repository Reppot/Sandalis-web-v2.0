import assert from "node:assert/strict";
import test from "node:test";

const planning = await import("../../src/features/planning/model/toolInteractions.ts").catch(() => null);

test("tool inventory excludes the eraser and route planner", () => {
  assert.ok(planning, "tool interaction module must exist");
  assert.deepEqual(planning?.TOOL_IDS, ["select", "structure", "point", "order", "line", "freehand", "arrow", "ruler", "radius", "frame"]);
});

test("editing an object's style remembers it for the next object of that tool", () => {
  assert.equal(typeof planning?.rememberShapeDefaults, "function", "shape edits should update reusable drawing defaults");
  const defaults = { color: "#f5a524", width: 4, unit: "infantry", name: "", sweep: 360, radiusMeters: 500, structure: null, team: "wardens", order: null, point: "target", pointLabel: "", pointExpiryHours: 0, speedKmh: 30 };
  const before = { id: "line-2", kind: "line", x: 0, y: 0, angle: 0, length: 100, width: 4, color: "#f5a524" };
  const after = { ...before, color: "#a3e635" };

  assert.equal(planning.rememberShapeDefaults(defaults, before, after).color, "#a3e635");
});

test("color edits are remembered for every color-based drawing tool", () => {
  const defaults = { color: "#f5a524", width: 4, unit: "infantry", name: "", sweep: 360, radiusMeters: 500, structure: null, team: "wardens", order: null, point: "target", pointLabel: "", pointExpiryHours: 0, speedKmh: 30 };
  const shapes = [
    { kind: "line", color: "#f5a524" },
    { kind: "freehand", color: "#f5a524" },
    { kind: "ruler", color: "#f5a524" },
    { kind: "radius", color: "#f5a524" },
    { kind: "route", color: "#f5a524" },
  ];
  for (const [index, style] of shapes.entries()) {
    const before = { id: `shape-${index}`, x: 0, y: 0, angle: 0, ...style };
    const after = { ...before, color: "#38bdf8" };
    assert.equal(planning.rememberShapeDefaults(defaults, before, after).color, "#38bdf8", `${style.kind} color should be reused`);
  }
});

test("arrow edits remember its unit and width without replacing its semantic color", () => {
  const defaults = { color: "#a3e635", width: 4, unit: "infantry", name: "", sweep: 360, radiusMeters: 500, structure: null, team: "wardens", order: null, point: "target", pointLabel: "", pointExpiryHours: 0, speedKmh: 30 };
  const before = { id: "arrow-1", kind: "arrow", x: 0, y: 0, angle: 0, length: 100, width: 4, unit: "infantry", name: "", color: "#e5484d" };
  const after = { ...before, width: 6, unit: "artillery", color: "#a855f7" };
  const remembered = planning.rememberShapeDefaults(defaults, before, after);

  assert.equal(remembered.unit, "artillery");
  assert.equal(remembered.width, 6);
  assert.equal(remembered.color, "#a3e635");
});

test("moving a colored shape does not change the next drawing color", () => {
  const defaults = { color: "#f5a524", width: 4, unit: "infantry", name: "", sweep: 360, radiusMeters: 500, structure: null, team: "wardens", order: null, point: "target", pointLabel: "", pointExpiryHours: 0, speedKmh: 30 };
  const before = { id: "line-1", kind: "line", x: 0, y: 0, angle: 0, length: 100, width: 4, color: "#a3e635" };
  const moved = { ...before, x: 40 };

  assert.equal(planning.rememberShapeDefaults(defaults, before, moved), defaults);
});

test("shortcut events normalize letters and modified undo keys", () => {
  assert.ok(planning, "tool interaction module must exist");
  assert.equal(planning?.shortcutFromEvent({ key: "b", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), "B");
  assert.equal(planning?.shortcutFromEvent({ key: "z", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }), "Ctrl+Z");
  assert.equal(planning?.shortcutFromEvent({ key: "z", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }), "Ctrl+Shift+Z");
  assert.equal(planning?.shortcutFromEvent({ key: "и", code: "KeyB", shiftKey: false }), "B");
  assert.equal(planning?.shortcutFromEvent({ key: "я", code: "KeyZ", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+Z");
  assert.equal(planning?.shortcutFromEvent({ key: " ", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), "Space");
  assert.equal(planning?.shortcutFromEvent({ key: "+", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }), "Ctrl++");
  assert.equal(planning?.normalizeShortcut("Ctrl++"), "Ctrl++");
});

test("shortcut bindings reject collisions without changing the current mapping", () => {
  assert.ok(planning, "tool interaction module must exist");
  const result = planning?.bindShortcut(planning.DEFAULT_SHORTCUTS, "tool.point", "B");
  assert.equal(result?.ok, false);
  assert.equal(result?.shortcuts["tool.point"], "P");
});

test("Backspace stays reserved as the secondary delete key", () => {
  assert.ok(planning, "tool interaction module must exist");
  const result = planning?.bindShortcut(planning.DEFAULT_SHORTCUTS, "tool.point", "Backspace");
  assert.equal(result?.ok, false);
  const restored = planning?.parseShortcutMap({ "tool.point": "Backspace" });
  assert.notEqual(restored?.["tool.point"], "Backspace");
});

test("stored shortcuts load valid custom keys and ignore conflicts", () => {
  assert.ok(planning, "tool interaction module must exist");
  const restored = planning.parseShortcutMap({ "tool.select": "Q", "tool.structure": "X", "tool.point": "X" });
  assert.equal(restored["tool.select"], "Q");
  assert.equal(restored["tool.structure"], "X");
  assert.equal(restored["tool.point"], "P");
});

test("shortcut event lookup ignores text-entry targets", () => {
  assert.ok(planning, "tool interaction module must exist");
  const event = { key: "b", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  assert.equal(planning?.isTextEntryTarget({ tagName: "INPUT" }), true);
  assert.equal(planning?.isTextEntryTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(planning?.isTextEntryTarget({ tagName: "DIV" }), false);
  assert.equal(planning?.actionForShortcut(event, planning.DEFAULT_SHORTCUTS), "tool.structure");
});

test("a customized pan binding is resolved as the pan action", () => {
  assert.ok(planning, "tool interaction module must exist");
  const shortcuts = { ...planning.DEFAULT_SHORTCUTS, "map.pan": "Shift+Space" };
  assert.equal(planning?.actionForShortcut({ key: " ", shiftKey: true }, shortcuts), "map.pan");
  assert.equal(planning?.actionForShortcut({ key: " ", shiftKey: false }, shortcuts), null);
});

test("map intent selects a hit shape before placing or drawing", () => {
  assert.ok(planning, "tool interaction module must exist");
  assert.equal(planning?.resolveMapIntent({ tool: "structure", hitShape: true, hitHandle: false, primaryButton: true, readOnly: false, space: false, insideSelectedRegion: true }), "move");
  assert.equal(planning?.resolveMapIntent({ tool: "line", hitShape: true, hitHandle: false, primaryButton: true, readOnly: false, space: false, insideSelectedRegion: true }), "move");
  assert.equal(planning?.resolveMapIntent({ tool: "select", hitShape: false, hitHandle: false, primaryButton: true, readOnly: false, space: false, insideSelectedRegion: true }), "pan");
});

test("map intent keeps space, non-primary clicks, and read-only views in pan mode", () => {
  assert.ok(planning, "tool interaction module must exist");
  for (const overrides of [{ space: true }, { primaryButton: false }, { readOnly: true }, { insideSelectedRegion: false }]) {
    assert.equal(planning?.resolveMapIntent({ tool: "point", hitShape: false, hitHandle: false, primaryButton: true, readOnly: false, space: false, insideSelectedRegion: true, ...overrides }), "pan");
  }
});

test("map intent distinguishes resize, frame, place, and drawing gestures", () => {
  assert.ok(planning, "tool interaction module must exist");
  const base = { hitShape: false, hitHandle: false, primaryButton: true, readOnly: false, space: false, insideSelectedRegion: true };
  assert.equal(planning?.resolveMapIntent({ ...base, tool: "select", hitShape: true, hitHandle: true }), "resize");
  assert.equal(planning?.resolveMapIntent({ ...base, tool: "frame" }), "frame");
  assert.equal(planning?.resolveMapIntent({ ...base, tool: "structure" }), "place");
  assert.equal(planning?.resolveMapIntent({ ...base, tool: "freehand" }), "draw");
});

test("plan history undoes and redoes only its own changed shape", () => {
  assert.ok(planning, "tool interaction module must exist");
  const original = [{ id: "mine", x: 1 }, { id: "teammate", x: 4 }];
  const edited = [{ id: "mine", x: 2 }, { id: "teammate", x: 4 }];
  const history = new planning.PlanHistory();
  history.record(original, edited, "edit:mine", 1000);
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
  const withRemoteChange = [...edited, { id: "remote", x: 9 }];
  const undone = history.undo(withRemoteChange);
  assert.deepEqual(undone, [{ id: "mine", x: 1 }, { id: "teammate", x: 4 }, { id: "remote", x: 9 }]);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);
  assert.deepEqual(history.redo(undone), withRemoteChange);
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
});

test("plan history coalesces repeated updates in one drag into a single undo", () => {
  assert.ok(planning, "tool interaction module must exist");
  const initial = [{ id: "line", x: 0 }];
  const history = new planning.PlanHistory();
  history.record(initial, [{ id: "line", x: 1 }], "edit:line", 1000);
  history.record([{ id: "line", x: 1 }], [{ id: "line", x: 2 }], "edit:line", 1100);
  history.record([{ id: "line", x: 2 }], [{ id: "line", x: 3 }], "edit:line", 1200);
  assert.deepEqual(history.undo([{ id: "line", x: 3 }]), initial);
  assert.equal(history.undo(initial), null);
});
