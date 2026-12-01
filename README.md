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

## Audio tool (Noise Remover)

Cleans background noise from any audio or video file. Used by `/tools/audio-noise-remover`. The old `/tools/ai-voice-cleaner` page and the **Voice clean** mode (voice EQ + loudness) were retired: the page redirects here, and an upload with `mode=voice` is processed as plain **Remove noise** (`parseMode()` in `media.ts`), so old clients keep working.

### Features

- **Remove noise:** AI denoise only. The voice stays untouched.
- **Keep all voices** (`mode=conversation`): for meetings, interviews and rooms with several talkers. Gentle cap of **8–12 dB** (11.2 dB at 80%), no gating and 10% of the original mixed back in, so quiet or far-away voices are never removed.
- **Strength:** 0–100% (default 80). An empty or blank `strength` field counts as missing and uses the default 80.
- **Any input format** ffmpeg can read: MP3, WAV, M4A, AAC, OGG, OPUS, FLAC, WEBM, WMA, AIFF, AMR, AC3, CAF and more. For video (MP4, MOV, MKV, AVI) the audio track is extracted.
- **Output:** same as input, MP3, WAV or FLAC. If the input format can't be written, the file is saved as MP3 and the result says so.
- **Before/After previews:** small **mono MP3, 48 kbps** (never more than the source bitrate; 32/24/16 kbps for smaller sources), streamed from short-lived signed links, plus waveform peaks for the player.
- **Same as input** keeps the input codec **and bitrate** (e.g. AAC 48 kbps in → AAC 48 kbps out; MP3/AC-3 snap to the nearest legal rate).

### How strong is "strength"? (BUG-1340 / BUG-1343)

Strength sets the most DeepFilterNet may take off (`atten_lim_db`). It never gates speech to silence: a voice can lose at most this many dB.

| Strength | Remove noise | Keep all voices |
|---|---|---|
| 0% | 6 dB (+15% original mixed back) | 8 dB (+10% original) |
| 20% | 8.4 dB (+9% original) | 8.8 dB |
| 50% | 12 dB | 10 dB |
| 80% (default) | **15 dB** | 11.2 dB |
| 100% | 18 dB | 12 dB |

- The mapping is piecewise linear and strictly increasing (unit test in `round25.test.ts`). The old mapping let 80% take up to ~81 dB, which wiped quiet far-away talkers (QA: 52–57 dB down).
- The RNNoise and afftdn fallbacks get the same cap (`mix = 1 − 10^(−limit/20)`, `nr = limit`).
- **Stereo:** when left and right really differ (side/mid energy above −40 dB), each channel is cleaned on its own and the output stays stereo. Otherwise one mono pass is used.
- The result has `maxReductionDb` (the cap used) and `channels`.

**Far-field regression fixture:** `audio-worker/testdata/farfield.ogg` (+ `farfield.json` segment list) mixes a near talker at −20 dBFS with two band-limited, reverberant far talkers at −36 and −40 dBFS over room noise. `audio-worker/test_farfield.py` runs the real DFN3 model on it and asserts no speech segment ends more than 18 dB down at the default (10 dB for Keep all voices), and that background reduction grows with strength. Rebuild the fixture with `testdata/make_farfield.py`.

| Max speech-segment drop | Old 80% | New 80% | 50% | 20% | Keep all voices 80% |
|---|---|---|---|---|---|
| far-field fixture | 30.1 dB | 14.6 dB | 11.8 dB | 7.1 dB | 9.0 dB |
| QA recording, 110–120 s (quiet far talker) | 56.8 dB median | 15.0 dB | 12.0 dB | 7.2 dB | 9.2 dB |
| QA recording, 297–307 s | 52.0 dB median | 15.0 dB | 12.0 dB | 7.2 dB | 9.2 dB |

Background noise at 80% is still lowered by ~15 dB (it was ~39 dB with the old mapping).

### "Background noise" numbers (BUG-1344)

`noiseFloorBeforeDb` / `noiseFloorAfterDb` are the real background level: the input is read once at 8 kHz mono in 50 ms windows; the quietest 20% of non-silent windows (≈ the 10th percentile, i.e. the gaps between words) give the "before" level, and the same windows in the output give "after". Digital silence is skipped, so a gated output can no longer show a fake −90 dB.

### CPU

- One DeepFilterNet worker process for the whole server, one job at a time (jobs queue). The UI and the API run exactly the same pipeline.
- Per job: decode → denoise → encode → 2 previews → one 8 kHz PCM read per file (peaks + background level) → one `ebur128` pass on the result. The old extra `astats` passes and 800 Hz peak passes are gone.

### Engine

| Order | Engine | Notes |
|---|---|---|
| 1 | **DeepFilterNet3** | Long-lived Python worker (`audio-worker/worker.py`). The model loads once. Device comes from `AUDIO_DEVICE` (default **cpu**, about 16× realtime on the i9). Long files are processed in chunks (see below). |
| 2 | **RNNoise** (ffmpeg `arnndn`) | Used automatically when the worker is down or fails. Model: `audio-worker/models/sh.rnnn`. |
| 3 | **afftdn** (ffmpeg) | Last resort when the RNNoise model is missing. |

The job result reports which engine was used.

### Long files (chunked processing)

- The worker reads and writes the file in **60 s chunks** with SoundFile, so memory stays flat (a 19-minute file peaks at ~90 MB RSS in the API).
- Each chunk gets 1 s of pre-roll context, and neighbouring chunks overlap by **0.5 s** with an equal-gain raised-cosine crossfade, so there are no clicks at the seams. A very short last chunk (< 5 s) is merged into the previous one.
- After each chunk the worker prints `{"type":"progress","done":n,"total":N}`. `GET /audio/jobs/:id` returns real progress and `chunks: { done, total }`; the frontend shows "Part 3 of 19 · about 40 s left".
- The ffmpeg fallback engines report real % from `-progress pipe:1`.
- Local smoke (i9, CPU): a 19-minute MP3 took **72 s** end to end; a 21-minute file is rejected with "This recording is 21:00 long. The limit is 20 minutes."
- Code: `audio-worker/chunking.py` (plan, fades, stitcher; mono or multi-channel). Tests: `npm run test:worker` (Python unittest: 13 chunking/stereo/dry-mix tests + 5 far-field tests on the real model, ~40 s).

### Device: CPU (default) or GPU

`AUDIO_DEVICE` = `cpu` (default) / `cuda` / `auto`. CUDA is used only when it is requested **and** `torch.cuda.is_available()` is true; otherwise the worker logs `[audio-worker] WARNING: ... falling back to CPU` and runs on CPU. The current host runs on CPU.

To move to a GPU later:

1. Use a GPU machine, e.g. an AWS EC2 **g4dn.xlarge** (NVIDIA T4) with the NVIDIA driver installed (`nvidia-smi` works).
2. Install the CUDA build of torch in the worker venv:
   ```powershell
   cd resume-builder-backend\audio-worker
   uv pip install --python .venv\Scripts\python.exe torch==2.1.2 torchaudio==2.1.2 --index-url https://download.pytorch.org/whl/cu121
   .venv\Scripts\python.exe -c "import torch; print(torch.cuda.is_available())"   # must print True
   ```
   (Linux: `.venv/bin/python` and the same `pip install` line.)
3. Set `AUDIO_DEVICE=cuda` in `.env`.
4. Restart the backend (`logs\deploy.ps1 -Backend`). `GET /audio/capabilities` shows the device in use.

### Job state in Redis

- **One active job per user, no separate lock key.** "Active" is always worked out from the job's own state (queued or processing), so every terminal state — done, failed, canceled, or a crash (always ends as failed) — frees the slot at once. Stale jobs (see *Max job time* below) are released automatically; on start-up nothing restored can hold a slot unless it is really back in the queue.

- Each job is saved in Redis under `audio:job:v1:<id>` with a **1 hour TTL** (refreshed on every update; progress writes are throttled to 1 per second). Without Redis (`REDIS_ENABLED` off) an in-memory store is used.
- After a backend restart: finished jobs whose files still exist keep working (status, previews, download); queued jobs whose upload is still on disk are resumed; jobs that were **running** are marked failed with *"The server restarted while your file was being cleaned. Please upload it again to retry."* (`SERVER_RESTARTED`) and their files are deleted.
- Only folders inside `AUDIO_TMP_DIR` are trusted when restoring.

### Endpoints

All routes need sign-in, except the signed preview links below. A job belongs to its owner; anyone else gets **404**.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/audio/capabilities` | Engine status, limits, output encoders |
| `POST` | `/audio/denoise` | Multipart: `mode` (`noise`/`conversation`; anything else, including the retired `voice`, is treated as `noise`), `strength` (whole number 0–100, default 80; anything else is **400** `BAD_STRENGTH`), `output` (`same`/`mp3`/`wav`/`flac`), `file`. Returns **202** `{ jobId }` |
| `GET` | `/audio/jobs/active` | The caller's queued / processing job (`{ job }` or `{ job: null }`), so any tab can resume tracking or cancel it |
| `GET` | `/audio/jobs/:id` | Status, progress, step, input info, result or error. When done: `previews: { original, clean, expiresAt, ttlSeconds }` (signed links) |
| `GET` | `/audio/p/:id/:which/:exp/:sig` | **Signed preview link** (no Bearer needed, so `<audio src>` can stream it). HMAC-SHA256 over job id + track + user id + expiry, valid **5 minutes**. `Range` → **206**, `Content-Length`, `ETag` (**304** on `If-None-Match`), `Cache-Control: private, max-age=300`. Bad or tampered link → **404**, expired → **403** `LINK_EXPIRED` (the player asks for a fresh link) |
| `GET` | `/audio/jobs/:id/download` | The clean file (attachment) |
| `GET` | `/audio/jobs/:id/preview?which=original\|clean` | Same preview with Bearer auth (`Range`, `ETag`, private cache). `which` must be exactly `original` or `clean` (**400** `BAD_WHICH`) |
| `DELETE` | `/audio/jobs/:id` | Cancel the job and delete its files now |

Through the frontend these are served as `/rb-api/audio/...`.

### Limits and safety

| Rule | Value |
|---|---|
| File size | 100 MB (**413**), `AUDIO_MAX_MB` |
| Duration | 20 min (**422** `TOO_LONG`, with the real length: "This recording is 21:00 long."), `AUDIO_MAX_SECONDS` |
| Uploads | 10 **completed** jobs per hour per user (`AUDIO_HOURLY_LIMIT`). Canceled, stale or server-failed jobs give their slot back. **Admin / owner** accounts are not limited. Over the limit: **429** `RATE_LIMITED` with `Retry-After` and "Try again in ~N min". Files are validated first, so a too-big or bad file always gets its real error (413/415/422), never a 429 |
| Rejected uploads | Abuse guard: 60 rejected files per hour per user (**429** `TOO_MANY_INVALID`, with `Retry-After`) |
| Active jobs | 1 per user (**409** `JOB_IN_PROGRESS`, body includes `activeJobId`, `activeStatus`, `activeProgress`, `activeName`) |
| Max job time | 30 min (`AUDIO_MAX_JOB_MINUTES`). A job still processing after that, or one marked processing/queued that the queue is not actually running, is **stale**: it is stopped, failed with `JOB_STALE` ("took too long… upload it again") and no longer blocks the user. Checked on every upload, on start-up and every 5 min |
| Temp files | `tmp/audio/<uuid>/`, deleted 1 hour after the job ends, on cancel, and on restart |

- Files are checked by content (magic bytes + ffprobe), not by extension.
- Duration comes from the **audio stream** (then `duration_ts × time_base`, then the container). When the header says "too long" or has no duration (N/A), a fast stream-copy scan measures the real length first. An unknown length is never rejected. Audio-only MP4/M4A files are not treated as video (cover art never counts).
- Playlists and list formats are refused (m3u, m3u8, pls, ffconcat, hls, concat, …), and ffmpeg runs with `-protocol_whitelist file,pipe`.
- Every process is spawned with an args array, never a shell string. Uploaded file names never reach ffmpeg.
- Temp files are never written under `uploads/`, which is public.
- Download names: the upload name is percent-decoded, then CR/LF, control characters and quotes are stripped; Unicode letters are kept. The header sends both an ASCII `filename="..."` and `filename*=UTF-8''...` (RFC 5987).
- Output sample rate follows the input (e.g. 44.1 kHz in → 44.1 kHz out). Only inputs above 48 kHz are lowered to 48 kHz, and formats with a fixed rate list (MP3, Opus, AAC, AC-3, AMR, …) use the nearest allowed rate at or above the input.

### Setup (Windows host)

```powershell
winget install --id Gyan.FFmpeg -e          # ffmpeg + ffprobe
winget install --id astral-sh.uv -e         # uv (Python manager)

cd resume-builder-backend\audio-worker
uv python install 3.11
uv venv .venv -p 3.11
uv pip install --python .venv\Scripts\python.exe torch==2.1.2 torchaudio==2.1.2 --index-url https://download.pytorch.org/whl/cpu
uv pip install --python .venv\Scripts\python.exe deepfilternet soundfile "numpy<2"
.venv\Scripts\python.exe -c "from df.enhance import init_df; init_df()"   # downloads + caches the model
```

Download `sh.rnnn` from [GregorR/rnnoise-models](https://github.com/GregorR/rnnoise-models) into `audio-worker\models\`.
For GPU, see *Device: CPU (default) or GPU* above.

### Environment (names only)

| Variable | Purpose | Default |
|---|---|---|
| `FFMPEG_PATH`, `FFPROBE_PATH` | Full paths to the binaries | `ffmpeg`, `ffprobe` on PATH |
| `AUDIO_PYTHON` | Python in the worker venv | `audio-worker/.venv/Scripts/python.exe` |
| `AUDIO_ENGINE` | `auto` / `deepfilternet` / `rnnoise` / `afftdn` | `auto` |
| `AUDIO_DEVICE` | `cpu` / `cuda` / `auto` (cuda only if available, else CPU with a warning) | `cpu` |
| `AUDIO_RNNOISE_MODEL` | RNNoise model file | `audio-worker/models/sh.rnnn` |
| `AUDIO_TMP_DIR` | Temp folder (outside `uploads/`) | `tmp/audio` |
| `AUDIO_MAX_MB`, `AUDIO_MAX_SECONDS` | Size and duration limits | `100`, `1200` |
| `AUDIO_HOURLY_LIMIT`, `AUDIO_TTL_MINUTES` | Files per user per hour (old name `AUDIO_UPLOADS_PER_HOUR` still works) and file lifetime | `10`, `60` |
| `AUDIO_MAX_JOB_MINUTES` | After this a running job counts as stale (queued: 2×) | `30` |
| `AUDIO_PREVIEW_SECRET` | HMAC key for signed preview links (set it so links survive a restart) | random per process |

### Code

```
audio-worker/worker.py        DeepFilterNet3 worker (JSON lines on stdin/stdout)
src/routes/audio.ts           HTTP routes, limits, ownership
src/lib/audio/service.ts      queue + pipeline (decode → denoise → encode → previews)
src/lib/audio/media.ts        probe rules, formats, filter chains (unit-tested)
src/lib/audio/dfWorker.ts     worker process manager with crash back-off, chunk progress
src/lib/audio/previewToken.ts signed preview links (HMAC, 5 min TTL)
audio-worker/test_farfield.py far-field regression test (real model) + testdata/
audio-worker/chunking.py      chunk plan + crossfade stitcher
src/lib/audio/jobStore.ts     Redis / memory job store (1 h TTL)
```

Tests: `src/lib/audio/media.test.ts`, `jobStore.test.ts`, `dfWorker.test.ts` and `src/routes/audio.test.ts` (part of `npm test`); worker: `npm run test:worker`.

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

- **Version endpoint:** `GET /version` (nginx: `/rb-api/version`, public, `no-store`) returns `{ be: { sha, builtAt, dirty, startedAt }, fe: { sha, builtAt } | null }`. `npm run build` writes `dist/version.json` (`scripts/write-version.mjs`, git SHA or `GIT_SHA`); the frontend part is read from the frontend's `/version.json` on the same host (`FRONTEND_VERSION_URL`, default `http://127.0.0.1:$FRONTEND_PORT/version.json`, cached 30 s). Only SHAs and times are returned. For the frontend image set `FE_GIT_SHA=$(git -C <frontend> rev-parse HEAD)` when running compose (`deploy.sh` does it).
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
npm run geoip:update            # downloads data/geoip/dbip-city-lite.mmdb (~120 MB, git-ignored)
# monthly refresh (cron):  0 4 3 * *  cd /home/ubuntu/resume-builder-backend && npm run geoip:update
```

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
| `GET /admin/overview?range=today\|7d\|30d\|90d` | Read | KPIs (Total / New / Active users, pages, leads, Free vs Pro, resumes, PDF exports, audio jobs, error rate), daily trend, 24-hour peak hours (PKT), devices, geography, top pages, latest leads |
| `GET /admin/health` | System | Backend uptime, Postgres + Redis latency, disk %, RAM, SMTP login check (cached 10 min) |
| `GET /admin/users?search=&plan=&status=` | Read | Users with location, plan, status, last active |
| `PATCH /admin/users/:id/status` · `/plan` | Write | Suspend / activate (signs the user out) · Free / Pro |
| `DELETE /admin/users/:id[?permanent=true]` | Delete | Soft delete (status `DELETED`) or permanent removal |
| `GET /admin/leads` · `/admin/pages` · `/admin/consents` | Read / System | Contact messages + sign-ups · page views per page · cookie choices |
| `GET /admin/billing` · `/admin/billing/invoices/:id/pdf` | Billing | Revenue, available balance, pending payout, Pro subs, invoices · invoice PDF |
| `GET/POST/PATCH/DELETE /admin/team…` | System (read) · Super Admin (write) | Manage Team members and their Read / Write / Delete / Billing / System permissions |
| `GET /admin/audio-jobs?range=&status=&search=&take=&skip=` | Read | Noise Remover jobs (user email, mode, length, size, status, time) + totals: jobs, completed, failed, minutes processed, jobs in range |
| `GET /admin/settings` · `PATCH /admin/settings` | Read · System | Admin Settings (below) + read-only integration status; every change is written to the audit log |
| `GET /site/status` (public) | — | Brand name, sign-ups open, maintenance banner (no secrets) |

- **Roles:** `SUPER_ADMIN` (all), `OPERATIONS` (read, write, delete, system), `SUPPORT` (read, write), `ANALYST` (read), `CUSTOM` (pick per member). The owner account (`role = admin`) is always Super Admin and cannot be changed or removed.
- **Team sign-in:** a member signs in at `/admin/login` with the invited email (they need a normal account first). An `INVITED` row turns `ACTIVE` on first use.
- **Suspended / deleted users** cannot sign in, refresh, or call the API (checked in `authenticate`).
- **Error rate** comes from `RequestStat` (API responses counted per hour, flushed every minute).
- **Leads** are stored in `ContactMessage` for every accepted contact-form message (the email is still sent).
- **Invoices** stay empty until a payment provider (Paddle / Safepay) writes them; the dashboard shows real zeros, never sample revenue.
- **Audio jobs:** the `AudioJob` table gets one row per noise-remover job (written when it is queued, updated on every status change). Only the email, mode, length, size, formats and status are kept, never the file or its name. A permanent user delete removes the email from that user's rows.
- **Settings** (AppSetting key `admin`): site name, support email, Free limits (audio minutes per month, max resumes), allow new sign-ups, maintenance mode + message. The Free PDF export limit and the Free watermark are the same live values as PDF & Templates → export settings (key `export`), so there is one source of truth.
  - *Allow new sign-ups* off: email register, Google / Facebook and magic-code sign-ups get "New sign-ups are paused"; existing accounts still sign in.
  - *Maintenance mode* on: a banner with the message shows at the top of the public site (the admin console is not affected; the site keeps working).
  - Integrations (SMTP, Google, Facebook, Google Analytics) show "Configured" / "Not configured" from the server env only.
- Migrations: `20261127120000_admin_dashboard_v2`, `20261127150000_audio_jobs` (both additive only).

## Fix batch R20 (QA run 22)
- **1770**: `POST /pdf-tools/sign/digital` refuses a switched-off Sign for admins too (403 `PDF_TOOL_UNAVAILABLE`, same rule and code as `/usage` and `/run/:tool`).
