# Chronum visual system

## Direction

Build a radical **chronometric operations atlas**: the clock keeper, timing marks, signal paths, and ASCII field become one product language. The mascot is a participant in the scanner scene, not a sticker repeated on every page. Recompose the companion and major section entry points so they no longer read as a conventional stack of identical cards.

On the signed-in website, compose the tools home as one continuous atlas surface: one illustrated Chronum scene, a real-data clan status line, and logistics tools as a connected list of independent destinations. On desktop, put the scan toggle directly above a task-sized mascot and keep scan/account/report data on calm, aligned surfaces. On phones, reduce the mascot to the small mark and keep navigation/search reachable by touch.

## Signature elements

- Draw an original Chronum display face on an 8-by-11 modular grid. Letterforms use continuous route-like strokes, turn nodes, clock-hand cuts, and deliberate gaps; do not copy liquid-cell glyphs or mergeable pixel tiles from the video.
- In the Windows companion, use Chronum Display consistently for the product mark, `FOXHOLE LOGI`, headings, navigation and control labels, status labels, and large figures. Keep Inter for explanatory prose and dense content; keep JetBrains Mono for paths, identifiers, versions, and measured values. Unsupported CJK glyphs use the existing system fallback.
- Cover Latin, Latin Extended, Cyrillic, punctuation, and symbols used by the ten locales. Simplified Chinese uses the existing local/system CJK fallback; never invent replacement glyphs.
- Preserve coal, oxblood, signal red, the existing mascot, and the ASCII identity. Red is the default accent; other themes recolor the ASCII field from their theme accent.
- Give the large mascot a restrained sense of depth with the existing cutout, directional shadow, and rim light; keep the agreed large/medium/small variants and avoid duplicate logo stamps.
- Treat the ASCII field as a field of time signals and interrupted glyph paths. Keep it behind content, quiet on dense work screens, and disabled or reduced under `prefers-reduced-motion`.
- Keep actual route lines on maps and diagrams reserved for actual product data. Decorative atlas marks must not masquerade as logistics data.

## Shared behavior across surfaces

- The web app and Electron companion use the same typography, semantic colors, surfaces, control states, and spacing scale.
- The website shell owns website navigation. Electron owns its desktop titlebar and tabs; a section inside Electron must not render a second application header.
- The mascot selects large, medium, or small artwork for the space available; do not duplicate the logo or mascot as a second decorative stamp.
- NSIS remains a native guided wizard. Its welcome/header bitmap artwork, type, copy, and available page colors match the atlas. Keep the native path picker and all ten installer languages.
- In NSIS, keep a warm light content surface with dark text and the dark/red illustrated panel. Keep native titlebar, footer buttons, radios, checkbox behavior, and folder picker readable; do not force a brittle full-dark skin onto controls the wizard does not expose.

## Content and usability limits

- Keep scan and synchronization status explicit in words and shape, not color alone.
- Keep the 15 px body-text baseline and readable dense tables. Display type never replaces functional labels.
- Remove copy that does not enable a decision, explain an error, or give a recovery action.
- A decorative route graphic never overlaps map data, tables, selection, keyboard focus, or error states.

## Usability rules

Apply Nielsen Norman Group’s ten usability heuristics as implementation checks, not as decoration:

1. **Status visibility:** show one current local-scan state and a separate, localized API-sync state; never invent progress.
2. **Real-world match:** use Foxhole’s MapData.sav, named stockpiles, and clan language; do not imply continuous file reads or fabricate stockpile names.
3. **User control:** make scanning, file selection, server choice, and update prompts reversible; hiding an update prompt must not cancel its download.
4. **Consistency:** keep type roles, color meaning, spacing, controls, and status wording stable across desktop sections and all ten locales.
5. **Error prevention:** verify the selected file and active clan before processing or upload; raw save files never leave the computer.
6. **Recognition over recall:** show the resolved save path, name the next action, and avoid requiring users to remember command keys or setup details.
7. **Efficiency:** provide direct rescan, open-folder, server-selection, and keyboard actions for frequent work.
8. **Minimalism:** keep ASCII and mascot art subordinate to task data; remove duplicate statuses and explanatory copy that does not help a decision.
9. **Error recovery:** state the cause in plain language and offer a working recovery action beside it.
10. **Help:** place MapData.sav guidance beside the file controls and link to the existing guide and support routes.

Reference: [Nielsen Norman Group — 10 Usability Heuristics for User Interface Design](https://www.nngroup.com/articles/ten-usability-heuristics/).
