# Chronum Hardening and Maintainability Plan

**Goal:** Resolve applicable findings from the supplied Sandalis code review across the website, API, desktop clients, and release process, then reduce coupling so other developers can safely extend the system.

**Architecture:** Keep the existing Electron, Tauri, FastAPI, and shared web UI stack. Give scan payload preparation and synchronization explicit boundaries, split oversized host/UI modules by responsibility, and derive version/release metadata from package manifests instead of duplicated literals.

**Scope:** Applicable findings from `code-review-2026-11-30.md` plus the desktop issues established in the current thread. The production branch includes the course-media upload and private-storage service; this work preserves it and its Supabase configuration while applying the other relevant review findings. Frontend loading, accessibility, localization, content safety, CSP, dev-auth hardening, dependency security, runtime limits, scheduled-task coordination, Compose defaults, and contributor docs are in scope.

## Constraints

- The `.sav` file remains local; only validated, processed, named stockpile JSON is sent.
- A malformed or incomplete scan must never replace valid server contents.
- HTTP 403 means permission denied; it must not erase a valid login session.
- Preserve existing Discord handoff, fixed API origin, and authorization checks.
- Keep full Chronum and Chronum Light as separate Windows products.
- Preserve existing user data and current website/client contracts.
- Keep frontend translations and lazy loading compatible with all ten supported locales.
- Preserve the course-media route and private Supabase storage settings already present on the updated production branch.
- Do not claim production environment validation where Render settings are inaccessible.

## Review focus

- Invalid scan rows are rejected before any server deletion or local sync-hash update.
- Empty scan entries keep their existing meaning; explicit no-items is not silently confused with malformed data.
- 401 expires the Light session; 403 gives a localized permission message and preserves the session.
- Unsupported keyboard layouts fall back to the Windows display/system locale before English.
- Release tags, artifact names, and installer versions agree without editing workflow literals per release.
- Extracted modules retain their previous IPC and renderer behavior.

## Tasks

### 1. Make scan imports lossless and explicit

**Files:** `desktop/src/main.mjs`, new scan payload/sync module under `desktop/src/`, `backend/app/schemas/stockpile.py`, `backend/app/services/stockpiles.py`.

- Replace silent `.filter()` cleanup with an explicit validated transformation that either emits the complete supported payload or returns a typed rejection; record rejected row counts/reasons in diagnostics without logging item contents.
- Only persist the upload hash after a confirmed successful API response.
- Validate all codes and quantities before deleting existing item rows; keep the replacement in one transaction.
- Extract scan preparation/sync orchestration from the Electron entrypoint behind injected API, preferences, and status adapters.

### 2. Correct Light identity, authorization, and locale fallback

**Files:** `desktop-light/src/main.tsx`, `desktop-light/src-tauri/src/lib.rs`, `desktop-light/src/i18n.ts`, `desktop-light/src-tauri/tauri.conf.json`, `desktop-light/src-tauri/Cargo.toml` only if a platform API dependency is needed.

- Read the app version from the actual Tauri package version, not a UI literal.
- Clear auth only on 401/expired token; preserve it on 403 and show the localized permission error.
- Resolve locale by keyboard layout, then Windows locale, then English.
- Separate auth, scan, and platform-locale responsibilities into Rust modules with small typed command boundaries.

### 3. Make the full desktop client easier to extend

**Files:** `desktop/src/main.mjs`, `desktop/renderer/DesktopShell.tsx`, `desktop/renderer/desktop-i18n.tsx`, new focused modules under `desktop/src/` and `desktop/renderer/`.

- Keep `main.mjs` as application composition and IPC registration; move scan, updater, locale, and API transport/diagnostics into focused modules with explicit dependencies.
- Split the companion screen into scan, account/server, and scan-results components with typed props.
- Add translations for visible raw Russian fragments in all ten supported locales and use a typed label key where possible.
- Preserve current layout, accessibility labels, local file handling, and diagnostics behavior.

### 4. Make releases version-driven and contributor-friendly

**Files:** `.github/workflows/chronum-release.yml`, relevant package/Tauri/Cargo manifests, `desktop/README.md`, release notes if a version bump is needed.

- Trigger release builds for version tags instead of one hardcoded version.
- Validate all product manifests against the selected tag and derive artifact names, checksums, and release-note paths from that version.
- Make manual builds safe: publishing must target the manifest version explicitly and fail on mismatches.
- Document module boundaries, shared contracts, and the local build/release commands so a new contributor can find the right owner for a change.

### 5. Harden the website frontend

**Files:** `frontend/package.json` and lockfile, `frontend/next.config.ts`, new `frontend/src/middleware.ts`, `frontend/src/app/layout.tsx`, `frontend/src/app/page.tsx`, shared i18n, training parser/reader, all ten locale dictionaries.

- Upgrade Next.js to the first patched 15.5 release in the advisory and lock the resolved version.
- Add nonce-based CSP and pass the nonce to inline theme/JSON-LD scripts; remove unused remote image optimizer allowlists and block its route.
- Lazy-load large workspaces and locale dictionaries while preserving the existing URL/tab behavior and Russian/English fallback.
- Add a keyboard skip link and stable geometry/accessible names for course image zoom controls; accept HTTPS images and only the app-owned private course-media URL pattern.
- Keep locale strings complete for all ten supported languages and avoid introducing raw strings.

### 6. Harden backend and deployment defaults

**Files:** backend auth/config/dependencies, selected API routes, scheduler services, migrations if needed, `infra/docker-compose.yml`, root `README.md`.

- Disable developer-token and Discord dev-setup routes unconditionally in production.
- Upgrade FastAPI to a patched release and keep production requirements separate from dev tools.
- Add shared, multi-instance-safe limits to guest/auth and expensive upload/scan endpoints; avoid trusting client-supplied forwarding headers.
- Ensure only one replica performs each scheduled background pass using a PostgreSQL advisory lock.
- Bind local PostgreSQL only to loopback and document a local-only password override.
- Replace stale deployment instructions, remove broad `git add .`, and document the actual single-container Render topology.
- Preserve the Supabase-backed course-media service from the updated production branch and keep its private bucket credentials server-only.

### 7. Verify the refactor and review the result

- Run targeted TypeScript production builds/typechecks and Rust compilation checks for affected packages; do not run the test suites unless requested.
- Inspect the final diff for unrelated edits, secrets, generated files, or accidental `.sav` inclusion.
- Revisit the maintainability score against module size, responsibility boundaries, duplicated contracts, and onboarding documentation; report a score only with evidence.

## Verification record

- Frontend typecheck and production build pass with the lockfile-pinned Next.js 15.5.29.
- Full Electron renderer typecheck and static export pass; every desktop `src/*.mjs` module and `preload.cjs` pass `node --check`.
- After extracting the save scanner, locale resolver, and API transport, the Electron typecheck and full static renderer production build passed again. The Electron composition root is now 548 lines; the scanner (336 lines) and network transport/diagnostics (167 lines) have separate ownership boundaries.
- After the first independent review scored the maintainability pass at 7/10, the remaining work focused on responsibility boundaries and onboarding: save scanning, Windows locale resolution, and API transport/connectivity diagnostics are isolated from the Electron composition root; desktop ownership guidance and backend OAuth/test-database operations are documented. The extraction adds two small modules and a narrow adapter surface; if it proves harmful, the commit-sized modules can be reverted independently without changing public API or IPC contracts.
- Chronum Light TypeScript/Vite build passes after staging the scanner and font resources. The packaged Tauri installer could not be compiled because Cargo/Rust are not installed in the environment.
- The backend application modules parse, all 10 backend locale files contain the request-size/rate-limit messages, and importing `app.main` succeeds with the installed runtime dependencies. The scan-import account quota is checked from a verified token before FastAPI parses the JSON body; the aggregate item and byte caps are also applied. These are syntax/catalogue/import checks, not API/database integration checks.
- The runtime lock was regenerated from the pinned input file with FastAPI 0.163.2 and SHA-256 hashes using pip-tools under Python 3.12. `git diff --check` passes. Render production settings and a deployed smoke check remain outside this checkout until publication and health verification.
