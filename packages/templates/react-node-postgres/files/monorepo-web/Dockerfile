# Build context is the repository root (see .github/workflows/preview.yml).
FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter ./apps/web build

# The built React app is static files; nginx serves them and proxies /api to the API at run time.
FROM nginx:1.27-alpine
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY --from=build /repo/apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
EXPOSE 3000
