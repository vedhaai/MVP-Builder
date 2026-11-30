# {{title}}

A static website: React (Vite) pages built to plain files. No server, no database, no sign-in. The plan, specs and design are in `openspec/`.

## Run it locally

You need Node 22+ and pnpm (`corepack enable` turns it on).

```
pnpm install
pnpm dev        # http://localhost:3000
```

## Build and publish

```
pnpm build      # writes the site to dist/
pnpm start      # serves dist/ at http://localhost:3000 to check it
```

`dist/` is plain HTML, CSS and JavaScript: upload it to any static host (GitHub Pages, Azure Static Web Apps, Netlify, an S3 bucket). The site uses client-side routing, so set the host to answer unknown paths with `index.html`.

## Checks

```
pnpm lint && pnpm typecheck && pnpm test
pnpm build && pnpm e2e    # Playwright against the built site, with accessibility checks
```

`mvpb.json` declares the commands MVP Builder runs to measure each story. Page text and links live in `src/content/site.ts`.
