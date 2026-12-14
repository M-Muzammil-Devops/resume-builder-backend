#!/usr/bin/env bash
# =============================================================================
# adopt.sh - move the RUNNING CVotter app containers into the repo "stack" layout, one at a time, with health gates
#            and automatic restore. 2026-12-14. Never builds, never touches db/redis, reuses the images already running.
#
# Usage:  <base>/backend/deploy/stack/adopt.sh [--layout FILE] [--dry-run] [--yes] [--gate-timeout S]
#                                              [--fail-gate SVC] [--remove-old] <SERVICE...|all>
#         <base>/backend/deploy/stack/adopt.sh [--layout FILE] --restore <SERVICE...>
#   SERVICE: api api-b frontend frontend-b renderer office frontend-print       all = in exactly that order
#   --layout      default: <this repo>/../stack/layout.env (setup-server.sh writes it)
#   --fail-gate   TEST ONLY: force the health gate of SVC to fail (proves the auto-restore)
#   --remove-old  after ALL services passed, delete the stopped *-pre-adopt-* containers (default: keep them for --restore)
#   --restore     undo a finished adoption of SERVICE: the newest *-pre-adopt-* container is renamed back, its restart
#                 policy restored and started (swap: after the adopted one is stopped; overlap: before), then the adopted
#                 container is REMOVED (logs saved; a stopped leftover would be re-used by the next compose "up")
#
# Per service (container names are fixed, so old and new cannot both hold the name):
#   preflight  the container exists and is not yet in project RB_PROJECT (else: skipped, already adopted); its image id
#              equals the image compose would use (no rebuild, no image change); db/redis healthy; memory >= MIN_AVAIL_MB
#   SWAP  (api, api-b, frontend, frontend-b: they publish host ports) - needs the A/B partner serving 200 first:
#         docker stop -t 35 <c> -> rename <c>-pre-adopt-<ts> (restart=no) -> rb_up <svc> (guarded, --no-deps --no-build)
#         -> gate. Gate fails: the new container is removed (logs saved), the old one renamed back, its restart policy
#         restored, started and gated again. The partner serves the whole time (nginx upstream retry / backup).
#   OVERLAP (renderer, office, frontend-print: no host ports, reached by DNS alias on an internal network):
#         rename the RUNNING <c> to <c>-pre-adopt-<ts> (keeps serving under the same alias) -> rb_up <svc> -> the new
#         container joins the same alias -> gate the NEW one directly by its IP -> stop the old one (drains
#         in-flight jobs, SHUTDOWN_TIMEOUT 25 s). Gate fails: the new one is removed, the old one (never stopped) is
#         renamed back. Expected blip: none for most requests; while both run, the alias resolves to both, so a request
#         that lands on the new container in its first seconds may fail once (the gate waits for health first).
#   gate   docker health = healthy, then: api /health 200 + app sha = old sha; frontend / 200 + version.json sha =
#          old sha; renderer html->PDF (%PDF) via api; office DOCX->PDF (%PDF) via api; frontend-print /robots.txt 200 +
#          version.json sha = old sha via api. Old vs new runtime config is diffed (env values hashed) into the log dir.
#   db/redis: container id + StartedAt are compared before and after every step (any change = FATAL, stop).
# Logs: $STACK_DIR/logs/adopt-<ts>/   Lock + scratch: $STACK_DIR/run/
# =============================================================================
set -euo pipefail
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
LAYOUT_FILE=${RB_LAYOUT:-$(realpath -m "$SCRIPT_DIR/../../../stack/layout.env")}
DRY=0; YES=0; GATE_TIMEOUT=${GATE_TIMEOUT:-150}; FAIL_GATE=""; REMOVE_OLD=0; MODE=adopt; MIN_AVAIL_MB=${MIN_AVAIL_MB:-1000}
ORDER=(api api-b frontend frontend-b renderer office frontend-print)
SVCS=()
while (( $# )); do
  case $1 in
    --layout) LAYOUT_FILE=$2; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --yes) YES=1; shift ;;
    --gate-timeout) GATE_TIMEOUT=$2; shift 2 ;;
    --fail-gate) FAIL_GATE=$2; shift 2 ;;
    --remove-old) REMOVE_OLD=1; shift ;;
    --restore) MODE=restore; shift ;;
    -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
    all) SVCS+=("${ORDER[@]}"); shift ;;
    api|api-b|frontend|frontend-b|renderer|office|frontend-print) SVCS+=("$1"); shift ;;
    *) echo "unknown argument $1 (see --help)" >&2; exit 1 ;;
  esac
done
(( ${#SVCS[@]} )) || { echo "name the services (or all); see --help" >&2; exit 1; }

# shellcheck source=stack-lib.sh
. "$SCRIPT_DIR/stack-lib.sh"
rb_load_layout "$LAYOUT_FILE"
TS=$(date +%Y%m%d-%H%M%S)
LOGDIR=$STACK_DIR/logs/adopt-$TS
log() { echo "[$(TZ=Asia/Karachi date '+%F %T PKT')] $*"; [[ -d $LOGDIR ]] && echo "[$(date '+%F %T')] $*" >> "$LOGDIR/adopt.log"; return 0; }
die() { log "ERROR: $*"; exit 1; }
RUN_DIR=$STACK_DIR/run          # locks + scratch files (no /tmp dependencies)
mkdir -p "$RUN_DIR"
(( DRY )) || { mkdir -p "$LOGDIR"; chmod 700 "$LOGDIR"; }
exec 9>"$RUN_DIR/adopt.lock"; flock -n 9 || die "another adopt.sh for $RB_PROJECT is running"

is_swap() { case $1 in api|api-b|frontend|frontend-b) return 0 ;; *) return 1 ;; esac; }
port_of() { case $1 in api) echo "$API_A_PORT" ;; api-b) echo "$API_B_PORT" ;; frontend) echo "$FE_A_PORT" ;; frontend-b) echo "$FE_B_PORT" ;; esac; }
partner_of() { case $1 in api) echo api-b ;; api-b) echo api ;; frontend) echo frontend-b ;; frontend-b) echo frontend ;; esac; }
url_of() { case $1 in api|api-b) echo "http://127.0.0.1:$(port_of "$1")/health" ;; *) echo "http://127.0.0.1:$(port_of "$1")/" ;; esac; }
code() { curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$1" || true; }
proj_of() { local p; p=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$1" 2>/dev/null) || p=""; echo "$p"; }
img_of_ctr() { local i; i=$(docker inspect -f '{{.Image}}' "$1" 2>/dev/null) || i=""; echo "$i"; }
ip_on() { docker inspect -f "{{with index .NetworkSettings.Networks \"$2\"}}{{.IPAddress}}{{end}}" "$1" 2>/dev/null || true; }
net_of() { case $1 in renderer|frontend-print) echo "$RENDER_NETWORK" ;; office) echo "$OFFICE_NETWORK" ;; esac; }
avail_mb() { awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo; }
short() { echo "${1:0:7}"; }
sid() { local x=${1#sha256:}; echo "${x:0:12}"; }
# app sha baked in the image (version.json), "" if unknown
sha_of() { # ctr svc
  local f=/app/dist/version.json
  case $2 in frontend|frontend-b|frontend-print) f=/app/public/version.json ;; esac
  docker exec "$1" cat "$f" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("sha",""))' 2>/dev/null || true
}
# image compose would use for SVC (resolved id)
CFG_JSON=""
want_image() { # svc
  [[ -n $CFG_JSON ]] || CFG_JSON=$("${RB_C[@]}" config --format json)
  local ref; ref=$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["services"][sys.argv[1]]["image"])' "$1" <<<"$CFG_JSON")
  docker image inspect -f '{{.Id}}' "$ref" 2>/dev/null || echo "missing:$ref"
}

wait_healthy() { # ctr timeout
  local t=0 st=""
  while (( t < $2 )); do
    st=$(rb_health "$1")
    case $st in healthy) return 0 ;; exited|dead|missing) log "  $1 is $st"; return 1 ;; esac
    sleep 3; t=$((t+3))
  done
  log "  $1 not healthy within $2 s (last: $st)"; return 1
}

# smoke tests run inside the api container (node 22, has RENDERER_SECRET / OFFICE_SECRET); target = the NEW container's IP
SMOKE_DOCX=""
make_docx() {
  [[ -n $SMOKE_DOCX ]] && return 0
  SMOKE_DOCX=$RUN_DIR/adopt-smoke.docx
  python3 - "$SMOKE_DOCX" <<'PY'
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED)
z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
z.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
z.writestr("word/document.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>CVotter adopt smoke test</w:t></w:r></w:p></w:body></w:document>')
z.close()
PY
}
smoke() { # svc ip   -> prints a one-line result, returns 0/1
  local api; api=$(rb_ctr api)
  [[ $(rb_health "$api") == healthy ]] || api=$(rb_ctr api-b)
  case $1 in
    renderer)
      docker exec "$api" node -e '
        fetch("http://"+process.argv[1]+":4100/v1/render/html",{method:"POST",headers:{"content-type":"application/json","x-service-secret":process.env.RENDERER_SECRET},
          body:JSON.stringify({html:"<html><body><h1>CVotter adopt smoke</h1><p>\u0627\u0631\u062f\u0648</p></body></html>",pageSize:"A4"}),signal:AbortSignal.timeout(60000)})
        .then(async r=>{const b=Buffer.from(await r.arrayBuffer()); const ok=r.status===200&&b.subarray(0,4).toString()==="%PDF"; console.log("renderer html->pdf status="+r.status+" bytes="+b.length+" pdf="+ok); process.exit(ok?0:1)})
        .catch(e=>{console.log("renderer smoke error "+e.message); process.exit(1)})' "$2" ;;
    office)
      make_docx
      docker exec -i "$api" node -e '
        const chunks=[]; process.stdin.on("data",c=>chunks.push(c)); process.stdin.on("end",()=>{
        fetch("http://"+process.argv[1]+":4200/v1/convert",{method:"POST",headers:{"content-type":"application/octet-stream","x-file-ext":"docx","x-service-secret":process.env.OFFICE_SECRET},
          body:Buffer.concat(chunks),signal:AbortSignal.timeout(90000)})
        .then(async r=>{const b=Buffer.from(await r.arrayBuffer()); const ok=r.status===200&&b.subarray(0,4).toString()==="%PDF"; console.log("office docx->pdf status="+r.status+" bytes="+b.length+" pdf="+ok); process.exit(ok?0:1)})
        .catch(e=>{console.log("office smoke error "+e.message); process.exit(1)})})' "$2" < "$SMOKE_DOCX" ;;
    frontend-print)
      docker exec "$api" node -e '
        fetch("http://"+process.argv[1]+":3000/robots.txt",{signal:AbortSignal.timeout(15000)})
        .then(r=>{console.log("frontend-print robots.txt status="+r.status); process.exit(r.status===200?0:1)})
        .catch(e=>{console.log("print smoke error "+e.message); process.exit(1)})' "$2" ;;
  esac
}

gate() { # svc ctr oldsha
  local svc=$1 c=$2 old=$3 new ip out
  wait_healthy "$c" "$GATE_TIMEOUT" || return 1
  if is_swap "$svc"; then
    local u t=0 cd=""; u=$(url_of "$svc")
    while (( t < 60 )); do cd=$(code "$u"); [[ $cd == 200 ]] && break; sleep 2; t=$((t+2)); done
    log "  gate $svc: $u -> $cd"; [[ $cd == 200 ]] || return 1
  else
    ip=$(ip_on "$c" "$(net_of "$svc")"); [[ -n $ip ]] || { log "  gate $svc: no IP on $(net_of "$svc")"; return 1; }
    out=$(smoke "$svc" "$ip" 2>&1) || { log "  gate $svc: smoke FAILED: $out"; return 1; }
    log "  gate $svc: $out (new container $ip)"
  fi
  new=$(sha_of "$c" "$svc")
  if [[ -n $old && $new != "$old" ]]; then log "  gate $svc: app sha changed $(short "$old") -> $(short "$new")"; return 1; fi
  log "  gate $svc: app sha $(short "$new")$([[ -n $old ]] && echo ' (same as old)')"
  if [[ $FAIL_GATE == "$svc" ]]; then log "  gate $svc: FORCED FAILURE (--fail-gate test)"; return 1; fi
  return 0
}

DATA_FP0=$(rb_data_fingerprint)
check_data() { local now; now=$(rb_data_fingerprint); [[ $now == "$DATA_FP0" ]] || { log "FATAL: db/redis changed! was: $DATA_FP0 now: $now"; exit 3; }; }

restore_old() { # svc ctr bak policy
  local svc=$1 c=$2 bak=$3 pol=$4
  log "  RESTORE $c: removing the failed new container (logs saved), renaming $bak back"
  if docker inspect "$c" >/dev/null 2>&1; then
    docker logs --tail 200 "$c" > "$LOGDIR/$c.failed.log" 2>&1 || true
    docker rm -f "$c" >/dev/null
  fi
  docker rename "$bak" "$c"
  docker update --restart="$pol" "$c" >/dev/null
  [[ $(docker inspect -f '{{.State.Running}}' "$c") == true ]] || docker start "$c" >/dev/null
  if wait_healthy "$c" "$GATE_TIMEOUT"; then
    if is_swap "$svc"; then log "  restored $c: $(url_of "$svc") -> $(code "$(url_of "$svc")")"; else log "  restored $c: $(rb_health "$c")"; fi
  else
    log "FATAL: the restored $c is not healthy. Manual: docker logs $c; legacy deploy scripts still work."
    exit 4
  fi
}

adopt_one() {
  local svc=$1 c bak pol oldimg want oldsha partner purl rc=0
  c=$(rb_ctr "$svc"); bak="$c-pre-adopt-$TS"
  docker inspect "$c" >/dev/null 2>&1 || die "$c does not exist: nothing to adopt (a fresh server uses setup-server.sh --steps up)"
  if [[ $(proj_of "$c") == "$RB_PROJECT" ]]; then log "$svc: $c already in project $RB_PROJECT, skipped"; return 0; fi
  # a leftover container of this project/service (any name) would be RE-USED by compose instead of creating $c: refuse
  local stale; stale=$(docker ps -a --filter "label=com.docker.compose.project=$RB_PROJECT" --filter "label=com.docker.compose.service=$svc" --format '{{.Names}}')
  [[ -z $stale ]] || die "$svc: leftover container(s) of project $RB_PROJECT service $svc: $stale (inspect/remove them first; nothing was changed)"
  oldimg=$(img_of_ctr "$c"); want=$(want_image "$svc")
  [[ $oldimg == "$want" ]] || die "$svc: running image $(sid "$oldimg") != compose image $(sid "$want") (adopt never changes images; retag or deploy first)"
  oldsha=$(sha_of "$c" "$svc"); pol=$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$c")
  rb_data_ready 30 || die "db/redis not healthy; not touching anything"
  (( $(avail_mb) >= MIN_AVAIL_MB )) || die "only $(avail_mb) MB available (< $MIN_AVAIL_MB); stop"
  log "== $svc ($c): project $(proj_of "$c") -> $RB_PROJECT, image $(sid "$oldimg"), app $(short "$oldsha"), mode $(is_swap "$svc" && echo swap || echo overlap)"
  if (( DRY )); then
    rb_up --dry --force-recreate "$svc" | while read -r l; do log "  $l"; done
    if is_swap "$svc"; then log "  DRY-RUN: partner $(partner_of "$svc") $(url_of "$(partner_of "$svc")") -> $(code "$(url_of "$(partner_of "$svc")")") (must be 200)"; fi
    return 0
  fi
  rb_ctr_fingerprint "$c" > "$LOGDIR/$c.old.cfg"
  if is_swap "$svc"; then
    partner=$(partner_of "$svc"); purl=$(url_of "$partner")
    [[ $(code "$purl") == 200 ]] || die "$svc: partner $partner ($purl) is not serving 200; refusing to stop $c"
    log "  stop $c (partner $partner serves)"; docker stop -t 35 "$c" >/dev/null
    docker rename "$c" "$bak"; docker update --restart=no "$bak" >/dev/null
  else
    log "  rename running $c -> $bak (keeps serving under the alias)"
    docker rename "$c" "$bak"
  fi
  rb_up --force-recreate "$svc" > "$LOGDIR/$svc.up.log" 2>&1 || rc=$?
  if (( rc == 2 )); then cat "$LOGDIR/$svc.up.log"; log "FATAL: db/redis changed during up"; exit 3; fi
  if (( rc != 0 )) || ! gate "$svc" "$c" "$oldsha"; then
    if (( rc != 0 )); then log "  up failed: $(tail -3 "$LOGDIR/$svc.up.log" | tr '\n' ' ')"; fi
    log "  GATE FAILED for $svc: auto-restore"
    restore_old "$svc" "$c" "$bak" "$pol"
    check_data
    log "STOP: $svc restored to its previous container (image $(sid "$oldimg")); nothing after it was touched"
    exit 1
  fi
  if ! is_swap "$svc"; then
    log "  new $c passed; stopping the old one ($bak, drains in-flight jobs)"
    docker stop -t 35 "$bak" >/dev/null; docker update --restart=no "$bak" >/dev/null
  fi
  rb_ctr_fingerprint "$c" > "$LOGDIR/$c.new.cfg"
  if diff "$LOGDIR/$c.old.cfg" "$LOGDIR/$c.new.cfg" > "$LOGDIR/$c.cfg.diff"; then log "  runtime config old == new"
  else log "  runtime config differences (< old, > new; env values hashed):"; grep -E '^[<>]' "$LOGDIR/$c.cfg.diff" | while read -r l; do log "    $l"; done; fi
  check_data
  log "  OK $svc: $c now in project $RB_PROJECT (working_dir $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c")); old kept stopped as $bak"
  if [[ $svc == api || $svc == frontend ]]; then sleep 6; fi   # nginx fail_timeout (5 s) for this one expires before its partner goes down
}

restore_one() {
  local svc=$1 c bak list
  c=$(rb_ctr "$svc")
  list=$(docker ps -a --format '{{.Names}}'); bak=$(grep -E "^$c-pre-adopt-[0-9-]+$" <<<"$list" | sort | tail -1 || true)
  [[ -n $bak ]] || die "$svc: no $c-pre-adopt-* container to restore"
  [[ $(proj_of "$c") == "$RB_PROJECT" ]] || die "$svc: $c is not the adopted one (project $(proj_of "$c")); nothing to undo"
  if is_swap "$svc"; then [[ $(code "$(url_of "$(partner_of "$svc")")") == 200 ]] || die "$svc: partner not serving; refusing"; fi
  log "== restore $svc: $c (project $RB_PROJECT) -> $bak"
  if (( DRY )); then log "  DRY-RUN would remove the adopted $c (logs saved) and bring back $bak"; return 0; fi
  docker logs --tail 200 "$c" > "$LOGDIR/$c.adopted.log" 2>&1 || true
  if is_swap "$svc"; then
    # host port: the adopted one must be gone before the old one can bind it (the partner serves meanwhile)
    docker stop -t 35 "$c" >/dev/null; docker rm "$c" >/dev/null
    docker rename "$bak" "$c"; docker update --restart=unless-stopped "$c" >/dev/null; docker start "$c" >/dev/null
    wait_healthy "$c" "$GATE_TIMEOUT" || die "restored $c is not healthy"
  else
    # alias only: bring the old one back first, then remove the adopted one (no gap)
    docker rename "$c" "$c-reverting-$TS"; docker rename "$bak" "$c"; docker update --restart=unless-stopped "$c" >/dev/null; docker start "$c" >/dev/null
    wait_healthy "$c" "$GATE_TIMEOUT" || die "restored $c is not healthy (the adopted one still runs as $c-reverting-$TS)"
    docker stop -t 35 "$c-reverting-$TS" >/dev/null; docker rm "$c-reverting-$TS" >/dev/null
  fi
  check_data
  # the adopted container is REMOVED (not kept): a stopped container labelled project/service would be re-used by the next "up"
  log "  restored $svc ($c, project $(proj_of "$c")); the adopted container was removed (logs: $LOGDIR/$c.adopted.log)"
}

log "adopt.sh mode=$MODE project=$RB_PROJECT layout=$RB_LAYOUT_FILE services=${SVCS[*]}$( ((DRY)) && echo ' (DRY RUN)') db/redis: $DATA_FP0"
rb_guard || die "guard refused the compose config"
if [[ $MODE == adopt && $DRY == 0 && $YES == 0 ]]; then
  [[ -t 0 ]] || die "not confirmed: pass --yes (or run in a terminal)"
  read -r -p "Adopt ${SVCS[*]} into project $RB_PROJECT? Type yes: " a; [[ $a == yes ]] || die "not confirmed"
fi
for s in "${SVCS[@]}"; do if [[ $MODE == adopt ]]; then adopt_one "$s"; else restore_one "$s"; fi; done
check_data
if (( REMOVE_OLD && ! DRY )) && [[ $MODE == adopt ]]; then
  for s in "${SVCS[@]}"; do c=$(rb_ctr "$s"); if docker inspect "$c-pre-adopt-$TS" >/dev/null 2>&1; then docker rm "$c-pre-adopt-$TS" >/dev/null; log "removed $c-pre-adopt-$TS"; fi; done
fi
if [[ -n $SMOKE_DOCX ]]; then rm -f "$SMOKE_DOCX"; fi
log "DONE ($MODE): db/redis unchanged ($DATA_FP0)$( ((DRY)) && echo '; dry run, nothing changed')"
for s in "${SVCS[@]}"; do c=$(rb_ctr "$s"); log "  $c $(rb_health "$c") project=$(proj_of "$c") image=$(sid "$(img_of_ctr "$c")")"; done
