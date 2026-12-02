# Chronum desktop clients

Chronum ships as two separate Windows applications:

- **Chronum** is the full Electron client. It contains the shared website interface, the local scanner companion, and desktop features.
- **Chronum Light** is a compact Tauri client. It only finds `*_MapData.sav`, scans it locally, and synchronizes processed named-stockpile data.

Both clients keep the save file on the user's computer. They send only validated JSON for stockpiles that have names supplied by the game. Names are never synthesized from map coordinates or stockpile type.

## Code map

| Area | Responsibility |
| --- | --- |
| `src/main.mjs` | Electron composition root: startup, window lifecycle, trusted IPC registration, and local app protocol. Keep feature rules in focused modules. |
| `src/api-transport.mjs` | Fixed-origin API requests, safe route diagnostics, retries for idempotent reads, and network classification. |
| `src/save-scanner.mjs` | Finds and scans local saves, manages polling/watching, report persistence, temporary-file cleanup, and status publication. |
| `src/system-locale.mjs` | Resolves the first-launch locale from the Windows keyboard layout and system-locale fallback. |
| `src/scan-contract.mjs` | Converts parser output into the versioned API payload. Rejects malformed rows instead of silently omitting them. |
| `src/scan-sync.mjs` | Queues uploads, checks the active clan, retries temporary failures, and stores successful payload hashes. |
| `src/update-controller.mjs` | Checks, downloads, and installs Electron updates. |
| `src/discord-context.mjs` | Resolves signed-in profile, server-selection flow, and desktop auth handoff. |
| `renderer/` | Shared desktop shell and companion interface. Strings are translated in all ten supported locales. |
| `../desktop-light/src-tauri/src/` | Tauri commands, Discord handoff, Windows locale detection, and the local Light scanner. |
| `../backend/app/schemas/stockpile.py` | Strict API request and response contracts for scan imports. |
| `../backend/app/services/stockpiles.py` | Validates catalog codes and atomically replaces contents for each imported named stockpile. |
| `../.github/workflows/chronum-release.yml` | Validates product versions, builds both Windows installers, and publishes versioned artifacts. |

## Data and authorization rules

- `MapData.sav` is read by the bundled `fs.exe`; the source save is never uploaded.
- A scan payload contains the in-game stockpile name, type, hex, coordinates, and processed item rows.
- A malformed row blocks that full-client upload. The old server inventory remains intact until the API accepts a complete payload.
- The API validates every item code before changing rows and commits the replacement in one transaction.
- A `401` means the session expired. A `403` means the signed-in user lacks permission and must not clear the session.
- Electron renderer code gets narrowly scoped IPC methods, not Node access or general file access. Tauri exposes explicit commands for the same reason.

## Localization

The clients support Czech, German, English, Spanish, French, Polish, Portuguese, Russian, Ukrainian, and Chinese. The first launch follows the primary Windows keyboard layout; if that layout is not supported, Chronum uses the Windows system locale and then English. A saved in-app choice takes precedence on later launches.

When adding visible copy, add it to all ten locale dictionaries. Avoid using untranslated Russian source strings as the fallback for another selected language.

## Local development

Use Node.js 22.12 or newer. Rust is required only to build Chronum Light.

From the repository root in PowerShell:

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix desktop ci
npm.cmd --prefix desktop run typecheck
npm.cmd --prefix desktop run dev
```

`main.mjs` is the composition root. Add scan behavior to `save-scanner.mjs`, request and connectivity behavior to `api-transport.mjs`, payload compatibility to `scan-contract.mjs`, upload policy to `scan-sync.mjs`, locale selection to `system-locale.mjs`, and Discord session behavior to `discord-context.mjs`. Keep renderer access behind the explicit methods in `src/preload.cjs`; do not expose Node APIs or broad filesystem access. New module boundaries should receive external services through function parameters rather than importing Electron globals directly.

For Chronum Light:

```powershell
npm.cmd --prefix desktop-light ci
npm.cmd --prefix desktop-light run build
```

Build commands for Windows installers:

```powershell
npm.cmd --prefix desktop run dist:win
npm.cmd --prefix desktop-light run bundle:win
```

## Versioning and releases

Keep the full and Light client versions aligned. The version must match across each client's `package.json` and lock file, plus `desktop-light/src-tauri/Cargo.toml` and `tauri.conf.json`. The release workflow checks these values and checks that a pushed tag matches them.

For a release, update those manifests and add `desktop/release-notes/<version>.md`, then push a `v<version>` tag. GitHub Actions builds the full installer and Light installer, stages SHA-256 checksums, and publishes the release. A regular push does not publish an installer. The workflow never needs a user to download a loose support file alongside the installer.

## Before release

- Run the desktop type check and production build.
- Compile the Tauri client for Windows and inspect its version label and permission-denied path.
- On a Windows machine, install and launch both installers; verify the default locale, file discovery, manual file selection, local scan, Discord sign-in, `401`, and `403` behavior.
- Confirm a rejected scan leaves existing server inventory unchanged and an accepted scan updates only named stockpiles.
- Confirm release tag, manifest versions, installer filenames, release notes, and checksum manifest all use the same version.
