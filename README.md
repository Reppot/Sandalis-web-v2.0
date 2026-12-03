# Chronum

Open-source Foxhole tools for clan logistics, operation planning and training.

- Live site: https://sandalis-web-v2-0.onrender.com
- Website and desktop source: https://github.com/Reppot/Sandalis-web-v2.0
- License: [MIT for original project code](LICENSE). Foxhole assets, third-party data, fonts, icons, photos and payment materials remain under their owners' terms.

## Repository layout

- frontend/ — Next.js 15, React 19 and TypeScript website.
- backend/ — FastAPI, SQLAlchemy and PostgreSQL API used by the website.
- infra/ — local PostgreSQL compose file and Render Blueprint.
- desktop/ and desktop-light/ — companion applications; website deployment changes should not modify these folders.
- docs/ — audits, architecture notes and user-facing references.

The browser talks to one origin. Next proxies /api/v1/* to FastAPI, so session cookies stay first-party. The API owns authorization, clan scoping and persistence; the browser is never trusted to enforce access.

## Local development

Requirements: Node.js 24 LTS, Python 3.12 and PostgreSQL 16.

Start only the local database service when using the compose file:

~~~sh
docker compose -f infra/docker-compose.yml up -d db
~~~

The published database port is bound to 127.0.0.1. Its default credentials are for local development only.

Backend:

~~~sh
cd backend
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS/Linux: source .venv/bin/activate
python -m pip install -r requirements.txt
~~~

Set DATABASE_URL using backend/.env.example, then apply existing migrations with alembic upgrade head. For tests, create a separate local PostgreSQL database whose name ends in _test, set TEST_DATABASE_URL to that database, and run python -m pytest. The test fixture clears tables; never point it at development or production data.

Frontend:

~~~sh
cd frontend
npm ci
# Copy .env.example to .env.local and set BACKEND_URL=http://127.0.0.1:8000
npm run dev
~~~

Useful frontend checks:

~~~sh
npm run typecheck
npm run lint
npm run build
~~~

## Where to make changes

Frontend features live under frontend/src/features/<feature>/; shared UI, API client, storage and localization live under frontend/src/shared/. The app shell and navigation live under frontend/src/app/_shell/.

Backend HTTP endpoints belong in backend/app/api/v1/, request/response types in backend/app/schemas/, shared business operations in backend/app/services/, and cross-cutting configuration/security in backend/app/core/. Database changes require an Alembic migration in backend/alembic/versions/.

Russian messages define the typed message-key set. Add new user-facing keys to both ru.ts and en.ts; the other locales use the English fallback until translated.

See [CONTRIBUTING.md](CONTRIBUTING.md) for boundaries, security requirements and review checklist.

## Production

Render builds the root Dockerfile from main using infra/render.yaml. The production service requires the environment variables marked sync: false. Course image uploads additionally require a private Supabase Storage bucket and server-only SUPABASE_URL / SUPABASE_SECRET_KEY; these values must be configured in Render, never in the frontend.

A successful GitHub push starts Render's configured deployment. Verify the resulting deployment and health endpoint in Render before announcing that a release is live.
