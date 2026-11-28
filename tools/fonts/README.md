# Chronum Display

Chronum Display Regular is an original drawing for Chronum © 2026 Reppot / SINDARIS. The outlines, source, and font are covered by the [project license](../../LICENSE).

Edit `routes.txt` to shape glyphs on the 8-column, 11-row reference grid. The baseline is row 0 and the cap line is row 10. Coordinates below the baseline give descenders, and coordinates above the cap line make room for marks. `|` lifts the pen so a timed gap stays open. `!` enlarges a turn or branch node. The builder gives each route a consistent stroke and an angled terminal. It also draws marks and derives precomposed accented letters in `build.py`. The digits have equal advances.

From the repository root with Python 3.12 and Node.js 26.13 (Brotli 1.2.0):

```powershell
py -3.12 -B tools/fonts/build.py
py -3.12 -B tools/fonts/build.py --check
```

The builder uses Python's standard library and Node's built-in Brotli encoder. It writes a static TrueType-outline WOFF2 with a fixed timestamp. `--check` verifies the required Unicode coverage and compares the result byte for byte. Commit the source along with the rebuilt `frontend/public/fonts/chronum-display.woff2`. The shared CSS uses a relative URL so Next can emit the same source file in the web and desktop renderer media bundles.

`coverage.txt` lists the required character ranges for the display face. It covers the Latin alphabets, the Cyrillic basics and Ukrainian Ґ/ґ, numerals, and common interface punctuation and symbols. Chinese uses the local CJK fallback in `--font-display`. Use weight 400 on display text and keep Inter and JetBrains Mono for their functional roles.
