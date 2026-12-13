# syntax=docker/dockerfile:1.7
# -----------------------------------------------------------------------------
# Resume Builder API (Fastify + Prisma) - production image
#
#   deps      -> all npm deps (needed to compile TypeScript)
#   build     -> prisma generate + tsc  => dist/
#   prod-deps -> runtime node_modules (prod deps + prisma CLI for migrate + tsx for seed)
#   runtime   -> slim Debian, chromium (PDF export), non-root "node" user
# -----------------------------------------------------------------------------
ARG NODE_IMAGE=node:22-bookworm-slim

# ---------- base (openssl so prisma generate picks the right engine: debian-openssl-3.0.x) ----------
FROM ${NODE_IMAGE} AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# ---------- deps ----------
FROM base AS deps
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=true
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# ---------- build ----------
FROM deps AS build
COPY tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate && npx tsc -p tsconfig.json

# ---------- prod-deps ----------
# prisma (migrate deploy) and tsx (prisma/seed.ts) are devDependencies but are needed at runtime,
# so we keep the full install and drop only the compile-time-only packages.
FROM base AS prod-deps
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=true
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund \
 && npx prisma generate \
 && rm -rf node_modules/typescript node_modules/@types

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runtime
# chromium + fonts: PDF export (puppeteer); openssl: prisma engines; tini: PID 1 / signal handling.
# PDF tools (Batch C): qpdf = Repair / Protect / Unlock; LibreOffice headless (core + writer + calc, no
# recommends, ~350 MB) = Word / Excel to PDF; liberation2 / carlito / caladea = metric-compatible
# replacements for Arial/Times, Calibri and Cambria so Office layouts keep their line breaks.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      chromium fonts-liberation fonts-dejavu-core fonts-noto-color-emoji \
      qpdf libreoffice-core libreoffice-writer libreoffice-calc \
      fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea \
      openssl ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    API_PORT=4000 \
    PDF_OFFICE_WRAPPER= \
    PDF_WORK_DIR=/app/tmp/pdf \
    UPLOAD_DIR=/app/uploads \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    CHROME_PATH=/usr/bin/chromium \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node prisma ./prisma
# src/ is only needed by prisma/seed.ts (run with tsx); the server itself runs from dist/.
COPY --chown=node:node src ./src
COPY deploy/docker/backend-entrypoint.sh /usr/local/bin/backend-entrypoint.sh
COPY deploy/docker/print-proxy.cjs /usr/local/lib/print-proxy.cjs
RUN sed -i 's/\r$//' /usr/local/bin/backend-entrypoint.sh \
 && chmod 0755 /usr/local/bin/backend-entrypoint.sh \
 && mkdir -p /app/uploads /app/tmp \
 && chown -R node:node /app/uploads /app/tmp

USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# -g: forward signals to the whole process group (server + PDF print forwarder).
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/backend-entrypoint.sh"]
CMD ["node", "dist/index.js"]
