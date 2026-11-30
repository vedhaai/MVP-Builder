# {{title}}

One repo, two apps: `apps/web` (React + TypeScript + Vite) and `apps/api` (Django + Postgres). The product spec, plan, design and reviews live in [`openspec/`](openspec/).

## Run it locally

You need Node 22+, pnpm, Python 3.12+ and Docker (for Postgres). Use a virtual environment for Python.

```
docker compose up -d --wait                      # Postgres on :5432 (databases: app, app_test)
pnpm install
python -m venv .venv && . .venv/bin/activate     # Windows: .venv\Scripts\activate
python -m pip install -r apps/api/requirements-dev.txt
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/app pnpm db:migrate
cd apps/api && python manage.py runserver 4000   # API on :4000 (DATABASE_URL set as above)
pnpm --filter ./apps/web dev                     # web on :3000 (proxies /api to the API)
```

## Checks

```
pnpm lint && pnpm typecheck && pnpm test    # tests need Postgres: DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/app_test
pnpm e2e                                    # builds the web app, migrates, runs Playwright on the full stack
```

`mvpb.json` declares the commands MVP Builder runs to measure each story.
