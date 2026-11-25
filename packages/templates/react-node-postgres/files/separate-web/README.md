# {{title}}: web

The React (Vite) frontend. The plan, specs and the API contract live in the spec repo: https://github.com/{{owner}}/{{name}}-spec. The API is in https://github.com/{{owner}}/{{name}}-api.

## Run it locally

You need Node 22+ and pnpm. Start the API first (see its README), then:

```
pnpm install
pnpm dev        # http://localhost:3000, proxies /api to http://localhost:4000 (set API_URL to change)
```

## Checks

```
pnpm lint && pnpm typecheck && pnpm test
pnpm build && pnpm e2e    # Playwright against the built app, with the API mocked per the contract
```

`mvpb.json` declares the commands MVP Builder runs to measure each story.
