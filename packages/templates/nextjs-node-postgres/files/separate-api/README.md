# {{title}}: API

The Fastify + Postgres backend. It implements the contract in the spec repo, which is the source of truth: https://github.com/{{owner}}/{{name}}-spec. The frontend is in https://github.com/{{owner}}/{{name}}-web.

## Run it locally

You need Node 22+, pnpm and Docker (for Postgres).

```
docker compose up -d --wait
pnpm install
DATABASE_URL=postgres://postgres:postgres@localhost:5432/app pnpm db:migrate
DATABASE_URL=postgres://postgres:postgres@localhost:5432/app pnpm dev    # http://localhost:4000
```

## Checks

```
DATABASE_URL=postgres://postgres:postgres@localhost:5432/app_test pnpm test
pnpm lint && pnpm typecheck && pnpm build
```

`mvpb.json` declares the commands MVP Builder runs to measure each story.
