#!/bin/bash
# =============================================================================
# be-deploy.sh - build + roll the SLIM backend services (live since Stage D, 2026-12-13)
# Location: ~/resume-builder-backend/be-deploy.sh (committed in the backend repo). The images are built from the repo's own ./Dockerfile
# (targets api, migrate, renderer, office; helper files in ./docker). Compose/nginx/env files stay in ~/cvotter-stack.
# Modeled on ~/resume-builder-frontend/fe-deploy.sh. Services:
#   api       api-b (127.0.0.1:4001, nginx backup) first, then api (127.0.0.1:4000) while B serves.
#             Runs the one-off "migrate" image before rolling (unless --skip-migrate / --rollback).
#   print     frontend-print (private print view, frontend feat/slim-backend >= 8ea5eca, PRINT_ALLOW_HTTP_ORIGIN=1)
#             built from FRONTEND_PRINT_DIR (default FRONTEND_DIR). PDF exports pause ~5-10 s.
#   renderer  recreates the renderer (Chrome). No standby: resume/letter PDF exports fail for ~10-20 s
#             (in-flight renders drain first: SHUTDOWN_TIMEOUT_MS 25 s, stop_grace_period 30 s).
#             PRINT_MODE=netns (fallback design, docker-compose.print-netns.yml) also recreates frontend-print.
#   office    recreates the office runner. Word/Excel->PDF answers 503 CONVERTER_UNAVAILABLE ~5-10 s.
#   all       print, renderer, office, then api.
#
# Usage:
#   ~/resume-builder-backend/be-deploy.sh [--no-build] [--skip-migrate] [--b-only] <api|print|renderer|office|all>
#   ~/resume-builder-backend/be-deploy.sh --rollback <api|print|renderer|office|all>  retag :prev -> :latest and roll (no build)
#   ~/resume-builder-backend/be-deploy.sh --cleanup-only [--dry-run]
#   --dry-run   with any mode: print every command it WOULD run (git archive, docker tag/build/up, migrate) and change nothing
#   --b-only    api: only (re)create api-b (stage A / canary), never touches api A
# Source: a FRESH git archive of the live checkouts (committed state, never the working tree):
#           backend  ~/resume-builder-backend   ref BE_REF (default staging) -> ~/cvotter-stack/build/backend-<sha7>
#           print    ~/resume-builder-frontend  ref FE_REF (default staging) -> ~/cvotter-stack/build/frontend-<sha7>
#         An existing build/<name>-<sha7> is reused (a sha never changes). Nothing is ever deleted.
#         BE_GIT_SHA / FE_PRINT_GIT_SHA (/version) are set from those shas.
# Compose: the rb-slim project from ~/cvotter-stack/stageD.vars ("C": docker-compose.yml + docker-compose.stage-a.yml).
# Containers: be-api-a (:4000), be-api-b (:4001), be-renderer, be-office, fe-print.
# NEVER run deploy/deploy.sh or any old update script (they start the systemd backend on :4000 and recreate db/frontends with old names).
# Tags per image (resume-builder-{api,migrate,renderer,office,frontend-print}): latest, prev, rollback-1, rollback-2.
# =============================================================================
set -euo pipefail

PRINT_MODE=${PRINT_MODE:-http}        # http (preferred) | netns (fallback: docker-compose.print-netns.yml)
BE_REF=${BE_REF:-staging}
FE_REF=${FE_REF:-staging}
HEALTH_WAIT=${HEALTH_WAIT:-120}
# shellcheck source=/dev/null
. /home/ubuntu/cvotter-stack/stageD.vars    # STACK_DIR ENV_FILE SERVICES_ENV FRONTEND_DIR DATA_DIR SIGN_DIR GEOIP_DIR + compose array C
export STACK_DIR ENV_FILE SERVICES_ENV FRONTEND_DIR DATA_DIR SIGN_DIR GEOIP_DIR BACKEND_DIR FRONTEND_PRINT_DIR BE_GIT_SHA FE_PRINT_GIT_SHA
BACKEND_REPO=/home/ubuntu/resume-builder-backend
FRONTEND_REPO=$FRONTEND_DIR
BUILD_ROOT=$STACK_DIR/build
case $PRINT_MODE in
  http) ;;
  netns) C+=(-f "$STACK_DIR/docker-compose.print-netns.yml") ;;
  *) echo "PRINT_MODE must be http or netns" >&2; exit 1 ;;
esac

log()  { echo "[$(TZ=Asia/Karachi date '+%F %T PKT')] $*"; }
die()  { log "ERROR: $*"; exit 1; }
warn() { log "WARNING: $*"; }

MODE=build; DRY=0; SKIP_MIGRATE=0; B_ONLY=0; TARGET=""
for a in "$@"; do
  case "$a" in
    --no-build) MODE=nobuild ;;
    --rollback) MODE=rollback ;;
    --cleanup-only) MODE=cleanup ;;
    --dry-run) DRY=1 ;;
    --skip-migrate) SKIP_MIGRATE=1 ;;
    --b-only) B_ONLY=1 ;;
    api|print|renderer|office|all) TARGET=$a ;;
    *) die "unknown argument $a (see the header of this script)" ;;
  esac
done
[[ $MODE == cleanup || -n $TARGET ]] || die "name a service: api | print | renderer | office | all"
[[ -f "$ENV_FILE" ]] || die "env file $ENV_FILE not found"
[[ -f "$SERVICES_ENV" ]] || die "$SERVICES_ENV not found (RENDERER_SECRET / OFFICE_SECRET)"

# compose builds DATABASE_URL / REDIS_URL from the raw passwords: they must be URL-safe.
# Reads the values in a subshell and prints only OK / the variable NAME (never a value).
url_safe_check() {
  local k o v bad=0
  for k in POSTGRES_PASSWORD:API_DATABASE_URL REDIS_PASSWORD:API_REDIS_URL; do
    o=${k#*:}; k=${k%%:*}
    grep -q "^$o=." "$SERVICES_ENV" 2>/dev/null && continue    # explicit URL given instead
    v=$(K="$k" awk 'index($0, ENVIRON["K"] "=") == 1 { print substr($0, length(ENVIRON["K"]) + 2); exit }' "$ENV_FILE")
    v=${v%$'\r'}; v=${v#[\"\']}; v=${v%[\"\']}
    if [[ -z $v || ! $v =~ ^[A-Za-z0-9._~-]+$ ]]; then
      log "ERROR: $k in $ENV_FILE is empty or not URL-safe ([A-Za-z0-9._~-]); set $o (percent-encoded) in $SERVICES_ENV"; bad=1
    fi
  done
  v=""
  (( bad == 0 )) && log "password URL-safety check: OK"
  return "$bad"
}
[[ $MODE == cleanup ]] || url_safe_check || exit 1

if (( DRY == 0 )); then exec 9>/tmp/be-deploy.lock; flock -n 9 || die "another be-deploy.sh is already running"; fi

run() { if (( DRY )); then log "DRY-RUN would run: $*"; else "$@"; fi; }

id_of() { docker image inspect -f '{{.Id}}' "$1" 2>/dev/null || true; }
http_code() { curl -s -o /dev/null --max-time 5 -w '%{http_code}' "http://127.0.0.1:$1/health" || true; }
health_of() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null || echo missing; }

wait_port() { # port name
  (( DRY )) && return 0
  local t=0 c=""
  while (( t < HEALTH_WAIT )); do
    c=$(http_code "$1"); [[ $c == 200 ]] && { log "$2 (:$1) healthy after ${t}s"; return 0; }
    sleep 2; t=$((t+2))
  done
  log "$2 (:$1) not healthy within ${HEALTH_WAIT}s (last $c)"; return 1
}
wait_container() { # container
  (( DRY )) && return 0
  local t=0 s=""
  while (( t < HEALTH_WAIT )); do
    s=$(health_of "$1"); [[ $s == healthy ]] && { log "$1 healthy after ${t}s"; return 0; }
    sleep 2; t=$((t+2))
  done
  log "$1 not healthy within ${HEALTH_WAIT}s (last $s)"; return 1
}

images_for() { # service -> image repos it owns
  case "$1" in
    api) echo "resume-builder-api resume-builder-migrate" ;;
    renderer) echo "resume-builder-renderer" ;;
    office) echo "resume-builder-office" ;;
    print) echo "resume-builder-frontend-print" ;;
  esac
}
ctr_of() { # service -> container name (Stage D names)
  case "$1" in api) echo be-api-a ;; api-b) echo be-api-b ;; renderer) echo be-renderer ;; office) echo be-office ;; print) echo fe-print ;; esac
}
running_image() { docker inspect -f '{{.Image}}' "$(ctr_of "$1")" 2>/dev/null || true; }

tag_prev() { # service
  local svc=$1 img cur oldprev r1
  for img in $(images_for "$svc"); do
    if [[ $img == resume-builder-migrate ]]; then cur=$(id_of "$img:latest"); else cur=$(running_image "$svc"); [[ -n $cur ]] || cur=$(id_of "$img:latest"); fi
    [[ -n $cur ]] || continue
    oldprev=$(id_of "$img:prev")
    if [[ -n $oldprev && $oldprev != "$cur" ]]; then
      r1=$(id_of "$img:rollback-1")
      [[ -n $r1 && $r1 != "$oldprev" ]] && run docker tag "$r1" "$img:rollback-2"
      run docker tag "$oldprev" "$img:rollback-1"
    fi
    run docker tag "$cur" "$img:prev"
    log "$img: current ${cur:7:12} tagged :prev"
  done
}

# export_ref <repo> <ref> <name> -> sets EXPORT_DIR / EXPORT_SHA; fresh git archive into build/<name>-<sha7> (reused if present)
export_ref() {
  local repo=$1 ref=$2 name=$3 sha dir
  sha=$(git -C "$repo" rev-parse --verify --quiet "$ref^{commit}") || die "$repo: ref '$ref' not found"
  dir=$BUILD_ROOT/$name-${sha:0:7}
  if [[ -d $dir && -n $(ls -A "$dir" 2>/dev/null) ]]; then
    log "$name: reusing $dir ($ref @ ${sha:0:7})"
  else
    log "$name: git archive $ref @ ${sha:0:7} -> $dir"
    if (( DRY )); then log "DRY-RUN would run: git -C $repo archive $sha | tar -x -C $dir"
    else
      mkdir -p "$dir.tmp" && git -C "$repo" archive "$sha" | tar -x -C "$dir.tmp" && mv "$dir.tmp" "$dir" || die "export of $name failed (left $dir.tmp for inspection)"
    fi
  fi
  EXPORT_DIR=$dir; EXPORT_SHA=$sha
}

do_build() { # services...
  local list=() s
  for s in "$@"; do
    case "$s" in api) list+=(api migrate) ;; print) list+=(frontend-print) ;; *) list+=("$s") ;; esac
  done
  (( DRY )) || mkdir -p "$BUILD_ROOT"
  export_ref "$BACKEND_REPO" "$BE_REF" backend; BACKEND_DIR=$EXPORT_DIR; BE_GIT_SHA=$EXPORT_SHA
  export BACKEND_DIR BE_GIT_SHA
  if [[ " ${list[*]} " == *" frontend-print "* ]]; then
    [[ $PRINT_MODE == http ]] || die "print is built only in PRINT_MODE=http (netns uses the public frontend image)"
    export_ref "$FRONTEND_REPO" "$FE_REF" frontend; FRONTEND_PRINT_DIR=$EXPORT_DIR; FE_PRINT_GIT_SHA=$EXPORT_SHA
    export FRONTEND_PRINT_DIR FE_PRINT_GIT_SHA
    log "print view from $FRONTEND_PRINT_DIR @ ${FE_PRINT_GIT_SHA:0:7}"
  fi
  # the repo must carry its own multi-stage Dockerfile + helpers (docker-compose.yml points at $BACKEND_DIR/Dockerfile)
  if (( DRY == 0 )); then
    [[ -f $BACKEND_DIR/Dockerfile && -f $BACKEND_DIR/docker/renderer-entrypoint.sh ]] && grep -q '^FROM .* AS renderer' "$BACKEND_DIR/Dockerfile" \
      || die "$BACKEND_DIR has no multi-stage Dockerfile + docker/ helpers: BE_REF=$BE_REF is older than the repo-Dockerfile commit"
  fi
  log "building ${list[*]} from $BACKEND_DIR @ ${BE_GIT_SHA:0:7}"
  run "${C[@]}" --profile tools build "${list[@]}"
  log "after a successful deploy pin the new sources in $STACK_DIR/stage-a.vars (BACKEND_DIR, FRONTEND_PRINT_DIR, BE_GIT_SHA, FE_PRINT_GIT_SHA)"
}

do_rollback_tags() { # service
  local img
  for img in $(images_for "$1"); do
    docker image inspect "$img:prev" >/dev/null 2>&1 || die "$img:prev does not exist"
    run docker tag "$img:prev" "$img:latest"; log "$img: :prev -> :latest"
  done
}

roll_api() {
  if [[ $MODE == build && $SKIP_MIGRATE == 0 ]]; then
    log "migrate: prisma migrate deploy (one-off container)"
    run "${C[@]}" --profile tools run --rm --no-deps migrate || die "migration failed; nothing was restarted"
  fi
  # B first: it is the backup (stage A: the canary). Needs A (or the old systemd backend) serving.
  if [[ $(http_code 4000) == 200 || $B_ONLY == 1 ]]; then
    log "recreating api-b (:4001)"
    run "${C[@]}" up -d --no-deps --no-build --force-recreate api-b
    wait_port 4001 api-b || { log "ABORT: api-b unhealthy; api A untouched. logs: docker logs --tail 100 be-api-b"; exit 1; }
  else
    warn "api A (:4000) is down: rolling A first while B serves"
  fi
  [[ $B_ONLY == 1 ]] && return 0
  if systemctl is-active --quiet resume-builder-backend 2>/dev/null; then
    die "systemd resume-builder-backend still owns :4000; finish cutover stage D first (api-b is updated)"
  fi
  [[ $(http_code 4001) == 200 ]] || die "api-b (:4001) not serving; refusing to restart api A"
  log "recreating api (:4000) while api-b serves"
  run "${C[@]}" up -d --no-deps --no-build --force-recreate api
  wait_port 4000 api || { log "ABORT: api A unhealthy; api-b keeps serving. Rollback: $0 --rollback api"; exit 1; }
}

roll_print() {
  log "recreating frontend-print (print view; PDFs pause ~5-10 s)"
  run "${C[@]}" up -d --no-deps --no-build --force-recreate frontend-print
  wait_container fe-print || { log "ABORT: frontend-print unhealthy. Rollback: $0 --rollback print"; exit 1; }
}

roll_renderer() {
  log "recreating renderer (resume/letter PDFs pause ~10-20 s)"
  run "${C[@]}" up -d --no-deps --no-build --force-recreate renderer
  if [[ $PRINT_MODE == netns ]]; then   # shares the renderer's netns: must follow it
    run "${C[@]}" up -d --no-deps --no-build --force-recreate frontend-print
  fi
  wait_container be-renderer || { log "ABORT: renderer unhealthy. Rollback: $0 --rollback renderer"; exit 1; }
}

roll_office() {
  log "recreating office (Word/Excel->PDF pauses ~5-10 s)"
  run "${C[@]}" up -d --no-deps --no-build --force-recreate office
  wait_container be-office || { log "ABORT: office unhealthy. Rollback: $0 --rollback office"; exit 1; }
}

cleanup() { # dry
  local dry=$1 img i c t n=0 tags
  declare -A KEEP=()
  for c in $(docker ps -aq); do KEEP[$(docker inspect -f '{{.Image}}' "$c")]=1; done
  for img in resume-builder-api resume-builder-migrate resume-builder-renderer resume-builder-office resume-builder-frontend-print; do
    for t in latest prev rollback-1 rollback-2 font; do i=$(id_of "$img:$t"); [[ -n $i ]] && KEEP[$i]=1; done
    # manual rollback tags (bookworm*, trixie-pre-*, fonts*, keep-*) are never deleted
    for t in $(docker images --format '{{.Tag}}' "$img" | grep -E '^(bookworm|trixie-pre-|fonts|keep-)' || true); do i=$(id_of "$img:$t"); [[ -n $i ]] && KEEP[$i]=1; done
    for i in $(docker images --no-trunc -q "$img" | sort -u); do
      [[ -n ${KEEP[$i]+x} ]] && continue
      tags=$(docker image inspect -f '{{join .RepoTags " "}}' "$i" 2>/dev/null || true); n=$((n+1))
      if [[ $dry == 1 ]]; then log "  WOULD DELETE ${i:7:12} ${tags:-<none>}"; continue; fi
      log "  delete ${i:7:12} ${tags:-<none>}"
      for t in $tags; do [[ $t == "$img:"* ]] && { docker rmi "$t" >/dev/null || warn "could not untag $t"; }; done
      docker image inspect "$i" >/dev/null 2>&1 && [[ -z $(docker image inspect -f '{{join .RepoTags ""}}' "$i") ]] \
        && { docker rmi "$i" >/dev/null || warn "could not delete ${i:7:12}"; }
    done
  done
  (( n == 0 )) && log "  nothing to delete"
  [[ $dry == 0 ]] && { docker buildx prune --builder devops --reserved-space 3gb -f >/dev/null 2>&1 || warn "buildx prune failed"; }
  return 0
}

if [[ $MODE == cleanup ]]; then cleanup "$DRY"; exit 0; fi

if [[ $TARGET == all ]]; then
  if [[ $PRINT_MODE == http ]]; then SVCS=(print renderer office api); else SVCS=(renderer office api); fi
else SVCS=("$TARGET"); fi
log "mode=$MODE services=${SVCS[*]} env=$ENV_FILE before: A=$(http_code 4000) B=$(http_code 4001)"

case $MODE in
  build)    for s in "${SVCS[@]}"; do tag_prev "$s"; done; do_build "${SVCS[@]}" ;;
  rollback) for s in "${SVCS[@]}"; do do_rollback_tags "$s"; done ;;
  nobuild)  : ;;
esac

for s in "${SVCS[@]}"; do
  case "$s" in
    api) roll_api ;;
    print) roll_print ;;
    renderer) roll_renderer ;;
    office) roll_office ;;
  esac
done

log "done: A=$(http_code 4000) B=$(http_code 4001) renderer=$(health_of be-renderer) office=$(health_of be-office) print=$(health_of fe-print)"
curl -s --max-time 5 http://127.0.0.1:4000/version || true; echo
[[ $MODE != rollback ]] && { cleanup "$DRY" || warn "cleanup failed (deploy itself succeeded)"; }
if (( DRY )); then log "DRY-RUN finished: nothing was changed"; else log "deploy finished OK"; fi
