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
#   ~/resume-builder-backend/be-deploy.sh [--no-build] [--skip-migrate] [--b-only] [--renderer-ref REF] [--office-ref REF]
#                                         [--follow-ref] [--tooling-ref REF] <api|print|renderer|office|all>
#   ~/resume-builder-backend/be-deploy.sh --rollback [--to TAG] <api|print|renderer|office|all>  retag :prev (or --to TAG, e.g.
#                keep-rollback-20261214) -> :latest and roll (no build). Without :prev the newest keep-rollback-* tag is used; a service
#                with no rollback point is skipped with a warning (nothing is rolled for it).
#   ~/resume-builder-backend/be-deploy.sh --cleanup-only [--dry-run]
#   --dry-run   with any mode: print every command it WOULD run (git archive, docker tag/build/up, migrate) and change nothing;
#               the pre-flight checks (Dockerfile + helpers) run for real, exit code 1 when one of them fails
#   --b-only    api: only (re)create api-b (stage A / canary), never touches api A
# Source: a FRESH git archive of the live checkouts (committed state, never the working tree):
#           (refs default to the branch checked out in each repo; nothing is pulled: git pull first)
#           backend  ~/resume-builder-backend  -> ~/cvotter-stack/build/backend-<sha7>[-t<tool7>], PER SERVICE (see "which app
#                    version" below): api+migrate at BE_REF (default: the checked-out branch); renderer and office stay at the sha their running
#                    container reports in /app/dist/version.json unless --renderer-ref/--office-ref/--follow-ref says otherwise
#           print    ~/resume-builder-frontend  ref FE_REF (default: the checked-out branch) -> ~/cvotter-stack/build/frontend-<sha7>
#         The Dockerfile is always the repo's own ./Dockerfile of the build tree (never a copy kept in ~/cvotter-stack).
#         An existing build/<name> dir is reused (a sha never changes). Nothing is ever deleted.
#         BE_GIT_SHA[_RENDERER|_OFFICE] / FE_PRINT_GIT_SHA (/version, version.json) are set from those shas.
# Layout (detected, nothing to configure):
#   setup   a server built by setup-server.sh: compose project "resume-builder", $STACK_DIR/docker-compose.yml, .env + services.env in
#           $STACK_DIR (default ~/cvotter-stack), repos next to each other (the folder of this script = the backend repo).
#   live    the staged rb-slim layout: when $STACK_DIR/stageD.vars exists it is sourced (project rb-slim, docker-compose.yml +
#           docker-compose.stage-a.yml, build dirs pinned in stage-a.vars).
# Compose file: the repo's deploy/stack/docker-compose.yml (live layout: with $STACK_DIR/docker-compose.stage-a.yml on top, project
# rb-slim; STACK_COMPOSE overrides the path). Pre-flight (the SAME in --dry-run): docker compose config must resolve every service to
# the planned <build dir>/Dockerfile, the stage + helper files must exist in the tree; a failing check makes --dry-run exit 1.
# Containers: be-api-a (:4000), be-api-b (:4001), be-renderer, be-office, fe-print.
# NEVER run deploy/deploy.sh or any old update script (they start the systemd backend on :4000 and recreate db/frontends with old names).
# Tags per image (resume-builder-{api,migrate,renderer,office,frontend-print}): latest, prev, rollback-1, rollback-2.
# =============================================================================
set -euo pipefail

PRINT_MODE=${PRINT_MODE:-http}        # http (preferred) | netns (fallback: docker-compose.print-netns.yml)
BE_REF=${BE_REF:-}                    # default: the branch checked out in the backend repo (staging on the live server)
FE_REF=${FE_REF:-}                    # default: the branch checked out in the frontend repo
RENDERER_REF=${RENDERER_REF:-live}    # live (keep the running sha) | follow (= BE_REF) | any ref/sha
OFFICE_REF=${OFFICE_REF:-live}
TOOLING_REF=${TOOLING_REF:-}          # Dockerfile/.dockerignore/docker/ source for app refs older than the repo Dockerfile
HEALTH_WAIT=${HEALTH_WAIT:-120}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
BACKEND_REPO=${BACKEND_REPO:-$SCRIPT_DIR}            # the repo this script lives in
BASE_DIR=${BASE_DIR:-$(dirname "$BACKEND_REPO")}
STACK_DIR=${STACK_DIR:-$BASE_DIR/cvotter-stack}
if [[ -f "$STACK_DIR/stageD.vars" ]]; then
  LAYOUT=live
  # shellcheck source=/dev/null
  . "$STACK_DIR/stageD.vars"    # STACK_DIR ENV_FILE SERVICES_ENV FRONTEND_DIR DATA_DIR SIGN_DIR GEOIP_DIR (its compose array C is replaced below)
  STACK_COMPOSE=${STACK_COMPOSE:-$SCRIPT_DIR/deploy/stack/docker-compose.yml}
  [[ -f $STACK_COMPOSE ]] || { echo "ERROR: $STACK_COMPOSE not found (backend branch without deploy/stack?)" >&2; exit 1; }
  # same project and overlay as stage-a.vars, but the repo compose (builds the repo Dockerfile) instead of $STACK_DIR/docker-compose.yml
  C=(docker compose -p rb-slim --project-directory "$STACK_DIR" --env-file "$ENV_FILE" --env-file "$SERVICES_ENV" -f "$STACK_COMPOSE" -f "$STACK_DIR/docker-compose.stage-a.yml")
else
  LAYOUT=setup                  # exactly what setup-server.sh creates
  FRONTEND_DIR=${FRONTEND_DIR:-$BASE_DIR/resume-builder-frontend}
  DATA_DIR=${DATA_DIR:-$BASE_DIR/resume-builder-data}
  SIGN_DIR=${SIGN_DIR:-/var/lib/rb-sign}
  GEOIP_DIR=${GEOIP_DIR:-$BACKEND_REPO/data/geoip}
  ENV_FILE=${ENV_FILE:-$STACK_DIR/.env}
  SERVICES_ENV=${SERVICES_ENV:-$STACK_DIR/services.env}
  BACKEND_DIR=${BACKEND_DIR:-$BACKEND_REPO}
  FRONTEND_PRINT_DIR=${FRONTEND_PRINT_DIR:-$FRONTEND_DIR}
  C=(docker compose --project-name resume-builder --project-directory "$STACK_DIR" --env-file "$ENV_FILE" --env-file "$SERVICES_ENV" -f "$STACK_DIR/docker-compose.yml")
fi
BE_GIT_SHA=${BE_GIT_SHA:-}; FE_PRINT_GIT_SHA=${FE_PRINT_GIT_SHA:-}
export STACK_DIR ENV_FILE SERVICES_ENV FRONTEND_DIR DATA_DIR SIGN_DIR GEOIP_DIR BACKEND_DIR FRONTEND_PRINT_DIR BE_GIT_SHA FE_PRINT_GIT_SHA
FRONTEND_REPO=$FRONTEND_DIR
# Refs default to the checked-out branch (works with setup-server.sh --branch X); detached HEAD -> HEAD. Nothing is pulled:
# run "git -C <repo> pull" first to deploy new commits.
cur_ref() { git -C "$1" symbolic-ref --short -q HEAD 2>/dev/null || echo HEAD; }
[[ -n $BE_REF ]] || BE_REF=$(cur_ref "$BACKEND_REPO")
[[ -n $FE_REF ]] || FE_REF=$(cur_ref "$FRONTEND_REPO")
BUILD_ROOT=$STACK_DIR/build
case $PRINT_MODE in
  http) ;;
  netns) C+=(-f "$STACK_DIR/docker-compose.print-netns.yml") ;;
  *) echo "PRINT_MODE must be http or netns" >&2; exit 1 ;;
esac

log()  { echo "[$(TZ=Asia/Karachi date '+%F %T PKT')] $*"; }
die()  { log "ERROR: $*"; exit 1; }
warn() { log "WARNING: $*"; }

MODE=build; DRY=0; SKIP_MIGRATE=0; B_ONLY=0; TARGET=""; ROLLBACK_TAG=""; DRYFAIL=0
while (( $# )); do
  a=$1; shift
  case "$a" in
    --no-build) MODE=nobuild ;;
    --rollback) MODE=rollback ;;
    --cleanup-only) MODE=cleanup ;;
    --dry-run) DRY=1 ;;
    --skip-migrate) SKIP_MIGRATE=1 ;;
    --b-only) B_ONLY=1 ;;
    --renderer-ref) (( $# )) || die "--renderer-ref needs a ref"; RENDERER_REF=$1; shift ;;
    --office-ref) (( $# )) || die "--office-ref needs a ref"; OFFICE_REF=$1; shift ;;
    --tooling-ref) (( $# )) || die "--tooling-ref needs a ref"; TOOLING_REF=$1; shift ;;
    --follow-ref) RENDERER_REF=follow; OFFICE_REF=follow ;;
    --to) (( $# )) || die "--to needs a tag (e.g. keep-rollback-20261214)"; ROLLBACK_TAG=$1; shift ;;
    api|print|renderer|office|all) TARGET=$a ;;
    *) die "unknown argument $a (see the header of this script)" ;;
  esac
done
[[ -z $ROLLBACK_TAG || $MODE == rollback ]] || die "--to only goes with --rollback"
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

# --- pre-flight checks: the SAME in a real run and in --dry-run (dry-run only reports: exit code 1 at the end) ---
fail() { # message
  if (( DRY )); then warn "DRY-RUN: a real run would stop here: $*"; DRYFAIL=1; else die "$*"; fi
}

# --- which app version and which Dockerfile each service is built from -----------------------------------------------
# The Dockerfile is ALWAYS the repo's own (./Dockerfile of the build tree: stages api, migrate, renderer, office; helpers in ./docker).
# Build tree of a service = git archive of its app ref. Refs per service:
#   api, migrate  BE_REF (default: the checked-out branch)
#   renderer      RENDERER_REF: live (default) = the sha in the running be-renderer's /app/dist/version.json, so a plain run never
#                 moves it; follow = BE_REF; or any ref/sha (--renderer-ref REF)
#   office        OFFICE_REF: same (--office-ref REF); --follow-ref = both renderer and office follow BE_REF
# When an app ref has no repo Dockerfile yet (older than the repo-Dockerfile commit), Dockerfile + .dockerignore + docker/ are laid over
# its archive from TOOLING_REF (default: HEAD of the repo this script lives in; --tooling-ref REF) and the build dir is named
# build/backend-<app7>-t<tool7>. A ref that carries its own repo Dockerfile is built exactly as it is (build/backend-<app7>).
declare -A PLAN_SHA=() PLAN_TOOL=() PLAN_DIR=() EXPORTED=()
TOOL_SHA=""
is_repo_tree() { # sha -> has the multi-stage Dockerfile + helpers
  git -C "$BACKEND_REPO" show "$1:Dockerfile" 2>/dev/null | grep -qE '^FROM .* AS renderer( |$)' \
    && git -C "$BACKEND_REPO" cat-file -e "$1:docker/renderer-entrypoint.sh" 2>/dev/null
}
live_sha() { # service (renderer|office) -> full sha from the running container's version.json
  docker exec "$(ctr_of "$1")" cat /app/dist/version.json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["sha"])' 2>/dev/null || true
}
plan_backend() { # services (api migrate renderer office): fills PLAN_*, exports the per-service build dirs and shas
  local svc ref why sha tool dir v
  if [[ -z $TOOL_SHA ]]; then
    v=${TOOLING_REF:-$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null || true)}
    TOOL_SHA=$(git -C "$BACKEND_REPO" rev-parse --verify --quiet "$v^{commit}" 2>/dev/null) || TOOL_SHA=""
  fi
  for svc in "$@"; do
    case $svc in
      renderer|office)
        v=$RENDERER_REF; [[ $svc == office ]] && v=$OFFICE_REF
        case $v in
          follow) ref=$BE_REF; why="follows BE_REF" ;;
          live)   ref=$(live_sha "$svc")
                  if [[ -n $ref ]]; then why="live: kept at the version.json sha of $(ctr_of "$svc")"
                  else ref=$BE_REF; why="no running $(ctr_of "$svc") to read: BE_REF"; warn "$svc: cannot read the live version.json, using BE_REF $BE_REF"; fi ;;
          *)      ref=$v; why="explicit ref" ;;
        esac ;;
      *) ref=$BE_REF; why="BE_REF" ;;
    esac
    sha=$(git -C "$BACKEND_REPO" rev-parse --verify --quiet "$ref^{commit}") || die "$BACKEND_REPO: ref '$ref' ($svc) not found"
    tool=""
    if ! is_repo_tree "$sha"; then
      [[ -n $TOOL_SHA ]] && is_repo_tree "$TOOL_SHA" || die "$svc: $ref has no repo Dockerfile and TOOLING_REF has none either: pass --tooling-ref <branch with the Dockerfile>"
      tool=$TOOL_SHA
    fi
    dir=$BUILD_ROOT/backend-${sha:0:7}${tool:+-t${tool:0:7}}
    PLAN_SHA[$svc]=$sha; PLAN_TOOL[$svc]=$tool; PLAN_DIR[$svc]=$dir
    log "plan $svc: app ${sha:0:7} ($why)$([[ -n $tool ]] && echo ", Dockerfile/docker from ${tool:0:7}") -> $dir"
  done
  # compose variables: api+migrate share BACKEND_DIR / BE_GIT_SHA; renderer and office have their own
  if [[ -n ${PLAN_DIR[api]:-} ]]; then BACKEND_DIR=${PLAN_DIR[api]}; BE_GIT_SHA=${PLAN_SHA[api]}; fi
  if [[ -n ${PLAN_DIR[renderer]:-} ]]; then BACKEND_DIR_RENDERER=${PLAN_DIR[renderer]}; BE_GIT_SHA_RENDERER=${PLAN_SHA[renderer]}; export BACKEND_DIR_RENDERER BE_GIT_SHA_RENDERER; fi
  if [[ -n ${PLAN_DIR[office]:-} ]]; then BACKEND_DIR_OFFICE=${PLAN_DIR[office]}; BE_GIT_SHA_OFFICE=${PLAN_SHA[office]}; export BACKEND_DIR_OFFICE BE_GIT_SHA_OFFICE; fi
  export BACKEND_DIR BE_GIT_SHA
}
export_backend() { # svc: git archive of the app sha (+ the tooling overlay) into PLAN_DIR[svc]; reused if present
  local svc=$1 sha=${PLAN_SHA[$1]} tool=${PLAN_TOOL[$1]} dir=${PLAN_DIR[$1]}
  [[ -z ${EXPORTED[$dir]:-} ]] || return 0
  EXPORTED[$dir]=1
  if [[ -f $dir/Dockerfile ]]; then log "backend: reusing $dir"; return 0; fi
  log "backend: git archive ${sha:0:7}$([[ -n $tool ]] && echo " + Dockerfile/.dockerignore/docker from ${tool:0:7}") -> $dir"
  if (( DRY )); then
    log "DRY-RUN would run: git -C $BACKEND_REPO archive ${sha:0:7} | tar -x -C $dir"
    [[ -z $tool ]] || log "DRY-RUN would run: git -C $BACKEND_REPO archive ${tool:0:7} Dockerfile .dockerignore docker | tar -x -C $dir"
    return 0
  fi
  [[ ! -e "$dir.tmp" ]] || die "leftover $dir.tmp from a failed export: inspect it and remove it by hand"
  mkdir -p "$dir.tmp" && git -C "$BACKEND_REPO" archive "$sha" | tar -x -C "$dir.tmp" \
    && { [[ -z $tool ]] || git -C "$BACKEND_REPO" archive "$tool" Dockerfile .dockerignore docker | tar -x -C "$dir.tmp"; } \
    && mv "$dir.tmp" "$dir" || die "export of $svc failed (left $dir.tmp for inspection)"
}

# What docker compose will really build for a service: "context<TAB>dockerfile" (absolute paths); nothing if config fails.
compose_build_of() { # service
  "${C[@]}" --profile tools config --format json 2>/dev/null | python3 -c '
import json, os, sys
b = (json.load(sys.stdin).get("services", {}).get(sys.argv[1], {}).get("build") or {})
ctx = b.get("context", "")
df = b.get("dockerfile") or "Dockerfile"
print(ctx + "\t" + (df if os.path.isabs(df) else os.path.join(ctx, df)))' "$1" 2>/dev/null || true
}
check_build_inputs() { # services (api migrate renderer office); needs plan_backend first
  local svc ctx df want src
  for svc in "$@"; do
    want=${PLAN_DIR[$svc]}; src=${PLAN_TOOL[$svc]:-${PLAN_SHA[$svc]}}
    IFS=$'\t' read -r ctx df <<<"$(compose_build_of "$svc")" || true
    if [[ -z $df ]]; then fail "cannot resolve what compose builds for $svc (docker compose config failed)"; continue; fi
    log "check: compose builds $svc from $df (context $ctx)"
    if [[ $df != "$want/Dockerfile" || $ctx != "$want" ]]; then
      fail "compose builds $svc from $df, expected $want/Dockerfile: this compose file is not the repo-Dockerfile one with per-service build dirs (use deploy/stack/docker-compose.yml)"; continue
    fi
    git -C "$BACKEND_REPO" show "$src:Dockerfile" 2>/dev/null | grep -qE "^FROM .* AS $svc( |$)" || { fail "Dockerfile @ ${src:0:7} has no stage '$svc'"; continue; }
    case $svc in
      renderer) git -C "$BACKEND_REPO" cat-file -e "$src:docker/renderer-entrypoint.sh" 2>/dev/null || fail "docker/renderer-entrypoint.sh missing @ ${src:0:7}" ;;
      office)   { git -C "$BACKEND_REPO" cat-file -e "$src:docker/rb-soffice.sh" && git -C "$BACKEND_REPO" cat-file -e "$src:docker/fontconfig-urdu.conf"; } 2>/dev/null \
                  || fail "docker/rb-soffice.sh or docker/fontconfig-urdu.conf missing @ ${src:0:7}" ;;
    esac
  done
}

build_list() { # service names -> compose services to build (BUILD_LIST) and the backend ones among them (BACKEND_LIST)
  local s
  BUILD_LIST=(); BACKEND_LIST=()
  for s in "$@"; do
    case "$s" in api) BUILD_LIST+=(api migrate) ;; print) BUILD_LIST+=(frontend-print) ;; *) BUILD_LIST+=("$s") ;; esac
  done
  for s in "${BUILD_LIST[@]}"; do [[ $s == frontend-print ]] || BACKEND_LIST+=("$s"); done
}
# Plan + pre-flight, before anything is tagged or exported (same code in --dry-run and a real run).
preflight_build() { # service names
  build_list "$@"
  if (( ${#BACKEND_LIST[@]} )); then plan_backend "${BACKEND_LIST[@]}"; check_build_inputs "${BACKEND_LIST[@]}"; fi
}

do_build() { # service names (preflight_build ran already)
  local list=() s bsv=()
  build_list "$@"; list=("${BUILD_LIST[@]}"); bsv=("${BACKEND_LIST[@]}")
  (( DRY )) || mkdir -p "$BUILD_ROOT"
  if [[ " ${list[*]} " == *" frontend-print "* ]]; then
    [[ $PRINT_MODE == http ]] || die "print is built only in PRINT_MODE=http (netns uses the public frontend image)"
    export_ref "$FRONTEND_REPO" "$FE_REF" frontend; FRONTEND_PRINT_DIR=$EXPORT_DIR; FE_PRINT_GIT_SHA=$EXPORT_SHA
    export FRONTEND_PRINT_DIR FE_PRINT_GIT_SHA
    log "print view from $FRONTEND_PRINT_DIR @ ${FE_PRINT_GIT_SHA:0:7}"
  fi
  for s in "${bsv[@]}"; do export_backend "$s"; done
  log "building ${list[*]}"
  run "${C[@]}" --profile tools build "${list[@]}"
}

# Rollback point of an image: --to TAG if given, else :prev, else the newest keep-rollback-* tag. Prints the tag (nothing if none).
rollback_src() { # image
  local img=$1 t
  if [[ -n $ROLLBACK_TAG ]]; then docker image inspect "$img:$ROLLBACK_TAG" >/dev/null 2>&1 && echo "$ROLLBACK_TAG"; return 0; fi
  if docker image inspect "$img:prev" >/dev/null 2>&1; then echo prev; return 0; fi
  t=$(docker images --format '{{.CreatedAt}}|{{.Tag}}' "$img" 2>/dev/null | grep -E '\|keep-rollback-' | sort -r | head -1 | cut -d'|' -f2 || true)
  [[ -n $t ]] && echo "$t"
  return 0
}
# Retags the rollback point(s) of one service as :latest. Returns 1 (and changes nothing) when the service's main image has none.
do_rollback_tags() { # service
  local img src first=1 plan=()
  for img in $(images_for "$1"); do
    src=$(rollback_src "$img")
    if [[ -z $src ]]; then
      (( first )) && { warn "$1: no rollback point for $img (no :prev, no keep-rollback-* tag${ROLLBACK_TAG:+, no :$ROLLBACK_TAG}); $1 is skipped"; return 1; }
      warn "$img: no rollback point; left as it is"; first=0; continue
    fi
    first=0; plan+=("$img:$src")
  done
  for img in "${plan[@]}"; do run docker tag "$img" "${img%%:*}:latest"; log "${img%%:*}: :${img##*:} -> :latest"; done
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
    # manual/pinned tags (bookworm*, trixie-pre-*, fonts*, keep-*, slim-*) are never deleted; nor is any image a container uses
    for t in $(docker images --format '{{.Tag}}' "$img" | grep -E '^(bookworm|trixie-pre-|fonts|keep-|slim-)' || true); do i=$(id_of "$img:$t"); [[ -n $i ]] && KEEP[$i]=1; done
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
log "layout=$LAYOUT mode=$MODE services=${SVCS[*]} env=$ENV_FILE before: A=$(http_code 4000) B=$(http_code 4001)"

case $MODE in
  build)    preflight_build "${SVCS[@]}"
            for s in "${SVCS[@]}"; do tag_prev "$s"; done; do_build "${SVCS[@]}" ;;
  rollback) RB=(); for s in "${SVCS[@]}"; do do_rollback_tags "$s" && RB+=("$s"); done
            SVCS=("${RB[@]}")
            if (( ${#SVCS[@]} == 0 )); then log "nothing to roll back: none of the requested services has a rollback point"; (( DRY )) && exit 0; exit 1; fi
            log "rolling back: ${SVCS[*]}" ;;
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
if (( DRY )); then
  if (( DRYFAIL )); then log "DRY-RUN finished: nothing was changed, but a pre-flight check FAILED (see above): a real run would stop"; exit 1; fi
  log "DRY-RUN finished: nothing was changed, all pre-flight checks passed"
else log "deploy finished OK"; fi
