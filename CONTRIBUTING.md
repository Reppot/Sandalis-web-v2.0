# Contributing to Chronum

Thanks for building on Chronum. Keep changes small enough to review, preserve API contracts unless a change is intentionally versioned, and keep site work separate from desktop release artifacts.

## Boundaries

- Put user-facing website behavior in a feature folder under frontend/src/features.
- Put reusable primitives and API/i18n utilities in frontend/src/shared.
- Keep route composition and navigation in frontend/src/app; do not move authorization decisions into the client.
- Implement API endpoints as thin HTTP adapters. Put reusable business rules in backend/app/services and validation in Pydantic schemas.
- Keep tenant-owned reads and writes scoped by the authenticated clan. Prefer deny-by-default permission checks.
- Add schema changes through Alembic migrations; do not edit production data manually.

## Security and privacy

- Never commit secrets, session tokens, database URLs, private storage keys or user uploads.
- Dev-auth endpoints must remain unavailable when ENV=prod.
- Do not trust client-supplied role, clan, filename, content type or file extension.
- Clan course images use generated names, signature validation, an 8 MiB file limit, private server-side storage and clan-scoped reads. Keep SVG and active document formats out of this flow.
- External course images must use HTTPS. New external services or image hosts need a privacy and CSP review.
- Keep local PostgreSQL bound to loopback. Tests must use an explicitly dedicated database ending in _test; the database fixture drops and recreates tables.
- Review dependency advisories before changing version ranges. The runtime Docker image should install only requirements-runtime.txt.

## Localization and interface

- Add each message key to Russian and English dictionaries. Other locales currently fall back to English; do not invent translations.
- Keep keyboard access, visible focus, useful error details and a retry or recovery action for recoverable failures.
- Check wide and narrow layouts when changing navigation, cards, maps, dialogs or media.
- Preserve the existing Chronum design tokens and theme variants.

## Checks

From frontend/:

~~~sh
npm run typecheck
npm run lint
npm run build
~~~

From backend/, after configuring a dedicated test database:

~~~sh
python -m pytest
~~~

Run the narrow relevant test first, then the wider suite. Record any environment limitation rather than presenting an unrun check as passing.

## Pull requests and commits

- Explain the user-visible change, security implications and migration/configuration needs.
- List the checks that ran and their results.
- Stage explicit source/documentation paths. Avoid broad git add . because caches, local browser captures, release bundles and user artifacts may be present.
- Do not add frontend/.next, frontend/node_modules, frontend/tsconfig.tsbuildinfo, desktop/release-*/, desktop/.cache/, output/ or private .env files.
