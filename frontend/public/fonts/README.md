Bundled typefaces

- Chronum Display: the project's display face, used only for large page and hero headings.
- Golos Text Variable 5.3.0: Cyrillic UI face for Russian and Ukrainian. Source: @fontsource-variable/golos-text, OFL-1.1; license: golos-text-OFL.txt.
- Noto Sans SC Variable 5.3.0: Simplified Chinese UI face. Source: @fontsource-variable/noto-sans-sc, OFL-1.1; license: noto-sans-sc-OFL.txt.

Golos Text and Noto Sans SC use unicode-range subsets so browsers request only files required by the displayed text. Their CSS lives in frontend/src/app/styles and references the WOFF2 files in this folder.
