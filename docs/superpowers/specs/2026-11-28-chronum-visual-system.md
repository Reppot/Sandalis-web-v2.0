# Chronum visual system — approved brief

## Goal

Make the website, Windows desktop companion, and NSIS installer feel like one highly distinctive Chronum product, using a radical chrono-graphic and mascot-led design while preserving task clarity and existing behavior.

## Direction

Use the mascot as part of a large chronometric scanner scene. Build an original display typeface on a modular grid from route-like strokes, clock-hand cuts, and timed gaps; keep it distinct from the reference video's liquid-cell font. Apply it to the brand, section headings, and large numbers. Keep Inter for functional text and JetBrains Mono for file paths, identifiers, and measured values. Support Latin, Latin Extended, and Cyrillic; Simplified Chinese uses the existing system CJK fallback.

Retain the red default theme, other existing theme variants, the existing mascot, and ASCII as the main graphic language. Rework ASCII as low-contrast time-signal texture whose hue follows each theme. Disable or reduce animation for reduced-motion preferences and on dense data views. Decorative marks never imitate actual game routes.

Use the existing large, medium, and small mascot assets by available space. Give the large cutout a restrained sense of depth using directional shadow and rim light; do not stamp a second logo or substitute new mascot art.

The sign-in screen presents the existing mascot and Discord/guest actions in the same atlas language without decorative interference with errors or server selection. The signed-in website tools home becomes one continuous atlas surface: one illustrated scene, real clan status in a single line, and tools as a connected list of independent destinations rather than repeated feature cards. The desktop companion places the continuous-scan toggle directly above the space-appropriate mascot and aligns file, account, and report states as calm data areas. On phones, use the small mark and keep navigation and search reachable by touch.

The desktop section directory groups its seven existing links into Work (Tools, Clan), Help (Guide), Contact (Mail, Feedback, Support), and Profile (Settings). These are independent destinations, not a prescribed route; the directory must not show arbitrary ordinal numbers or imply a forced sequence.

## Scope

1. Shared type, semantic color, surface, spacing, and visual primitives for web and desktop.
2. Website shell and major section entry screens, with the repeated-card look reduced where the product permits.
3. Electron shell and companion, including a single application header and mascot sizing for available space.
4. NSIS art/copy/colors within native wizard constraints, using a warm light content surface with the dark/red atlas panel and readable native controls; preserve native selection dialogs, install modes, per-user/per-machine behavior, ten locales, and update flow.

## Binding product requirements

- Supported locales: `cs`, `de`, `en`, `es`, `fr`, `pl`, `pt`, `ru`, `uk`, `zh`.
- Default theme stays red. ASCII remains part of every theme and adopts its accent color.
- Use the existing large, medium, and small mascot assets responsively; give the large asset restrained depth and never duplicate the logo.
- Functional text stays readable and consistent; dense data stays on Inter.
- Preserve auth, storage formats, API schema, file privacy, and installer/update contracts. The desktop companion may add direct manual-scan and folder actions, localized recovery, and a fresh active-clan check before queued uploads.
- Do not copy the video font, use generated filler copy, or use decorative route marks where users read actual map data.
- No new runtime dependencies. Bundle all new fonts/art locally into both static outputs so the desktop works offline.

## Acceptance checks

- Inspect website at 1440, 1024, 768, and 390 px widths; inspect desktop at 1440×900 and its 900×640 minimum.
- Inspect all eight theme skins and locale samples that exercise Czech/Polish accents, Ukrainian/Russian Cyrillic, and Simplified Chinese fallback.
- Confirm the custom font is served locally in the website and packaged renderer, with no missing-glyph boxes.
- Confirm Electron content has one application-level header and responsive large/medium/small mascot selection.
- Review NSIS artwork and pages at native wizard dimensions. Check text contrast and preserve all ten language choices and native folder selection.
- Review screenshots with independent design critics before calling the visual work complete.
