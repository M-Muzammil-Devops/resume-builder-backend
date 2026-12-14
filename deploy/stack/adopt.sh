#!/usr/bin/env bash
# =============================================================================
# adopt.sh - move the RUNNING CVotter app containers into the repo "stack" layout, one at a time, with health gates,
#            automatic restore and a crash-safe journal. Never builds, never touches db/redis, reuses the images already running.
#
# RUN IT INSIDE tmux/screen (or: nohup <this script> --yes all > adopt.out 2>&1 &) so a dropped SSH session cannot interrupt it.
# If it is interrupted anyway (Ctrl-C, SIGTERM, SIGHUP, kill -9, reboot) the old container is brought back, see "Journal".
#
# Usage:  <base>/backend/deploy/stack/adopt.sh [--layout FILE] [--dry-run] [--yes] [--gate-timeout S] [--fail-gate SVC]
#                                              [--remove-old] [--allow-ssr-blip] <SERVICE...|all>
#         <base>/backend/deploy/stack/adopt.sh [--layout FILE] --restore <SERVICE...>   undo an adoption (also from a partial state)
#         <base>/backend/deploy/stack/adopt.sh [--layout FILE] --recover                resolve interrupted adoptions only
#         <base>/backend/deploy/stack/adopt.sh [--layout FILE] --status                 print the journal
#   SERVICE: frontend frontend-b api api-b renderer office frontend-print       all = in exactly that order
#            (the frontends go FIRST: they must use the nginx loopback API listener before api A is ever stopped)
#   --layout      default: <this repo>/../stack/layout.env (setup-server.sh writes it)
#   --fail-gate   TEST ONLY: force the health gate of SVC to fail (proves the auto-restore)
#   --pause-at    TEST ONLY: SVC:PHASE[:SECONDS] sleep after the journal reached PHASE (default 90 s), so a test can kill us there
#   --remove-old  after ALL services passed, delete the stopped *-pre-adopt-* containers (default: keep them for --restore)
#   --allow-ssr-blip  adopt api although a frontend still calls that single api replica (a ~7 s SSR error window)
#   --restore     undo a finished adoption of SERVICE: the newest *-pre-adopt-* container is renamed back, its ORIGINAL restart
#                 policy restored and started (swap: after the adopted one is stopped; overlap: before), then the adopted
#                 container is REMOVED (logs saved; a stopped leftover would be re-used by the next compose "up").
#                 Crash-safe like an adoption (journal + trap, see "Journal"); it never says "nothing to restore" for an old
#                 container that is not running and healthy (it starts it, or fails)
#
# Per service (container names are fixed, so old and new cannot both hold the name):
#   preflight  the container exists and is not yet in project RB_PROJECT (else: skipped, already adopted); its image id
#              equals the image compose would use (no rebuild, no image change); db/redis healthy; memory >= MIN_AVAIL_MB;
#              frontends: the nginx loopback API listener (SSR_API_PORT) answers /health 200; api: no frontend still calls
#              this single replica
#   SWAP  (api, api-b, frontend, frontend-b: they publish host ports) - needs the A/B partner serving 200 first:
#         docker stop -t 35 <c> -> rename <c>-pre-adopt-<ts> (restart=no) -> rb_up <svc> (guarded, --no-deps --no-build)
#         -> gate. Gate fails: the new container is removed (logs saved), the old one renamed back, its ORIGINAL restart
#         policy restored, started and gated again. The partner serves the whole time (nginx upstream retry / backup).
#   OVERLAP (renderer, office, frontend-print: no host ports, reached by DNS alias on an internal network):
#         rename the RUNNING <c> to <c>-pre-adopt-<ts> (keeps serving under the same alias) -> rb_up <svc> -> the new
#         container joins the same alias -> gate the NEW one directly by its IP -> stop the old one (drains
#         in-flight jobs, SHUTDOWN_TIMEOUT 25 s). Gate fails: the new one is removed, the old one (never stopped) is
#         renamed back. Expected blip: none for most requests; while both run, the alias resolves to both, so a request
#         that lands on the new container in its first seconds may fail once (the gate waits for health first).
#   gate   docker health = healthy, then: api /health 200 + app sha = old sha; frontend / 200 + SSR->API path (the
#          container's own API_INTERNAL_URL/health = 200) + version.json sha = old sha; renderer html->PDF (%PDF) via api;
#          office DOCX->PDF (%PDF) via api; frontend-print /robots.txt 200 + version.json sha = old sha via api.
#          Old vs new runtime config is diffed (env values hashed) into the log dir.
#   db/redis: container id + StartedAt are compared before and after every step (any change = FATAL, stop).
#
# Journal (crash safety). Before and after every mutating step the phase of the service in flight is written to
#   $STACK_DIR/run/adopt-state/<service>.state   (S_PHASE begin -> stopped -> renamed -> created -> gated -> stopped-old -> done;
#                                                 also the ORIGINAL restart policy and the pre-adopt container name)
# The trap (INT TERM HUP EXIT, ERR logged) restores the old container of the service in flight. After kill -9 / a reboot the
# next run (adopt, --restore or --recover) reads the journal and does the same BEFORE anything else: roll BACK to the old
# container (also from "old stopped and renamed, nothing new yet"), or roll FORWARD when the new container had already passed
# its gate. The docker state is the truth; a lost journal still lets it rename a lone *-pre-adopt-* container back.
# --restore is journaled the same way (S_PHASE restore-begin -> restore-stopped -> restore-removed -> restore-renamed -> restore-started
# for a swap service; restore-begin -> restore-reverting -> restore-renamed -> restore-started for an overlap service; the journal is
# dropped when the restore is complete). An interrupted restore is resolved from the docker state, the commit point being the moment
# the adopted container is gone (swap) / the old one got the service name (overlap): BEFORE it the restore is ABORTED (the adopted
# container runs again; run --restore again), AFTER it the restore is COMPLETED (old container named <c>, original restart policy,
# started, healthy). Either way the replica is running when the tool ends; a pending journal makes be-deploy.sh/fe-deploy.sh refuse.
# --status / --recover also list every service container that is missing, not running or has a *-reverting-* leftover (exit 1).
# Logs: $STACK_DIR/logs/adopt-<ts>/   Lock (pid file), journal and scratch: $STACK_DIR/run/
# =============================================================================
set -Eeuo pipefail
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
LAYOUT_FILE=${RB_LAYOUT:-$(realpath -m "$SCRIPT_DIR/../../../stack/layout.env")}
DRY=0; YES=0; GATE_TIMEOUT=${GATE_TIMEOUT:-150}; FAIL_GATE=""; REMOVE_OLD=0; MODE=adopt; MIN_AVAIL_MB=${MIN_AVAIL_MB:-1000}
PAUSE_AT=""; PAUSE_SECS=90; ALLOW_SSR_BLIP=0
ORDER=(frontend frontend-b api api-b renderer office frontend-print)
SVCS=()
while (( $# )); do
  case $1 in
    --layout) LAYOUT_FILE=$2; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --yes) YES=1; shift ;;
    --gate-timeout) GATE_TIMEOUT=$2; shift 2 ;;
    --fail-gate) FAIL_GATE=$2; shift 2 ;;
    --pause-at) IFS=: read -r _ps _pp _pt <<<"$2"; PAUSE_AT="$_ps:$_pp"; PAUSE_SECS=${_pt:-90}; shift 2 ;;
    --remove-old) REMOVE_OLD=1; shift ;;
    --allow-ssr-blip) ALLOW_SSR_BLIP=1; shift ;;
    --restore) MODE=restore; shift ;;
    --recover) MODE=recover; shift ;;
    --status) MODE=status; shift ;;
    -h|--help) sed -n '2,60p' "$0"; exit 0 ;;
    all) SVCS+=("${ORDER[@]}"); shift ;;
    api|api-b|frontend|frontend-b|renderer|office|frontend-print) SVCS+=("$1"); shift ;;
    *) echo "unknown argument $1 (see --help)" >&2; exit 1 ;;
  esac
done
case $MODE in adopt|restore) (( ${#SVCS[@]} )) || { echo "name the services (or all); see --help" >&2; exit 1; } ;; esac

# shellcheck source=stack-lib.sh
. "$SCRIPT_DIR/stack-lib.sh"
rb_load_layout "$LAYOUT_FILE"
TS=$(date +%Y%m%d-%H%M%S)
LOGDIR=$STACK_DIR/logs/adopt-$TS
# output may go to a closed terminal (SSH drop): writing must never abort the script or its recovery
log() { echo "[$(TZ=Asia/Karachi date '+%F %T PKT')] $*" 2>/dev/null || true; if [[ -d $LOGDIR ]]; then echo "[$(date '+%F %T')] $*" >> "$LOGDIR/adopt.log" 2>/dev/null || true; fi; return 0; }
die() { log "ERROR: $*"; exit 1; }
RUN_DIR=$STACK_DIR/run          # lock + journal + scratch files (no /tmp dependencies)
STATE_DIR=$RUN_DIR/adopt-state
mkdir -p "$RUN_DIR"
if (( ! DRY )) && [[ $MODE != status ]]; then mkdir -p "$LOGDIR"; chmod 700 "$LOGDIR"; fi

# ---------------- lock (pid file: a kill -9 cannot leave it held; children never inherit it) ----------------
LOCKF=$RUN_DIR/adopt.pid
acquire_lock() {
  local p
  if ( set -C; echo $$ > "$LOCKF" ) 2>/dev/null; then return 0; fi
  p=$(cat "$LOCKF" 2>/dev/null || true)
  if [[ -n $p ]] && kill -0 "$p" 2>/dev/null && tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | grep -q 'adopt\.sh'; then die "another adopt.sh (pid $p) is running for $RB_PROJECT"; fi
  log "stale lock of pid ${p:-?} (not running): taking it over"; echo $$ > "$LOCKF"
}
release_lock() { if [[ -f $LOCKF && $(cat "$LOCKF" 2>/dev/null) == "$$" ]]; then rm -f "$LOCKF"; fi; return 0; }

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
    case $svc in frontend|frontend-b)   # the SSR -> API path of THIS container (its own API_INTERNAL_URL)
      out=$(docker exec "$c" node -e 'const u=(process.env.API_INTERNAL_URL||"").replace(/\/$/,""); fetch(u+"/health",{signal:AbortSignal.timeout(8000)}).then(r=>{console.log("SSR->API "+u+"/health status="+r.status); process.exit(r.status===200?0:1)}).catch(e=>{console.log("SSR->API "+u+" error "+e.message); process.exit(1)})' 2>&1) || { log "  gate $svc: $out"; return 1; }
      log "  gate $svc: $out" ;;
    esac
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


# ---------------- journal + recovery ----------------
st_file() { echo "$STATE_DIR/$1.state"; }
S_BAK=""; S_POL=""; S_MODE=""; S_PHASE=""; S_RUN=""; S_REV=""
st_save() { # svc (writes the S_* globals; atomic)
  local f; f=$(st_file "$1"); mkdir -p "$STATE_DIR"
  printf 'S_BAK=%s\nS_POL=%s\nS_MODE=%s\nS_PHASE=%s\nS_RUN=%s\nS_REV=%s\nS_UPDATED=%s\n' "$S_BAK" "$S_POL" "$S_MODE" "$S_PHASE" "$TS" "$S_REV" "$(date +%FT%T)" > "$f.tmp"
  mv -f "$f.tmp" "$f"
}
st_load() { # svc -> S_* (empty + return 1 when there is no journal for it)
  local f; f=$(st_file "$1"); S_BAK=""; S_POL=""; S_MODE=""; S_PHASE=""; S_RUN=""; S_REV=""
  [[ -f $f ]] || return 1
  # shellcheck source=/dev/null
  . "$f"
}
st_drop() { rm -f "$(st_file "$1")" "$(st_file "$1").tmp"; }
# journal first, then the optional TEST pause ("wait" is interrupted at once by a trapped signal; a plain sleep is not)
jphase() { # svc PHASE
  S_PHASE=$2; st_save "$1"; log "  [journal] $1: $2"
  if [[ -n $PAUSE_AT && $PAUSE_AT == "$1:$2" ]]; then log "  TEST pause ${PAUSE_SECS}s at $1:$2"; sleep "$PAUSE_SECS" & wait $! || true; fi
}
restart_policy_of() { # ctr -> no | always | unless-stopped | on-failure[:N]
  local n m; n=$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$1"); m=$(docker inspect -f '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$1")
  if [[ $n == on-failure && $m != 0 ]]; then echo "on-failure:$m"; else echo "${n:-no}"; fi
}
pol_from_logs() { # fallback when the journal is lost: the policy the adopt log dir recorded for the old container
  local f p
  for f in $(ls -1t "$STACK_DIR"/logs/adopt-*/"$1".old.cfg 2>/dev/null || true); do p=$(sed -n 's/^restart //p' "$f" | head -1); if [[ -n $p ]]; then echo "$p"; return 0; fi; done
  return 0
}
newest_rev() { docker ps -a --format '{{.Names}}' | grep -E "^$1-reverting-[0-9]{8}-[0-9]{6}$" | sort | tail -1 || true; }
newest_bak() { docker ps -a --format '{{.Names}}' | grep -E "^$1-pre-adopt-[0-9]{8}-[0-9]{6}$" | sort | tail -1 || true; }
exists() { docker inspect "$1" >/dev/null 2>&1; }
ensure_running() { # ctr: start it if needed and wait until healthy (a docker stop that was still draining can stop it again: retry)
  local c=$1 i
  for i in 1 2 3 4; do
    [[ $(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null) == true ]] || docker start "$c" >/dev/null 2>&1 || true
    if wait_healthy "$c" "$GATE_TIMEOUT"; then return 0; fi
    sleep 5
  done
  return 1
}
wait_orphans() { # a compose "up" of an adopt that was killed with -9 may still be running: let it finish first
  local t=0
  while pgrep -f -- "--project-name $RB_PROJECT .* up -d" >/dev/null 2>&1 && (( t < 120 )); do
    (( t )) || log "  waiting for an orphaned 'compose up' of project $RB_PROJECT to finish"
    sleep 3; t=$((t+3))
  done
  return 0
}

# recover_restore SVC: resolve an interrupted --restore (journal loaded by the caller). Decided by the DOCKER STATE; the journal phase only
# says how far it got. The commit point is the moment the adopted container is gone (swap) / the old one got the service name (overlap):
#   before it: ABORT: the adopted container runs again (journal back to "done"; run --restore again)
#   after it:  COMPLETE: old container named <c>, original restart policy, started and healthy, the adopted leftover removed
recover_restore() {
  local svc=$1 c bak rev pol mode ph=$S_PHASE
  c=$(rb_ctr "$svc"); pol=$S_POL; mode=$S_MODE; bak=$S_BAK; rev=$S_REV
  if [[ -z $bak ]] || ! exists "$bak"; then bak=$(newest_bak "$c"); fi
  if [[ -z $rev ]] || ! exists "$rev"; then rev=$(newest_rev "$c"); fi
  if [[ -z $mode ]]; then if is_swap "$svc"; then mode=swap; else mode=overlap; fi; fi
  if [[ -z $pol ]]; then pol=$(pol_from_logs "$c"); fi; pol=${pol:-unless-stopped}
  log "RECOVER $svc: interrupted --restore (journal phase '${ph:-none}', $mode); old container ${bak:-none}, adopted-reverting ${rev:-none}, original restart policy $pol"
  if (( DRY )); then log "  DRY-RUN: would recover the interrupted restore of $svc"; return 0; fi
  if exists "$c" && [[ $(proj_of "$c") == "$RB_PROJECT" ]]; then
    if [[ -n $rev ]]; then log "ERROR: the adopted $c and $rev both exist: not touching either; fix by hand"; return 1; fi
    log "  the restore had not committed: ABORT, the adopted $c keeps serving (run --restore $svc again)"
    ensure_running "$c" || { log "FATAL: the adopted $c is not healthy (docker logs $c)"; return 1; }
    S_BAK=$bak; S_POL=$pol; S_MODE=$mode; S_REV=""; S_PHASE="done"; st_save "$svc"
    return 0
  fi
  if ! exists "$c" && [[ -n $rev ]]; then
    log "  the restore had not committed: ABORT, renaming the adopted $rev back to $c"
    docker rename "$rev" "$c"
    ensure_running "$c" || { log "FATAL: the adopted $c is not healthy (docker logs $c)"; return 1; }
    S_BAK=$bak; S_POL=$pol; S_MODE=$mode; S_REV=""; S_PHASE="done"; st_save "$svc"
    return 0
  fi
  if ! exists "$c"; then
    [[ -n $bak ]] || { log "ERROR: neither $c nor a *-pre-adopt-* / *-reverting-* container exists: nothing to restore automatically (image tag keep-rollback-*, be-deploy.sh --rollback)"; return 1; }
    log "  roll FORWARD: renaming the old $bak to $c"
    docker rename "$bak" "$c"
  elif [[ -n $bak ]]; then
    log "ERROR: $c (project $(proj_of "$c")) and $bak both exist: not touching either; fix by hand"; return 1
  else
    log "  roll FORWARD: $c is the old container ($(rb_health "$c")): policy + start"
  fi
  docker update --restart="$pol" "$c" >/dev/null
  ensure_running "$c" || { log "FATAL: the restored $c is not healthy (docker logs $c)"; return 1; }
  if [[ -n $rev ]]; then docker stop -t 35 "$rev" >/dev/null 2>&1 || true; docker rm -f "$rev" >/dev/null 2>&1 || true; fi
  log "  restore COMPLETED: $c (project $(proj_of "$c"), ${mode}, $(rb_health "$c"), restart policy $(restart_policy_of "$c"))"
  st_drop "$svc"
  return 0
}

# recover_svc SVC: bring a service that was interrupted mid-adoption into a consistent state. Idempotent, safe to repeat.
#   roll FORWARD when the new container already passed its gate (journal: gated / stopped-old), else roll BACK to the old one.
recover_svc() {
  local svc=$1 c bak pol mode phase newp=0
  c=$(rb_ctr "$svc")
  st_load "$svc" || true
  phase=$S_PHASE; mode=$S_MODE; pol=$S_POL
  if [[ $phase == restore-* ]] || { [[ -z $phase ]] && [[ -n $(newest_rev "$c") ]]; }; then recover_restore "$svc"; return $?; fi
  [[ $phase != "done" ]] || return 0
  bak=$S_BAK; if [[ -z $bak ]] || ! exists "$bak"; then bak=$(newest_bak "$c"); fi
  if [[ -z $phase ]]; then
    [[ -n $bak ]] || return 0                       # nothing journaled, nothing to undo
    if exists "$c"; then return 0; fi                # a finished adoption of an older script version: leave it alone
    phase=unknown
  fi
  if [[ -z $mode ]]; then if is_swap "$svc"; then mode=swap; else mode=overlap; fi; fi
  if [[ -z $pol ]]; then pol=$(pol_from_logs "$c"); fi; pol=${pol:-unless-stopped}
  log "RECOVER $svc: journal phase '$phase' ($mode), old container ${bak:-none}, original restart policy $pol"
  if (( DRY )); then log "  DRY-RUN: would recover $svc"; return 0; fi
  wait_orphans
  if exists "$c" && [[ $(proj_of "$c") == "$RB_PROJECT" ]]; then newp=1; fi
  if (( newp )) && [[ $phase == gated || $phase == stopped-old ]] && [[ $(rb_health "$c") == healthy ]]; then
    log "  roll FORWARD: the new $c had passed its gate"
    if [[ -n $bak ]] && exists "$bak"; then
      if [[ $mode == overlap ]]; then docker stop -t 35 "$bak" >/dev/null 2>&1 || true; fi
      docker update --restart=no "$bak" >/dev/null 2>&1 || true
    fi
    S_BAK=$bak; S_POL=$pol; S_MODE=$mode; jphase "$svc" "done"
    return 0
  fi
  log "  roll BACK to the old container"
  if (( newp )); then
    if [[ -d $LOGDIR ]]; then docker logs --tail 200 "$c" > "$LOGDIR/$c.failed.log" 2>&1 || true; fi
    docker rm -f "$c" >/dev/null 2>&1 || true
  fi
  if [[ -n $bak ]] && exists "$bak"; then
    if exists "$c"; then log "ERROR: $c exists (project $(proj_of "$c")) and so does $bak: not touching either; fix by hand"; return 1; fi
    docker rename "$bak" "$c"
    docker update --restart="$pol" "$c" >/dev/null
  fi
  if ! exists "$c"; then log "ERROR: neither $c nor a *-pre-adopt-* container exists: nothing to restore automatically (image tag keep-rollback-*, be-deploy.sh --rollback)"; return 1; fi
  if ! ensure_running "$c"; then log "FATAL: $c is not healthy after the restore (docker logs $c)"; return 1; fi
  if is_swap "$svc"; then log "  restored $c: $(url_of "$svc") -> $(code "$(url_of "$svc")"), restart policy $(restart_policy_of "$c")"
  else log "  restored $c: $(rb_health "$c"), restart policy $(restart_policy_of "$c")"; fi
  st_drop "$svc"
  return 0
}
recover_pending() { local s rc=0; for s in "${ORDER[@]}"; do recover_svc "$s" || rc=1; done; return $rc; }

CUR_SVC=""; EXITING=0
on_signal() { log "caught SIG$1"; exit $((128 + $2)); }
on_exit() {
  local rc=$?
  trap '' INT TERM HUP
  set +e +E
  if (( EXITING )); then return 0; fi
  EXITING=1
  if [[ -n $CUR_SVC ]]; then
    log "interrupted (exit code $rc) while $([[ $MODE == restore ]] && echo restoring || echo adopting) $CUR_SVC: resolving it from the journal"
    if recover_svc "$CUR_SVC"; then log "  $CUR_SVC is consistent and running again (see above)"
    else log "RECOVERY FAILED for $CUR_SVC: fix the cause, then run: $0 --layout $LAYOUT_FILE --recover (old container: $(newest_bak "$(rb_ctr "$CUR_SVC")"))"; fi
    CUR_SVC=""
  fi
  if [[ -n $SMOKE_DOCX ]]; then rm -f "$SMOKE_DOCX"; fi
  release_lock
  return 0
}

# ---------------- preflight helpers ----------------
DRYFAIL=0
pf_fail() { if (( DRY )); then log "  PREFLIGHT WOULD FAIL: $*"; DRYFAIL=1; return 1; fi; die "$*"; }
ssr_preflight() { # svc: frontends call the API through the nginx loopback listener (BACKEND_INTERNAL_URL): it must answer first
  local c; c=$(code "$BACKEND_INTERNAL_URL/health")
  [[ $c == 200 ]] || pf_fail "$1: SSR API URL $BACKEND_INTERNAL_URL/health -> ${c:-000} (need 200). Install the nginx loopback listener first: setup-server.sh --steps nginx-ssr (nginx -t + reload), see deploy/stack/README.md"
  log "  SSR API URL $BACKEND_INTERNAL_URL/health -> 200"
}
ssr_single_replica_check() { # svc (api|api-b): no running frontend may still call exactly this replica
  local f u p; p=$(port_of "$1")
  for f in frontend frontend-b; do
    # a dry run of a list that adopts this frontend first judges the state AFTER that step (frontends always come first)
    if (( DRY )) && [[ " ${SVCS[*]} " == *" $f "* ]]; then continue; fi
    f=$(rb_ctr "$f"); [[ $(docker inspect -f '{{.State.Running}}' "$f" 2>/dev/null) == true ]] || continue
    u=$(docker exec "$f" sh -c 'printf %s "$API_INTERNAL_URL"' 2>/dev/null || true)
    if [[ $u == *":$p" || $u == *":$p/" ]]; then
      if (( ALLOW_SSR_BLIP )); then log "  WARNING: $f still calls $u (single api replica): SSR errors for ~7 s while $1 is replaced (--allow-ssr-blip)"
      else pf_fail "$1: frontend $f still calls $u (this single api replica): adopt the frontends first (they switch to $BACKEND_INTERNAL_URL), or pass --allow-ssr-blip"; return 1; fi
    fi
  done
  return 0
}
hint_protected() {
  local ign; ign=$(awk '/^SigIgn/ {print $2}' "/proc/$$/status" 2>/dev/null || echo 0)
  if [[ -n ${TMUX:-} || -n ${STY:-} ]] || (( 0x$ign & 1 )); then return 0; fi
  log "HINT: this session is not protected from a dropped SSH connection. Run it inside tmux/screen, or: nohup $0 --yes <services> > $RUN_DIR/adopt.out 2>&1 &"
  log "      If it is interrupted anyway the old container is restored automatically; after a hard kill run: $0 --layout $LAYOUT_FILE --recover"
}

DATA_FP0=$(rb_data_fingerprint)
check_data() { local now; now=$(rb_data_fingerprint); [[ $now == "$DATA_FP0" ]] || { log "FATAL: db/redis changed! was: $DATA_FP0 now: $now"; exit 3; }; }

adopt_one() {
  local svc=$1 c bak pol oldimg want oldsha partner purl rc=0 mode stale
  c=$(rb_ctr "$svc"); bak="$c-pre-adopt-$TS"; if is_swap "$svc"; then mode=swap; else mode=overlap; fi
  exists "$c" || die "$c does not exist: nothing to adopt (a fresh server uses setup-server.sh --steps up)"
  if [[ $(proj_of "$c") == "$RB_PROJECT" ]]; then log "$svc: $c already in project $RB_PROJECT, skipped"; return 0; fi
  # a leftover container of this project/service (any name) would be RE-USED by compose instead of creating $c: refuse
  stale=$(docker ps -a --filter "label=com.docker.compose.project=$RB_PROJECT" --filter "label=com.docker.compose.service=$svc" --format '{{.Names}}')
  [[ -z $stale ]] || die "$svc: leftover container(s) of project $RB_PROJECT service $svc: $stale (inspect/remove them first; nothing was changed)"
  oldimg=$(img_of_ctr "$c"); want=$(want_image "$svc")
  [[ $oldimg == "$want" ]] || die "$svc: running image $(sid "$oldimg") != compose image $(sid "$want") (adopt never changes images; retag or deploy first)"
  oldsha=$(sha_of "$c" "$svc"); pol=$(restart_policy_of "$c")
  rb_data_ready 30 || die "db/redis not healthy; not touching anything"
  (( $(avail_mb) >= MIN_AVAIL_MB )) || die "only $(avail_mb) MB available (< $MIN_AVAIL_MB); stop"
  log "== $svc ($c): project $(proj_of "$c") -> $RB_PROJECT, image $(sid "$oldimg"), app $(short "$oldsha"), mode $mode, restart policy $pol"
  case $svc in
    frontend|frontend-b) ssr_preflight "$svc" || true ;;
    api|api-b) ssr_single_replica_check "$svc" || true ;;
  esac
  if (( DRY )); then
    rb_up --dry --force-recreate "$svc" | while read -r l; do log "  $l"; done
    if [[ $mode == swap ]]; then log "  DRY-RUN: partner $(partner_of "$svc") $(url_of "$(partner_of "$svc")") -> $(code "$(url_of "$(partner_of "$svc")")") (must be 200)"; fi
    return 0
  fi
  rb_ctr_fingerprint "$c" > "$LOGDIR/$c.old.cfg"
  CUR_SVC=$svc; S_BAK=$bak; S_POL=$pol; S_MODE=$mode; S_PHASE=""; S_REV=""
  jphase "$svc" begin
  if [[ $mode == swap ]]; then
    partner=$(partner_of "$svc"); purl=$(url_of "$partner")
    [[ $(code "$purl") == 200 ]] || die "$svc: partner $partner ($purl) is not serving 200; refusing to stop $c"
    log "  stop $c (partner $partner serves)"; docker stop -t 35 "$c" >/dev/null
    jphase "$svc" stopped
    docker rename "$c" "$bak"; docker update --restart=no "$bak" >/dev/null
  else
    log "  rename running $c -> $bak (keeps serving under the alias)"
    docker rename "$c" "$bak"
  fi
  jphase "$svc" renamed
  rb_up --force-recreate "$svc" > "$LOGDIR/$svc.up.log" 2>&1 || rc=$?
  if (( rc == 2 )); then cat "$LOGDIR/$svc.up.log"; log "FATAL: db/redis changed during up"; exit 3; fi
  if (( rc == 0 )); then jphase "$svc" created; fi
  if (( rc != 0 )) || ! gate "$svc" "$c" "$oldsha"; then
    if (( rc != 0 )); then log "  up failed: $(tail -3 "$LOGDIR/$svc.up.log" | tr '\n' ' ')"; fi
    log "  GATE FAILED for $svc: auto-restore"
    recover_svc "$svc" || { log "FATAL: the restore of $svc failed. Manual: docker logs $c; legacy deploy scripts and the keep-rollback image tags still work."; CUR_SVC=""; exit 4; }
    CUR_SVC=""
    check_data
    log "STOP: $svc restored to its previous container (image $(sid "$oldimg")); nothing after it was touched"
    exit 1
  fi
  jphase "$svc" gated
  if [[ $mode == overlap ]]; then
    log "  new $c passed; stopping the old one ($bak, drains in-flight jobs)"
    docker stop -t 35 "$bak" >/dev/null; docker update --restart=no "$bak" >/dev/null
    jphase "$svc" stopped-old
  fi
  rb_ctr_fingerprint "$c" > "$LOGDIR/$c.new.cfg"
  if diff "$LOGDIR/$c.old.cfg" "$LOGDIR/$c.new.cfg" > "$LOGDIR/$c.cfg.diff"; then log "  runtime config old == new"
  else log "  runtime config differences (< old, > new; env values hashed):"; grep -E '^[<>]' "$LOGDIR/$c.cfg.diff" | while read -r l; do log "    $l"; done; fi
  check_data
  jphase "$svc" "done"
  CUR_SVC=""
  log "  OK $svc: $c now in project $RB_PROJECT (working_dir $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c")); old kept stopped as $bak"
  if [[ $svc == api || $svc == frontend ]]; then sleep 6; fi   # nginx fail_timeout (5 s) for this one expires before its partner goes down
}

restore_one() {
  local svc=$1 c bak pol mode rev h
  c=$(rb_ctr "$svc")
  # an interrupted adoption/restore is resolved first (adoption rolled back = exactly what a restore wants; rolled forward = then undone below)
  recover_svc "$svc" || die "$svc: could not resolve the interrupted adoption/restore (see above)"
  st_load "$svc" || true; pol=$S_POL
  bak=$(newest_bak "$c")
  if [[ -z $bak ]]; then
    if exists "$c" && [[ $(proj_of "$c") != "$RB_PROJECT" ]]; then
      h=$(rb_health "$c")
      if [[ $h == healthy ]]; then log "$svc: $c is already the old container (project $(proj_of "$c"), healthy); nothing to restore"; return 0; fi
      log "$svc: $c is the old container but it is '$h' (restart policy $(restart_policy_of "$c")): starting it"
      if (( DRY )); then log "  DRY-RUN would start $c"; return 0; fi
      pol=$(pol_from_logs "$c")
      if [[ -n $pol && $(restart_policy_of "$c") == no ]]; then docker update --restart="$pol" "$c" >/dev/null; log "  restart policy of $c set back to $pol (from the adopt log)"; fi
      ensure_running "$c" || die "$svc: $c is not running and healthy after the start (docker logs $c)"
      log "  $c is running and healthy (restart policy $(restart_policy_of "$c"))"; return 0
    fi
    die "$svc: no $c-pre-adopt-* container to restore"
  fi
  [[ $(proj_of "$c") == "$RB_PROJECT" ]] || die "$svc: $c is not the adopted one (project $(proj_of "$c")); nothing to undo"
  if [[ -z $pol ]]; then pol=$(pol_from_logs "$c"); fi
  if [[ -z $pol ]]; then pol=unless-stopped; log "  WARNING: original restart policy of $c unknown (no journal/log): using $pol"; fi
  if is_swap "$svc"; then mode=swap; [[ $(code "$(url_of "$(partner_of "$svc")")") == 200 ]] || die "$svc: partner not serving; refusing"; else mode=overlap; fi
  log "== restore $svc: $c (project $RB_PROJECT) -> $bak, restart policy $pol"
  if (( DRY )); then log "  DRY-RUN would remove the adopted $c (logs saved) and bring back $bak"; return 0; fi
  CUR_SVC=$svc; S_BAK=$bak; S_POL=$pol; S_MODE=$mode; S_PHASE=""; S_REV=""
  jphase "$svc" restore-begin
  docker logs --tail 200 "$c" > "$LOGDIR/$c.adopted.log" 2>&1 || true
  if [[ $mode == swap ]]; then
    # host port: the adopted one must be gone before the old one can bind it (the partner serves meanwhile)
    docker stop -t 35 "$c" >/dev/null; jphase "$svc" restore-stopped
    docker rm "$c" >/dev/null; jphase "$svc" restore-removed
    docker rename "$bak" "$c"; docker update --restart="$pol" "$c" >/dev/null; jphase "$svc" restore-renamed
    docker start "$c" >/dev/null; jphase "$svc" restore-started
    wait_healthy "$c" "$GATE_TIMEOUT" || die "restored $c is not healthy"
  else
    # alias only: bring the old one back first, then remove the adopted one (no gap)
    rev="$c-reverting-$TS"; S_REV=$rev
    docker rename "$c" "$rev"; jphase "$svc" restore-reverting
    docker rename "$bak" "$c"; docker update --restart="$pol" "$c" >/dev/null; jphase "$svc" restore-renamed
    docker start "$c" >/dev/null; jphase "$svc" restore-started
    wait_healthy "$c" "$GATE_TIMEOUT" || die "restored $c is not healthy (the adopted one still runs as $rev)"
    docker stop -t 35 "$rev" >/dev/null; docker rm "$rev" >/dev/null
  fi
  st_drop "$svc"; CUR_SVC=""
  check_data
  # the adopted container is REMOVED (not kept): a stopped container labelled project/service would be re-used by the next "up"
  log "  restored $svc ($c, project $(proj_of "$c"), restart policy $(restart_policy_of "$c")); the adopted container was removed (logs: $LOGDIR/$c.adopted.log)"
}

# diagnose: every service container must exist and run; leftovers of an interrupted restore are listed. Sets ISSUES.
ISSUES=0
diagnose() {
  local s c bak rev pend
  ISSUES=0
  for s in "${ORDER[@]}"; do
    c=$(rb_ctr "$s"); bak=$(newest_bak "$c"); rev=$(newest_rev "$c")
    if ! exists "$c"; then
      ISSUES=$((ISSUES+1)); log "ATTENTION $s: container $c is MISSING (old container: ${bak:-none}, adopted-reverting: ${rev:-none}): run --recover (or --restore $s)"; continue
    fi
    if [[ $(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null) != true ]]; then
      ISSUES=$((ISSUES+1)); log "ATTENTION $s: $c is NOT RUNNING (state $(rb_health "$c"), project $(proj_of "$c"), restart policy $(restart_policy_of "$c")): run --recover; if that changes nothing: --restore $s (starts an old container) or docker start $c"
    fi
    if [[ -n $rev ]]; then ISSUES=$((ISSUES+1)); log "ATTENTION $s: leftover $rev (adopted container of an interrupted restore): run --recover"; fi
  done
  pend=$(rb_adopt_pending | tr '\n' ' ')
  if [[ -n $pend ]]; then ISSUES=$((ISSUES+1)); log "ATTENTION unresolved journal: $pend (run --recover; be-deploy.sh/fe-deploy.sh refuse until it is resolved)"; fi
  return 0
}

print_status() {
  local s any=0 f
  for s in "${ORDER[@]}"; do
    f=$(st_file "$s"); [[ -f $f ]] || continue
    st_load "$s" || true; any=1; log "journal $s: phase=$S_PHASE mode=$S_MODE restart-policy=$S_POL old=$S_BAK${S_REV:+ adopted-reverting=$S_REV} run=$S_RUN"
  done
  (( any )) || log "journal: no adoption recorded in $STATE_DIR"
}

# ---------------- main ----------------
log "adopt.sh mode=$MODE project=$RB_PROJECT layout=$RB_LAYOUT_FILE services=${SVCS[*]:-all}$( ((DRY)) && echo ' (DRY RUN)') db/redis: $DATA_FP0"
if [[ $MODE == status ]]; then print_status; diagnose; if (( ISSUES )); then exit 1; fi; log "status: all service containers exist and run, nothing pending"; exit 0; fi
if (( ! DRY )); then
  acquire_lock
  trap 'on_signal INT 2' INT; trap 'on_signal TERM 15' TERM; trap 'on_signal HUP 1' HUP
  trap on_exit EXIT
  trap 'log "ERR: line $LINENO: $BASH_COMMAND"' ERR   # diagnostics only: set -e ends the script, the EXIT trap restores
  hint_protected
fi
rb_guard || die "guard refused the compose config"
recover_pending || die "an interrupted adoption could not be recovered (see above)"
if [[ $MODE == recover ]]; then
  check_data; diagnose
  if (( ISSUES )); then log "RECOVER finished, but $ISSUES problem(s) remain (see ATTENTION above): NOT reporting success"; exit 1; fi
  log "DONE (recover): every service container exists and runs, nothing pending, db/redis unchanged ($DATA_FP0)"; exit 0
fi
if [[ $MODE == adopt && $DRY == 0 && $YES == 0 ]]; then
  [[ -t 0 ]] || die "not confirmed: pass --yes (or run in a terminal)"
  read -r -p "Adopt ${SVCS[*]} into project $RB_PROJECT? Type yes: " a; [[ $a == yes ]] || die "not confirmed"
fi
for s in "${SVCS[@]}"; do if [[ $MODE == adopt ]]; then adopt_one "$s"; else restore_one "$s"; fi; done
check_data
if (( REMOVE_OLD && ! DRY )) && [[ $MODE == adopt ]]; then
  for s in "${SVCS[@]}"; do c=$(rb_ctr "$s"); if exists "$c-pre-adopt-$TS"; then docker rm "$c-pre-adopt-$TS" >/dev/null; log "removed $c-pre-adopt-$TS"; fi; done
fi
log "DONE ($MODE): db/redis unchanged ($DATA_FP0)$( ((DRY)) && echo '; dry run, nothing changed')"
for s in "${SVCS[@]}"; do c=$(rb_ctr "$s"); log "  $c $(rb_health "$c") project=$(proj_of "$c") image=$(sid "$(img_of_ctr "$c")")"; done
if (( DRYFAIL )); then log "DRY-RUN: at least one preflight WOULD FAIL (see above)"; exit 1; fi
