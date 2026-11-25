# Build context is the repository root (see .github/workflows/preview.yml).
FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter ./apps/api build

FROM node:22-slim
WORKDIR /repo
# the workspace layout is kept so pnpm's links resolve
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/api ./apps/api
WORKDIR /repo/apps/api
ENV NODE_ENV=production PORT=4000
EXPOSE 4000
# migrations are idempotent and run before the server starts
CMD ["sh", "-c", "node dist/migrate.js && node dist/server.js"]
