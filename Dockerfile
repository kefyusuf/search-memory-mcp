FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json ./
COPY src/ src/
RUN npm run build

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

WORKDIR /app

ENV NODE_ENV=production
ENV CACHE_DB_PATH=/app/data/websearch_cache.db
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV HF_HOME=/home/node/.cache/huggingface

COPY package.json package-lock.json ./
RUN --mount=type=secret,id=build_ca \
  if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi \
  && npm ci --omit=dev --ignore-scripts \
  && npx playwright install --with-deps chromium \
  && apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg /root/.npm \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /app/data /ms-playwright /home/node/.cache/huggingface \
  && chown -R node:node /app /ms-playwright /home/node/.cache

COPY --chown=node:node --from=build /app/build ./build

USER node

# better-sqlite3 v13+ bundles prebuilt N-API binaries; verify SQLite and sqlite-vec load as non-root.
RUN node -e "Promise.all([import('better-sqlite3'), import('sqlite-vec')]).then(([{ default: Database }, vec]) => { const db = new Database(':memory:'); vec.load(db); db.close(); })"

# Stdio JSON-RPC MCP servers have no network health endpoint (CIS Docker Benchmark 4.6).
HEALTHCHECK NONE

CMD ["node", "build/index.js"]
