# Satx preview deployment

This procedure prepares a parallel preview. The production database and the
Render application remain in place. Do not configure production credentials or
route users to the new host until its TLS and reverse-proxy behavior are verified.

The tested Satx container uses the Python 3.11 image, has a 1 GiB memory limit,
and exposes the port in `SERVER_PORT`. Its bundled Node 21 is not used. Install
Node 24 from the official Node.js distribution and verify its SHA-256 checksum.
Keep the checkout, Node installation, and Python virtual environment under the
container's persistent directory. Install Python dependencies with
`backend/requirements-runtime.txt` and `--require-hashes`; build the frontend
with `BACKEND_URL=http://127.0.0.1:8000` and `SITE_URL` set to the preview's
HTTPS origin. Building on the 1 GiB instance can approach the memory limit.

Place backend configuration in `chronum-private/.env` outside the checkout;
never commit secrets. Set the production database URL, a strong JWT secret,
`FRONTEND_URL` to the preview origin, and the required Discord and media
settings. Register the new Discord callback separately. `deploy/satx/start.sh`
starts the API on loopback and Next.js on the assigned public port, and requires
the API and database health check to succeed. It explicitly disables background
jobs, so the existing Render instance remains the notification sender.

This preview script does not apply migrations or seed the database. Verify that
the database schema matches the checkout before starting, and make and test a
backup before changing schema or switching the live service. Verify client IP
forwarding and request limits through Satx's proxy before a public cutover.
Course media remains in its existing external storage unless separately moved.
