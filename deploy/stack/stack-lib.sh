#!/usr/bin/env bash
# =============================================================================
# stack-lib.sh - shared helpers for the repo-based "stack" layout (sourced, never run)
# Used by: deploy/stack/setup-server.sh, deploy/stack/adopt.sh, be-deploy.sh, and the frontend's fe-deploy.sh.
#
# Layout file: <base>/stack/layout.env (written by setup-server.sh, NO secrets). It defines every path, the
# compose project name, the shared network names, the db/redis container names, the container name prefix
# and the host ports. Nothing here assumes ~/cvotter-stack or ~/resume-builder-*.
#
# HARD RULE enforced here: the app compose (docker-compose.yml) can NEVER create, recreate, stop or start
# postgres or redis. They live in docker-compose.data.yml (own project) and are reached over the external
# network DB_NETWORK. rb_up() refuses to run when the app config would touch them, and checks that the db
# and redis container ids + StartedAt are identical before and after every "up".
# =============================================================================

# rb_load_layout FILE: export every KEY=VALUE of the layout file (exported env wins over compose --env-file,
# so a BACKEND_DIR/FRONTEND_DIR left in the app .env can never redirect a mount). Sets the compose arrays.
rb_load_layout() {
  local f=$1 k
  [[ -f $f ]] || { echo "ERROR: layout file $f not found (run deploy/stack/setup-server.sh first)" >&2; return 1; }
  set -a
  # shellcheck source=/dev/null
  . "$f"
  set +a
  for k in RB_PROJECT RB_BASE_DIR STACK_DIR BACKEND_DIR FRONTEND_DIR FRONTEND_PRINT_DIR DATA_DIR SIGN_DIR GEOIP_DIR \
           ENV_FILE SERVICES_ENV DB_NETWORK RENDER_NETWORK OFFICE_NETWORK DB_CONTAINER REDIS_CONTAINER \
           API_A_PORT API_B_PORT FE_A_PORT FE_B_PORT RB_DATA_PROJECT SSR_API_PORT BACKEND_INTERNAL_URL; do
    [[ -n ${!k:-} ]] || { echo "ERROR: $k is not set in $f" >&2; return 1; }
  done
  CTR_PREFIX=${CTR_PREFIX:-}; export CTR_PREFIX
  case $BACKEND_INTERNAL_URL in
    *":$API_A_PORT"|*":$API_A_PORT/"|*":$API_B_PORT"|*":$API_B_PORT/") echo "WARNING: BACKEND_INTERNAL_URL=$BACKEND_INTERNAL_URL is a single api replica: the frontends' SSR errors while it is replaced (use the nginx loopback listener, SSR_API_PORT)" >&2 ;;
  esac
  RB_LAYOUT_FILE=$f
  RB_COMPOSE_FILE=${RB_COMPOSE_FILE:-$BACKEND_DIR/deploy/stack/docker-compose.yml}
  RB_DATA_COMPOSE_FILE=${RB_DATA_COMPOSE_FILE:-$BACKEND_DIR/deploy/stack/docker-compose.data.yml}
  [[ -f $RB_COMPOSE_FILE ]] || { echo "ERROR: $RB_COMPOSE_FILE not found" >&2; return 1; }
  RB_C=(docker compose --project-name "$RB_PROJECT" --project-directory "$STACK_DIR"
        --env-file "$ENV_FILE" --env-file "$SERVICES_ENV" --env-file "$f" -f "$RB_COMPOSE_FILE")
  # shellcheck disable=SC2034  # RB_D is used by setup-server.sh (data step)
  RB_D=(docker compose --project-name "$RB_DATA_PROJECT" --project-directory "$STACK_DIR"
        --env-file "$ENV_FILE" --env-file "$f" -f "$RB_DATA_COMPOSE_FILE")
  export RB_LAYOUT_FILE RB_COMPOSE_FILE RB_DATA_COMPOSE_FILE
}

# container name of a compose service (fixed names, optional CTR_PREFIX for test stacks)
rb_ctr() {
  case $1 in
    api) echo "${CTR_PREFIX}be-api-a" ;; api-b) echo "${CTR_PREFIX}be-api-b" ;;
    frontend) echo "${CTR_PREFIX}fe-a" ;; frontend-b) echo "${CTR_PREFIX}fe-b" ;;
    renderer) echo "${CTR_PREFIX}be-renderer" ;; office) echo "${CTR_PREFIX}be-office" ;;
    frontend-print) echo "${CTR_PREFIX}fe-print" ;; renderer-canary) echo "${CTR_PREFIX}be-renderer-canary" ;;
    *) return 1 ;;
  esac
}

# "<name>=<id12>@<StartedAt>" of the db and redis containers (or "missing")
rb_data_fingerprint() {
  local c
  for c in "$DB_CONTAINER" "$REDIS_CONTAINER"; do
    printf '%s=%s ' "$c" "$(docker inspect -f '{{printf "%.12s" .Id}}@{{.State.StartedAt}}' "$c" 2>/dev/null || echo missing)"
  done
}

rb_health() { local s; s=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null) || s=missing; echo "$s"; }

# rb_data_ready [seconds]: db + redis must be healthy (they are never started from the app stack; we only wait).
rb_data_ready() {
  local t=0 max=${1:-60} a b
  while :; do
    a=$(rb_health "$DB_CONTAINER"); b=$(rb_health "$REDIS_CONTAINER")
    [[ $a == healthy && $b == healthy ]] && return 0
    (( t >= max )) && { echo "ERROR: $DB_CONTAINER=$a $REDIS_CONTAINER=$b (need healthy; the app stack never starts them)" >&2; return 1; }
    sleep 2; t=$((t+2))
  done
}

# rb_guard: refuse when the app compose config could touch db/redis. Checks (all profiles enabled):
#   - a service named postgres/redis, or one that uses a postgres/redis/valkey/keydb IMAGE under any name
#   - a container_name equal to DB_CONTAINER/REDIS_CONTAINER, volumes_from them, network_mode container:<them>
#   - depends_on on them
#   - a mount of their data: the named volumes, a bind mount whose source is (inside / above) the db/redis volume directories
#     (/var/lib/docker/volumes/<volume>, the volumes' real mountpoints, the sources the running db/redis containers mount),
#     a named volume whose driver_opts device points there
#   - the app project is the compose project that owns the db/redis containers
rb_guard() {
  local cfg out dbproj rproj v c mp prot=""
  cfg=$("${RB_C[@]}" --profile '*' config --format json 2>/dev/null) || { echo "ERROR: docker compose config failed for $RB_COMPOSE_FILE" >&2; return 1; }
  for v in "${PGDATA_VOLUME:-resume-builder_pgdata}" "${REDISDATA_VOLUME:-resume-builder_redisdata}"; do
    prot+=$'\n'"/var/lib/docker/volumes/$v"
    mp=$(docker volume inspect -f '{{.Mountpoint}}' "$v" 2>/dev/null || true); [[ -z $mp ]] || prot+=$'\n'"$mp"
  done
  for c in "$DB_CONTAINER" "$REDIS_CONTAINER"; do
    mp=$(docker inspect -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' "$c" 2>/dev/null || true); [[ -z $mp ]] || prot+=$'\n'"$mp"
  done
  out=$(RB_CFG=$cfg RB_PROT=$prot python3 - "$DB_CONTAINER" "$REDIS_CONTAINER" "${PGDATA_VOLUME:-resume-builder_pgdata}" "${REDISDATA_VOLUME:-resume-builder_redisdata}" <<'PY'
import json, os, re, sys
db, rd, pv, rv = sys.argv[1:5]
c = json.loads(os.environ["RB_CFG"])
prot = [os.path.realpath(p) for p in os.environ.get("RB_PROT", "").split("\n") if p.strip()]
bad = []
vols = c.get("volumes") or {}
def volname(k):
    v = vols.get(k) or {}
    return v.get("name") or k
def touches(path):
    p = os.path.realpath(path or "")
    if not p: return False
    q = p.rstrip("/") + "/"
    return any(p == x or p.startswith(x.rstrip("/") + "/") or x.startswith(q) for x in prot)
IMG = re.compile(r"(^|[/_-])(postgres|postgresql|redis|valkey|keydb)([:@_.-]|$)", re.I)
for name, s in (c.get("services") or {}).items():
    if name in ("postgres", "redis"): bad.append("service " + name)
    img = (s.get("image") or "").split("@")[0]
    if IMG.search(img): bad.append(name + " uses the db/redis image " + img)
    if s.get("container_name") in (db, rd): bad.append(name + " container_name " + s["container_name"])
    for d in (s.get("depends_on") or {}):
        if d in ("postgres", "redis"): bad.append(name + " depends_on " + d)
    for vf in s.get("volumes_from") or []:
        if db in vf or rd in vf or vf.split(":")[0] in ("postgres", "redis"): bad.append(name + " volumes_from " + vf)
    nm = s.get("network_mode") or ""
    if nm.startswith("container:") and (db in nm or rd in nm): bad.append(name + " network_mode " + nm)
    for m in s.get("volumes") or []:
        src = m.get("source", "")
        if m.get("type") == "volume":
            if volname(src) in (pv, rv) or src in ("pgdata", "redisdata"): bad.append(name + " mounts the volume " + src)
            dev = ((vols.get(src) or {}).get("driver_opts") or {}).get("device", "")
            if dev and touches(dev): bad.append(name + " mounts volume " + src + " bound to " + dev)
        elif m.get("type") == "bind" and touches(src):
            bad.append(name + " bind-mounts " + src + " (db/redis data)")
print("\n".join(bad))
PY
) || { echo "ERROR: guard check failed to run" >&2; return 1; }
  if [[ -n $out ]]; then echo "REFUSED: the app compose would touch db/redis:" >&2; sed 's/^/  /' <<<"$out" >&2; return 1; fi
  dbproj=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$DB_CONTAINER" 2>/dev/null || true)
  rproj=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$REDIS_CONTAINER" 2>/dev/null || true)
  if [[ $RB_PROJECT == "$dbproj" || $RB_PROJECT == "$rproj" ]]; then
    echo "REFUSED: app project '$RB_PROJECT' is the compose project that owns $DB_CONTAINER/$REDIS_CONTAINER; pick another RB_PROJECT" >&2; return 1
  fi
  return 0
}

# rb_ssr_ready: the API URL the frontends use for server-side calls (the nginx loopback listener) answers /health 200.
rb_ssr_ready() { local c; c=$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$BACKEND_INTERNAL_URL/health" || true); [[ $c == 200 ]]; }

# rb_adopt_pending: "<service>:<phase>" for every adoption the journal (adopt.sh) shows as interrupted. Deploys refuse then.
rb_adopt_pending() {
  local f ph
  for f in "$STACK_DIR"/run/adopt-state/*.state; do
    [[ -f $f ]] || continue
    ph=$(sed -n 's/^S_PHASE=//p' "$f")
    [[ -z $ph || $ph == "done" ]] || echo "$(basename "$f" .state):$ph"
  done
}

# rb_up [--dry] [--force-recreate] SERVICE...: guarded "up -d --no-deps --no-build" of app services only.
rb_up() {
  local dry=0 fr=() s before after
  while [[ ${1:-} == --* ]]; do
    case $1 in --dry) dry=1 ;; --force-recreate) fr=(--force-recreate) ;; *) echo "rb_up: unknown flag $1" >&2; return 1 ;; esac; shift
  done
  (( $# )) || { echo "rb_up: no service" >&2; return 1; }
  for s in "$@"; do rb_ctr "$s" >/dev/null || { echo "REFUSED: rb_up only starts app services (got '$s')" >&2; return 1; }; done
  rb_guard || return 1
  rb_data_ready 30 || return 1
  before=$(rb_data_fingerprint)
  if (( dry )); then echo "DRY-RUN would run: ${RB_C[*]} up -d --no-deps --no-build ${fr[*]} $*"; return 0; fi
  "${RB_C[@]}" up -d --no-deps --no-build "${fr[@]}" "$@" || return 1
  after=$(rb_data_fingerprint)
  if [[ $before != "$after" ]]; then
    echo "FATAL: db/redis containers changed during up! before: $before after: $after" >&2; return 2
  fi
}

# rb_ctr_fingerprint CTR: normalized runtime config (env values hashed, never printed) to diff old vs new containers.
rb_ctr_fingerprint() {
  docker inspect "$1" 2>/dev/null | python3 -c '
import json, sys, hashlib
c = json.load(sys.stdin)[0]; h = c["HostConfig"]; cf = c["Config"]
def hv(v): return hashlib.sha256(v.encode()).hexdigest()[:10]
nm = str(h.get("NetworkMode"))
out = ["image " + c["Image"][7:19], "user " + str(cf.get("User")), "cmd " + json.dumps(cf.get("Cmd")),
       "entrypoint " + json.dumps(cf.get("Entrypoint")), "workdir " + str(cf.get("WorkingDir")),
       "restart " + h["RestartPolicy"]["Name"],
       "memory %s swap %s cpus %s pids %s shm %s" % (h.get("Memory"), h.get("MemorySwap"), h.get("NanoCpus"), h.get("PidsLimit"), h.get("ShmSize")),
       "readonly %s init %s" % (h.get("ReadonlyRootfs"), h.get("Init")), "tmpfs " + json.dumps(h.get("Tmpfs"), sort_keys=True),
       "capdrop " + json.dumps(h.get("CapDrop")), "secopt " + json.dumps(h.get("SecurityOpt")),
       "ulimits " + json.dumps(h.get("Ulimits")), "netmode " + ("host" if nm == "host" else "bridge"),
       "ports " + json.dumps(h.get("PortBindings"), sort_keys=True),
       "health " + json.dumps(cf.get("Healthcheck"), sort_keys=True), "stopsignal %s stoptimeout %s" % (cf.get("StopSignal"), cf.get("StopTimeout"))]
for e in sorted(cf.get("Env") or []):
    k, _, v = e.partition("="); out.append("env %s=%s" % (k, hv(v)))
for m in sorted(c.get("Mounts") or [], key=lambda m: m["Destination"]):
    src = ("vol:" + m.get("Name", "")) if m["Type"] == "volume" else m.get("Source")
    out.append("mount %s %s -> %s rw=%s" % (m["Type"], src, m["Destination"], m["RW"]))
for n, v in sorted((c["NetworkSettings"]["Networks"] or {}).items()):
    al = sorted(a for a in (v.get("Aliases") or []) if a != cf.get("Hostname") and a != c["Name"].lstrip("/"))
    out.append("net %s aliases %s" % (n, ",".join(al)))
print("\n".join(out))'
}
