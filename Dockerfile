# syntax=docker/dockerfile:1.7
# =============================================================================
# CVotter SLIM backend - one Dockerfile, four targets   [cvotter-containerize 2026-12-13; moved into the repo 2026-12-14]
# BASE: node:22-trixie-slim (Debian 13, owner decision 2026-12-13 19:00 PKT): newest qpdf (12.x, new --encrypt syntax),
# LibreOffice 26.x, fonts. Node stays 22 like live. Old bookworm images are kept as :bookworm tags for rollback.
#   api       Fastify API (no Chrome, no LibreOffice; puppeteer-core stays, ~10 MB, unused). qpdf + util-linux. uid 1000.
#   migrate   one-off: prisma migrate deploy (+ db push / seed via deploy/docker/backend-entrypoint.sh)
#   renderer  PDF renderer service (Google Chrome pinned to the host major 158, fonts). uid 10001.
#   office    LibreOffice runner (core/writer/calc + util-linux). uid 10001, read-only rootfs in compose.
# Build context = the backend repo root (self-contained: helper files live in ./docker, nothing outside the repo is needed).
#   docker build --target <api|migrate|renderer|office> -t <tag> .      (be-deploy.sh / docker-compose.yml do exactly this)
# All targets share the deps/build stages, so TypeScript is compiled once per build.
# Slim 2 (2026-12-14): the runtime images no longer start from the full node image (npm, corepack, yarn, node headers, gnupg
# leftovers ~40 MB): runtime-base = debian:trixie-slim + the identical node binary. Build stages keep the full node image (npm).
# Per target: renderer drops the Mesa/LLVM/z3 software-GL stack that libgbm1 pulls in (~195 MB, Chrome renders with its own
# SwiftShader), Widevine, the enterprise helper and the non-English locale paks; renderer/office/migrate ship only the node
# packages their entrypoint can load (scripts/prune-modules.cjs); migrate no longer sits on the api image; office drops the
# gallery, templates, wizards and icon theme. Every image carries org.opencontainers.image.revision = GIT_SHA.
# =============================================================================
ARG NODE_IMAGE=node:22-trixie-slim
ARG DEBIAN_IMAGE=debian:trixie-slim

# ---------- base ----------
FROM ${NODE_IMAGE} AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false PUPPETEER_SKIP_DOWNLOAD=true

# ---------- runtime-base: what every runtime target starts from (no npm/corepack/yarn) ----------
FROM ${NODE_IMAGE} AS node-bin

FROM ${DEBIAN_IMAGE} AS runtime-base
COPY --from=node-bin /usr/local/bin/node /usr/local/bin/node
RUN ln -s node /usr/local/bin/nodejs \
 && groupadd --gid 1000 node && useradd --uid 1000 --gid node --shell /bin/bash --create-home node \
 && { echo 'path-exclude=/usr/share/doc/*'; echo 'path-include=/usr/share/doc/*/copyright'; echo 'path-exclude=/usr/share/man/*'; \
      echo 'path-exclude=/usr/share/info/*'; echo 'path-exclude=/usr/share/lintian/*'; echo 'path-exclude=/usr/share/bug/*'; } > /etc/dpkg/dpkg.cfg.d/01-rb-nodoc \
 && apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && node --version
ENV NODE_ENV=production NPM_CONFIG_UPDATE_NOTIFIER=false PUPPETEER_SKIP_DOWNLOAD=true

# ---------- deps: everything (needed for tsc + prisma generate + migrate) ----------
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm NODE_ENV=development npm ci --no-audit --no-fund

# ---------- build: prisma client + tsc + version.json ----------
FROM deps AS build
ARG GIT_SHA=
COPY tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
COPY scripts ./scripts
RUN npx prisma generate \
 && npx tsc -p tsconfig.json \
 && GIT_SHA="${GIT_SHA}" node scripts/write-version.mjs \
 && find dist -name '*.test.js' -delete && rm -rf dist/e2e

# ---------- prod-modules: runtime deps only (no prisma CLI/effect, tsx, typescript, @types, esbuild) ----------
FROM base AS prod-modules
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: no prisma postinstall (puppeteer-core downloads nothing); the generated client is copied in.
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm -rf node_modules/@img/sharp-wasm32 node_modules/@img/sharp-libvips-linuxmusl* node_modules/@img/sharp-linuxmusl*
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
# Slim (2026-12-14): drop what no runtime entrypoint (api, renderer, office) ever loads.
#  - the prisma CLI and its tree + typescript: optional peers of @prisma/client that npm installs anyway (~120 MB);
#    only the migrate target needs the CLI, it gets it back from the deps stage.
#  - @prisma/client wasm engines/compilers for other databases (the client uses the native library engine).
#  - source maps, TypeScript declarations, markdown docs (node runs without --enable-source-maps).
RUN cd node_modules \
 && rm -rf prisma typescript effect fast-check pure-rand jiti c12 chokidar readdirp citty confbox consola deepmerge-ts defu \
      destr empathic exsolve giget node-fetch-native nypm ohash pathe perfect-debounce pkg-types rc9 tinyexec @standard-schema \
      @prisma/config @prisma/debug @prisma/engines @prisma/engines-version @prisma/fetch-engine @prisma/get-platform \
      .bin/prisma .bin/tsc .bin/tsserver \
 && for db in cockroachdb mysql sqlserver sqlite; do rm -f @prisma/client/runtime/query_engine_bg.$db.* @prisma/client/runtime/query_compiler_bg.$db.*; done \
 && find . -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -iname '*.md' \) -delete \
 && test -f @prisma/client/runtime/library.js && test -f .prisma/client/libquery_engine-debian-openssl-3.0.x.so.node

# Office runner imports only fastify + dotenv (services/office -> services/common, lib/pdfServer, lib/serviceClient).
# Slim 2: scripts/prune-modules.cjs keeps exactly the packages the entrypoint's require() graph (+ their declared dependencies) loads.
FROM prod-modules AS modules-office
COPY scripts/prune-modules.cjs /tmp/prune-modules.cjs
COPY --from=build /app/dist ./dist
RUN node /tmp/prune-modules.cjs node_modules --entry dist/services/office/index.js \
 && node -e "require('./dist/services/office/app.js')" && rm -rf dist

# Renderer: fastify, puppeteer-core, sharp, docx, zod, dotenv (+ their dependencies); no prisma client, pdf-lib, nodemailer, ioredis, ...
FROM prod-modules AS modules-renderer
COPY scripts/prune-modules.cjs /tmp/prune-modules.cjs
COPY --from=build /app/dist ./dist
RUN node /tmp/prune-modules.cjs node_modules --entry dist/services/renderer/index.js \
 && node -e "require('./dist/services/renderer/app.js'); require('./dist/render/browser.js'); require('./dist/render/htmlPdf.js')" && rm -rf dist

# =============================================================================
# target: api
# =============================================================================
FROM runtime-base AS api
RUN apt-get update \
 && apt-get install -y --no-install-recommends qpdf util-linux \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV API_PORT=4000 \
    NODE_OPTIONS=--max-old-space-size=256 \
    UPLOAD_DIR=/app/uploads \
    PDF_WORK_DIR=/app/tmp/pdf \
    PDF_SIGN_DIR=/var/lib/rb-sign \
    PDF_QPDF_BIN=/usr/bin/qpdf \
    PDF_PRLIMIT_BIN=/usr/bin/prlimit \
    PDF_OFFICE_WRAPPER= \
    SHUTDOWN_TIMEOUT_MS=25000 \
    PRISMA_SYNC_SCHEMA=false \
    GEOIP_DB_PATH=/app/data/geoip/dbip-city-lite.mmdb \
    FRONTEND_PUBLIC_DIR=/srv/frontend-public \
    FONTS_DIR=/srv/frontend-public/fonts
COPY --from=prod-modules --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /app/dist ./dist
COPY --chown=1000:1000 package.json ./
RUN mkdir -p /app/uploads /app/tmp/pdf /app/data/geoip /var/lib/rb-sign /srv/frontend-public \
 && chown -R node:node /app/uploads /app/tmp /app/data /var/lib/rb-sign && chmod 0700 /var/lib/rb-sign
ARG GIT_SHA=
LABEL org.opencontainers.image.revision="${GIT_SHA}" org.opencontainers.image.title="cvotter-backend-api" org.opencontainers.image.source="https://github.com/M-Muzammil-Devops/resume-builder-backend"
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]

# =============================================================================
# target: migrate (one-off). Slim 2 (2026-12-14): a lean image of its own (it used to sit on top of the api image and carry sharp, docx,
# pdf-lib, ...). It ships only the prisma CLI + schema engine, tsx (first-run seed), the generated client and what prisma/seed.ts imports.
# Same entrypoint/command/user as before: prisma migrate deploy (+ db push / seed via deploy/docker/backend-entrypoint.sh).
# =============================================================================
FROM deps AS migrate-modules
COPY scripts/prune-modules.cjs /tmp/prune-modules.cjs
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY prisma ./prisma
COPY src ./src
RUN node /tmp/prune-modules.cjs node_modules --entry prisma/seed.ts --keep prisma tsx @prisma/client --bin prisma --bin tsx \
\
 && cd node_modules \
 && for db in cockroachdb mysql sqlserver sqlite; do rm -f @prisma/client/runtime/query_engine_bg.$db.* @prisma/client/runtime/query_compiler_bg.$db.*; done \
 && find . -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -iname '*.md' \) -delete \
 && cd .. && ./node_modules/.bin/prisma --version >/dev/null && ./node_modules/.bin/tsx --version >/dev/null

FROM runtime-base AS migrate
WORKDIR /app
# the api defaults that matter to the seed's imports (NODE_OPTIONS / PRISMA_SYNC_SCHEMA stay empty for a one-off migration)
ENV API_PORT=4000 \
    NODE_OPTIONS= \
    UPLOAD_DIR=/app/uploads \
    PDF_WORK_DIR=/app/tmp/pdf \
    PDF_SIGN_DIR=/var/lib/rb-sign \
    PDF_QPDF_BIN=/usr/bin/qpdf \
    PDF_PRLIMIT_BIN=/usr/bin/prlimit \
    PDF_OFFICE_WRAPPER= \
    SHUTDOWN_TIMEOUT_MS=25000 \
    PRISMA_SYNC_SCHEMA= \
    GEOIP_DB_PATH=/app/data/geoip/dbip-city-lite.mmdb \
    FRONTEND_PUBLIC_DIR=/srv/frontend-public \
    FONTS_DIR=/srv/frontend-public/fonts
COPY --from=migrate-modules --chown=1000:1000 /app/node_modules ./node_modules
COPY --chown=1000:1000 package.json tsconfig.json ./
COPY --chown=1000:1000 prisma ./prisma
COPY --chown=1000:1000 src ./src
COPY deploy/docker/backend-entrypoint.sh /usr/local/bin/backend-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/backend-entrypoint.sh && chmod 0755 /usr/local/bin/backend-entrypoint.sh \
 && mkdir -p /app/uploads /app/tmp/pdf /app/data/geoip /var/lib/rb-sign /srv/frontend-public \
 && chown -R node:node /app/uploads /app/tmp /app/data /var/lib/rb-sign && chmod 0700 /var/lib/rb-sign
ARG GIT_SHA=
LABEL org.opencontainers.image.revision="${GIT_SHA}" org.opencontainers.image.title="cvotter-backend-migrate" org.opencontainers.image.source="https://github.com/M-Muzammil-Devops/resume-builder-backend"
HEALTHCHECK NONE
USER node
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/backend-entrypoint.sh"]
# RUN_MIGRATIONS=true (default), PRISMA_SYNC_SCHEMA / RUN_SEED from the environment; then "true" exits.
CMD ["true"]

# =============================================================================
# target: renderer (Google Chrome deb on trixie-slim, pinned to the host major)
# =============================================================================
# Chrome pin: CHROME_VERSION = the host's google-chrome-stable (158.0.8127.36-1, read 2026-12-13), so PDFs
# match today's output. Google keeps only recent builds in its apt pool: when that exact deb is gone the
# build takes the current stable and FAILS unless its major == CHROME_MAJOR. To move on: bump
# CHROME_VERSION/CHROME_MAJOR (build-arg), rebuild, run a parity run, then deploy. Never auto-updates.
# puppeteer-core ^25 finds the binary via PUPPETEER_EXECUTABLE_PATH / CHROME_PATH (set below).
FROM runtime-base AS renderer
ARG CHROME_VERSION=158.0.8127.36-1
ARG CHROME_MAJOR=158
# Fonts = the host's 32 fontconfig families (Ubuntu 24.04 packages, read-only capture 2026-12-13):
# liberation(2), dejavu, noto-color-emoji, noto-mono, carlito, caladea, lato, urw-base35 (C059, P052, Z003,
# D050000L, Nimbus*, URW*, Standard Symbols PS), droid-fallback (CJK), opensymbol.
# PLUS fonts-noto-core (Architect decision 2026-12-13): Noto Naskh Arabic for Urdu/Arabic text (the host
# has none; Arabic fell back to DejaVu Sans), and it also ships "Noto Sans Mono" (the host family that
# fonts-noto-mono lacks). Side effect: system fallback for other scripts may pick Noto now.
# fonts-nanum (BUG-1882, owner-approved 2026-12-13): Hangul. Without it Chrome has no Korean glyph font (Droid Sans Fallback lacks syllables
# such as 한), so Korean text rendered blank and its text layer lost characters.
# The resume template fonts themselves are NOT system fonts: they come from FONTS_DIR (frontend public/fonts).
# Slim 2: libgbm1 depends on mesa-libgallium -> libllvm19 -> libz3-4 (~195 MB of software GL that headless Chrome never loads: it
# draws with its own SwiftShader), so those three packages are purged with --force-depends after the Chrome install. Widevine DRM,
# the enterprise management helper, the adwaita icon theme and every locale pak except en-US / en-GB go too. Output is pixel-identical
# (236 template PDFs + multi-script page, std + intl fixtures, parity run 2026-12-14).
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
      fonts-liberation fonts-liberation2 fonts-dejavu-core fonts-noto-color-emoji fonts-noto-mono fonts-noto-core \
      fonts-crosextra-carlito fonts-crosextra-caladea fonts-lato fonts-urw-base35 fonts-droid-fallback fonts-opensymbol fonts-nanum \
      fontconfig \
 && ( curl -fsSL -o /tmp/chrome.deb \
        "https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_${CHROME_VERSION}_amd64.deb" \
      || curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb ) \
 && apt-get install -y --no-install-recommends /tmp/chrome.deb \
 && rm -f /tmp/chrome.deb \
 && test -x /usr/bin/google-chrome-stable \
 && got="$(google-chrome-stable --version | grep -oE '[0-9]+' | head -1)" \
 && { [ "$got" = "${CHROME_MAJOR}" ] || { echo "Chrome major $got != pinned ${CHROME_MAJOR} (set CHROME_MAJOR to accept)"; exit 1; }; } \
 && apt-get purge -y curl && apt-get autoremove -y \
 && for p in mesa-libgallium libllvm19 libz3-4; do if dpkg -s "$p" >/dev/null 2>&1; then dpkg --purge --force-depends "$p"; fi; done \
 && rm -rf /opt/google/chrome/WidevineCdm /opt/google/chrome/chrome-management-service /usr/share/icons/* \
 && find /opt/google/chrome/locales -type f ! -name 'en-US.pak' ! -name 'en-GB.pak' -delete \
 && test -f /opt/google/chrome/locales/en-US.pak \
 && rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/google-chrome.list \
 && fc-cache -f && fc-list : family | cut -d, -f1 | sort -u > /usr/share/rb-font-families.txt \
 && grep -qx 'Noto Naskh Arabic' /usr/share/rb-font-families.txt \
 && groupadd -g 10001 rb && useradd -u 10001 -g rb -d /tmp -s /usr/sbin/nologin rb
WORKDIR /app
ENV RENDERER_HOST=0.0.0.0 \
    RENDERER_PORT=4100 \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable \
    CHROME_PATH=/usr/bin/google-chrome-stable \
    FONTS_DIR=/srv/fonts \
    HOME=/tmp \
    SHUTDOWN_TIMEOUT_MS=25000 \
    NODE_OPTIONS=--max-old-space-size=192
COPY --from=modules-renderer /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# print-proxy + entrypoint: only used by the documented netns fallback (docker-compose.print-netns.yml).
# With PRINT_PROXY_TARGET unset (the default/preferred mode) the entrypoint just execs the renderer.
COPY deploy/docker/print-proxy.cjs /usr/local/lib/print-proxy.cjs
COPY docker/renderer-entrypoint.sh /usr/local/bin/renderer-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/renderer-entrypoint.sh && chmod 0755 /usr/local/bin/renderer-entrypoint.sh \
 && mkdir -p /srv/fonts
ARG GIT_SHA=
LABEL org.opencontainers.image.revision="${GIT_SHA}" org.opencontainers.image.title="cvotter-backend-renderer" org.opencontainers.image.source="https://github.com/M-Muzammil-Devops/resume-builder-backend"
USER 10001:10001
EXPOSE 4100
HEALTHCHECK --interval=20s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.RENDERER_PORT||4100)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/renderer-entrypoint.sh"]
CMD ["node", "dist/services/renderer/index.js"]

# =============================================================================
# target: office (LibreOffice runner; compose adds read_only + tmpfs + pids limit + internal network)
# Slim 2026-12-14: -nogui packages (Writer for doc/docx/odt/rtf/txt, Calc for xls/xlsx/ods/csv), --no-install-recommends.
# fonts-noto-core (owner-approved 2026-12-13): Noto Naskh Arabic so Urdu/Arabic in Word/Excel -> PDF is not tofu.
# Slim 2: the icon theme (libreoffice-style-colibre), the gallery, the document templates and the wizards are never used by a headless
# conversion and are removed (output pixel-identical on docx/xlsx/csv/rtf/txt incl. Urdu RTL). Do NOT remove libreoffice-uiconfig-*:
# without them every conversion fails with CONVERT_FAILED (tested).
# =============================================================================
FROM runtime-base AS office
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-core-nogui libreoffice-writer-nogui libreoffice-calc-nogui util-linux \
      fonts-liberation fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core \
      fonts-noto-core fontconfig \
 && dpkg --purge --force-depends libreoffice-style-colibre \
 && rm -rf /usr/lib/libreoffice/share/gallery /usr/lib/libreoffice/share/template /usr/lib/libreoffice/share/wizards \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10001 rb && useradd -u 10001 -g rb -d /tmp -s /usr/sbin/nologin rb
COPY docker/fontconfig-urdu.conf /etc/fonts/conf.d/99-rb-urdu.conf
RUN fc-cache -f && fc-list : family | cut -d, -f1 | sort -u > /usr/share/rb-font-families.txt \
 && grep -qx 'Noto Naskh Arabic' /usr/share/rb-font-families.txt \
 && [ "$(fc-match -f '%{family[0]}' ':lang=ur')" = "Noto Naskh Arabic" ]
# Wrapper (OFFICE_SOFFICE_BIN, no backend code change); docker/rb-soffice.sh:
#  1) Paper default: LibreOffice 25+/26 takes the page size from the locale; for the runner's fixed LANG=C.UTF-8 it now gives A4
#     (live, LO 24.2, gives Letter). The wrapper sets LANG=en_US.UTF-8 (Letter, en-US number formats like live). No locale package needed.
#  2) BUG-1881: for Calc inputs (xlsx/xls/ods/csv) the PDF is exported untagged. LO 26.8 tagged Calc PDFs are 11x bigger, clip the
#     overflowing column text and lose the last page's text. Writer outputs stay tagged like live.
COPY docker/rb-soffice.sh /usr/local/bin/rb-soffice
RUN sed -i 's/\r$//' /usr/local/bin/rb-soffice && chmod 0755 /usr/local/bin/rb-soffice
WORKDIR /app
ENV OFFICE_HOST=0.0.0.0 \
    OFFICE_PORT=4200 \
    OFFICE_SOFFICE_BIN=/usr/local/bin/rb-soffice \
    OFFICE_PRLIMIT_BIN=/usr/bin/prlimit \
    OFFICE_WORK_DIR=/work \
    SHUTDOWN_TIMEOUT_MS=25000 \
    HOME=/tmp \
    NODE_OPTIONS=--max-old-space-size=128
COPY --from=modules-office /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
ARG GIT_SHA=
LABEL org.opencontainers.image.revision="${GIT_SHA}" org.opencontainers.image.title="cvotter-backend-office" org.opencontainers.image.source="https://github.com/M-Muzammil-Devops/resume-builder-backend"
USER 10001:10001
EXPOSE 4200
HEALTHCHECK --interval=20s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.OFFICE_PORT||4200)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["node", "dist/services/office/index.js"]
