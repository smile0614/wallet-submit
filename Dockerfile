# syntax=docker/dockerfile:1

ARG NODE_IMAGE=node:24-alpine

# ---- deps: all dependencies, the generated Prisma client, the schema engine
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
# Prisma's schema engine (used by `migrate deploy`) needs OpenSSL.
RUN apk add --no-cache openssl
ENV CHECKPOINT_DISABLE=1
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# npm may skip dependency install scripts, so fetch the schema engine
# explicitly at build time rather than lazily at container start.
RUN --mount=type=cache,target=/root/.npm \
    npm ci \
 && npx prisma generate \
 && npx prisma version > /dev/null

# ---- build: compile, then drop dev dependencies
FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ---- migrate: one-shot job that applies Prisma migrations, then exits
FROM deps AS migrate
ENV NODE_ENV=production
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ---- runtime: compiled app and production dependencies only
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
