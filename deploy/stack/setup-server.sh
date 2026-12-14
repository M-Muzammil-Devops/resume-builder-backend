#!/usr/bin/env bash
# =============================================================================
# setup-server.sh - bring up the WHOLE CVotter stack on a fresh Ubuntu server (22.04 / 24.04)
#                   [DRAFT, cvotter-containerize 2026-12-13]  Idempotent: safe to re-run.
#
#   installs  docker engine + compose + buildx (builder "devops"), nginx + brotli, certbot, swap
#   clones    resume-builder-backend + resume-builder-frontend (branch staging by default)
#   installs  YOUR .env (from --env-file, chmod 600; nothing is generated or printed)
#   creates   data dirs (uploads, pdf work A/B), /var/lib/rb-sign, docker volumes
#   creates   services.env with RENDERER_SECRET / OFFICE_SECRET when missing (openssl rand -hex 32)
#   starts    postgres + redis -> (optional DB restore) -> builds api/migrate/renderer/office + frontend
#             -> migrate (+ seed on a fresh DB) -> office, renderer, frontend-print -> api A/B, frontend A/B
#   print     frontend-print (PRINT_ALLOW_HTTP_ORIGIN=1) is built from FRONTEND_PRINT_DIR (default: the frontend
#             checkout; it must contain frontend commit 8ea5eca or later)
#   installs  nginx site + conf.d + snippets, nginx -t, reload, Let's Encrypt cert (webroot), reload
#   checks    health of every container and of the public URL
#
# Run as the app user (uid 1000, normally "ubuntu") with sudo rights.
#   Layout: ~/setup-server.sh, stack files (compose, nginx) in ~/cvotter-stack, and the two repos, which are SELF-CONTAINED:
#           ~/resume-builder-backend  (Dockerfile + docker/ helpers + be-deploy.sh are committed in the repo)
#           ~/resume-builder-frontend (Dockerfile + fe-deploy.sh are committed in the repo)
#   Fresh server (only git + this script needed):
#     git clone -b staging https://github.com/M-Muzammil-Devops/resume-builder-backend.git ~/resume-builder-backend
#     ~/resume-builder-backend/deploy/stack/setup-server.sh --env-file ~/cvotter.env --domain cvotter.com --email you@example.com
#   It clones the frontend, copies the stack files from the backend repo (deploy/stack) to ~/cvotter-stack (never overwriting
#   existing files), builds the images from the Dockerfiles inside the repos and installs itself as ~/setup-server.sh.
#   ~/cvotter-stack/setup-server.sh --env-file ~/cvotter.env --domain cvotter.com --email you@example.com
# Options:
#   --env-file FILE      (required on first run) your filled-in .env (see .env.example)
#   --domain NAME        apex domain; www.NAME is added automatically   (default: DOMAIN from .env)
#   --email ADDR         Let's Encrypt e-mail                            (default: LETSENCRYPT_EMAIL)
#   --branch NAME        git branch for both repos                       (default: staging)
#   --base-dir DIR       where the repos/data live                       (default: $HOME)
#   --backend-repo URL / --frontend-repo URL   (defaults: github.com/M-Muzammil-Devops/...)
#   --restore-db FILE    restore a pg_dump (.sql or .sql.gz) you provide - ONLY into an EMPTY database
#   --sign-keys TAR      restore the PDF signing key folder from a tar you provide (only if empty)
#   --skip-tls           do not request a certificate (site stays on the bootstrap page)
#   --force-env          replace an existing, different <stack>/.env (old one is kept as .env.bak-<ts>)
# Secrets are never echoed. Private repos: set up a deploy key or a git credential helper first.
# Cloudflare: if the zone forces HTTPS ("Always Use HTTPS"), the first HTTP-01 challenge can fail;
# set the DNS record to "DNS only" for the first run, or use a Cloudflare origin certificate.
# =============================================================================
set -euo pipefail

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_SRC="${STACK_SRC:-}"   # stack files (compose, docker/, nginx/); resolved after the options
ENV_SRC=""; DOMAIN_ARG=""; EMAIL_ARG=""; BRANCH=staging; BASE_DIR="$HOME"
BE_REPO=https://github.com/M-Muzammil-Devops/resume-builder-backend.git
FE_REPO=https://github.com/M-Muzammil-Devops/resume-builder-frontend.git
RESTORE_DB=""; SIGN_TAR=""; SKIP_TLS=0; FORCE_ENV=0

log()  { printf '\e[32m[setup]\e[0m %s\n' "$*"; }
warn() { printf '\e[33m[warn]\e[0m %s\n' "$*" >&2; }
die()  { printf '\e[31m[error]\e[0m %s\n' "$*" >&2; exit 1; }
trap 'die "failed at line $LINENO: $BASH_COMMAND"' ERR

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)      ENV_SRC="$2"; shift 2 ;;
    --domain)        DOMAIN_ARG="$2"; shift 2 ;;
    --email)         EMAIL_ARG="$2"; shift 2 ;;
    --branch)        BRANCH="$2"; shift 2 ;;
    --base-dir)      BASE_DIR="$2"; shift 2 ;;
    --backend-repo)  BE_REPO="$2"; shift 2 ;;
    --frontend-repo) FE_REPO="$2"; shift 2 ;;
    --restore-db)    RESTORE_DB="$2"; shift 2 ;;
    --sign-keys)     SIGN_TAR="$2"; shift 2 ;;
    --skip-tls)      SKIP_TLS=1; shift ;;
    --force-env)     FORCE_ENV=1; shift ;;
    -h|--help)       sed -n '2,36p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

# Stack files: next to this script (fresh-server bundle in ~/cvotter-stack) or <base-dir>/cvotter-stack (live: ~/setup-server.sh).
# Stack files (compose, nginx, env templates): STACK_SRC if set; else next to this script (run from the repo's deploy/stack);
# else (default) <backend repo>/deploy/stack, resolved right after the clone in step 4.
if [[ -z "$STACK_SRC" && -f "$SELF_DIR/docker-compose.yml" ]]; then STACK_SRC="$SELF_DIR"; fi

# ---------------- 0. preflight ----------------
[[ $EUID -ne 0 ]] || die "run as the app user (uid 1000, e.g. ubuntu), not root; sudo is used where needed"
[[ "$(id -u)" == 1000 ]] || warn "uid is $(id -u), containers run as uid 1000: data dirs are chowned to 1000"
command -v sudo >/dev/null || die "sudo is required"
sudo -v
. /etc/os-release
[[ "${ID:-}" == ubuntu ]] || warn "OS is ${ID:-unknown}; this script is written for Ubuntu"

export STACK_DIR="$BASE_DIR/cvotter-stack"
export BACKEND_DIR="$BASE_DIR/resume-builder-backend"
export FRONTEND_DIR="$BASE_DIR/resume-builder-frontend"
export FRONTEND_PRINT_DIR="${FRONTEND_PRINT_DIR:-$FRONTEND_DIR}"
export DATA_DIR="$BASE_DIR/resume-builder-data"
export SIGN_DIR=/var/lib/rb-sign
export ENV_FILE="$STACK_DIR/.env"
export SERVICES_ENV="$STACK_DIR/services.env"
export GEOIP_DIR="$BASE_DIR/resume-builder-backend/data/geoip"
P=resume-builder

APT_UPDATED=0
apt_install() {
  local missing=() p
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
  [[ ${#missing[@]} -eq 0 ]] && return 0
  if [[ $APT_UPDATED -eq 0 ]]; then sudo apt-get update -y -q; APT_UPDATED=1; fi
  log "apt install: ${missing[*]}"
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "${missing[@]}"
}
get_env() { K="$1" awk '{ sub(/\r$/, "") } index($0, ENVIRON["K"] "=") == 1 { v = substr($0, length(ENVIRON["K"]) + 2); gsub(/^["'\'']|["'\'']$/, "", v); print v; exit }' "$ENV_FILE"; }

# ---------------- 1. base packages + swap ----------------
apt_install ca-certificates curl git gnupg openssl gawk iproute2 util-linux
mem_kb=$(awk '/MemTotal/ {print $2}' /proc/meminfo); swap_kb=$(awk '/SwapTotal/ {print $2}' /proc/meminfo)
if (( mem_kb < 8000000 && swap_kb == 0 )) && [[ ! -f /swapfile ]]; then
  log "creating 4 GB /swapfile (image builds need memory)"
  sudo fallocate -l 4G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=4096
  sudo chmod 600 /swapfile; sudo mkswap /swapfile >/dev/null; sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# ---------------- 2. docker ----------------
if ! command -v docker >/dev/null; then
  log "installing Docker Engine (official apt repo)"
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  APT_UPDATED=0
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
sudo systemctl enable --now docker >/dev/null
if ! id -nG "$USER" | grep -qw docker; then sudo usermod -aG docker "$USER"; fi
DOCKER=(docker)
# a fresh docker group membership needs a new login: use sudo until then, keeping the path variables
# shellcheck disable=SC2054  # commas belong to --preserve-env
docker info >/dev/null 2>&1 || DOCKER=(sudo --preserve-env=STACK_DIR,BACKEND_DIR,FRONTEND_DIR,FRONTEND_PRINT_DIR,DATA_DIR,SIGN_DIR,ENV_FILE,FE_GIT_SHA,FE_PRINT_GIT_SHA,BE_GIT_SHA,GEOIP_DIR docker)
docker_() { "${DOCKER[@]}" "$@"; }
docker_ buildx inspect devops >/dev/null 2>&1 || docker_ buildx create --name devops --driver docker-container --use >/dev/null
docker_ buildx use devops
log "docker $(docker_ version --format '{{.Server.Version}}'), compose $(docker_ compose version --short)"
C=(compose --project-name "$P" --project-directory "$STACK_DIR" --env-file "$ENV_FILE" --env-file "$SERVICES_ENV" -f "$STACK_DIR/docker-compose.yml")
dc() { docker_ "${C[@]}" "$@"; }

# ---------------- 3. nginx + brotli + certbot ----------------
apt_install nginx certbot
apt-cache show libnginx-mod-http-brotli-filter >/dev/null 2>&1 \
  && apt_install libnginx-mod-http-brotli-filter libnginx-mod-http-brotli-static \
  || warn "brotli module not available in apt; rb-brotli.conf will be skipped"
sudo systemctl enable --now nginx >/dev/null

# ---------------- 4. stack files + repos ----------------
mkdir -p "$STACK_DIR"

clone() { # url dir
  if [[ -d "$2/.git" ]]; then
    log "repo exists: $2 (branch $(git -C "$2" branch --show-current)); not pulling automatically"
  else
    log "cloning $1 ($BRANCH) -> $2"
    git clone --branch "$BRANCH" "$1" "$2"
  fi
}
clone "$BE_REPO" "$BACKEND_DIR"
clone "$FE_REPO" "$FRONTEND_DIR"

# Stack files come from the backend repo (deploy/stack) unless STACK_SRC says otherwise. Existing files in $STACK_DIR are
# never overwritten (a re-run on a live server keeps its compose/nginx files; differences are only reported).
[[ -n "$STACK_SRC" ]] || STACK_SRC="$BACKEND_DIR/deploy/stack"
[[ -f "$STACK_SRC/docker-compose.yml" ]] || die "stack files not found in $STACK_SRC (backend branch without deploy/stack? set STACK_SRC=/path/to/stack)"
# install_managed SRC DST MODE [sudo]: idempotent install. Identical -> skipped; different -> the old file is first saved as
# DST.bak-YYYYmmdd-HHMMSS (nginx only loads *.conf, so a .conf.bak-* in conf.d/ is never loaded), then replaced.
install_managed() {
  local src=$1 dst=$2 mode=$3 sd=${4:-} bak
  if $sd test -f "$dst"; then
    if $sd cmp -s "$src" "$dst"; then log "unchanged: $dst"; return 0; fi
    bak="$dst.bak-$(date +%Y%m%d-%H%M%S)"; $sd cp -p "$dst" "$bak"; log "backup: $bak"
  fi
  $sd install -m "$mode" "$src" "$dst"; log "installed: $dst"
}
install_stack_file() { # path relative to the stack folder
  local s="$STACK_SRC/$1" d="$STACK_DIR/$1"
  [[ -f "$s" ]] || { warn "stack file $1 is missing in $STACK_SRC"; return 0; }
  mkdir -p "$(dirname "$d")"
  if [[ ! -f "$d" ]]; then cp "$s" "$d"; log "installed $d"
  elif ! cmp -s "$s" "$d"; then warn "$d differs from $s: kept the existing file (compare and update it by hand)"; fi
}
if [[ "$STACK_SRC" != "$STACK_DIR" ]]; then
  log "stack files: $STACK_SRC -> $STACK_DIR"
  for f in docker-compose.yml docker-compose.print-netns.yml .env.example services.env.example \
           nginx/resume-builder.conf.template nginx/resume-builder.bootstrap.conf \
           nginx/conf.d/cloudflare-realip.conf nginx/conf.d/rb-brotli.conf nginx/snippets/rb-hide-headers.conf; do
    install_stack_file "$f"
  done
fi

# The images are built from the Dockerfiles inside the repos; the deploy scripts are committed next to their code.
[[ -f "$BACKEND_DIR/Dockerfile" && -f "$BACKEND_DIR/docker/renderer-entrypoint.sh" ]] && grep -q '^FROM .* AS renderer' "$BACKEND_DIR/Dockerfile" \
  || die "$BACKEND_DIR has no multi-stage Dockerfile + docker/ helpers: use a backend branch that contains the self-contained commit (--branch)"
for f in "$BACKEND_DIR/be-deploy.sh" "$FRONTEND_DIR/fe-deploy.sh"; do
  if [[ -f "$f" ]]; then chmod +x "$f"; else warn "$f not found on branch $BRANCH (deploy script is committed in the repo)"; fi
done
if [[ ! "${BASH_SOURCE[0]}" -ef "$BASE_DIR/setup-server.sh" ]]; then install_managed "${BASH_SOURCE[0]}" "$BASE_DIR/setup-server.sh" 0755; fi
chmod +x "$BASE_DIR/setup-server.sh"

# ---------------- 5. .env (user provided, never printed) ----------------
if [[ -n "$ENV_SRC" ]]; then
  [[ -f "$ENV_SRC" ]] || die "--env-file $ENV_SRC not found"
  if [[ -f "$ENV_FILE" ]] && ! cmp -s "$ENV_SRC" "$ENV_FILE"; then
    [[ $FORCE_ENV -eq 1 ]] || die "$ENV_FILE exists and differs from $ENV_SRC (use --force-env to replace it)"
    cp -p "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d-%H%M%S)"
  fi
  install -m 600 "$ENV_SRC" "$ENV_FILE"
  sed -i 's/\r$//' "$ENV_FILE"
fi
[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE yet: pass --env-file /path/to/your.env"
chmod 600 "$ENV_FILE"
missing=()
for k in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET DATABASE_URL REDIS_URL APP_URL ADMIN_EMAIL ADMIN_PASSWORD; do
  [[ -n "$(get_env "$k")" ]] || missing+=("$k")
done
[[ ${#missing[@]} -eq 0 ]] || die ".env is missing values for: ${missing[*]} (names only shown)"
for k in DATABASE_URL REDIS_URL; do
  get_env "$k" | grep -q '@127\.0\.0\.1:' || warn "$k does not point at 127.0.0.1 (the containers publish on loopback)"
done
DOMAIN="${DOMAIN_ARG:-$(get_env DOMAIN)}"; EMAIL="${EMAIL_ARG:-$(get_env LETSENCRYPT_EMAIL)}"
[[ -n "$DOMAIN" ]] || die "no domain: pass --domain or set DOMAIN in .env"
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "invalid domain"
SERVER_NAME="$DOMAIN"; [[ "$DOMAIN" == www.* ]] || SERVER_NAME="$DOMAIN www.$DOMAIN"

# ---------------- 5b. service secrets (generated once, never printed) ----------------
umask 077
touch "$SERVICES_ENV"; chmod 600 "$SERVICES_ENV"
for k in RENDERER_SECRET OFFICE_SECRET; do
  cur=$(K="$k" awk 'index($0, ENVIRON["K"] "=") == 1 { print substr($0, length(ENVIRON["K"]) + 2); exit }' "$SERVICES_ENV")
  if (( ${#cur} < 32 )); then
    tmp=$(mktemp "$STACK_DIR/.svc.XXXXXX")
    grep -v "^$k=" "$SERVICES_ENV" > "$tmp" || true
    printf '%s=%s\n' "$k" "$(openssl rand -hex 32)" >> "$tmp"
    cat "$tmp" > "$SERVICES_ENV"; rm -f "$tmp"
    log "generated $k in $SERVICES_ENV"
  fi
done
umask 022

# DATABASE_URL / REDIS_URL are built from the raw passwords in compose: they must be URL-safe.
# Checked without printing any value (only the variable NAME on failure).
for kv in POSTGRES_PASSWORD:API_DATABASE_URL REDIS_PASSWORD:API_REDIS_URL; do
  k=${kv%%:*}; o=${kv#*:}
  grep -q "^$o=." "$SERVICES_ENV" && continue
  v=$(K="$k" awk 'index($0, ENVIRON["K"] "=") == 1 { print substr($0, length(ENVIRON["K"]) + 2); exit }' "$ENV_FILE")
  v=${v%$'\r'}; v=${v#[\"\']}; v=${v%[\"\']}
  [[ -n $v && $v =~ ^[A-Za-z0-9._~-]+$ ]] || die "$k is empty or not URL-safe ([A-Za-z0-9._~-]); use hex (openssl rand -hex 24) or set $o (percent-encoded) in $SERVICES_ENV"
done
v=""; log "password URL-safety check: OK"

# ---------------- 6. data dirs + signing keys + geoip ----------------
mkdir -p "$DATA_DIR/uploads" "$DATA_DIR/tmp/pdf-a" "$DATA_DIR/tmp/pdf-b"
sudo chown -R 1000:1000 "$DATA_DIR"
sudo install -d -m 0700 -o 1000 -g 1000 "$SIGN_DIR"
if [[ -n "$SIGN_TAR" ]]; then
  if [[ -z "$(sudo ls -A "$SIGN_DIR")" ]]; then
    log "restoring signing keys into $SIGN_DIR"
    sudo tar -xf "$SIGN_TAR" -C "$SIGN_DIR" && sudo chown -R 1000:1000 "$SIGN_DIR" && sudo chmod -R go-rwx "$SIGN_DIR"
  else
    warn "$SIGN_DIR is not empty; --sign-keys ignored"
  fi
fi
if [[ ! -s "$BACKEND_DIR/data/geoip/dbip-city-lite.mmdb" ]]; then
  log "downloading the GeoIP database (DB-IP lite, ~120 MB)"
  bash "$BACKEND_DIR/scripts/update-geoip.sh" || warn "geoip download failed; login geolocation stays empty"
fi
mkdir -p "$BACKEND_DIR/data/geoip"

# ---------------- 7. datastores (+ optional restore) ----------------
dc config --quiet || die "docker-compose.yml / .env is invalid"
log "starting postgres + redis"
dc up -d --wait --wait-timeout 180 postgres redis
tables=$(dc exec -T postgres sh -c 'psql -tA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select count(*) from information_schema.tables where table_schema='"'"'public'"'"'"')
FRESH_DB=0; [[ "${tables//[[:space:]]/}" == 0 ]] && FRESH_DB=1
if [[ -n "$RESTORE_DB" ]]; then
  [[ -f "$RESTORE_DB" ]] || die "--restore-db $RESTORE_DB not found"
  if [[ $FRESH_DB -eq 1 ]]; then
    log "restoring database from $RESTORE_DB"
    if [[ "$RESTORE_DB" == *.gz ]]; then gunzip -c "$RESTORE_DB"; else cat "$RESTORE_DB"; fi \
      | dc exec -T postgres sh -c 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null
    FRESH_DB=0
  else
    warn "database already has tables; --restore-db ignored (never overwrites data)"
  fi
fi

# ---------------- 8. images ----------------
export FE_GIT_SHA BE_GIT_SHA
FE_GIT_SHA=$(git -C "$FRONTEND_DIR" rev-parse HEAD); BE_GIT_SHA=$(git -C "$BACKEND_DIR" rev-parse HEAD)
log "building backend image (api, migrate, renderer with Chrome, office with LibreOffice: first build ~8-12 min)"
dc --profile tools build api migrate renderer office
FE_PRINT_GIT_SHA=$(git -C "$FRONTEND_PRINT_DIR" rev-parse HEAD 2>/dev/null || true); export FE_PRINT_GIT_SHA
grep -q PRINT_ALLOW_HTTP_ORIGIN "$FRONTEND_PRINT_DIR/src/lib/csp.ts" 2>/dev/null \
  || die "$FRONTEND_PRINT_DIR lacks PRINT_ALLOW_HTTP_ORIGIN (frontend 8ea5eca+); see PLAN.md fallback (print-netns)"
dc build frontend-print
log "building frontend image"
dc build frontend

# ---------------- 9. app containers ----------------
if [[ $FRESH_DB -eq 1 && ! -f "$STACK_DIR/.seeded" ]]; then
  log "fresh database: migrations + first-run seed"
  dc --profile tools run --rm --no-deps -e RUN_SEED=true migrate
  date -u +%FT%TZ > "$STACK_DIR/.seeded"
else
  log "migrations (prisma migrate deploy, idempotent)"
  dc --profile tools run --rm --no-deps migrate
fi
if systemctl is-active --quiet resume-builder-backend 2>/dev/null; then
  die "a systemd resume-builder-backend service is active on this host; follow the cutover in PLAN.md instead"
fi
log "starting renderer (+ print view) and office runner"
dc up -d --no-build --wait --wait-timeout 180 office renderer frontend-print
log "starting api A + B"
dc up -d --no-build --wait --wait-timeout 180 api
dc up -d --no-build --wait --wait-timeout 180 api-b
log "starting frontend A + B"
dc up -d --no-build --wait --wait-timeout 180 frontend frontend-b

# ---------------- 10. nginx ----------------
SITE=/etc/nginx/sites-available/resume-builder
install_managed "$STACK_DIR/nginx/snippets/rb-hide-headers.conf" /etc/nginx/snippets/rb-hide-headers.conf 0644 sudo
install_managed "$STACK_DIR/nginx/conf.d/cloudflare-realip.conf" /etc/nginx/conf.d/cloudflare-realip.conf 0644 sudo
if [[ -f /usr/lib/nginx/modules/ngx_http_brotli_filter_module.so ]]; then
  install_managed "$STACK_DIR/nginx/conf.d/rb-brotli.conf" /etc/nginx/conf.d/rb-brotli.conf 0644 sudo
fi
sudo install -d -m 0755 /var/www/certbot
[[ -L /etc/nginx/sites-enabled/default ]] && sudo rm -f /etc/nginx/sites-enabled/default   # only the symlink

install_site() { # template
  local tmp backup=""; tmp=$(mktemp)
  sed -e "s|__SERVER_NAME__|$SERVER_NAME|g" -e "s|__CERT_NAME__|$DOMAIN|g" \
      -e "s|__API_PRIMARY__|127.0.0.1:4000|g" -e "s|__API_BACKUP__|127.0.0.1:4001|g" "$1" > "$tmp"
  if [[ -f "$SITE" ]]; then
    cmp -s "$tmp" "$SITE" && { rm -f "$tmp"; log "nginx site unchanged"; return 0; }
    backup="$SITE.bak-$(date +%Y%m%d-%H%M%S)"; sudo cp -p "$SITE" "$backup"
  fi
  sudo install -m 0644 "$tmp" "$SITE"; rm -f "$tmp"
  sudo ln -sfn "$SITE" /etc/nginx/sites-enabled/resume-builder
  if ! sudo nginx -t; then
    if [[ -n "$backup" ]]; then sudo cp -p "$backup" "$SITE"; else sudo rm -f "$SITE" /etc/nginx/sites-enabled/resume-builder; fi
    die "nginx -t failed; previous site restored, nothing reloaded"
  fi
  sudo systemctl reload nginx
  log "nginx site installed and reloaded ($SERVER_NAME)"
}
CERT=/etc/letsencrypt/live/$DOMAIN/fullchain.pem
if ! sudo test -s "$CERT"; then
  install_site "$STACK_DIR/nginx/resume-builder.bootstrap.conf"
  if [[ $SKIP_TLS -eq 1 ]]; then
    warn "--skip-tls: no certificate; the site shows 503 until you re-run without --skip-tls"
  else
    [[ -n "$EMAIL" ]] || die "no Let's Encrypt e-mail: pass --email or set LETSENCRYPT_EMAIL"
    d_args=(-d "$DOMAIN"); [[ "$DOMAIN" == www.* ]] || d_args+=(-d "www.$DOMAIN")
    sudo certbot certonly --webroot -w /var/www/certbot "${d_args[@]}" --cert-name "$DOMAIN" \
      --non-interactive --agree-tos --email "$EMAIL" --no-eff-email --keep-until-expiring \
      || die "certbot failed (DNS must point here and port 80 must be open; see the Cloudflare note in --help)"
  fi
fi
if sudo test -s "$CERT"; then
  sudo test -f /etc/letsencrypt/options-ssl-nginx.conf || sudo curl -fsSL -o /etc/letsencrypt/options-ssl-nginx.conf \
    https://raw.githubusercontent.com/certbot/certbot/main/certbot-nginx/src/certbot_nginx/_internal/tls_configs/options-ssl-nginx.conf
  sudo test -f /etc/letsencrypt/ssl-dhparams.pem || sudo openssl dhparam -out /etc/letsencrypt/ssl-dhparams.pem 2048
  install_site "$STACK_DIR/nginx/resume-builder.conf.template"
  printf '#!/bin/sh\nnginx -t && systemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh >/dev/null
  sudo chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
fi

# ---------------- 11. firewall note ----------------
if command -v ufw >/dev/null && sudo ufw status | grep -q '^Status: active'; then
  sudo ufw status | grep -qE '^(80|443|80,443)/tcp' || warn "UFW is active without 80/443 rules; allow them (or only Cloudflare ranges)"
fi

# ---------------- 12. health checks ----------------
ok=1
chk() { local c; c=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "${@:2}" || true); if [[ $c == 200 ]]; then log "OK   $1"; else warn "FAIL $1 (HTTP $c)"; ok=0; fi; }
chk "api A  :4000/health"       http://127.0.0.1:4000/health
chk "api B  :4001/health"       http://127.0.0.1:4001/health
for c in be-api-a be-api-b be-renderer be-office fe-a fe-b fe-print; do   # container_name values in docker-compose.yml
  st=$(docker_ inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$c" 2>/dev/null || echo missing)
  if [[ $st == healthy ]]; then log "OK   $c ($st)"; else warn "FAIL $c ($st)"; ok=0; fi
done
chk "frontend A :3000"          http://127.0.0.1:3000/robots.txt
chk "frontend B :3001"          http://127.0.0.1:3001/robots.txt
if sudo test -s "$CERT"; then
  chk "https://$DOMAIN/nginx-health" --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/nginx-health"
  chk "https://$DOMAIN/rb-api/health" --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/rb-api/health"
  chk "https://$DOMAIN/"              --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/"
fi
if ss -ltnH | awk '{print $4}' | grep -E ':(3000|3001|4000|4001|4090|5432|6379)$' | grep -Ev '^(127\.0\.0\.1|\[::1\]):' ; then
  warn "an app port is listening on a non-loopback address (above)"; ok=0
fi
dc ps
[[ $ok -eq 1 ]] && log "ALL CHECKS PASSED - https://$DOMAIN" || warn "some checks failed (see above)"
log "deploy updates: frontend $FRONTEND_DIR/fe-deploy.sh (both scripts detect this layout: project $P, $STACK_DIR/docker-compose.yml; add --dry-run to preview), backend $BACKEND_DIR/be-deploy.sh"
