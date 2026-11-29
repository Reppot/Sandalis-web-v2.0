# Planning tool interaction overhaul

## Goal

Make the map the workspace: a compact left tool rail, a right contextual inspector, predictable pointer behavior, and visible/configurable keyboard shortcuts. Preserve saved plan/API formats and all existing locales; new copy is RU/EN with the established fallback for other locales.

## Approved interaction model

- Cursor is the default. In cursor mode, clicking a shape selects/moves it and dragging blank map pans.
- In any placement/drawing mode, clicking an existing shape selects/moves it; the active tool still acts on blank map. Building placement stays active for repeated placement.
- Hold Space to pan. Escape cancels the current action and returns to cursor. Delete/Backspace removes the selected object.
- Remove the standalone eraser and route-planning tool. Keep legacy route shapes readable in saved plans.
- Show the approved shortcuts beside each tool/action and allow shortcut rebinding with conflict prevention.
- Put tool selection on the left edge of the map and contextual controls, layers, and plan actions on the right; adapt the composition for touch screens.
- Implement undo/redo without replacing unrelated changes received in a shared clan plan.

## Work sequence

1. Add dependency-free tests for shortcut normalization/conflicts, pointer intent, and selective plan history; run them red.
2. Implement the tested interaction model and remove the eraser from the tool type.
3. Add the map-edge tool rail and contextual right panel, including shortcut help/rebinding and RU/EN labels.
4. Wire pointer/keyboard behavior, faction quick keys, zoom, delete, undo/redo, and selection-safe defaults.
5. Refine responsive layout, focus/touch states, and remove stale tool-group UI.
6. Run focused unit checks, typecheck/lint/build as available, inspect the browser at desktop and mobile widths, then review changed files and detector findings.

## Verification

- Node built-in tests cover tool inventory, normalized key matching, duplicate rejection, text-input guard, pointer intent, selective undo/redo, and drag coalescing.
- Browser scenario covers: open planning with no selected tool changes, choose each drawing/placement tool, place and move objects, hold Space to pan, change faction with 1/2, delete, undo/redo, zoom/fit, rebind/reset shortcuts, save/export/import, and mobile panel access.
- Verify RU and EN; other locale files remain unchanged and use the existing English fallback.
- Do not run clean/reset or modify pre-existing caches/build outputs.
