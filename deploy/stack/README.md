# deploy/stack - the CVotter server layout (repo-based "stack" layout, 2026-12-14)

Everything a server needs is in the two repos. One base dir (default `~/cvotter-prod`), nothing in `~/cvotter-stack` or `~/resume-builder-*`:

| path | what |
|---|---|
| <base>/backend | git checkout of resume-builder-backend (Dockerfile, be-deploy.sh, deploy/stack/*) |
| <base>/frontend | git checkout of resume-builder-frontend (Dockerfile, fe-deploy.sh, public/ incl. fonts) |
| <base>/stack/layout.env | paths, project names, networks, container names, ports (NO secrets; see layout.env.example) |
| <base>/stack/.env, services.env | app .env + RENDERER_SECRET/OFFICE_SECRET, chmod 600 (copies) |
| <base>/stack/build, logs, run | be-deploy build exports, adopt.sh logs, locks + scratch files (nothing in /tmp) |
| <base>/data | uploads + geoip (the live server keeps uploads in /home/ubuntu/resume-builder-data via --data-dir) |

## Folder structure (deploy/stack)
```
deploy/stack/
  README.md                    this file
  docker-compose.yml           app stack (no db/redis)
  docker-compose.data.yml      postgres + redis only
  docker-compose.print-netns.yml  fallback print design (overlay)
  stack-lib.sh                 shared helpers (sourced)
  setup-server.sh              opt-in setup steps, --dry-run
  adopt.sh                     per-replica adoption, health gates, auto-restore, --restore
  layout.env.example           -> <base>/stack/layout.env   (no secrets)
  .env.example                 -> <base>/stack/.env          (secrets, never in git)
  services.env.example         -> <base>/stack/services.env  (secrets, never in git)
  nginx/                       site template, bootstrap site, conf.d, snippets
  legacy/                      rollback path until adoption only (delete afterwards)
```

## Files
- docker-compose.yml - APP stack: frontend A/B, api A/B, migrate (profile tools), renderer, frontend-print, office (+ canary). Project RB_PROJECT (default cvotter). NO postgres/redis, no depends_on on them, all networks external.
- docker-compose.data.yml - postgres + redis ONLY, project RB_DATA_PROJECT (default cvotter-data). Same settings as the live rb-db-postgres/rb-redis; external volumes resume-builder_pgdata/redisdata and network resume-builder_default.
- legacy/ - ONLY the rollback path until adoption: docker-compose.rb-slim.yml (the pre-2026-12-14 compose that be-deploy.sh's legacy "live" layout uses with ~/cvotter-stack/stageD.vars). See legacy/README.md; delete the folder after adoption.
- stack-lib.sh - shared helpers: rb_load_layout, rb_guard, rb_up, rb_data_ready, rb_data_fingerprint, rb_ctr_fingerprint.
- setup-server.sh - explicit opt-in steps with --dry-run (see --help). Default preset --adopt: checkout,env,layout,dirs,geoip,check.
- adopt.sh - moves running containers into the new project one at a time, health-gated, with auto-restore and --restore.
- nginx/, services.env.example, .env.example, docker-compose.print-netns.yml (fallback print design).

## DB/redis can never be touched by an app deploy
1. They are not in the app compose file at all (and not reachable by depends_on).
2. rb_guard refuses any app compose config (all profiles) that has a postgres/redis service, a container_name equal to DB_CONTAINER/REDIS_CONTAINER, a depends_on on them or a mount of their volumes, and refuses when the app project is the project that owns the db/redis containers.
3. rb_up (used by be-deploy, fe-deploy, adopt and setup) only accepts app service names, always runs `up -d --no-deps --no-build`, waits for db/redis health (never starts them), and compares the db/redis container id + StartedAt before/after (any change = FATAL, exit 2).
4. setup-server.sh --steps data starts db/redis only when their containers do not exist (any project), with --no-recreate; their volumes/network are external, so even `down -v` on the data project cannot delete data.

## Adopting the live server (one-time)
```
# 1. fresh checkouts + layout (no containers touched)
git clone -b staging https://github.com/M-Muzammil-Devops/resume-builder-backend.git ~/cvotter-prod/backend
~/cvotter-prod/backend/deploy/stack/setup-server.sh --adopt --base-dir ~/cvotter-prod --project cvotter   --env-from ~/resume-builder-backend/.env --services-env-from ~/cvotter-stack/services.env   --geoip-from ~/resume-builder-backend/data/geoip/dbip-city-lite.mmdb --data-dir /home/ubuntu/resume-builder-data   --render-network rb-slim_render --office-network rb-slim_office --dry-run      # then again without --dry-run
# 2. preview, then adopt one service at a time (or all, in this order)
~/cvotter-prod/backend/deploy/stack/adopt.sh --dry-run all
~/cvotter-prod/backend/deploy/stack/adopt.sh --yes api api-b frontend frontend-b renderer office frontend-print
# undo one: adopt.sh --restore <svc>   (old container back, the adopted one removed)
```
Expected blips: api A/B and frontend A/B none (the partner serves; nginx retries / backup). renderer, office, frontend-print: none for most requests (old and new overlap on the same alias; the old one is stopped after the new one passed its gate); a request that lands on the new container in its first seconds can fail once.

After adoption nothing reads ~/cvotter-stack, ~/resume-builder-backend or ~/resume-builder-frontend at runtime. Before deleting them: remove the stopped *-pre-adopt-* containers (they bind-mount the old fonts path), and note that rb-db-postgres/rb-redis keep their old compose labels (no mounts from the old paths; replacing them with docker-compose.data.yml is a separate approved step).

## Deploys after adoption
- backend: `<base>/backend/be-deploy.sh [--dry-run] <api|print|renderer|office|all>` (git pull first; layout "stack" detected from <base>/stack/layout.env)
- frontend: `<base>/frontend/fe-deploy.sh [--dry-run]`
- Rollback: `be-deploy.sh --rollback [--to TAG] all` / `fe-deploy.sh --rollback` (keep-rollback-* tags, e.g. keep-rollback-pre-cutover-20261214).

be-deploy.sh builds api+migrate at BE_REF (checked-out branch), renderer/office at the sha their running container reports and frontend-print at the sha fe-print reports, unless --renderer-ref/--office-ref/--print-ref/--follow-ref. The Dockerfile is always the repo's own. Neither script pulls: run git pull first.

## Fresh server
```
git clone -b staging https://github.com/M-Muzammil-Devops/resume-builder-backend.git ~/cvotter-prod/backend
~/cvotter-prod/backend/deploy/stack/setup-server.sh --fresh --env-from ~/cvotter.env --domain cvotter.com --email you@example.com
```
