#!/usr/bin/env bash
# =============================================================================
# setup-server.sh - set up (fresh server) or ADOPT (existing live server) the repo-based CVotter "stack" layout.
#                   2026-12-14. Idempotent, explicit opt-in steps, --dry-run prints every action and changes nothing.
#
# Layout (everything under ONE base dir, default ~/cvotter-prod; nothing assumes ~/cvotter-stack or ~/resume-builder-*):
#   <base>/backend    git checkout of resume-builder-backend (Dockerfile, be-deploy.sh, deploy/stack/*)
#   <base>/frontend   git checkout of resume-builder-frontend (Dockerfile, fe-deploy.sh, public/ incl. fonts)
#   <base>/stack      layout.env (paths/names/ports, no secrets), .env + services.env (copies, chmod 600), build/, logs/
#   <base>/data       uploads + geoip (or --data-dir, e.g. the live /home/ubuntu/resume-builder-data)
# Compose: app = <base>/backend/deploy/stack/docker-compose.yml (project --project, default "cvotter");
#          db/redis = docker-compose.data.yml (project --data-project, default "cvotter-data"). The app stack can
#          never create/recreate/start/stop db or redis (no such services, external networks, guarded "up").
#
# STEPS (comma list for --steps; --adopt and --fresh are presets):
#   packages  apt base packages, swap, Docker Engine + compose + buildx builder "devops", nginx + certbot   (fresh)
#   checkout  git clone backend + frontend (--branch, default staging) into <base>; an existing checkout is left as is
#   env       copy the app .env (--env-from) and services.env (--services-env-from, else generate the 2 secrets) into
#             <base>/stack with chmod 600; an existing, different file is never replaced (unless --force-env)
#   layout    write <base>/stack/layout.env from the options (an existing, different one only with --force-layout)
#   networks  create DB_NETWORK (bridge) and RENDER/OFFICE networks (--internal) if missing; never changes existing ones
#   dirs      mkdir DATA_DIR/uploads and SIGN_DIR (0700) if missing (no chown)
#   chown     sudo chown -R 1000:1000 DATA_DIR                                                             (fresh)
#   geoip     copy the GeoIP db from --geoip-from FILE (or download) into GEOIP_DIR if missing
#   data      create the db/redis volumes if missing, then start postgres/redis from docker-compose.data.yml ONLY if
#             their containers do not exist (any project); always --no-recreate. Existing containers: left untouched
#   build     build all images from the checkouts                                                          (fresh)
#   migrate   prisma migrate deploy (one-off migrate container)                                            (fresh)
#   up        start the app containers (refuses when any container name already exists: use adopt.sh)    (fresh)
#   nginx-ssr install ONLY the loopback API listener for the frontends' SSR calls (/etc/nginx/conf.d/rb-ssr-api.conf, 127.0.0.1:
#             --ssr-port, default 4090; balances api A / api-b with passive failover); nginx -t, then reload. Touches no other
#             nginx file. Needed BEFORE adopt.sh moves the frontends (they call the API through it)
#   nginx     install nginx snippets/conf.d/site (+ the SSR listener); nginx -t, then reload (never restart). cloudflared is never touched
#   tls       Let's Encrypt certificate (webroot) + reload                                                  (fresh)
#   check     read-only: layout, env files, compose config + db/redis guard, images, health of the containers
# Presets:
#   --adopt  (DEFAULT) checkout,env,layout,dirs,geoip,check   -> then (explicitly) --steps nginx-ssr, then deploy/stack/adopt.sh to
#            move the running containers into the new project. No nginx, no chown, no migrate, no up, no data, no builds.
#   --fresh  packages,checkout,env,layout,networks,dirs,chown,geoip,data,build,migrate,up,nginx,tls,check (new server)
#
# Options:
#   --base-dir DIR          default: $HOME/cvotter-prod
#   --project NAME          app compose project (default cvotter); --data-project NAME (default cvotter-data)
#   --branch NAME           branch for both checkouts (default staging); --backend-branch / --frontend-branch per repo
#   --backend-repo URL / --frontend-repo URL   (defaults: github.com/M-Muzammil-Devops/...)
#   --env-from FILE         app .env to copy; --services-env-from FILE   services.env to copy (RENDERER/OFFICE_SECRET)
#   --geoip-from FILE       dbip-city-lite.mmdb to copy (else downloaded with the backend's scripts/update-geoip.sh)
#   --data-dir DIR          uploads dir (default <base>/data); --sign-dir DIR (default /var/lib/rb-sign)
#   --db-network N --render-network N --office-network N     (defaults resume-builder_default, <project>_render/_office)
#   --db-container N --redis-container N --pgdata-volume N --redisdata-volume N   (defaults: the live names)
#   --ctr-prefix P          container name prefix (test stacks only); --api-ports A,B (4000,4001); --fe-ports A,B (3000,3001)
#   --ssr-port N            loopback port of the nginx SSR->API listener (4090); the frontends get BACKEND_INTERNAL_URL=http://127.0.0.1:N
#   --db-host-port N --redis-host-port N   loopback ports published by the data stack (5432, 6379)
#   --domain NAME --email ADDR   nginx/tls steps; --restore-db FILE (data step, ONLY into an empty db); --sign-keys TAR
#   --force-env --force-layout   replace an existing different file (old one kept as *.bak-<ts>)
#   --allow-legacy-paths    allow base paths that are, lie inside or contain the old live locations (~, ~/zdt, ~/resume-builder-backend,
#                           ~/resume-builder-frontend, ~/cvotter-stack, ~/resume-builder-data (the data dir may BE the latter)): refused by default
#   --dry-run               print every action, change nothing
# Secrets are never printed. Private repos: deploy key or git credential helper first.
# =============================================================================
set -euo pipefail

STEPS=""; PRESET=adopt; DRY=0
BASE_DIR="$HOME/cvotter-prod"; RB_PROJECT=cvotter; RB_DATA_PROJECT=cvotter-data; BRANCH=staging
BE_REPO=https://github.com/M-Muzammil-Devops/resume-builder-backend.git
FE_REPO=https://github.com/M-Muzammil-Devops/resume-builder-frontend.git
ENV_SRC=""; SVC_SRC=""; GEOIP_SRC=""; DATA_DIR_ARG=""; SIGN_DIR=/var/lib/rb-sign
DB_NETWORK=resume-builder_default; RENDER_NETWORK=""; OFFICE_NETWORK=""
DB_CONTAINER=rb-db-postgres; REDIS_CONTAINER=rb-redis; PGDATA_VOLUME=resume-builder_pgdata; REDISDATA_VOLUME=resume-builder_redisdata
CTR_PREFIX=""; API_PORTS=4000,4001; FE_PORTS=3000,3001; SSR_PORT=4090; DB_HOST_PORT=5432; REDIS_HOST_PORT=6379; BE_BRANCH=""; FE_BRANCH=""
DOMAIN_ARG=""; EMAIL_ARG=""; RESTORE_DB=""; SIGN_TAR=""; FORCE_ENV=0; FORCE_LAYOUT=0; ALLOW_LEGACY=0

log()  { printf '[setup] %s\n' "$*"; }
warn() { printf '[warn] %s\n' "$*" >&2; }
die()  { printf '[error] %s\n' "$*" >&2; exit 1; }
trap 'die "failed at line $LINENO: $BASH_COMMAND"' ERR

while [[ $# -gt 0 ]]; do
  case "$1" in
    --steps) STEPS="$2"; shift 2 ;;
    --adopt) PRESET=adopt; shift ;;
    --fresh) PRESET=fresh; shift ;;
    --dry-run) DRY=1; shift ;;
    --base-dir) BASE_DIR="$2"; shift 2 ;;
    --project) RB_PROJECT="$2"; shift 2 ;;
    --data-project) RB_DATA_PROJECT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --backend-branch) BE_BRANCH="$2"; shift 2 ;;
    --frontend-branch) FE_BRANCH="$2"; shift 2 ;;
    --db-host-port) DB_HOST_PORT="$2"; shift 2 ;;
    --redis-host-port) REDIS_HOST_PORT="$2"; shift 2 ;;
    --backend-repo) BE_REPO="$2"; shift 2 ;;
    --frontend-repo) FE_REPO="$2"; shift 2 ;;
    --env-from) ENV_SRC="$2"; shift 2 ;;
    --services-env-from) SVC_SRC="$2"; shift 2 ;;
    --geoip-from) GEOIP_SRC="$2"; shift 2 ;;
    --data-dir) DATA_DIR_ARG="$2"; shift 2 ;;
    --sign-dir) SIGN_DIR="$2"; shift 2 ;;
    --db-network) DB_NETWORK="$2"; shift 2 ;;
    --render-network) RENDER_NETWORK="$2"; shift 2 ;;
    --office-network) OFFICE_NETWORK="$2"; shift 2 ;;
    --db-container) DB_CONTAINER="$2"; shift 2 ;;
    --redis-container) REDIS_CONTAINER="$2"; shift 2 ;;
    --pgdata-volume) PGDATA_VOLUME="$2"; shift 2 ;;
    --redisdata-volume) REDISDATA_VOLUME="$2"; shift 2 ;;
    --ctr-prefix) CTR_PREFIX="$2"; shift 2 ;;
    --api-ports) API_PORTS="$2"; shift 2 ;;
    --fe-ports) FE_PORTS="$2"; shift 2 ;;
    --ssr-port) SSR_PORT="$2"; shift 2 ;;
    --domain) DOMAIN_ARG="$2"; shift 2 ;;
    --email) EMAIL_ARG="$2"; shift 2 ;;
    --restore-db) RESTORE_DB="$2"; shift 2 ;;
    --sign-keys) SIGN_TAR="$2"; shift 2 ;;
    --force-env) FORCE_ENV=1; shift ;;
    --force-layout) FORCE_LAYOUT=1; shift ;;
    --allow-legacy-paths) ALLOW_LEGACY=1; shift ;;
    -h|--help) sed -n '2,60p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

case $PRESET in
  adopt) DEFAULT_STEPS=checkout,env,layout,dirs,geoip,check ;;
  fresh) DEFAULT_STEPS=packages,checkout,env,layout,networks,dirs,chown,geoip,data,build,migrate,up,nginx,tls,check ;;
esac
STEPS=${STEPS:-$DEFAULT_STEPS}
ALL_STEPS=" packages checkout env layout networks dirs chown geoip data build migrate up nginx-ssr nginx tls check "
for s in ${STEPS//,/ }; do [[ $ALL_STEPS == *" $s "* ]] || die "unknown step '$s' (valid:$ALL_STEPS)"; done
has() { [[ ",$STEPS," == *",$1,"* ]]; }

# ---------------- layout values ----------------
[[ $EUID -ne 0 ]] || die "run as the app user (uid 1000, e.g. ubuntu), not root; sudo is used where needed"
BASE_DIR=$(realpath -m "$BASE_DIR")
STACK_DIR=$BASE_DIR/stack; BACKEND_DIR=$BASE_DIR/backend; FRONTEND_DIR=$BASE_DIR/frontend; FRONTEND_PRINT_DIR=$FRONTEND_DIR
DATA_DIR=$(realpath -m "${DATA_DIR_ARG:-$BASE_DIR/data}"); GEOIP_DIR=$BASE_DIR/data/geoip
ENV_FILE=$STACK_DIR/.env; SERVICES_ENV=$STACK_DIR/services.env; LAYOUT=$STACK_DIR/layout.env
RENDER_NETWORK=${RENDER_NETWORK:-${RB_PROJECT}_render}; OFFICE_NETWORK=${OFFICE_NETWORK:-${RB_PROJECT}_office}
API_A_PORT=${API_PORTS%%,*}; API_B_PORT=${API_PORTS#*,}; FE_A_PORT=${FE_PORTS%%,*}; FE_B_PORT=${FE_PORTS#*,}
for v in "$RB_PROJECT" "$RB_DATA_PROJECT"; do [[ $v =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "invalid project name '$v'"; done
[[ $RB_PROJECT != "$RB_DATA_PROJECT" ]] || die "--project and --data-project must differ"
for p in "$API_A_PORT" "$API_B_PORT" "$FE_A_PORT" "$FE_B_PORT" "$DB_HOST_PORT" "$REDIS_HOST_PORT" "$SSR_PORT"; do [[ $p =~ ^[0-9]+$ ]] || die "invalid port '$p'"; done
# never collide with the old live locations (they are the rollback path / the live data): the base dir and every path derived from
# it must not be, lie inside, or CONTAIN ~/zdt, ~/resume-builder-backend, ~/resume-builder-frontend, ~/cvotter-stack or the live
# uploads dir ~/resume-builder-data (symlinks resolved), nor be $HOME itself. The uploads dir (--data-dir) may BE the live
# ~/resume-builder-data (that is how the live server keeps its files) but must not be $HOME, inside/containing the code locations.
LEGACY_CODE=("$HOME/zdt" "$HOME/resume-builder-backend" "$HOME/resume-builder-frontend" "$HOME/cvotter-stack")
LEGACY_DATA=$HOME/resume-builder-data
refuse_legacy() { # label path option-hint allow-data(0|1)
  local label=$1 rd legacy rl
  rd=$(realpath -m "$2")
  [[ $rd != "$(realpath -m "$HOME")" ]] || die "$label $2 is the home directory; pick another $3 (or --allow-legacy-paths)"
  for legacy in "${LEGACY_CODE[@]}" "$LEGACY_DATA"; do
    rl=$(realpath -m "$legacy")
    [[ $4 == 1 && $legacy == "$LEGACY_DATA" && ( $rd == "$rl" || $rd == "$rl"/* ) ]] && continue
    if [[ $rd == "$rl" || $rd == "$rl"/* ]]; then die "$label $2 is (or is inside) the legacy live location $legacy; pick another $3 (or --allow-legacy-paths)"; fi
    if [[ $rl == "${rd%/}"/* ]]; then die "$label $2 contains the legacy live location $legacy; pick another $3 (or --allow-legacy-paths)"; fi
  done
}
if (( ! ALLOW_LEGACY )); then
  for d in "$BASE_DIR" "$STACK_DIR" "$BACKEND_DIR" "$FRONTEND_DIR" "$GEOIP_DIR"; do refuse_legacy "path" "$d" --base-dir 0; done
  refuse_legacy "data dir" "$DATA_DIR" --data-dir 1
  refuse_legacy "sign dir" "$SIGN_DIR" --sign-dir 0
fi
# db/redis must never belong to the app project
for c in "$DB_CONTAINER" "$REDIS_CONTAINER"; do
  pj=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$c" 2>/dev/null || true)
  [[ $pj != "$RB_PROJECT" ]] || die "$c belongs to compose project '$pj' = --project; pick another --project"
done

log "base=$BASE_DIR project=$RB_PROJECT data-project=$RB_DATA_PROJECT steps=$STEPS$( ((DRY)) && echo ' (DRY RUN: nothing is changed)')"
run() { if (( DRY )); then log "DRY-RUN would run: $*"; else "$@"; fi; }
get_env() { K="$1" awk '{ sub(/\r$/, "") } index($0, ENVIRON["K"] "=") == 1 { v = substr($0, length(ENVIRON["K"]) + 2); gsub(/^["'\'']|["'\'']$/, "", v); print v; exit }' "$2"; }
APT_UPDATED=0
apt_install() {
  local missing=() p
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  [[ ${#missing[@]} -eq 0 ]] && return 0
  if [[ $APT_UPDATED -eq 0 ]]; then run sudo apt-get update -y -q; APT_UPDATED=1; fi
  log "apt install: ${missing[*]}"
  run sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "${missing[@]}"
}
# install_managed SRC DST MODE [sudo]: identical -> skipped; different -> old saved as DST.bak-<ts>, then replaced.
install_managed() {
  local src=$1 dst=$2 mode=$3 sd=${4:-} bak
  if $sd test -f "$dst"; then
    if $sd cmp -s "$src" "$dst"; then log "unchanged: $dst"; return 0; fi
    bak="$dst.bak-$(date +%Y%m%d-%H%M%S)"; run $sd cp -p "$dst" "$bak"; log "$( ((DRY)) && echo 'would back up' || echo backup): $bak"
  fi
  run $sd install -m "$mode" "$src" "$dst"; log "$( ((DRY)) && echo 'would install' || echo installed): $dst"
}

# ---------------- packages ----------------
if has packages; then
  apt_install ca-certificates curl git gnupg openssl gawk iproute2 util-linux python3 nginx certbot
  mem_kb=$(awk '/MemTotal/ {print $2}' /proc/meminfo); swap_kb=$(awk '/SwapTotal/ {print $2}' /proc/meminfo)
  if (( mem_kb < 8000000 && swap_kb == 0 )) && [[ ! -f /swapfile ]]; then
    log "creating 4 GB /swapfile"
    run sudo fallocate -l 4G /swapfile; run sudo chmod 600 /swapfile; run sudo mkswap /swapfile; run sudo swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || run sudo sh -c "echo '/swapfile none swap sw 0 0' >> /etc/fstab"
  fi
  if ! command -v docker >/dev/null; then
    log "installing Docker Engine (official apt repo)"
    . /etc/os-release
    run sudo install -m 0755 -d /etc/apt/keyrings
    run sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    run sudo chmod a+r /etc/apt/keyrings/docker.asc
    run sudo sh -c "echo 'deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable' > /etc/apt/sources.list.d/docker.list"
    APT_UPDATED=0
    apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    run sudo usermod -aG docker "$USER"
    log "docker installed: log out and in again (docker group), then re-run without the packages step"; (( DRY )) || exit 0
  fi
  docker buildx inspect devops >/dev/null 2>&1 || run docker buildx create --name devops --driver docker-container --use
fi
command -v docker >/dev/null && docker info >/dev/null 2>&1 || die "docker is not usable by $USER (run the packages step / re-login)"

# ---------------- checkout ----------------
checkout() { # url dir branch
  if [[ -d "$2/.git" ]]; then
    log "checkout exists: $2 (branch $(git -C "$2" symbolic-ref --short -q HEAD || echo detached) $(git -C "$2" rev-parse --short HEAD)); not touched"
  elif [[ -e "$2" ]]; then die "$2 exists but is not a git checkout"
  else
    run mkdir -p "$(dirname "$2")"
    run timeout 300 git clone --branch "$3" "$1" "$2"
    (( DRY )) || log "cloned $2 at $(git -C "$2" rev-parse --short HEAD)"
  fi
}
if has checkout; then checkout "$BE_REPO" "$BACKEND_DIR" "${BE_BRANCH:-$BRANCH}"; checkout "$FE_REPO" "$FRONTEND_DIR" "${FE_BRANCH:-$BRANCH}"; fi

# ---------------- env ----------------
copy_secret_file() { # src dst label
  local src=$1 dst=$2
  [[ -f $src ]] || die "$3 source $src not found"
  if [[ -f $dst ]]; then
    if cmp -s "$src" "$dst"; then log "unchanged: $dst"; return 0; fi
    (( FORCE_ENV )) || die "$dst exists and differs from $src (use --force-env to replace it; nothing printed)"
    run cp -p "$dst" "$dst.bak-$(date +%Y%m%d-%H%M%S)"
  fi
  run install -m 600 "$src" "$dst"; log "$( ((DRY)) && echo 'would copy' || echo copied) $3 -> $dst (chmod 600)"
}
if has env; then
  run install -d -m 0700 "$STACK_DIR"
  if [[ -n $ENV_SRC ]]; then copy_secret_file "$ENV_SRC" "$ENV_FILE" ".env"; fi
  [[ -f $ENV_FILE || $DRY == 1 ]] || die "no $ENV_FILE: pass --env-from /path/to/.env"
  if [[ -n $SVC_SRC ]]; then copy_secret_file "$SVC_SRC" "$SERVICES_ENV" "services.env"
  elif (( ! DRY )); then
    umask 077; touch "$SERVICES_ENV"; chmod 600 "$SERVICES_ENV"
    for k in RENDERER_SECRET OFFICE_SECRET; do
      cur=$(get_env "$k" "$SERVICES_ENV")
      if (( ${#cur} < 32 )); then printf '%s=%s\n' "$k" "$(openssl rand -hex 32)" >> "$SERVICES_ENV"; log "generated $k in $SERVICES_ENV"; fi
    done
    umask 022; cur=""
  else log "DRY-RUN would generate missing RENDERER_SECRET/OFFICE_SECRET in $SERVICES_ENV"; fi
  if [[ -f $ENV_FILE ]]; then
    missing=()
    for k in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET APP_URL; do [[ -n "$(get_env "$k" "$ENV_FILE")" ]] || missing+=("$k"); done
    [[ ${#missing[@]} -eq 0 ]] || die ".env is missing values for: ${missing[*]} (names only)"
    log ".env required keys present (values not shown)"
  fi
fi

# ---------------- layout ----------------
write_layout() {
  cat <<EOF
# written by setup-server.sh $(date -u +%FT%TZ) - NO secrets. See layout.env.example in deploy/stack.
RB_PROJECT=$RB_PROJECT
RB_DATA_PROJECT=$RB_DATA_PROJECT
RB_BASE_DIR=$BASE_DIR
STACK_DIR=$STACK_DIR
BACKEND_DIR=$BACKEND_DIR
FRONTEND_DIR=$FRONTEND_DIR
FRONTEND_PRINT_DIR=$FRONTEND_PRINT_DIR
DATA_DIR=$DATA_DIR
SIGN_DIR=$SIGN_DIR
GEOIP_DIR=$GEOIP_DIR
ENV_FILE=$ENV_FILE
SERVICES_ENV=$SERVICES_ENV
DB_NETWORK=$DB_NETWORK
RENDER_NETWORK=$RENDER_NETWORK
OFFICE_NETWORK=$OFFICE_NETWORK
DB_CONTAINER=$DB_CONTAINER
REDIS_CONTAINER=$REDIS_CONTAINER
PGDATA_VOLUME=$PGDATA_VOLUME
REDISDATA_VOLUME=$REDISDATA_VOLUME
CTR_PREFIX=$CTR_PREFIX
API_A_PORT=$API_A_PORT
API_B_PORT=$API_B_PORT
FE_A_PORT=$FE_A_PORT
FE_B_PORT=$FE_B_PORT
SSR_API_PORT=$SSR_PORT
BACKEND_INTERNAL_URL=http://127.0.0.1:$SSR_PORT
DB_HOST_PORT=$DB_HOST_PORT
REDIS_HOST_PORT=$REDIS_HOST_PORT
EOF
}
if has layout; then
  NEWLAYOUT=$(write_layout)
  if [[ -f $LAYOUT ]] && diff -q <(grep -v '^#' "$LAYOUT") <(grep -v '^#' <<<"$NEWLAYOUT") >/dev/null; then log "unchanged: $LAYOUT"
  else
    if [[ -f $LAYOUT ]]; then
      diff <(grep -v '^#' "$LAYOUT") <(grep -v '^#' <<<"$NEWLAYOUT") | sed 's/^/  /' >&2 || true
      (( FORCE_LAYOUT )) || die "$LAYOUT differs (above); use --force-layout to replace it"
      run cp -p "$LAYOUT" "$LAYOUT.bak-$(date +%Y%m%d-%H%M%S)"
    fi
    if (( DRY )); then log "DRY-RUN would write $LAYOUT:"; sed 's/^/  /' <<<"$NEWLAYOUT"
    else install -d -m 0700 "$STACK_DIR"; printf '%s\n' "$NEWLAYOUT" > "$LAYOUT"; chmod 0644 "$LAYOUT"; log "wrote $LAYOUT"; fi
  fi
fi

# the rest needs the layout + checkout
LIB=$BACKEND_DIR/deploy/stack/stack-lib.sh
if [[ -f $LAYOUT && -f $LIB ]]; then
  # shellcheck source=stack-lib.sh
  . "$LIB"; rb_load_layout "$LAYOUT"
  SSR_PORT=$SSR_API_PORT       # the layout file is the truth once it exists (later steps use its ports, not the options)
  dc() { "${RB_C[@]}" "$@"; }
elif (( DRY )); then
  warn "layout/checkout not present yet (dry run): later steps are only listed"
  for s in networks dirs chown geoip data build migrate up nginx-ssr nginx tls check; do has $s && log "DRY-RUN step $s (needs $LAYOUT and $LIB)"; done
  exit 0
else
  die "need $LAYOUT and $LIB (run the checkout + layout steps)"
fi

# ---------------- networks ----------------
mknet() { # name [--internal]
  if docker network inspect "$1" >/dev/null 2>&1; then log "network exists: $1 (internal=$(docker network inspect -f '{{.Internal}}' "$1")); not changed"
  else run docker network create "${@:2}" "$1"; fi
}
if has networks; then mknet "$DB_NETWORK"; mknet "$RENDER_NETWORK" --internal; mknet "$OFFICE_NETWORK" --internal; fi

# ---------------- dirs / chown ----------------
if has dirs; then
  [[ -d $DATA_DIR/uploads ]] || run mkdir -p "$DATA_DIR/uploads"
  sudo test -d "$SIGN_DIR" || run sudo install -d -m 0700 -o 1000 -g 1000 "$SIGN_DIR"
  run mkdir -p "$GEOIP_DIR"
  if [[ -n $SIGN_TAR ]]; then
    if [[ -z "$(sudo ls -A "$SIGN_DIR")" ]]; then run sudo tar -xf "$SIGN_TAR" -C "$SIGN_DIR"; run sudo chown -R 1000:1000 "$SIGN_DIR"; run sudo chmod -R go-rwx "$SIGN_DIR"
    else warn "$SIGN_DIR is not empty; --sign-keys ignored"; fi
  fi
fi
if has chown; then run sudo chown -R 1000:1000 "$DATA_DIR"; fi

# ---------------- geoip ----------------
if has geoip; then
  if [[ -s $GEOIP_DIR/dbip-city-lite.mmdb ]]; then log "geoip present: $GEOIP_DIR/dbip-city-lite.mmdb"
  elif [[ -n $GEOIP_SRC ]]; then
    [[ -s $GEOIP_SRC ]] || die "--geoip-from $GEOIP_SRC not found"
    run mkdir -p "$GEOIP_DIR"; run cp -p "$GEOIP_SRC" "$GEOIP_DIR/dbip-city-lite.mmdb"
  else
    log "downloading the GeoIP database (DB-IP lite)"
    # straight into GEOIP_DIR (the dir the api mounts at /app/data/geoip); the script swaps the file atomically
    if run timeout 900 bash "$BACKEND_DIR/scripts/update-geoip.sh" "$GEOIP_DIR/dbip-city-lite.mmdb"; then :
    else warn "geoip download failed; login geolocation stays empty"; fi
  fi
fi

# ---------------- data (db/redis: start only if missing, never recreate) ----------------
if has data; then
  for v in "$PGDATA_VOLUME" "$REDISDATA_VOLUME"; do docker volume inspect "$v" >/dev/null 2>&1 && log "volume exists: $v" || run docker volume create "$v"; done
  todo=()
  docker inspect "$DB_CONTAINER" >/dev/null 2>&1 && log "$DB_CONTAINER exists ($(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$DB_CONTAINER")): left untouched" || todo+=(postgres)
  docker inspect "$REDIS_CONTAINER" >/dev/null 2>&1 && log "$REDIS_CONTAINER exists: left untouched" || todo+=(redis)
  if (( ${#todo[@]} )); then run "${RB_D[@]}" up -d --no-recreate --wait --wait-timeout 180 "${todo[@]}"; fi
  if [[ -n $RESTORE_DB ]] && (( ! DRY )); then
    tables=$(docker exec "$DB_CONTAINER" sh -c 'psql -tA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select count(*) from information_schema.tables where table_schema='"'"'public'"'"'"')
    if [[ "${tables//[[:space:]]/}" == 0 ]]; then
      log "restoring database from $RESTORE_DB (empty db)"
      if [[ "$RESTORE_DB" == *.gz ]]; then gunzip -c "$RESTORE_DB"; else cat "$RESTORE_DB"; fi \
        | docker exec -i "$DB_CONTAINER" sh -c 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null
    else warn "database already has tables; --restore-db ignored (never overwrites data)"; fi
  fi
fi

# ---------------- build ----------------
if has build; then
  export FE_GIT_SHA BE_GIT_SHA FE_PRINT_GIT_SHA
  FE_GIT_SHA=$(git -C "$FRONTEND_DIR" rev-parse HEAD); BE_GIT_SHA=$(git -C "$BACKEND_DIR" rev-parse HEAD); FE_PRINT_GIT_SHA=$FE_GIT_SHA
  run dc --profile tools build api migrate renderer office
  run dc build frontend-print frontend
fi

# ---------------- migrate ----------------
if has migrate; then
  rb_data_ready 120
  run dc --profile tools run --rm -T --no-deps migrate </dev/null
fi

# ---------------- up (fresh server only) ----------------
if has up; then
  rb_data_ready 120
  for s in office renderer frontend-print api api-b frontend frontend-b; do
    c=$(rb_ctr "$s")
    if docker inspect "$c" >/dev/null 2>&1; then
      pj=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$c")
      [[ $pj == "$RB_PROJECT" ]] || die "container $c exists in project '$pj': use deploy/stack/adopt.sh, not the up step"
    fi
  done
  if (( DRY )); then rb_up --dry office renderer frontend-print api api-b frontend frontend-b
  else
    rb_up office renderer frontend-print; rb_up api; rb_up api-b; rb_up frontend frontend-b
  fi
fi

# ---------------- nginx (install + nginx -t + reload; never restart; cloudflared never touched) ----------------
SITE=/etc/nginx/sites-available/resume-builder
DOMAIN="${DOMAIN_ARG:-$(get_env DOMAIN "$ENV_FILE" 2>/dev/null || true)}"; EMAIL="${EMAIL_ARG:-$(get_env LETSENCRYPT_EMAIL "$ENV_FILE" 2>/dev/null || true)}"
SERVER_NAME="$DOMAIN"; [[ "$DOMAIN" == www.* ]] || SERVER_NAME="$DOMAIN www.$DOMAIN"
NG=$BACKEND_DIR/deploy/stack/nginx
install_site() { # template
  local tmp backup=""; mkdir -p "$STACK_DIR/run"; tmp=$STACK_DIR/run/nginx-site.tmp
  sed -e "s|__SERVER_NAME__|$SERVER_NAME|g" -e "s|__CERT_NAME__|$DOMAIN|g" \
      -e "s|__API_PRIMARY__|127.0.0.1:$API_A_PORT|g" -e "s|__API_BACKUP__|127.0.0.1:$API_B_PORT|g" "$1" > "$tmp"
  if [[ -f "$SITE" ]]; then
    cmp -s "$tmp" "$SITE" && { rm -f "$tmp"; log "nginx site unchanged"; return 0; }
    diff -u "$SITE" "$tmp" | head -60 || true
    backup="$SITE.bak-$(date +%Y%m%d-%H%M%S)"; run sudo cp -p "$SITE" "$backup"
  fi
  if (( DRY )); then rm -f "$tmp"; log "DRY-RUN would install $SITE, nginx -t, systemctl reload nginx"; return 0; fi
  sudo install -m 0644 "$tmp" "$SITE"; rm -f "$tmp"
  sudo ln -sfn "$SITE" /etc/nginx/sites-enabled/resume-builder
  if ! sudo nginx -t; then
    if [[ -n "$backup" ]]; then sudo cp -p "$backup" "$SITE"; else sudo rm -f "$SITE" /etc/nginx/sites-enabled/resume-builder; fi
    die "nginx -t failed; previous site restored, nothing reloaded"
  fi
  sudo systemctl reload nginx
  log "nginx site installed and reloaded ($SERVER_NAME)"
}
# nginx-ssr: ONE new file (/etc/nginx/conf.d/rb-ssr-api.conf): the loopback API listener for the frontends' SSR calls
install_ssr_listener() {
  local src=$NG/conf.d/rb-ssr-api.conf.template dst=/etc/nginx/conf.d/rb-ssr-api.conf rendered tmp backup=""
  [[ -f $src ]] || die "$src not found (checkout the backend repo first)"
  rendered=$(sed -e "s|__SSR_PORT__|$SSR_PORT|g" -e "s|__API_PRIMARY__|127.0.0.1:$API_A_PORT|g" -e "s|__API_BACKUP__|127.0.0.1:$API_B_PORT|g" "$src")
  if sudo test -f "$dst"; then
    if [[ $(sudo cat "$dst") == "$rendered" ]]; then log "nginx SSR listener unchanged: $dst"; return 0; fi
    backup="$dst.bak-$(date +%Y%m%d-%H%M%S)"
    log "$dst exists and differs: $( ((DRY)) && echo 'would back it up' || echo 'backing it up') as $backup"; run sudo cp -p "$dst" "$backup"
  elif ss -ltn "sport = :$SSR_PORT" 2>/dev/null | grep -q LISTEN; then die "127.0.0.1:$SSR_PORT is already in use by another process; pick another --ssr-port"
  fi
  if (( DRY )); then log "DRY-RUN would install $dst (127.0.0.1:$SSR_PORT -> api 127.0.0.1:$API_A_PORT / $API_B_PORT, passive failover), nginx -t, systemctl reload nginx (nothing else in /etc/nginx changes)"; return 0; fi
  mkdir -p "$STACK_DIR/run"; tmp=$STACK_DIR/run/rb-ssr-api.conf.tmp
  printf '%s\n' "$rendered" > "$tmp"; sudo install -m 0644 "$tmp" "$dst"; rm -f "$tmp"
  if ! sudo nginx -t; then
    if [[ -n $backup ]]; then sudo cp -p "$backup" "$dst"; else sudo rm -f "$dst"; fi
    die "nginx -t failed with the SSR listener; $( [[ -n $backup ]] && echo 'previous file restored' || echo 'new file removed'), nothing reloaded"
  fi
  sudo systemctl reload nginx
  sleep 1
  [[ $(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "http://127.0.0.1:$SSR_PORT/nginx-health" || true) == 200 ]] || die "SSR listener 127.0.0.1:$SSR_PORT does not answer after the reload"
  log "nginx SSR listener installed and reloaded: 127.0.0.1:$SSR_PORT (/health via api: $(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "http://127.0.0.1:$SSR_PORT/health" || true))"
}
if has nginx-ssr || has nginx; then install_ssr_listener; fi
CERT=/etc/letsencrypt/live/$DOMAIN/fullchain.pem
if has nginx; then
  [[ -n $DOMAIN && "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "nginx step: no/invalid domain (--domain or DOMAIN in .env)"
  install_managed "$NG/snippets/rb-hide-headers.conf" /etc/nginx/snippets/rb-hide-headers.conf 0644 sudo
  install_managed "$NG/conf.d/cloudflare-realip.conf" /etc/nginx/conf.d/cloudflare-realip.conf 0644 sudo
  [[ -f /usr/lib/nginx/modules/ngx_http_brotli_filter_module.so ]] && install_managed "$NG/conf.d/rb-brotli.conf" /etc/nginx/conf.d/rb-brotli.conf 0644 sudo
  run sudo install -d -m 0755 /var/www/certbot
  if sudo test -s "$CERT"; then install_site "$NG/resume-builder.conf.template"; else install_site "$NG/resume-builder.bootstrap.conf"; fi
  if (( ! DRY )); then sudo nginx -t && sudo systemctl reload nginx; fi
fi
if has tls && ! sudo test -s "$CERT"; then
  [[ -n "$EMAIL" ]] || die "tls step: no e-mail (--email or LETSENCRYPT_EMAIL)"
  d_args=(-d "$DOMAIN"); [[ "$DOMAIN" == www.* ]] || d_args+=(-d "www.$DOMAIN")
  run sudo certbot certonly --webroot -w /var/www/certbot "${d_args[@]}" --cert-name "$DOMAIN" --non-interactive --agree-tos --email "$EMAIL" --no-eff-email --keep-until-expiring
  (( DRY )) || install_site "$NG/resume-builder.conf.template"
fi

# ---------------- check (read-only) ----------------
if has check; then
  ok=1
  fail() { warn "FAIL $*"; ok=0; }
  for f in "$ENV_FILE" "$SERVICES_ENV"; do
    if [[ -f $f ]]; then [[ $(stat -c %a "$f") == 600 ]] && log "OK   $f (600)" || fail "$f mode $(stat -c %a "$f") (want 600)"; else fail "$f missing"; fi
  done
  for d in "$BACKEND_DIR/.git" "$FRONTEND_DIR/.git" "$FRONTEND_DIR/public/fonts" "$DATA_DIR/uploads"; do [[ -d $d ]] && log "OK   $d" || fail "$d missing"; done
  [[ -s $GEOIP_DIR/dbip-city-lite.mmdb ]] && log "OK   geoip" || warn "geoip db missing in $GEOIP_DIR (login geolocation stays empty)"
  sudo test -d "$SIGN_DIR" && log "OK   $SIGN_DIR" || fail "$SIGN_DIR missing"
  for n in "$DB_NETWORK" "$RENDER_NETWORK" "$OFFICE_NETWORK"; do docker network inspect "$n" >/dev/null 2>&1 && log "OK   network $n" || fail "network $n missing"; done
  if rb_guard; then log "OK   compose config valid + db/redis guard (app project $RB_PROJECT cannot touch $DB_CONTAINER/$REDIS_CONTAINER)"; else fail "compose config / guard"; fi
  for img in resume-builder-api resume-builder-migrate resume-builder-renderer resume-builder-office resume-builder-frontend-print resume-builder-frontend; do
    docker image inspect "$img:latest" >/dev/null 2>&1 && log "OK   image $img:latest $(docker image inspect -f '{{.Id}}' "$img:latest" | cut -c8-19)" || warn "image $img:latest missing (build step)"
  done
  log "db/redis: $DB_CONTAINER=$(rb_health "$DB_CONTAINER") $REDIS_CONTAINER=$(rb_health "$REDIS_CONTAINER")"
  if rb_ssr_ready; then log "OK   SSR API listener $BACKEND_INTERNAL_URL/health -> 200"
  else warn "SSR API listener $BACKEND_INTERNAL_URL not answering: install it before adopt.sh/fe-deploy: setup-server.sh --steps nginx-ssr"; fi
  for s in api api-b frontend frontend-b renderer office frontend-print; do
    c=$(rb_ctr "$s"); pj=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$c" 2>/dev/null) || pj=-
    log "     $c: $(rb_health "$c") project=$pj$([[ $pj != "$RB_PROJECT" && $pj != - ]] && echo ' (not adopted yet: deploy/stack/adopt.sh)')"
  done
  (( ok )) && log "CHECK PASSED" || die "CHECK FAILED (see above)"
fi
log "done. Next (adopting a running server): setup-server.sh --steps nginx-ssr [--dry-run], then $BACKEND_DIR/deploy/stack/adopt.sh --layout $LAYOUT --dry-run all"
