# deploy/stack - CVotter server stack (compose + nginx + templates)

Everything a fresh Ubuntu server needs besides your own `.env`:

| File | What |
|---|---|
| `setup-server.sh` | one-shot, idempotent setup (Docker, nginx, certbot, data dirs, build, migrate, start, health checks) |
| `docker-compose.yml` | the slim stack: postgres, redis, api A/B, renderer, office, frontend A/B, frontend-print; backend images build from the repo `Dockerfile` |
| `docker-compose.print-netns.yml` | documented fallback for the print view (netns mode) |
| `.env.example` | app settings template (secrets empty: fill them in your own `.env`, never commit it) |
| `services.env.example` | RENDERER_SECRET / OFFICE_SECRET template (setup-server.sh generates them) |
| `nginx/` | site template (TLS + bootstrap), Cloudflare real-IP, brotli, header snippet |

Fresh server:

    git clone -b staging https://github.com/M-Muzammil-Devops/resume-builder-backend.git ~/resume-builder-backend
    ~/resume-builder-backend/deploy/stack/setup-server.sh --env-file ~/cvotter.env --domain cvotter.com --email you@example.com

The script clones the frontend, copies these files to `~/cvotter-stack` (existing stack files are never overwritten), builds the
images from the Dockerfiles inside the repos and installs itself as `~/setup-server.sh`.

Re-running it is safe: `~/setup-server.sh` and the nginx snippets/conf.d files are skipped when identical; when they differ the
old file is first saved as `<file>.bak-YYYYmmdd-HHMMSS` (nginx loads only `*.conf`, so the backups are never loaded).

What the script creates (and the only things the deploy scripts need): project `resume-builder`, `~/cvotter-stack/{docker-compose.yml,.env,services.env}`,
`~/resume-builder-backend`, `~/resume-builder-frontend`, `~/resume-builder-data`, `/var/lib/rb-sign`. Containers: `be-api-a`, `be-api-b`,
`be-renderer`, `be-office`, `fe-a`, `fe-b`, `fe-print` (plus postgres/redis of the project).

Updates afterwards (nothing else to configure; no `stageD.vars` needed):

    git -C ~/resume-builder-backend pull; git -C ~/resume-builder-frontend pull   # the scripts never pull: fetch new commits first
    ~/resume-builder-backend/be-deploy.sh --dry-run all            # preview: same checks as a real run, changes nothing
    ~/resume-builder-backend/be-deploy.sh all                      # build + roll api / print / renderer / office
    ~/resume-builder-backend/be-deploy.sh --rollback all           # one tag (:prev, else newest keep-rollback-*) present for ALL services, else refused
    ~/resume-builder-frontend/fe-deploy.sh --dry-run               # preview of the whole frontend flow
    ~/resume-builder-frontend/fe-deploy.sh                         # build + roll fe-a, then fe-b

Rollback always uses ONE tag for every selected service (same OS base as the running image); if none fits it is refused and the
available tags are listed. `--rollback --to TAG` forces a tag (services without it are not rolled, with a loud warning).
fe-print, like renderer and office, stays at the sha the running container reports unless `--print-ref REF` or `--follow-ref`.

Refs: `be-deploy.sh` builds a git archive of `BE_REF` / `FE_REF`, which default to the branch checked out in each repo (so a server set up
with `setup-server.sh --branch X` deploys `X`); set `BE_REF=` / `FE_REF=` to deploy another ref. `fe-deploy.sh` builds the frontend working tree.
Cleanup never removes `keep-*` or `slim-*` tags, nor any image a container uses.

Which app version each backend service is built from: `api` and `migrate` at `BE_REF` (default: the checked-out branch); `renderer` and `office` stay at the
sha their running container reports in `/app/dist/version.json` (a plain run never moves them). `--renderer-ref REF`, `--office-ref REF` or
`--follow-ref` (both follow `BE_REF`) change that. The Dockerfile is always the repo's own; an app ref older than the repo-Dockerfile commit
gets `Dockerfile`, `.dockerignore` and `docker/` laid over its git archive from `--tooling-ref` (default: the checkout the script runs from).
The compose file reads `BACKEND_DIR` (api, migrate), `BACKEND_DIR_RENDERER` and `BACKEND_DIR_OFFICE` (each falls back to `BACKEND_DIR`).

Both scripts auto-detect the layout: when `~/cvotter-stack/stageD.vars` exists (the staged `rb-slim` layout of the original production
server) they use it, otherwise the layout above. Image tags `keep-*` are never removed by the cleanup.

Disk: Docker build cache grows with every deploy; occasionally run `docker buildx prune --keep-storage 5GB` (it does not touch images).

Never committed here: `.env`, `services.env`, certificates, keys, cloudflared config.
