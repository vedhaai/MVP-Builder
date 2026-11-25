# Build context is the repository root (see .github/workflows/preview.yml).
FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
# Next.js reads the rewrite target at build time
ARG API_URL
ENV API_URL=$API_URL NEXT_OUTPUT=standalone
RUN pnpm install --frozen-lockfile && pnpm --filter ./apps/web build

FROM node:22-slim
WORKDIR /repo
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
