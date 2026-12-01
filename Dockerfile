FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@latest --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-alpine AS production
RUN addgroup -g 1001 -S nodejs && adduser -S isopulse -u 1001
WORKDIR /app

COPY --from=build /app/dist ./dist
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./

RUN mkdir -p /app/data && chown -R isopulse:nodejs /app/data \
  && rm -rf /root/.cache /opt/yarn* /usr/local/lib/node_modules/npm

ENV HOST=0.0.0.0
ENV PORT=4321
ENV NODE_ENV=production
ENV ISOPULSE_DB_FILE=/app/data/isopulse.db
ENV ISOPULSE_PUBLIC_DEMO_DB_FILE=/app/data/isopulse-demo.db
ENV ISOPULSE_DATA_FILE=/app/data/cms-state.json

EXPOSE 4321

USER isopulse

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4321/api/metrics > /dev/null || exit 1

CMD ["node", "./dist/server/entry.mjs"]
