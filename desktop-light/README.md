# Chronum Light

Compact Windows-only companion for local Foxhole save scanning and clan stockpile synchronization.

The Tauri app uses the pinned `fs.exe` parser from `desktop/scripts/prepare-fs.mjs`. The scanner runs in an isolated temporary directory and only processed JSON is sent to `POST /api/v1/stockpiles/import-scan`. Discord authentication uses the website and exchanges a two-minute, single-use PKCE handoff for an in-memory, scan-only token.

Build the single NSIS installer from the repository root:

```powershell
npm ci --prefix desktop
npm ci --prefix desktop-light
npm run bundle:win --prefix desktop-light
```

The build copies the verified scanner and licensed assets from the full desktop resources. The Light frontend, Rust target, generated resources, and installer output are ignored by git.
