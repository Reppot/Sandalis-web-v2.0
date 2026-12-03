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
| 10 | Production rejects short and common placeholder JWT secrets. Development settings remain development-only; setting `ENV=local` on a public server remains unsafe. |
| 11 | No cross-origin browser origins are allowed by default. Operators may explicitly configure `CORS_ORIGINS` for legitimate clients. |
| 12 | Next.js no longer advertises `X-Powered-By`. The nginx version mentioned in the report belongs to infrastructure not controlled by this repository. |
| 13 | The report's nginx virtual-host configuration is outside this repository and must be checked on the audited server. |
| 14 | Course images already require an authenticated non-guest principal and are read under its clan identity. Course reading is intentionally available to clan members. |
| 15 | The current unsubscribe implementation already filters by both endpoint and user. |
| 16 | The report does not include enough detail to reproduce the claimed timing difference safely; further investigation is needed. |
| 17 | The OAuth nonce cookie is now cleared on the setup path as well. This does not add a server-side single-use state store; Discord authorization codes are also single-use. |
| 18 | Oversized request-target handling occurs at the hosting proxy; the reported 502 requires an infrastructure check on that host. |
| 19 | The report says traversal outside the static root was blocked. Normalizing a path inside that root alone is not evidence of disclosure. |
| 20 | A supplied MIME type is not trustworthy for a game save. The scan endpoint enforces a byte limit and parses content; filenames are treated as data. |
| 21 | The session deletion cookie now uses the configured Secure, HttpOnly and SameSite attributes. |
| 22 | Permission errors without a named scope now use a generic localized message instead of leaving `{scopes}` visible. |
| 23 | The malformed Next router-header behavior requires verification against the actual deployed Next.js version and hosting proxy. |
| 24 | The content endpoint intentionally exposes public site content; do not place secrets there. |
| 25 | Repeated query parameters have normal framework semantics; this alone does not establish a security issue. |
| 26 | HTTP/2 and HSTS policy depend on the deployment domain and proxy. Do not enable HSTS preload or include all subdomains without verifying domain ownership. |
| 27 | The current guest token response uses the same restricted scopes as the server. |
| 28 | The current map service contains a local/stale fallback for War API outages; verify it in the active deployment. |

During verification, migrations 0046 and 0047 were also found to have identifiers
longer than Alembic's default version column. Startup now widens that column
without renaming existing revisions. CI applies migrations to a fresh PostgreSQL
database before running backend tests. Existing deployments need to run the new
migrations before starting the updated backend.

For deployment, set `ENV=prod`, a unique high-entropy `JWT_SECRET`, the actual
`FRONTEND_URL`, and only necessary `CORS_ORIGINS`. Never use the development
example settings on an internet-facing server. If tokens or the JWT secret are
suspected to have leaked, rotate them separately; deploying these changes does
not automatically revoke every previously issued credential.
