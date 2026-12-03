# Security audit follow-up — 2026-12-03

This document records the code review of the 28 findings in the supplied audit.
The audit targeted `sandalis.91-102-165-88.sslip.io`; the Render deployment uses a
different hostname. Findings observed on one host do not establish which version
or configuration is running on the other. The status below describes this
repository, not a verified production deployment.

| Audit finding | Review and action |
| --- | --- |
| 1 | The inventory parser had an unsafe regular expression. It now rejects oversized records and reports, and the endpoint has a shared rate limit. |
| 2 | The callback already passed destinations through `safe_return_to`; signed state alone did not demonstrate an external redirect. Backslashes and control characters are now rejected too. |
| 3 | Selecting a clan in OAuth state cannot grant membership: the callback checks the user's active membership. A user who belongs to multiple clans can still select a particular clan. |
| 4 | Logout now records a hash of each current signed session until its expiry, and subsequent requests reject it. Other sessions are unaffected. |
| 5 | Authorized users can list and revoke their own clan's API tokens from Management. Token values and hashes are never returned by the listing. |
| 6 | The service already restricts deletion of others' reports and contributions to `reports:delete`; authors may delete their own. Existing permission tests cover this behavior. |
| 7 | API responses other than static assets now use `private, no-store` and vary by the authentication headers and cookie. |
| 8 | User-provided text in order embeds is escaped and mentions are neutralized. |
| 9 | State-changing requests carrying a session cookie reject untrusted browser origins; `FRONTEND_URL` and explicitly configured `CORS_ORIGINS` define trusted origins. Requests without an Origin retain support for non-browser clients. |
| 10 | Production rejects short and common placeholder JWT secrets, requires a non-local HTTPS frontend origin, and forces Secure session cookies. The production Docker image defaults to `ENV=prod`; explicitly overriding it to `local` on a public server remains unsafe. |
| 11 | No cross-origin browser origins are allowed by default. Operators may explicitly configure `CORS_ORIGINS` for legitimate clients. |
| 12 | Next.js no longer advertises `X-Powered-By`. The nginx version mentioned in the report belongs to infrastructure not controlled by this repository. |
| 13 | The report's nginx configuration is outside this repository. A harmless request with an unrelated Host header to the Render service returned 403 on 2026-12-03. The audited host was unreachable, so its configuration remains unverified. |
| 14 | Course images already require an authenticated non-guest principal and are read under its clan identity. Course reading is intentionally available to clan members. The upload now has a request-body limit before multipart parsing, including streamed requests. |
| 15 | The current unsubscribe implementation already filters by both endpoint and user. |
| 16 | The report does not identify a URL, inputs, or measurements sufficient to reproduce the claimed name-enumeration timing difference. The owner has no additional evidence. This item remains unverified; no timing fix is claimed. |
| 17 | OAuth states are bound to individual browser cookies and atomically marked as consumed in PostgreSQL before a Discord exchange. Replays, concurrent callbacks and cancellation are covered by tests. Migration `0049` must run before the new backend starts. The separate post-login clan-selection cookie is still shared across tabs. |
| 18 | A harmless 9,000-character query to Render returned 200 rather than the reported 502 on 2026-12-03. Edge request-target limits remain a hosting-proxy responsibility; the separately audited host was unreachable. |
| 19 | The report says traversal outside the static root was blocked. Normalizing a path inside that root alone is not evidence of disclosure. |
| 20 | A supplied MIME type is not trustworthy for a game save. The scan endpoint enforces a byte limit and parses content; filenames are treated as data. All mutating API requests now also have a general pre-parsing limit, with explicit larger limits for supported uploads. |
| 21 | The session deletion cookie now uses the configured Secure, HttpOnly and SameSite attributes. |
| 22 | Permission errors without a named scope now use a generic localized message instead of leaving `{scopes}` visible. |
| 23 | Next.js 15.5.29 still returns 500 for a request with both `RSC: 1` and malformed `Next-Router-State-Tree`, reproduced locally on the production build. Next removes these headers before application middleware; a safe general mitigation was not established. This remains open as a malformed-request handling defect, with no demonstrated cross-user impact in the report. |
| 24 | The content endpoint intentionally exposes public site content; do not place secrets there. |
| 25 | Repeated query parameters have normal framework semantics; this alone does not establish a security issue. |
| 26 | Render negotiated HTTP/2 and its HTML supplied HSTS on 2026-12-03. Production API responses now also send HSTS. `same-origin-allow-popups` COOP preserves the tested popup and same-origin iframe flows; COEP and HSTS preload/subdomain policies are not enabled without compatibility and domain verification. |
| 27 | The current guest token response uses the same restricted scopes as the server. |
| 28 | Map endpoints retain the last verified in-process snapshot during upstream errors and retry; after a cold start, planning uses bundled geometry without inventing structures. The world statistics endpoint still returns 502 when no verified complete data exists. Cached snapshots do not survive an application restart. |

During verification, migrations 0046 and 0047 were also found to have identifiers
longer than Alembic's default version column. Startup now widens that column
without renaming existing revisions. CI applies migrations to a fresh PostgreSQL
database before running backend tests. Existing deployments need to run the new
migrations before starting the updated backend.

The production Docker image and website CI use supported Node.js 24 LTS instead
of end-of-life Node 20. The frontend lockfile overrides vulnerable transitive
PostCSS, source-map-js and UUID versions; `npm audit --omit=dev` reported zero
known vulnerabilities on 2026-12-03. ExcelJS also ships a prebundled browser
copy of an older UUID implementation that an npm override cannot replace. The
identified [UUID advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq)
affects v3/v5/v6 with a supplied output buffer; ExcelJS's source calls v4
without an output buffer. This is a usage-based assessment, not proof that the
bundled code has been replaced.

For deployment, set `ENV=prod`, a unique high-entropy `JWT_SECRET`, the actual
`FRONTEND_URL`, and only necessary `CORS_ORIGINS`. Never use the development
example settings on an internet-facing server. If tokens or the JWT secret are
suspected to have leaked, rotate them separately; deploying these changes does
not automatically revoke every previously issued credential.

For a future self-hosted deployment, verify the host actually supports the
application's Node.js, Python and PostgreSQL requirements before migration.
Terminate HTTPS at a trusted proxy, bind the backend privately, configure an
explicit site hostname and a rejecting default virtual host, and replace rather
than trust incoming client IP forwarding headers. Preserve request size limits,
monitor free space and keep tested backups. These steps do not claim a proxy or
server has already been configured.
