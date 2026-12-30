# Hosted (HTTP) mode. Build: docker build -t mfl-mcp-server .
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
COPY scripts ./scripts
COPY worker ./worker
COPY config/league.json ./config/league.json
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production MFL_TRANSPORT=http MFL_HTTP_HOST=0.0.0.0 PORT=3000 MFL_CACHE_DIR=/tmp/mfl-cache
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY config/league.json ./config/league.json
USER node
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
CMD ["node", "dist/index.js", "serve", "--http"]
