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
#                                         [--print-ref REF] [--follow-ref] [--tooling-ref REF] [--be-ref REF] [--fe-ref REF]
#                                         [--yes] <api|print|renderer|office|all>
#                the plan prints every service's ref, sha and where it came from; when api would be built from a ref other than
#                staging that came only from the checked-out branch (no BE_REF / --be-ref), a loud warning is printed and a real
#                run asks you to type yes (or needs --yes)
#                print (fe-print) stays at the sha the running fe-print reports (/app/public/version.json) unless --print-ref REF;
#                --follow-ref = renderer, office AND print follow BE_REF / FE_REF
#   ~/resume-builder-backend/be-deploy.sh --rollback [--to TAG] <api|print|renderer|office|all>  retag one CONSISTENT rollback
#                point -> :latest and roll (no build). Without --to: the first of :prev, then keep-rollback-* (newest name first) that
#                exists for EVERY selected service and has the same OS base (debian codename / alpine) as the running image; if none
#                exists the rollback is REFUSED (exit 1, also in --dry-run) and the available tags are listed. --to TAG uses exactly
#                that tag (any base); services without it are NOT rolled (loud warning).
#   ~/resume-builder-backend/be-deploy.sh --cleanup-only [--dry-run]
#   --no-cleanup  with any deploy: skip the post-deploy image cleanup and buildx prune (tests on a shared host)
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
#   stack   the repo layout written by deploy/stack/setup-server.sh: <base>/stack/layout.env exists (<base> = the folder above
#           this repo, or RB_LAYOUT=/path/layout.env). Paths, project (default cvotter), networks, container names and ports
#           all come from layout.env; compose = deploy/stack/docker-compose.yml of THIS repo; every "up" goes through
#           stack-lib.sh rb_up (refuses if the app config could touch db/redis; checks db/redis id+StartedAt before/after).
#   live    the legacy rb-slim layout: when $STACK_DIR/stageD.vars exists (default ~/cvotter-stack) it is sourced (project
#           rb-slim, deploy/stack/legacy/docker-compose.rb-slim.yml). DORMANT: the live server was adopted on 2026-12-14 and
#           deploy/stack/legacy/ was removed, so this layout only works if STACK_COMPOSE points at a compose file.
# Compose file: the repo's deploy/stack/docker-compose.yml (old live layout: deploy/stack/legacy/docker-compose.rb-slim.yml, removed, project
# rb-slim; STACK_COMPOSE overrides the path). Pre-flight (the SAME in --dry-run): docker compose config must resolve every service to
# the planned <build dir>/Dockerfile, the stage + helper files must exist in the tree; a failing check makes --dry-run exit 1.
# Containers: be-api-a (:$API_A_PORT), be-api-b (:$API_B_PORT), be-renderer, be-office, fe-print.
# Tags per image (resume-builder-{api,migrate,renderer,office,frontend-print}): latest, prev, rollback-1, rollback-2.
# =============================================================================
set -euo pipefail

PRINT_MODE=${PRINT_MODE:-http}        # http (preferred) | netns (fallback: docker-compose.print-netns.yml)
# where each ref came from (shown in the plan): env, flag, checked-out branch, default
SRC_BE=${BE_REF:+env BE_REF}; SRC_FE=${FE_REF:+env FE_REF}
SRC_RENDERER=${RENDERER_REF:+env RENDERER_REF}; SRC_OFFICE=${OFFICE_REF:+env OFFICE_REF}; SRC_PRINT=${PRINT_REF:+env PRINT_REF}
SRC_RENDERER=${SRC_RENDERER:-default}; SRC_OFFICE=${SRC_OFFICE:-default}; SRC_PRINT=${SRC_PRINT:-default}
BE_REF=${BE_REF:-}                    # default: the branch checked out in the backend repo (staging on the live server)
FE_REF=${FE_REF:-}                    # default: the branch checked out in the frontend repo
RENDERER_REF=${RENDERER_REF:-live}    # live (keep the running sha) | follow (= BE_REF) | any ref/sha
OFFICE_REF=${OFFICE_REF:-live}
PRINT_REF=${PRINT_REF:-live}          # fe-print: live (keep the running sha) | follow (= FE_REF) | any frontend ref/sha
TOOLING_REF=${TOOLING_REF:-}          # Dockerfile/.dockerignore/docker/ source for app refs older than the repo Dockerfile
HEALTH_WAIT=${HEALTH_WAIT:-120}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
BACKEND_REPO=${BACKEND_REPO:-$SCRIPT_DIR}            # the repo this script lives in
BASE_DIR=${BASE_DIR:-$(dirname "$BACKEND_REPO")}
RB_LAYOUT=${RB_LAYOUT:-$BASE_DIR/stack/layout.env}
CTR_PREFIX=""; API_A_PORT=4000; API_B_PORT=4001
if [[ -f "$RB_LAYOUT" ]]; then
  LAYOUT=stack
  # shellcheck source=deploy/stack/stack-lib.sh
  . "$SCRIPT_DIR/deploy/stack/stack-lib.sh"
  rb_load_layout "$RB_LAYOUT" || exit 1
  # shellcheck disable=SC2034  # read by stack-lib.sh (rb_load_layout)
  RB_COMPOSE_FILE=$SCRIPT_DIR/deploy/stack/docker-compose.yml   # this repo's compose (what is being deployed)
  rb_load_layout "$RB_LAYOUT" || exit 1
  [[ "$BACKEND_DIR" -ef "$BACKEND_REPO" ]] || echo "WARNING: layout BACKEND_DIR=$BACKEND_DIR is not this repo ($BACKEND_REPO)" >&2
  BACKEND_DIR=$BACKEND_REPO
  C=("${RB_C[@]}")
else
  STACK_DIR=${STACK_DIR:-$BASE_DIR/cvotter-stack}
  if [[ -f "$STACK_DIR/stageD.vars" ]]; then
    LAYOUT=live
    # shellcheck source=/dev/null
    . "$STACK_DIR/stageD.vars"    # STACK_DIR ENV_FILE SERVICES_ENV FRONTEND_DIR DATA_DIR SIGN_DIR GEOIP_DIR (its compose array C is replaced below)
    STACK_COMPOSE=${STACK_COMPOSE:-$SCRIPT_DIR/deploy/stack/legacy/docker-compose.rb-slim.yml}
    [[ -f $STACK_COMPOSE ]] || { echo "ERROR: $STACK_COMPOSE not found" >&2; exit 1; }
    # project rb-slim (the legacy compose names it, no db/redis in it; deploy/stack/legacy/ is removed: set STACK_COMPOSE)
    C=(docker compose -p rb-slim --project-directory "$STACK_DIR" --env-file "$ENV_FILE" --env-file "$SERVICES_ENV" -f "$STACK_COMPOSE")
  else
    echo "ERROR: no layout: neither $RB_LAYOUT (run deploy/stack/setup-server.sh) nor $STACK_DIR/stageD.vars (legacy)" >&2; exit 1
  fi
fi
BE_GIT_SHA=${BE_GIT_SHA:-}; FE_PRINT_GIT_SHA=${FE_PRINT_GIT_SHA:-}
export STACK_DIR ENV_FILE SERVICES_ENV FRONTEND_DIR DATA_DIR SIGN_DIR GEOIP_DIR BACKEND_DIR FRONTEND_PRINT_DIR BE_GIT_SHA FE_PRINT_GIT_SHA
FRONTEND_REPO=$FRONTEND_DIR
# Refs default to the checked-out branch (works with setup-server.sh --branch X); detached HEAD -> HEAD. Nothing is pulled:
# run "git -C <repo> pull" first to deploy new commits.
short_ref() { if [[ $1 =~ ^[0-9a-f]{40}$ ]]; then echo "${1:0:7}"; else echo "$1"; fi; }   # full sha -> 7 chars, names as they are
cur_ref() { git -C "$1" symbolic-ref --short -q HEAD 2>/dev/null || echo HEAD; }
[[ -n $BE_REF ]] || { BE_REF=$(cur_ref "$BACKEND_REPO"); SRC_BE="checked-out branch of $BACKEND_REPO"; }
[[ -n $FE_REF ]] || { FE_REF=$(cur_ref "$FRONTEND_REPO"); SRC_FE="checked-out branch of $FRONTEND_REPO"; }
BUILD_ROOT=$STACK_DIR/build
case $PRINT_MODE in
  http) ;;
  netns) C+=(-f "$STACK_DIR/docker-compose.print-netns.yml") ;;
  *) echo "PRINT_MODE must be http or netns" >&2; exit 1 ;;
esac

log()  { echo "[$(TZ=Asia/Karachi date '+%F %T PKT')] $*"; }
die()  { log "ERROR: $*"; exit 1; }
warn() { log "WARNING: $*"; }

NO_CLEANUP=${NO_CLEANUP:-0}   # --no-cleanup: skip the post-deploy image cleanup + buildx prune (sandbox/test runs on a shared host)
MODE=build; DRY=0; SKIP_MIGRATE=0; B_ONLY=0; TARGET=""; ROLLBACK_TAG=""; DRYFAIL=0; YES=0
while (( $# )); do
  a=$1; shift
  case "$a" in
    --no-build) MODE=nobuild ;;
    --rollback) MODE=rollback ;;
    --cleanup-only) MODE=cleanup ;;
    --no-cleanup) NO_CLEANUP=1 ;;
    --dry-run) DRY=1 ;;
    --skip-migrate) SKIP_MIGRATE=1 ;;
    --b-only) B_ONLY=1 ;;
    --renderer-ref) (( $# )) || die "--renderer-ref needs a ref"; RENDERER_REF=$1; SRC_RENDERER="flag --renderer-ref"; shift ;;
    --office-ref) (( $# )) || die "--office-ref needs a ref"; OFFICE_REF=$1; SRC_OFFICE="flag --office-ref"; shift ;;
    --be-ref) (( $# )) || die "--be-ref needs a ref"; BE_REF=$1; SRC_BE="flag --be-ref"; shift ;;
    --fe-ref) (( $# )) || die "--fe-ref needs a ref"; FE_REF=$1; SRC_FE="flag --fe-ref"; shift ;;
    --yes) YES=1 ;;
    --tooling-ref) (( $# )) || die "--tooling-ref needs a ref"; TOOLING_REF=$1; shift ;;
    --follow-ref) RENDERER_REF=follow; OFFICE_REF=follow; PRINT_REF=follow; SRC_RENDERER="flag --follow-ref"; SRC_OFFICE=$SRC_RENDERER; SRC_PRINT=$SRC_RENDERER ;;
    --print-ref) (( $# )) || die "--print-ref needs a ref"; PRINT_REF=$1; SRC_PRINT="flag --print-ref"; shift ;;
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

LOCK=/tmp/be-deploy.lock; if [[ $LAYOUT == stack ]]; then mkdir -p "$STACK_DIR/run"; LOCK=$STACK_DIR/run/be-deploy.lock; fi
if (( DRY == 0 )); then exec 9>"$LOCK"; flock -n 9 || die "another be-deploy.sh is already running"; fi
if [[ $LAYOUT == stack ]] && (( DRY == 0 )); then
  pending=$(rb_adopt_pending); [[ -z $pending ]] || die "an adoption or restore is unresolved ($pending): run deploy/stack/adopt.sh --layout $RB_LAYOUT --recover first"
fi

run() { if (( DRY )); then log "DRY-RUN would run: $*"; else "$@"; fi; }
# cup SERVICE: recreate one service. stack layout: guarded rb_up (never db/redis; db/redis id+StartedAt checked before/after)
cup() {
  if [[ $LAYOUT == stack ]]; then
    if (( DRY )); then rb_up --dry --force-recreate "$1" | while read -r l; do log "$l"; done; return 0; fi
    rb_up --force-recreate "$1"
  else
    run "${C[@]}" up -d --no-deps --no-build --force-recreate "$1"
  fi
}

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
  case "$1" in api) echo "${CTR_PREFIX}be-api-a" ;; api-b) echo "${CTR_PREFIX}be-api-b" ;; renderer) echo "${CTR_PREFIX}be-renderer" ;; office) echo "${CTR_PREFIX}be-office" ;; print) echo "${CTR_PREFIX}fe-print" ;; esac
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
declare -A PLAN_SHA=() PLAN_TOOL=() PLAN_DIR=() EXPORTED=() PLAN_FROM_BE=()
PRINT_FROM_FE=""
TOOL_SHA=""
is_repo_tree() { # sha -> has the multi-stage Dockerfile + helpers
  local df; df=$(git -C "$BACKEND_REPO" show "$1:Dockerfile" 2>/dev/null || true)   # captured: no grep -q on a pipe (SIGPIPE + pipefail)
  grep -qE '^FROM .* AS renderer( |$)' <<<"$df" \
    && git -C "$BACKEND_REPO" cat-file -e "$1:docker/renderer-entrypoint.sh" 2>/dev/null
}
live_sha() { # service (renderer|office) -> full sha from the running container's version.json
  docker exec "$(ctr_of "$1")" cat /app/dist/version.json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["sha"])' 2>/dev/null || true
}
plan_backend() { # services (api migrate renderer office): fills PLAN_*, exports the per-service build dirs and shas
  local svc ref why sha tool dir v src
  if [[ -z $TOOL_SHA ]]; then
    v=${TOOLING_REF:-$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null || true)}
    TOOL_SHA=$(git -C "$BACKEND_REPO" rev-parse --verify --quiet "$v^{commit}" 2>/dev/null) || TOOL_SHA=""
  fi
  for svc in "$@"; do
    case $svc in
      renderer|office)
        v=$RENDERER_REF; src=$SRC_RENDERER; [[ $svc == office ]] && { v=$OFFICE_REF; src=$SRC_OFFICE; }
        case $v in
          follow) ref=$BE_REF; why="follows BE_REF ($SRC_BE); ${svc^^}_REF=follow from $src" ;;
          live)   ref=$(live_sha "$svc")
                  if [[ -n $ref ]]; then why="live version.json of $(ctr_of "$svc"); ${svc^^}_REF=live from $src"
                  else ref=$BE_REF; why="no running $(ctr_of "$svc") to read, so BE_REF ($SRC_BE)"; warn "$svc: cannot read the live version.json, using BE_REF $BE_REF"; fi ;;
          *)      ref=$v; why="${svc^^}_REF from $src" ;;
        esac ;;
      *) ref=$BE_REF; why="BE_REF from $SRC_BE" ;;
    esac
    [[ $ref == "$BE_REF" && $why == *BE_REF* ]] && PLAN_FROM_BE[$svc]=1
    sha=$(git -C "$BACKEND_REPO" rev-parse --verify --quiet "$ref^{commit}") || die "$BACKEND_REPO: ref '$ref' ($svc) not found"
    tool=""
    if ! is_repo_tree "$sha"; then
      [[ -n $TOOL_SHA ]] && is_repo_tree "$TOOL_SHA" || die "$svc: $ref has no repo Dockerfile and TOOLING_REF has none either: pass --tooling-ref <branch with the Dockerfile>"
      tool=$TOOL_SHA
    fi
    dir=$BUILD_ROOT/backend-${sha:0:7}${tool:+-t${tool:0:7}}
    PLAN_SHA[$svc]=$sha; PLAN_TOOL[$svc]=$tool; PLAN_DIR[$svc]=$dir
    log "plan $svc: ref $(short_ref "$ref") = ${sha:0:7} [$why]$([[ -n $tool ]] && echo ", Dockerfile/docker from ${tool:0:7}") -> $dir"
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
  local svc ctx df want src dfc
  for svc in "$@"; do
    want=${PLAN_DIR[$svc]}; src=${PLAN_TOOL[$svc]:-${PLAN_SHA[$svc]}}
    IFS=$'\t' read -r ctx df <<<"$(compose_build_of "$svc")" || true
    if [[ -z $df ]]; then fail "cannot resolve what compose builds for $svc (docker compose config failed)"; continue; fi
    log "check: compose builds $svc from $df (context $ctx)"
    if [[ $df != "$want/Dockerfile" || $ctx != "$want" ]]; then
      fail "compose builds $svc from $df, expected $want/Dockerfile: this compose file is not the repo-Dockerfile one with per-service build dirs (use deploy/stack/docker-compose.yml)"; continue
    fi
    dfc=$(git -C "$BACKEND_REPO" show "$src:Dockerfile" 2>/dev/null || true)
    grep -qE "^FROM .* AS $svc( |$)" <<<"$dfc" || { fail "Dockerfile @ ${src:0:7} has no stage '$svc'"; continue; }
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
  if [[ " ${BUILD_LIST[*]} " == *" frontend-print "* ]]; then plan_print; fi
  if (( ${#BACKEND_LIST[@]} )); then plan_backend "${BACKEND_LIST[@]}"; check_build_inputs "${BACKEND_LIST[@]}"; fi
  # any service whose ref came ONLY from a checked-out branch that is not staging (api/migrate, followed renderer/office, print)
  local acc=() bacc=() s
  if [[ $BE_REF != staging && $SRC_BE == checked-out* ]]; then
    for s in "${BACKEND_LIST[@]}"; do if [[ -n ${PLAN_FROM_BE[$s]:-} ]]; then bacc+=("$s"); fi; done
  fi
  if (( ${#bacc[@]} )); then
    warn "!!! ${bacc[*]} would be built from '$BE_REF', NOT staging. It came from the $SRC_BE, not from BE_REF/--be-ref."; acc+=("${bacc[@]}")
  fi
  if [[ -n $PRINT_FROM_FE && $FE_REF != staging && $SRC_FE == checked-out* ]]; then
    warn "!!! frontend-print would be built from '$FE_REF', NOT staging. It came from the $SRC_FE, not from FE_REF/--fe-ref/--print-ref."; acc+=(frontend-print)
  fi
  if (( ${#acc[@]} )); then
    warn "!!! Wrong checkout? Live deploys run from the staging checkouts. To mean it, set the ref explicitly (BE_REF/--be-ref, FE_REF/--fe-ref, --renderer-ref/--office-ref/--print-ref)."
    confirm_or_die "build ${acc[*]} from non-staging refs"
  fi
}
# Real runs: type "yes" (or pass --yes); --dry-run only reports.
confirm_or_die() { # what
  if (( DRY )); then warn "DRY-RUN: a real run would ask you to type yes here (or need --yes)"; return 0; fi
  if (( YES )); then log "--yes given: continuing ($1)"; return 0; fi
  [[ -t 0 ]] || die "not confirmed ($1): no terminal to ask; pass --yes or set the ref explicitly. Nothing was changed."
  local ans; read -r -p "Type yes to $1: " ans
  [[ $ans == yes ]] || die "not confirmed; nothing was changed"
}
# fe-print app ref: the sha the running fe-print reports, unless --print-ref / --follow-ref. Sets PRINT_BUILD_REF.
plan_print() {
  local v why
  case $PRINT_REF in
    follow) v=$FE_REF; why="follows FE_REF ($SRC_FE); PRINT_REF=follow from $SRC_PRINT" ;;
    live)   v=$(docker exec "${CTR_PREFIX}fe-print" cat /app/public/version.json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["sha"])' 2>/dev/null || true)
            if [[ -n $v ]]; then why="live version.json of fe-print; PRINT_REF=live from $SRC_PRINT"
            else v=$FE_REF; why="no running fe-print to read, so FE_REF ($SRC_FE)"; warn "print: cannot read the live fe-print version.json, using FE_REF $FE_REF"; fi ;;
    *)      v=$PRINT_REF; why="PRINT_REF from $SRC_PRINT" ;;
  esac
  local sha
  sha=$(git -C "$FRONTEND_REPO" rev-parse --verify --quiet "$v^{commit}") || die "$FRONTEND_REPO: print ref '$v' not found"
  PRINT_BUILD_REF=$v
  [[ $v == "$FE_REF" && $why == *FE_REF* ]] && PRINT_FROM_FE=1
  log "plan frontend-print: ref $(short_ref "$v") = ${sha:0:7} [$why]"
}

do_build() { # service names (preflight_build ran already)
  local list=() s bsv=()
  build_list "$@"; list=("${BUILD_LIST[@]}"); bsv=("${BACKEND_LIST[@]}")
  (( DRY )) || mkdir -p "$BUILD_ROOT"
  if [[ " ${list[*]} " == *" frontend-print "* ]]; then
    [[ $PRINT_MODE == http ]] || die "print is built only in PRINT_MODE=http (netns uses the public frontend image)"
    export_ref "$FRONTEND_REPO" "${PRINT_BUILD_REF:-$FE_REF}" frontend; FRONTEND_PRINT_DIR=$EXPORT_DIR; FE_PRINT_GIT_SHA=$EXPORT_SHA
    export FRONTEND_PRINT_DIR FE_PRINT_GIT_SHA
    log "print view from $FRONTEND_PRINT_DIR @ ${FE_PRINT_GIT_SHA:0:7}"
  fi
  for s in "${bsv[@]}"; do export_backend "$s"; done
  log "building ${list[*]}"
  run "${C[@]}" --profile tools build "${list[@]}"
}

# --- rollback: one consistent tag for every selected service ---
main_image() { case $1 in api) echo resume-builder-api ;; renderer) echo resume-builder-renderer ;; office) echo resume-builder-office ;; print) echo resume-builder-frontend-print ;; esac; }
# OS base of an image from its layer history: debian codename (trixie, bookworm, ...) or alpine-<version>; empty if unknown
os_of() { local h; h=$(docker history --no-trunc --format '{{.CreatedBy}}' "$1" 2>/dev/null || true); grep -m1 -oE "out/ '[a-z]+'|alpine-minirootfs-[0-9]+[.][0-9]+" <<<"$h" | sed -n "1{s/'//g;s#^out/ ##;p}" || true; }
img_desc() { docker image inspect -f '{{.Id}} {{.Created}}' "$1" 2>/dev/null | awk '{print substr($1,8,12), "created", substr($2,1,16) "Z"}'; }
# Sets RB_TAG to the first candidate (prev, then keep-rollback-* newest name first) present for ALL services with the running OS base.
# Sets RB_TAG. Order: :prev first (the image the last deploy replaced), then keep-rollback-* tags present on ALL selected services,
# newest IMAGE first (by the oldest .Created among the services' images for that tag; tie: tag name). Skips tags whose OS base differs.
os_differs() { local a b; a=$(os_of "$1"); b=$(os_of "$2"); [[ -n $a && -n $b && $a != "$b" ]]; }   # unknown OS never blocks
created_of() { docker image inspect -f '{{.Created}}' "$1" 2>/dev/null || true; }
choose_rollback_tag() { # services...
  local t s img cur ok c oldest lines=()
  RB_TAG=""
  for t in $(for s in "$@"; do docker images --format '{{.Tag}}' "$(main_image "$s")" 2>/dev/null; done | { grep -E '^keep-rollback-' || true; } | sort -u); do
    oldest=""
    for s in "$@"; do
      c=$(created_of "$(main_image "$s"):$t")
      if [[ -z $c ]]; then oldest=""; log "rollback candidate :$t: not on all selected services ($s has none)"; break; fi
      [[ -z $oldest || $c < "$oldest" ]] && oldest=$c
    done
    [[ -n $oldest ]] && lines+=("$oldest $t")
  done
  local cands=(prev)
  while read -r c t; do [[ -n $t ]] && cands+=("$t"); done < <(printf '%s\n' "${lines[@]}" | sort -r -k1,1 -k2,2)
  log "rollback candidates in order: ${cands[*]} (:prev first, then keep-rollback-* by image creation time, newest first)"
  for t in "${cands[@]}"; do
    ok=1
    for s in "$@"; do
      img=$(main_image "$s")
      if [[ -z $(id_of "$img:$t") ]]; then ok=0; break; fi
      cur=$(running_image "$s"); [[ -n $cur ]] || cur=$img:latest
      if os_differs "$img:$t" "$cur"; then
        warn "candidate :$t skipped: $img:$t is on '$(os_of "$img:$t")', the running $s on '$(os_of "$cur")' (name it with --to to force)"; ok=0; break
      fi
    done
    if (( ok )); then
      RB_TAG=$t
      log "rollback choice: :$t ($([[ $t == prev ]] && echo "the image the last deploy replaced" || echo "newest keep-rollback-* image present on all of $* with the running OS base"))"
      return 0
    fi
  done
  return 0
}
list_rollback_points() { # services...
  local s img t
  for s in "$@"; do
    img=$(main_image "$s")
    log "  $s ($img): $(docker images --format '{{.Tag}}' "$img" 2>/dev/null | grep -E '^(prev|rollback-[12]|keep-)' | tr '\n' ' ' || true)"
  done
}
# Retags image(s) of one service from :$RB_TAG to :latest (migrate: only if it has the tag).
do_rollback_tags() { # service
  local img
  for img in $(images_for "$1"); do
    if [[ -z $(id_of "$img:$RB_TAG") ]]; then warn "$img has no :$RB_TAG: left as it is"; continue; fi
    log "$img: :$RB_TAG ($(img_desc "$img:$RB_TAG"), $(os_of "$img:$RB_TAG")) -> :latest"
    run docker tag "$img:$RB_TAG" "$img:latest"
  done
}

roll_api() {
  if [[ $MODE == build && $SKIP_MIGRATE == 0 ]]; then
    log "migrate: prisma migrate deploy (one-off container)"
    if [[ $LAYOUT == stack ]]; then rb_data_ready 60 || die "db/redis not healthy; nothing was restarted"; rb_guard || die "guard refused"; fi
    run "${C[@]}" --profile tools run --rm --no-deps migrate || die "migration failed; nothing was restarted"
  fi
  # B first: it is the backup (stage A: the canary). Needs A (or the old systemd backend) serving.
  if [[ $(http_code "$API_A_PORT") == 200 || $B_ONLY == 1 ]]; then
    log "recreating api-b (:$API_B_PORT)"
    cup api-b
    wait_port "$API_B_PORT" api-b || { log "ABORT: api-b unhealthy; api A untouched. logs: docker logs --tail 100 ${CTR_PREFIX}be-api-b"; exit 1; }
  else
    warn "api A (:$API_A_PORT) is down: rolling A first while B serves"
  fi
  [[ $B_ONLY == 1 ]] && return 0
  if systemctl is-active --quiet resume-builder-backend 2>/dev/null; then
    die "systemd resume-builder-backend still owns :$API_A_PORT; finish cutover stage D first (api-b is updated)"
  fi
  [[ $(http_code "$API_B_PORT") == 200 ]] || die "api-b (:$API_B_PORT) not serving; refusing to restart api A"
  log "recreating api (:$API_A_PORT) while api-b serves"
  cup api
  wait_port "$API_A_PORT" api || { log "ABORT: api A unhealthy; api-b keeps serving. Rollback: $0 --rollback api"; exit 1; }
}

roll_print() {
  log "recreating frontend-print (print view; PDFs pause ~5-10 s)"
  cup frontend-print
  wait_container "${CTR_PREFIX}fe-print" || { log "ABORT: frontend-print unhealthy. Rollback: $0 --rollback print"; exit 1; }
}

roll_renderer() {
  log "recreating renderer (resume/letter PDFs pause ~10-20 s)"
  cup renderer
  if [[ $PRINT_MODE == netns ]]; then   # shares the renderer's netns: must follow it
    cup frontend-print
  fi
  wait_container "${CTR_PREFIX}be-renderer" || { log "ABORT: renderer unhealthy. Rollback: $0 --rollback renderer"; exit 1; }
}

roll_office() {
  log "recreating office (Word/Excel->PDF pauses ~5-10 s)"
  cup office
  wait_container "${CTR_PREFIX}be-office" || { log "ABORT: office unhealthy. Rollback: $0 --rollback office"; exit 1; }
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
log "layout=$LAYOUT mode=$MODE services=${SVCS[*]} BE_REF=$BE_REF ($SRC_BE) FE_REF=$FE_REF ($SRC_FE) env=$ENV_FILE before: A=$(http_code "$API_A_PORT") B=$(http_code "$API_B_PORT")"

case $MODE in
  build)    preflight_build "${SVCS[@]}"
            for s in "${SVCS[@]}"; do tag_prev "$s"; done; do_build "${SVCS[@]}" ;;
  rollback) RB=()
            if [[ -n $ROLLBACK_TAG ]]; then
              RB_TAG=$ROLLBACK_TAG
              RISK=0
              for s in "${SVCS[@]}"; do
                img=$(main_image "$s")
                if [[ -n $(id_of "$img:$RB_TAG") ]]; then
                  RB+=("$s")
                  cur=$(running_image "$s"); [[ -n $cur ]] || cur=$img:latest
                  if os_differs "$img:$RB_TAG" "$cur"; then
                    warn "!!! $img:$RB_TAG is on '$(os_of "$img:$RB_TAG")' but the running $s is on '$(os_of "$cur")': a different OS base"; RISK=1
                  fi
                else warn "!!! $s has no :$RB_TAG: $s is NOT rolled back and keeps its current image (versions will be MIXED)"; RISK=1; fi
              done
              if (( RISK && ${#RB[@]} )); then confirm_or_die "roll back ${RB[*]} to :$RB_TAG despite the warnings above"; fi
            else
              choose_rollback_tag "${SVCS[@]}"
              if [[ -z $RB_TAG ]]; then
                log "REFUSED: no rollback tag (:prev or keep-rollback-*) exists for ALL of: ${SVCS[*]} (with the same OS base as the running images). Nothing was changed."
                log "available per service (roll back fewer services, or name one with --to TAG):"
                list_rollback_points "${SVCS[@]}"
                exit 1
              fi
              RB=("${SVCS[@]}")
            fi
            if (( ${#RB[@]} == 0 )); then log "nothing to roll back: none of ${SVCS[*]} has :$RB_TAG. Nothing was changed."; exit 1; fi
            for s in "${RB[@]}"; do do_rollback_tags "$s"; done
            SVCS=("${RB[@]}")
            log "rolling back ${SVCS[*]} to :$RB_TAG" ;;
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

log "done: A=$(http_code "$API_A_PORT") B=$(http_code "$API_B_PORT") renderer=$(health_of "${CTR_PREFIX}be-renderer") office=$(health_of "${CTR_PREFIX}be-office") print=$(health_of "${CTR_PREFIX}fe-print")"
curl -s --max-time 5 "http://127.0.0.1:$API_A_PORT/version" || true; echo
if [[ $MODE != rollback ]]; then
  if [[ $NO_CLEANUP == 1 ]]; then log "cleanup skipped (--no-cleanup)"; else cleanup "$DRY" || warn "cleanup failed (deploy itself succeeded)"; fi
fi
if (( DRY )); then
  if (( DRYFAIL )); then log "DRY-RUN finished: nothing was changed, but a pre-flight check FAILED (see above): a real run would stop"; exit 1; fi
  log "DRY-RUN finished: nothing was changed, all pre-flight checks passed"
else log "deploy finished OK"; fi
