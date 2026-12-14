# Resume Builder – Backend

REST API for the Resume Builder: authentication, resumes, cover letters, templates, jobs, ATS checks, AI rewriting, PDF/DOCX export and the admin console.

## Stack

| Item | Version (from `package.json`) |
| --- | --- |
| Fastify | ^5.2.1 (`@fastify/cors`, `jwt`, `multipart`, `static`) |
| TypeScript | ^5.8.2 (run in dev with `tsx` ^4.19.3) |
| Prisma ORM / Client | ^6.5.0 |
| Database | PostgreSQL (16-alpine in `docker-compose.yml`) |
| Cache | Redis via ioredis ^6.0.0 (optional, `REDIS_ENABLED`) |
| PDF export | puppeteer ^24.4.0 |
| DOCX export | docx ^9.16.0 |
| AI | @google/generative-ai ^0.24.0 (Gemini) |
| Email | nodemailer ^10.6.0 (SMTP) |
| Validation / auth | zod ^3.24.2, bcryptjs ^3.0.2 |

## Port and health check

- **Port:** `4000` (`API_PORT`, default 4000; listens on `0.0.0.0`).
- **Health check:** `GET /health`

```bash
curl http://localhost:4000/health
# {"ok":true}
```

## Prerequisites

- Node.js 20 or newer (the Dockerfile uses `node:20-bookworm-slim`).
- Docker, to run PostgreSQL and Redis with the project's `docker-compose.yml`:

```bash
docker compose up -d postgres redis
```

  Containers: `resume-builder-db` (Postgres, port 5432) and `resume-builder-redis` (Redis, port 6379).
- Chrome or Edge for PDF export (auto-detected), or run `npm run browsers:install`.

## Environment setup

```bash
cp .env.example .env
```

Variable names only. Set real values in your own `.env`, which is git-ignored.

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (required). |
| `API_PORT` | API port (default 4000). |
| `JWT_SECRET` | Secret for signing tokens. In production it must be random and at least 32 characters, or the server refuses to start. |
| `CORS_ORIGIN` | Comma-separated allowed browser origins (defaults to the `APP_URL` origin). |
| `PUBLIC_BASE_URL` | Public API base as seen by browsers, used for `/uploads` links. |
| `UPLOAD_DIR` | Folder for uploaded files (default `uploads`). |
| `LOG_LEVEL` | Log level (`info` in production, `debug` otherwise by default). |
| `GEMINI_API_KEY` | Google Gemini key for AI features. |
| `GEMINI_MODEL` | Gemini model name. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Admin account created by the seed. |
| `REDIS_ENABLED` | Turn the Redis cache on or off. |
| `REDIS_URL` | Redis connection URL. |
| `REDIS_TTL_SECONDS` | Cache TTL in seconds. |
| `CHROME_PATH` | Chrome/Edge path for PDF export (optional; auto-detected). |
| `APP_URL` | Public site URL used in verification and password-reset emails. |
| `FRONTEND_URL` | Public frontend URL for links (defaults to `APP_URL`). |
| `PRINT_BASE_URL` | Internal URL Puppeteer opens to render PDFs (default `http://127.0.0.1:3000`). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_REQUIRE_TLS` | SMTP delivery for verification and reset emails. Leave `SMTP_HOST` empty to skip delivery. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in (OIDC). The button shows only when both are set. |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Facebook sign-in. The button shows only when both are set. |
| `OAUTH_REDIRECT_BASE` | Public origin providers redirect back to (defaults to `APP_URL`), e.g. `https://devops.elevatesofts.com`. |

## Install, database and run

```bash
npm install
npm run prisma:generate        # prisma generate
npm run prisma:migrate         # prisma migrate deploy && prisma generate
npm run prisma:migrate:dev     # prisma migrate dev --name init (development)
npm run prisma:seed            # create the admin account (tsx prisma/seed.ts)

npm run dev                    # development with watch: tsx watch src/index.ts
npm run build                  # tsc -> dist/
npm run start                  # production: node dist/index.js
```

Production start used on the Windows host (after `npm run build`):

```bat
set NODE_ENV=production
node dist\index.js
```

Tests: `npm test` (unit), `npm run test:e2e`, `npm run test:db`.

## Sign-in: Google, Facebook and email magic code

All three buttons sit on `/login` and `/register`. `GET /auth/providers` returns `{ google, facebook, email }` and the UI hides a button whose provider is not configured (`email` needs SMTP).

| Route | What it does |
| --- | --- |
| `GET /auth/providers` | Which sign-in options are configured (public). |
| `GET /auth/oauth/:provider/start?next=&intent=` | `google` or `facebook`. Stores state, nonce and the PKCE verifier in Redis (10 min, one use), sets a short HttpOnly state cookie and 302s to the provider. |
| `GET /auth/oauth/:provider/callback` | Server-side code exchange. Google: auth code + PKCE, ID token checked for `iss`, `aud`, `exp` and `nonce`. Facebook: code exchange + Graph `/me` with `appsecret_proof`. Links by provider id, else by **verified** email, else creates the user. Then 302 to `/auth/callback#code=<one-time handoff>`. |
| `POST /auth/oauth/exchange` | `{ code }` (one use, 2 min) returns the normal session (`token`, `refreshToken`, `user`). |
| `POST /auth/magic/request` | `{ email, intent: "login" \| "signup", name? }`. Emails a 6-digit code: valid 10 min, stored only as an HMAC, 5 tries. 3 codes per email per 15 min and 10 requests per IP per 15 min. The reply is the same whether or not the email has an account (an unknown email on the login flow gets a "no account yet" email instead of a code). |
| `POST /auth/magic/verify` | `{ email, code }` returns the normal session. On the sign-up flow a new account is created (verified, with a random password; "Forgot password" can set a real one). |

Redirect URIs to register with the providers (`OAUTH_REDIRECT_BASE` + `/rb-api/auth/oauth/<provider>/callback`):

- Google (OAuth client "Web application"): `https://devops.elevatesofts.com/rb-api/auth/oauth/google/callback`, authorized JavaScript origin `https://devops.elevatesofts.com`.
- Facebook (Facebook Login, "Valid OAuth Redirect URIs"): `https://devops.elevatesofts.com/rb-api/auth/oauth/facebook/callback`.

Security notes: identities are stored in `OAuthAccount (provider, providerUserId, userId)` (migration `20261124140000_oauth_account`). When a verified email (SSO or magic code) claims an account that was never verified, that account's password is replaced with a random one and its sessions are ended, so a stranger who pre-registered the address cannot keep access. Logout (`POST /auth/logout`) revokes the refresh token and the access token server-side.

## Frontend integration

The frontend does not call this API directly from the browser. Next.js (port 3000) forwards `/rb-api/*` to this service on port 4000. Set the frontend's `API_INTERNAL_URL` if the API is not at `http://127.0.0.1:4000`.

## Folder structure

```
backend/
├── prisma/
│   ├── schema.prisma   models: User, Resume, CoverLetter, Template, Job, ...
│   ├── migrations/
│   └── seed.ts
├── scripts/
├── src/
│   ├── ai/  ats/  config/  lib/  routes/  scripts/  shared/  e2e/
│   ├── prisma.ts
│   └── index.ts        Fastify entry point
├── Dockerfile
└── package.json
```
## Contact form

Public endpoint behind the frontend `/contact` page. Sends one email to `ADMIN_EMAIL` through the existing SMTP mailer (`src/lib/mailer.ts`).

| Method | Path | Body | Answers |
|---|---|---|---|
| `POST` | `/contact` | JSON `{ name, email, message, website }` | **202** `{ ok: true }` · **400** `{ field, error }` · **429** rate limited · **503** SMTP not configured · **502** send failed |

- **Validation:** name 2–100 chars, a valid email, message 10–5000 chars. Control characters are stripped and CR/LF never reach the subject or header-bound fields; the HTML copy is escaped.
- **Rate limit:** 5 per hour per client IP (`CONTACT_LIMIT_PER_HOUR`, in-memory). The IP comes from `X-Real-IP` only when the socket peer is loopback (nginx overwrites that header), so it cannot be spoofed from outside.
- **Honeypot:** if the hidden `website` field is filled, the API answers 202 and sends nothing.
- **Code / tests:** `src/routes/contact.ts`, `src/routes/contact.test.ts` (part of `npm test`).

## PDF tools (limits and usage)

All **24 PDF tools are live**. 19 run in the user's browser (the API never receives those files; it only enforces the **Free / Pro** limits and counts tasks). 5 run on this server: **Repair, Protect, Unlock** (qpdf) and **Word to PDF, Excel to PDF** (LibreOffice headless).

| Method | Path | Auth | What |
|---|---|---|---|
| GET | `/pdf-tools/limits` | user | Plan (`free`/`pro`/`admin`) and per tool: `live`, `enabled`, `maxMb`, `maxFiles`, `perHour`, `usedThisHour`, plus the Pro limits |
| POST | `/pdf-tools/usage` | user | Browser tools: `{ tool, files: [{ size }] }` → checks the limits and records a `PdfToolEvent`. Blocked: `403`/`429` `{ code: "PDF_LIMIT", reason: files\|file_size\|hourly, limit, plan, upgrade, retryAfter }`; switched off → `403 PDF_TOOL_UNAVAILABLE`; server tools → `400 PDF_SERVER_TOOL`. 60 requests/min per user |
| POST | `/pdf-tools/run/:tool` | user | Server tools. Multipart: `file` (one file) + fields (`password`, `allowPrint`/`allowCopy`/`allowEdit` = `1`/`0` for protect; `password` for unlock). Checks the plan **on the upload itself** (size read from the stream, hourly count), records the task, processes it and returns `application/pdf` (`Content-Disposition` with a UTF-8 name, `X-Pdf-Remaining`, `X-Pdf-Note: not-locked` when Unlock got a PDF without a password). Errors: `PDF_LIMIT` as above, `415 UNSUPPORTED_FORMAT` (extension or magic bytes do not match), `422 NOT_PDF / ENCRYPTED / REPAIR_FAILED / CONVERT_FAILED / CONVERT_TIMEOUT`, `400 WRONG_PASSWORD / BAD_PASSWORD`, `503 PDF_BUSY` (queue full) / `PDF_TOOL_UNAVAILABLE` (binary missing). A failed task does **not** count toward the hourly limit. 20 requests/min per user |
| GET / PUT | `/admin/settings/pdf-tools` | admin (`canSystem` to write) | Read / save the per-tool limits (zod-validated, audited); GET also returns tasks per tool in the last 24 h |

- Catalog and defaults: `src/shared/pdfTools.ts` (24 tools, `live`, `kind: browser|server`, `checkPdfTask`). Settings live in `AppSetting` key `pdfTools` (30 s cache, `src/lib/pdfToolSettings.ts`).
- Defaults: browser tools Free 25 MB · 10 tasks/hour, Pro 100 MB · 200/hour; server tools Free 10 MB · 3/hour, Pro 50 MB · 30/hour. Files per task: Merge 10/50, JPG to PDF and Scan 20/100, Compare 2, other multi-file tools 5/20. `perHour: 0` = unlimited. Admins are never limited (server tools: 100 MB, nginx allows 110 MB).
- Migration `20261130160000_pdf_tools` adds the `PdfToolEvent` table only (additive). Run `npx prisma migrate deploy` after pulling.
- **Pro-only features** (BUG-1601): `settings.features.editTextProOnly` (default `false` = Free can use **Edit Text**). `GET /pdf-tools/limits` returns `features.editText { proOnly, allowed }`; the browser sends `feature: "edit-text"` in `POST /pdf-tools/usage` when it saves text edits, and a Free user gets `403 PDF_LIMIT reason: pro_feature` when the switch is on. The admin PUT accepts `features: { editTextProOnly }` (audited).

### Dependency security (QA run 14, BUG-1502)

`npm audit --omit=dev` = 0 vulnerabilities: `@fastify/jwt` 10.2.9 (fast-jwt 6.3.4+; the API signs and accepts **HS256 only**), `fastify` 5.12.8, `zod` 4.6.7, `puppeteer` 25.19.0 (uses the system Chrome via `PUPPETEER_EXECUTABLE_PATH` / `CHROME_PATH`; install with `PUPPETEER_SKIP_DOWNLOAD=true`). `prisma` stays on 6.19.3: its advisory is in the CLI config loader (`effect`, `deepmerge-ts`), fixed through `overrides` instead of the Prisma 7 major. After pulling run `PUPPETEER_SKIP_DOWNLOAD=true npm ci && npx prisma generate && npm run build`.

### Server tools: packages and sandbox (`src/lib/pdfServer.ts`)

- **Packages (host):** `sudo apt-get install -y --no-install-recommends qpdf libreoffice-core libreoffice-writer libreoffice-calc fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea`. The Docker image installs the same list.
- **Job folders:** `/var/lib/rb-pdf/j<time>-<random>` (`PDF_WORK_DIR`; falls back to `$TMPDIR/rb-pdf`), mode 0700, deleted in a `finally` right after the reply. Upload limits are applied while streaming. **Sweeper (BUG-1625):** at startup and every 5 minutes, job folders older than 10 minutes are removed (falls back to the wrapper's `--remove` when LibreOffice left files owned by `rbconv`).
- **Hourly limit race (BUG-1622 / 1629):** the usage check and the record happen in one transaction under a per-user/tool Postgres advisory lock (`reserveTask`), so parallel requests cannot pass the limit. Server tools reserve before the upload and release the slot if the job fails.
- **Queue wait / timeouts (BUG-1621):** office jobs wait at most 25 s for a slot (`PDF_OFFICE_MAX_WAIT_MS`, qpdf 60 s), then `503 PDF_BUSY`; the wrapper stops LibreOffice after 120 s (hard kill at 130 s); nginx gives `/rb-api/pdf-tools/run/` 180 s and streams uploads (`proxy_request_buffering off`).
- **nginx (`deploy/nginx/resume-builder.conf`):** `/tools/...` app pages are never cached by nginx; only files with a static extension under `/fonts /templates /landing /tools /auth` get 30 days (BUG-1620). Versioned `/hb/<version>/` and `/pdfjs/pdf.worker.<version>.min.mjs` get a year, immutable (BUG-1710). `deploy/nginx/rb-hide-headers.conf` (installed to `/etc/nginx/snippets/`) hides the app's own copies of the security headers in static locations so they are not sent twice (BUG-1633).
- **Batch tools (BUG-1685):** Rotate, Add page numbers and Add watermark are `multi` (`BATCH_TOOLS` in `src/shared/pdfTools.ts`): default Free 1 file, Pro 10 per task. Saved admin settings keep their values; raise "Files" for Pro in Admin → PDF Tools limits if they still say 1.
- **qpdf** runs as the API user with a 60 s kill timer (`PDF_QPDF_TIMEOUT_MS`), at most 2 at a time. Passwords are passed through 0600 files (`@argfile`, `--password-file`) and removed at once, so they never show in `ps` or logs. Protect uses AES-256 with a random owner password.
- **LibreOffice** runs **one conversion at a time** (FIFO queue, `PDF_SERVER_MAX_QUEUE` = 6 waiting, then `503 PDF_BUSY`) through `deploy/host/rb-office-convert`, which runs `soffice --headless --convert-to pdf` in a transient systemd unit as the system user **`rbconv`**: `PrivateNetwork=yes` (no network), `MemoryMax=700M`, `MemorySwapMax=512M`, `CPUQuota=150%`, `TasksMax=64`, `RuntimeMaxSec=120`, `ProtectSystem=strict`, `PrivateTmp`, `PrivateDevices`, `NoNewPrivileges`; only the job folder is writable. **No host files (BUG-1623):** `/etc` is an empty tmpfs with only LibreOffice / fonts / linker files bound read-only, `/home` `/root` `/var` `/srv` `/opt` `/mnt` `/media` `/snap` `/boot` `/run` are empty, `/proc` shows only its own processes (`ProtectProc=invisible`), `RestrictAddressFamilies=AF_UNIX`, `RestrictNamespaces`, `LockPersonality`; the LibreOffice profile is written fresh per job with links, fields and macros disabled (Writer `Link`=never, `Field` update off, Calc external links never, macro security "very high"). `rb-office-convert --remove <job dir>` deletes a job folder (path-checked) when the API cannot. Its memory is outside the API's own cgroup, so it never pushes the API to its `MemoryMax`. File types are checked by extension **and** magic bytes (ZIP / OLE / RTF / text).
- **Host setup (once):**

```bash
sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin rbconv
sudo install -d -o ubuntu -g ubuntu -m 0711 /var/lib/rb-pdf
sudo install -o root -g root -m 0755 deploy/host/rb-office-convert /usr/local/bin/rb-office-convert
echo "ubuntu ALL=(root) NOPASSWD: /usr/local/bin/rb-office-convert" | sudo tee /etc/sudoers.d/rb-office-convert
sudo chmod 0440 /etc/sudoers.d/rb-office-convert && sudo visudo -cf /etc/sudoers.d/rb-office-convert
echo "vm.swappiness=10" | sudo tee /etc/sysctl.d/99-rb-swap.conf && sudo sysctl -p /etc/sysctl.d/99-rb-swap.conf   # with the 4 GB /swapfile
```

- **Docker / local dev:** set `PDF_OFFICE_WRAPPER=` (empty) to call `soffice` directly (the container, non-root, is the sandbox; give it a memory limit). `PDF_QPDF_BIN`, `PDF_SOFFICE_BIN`, `PDF_OFFICE_TIMEOUT_MS` override the defaults. If a binary is missing the tool answers `503 PDF_TOOL_UNAVAILABLE` instead of failing.

### Digital signatures (BUG-1665)

- `POST /pdf-tools/sign/digital` (multipart `file`, optional `reason`; Sign tool's size limit; 10 requests / min) returns the PDF signed with **PAdES** (`ETSI.CAdES.detached`, SHA-256) using the user's own **self-signed** certificate. It does not count another task (the Sign task already did). `GET /pdf-tools/sign/certificate` returns only the public certificate (PEM, subject, SHA-256 fingerprint).
- **Keys:** one RSA-2048 key + certificate per user (CN = the user's name, O = "ResumeBuilder self-signed", OU = "Not issued by a certificate authority", 3 years), made on first use (`src/lib/pdfSign.ts`). They live **outside the repo** in `PDF_SIGN_DIR` (default `/var/lib/rb-sign`): folder `0700`, files `<user id>.key.pem` / `.cert.pem` `0600`, written atomically. Keys are owner-scoped (only that user's requests use them), never logged, returned or committed (`.gitignore` has `*.key.pem`, `*.p12`, `rb-sign/`). The PKCS#12 used for signing exists only in memory with a random passphrase. Signed files are not stored.
- **Host setup (once):** `sudo install -d -o ubuntu -g ubuntu -m 0700 /var/lib/rb-sign` (if the service unit has `ProtectSystem=strict`, add it to `ReadWritePaths=`). Back the folder up with the database if users should keep their certificates; losing it only means new certificates are made.
- Readers show the signature as **valid** (the file was not changed) and the signer as **not trusted** (self-signed). It is not a qualified electronic signature.

### Other Batch 2 changes

- **Failed browser tasks (BUG-1646):** the usage POST returns `taskId`; `POST /pdf-tools/usage/:id/failed` marks the user's own event (≤ 10 min old) as `<tool>:failed`, at most 5 per hour; failed events do not count towards the hourly limit.
- **Protect (BUG-1681 / 1627):** `allowComments`, `allowForms`, `allowAssemble` (qpdf `--annotate` / `--form` / `--assemble`, other edits `--modify-other`), optional owner password (≥ 4 characters, different from the open password); passwords over 128 characters are refused (`400 BAD_PASSWORD`).
- **`%PDF-` at the start (BUG-1628):** server tools need the header at offset 0 (BOM / whitespace allowed); Repair still accepts it within the first 1 KB.
- **qpdf limits (BUG-1624):** qpdf runs under `prlimit` (no root): address space `PDF_QPDF_MEM_MB` (768), any file it writes `PDF_SERVER_OUT_MAX_MB` (200), CPU seconds = the timeout, 64 open files, no core dumps. Hitting a limit gives `422 PDF_TOO_COMPLEX` and the partial output is deleted. Every result is size-checked and **streamed** (not read into memory). `PDF_PRLIMIT_BIN=` (empty) turns the limits off for local development.
- **Rate limits per route:** the per-minute request limits are counted separately for usage (60), refunds (60), digital signing (10), certificate (60) and server runs (20), so busy tasks never block a refund or a signature.
- **Catalog:** 24 tools. Admin → website pages now lists the tool pages from the catalog (`src/lib/sitePages.ts`; the old hand-written list still had removed tools).
- **nginx upload buffering (BUG-1626):** the server-wide `client_max_body_size` is 2 MB (the API's JSON limit is 1 MiB). Only the upload locations (`/rb-api/audio/` 110 MB, `/rb-api/pdf-tools/run/` and `/rb-api/pdf-tools/sign/` 101 MB, `/rb-api/admin/` 80 MB) accept large bodies, and they stream them to the API (`proxy_request_buffering off`), so an unauthenticated upload gets the API's 401 without nginx storing it first. On an existing host apply the same change by hand (back up the site file, `nginx -t`, reload).
- **Validation messages (BUG-1630):** `src/lib/zodMessages.ts` sets a global zod error map, so default messages stay short ("Required", "Must be at least 8 characters", "Enter a valid email"); custom messages are unchanged and values are never echoed (`src/lib/zodMessages.test.ts`).

## Fix batch R19 (QA run 20)

- **Switched-off tools (BUG-1517):** `GET /pdf-tools/status` (no sign-in) returns `{ tools: { <id>: { live, enabled } } }` for the public pages. `POST /pdf-tools/usage` and `POST /pdf-tools/run/:tool` already refuse a switched-off tool (403 `PDF_TOOL_UNAVAILABLE`, also for admins).
- **No cached settings (BUG-1754):** every `/pdf-tools/*` and `/admin/settings/pdf-tools` answer is `Cache-Control: no-store` (unless the route sets its own); a save clears the server cache and returns the saved state.
- **Pro files per task (BUG-1753, owner):** `PRO_MAX_FILES = 20` in `src/shared/pdfTools.ts`. Pro defaults are 20 for every multi-file tool (Compare 2); a stored Pro value above 20 (e.g. an old Merge 50) is read as 20; `PUT /admin/settings/pdf-tools` refuses more than 20 with "<tool>: Pro files per task can be at most 20." Free limits are unchanged.
- **Slow large uploads (BUG-1752):** measured on 2026-12-01: qpdf repair of a 40 MB file takes 1.3 s on EC2 (0.9 s locally) and the whole request 1.1 s locally; over the public URL a 12 MB upload took 4 s with HTTP/1.1 but 99 s with HTTP/2. Cause: with `proxy_request_buffering off`, nginx's HTTP/2 upload window per request is `client_body_buffer_size` (16k default). Proposed fix (NOT in this repo or on the server; needs the owner's OK): `client_body_buffer_size 1m` in the four unbuffered upload locations (audio, pdf-tools/run, pdf-tools/sign, admin). R19 itself only adds upload / download progress with an ETA in the app.

## Fix batch R18 (QA run 18)

- **BUG-1733:** Protect passwords are limited to 127 UTF-8 bytes (`pdfPasswordTooLong`, AES-256 R6); longer ones get 400 `BAD_PASSWORD`.
- **BUG-1734:** `/pdf-tools/sign/digital` refuses a PDF that already has a digital signature (409 `ALREADY_SIGNED`): pdf-lib rewrites the file, which would break the earlier signature.
- **BUG-1735:** every digital signature is counted as a `sign:digital` task with the Sign tool's hourly limit (429 `PDF_LIMIT`), reserved before the upload; a failed signature gives the slot back.
- **BUG-1736:** the account's signing key and certificate are deleted when the account is deleted (self-delete and admin delete), and a sweep at startup and every 24 h removes keys of accounts that no longer exist or are deleted (keys are made again on demand).

## Fix batch R17 (QA run 17)

- **Version endpoint:** `GET /version` (nginx: `/rb-api/version`, public, `no-store`) returns `{ be: { sha, builtAt, dirty, startedAt }, fe: { sha, builtAt } | null }`. `npm run build` writes `dist/version.json` (`scripts/write-version.mjs`, git SHA or `GIT_SHA`); the frontend part is read from the frontend's `/version.json` on the same host (`FRONTEND_VERSION_URL`, default `http://127.0.0.1:$FRONTEND_PORT/version.json`, cached 30 s). Only SHAs and times are returned. For the frontend image set `FE_GIT_SHA=$(git -C <frontend> rev-parse HEAD)` when running compose.
- **nginx 404 caching (BUG-1720):** the long `Cache-Control` of the static locations is chosen by `map $status` (`$rb_cc_static` / `$rb_cc_immutable`): only 200 / 204 / 206 / 304 are cached, errors get `no-store`. Existing hosts: run the same change by hand (back up, `nginx -t`, reload).

## Users & Activity, cookie consent, PDF & template control (admin)

**Migration:** `prisma/migrations/20261124020000_activity_consent_pdf_control` adds the `LoginEvent`
columns (region, countryCode, browser, os, device, enrichedAt) and the tables `ConsentLog`, `PageView`,
`TemplateSetting`, `ExportEvent`, `AppSetting` and `AdminAuditLog`. Apply with `npx prisma migrate deploy`.

**Client IP:** Fastify runs with `trustProxy` = `TRUST_PROXY` (default `127.0.0.1,::1`), so `request.ip`
is the address the host nginx writes into `X-Forwarded-For` (nginx overwrites that header; client values
are never trusted). This also gives the login rate limiter the real client IP.

**Offline geolocation:** free DB-IP *IP to City Lite* database (CC BY 4.0, no key), read with the
`maxmind` package. No external call is made per request.

```bash
npm run geoip:update            # local dev: downloads data/geoip/dbip-city-lite.mmdb (~120 MB, git-ignored)

# server (stack layout): the target is GEOIP_DIR from <base>/stack/layout.env (live: ~/cvotter-prod/data/geoip),
# the dir the api containers bind-mount read-only at /app/data/geoip. RB_LAYOUT=/path/layout.env overrides it.
~/cvotter-prod/backend/scripts/update-geoip.sh --print-target   # where it would write
~/cvotter-prod/backend/scripts/update-geoip.sh --dry-run        # show target + URLs, download nothing
~/cvotter-prod/backend/scripts/update-geoip.sh                  # download, validate, atomic swap (old file kept as .prev)

# OPTIONAL monthly refresh. Nothing is scheduled by default; print the line and add it yourself with crontab -e:
~/cvotter-prod/backend/scripts/update-geoip.sh --print-cron
#   15 4 3 * * RB_LAYOUT=/home/ubuntu/cvotter-prod/stack/layout.env timeout 900 bash /home/ubuntu/cvotter-prod/backend/scripts/update-geoip.sh >>/home/ubuntu/cvotter-prod/data/geoip/update-geoip.log 2>&1
```

The script downloads to a temp file in the target dir, checks it (size, MaxMind metadata, City database type) and only
then renames it over the old file, so a failed or bad download never touches the current database. No restart is needed:
the api reads the whole file into memory on the first lookup and drops it after `GEOIP_IDLE_MS` without lookups, so the
next lookup after that uses the new file (restarting api A/B picks it up at once). Target order: FILE argument, then
layout.env GEOIP_DIR, then `GEOIP_DB_PATH`, then `data/geoip/` in the repo.

| Env | Default | Meaning |
| --- | --- | --- |
| `GEOIP_DB_PATH` | `data/geoip/dbip-city-lite.mmdb` | database file |
| `GEOIP_IDLE_MS` | `600000` | the DB (~130 MB RAM) is loaded on first lookup and released after this idle time |
| `TRUST_PROXY` | `127.0.0.1,::1` | proxies whose `X-Forwarded-For` is trusted |

Login events are written by the auth routes with ip + user-agent; `src/lib/activity.ts` fills in
city / region / country and browser / OS / device (`src/lib/userAgent.ts`, no dependency) in batches
when an admin opens the activity view, so every login path that creates a `LoginEvent` is covered.

**Admin API** (all behind `adminGuard`):

| Route | |
| --- | --- |
| `GET /admin/activity` | logins; `search`, `from`, `to` (YYYY-MM-DD), `country`, `device`, `take`, `skip` |
| `GET /admin/activity/facets` | countries / devices for the filters |
| `GET /admin/activity/export.csv` | same filters, CSV (formula-injection safe) |
| `GET /admin/activity/users/:id` | user, login history, consented page views |
| `GET /admin/analytics/summary` | consented page views, top pages, consent choices |
| `GET /admin/builtin-templates` | the 12 built-in templates + settings + resume / export counts |
| `PATCH /admin/builtin-templates/:id` | name, category, description, isActive, featured |
| `PUT /admin/builtin-templates/order` | `{ ids: [...] }` gallery order |
| `GET /admin/resumes`, `GET/DELETE /admin/resumes/:id` | user resumes; search, template, status, dates |
| `GET /admin/resumes/:id/pdf[?inline=1]` | view / download any resume as PDF |
| `GET /admin/exports` | recent exports |
| `GET/PUT /admin/settings/export` | default page size, extra margin, free watermark, monthly PDF caps |
| `GET /admin/audit` | admin audit log (every admin write, view and download above) |

**Public:** `POST /consent` (anonymous id, version, choices; audit trail), `POST /analytics/pageview`
(stored only when the visitor's own `rb_consent` cookie allows analytics; path only, no query string,
no IP), `GET /template-settings` (landing gallery), `GET /export-settings`.

**Export settings** apply to `GET/POST /export/:id`: the admin default page size is used only for
resumes without one; the watermark is added for non-admin accounts when enabled; the monthly PDF cap
(0 = unlimited) answers `429 EXPORT_LIMIT`; every successful export is recorded in `ExportEvent`.

**Privacy note:** login IP, approximate location and device are personal data. The privacy policy has
to say they are collected for security and account monitoring, how long they are kept, and that DB-IP
is used offline (attribution is shown in the admin page). Page views are stored only with analytics
consent and Google Analytics loads only after that consent.

## Admin Dashboard v2 (overview, health, billing, team)

All routes sit under `/admin` behind `adminGuard` (session + admin access + per-route permission).

| Endpoint | Permission | What it returns |
|---|---|---|
| `GET /admin/overview?range=today\|7d\|30d\|90d` | Read | KPIs (Total / New / Active users, pages, leads, Free vs Pro, resumes, PDF exports, error rate), daily trend, 24-hour peak hours (PKT), devices, geography, top pages, latest leads |
| `GET /admin/health` | System | Backend uptime, Postgres + Redis latency, disk %, RAM, SMTP login check (cached 10 min) |
| `GET /admin/users?search=&plan=&status=` | Read | Users with location, plan, status, last active |
| `PATCH /admin/users/:id/status` · `/plan` | Write | Suspend / activate (signs the user out) · Free / Pro |
| `DELETE /admin/users/:id[?permanent=true]` | Delete | Soft delete (status `DELETED`) or permanent removal |
| `GET /admin/leads` · `/admin/pages` · `/admin/consents` | Read / System | Contact messages + sign-ups · page views per page · cookie choices |
| `GET /admin/billing` · `/admin/billing/invoices/:id/pdf` | Billing | Revenue, available balance, pending payout, Pro subs, invoices · invoice PDF |
| `GET/POST/PATCH/DELETE /admin/team…` | System (read) · Super Admin (write) | Manage Team members and their Read / Write / Delete / Billing / System permissions |
| `GET /admin/settings` · `PATCH /admin/settings` | Read · System | Admin Settings (below) + read-only integration status; every change is written to the audit log |
| `GET /site/status` (public) | — | Brand name, sign-ups open, maintenance banner (no secrets) |

- **Roles:** `SUPER_ADMIN` (all), `OPERATIONS` (read, write, delete, system), `SUPPORT` (read, write), `ANALYST` (read), `CUSTOM` (pick per member). The owner account (`role = admin`) is always Super Admin and cannot be changed or removed.
- **Team sign-in:** a member signs in at `/admin/login` with the invited email (they need a normal account first). An `INVITED` row turns `ACTIVE` on first use.
- **Suspended / deleted users** cannot sign in, refresh, or call the API (checked in `authenticate`).
- **Error rate** comes from `RequestStat` (API responses counted per hour, flushed every minute).
- **Leads** are stored in `ContactMessage` for every accepted contact-form message (the email is still sent).
- **Invoices** stay empty until a payment provider (Paddle / Safepay) writes them; the dashboard shows real zeros, never sample revenue.
- **Audio jobs (legacy):** the Noise Remover feature was removed. The `AudioJob` table and its rows are kept untouched in the database (no code reads them any more); a permanent user delete still clears the email from that user's rows.
- **Settings** (AppSetting key `admin`): site name, support email, Free limits (max resumes, PDF limits), allow new sign-ups, maintenance mode + message. The Free PDF export limit and the Free watermark are the same live values as PDF & Templates → export settings (key `export`), so there is one source of truth.
  - *Allow new sign-ups* off: email register, Google / Facebook and magic-code sign-ups get "New sign-ups are paused"; existing accounts still sign in.
  - *Maintenance mode* on: a banner with the message shows at the top of the public site (the admin console is not affected; the site keeps working).
  - Integrations (SMTP, Google, Facebook, Google Analytics) show "Configured" / "Not configured" from the server env only.
- Migrations: `20261127120000_admin_dashboard_v2`, `20261127150000_audio_jobs` (both additive only).

## Fix batch R20 (QA run 22)
- **1770**: `POST /pdf-tools/sign/digital` refuses a switched-off Sign for admins too (403 `PDF_TOOL_UNAVAILABLE`, same rule and code as `/usage` and `/run/:tool`).
