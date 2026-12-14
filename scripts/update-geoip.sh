#!/usr/bin/env bash
# =============================================================================
# update-geoip.sh - download / refresh the free DB-IP "IP to City Lite" database (CC BY 4.0, https://db-ip.com)
# used for offline login geolocation. No account or key is needed; nothing secret is read or printed.
# DB-IP publishes a new file every month (this month's file, else last month's is used).
#
# Where it writes (first match wins):
#   1. the FILE argument
#   2. the stack layout: GEOIP_DIR from layout.env (RB_LAYOUT=/path/layout.env, default <base>/stack/layout.env where
#      <base> = the folder above this repo, e.g. ~/cvotter-prod). That is the dir the api containers bind-mount read-only
#      at /app/data/geoip (deploy/stack/docker-compose.yml), so the live server reads exactly this file.
#   3. $GEOIP_DB_PATH (host/systemd setups), else <repo>/data/geoip/dbip-city-lite.mmdb (local development)
# The file is swapped atomically: download to a temp file in the target dir, gunzip, validate (size + MaxMind metadata
# marker + City database type), keep the previous file as <file>.prev (hard link), then rename over the target.
# A failed download or an invalid file never touches the current database. No container restart is needed: the api reads
# the whole file into memory on first lookup and drops it after GEOIP_IDLE_MS (default 10 min) without lookups, so the
# next lookup after that loads the new file (a restart also picks it up at once).
#
# Usage: bash scripts/update-geoip.sh [--dry-run] [--print-target] [--print-cron] [FILE]
#   --dry-run       show the target and the URLs, download nothing
#   --print-target  print the resolved target file and exit
#   --print-cron    print an OPTIONAL monthly crontab line for this layout (installs nothing; add it with crontab -e)
# Env: RB_LAYOUT (layout.env path), GEOIP_DB_PATH (fallback target), GEOIP_URL_BASE (mirror/test source, default DB-IP).
# Exit: 0 updated or already current, 1 download/validation failed (old database kept), 2 usage/layout error.
# =============================================================================
set -euo pipefail
umask 022

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(dirname "$SCRIPT_DIR")
BASE_DIR=${BASE_DIR:-$(dirname "$REPO_DIR")}
RB_LAYOUT=${RB_LAYOUT:-$BASE_DIR/stack/layout.env}
DB_NAME=dbip-city-lite.mmdb

log() { echo "[geoip] $*"; }
die() { echo "[geoip] ERROR: $1" >&2; exit "${2:-1}"; }

DRY=0; PRINT_TARGET=0; PRINT_CRON=0; ARG=""
while (( $# )); do
  case $1 in
    --dry-run) DRY=1 ;;
    --print-target) PRINT_TARGET=1 ;;
    --print-cron) PRINT_CRON=1 ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    -*) die "unknown option $1 (see --help)" 2 ;;
    *) [[ -z $ARG ]] || die "only one FILE argument" 2; ARG=$1 ;;
  esac
  shift
done

# GEOIP_DIR from layout.env: read as text (never sourced; layout.env holds no secrets)
layout_geoip_dir() {
  [[ -f $RB_LAYOUT ]] || return 1
  local v
  v=$(grep -E '^GEOIP_DIR=' "$RB_LAYOUT" | tail -n 1 | cut -d= -f2-) || return 1
  v=${v%\"}; v=${v#\"}; v=${v%\'}; v=${v#\'}
  [[ -n $v ]] || return 1
  printf '%s\n' "$v"
}

if [[ -n $ARG ]]; then
  TARGET=$ARG; SRC="argument"
elif GDIR=$(layout_geoip_dir); then
  TARGET=$GDIR/$DB_NAME; SRC="layout $RB_LAYOUT (GEOIP_DIR)"
elif [[ -n ${RB_LAYOUT_REQUIRED:-} ]]; then
  die "RB_LAYOUT_REQUIRED is set but $RB_LAYOUT has no GEOIP_DIR" 2
elif [[ -n ${GEOIP_DB_PATH:-} ]]; then
  TARGET=$GEOIP_DB_PATH; SRC="GEOIP_DB_PATH"
else
  TARGET=$REPO_DIR/data/geoip/$DB_NAME; SRC="repo default (no layout.env at $RB_LAYOUT)"
fi
[[ $TARGET == /* ]] || TARGET=$REPO_DIR/$TARGET   # relative paths are relative to the repo (as GEOIP_DB_PATH in the api)
DIR=$(dirname "$TARGET")

if (( PRINT_TARGET )); then echo "$TARGET"; exit 0; fi
if (( PRINT_CRON )); then
  [[ -n ${GDIR:-} && -z $ARG ]] || log "note: no layout.env found; the line below uses the resolved target $TARGET" >&2
  echo "# OPTIONAL: monthly GeoIP refresh (04:15 on the 3rd, server time). Add with: crontab -e   (nothing is installed by this script)"
  printf '15 4 3 * * RB_LAYOUT=%q timeout 900 bash %q >>%q 2>&1\n' "$RB_LAYOUT" "$SCRIPT_DIR/update-geoip.sh" "$DIR/update-geoip.log"
  exit 0
fi

THIS_MONTH=$(date -u +%Y-%m)
LAST_MONTH=$(date -u -d "$(date -u +%Y-%m-01) -1 month" +%Y-%m)
GEOIP_URL_BASE=${GEOIP_URL_BASE:-https://download.db-ip.com/free}   # override only for a mirror or tests (file:// works)
url_for() { echo "${GEOIP_URL_BASE%/}/dbip-city-lite-$1.mmdb.gz"; }

log "target $TARGET (from $SRC)"
if (( DRY )); then
  log "DRY-RUN would download $(url_for "$THIS_MONTH") (fallback $(url_for "$LAST_MONTH")) into a temp file in $DIR,"
  log "DRY-RUN validate it, keep the current file as $TARGET.prev and rename the new one over $TARGET"
  exit 0
fi

mkdir -p "$DIR"
[[ -w $DIR ]] || die "$DIR is not writable by $(id -un)" 2
command -v flock >/dev/null && { exec 8>"$DIR/.update-geoip.lock"; flock -n 8 || die "another update-geoip.sh is running on $DIR"; }
TMP=$(mktemp "$DIR/.dbip.XXXXXX")
trap 'rm -f "$TMP" "$TMP.gz"' EXIT

fetch() {
  log "downloading $(url_for "$1")"
  curl -fsSL --retry 2 --connect-timeout 20 --max-time 600 -o "$TMP.gz" "$(url_for "$1")"
}
fetch "$THIS_MONTH" || fetch "$LAST_MONTH" || die "download failed (this and last month); current database kept"

gunzip -c "$TMP.gz" > "$TMP" || die "gunzip failed; current database kept"
rm -f "$TMP.gz"
SIZE=$(stat -c %s "$TMP")
(( SIZE >= 50000000 )) || die "downloaded file is too small ($SIZE bytes); current database kept"
# MaxMind DB format: the metadata section near the end starts with \xAB\xCD\xEF"MaxMind.com" and names the database type
META=$(tail -c 131072 "$TMP" | LC_ALL=C grep -a -o -E 'MaxMind\.com|DBIP-City[A-Za-z-]*|City' | sort -u | tr '\n' ' ' || true)
[[ $META == *MaxMind.com* && $META == *City* ]] || die "not a MaxMind City database (metadata: ${META:-none}); current database kept"

if [[ -f $TARGET ]] && cmp -s "$TMP" "$TARGET"; then
  log "already current: $TARGET ($((SIZE / 1024 / 1024)) MB), nothing changed"
  exit 0
fi
chmod 644 "$TMP"
PREV="no previous file"
if [[ -f $TARGET ]]; then ln -f "$TARGET" "$TARGET.prev"; PREV="previous kept as $TARGET.prev"; fi
mv -f "$TMP" "$TARGET"
log "updated $TARGET ($((SIZE / 1024 / 1024)) MB; $PREV)."
log "No restart needed: the api loads the new file after its idle unload (GEOIP_IDLE_MS, default 10 min without lookups)."
