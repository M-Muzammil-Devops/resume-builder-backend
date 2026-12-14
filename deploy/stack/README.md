# deploy/stack - the CVotter server layout (repo-based "stack" layout, 2026-12-14)

Everything a server needs is in the two repos. One base dir (default `~/cvotter-prod`), nothing in ~/cvotter-stack or ~/resume-builder-*:

| path | what |
|---|---|
| <base>/backend | git checkout of resume-builder-backend (Dockerfile, be-deploy.sh, deploy/stack/*) |
| <base>/frontend | git checkout of resume-builder-frontend (Dockerfile, fe-deploy.sh, public/ incl. fonts) |
| <base>/stack/layout.env | paths, project names, networks, container names, ports, SSR API URL (NO secrets; see layout.env.example) |
| <base>/stack/.env, services.env | app .env + RENDERER_SECRET/OFFICE_SECRET, chmod 600 (copies) |
| <base>/stack/build, logs, run | be-deploy build exports, adopt.sh logs, lock + journal (run/adopt-state) + scratch files (nothing in /tmp) |
| <base>/data | uploads + geoip (the live server keeps uploads in /home/ubuntu/resume-builder-data via --data-dir) |

## Folder structure (deploy/stack)
```
deploy/stack/
  README.md                    this file
  docker-compose.yml           app stack (no db/redis)
  docker-compose.data.yml      postgres + redis only (images pinned by digest)
  docker-compose.print-netns.yml  fallback print design (overlay)
  stack-lib.sh                 shared helpers (sourced): layout, guard, rb_up, fingerprints
  setup-server.sh              opt-in setup steps, --dry-run
  adopt.sh                     per-replica adoption: health gates, auto-restore, crash-safe journal, --restore/--recover/--status
  layout.env.example           -> <base>/stack/layout.env   (no secrets)
  .env.example                 -> <base>/stack/.env          (secrets, never in git)
  services.env.example         -> <base>/stack/services.env  (secrets, never in git)
  nginx/                       site template, bootstrap site, conf.d (incl. the SSR API listener template), snippets
```

## Files
- docker-compose.yml - APP stack: frontend A/B, api A/B, migrate (profile tools), renderer, frontend-print, office (+ canary). Project RB_PROJECT (default cvotter). NO postgres/redis, no depends_on on them, all networks external.
- docker-compose.data.yml - postgres + redis ONLY, project RB_DATA_PROJECT (default cvotter-data). Same settings as the live rb-db-postgres/rb-redis; external volumes resume-builder_pgdata/redisdata and network resume-builder_default. The images are pinned by digest (the digest of the image the live containers run), so a later pull of the tag cannot change the engine; bump the digest deliberately.
- (legacy/ - the pre-adoption rb-slim compose and its README - was removed after the 2026-12-14 cutover; it is in git history before this commit.)
- stack-lib.sh - rb_load_layout, rb_guard, rb_up, rb_data_ready, rb_data_fingerprint, rb_ctr_fingerprint, rb_ssr_ready, rb_adopt_pending.
- setup-server.sh - explicit opt-in steps with --dry-run (see --help). Default preset --adopt: checkout,env,layout,dirs,geoip,check. Refuses a base dir (and the stack/backend/frontend/geoip dirs derived from it) that is, lies inside or contains ~ (home), ~/zdt, ~/resume-builder-backend, ~/resume-builder-frontend, ~/cvotter-stack or the live uploads dir ~/resume-builder-data (symlinks resolved). --data-dir may BE ~/resume-builder-data (the live server keeps its uploads there) but never ~, nor inside or containing the code locations; --sign-dir follows the base-dir rule.
- adopt.sh - moves running containers into the new project one at a time (see below).
- nginx/ - site template, bootstrap site, snippets, conf.d/rb-ssr-api.conf.template (the SSR API listener), services.env.example, .env.example, docker-compose.print-netns.yml (fallback print design).
- The old single-host deploy/deploy.sh and its wrapper deploy/update.sh (it exec'd the removed script) were removed (it ran down --remove-orphans on the project that owns the database).

## DB/redis can never be touched by an app deploy
1. They are not in the app compose file at all (and not reachable by depends_on).
2. rb_guard refuses any app compose config (all profiles) that has a postgres/redis service **or any service using a postgres/redis/valkey/keydb image under another name**, a container_name equal to DB_CONTAINER/REDIS_CONTAINER, volumes_from / network_mode container: of them, a depends_on on them, a mount of their volumes **or a bind mount of (or above) their data directories** (/var/lib/docker/volumes/<volume>, the volumes' mountpoints, what the running db/redis containers mount), and refuses when the app project is the project that owns the db/redis containers.
3. rb_up (used by be-deploy, fe-deploy, adopt and setup) only accepts app service names, always runs `up -d --no-deps --no-build`, waits for db/redis health (never starts them), and compares the db/redis container id + StartedAt before/after (any change = FATAL, exit 2).
4. setup-server.sh --steps data starts db/redis only when their containers do not exist (any project), with --no-recreate; their volumes/network are external, so even `down -v` on the data project cannot delete data.

## SSR API listener (nginx, loopback only)
The frontends call the API from the server (API_INTERNAL_URL = BACKEND_INTERNAL_URL in layout.env). Pinned to api A that call fails for ~7 s every time api A is replaced. So the frontends use `http://127.0.0.1:4090` (SSR_API_PORT): a loopback-only nginx listener that balances api A / api-b with passive failover (max_fails=1 fail_timeout=5s, a refused or failed connection is retried on the other replica at once). It is ONE new file, nginx/conf.d/rb-ssr-api.conf.template, installed as /etc/nginx/conf.d/rb-ssr-api.conf by `setup-server.sh --steps nginx-ssr` (nginx -t, then reload, previous state restored when nginx -t fails; no other nginx file changes). adopt.sh refuses to adopt a frontend while the listener does not answer, fe-deploy.sh refuses to roll frontends without it.

## Adopting the live server (one-time) - DONE 2026-12-14, kept as a record
The live server was adopted on 2026-12-14 (QA run27 GO). The source paths below (~/resume-builder-backend/.env, ~/cvotter-stack/services.env,
~/resume-builder-backend/data/geoip) were deleted in the post-cutover cleanup; their copies now live in ~/cvotter-prod/stack/.env,
~/cvotter-prod/stack/services.env and ~/cvotter-prod/data/geoip. Do not re-run these steps on the live server; a NEW server uses
`setup-server.sh --fresh` (see --help), or `--adopt` with --env-from/--services-env-from pointing at your own private copies.
Use the same options in every setup-server.sh call. **Run adopt.sh inside tmux/screen** (or `nohup ... &`): a dropped SSH session must not interrupt it (it would still restore, see Journal).
```
B=~/cvotter-prod
# 1. checkouts + layout (no container, no nginx touched)
git clone -b staging https://github.com/M-Muzammil-Devops/resume-builder-backend.git $B/backend
OPTS="--base-dir $B --project cvotter --env-from ~/resume-builder-backend/.env --services-env-from ~/cvotter-stack/services.env \
  --geoip-from ~/resume-builder-backend/data/geoip/dbip-city-lite.mmdb --data-dir /home/ubuntu/resume-builder-data \
  --render-network rb-slim_render --office-network rb-slim_office"
$B/backend/deploy/stack/setup-server.sh --adopt $OPTS --dry-run ; $B/backend/deploy/stack/setup-server.sh --adopt $OPTS
# 2. the nginx SSR listener (one new conf.d file; nginx -t then reload)
$B/backend/deploy/stack/setup-server.sh $OPTS --steps nginx-ssr --dry-run ; $B/backend/deploy/stack/setup-server.sh $OPTS --steps nginx-ssr
# 3. preview, then adopt (frontends FIRST, so api A is replaced with zero SSR errors)
tmux new -s adopt
$B/backend/deploy/stack/adopt.sh --dry-run all
$B/backend/deploy/stack/adopt.sh --yes all        # frontend frontend-b api api-b renderer office frontend-print
# undo one: adopt.sh --restore <svc>   (old container back with its ORIGINAL restart policy, the adopted one removed)
```
Expected blips: frontend A/B and api A/B none (the partner serves; nginx retries; SSR goes through the listener). renderer, office, frontend-print: none for most requests (old and new overlap on the same alias; the old one is stopped after the new one passed its gate); a request that lands on the new container in its first seconds can fail once.

### Journal: an interrupted adoption or restore resolves itself
adopt.sh writes the phase of the service in flight to <base>/stack/run/adopt-state/<service>.state (begin → stopped → renamed → created → gated → stopped-old → done, plus the pre-adopt container name and the ORIGINAL restart policy).
- Ctrl-C / SIGTERM / SIGHUP / any error: the trap (INT TERM HUP EXIT) puts the old container back (rename, original restart policy, start, health) before the script exits. A service whose new container had already passed its gate is rolled forward instead.
- `--restore` is journaled and trapped the same way (restore-begin → restore-stopped → restore-removed → restore-renamed → restore-started for api/api-b/frontends; restore-begin → restore-reverting → restore-renamed → restore-started for renderer/office/frontend-print). The docker state decides: until the adopted container is gone (swap) / the old one has the service name (overlap) an interruption ABORTS the restore (the adopted container runs again, re-run `--restore`); after that point it COMPLETES the restore (old container named back, ORIGINAL restart policy, started, healthy, adopted leftover removed). Either way the replica is running when the tool ends. `--restore` never answers "nothing to restore" for an old container that is not running and healthy: it starts it (original policy from the adopt log) or fails.
- kill -9 / reboot / power loss: nothing runs, but the journal and the docker state are enough. The next adopt.sh run (or `--recover`, or `--restore <svc>`) first resolves the half-done service the same way (waiting for an orphaned compose up to finish), and an adopt then simply continues with it. Without a journal, a lone *-pre-adopt-* container whose service is missing is renamed back.
- `adopt.sh --status` prints the journal and lists every service container that is missing, not running, or has a *-reverting-* leftover (exit 1). `--recover` resolves the journal and then does the same check: it exits 1 (never "DONE") while a problem remains. be-deploy.sh and fe-deploy.sh refuse to run while an adoption or restore is unresolved (any journal phase except done).
- The pid-file lock (run/adopt.pid) is never held by a dead process.

After adoption nothing reads ~/cvotter-stack, ~/resume-builder-backend or ~/resume-builder-frontend at runtime (on the live server they were deleted on 2026-12-14, backups in ~/backups). Before deleting them: remove the stopped *-pre-adopt-* containers (they bind-mount the old fonts path), and note that rb-db-postgres/rb-redis keep their old compose labels (no mounts from the old paths; replacing them with docker-compose.data.yml is a separate approved step).

## Deploys after adoption
- backend: `<base>/backend/be-deploy.sh [--dry-run] [--no-cleanup] <api|print|renderer|office|all>` (git pull first; layout "stack" detected from <base>/stack/layout.env)
- frontend: `<base>/frontend/fe-deploy.sh [--dry-run] [--no-cleanup]`
- Ship an already tested image: `be-deploy.sh promote TAG all` / `fe-deploy.sh promote TAG` (e.g. TAG=rc-test; nothing is built). It saves the old :latest as :prev and VERIFIES that :prev exists with the old image id (abort before :latest is touched), retags TAG -> :latest (verified), does the zero-downtime B/A roll and verifies that the running containers use the promoted ids. Try it first with `--dry-run`.
- Several services can be named in one call (`be-deploy.sh --rollback renderer api`); the rollback command printed after a promote repeats exactly what was passed (`all` or the list). `--rollback --to rollback-1|rollback-2` resolves the target image id before the :prev save rotates the tags, so it restores the image the tag named when the command started.
- `RB_IMAGE_PREFIX` (env or layout.env, default `resume-builder`) switches the image repos of the scripts and the compose files (`<prefix>-api`, ...). Only for isolated test stacks (a real promote/rollback there never touches the live images); leave it unset on the live server.
- Rollback after a promote: `be-deploy.sh --rollback all` / `fe-deploy.sh --rollback` (= back to :prev). A rollback first saves the image it replaces (as :prev, or as keep-pre-rollback-<stamp> when going back to :prev) and refuses when that save cannot be verified.
- Rollback: `be-deploy.sh --rollback [--to TAG] all` / `fe-deploy.sh --rollback` (keep-rollback-* tags, e.g. keep-rollback-pre-cutover-20261214).
- Rollback always means the keep-rollback-* image tags (plus :prev) via `be-deploy.sh --rollback` / `fe-deploy.sh --rollback`; it is NOT the old rb-slim compose (removed with deploy/stack/legacy/).
- --no-cleanup skips the post-deploy image cleanup and buildx prune (tests on a shared host).
- GeoIP: <base>/backend/scripts/update-geoip.sh refreshes GEOIP_DIR (from layout.env) atomically; no restart needed. Optional monthly cron: run it with --print-cron (nothing is installed). See the backend README.

be-deploy.sh builds api+migrate at BE_REF (checked-out branch), renderer/office at the sha their running container reports and frontend-print at the sha fe-print reports, unless --renderer-ref/--office-ref/--print-ref/--follow-ref. The Dockerfile is always the repo's own. Neither script pulls: run git pull first.

## Fresh server
```
git clone -b staging https://github.com/M-Muzammil-Devops/resume-builder-backend.git ~/cvotter-prod/backend
~/cvotter-prod/backend/deploy/stack/setup-server.sh --fresh --env-from ~/cvotter.env --domain cvotter.com --email you@example.com
```
