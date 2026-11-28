# Chronum — product context

## Product

Chronum is a Foxhole logistics workspace with a web app and a Windows desktop companion. The web app helps players coordinate stockpiles, orders, production, maps, operations, clan data, and reference tools. The desktop companion reads the local `MapData.sav`, processes scans on the player's computer, and synchronizes processed data when the site, account, and permissions are available.

## Audience and use

Players coordinating logistics for a Foxhole clan. Most sessions are task-focused: find or update stockpile data, prepare an order, plan production, inspect a report, or resolve a local scanner problem. Information density and accurate status reading matter more than promotional storytelling.

## Product facts

- Product name in the interface: **Chronum**; descriptor: **Foxhole Logi**.
- The mascot is the hooded clock keeper already used in the companion.
- The visual identity already includes a red default theme and ASCII character fields.
- The site and desktop support Czech, German, English, Spanish, French, Polish, Brazilian Portuguese, Russian, Ukrainian, and Simplified Chinese.
- NSIS remains the Windows installer. Its native folder chooser and installation options remain native and functional.
- The desktop companion reads and processes `MapData.sav` locally. Only processed stockpile JSON is eligible for synchronization, and the active clan is checked before upload; the source save never leaves the computer.
- Desktop recovery actions may be improved without changing the website API contract or the ten supported locales.
