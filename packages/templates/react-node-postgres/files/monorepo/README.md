# {{title}}

One repo, two apps: `apps/web` (React + Vite) and `apps/api` (Express + Postgres). The product spec, plan, design and reviews live in [`openspec/`](openspec/).

## Run it locally

You need Node 22+, pnpm and Docker (for Postgres).

```
docker compose up -d --wait      # Postgres on :5432 (databases: app, app_test)
pnpm install
DATABASE_URL=postgres://postgres:postgres@localhost:5432/app pnpm db:migrate
pnpm --filter ./apps/api dev     # API on :4000
pnpm --filter ./apps/web dev     # web on :3000 (proxies /api to the API)
```

## Checks

```
pnpm lint && pnpm typecheck && pnpm test    # tests need Postgres: DATABASE_URL=postgres://postgres:postgres@localhost:5432/app_test
pnpm e2e                                    # builds, migrates, runs Playwright on the full stack
```

`mvpb.json` declares the commands MVP Builder runs to measure each story.
