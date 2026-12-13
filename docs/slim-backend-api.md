# Slim backend (Phase 2): renderer service and office runner

Status: code on branch feat/slim-backend only. Not deployed. Nothing changes until the env vars
below are set on the API.

## How the API decides

| API env | Unset (today) | Set |
|---|---|---|
| RENDERER_URL | Resume and letter PDFs: local Chrome per export, closed afterwards (unchanged) | POST to the renderer service |
| OFFICE_URL | Word / Excel to PDF: local soffice via rb-office-convert (unchanged) | POST to the office runner |

A set URL never falls back to local. A missing/short secret, a bad URL or an unreachable service
fails the request with the existing public messages ("renderer is not available" for exports,
503 CONVERTER_UNAVAILABLE for PDF tools).

## Env vars

### API (backend)
| Var | Default | Notes |
|---|---|---|
| RENDERER_URL | (unset) | e.g. http://renderer:4100 |
| RENDERER_SECRET | | 32+ chars, same value as the renderer's |
| RENDERER_TIMEOUT_MS | 110000 | whole call; the print JWT lives 120 s |
| RENDERER_MAX_PDF_MB | 50 | largest PDF accepted |
| OFFICE_URL | (unset) | e.g. http://office:4200 |
| OFFICE_SECRET | | 32+ chars, same value as the runner's |
| OFFICE_CLIENT_TIMEOUT_MS | 150000 | under the nginx 180 s with the 25 s lane wait |
| FONTS_DIR | ../resume-builder-frontend/public/fonts (from the API cwd) | print fonts (font-fix commit) |
| SHUTDOWN_TIMEOUT_MS | 25000 | SIGTERM/SIGINT: drain in-flight requests this long, then force-close and exit 1 |
| CHROME_PATH / PUPPETEER_EXECUTABLE_PATH | auto (system Chrome/Chromium) | the API uses puppeteer-core: no bundled Chrome. Only needed when RENDERER_URL is unset |

### Renderer service (npm run start:renderer)
| Var | Default | Notes |
|---|---|---|
| RENDERER_SECRET | required | 32+ chars, refuses to start without it |
| RENDERER_ALLOWED_PRINT_ORIGINS | required | comma list, the API's PRINT_BASE_URL origin, e.g. http://frontend:3000 |
| RENDERER_HOST / RENDERER_PORT | 127.0.0.1 / 4100 | set RENDERER_HOST=0.0.0.0 in a container |
| RENDERER_CONCURRENCY | 2 | jobs at once (one shared Chrome) |
| RENDERER_MAX_QUEUE / RENDERER_MAX_WAIT_MS | 8 / 30000 | then 503 RENDERER_BUSY |
| RENDERER_JOB_TIMEOUT_MS | 80000 | then 504 RENDER_TIMEOUT |
| RENDERER_RECYCLE_AFTER | 200 | new Chrome after N jobs (when idle) |
| RENDERER_BODY_LIMIT_MB | 2 | letter HTML size |
| FONTS_DIR | see above | mount the frontend public/fonts here |
| PUPPETEER_EXECUTABLE_PATH / CHROME_PATH | auto | Chrome binary |
| LOG_LEVEL | info | |

### Office runner (npm run start:office)
| Var | Default | Notes |
|---|---|---|
| OFFICE_SECRET | required | 32+ chars |
| OFFICE_HOST / OFFICE_PORT | 127.0.0.1 / 4200 | set OFFICE_HOST=0.0.0.0 in a container |
| OFFICE_SOFFICE_BIN | /usr/bin/soffice | |
| OFFICE_WORK_DIR | $TMPDIR/rb-office | private job folders (0700), use a tmpfs |
| OFFICE_TIMEOUT_MS | 120000 | kills the whole process group |
| OFFICE_MAX_INPUT_MB / OFFICE_MAX_OUTPUT_MB | 100 / 200 | |
| OFFICE_PRLIMIT_BIN | /usr/bin/prlimit | "" = no caps |
| OFFICE_CPU_SECONDS | 150 | prlimit --cpu |
| OFFICE_CONCURRENCY / OFFICE_MAX_QUEUE / OFFICE_MAX_WAIT_MS | 1 / 4 / 25000 | then 503 PDF_BUSY |
| OFFICE_SWEEP_AGE_MS | 600000 | stale job folders removed at start and every 5 min |
| OFFICE_ALLOW_ROOT | (unset) | the runner refuses to run as root unless 1 |

## Shutdown

The API, the renderer and the office runner handle SIGTERM and SIGINT the same way: stop accepting,
let in-flight work finish for up to SHUTDOWN_TIMEOUT_MS (default 25000), close Chrome / Redis /
Prisma, exit 0. If the drain is not finished in time they force-close connections, kill Chrome or
LibreOffice and exit 1. Give the containers a stop grace period longer than that (e.g. 30 s).

## Print origin (frontend, branch feat/slim-backend of the frontend clone)

The renderer loads <RENDERER_ALLOWED_PRINT_ORIGINS>/print/<id>. The frontend CSP has
upgrade-insecure-requests, and Chrome then upgrades the page's own http sub-resources to https
(only loopback is exempt), so the print view only works through a loopback address. On the
frontend instance the renderer talks to, set PRINT_ALLOW_HTTP_ORIGIN=1: the directive is dropped
for /print/<id> only, and http://frontend-print:3000 works without print-proxy. Leave it unset on
the public frontend. The print view's own /rb-api/... fetch is a same-origin browser request that
the frontend forwards to API_INTERNAL_URL (set it on that instance to the API, e.g. http://backend:4000).

## Auth

Every /v1 call carries header x-service-secret: <secret>. Compared in constant time. Wrong or
missing: 401 {"code":"UNAUTHORIZED"}. GET /healthz needs no secret and shows only counters.
The header is redacted from logs. Request bodies (print JWT, letter HTML, files) are never logged.

Errors are always JSON: {"code": "...", "message": "..."} (+ "pageLog" for PRINT_RENDER).

## Renderer service

### POST /v1/render/resume
Request (application/json, strict, extra keys = 400):
    {
      "printUrl": "http://frontend:3000/print/<resumeId>",
      "token": "<2-minute print JWT>",
      "pageSize": "A4" | "US Letter",
      "watermark": "Made with CVotter" | null,
      "marginMm": 0..50,
      "publicOrigin": "https://cvotter.com" | ""
    }
printUrl must be exactly <allowed origin>/print/<id> (no query, hash or credentials): anything
else is 400 BAD_PRINT_URL before Chrome is touched. The token is injected as
window.__RB_PRINT_TOKEN__ exactly as today; it never goes in the URL.

Flow: same code as the API (src/render/resumePdf.ts): viewport 794/816 x 1123 at 2x, Google
Fonts blocked, wait for [data-print-ready] / [data-print-error], embed the print font, rewrite
internal links to publicOrigin, margin and watermark, page.pdf with the same options. Each job
gets a fresh incognito context in the one shared Chrome.

200: application/pdf (not stamped; the API stamps the CVotter metadata).

### POST /v1/render/html
Request: {"html": "<self-contained html>", "pageSize": "A4" | "US Letter"}. JavaScript off,
every request except data: blocked. 200: application/pdf (not stamped).

### Errors
| Status | code | API shows |
|---|---|---|
| 400 | BAD_REQUEST, BAD_PRINT_URL | generic retry message |
| 401 | UNAUTHORIZED | generic retry message |
| 422 | PRINT_RENDER (+ pageLog) | the same print-view message as local |
| 503 | RENDERER_BUSY | generic retry message |
| 503 | RENDERER_UNAVAILABLE (Chrome did not start) | "renderer is not available" |
| 504 | RENDER_TIMEOUT | generic retry message |
| 500 | RENDER_FAILED | generic retry message |

### GET /healthz
{"ok": true, "browser": true|false, "active": n, "waiting": n}

## Office runner

### POST /v1/convert
Headers: x-service-secret, content-type: application/octet-stream,
x-file-ext: doc|docx|odt|rtf|txt|xls|xlsx|ods|csv. Body: the raw file.
200: application/pdf (content-length set).

| Status | code | API maps to |
|---|---|---|
| 401 | UNAUTHORIZED | 503 CONVERTER_UNAVAILABLE |
| 413 | TOO_LARGE / OUTPUT_TOO_LARGE | input: 503; output: 422 PDF_TOO_COMPLEX |
| 415 | UNSUPPORTED_FORMAT | 415 UNSUPPORTED_FORMAT |
| 422 | EMPTY_FILE, ENCRYPTED, CONVERT_FAILED, CONVERT_TIMEOUT | same code, same words as local |
| 503 | PDF_BUSY | 503 PDF_BUSY |
| (no answer in time) | | 422 CONVERT_TIMEOUT |
| (unreachable) | | 503 CONVERTER_UNAVAILABLE |

### GET /healthz
{"ok": true, "active": n, "waiting": n}

## What the containers should give (DevOps)

- Renderer: Chrome + fonts (FONTS_DIR mount of the frontend public/fonts), non-root user, network
  only to the frontend print origin, no published port (internal network only), memory cap
  (~1 GB for 2 jobs), /dev/shm not needed (--disable-dev-shm-usage).
- Office runner: LibreOffice + util-linux (prlimit), non-root user, NO network at all (internal
  network only to the API, no egress), read-only root fs with a tmpfs for OFFICE_WORK_DIR and
  /tmp, memory cap (~800 MB), pids limit (~64).
- Both: secrets via env from the secret store; same secret value on the API side.
- Build: npm run build compiles the services to dist/services/{renderer,office}/index.js.
