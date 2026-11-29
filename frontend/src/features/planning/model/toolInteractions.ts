/** Pure interaction rules shared by the map UI and its focused Node tests. */
import type { Defaults, Shape } from "./plan";

export const TOOL_IDS = ["select", "structure", "point", "order", "line", "freehand", "arrow", "ruler", "radius", "frame"] as const;
export type PlanningTool = (typeof TOOL_IDS)[number];

/** Reuse changed drawing properties on the next object without learning from map movement. */
export function rememberShapeDefaults(defaults: Defaults, before: Shape, after: Shape): Defaults {
  if (before.kind !== after.kind) return defaults;
  let next = defaults;
  const set = <K extends keyof Defaults>(key: K, value: Defaults[K]) => {
    if (next[key] !== value) next = { ...next, [key]: value };
  };

  if ("color" in before && "color" in after && after.kind !== "arrow" && before.color !== after.color) set("color", after.color);
  if ("width" in before && "width" in after && before.width !== after.width) set("width", after.width);
  if (before.kind === "arrow" && after.kind === "arrow") {
    if (before.unit !== after.unit) set("unit", after.unit);
    if (before.name !== after.name) set("name", after.name);
  }
  if (before.kind === "radius" && after.kind === "radius") {
    if (before.radius !== after.radius) set("radiusMeters", after.radius);
    if (before.sweep !== after.sweep) set("sweep", after.sweep);
  }
  if (before.kind === "route" && after.kind === "route" && before.speedKmh !== after.speedKmh) set("speedKmh", after.speedKmh);
  if (before.kind === "structure" && after.kind === "structure") {
    if (before.ref !== after.ref) set("structure", after.ref);
    if (after.team && before.team !== after.team) set("team", after.team);
  }
  if (before.kind === "order" && after.kind === "order" && before.report !== after.report) set("order", after.report);
  if (before.kind === "point" && after.kind === "point") {
    if (before.point !== after.point) set("point", after.point);
    if (before.label !== after.label) set("pointLabel", after.label);
  }
  return next;
}

export const SHORTCUT_ACTIONS = [
  "tool.select", "tool.structure", "tool.point", "tool.order", "tool.line", "tool.freehand", "tool.arrow", "tool.ruler", "tool.radius", "tool.frame",
  "faction.wardens", "faction.colonials", "object.delete", "history.undo", "history.redo", "map.zoomIn", "map.zoomOut", "map.fit", "help.shortcuts", "map.pan", "tool.cancel",
] as const;
export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];
export type ShortcutMap = Record<ShortcutAction, string>;

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  "tool.select": "V",
  "tool.structure": "B",
  "tool.point": "P",
  "tool.order": "O",
  "tool.line": "L",
  "tool.freehand": "F",
  "tool.arrow": "A",
  "tool.ruler": "R",
  "tool.radius": "C",
  "tool.frame": "S",
  "faction.wardens": "1",
  "faction.colonials": "2",
  "object.delete": "Delete",
  "history.undo": "Ctrl+Z",
  "history.redo": "Ctrl+Shift+Z",
  "map.zoomIn": "+",
  "map.zoomOut": "-",
  "map.fit": "0",
  "help.shortcuts": "?",
  "map.pan": "Space",
  "tool.cancel": "Esc",
};

type KeyEventLike = {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
};

const KEY_ALIASES: Record<string, string> = {
  " ": "Space", Spacebar: "Space", Escape: "Esc", Del: "Delete", Add: "+", Subtract: "-",
};

export function shortcutFromEvent(event: KeyEventLike): string | null {
  if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return null;
  const physicalLetter = event.code?.match(/^Key([A-Z])$/)?.[1];
  const key = physicalLetter && /^[a-zа-яё]$/i.test(event.key)
    ? physicalLetter
    : KEY_ALIASES[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  const isLetter = Boolean(physicalLetter) || /^[a-zа-яё]$/i.test(event.key);
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  // Letters and symbols already carry their shifted glyph in KeyboardEvent.key.
  if (event.shiftKey && (key.length > 1 || isLetter)) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

export function normalizeShortcut(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  if (raw === "+") return "+";
  const plusKey = raw.endsWith("++");
  const parts = (plusKey ? raw.slice(0, -2) : raw).split("+").map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return null;
  const keyRaw = plusKey ? "+" : parts.pop()!;
  const key = KEY_ALIASES[keyRaw] ?? (keyRaw.length === 1 ? keyRaw.toUpperCase() : keyRaw);
  if (["Control", "Ctrl", "Alt", "Shift", "Meta"].includes(key)) return null;
  const modifiers = new Set(parts.map((part) => ({ Control: "Ctrl", Meta: "Ctrl" }[part] ?? part)));
  if ([...modifiers].some((part) => !["Ctrl", "Alt", "Shift"].includes(part))) return null;
  const ordered = ["Ctrl", "Alt", "Shift"].filter((part) => modifiers.has(part));
  return [...ordered, key].join("+");
}

export function bindShortcut(shortcuts: ShortcutMap, action: ShortcutAction, value: unknown): { ok: true; shortcuts: ShortcutMap } | { ok: false; shortcuts: ShortcutMap; conflict: ShortcutAction | null } {
  const shortcut = normalizeShortcut(value);
  if (!shortcut) return { ok: false, shortcuts, conflict: null };
  const conflict = shortcut === "Backspace" && action !== "object.delete"
    ? "object.delete"
    : SHORTCUT_ACTIONS.find((candidate) => candidate !== action && shortcuts[candidate] === shortcut) ?? null;
  if (conflict) return { ok: false, shortcuts, conflict };
  return { ok: true, shortcuts: { ...shortcuts, [action]: shortcut } };
}

export function parseShortcutMap(value: unknown): ShortcutMap {
  try {
    const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ...DEFAULT_SHORTCUTS };
    const used = new Set<string>();
    const next = {} as ShortcutMap;
    for (const action of SHORTCUT_ACTIONS) {
      const binding = (parsed as Record<string, unknown>)[action];
      const requestedBinding = binding === undefined ? DEFAULT_SHORTCUTS[action] : normalizeShortcut(binding);
      const requested = action !== "object.delete" && requestedBinding === "Backspace" ? null : requestedBinding;
      const fallback = DEFAULT_SHORTCUTS[action];
      const availableFallback = [fallback, ...SHORTCUT_ACTIONS.map((candidate) => DEFAULT_SHORTCUTS[candidate])].find((candidate) => !used.has(candidate));
      const resolved = requested && !used.has(requested) ? requested : availableFallback ?? fallback;
      next[action] = resolved;
      used.add(resolved);
      if (action === "object.delete") used.add("Backspace");
    }
    return next;
  } catch {
    return { ...DEFAULT_SHORTCUTS };
  }
}

export function actionForShortcut(event: KeyEventLike, shortcuts: ShortcutMap): ShortcutAction | null {
  const pressed = shortcutFromEvent(event);
  if (!pressed) return null;
  return SHORTCUT_ACTIONS.find((action) => shortcuts[action] === pressed) ?? null;
}

export function isTextEntryTarget(target: { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown } | null | undefined): boolean {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase();
  return target.isContentEditable === true || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target.closest?.('[contenteditable="true"], [role="textbox"]'));
}

export type MapIntent = "pan" | "move" | "resize" | "place" | "draw" | "frame";

export function resolveMapIntent(input: {
  tool: PlanningTool;
  hitShape: boolean;
  hitHandle: boolean;
  primaryButton: boolean;
  readOnly: boolean;
  space: boolean;
  insideSelectedRegion: boolean;
}): MapIntent {
  if (input.readOnly || !input.primaryButton || input.space || !input.insideSelectedRegion) return "pan";
  if (input.tool === "select" && input.hitShape && input.hitHandle) return "resize";
  if (input.hitShape) return "move";
  if (input.tool === "select") return "pan";
  if (input.tool === "frame") return "frame";
  if (input.tool === "structure" || input.tool === "point" || input.tool === "order") return "place";
  return "draw";
}

type Identified = { id: string };
type IdentifiedList = Identified[];
type HistoryEntry<T extends IdentifiedList> = { before: T; after: T; group: string | null; at: number };

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const copyList = <T extends IdentifiedList>(list: T): T => list.slice() as T;

/** Applies only the changes in a history entry that still match its expected source state. */
function applyHistoryEntry<T extends IdentifiedList>(current: T, from: T, to: T): T {
  const fromById = new Map(from.map((shape) => [shape.id, shape]));
  const toById = new Map(to.map((shape) => [shape.id, shape]));
  const currentById = new Map(current.map((shape) => [shape.id, shape]));
  const changed = new Set([...fromById.keys(), ...toById.keys()].filter((id) => !sameValue(fromById.get(id), toById.get(id))));
  const applicable = new Set([...changed].filter((id) => sameValue(currentById.get(id), fromById.get(id))));
  if (!applicable.size) return current;

  const result = current.filter((shape) => !applicable.has(shape.id)) as T;
  for (let index = 0; index < to.length; index += 1) {
    const shape = to[index];
    if (!applicable.has(shape.id)) continue;
    const previous = to.slice(0, index).reverse().find((candidate) => result.some((item) => item.id === candidate.id));
    const next = to.slice(index + 1).find((candidate) => result.some((item) => item.id === candidate.id));
    const previousIndex = previous ? result.findIndex((item) => item.id === previous.id) : -1;
    const nextIndex = next ? result.findIndex((item) => item.id === next.id) : -1;
    const insertAt = previousIndex >= 0 ? previousIndex + 1 : nextIndex >= 0 ? nextIndex : result.length;
    result.splice(insertAt, 0, shape);
  }
  return result;
}

/** Bounded, coalescing undo history. Remote/unrelated shape changes survive undo and redo. */
export class PlanHistory<T extends IdentifiedList> {
  private undoEntries: HistoryEntry<T>[] = [];
  private redoEntries: HistoryEntry<T>[] = [];
  private readonly limit: number;

  constructor(limit = 100) {
    this.limit = Math.max(1, limit);
  }

  get canUndo() {
    return this.undoEntries.length > 0;
  }

  get canRedo() {
    return this.redoEntries.length > 0;
  }

  record(before: T, after: T, group: string | null = null, at = Date.now()) {
    if (sameValue(before, after)) return;
    const latest = this.undoEntries[this.undoEntries.length - 1];
    if (group && latest?.group === group && at - latest.at <= 600) {
      latest.after = copyList(after);
      latest.at = at;
    } else {
      this.undoEntries.push({ before: copyList(before), after: copyList(after), group, at });
      if (this.undoEntries.length > this.limit) this.undoEntries.shift();
    }
    this.redoEntries = [];
  }

  undo(current: T): T | null {
    const entry = this.undoEntries[this.undoEntries.length - 1];
    if (!entry) return null;
    const next = applyHistoryEntry(current, entry.after, entry.before);
    if (next === current) return null;
    this.undoEntries.pop();
    this.redoEntries.push(entry);
    return next;
  }

  redo(current: T): T | null {
    const entry = this.redoEntries[this.redoEntries.length - 1];
    if (!entry) return null;
    const next = applyHistoryEntry(current, entry.before, entry.after);
    if (next === current) return null;
    this.redoEntries.pop();
    this.undoEntries.push(entry);
    return next;
  }

  clear() {
    this.undoEntries = [];
    this.redoEntries = [];
  }
}
