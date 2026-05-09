#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

BOOTSTRAP_HOSTS="${BOOTSTRAP_HOSTS:-true}"
BOOTSTRAP_BUILD="${BOOTSTRAP_BUILD:-true}"
BOOTSTRAP_PULL="${BOOTSTRAP_PULL:-false}"
BOOTSTRAP_WAIT="${BOOTSTRAP_WAIT:-true}"
BOOTSTRAP_UI="${BOOTSTRAP_UI:-true}"

usage() {
  cat <<'EOF'
Usage: ./scripts/bootstrap.sh [options]

Options:
  --skip-hosts    Do not update /etc/hosts for U-AI local names.
  --no-build      Skip docker compose build for local services.
  --pull          Pull compose images before starting.
  --no-wait       Start containers but skip HTTP readiness checks.
  --no-ui         Do not install or start the React UI dev server.
  -h, --help      Show this help.

Environment:
  U_AI_ADMIN_KEY        Default: dev-admin-key
  APISIX_ADMIN_KEY      Default: dev-apisix-admin-key
  BOOTSTRAP_UI          Default: true
  RAGFLOW_API_KEY       Set after creating a RAGFlow API key.
  RAGFLOW_CHAT_ID       Set after creating a RAGFlow chat assistant.
EOF
}

log() {
  printf '\n==> %s\n' "$*"
}

warn() {
  printf 'WARN: %s\n' "$*" >&2
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

is_true() {
  case "${1:-}" in
    1|true|TRUE|yes|YES|y|Y)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command not found: $1"
}

env_value() {
  local key="$1"
  local default_value="$2"
  local value=""

  if [ -f "$ROOT_DIR/.env" ]; then
    value="$(grep -E "^${key}=" "$ROOT_DIR/.env" | tail -1 | cut -d= -f2- || true)"
  fi

  printf '%s' "${value:-$default_value}"
}

wait_until() {
  local label="$1"
  local timeout_seconds="$2"
  shift 2

  local start
  start="$(date +%s)"
  while true; do
    if "$@" >/dev/null 2>&1; then
      printf 'Ready: %s\n' "$label"
      return 0
    fi

    if [ $(( $(date +%s) - start )) -ge "$timeout_seconds" ]; then
      fail "Timed out waiting for ${label}"
    fi

    sleep 2
  done
}

wait_for_http() {
  local label="$1"
  local url="$2"
  local timeout_seconds="${3:-180}"
  wait_until "$label" "$timeout_seconds" curl -fsS "$url"
}

ensure_env() {
  cd "$ROOT_DIR"
  if [ ! -f .env ]; then
    log "Creating .env from .env.example"
    cp .env.example .env
  fi
}

ensure_hosts() {
  if ! is_true "$BOOTSTRAP_HOSTS"; then
    log "Skipping /etc/hosts update"
    return
  fi

  local missing=()
  local host
  for host in u-ai.local casdoor.u-ai.local ragflow.u-ai.local; do
    if ! grep -Eq "^[[:space:]]*127\\.0\\.0\\.1[[:space:]].*[[:space:]]${host}([[:space:]]|\$)" /etc/hosts; then
      missing+=("$host")
    fi
  done

  if [ "${#missing[@]}" -eq 0 ]; then
    log "/etc/hosts already contains U-AI local hostnames"
    return
  fi

  local line
  line="127.0.0.1 ${missing[*]}"
  log "Adding missing local hostnames to /etc/hosts: ${missing[*]}"

  if [ -w /etc/hosts ]; then
    printf '\n%s\n' "$line" >> /etc/hosts
  elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
    printf '\n%s\n' "$line" | sudo tee -a /etc/hosts >/dev/null
  else
    warn "Cannot update /etc/hosts non-interactively. Continuing with localhost URLs. Optional line: ${line}"
  fi
}

check_prerequisites() {
  log "Checking prerequisites"
  require_command docker
  require_command curl
  if is_true "$BOOTSTRAP_UI"; then
    require_command npm
  fi
  docker compose version >/dev/null
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --skip-hosts)
        BOOTSTRAP_HOSTS=false
        ;;
      --no-build)
        BOOTSTRAP_BUILD=false
        ;;
      --pull)
        BOOTSTRAP_PULL=true
        ;;
      --no-wait)
        BOOTSTRAP_WAIT=false
        ;;
      --no-ui)
        BOOTSTRAP_UI=false
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        usage >&2
        exit 2
        ;;
    esac
    shift
  done
}

start_stack() {
  cd "$ROOT_DIR"

  if is_true "$BOOTSTRAP_PULL"; then
    log "Pulling compose images"
    docker compose pull
  fi

  if is_true "$BOOTSTRAP_BUILD"; then
    log "Building local services"
    docker compose build dummy-model u-ai-token-api
  fi

  log "Starting APISIX etcd"
  docker compose up -d apisix-etcd

  log "Starting APISIX gateway with current plugin config"
  docker compose up -d --force-recreate apisix

  log "Starting Casdoor"
  docker compose up -d casdoor-db casdoor

  log "Starting dummy model and RAGFlow"
  docker compose up -d \
    dummy-model \
    ragflow-mysql \
    ragflow-es01 \
    ragflow-minio \
    ragflow-redis \
    ragflow

  log "Starting OpenMeter"
  docker compose up -d \
    openmeter-kafka \
    openmeter-clickhouse \
    openmeter-redis \
    openmeter-postgres \
    openmeter \
    openmeter-sink-worker \
    openmeter-balance-worker

  log "Starting U-AI token API"
  docker compose up -d u-ai-token-api
}

seed_casdoor() {
  log "Seeding Casdoor organization, application, and default user"
  CASDOOR_DB_CONTAINER=u-ai-casdoor-db "$ROOT_DIR/scripts/seed-casdoor.sh"
}

sync_gateway() {
  local admin_key
  admin_key="$(env_value U_AI_ADMIN_KEY dev-admin-key)"

  log "Syncing APISIX routes and token consumers"
  if curl -fsS \
    -H "X-U-AI-Admin-Key: ${admin_key}" \
    -H "Content-Type: application/json" \
    --data '{}' \
    http://localhost:23000/admin/gateway/sync >/dev/null; then
    return
  fi

  if is_true "$BOOTSTRAP_WAIT"; then
    fail "Gateway sync failed"
  fi

  warn "Gateway sync failed; U-AI token API will retry on startup."
}

wait_for_services() {
  if ! is_true "$BOOTSTRAP_WAIT"; then
    log "Skipping readiness checks"
    return
  fi

  log "Waiting for HTTP readiness"
  wait_until "APISIX Admin API" 180 curl -fsS -H "X-API-KEY: $(env_value APISIX_ADMIN_KEY dev-apisix-admin-key)" "http://localhost:7180/apisix/admin/routes"
  wait_for_http "Casdoor HTTP" "http://localhost:28000" 240
  wait_for_http "Dummy model" "http://localhost:25001/health" 180
  wait_for_http "RAGFlow web" "http://localhost:29380" 600
  wait_for_http "OpenMeter API" "http://localhost:48890/api/v1/debug/metrics" 240
  wait_for_http "U-AI token API" "http://localhost:23000/health" 180
}

route_has_quota_auth() {
  local route
  route="$(curl -fsS -H "X-API-KEY: $(env_value APISIX_ADMIN_KEY dev-apisix-admin-key)" "http://localhost:7180/apisix/admin/routes/u-ai-openai-compatible-chat")"
  printf '%s' "$route" | grep -q '"forward-auth"'
  printf '%s' "$route" | grep -q '"include_resp_body":true'
}

verify_gateway_quota_route() {
  if ! is_true "$BOOTSTRAP_WAIT"; then
    return
  fi

  log "Verifying APISIX quota-enforced chat route"
  wait_until "APISIX chat route forward-auth and response usage logging" 60 route_has_quota_auth
}

wait_for_gateway_route() {
  if ! is_true "$BOOTSTRAP_WAIT"; then
    return
  fi

  wait_for_http "APISIX gateway route" "http://localhost:7080/health" 180
}

ui_is_running() {
  curl -fsS "http://localhost:5173" 2>/dev/null | grep -q "U-AI"
}

start_ui() {
  if ! is_true "$BOOTSTRAP_UI"; then
    log "Skipping React UI startup"
    return
  fi

  if ui_is_running; then
    log "React UI already running at http://localhost:5173"
    return
  fi

  if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:5173 -sTCP:LISTEN >/dev/null 2>&1; then
    fail "Port 5173 is already in use by another process. Stop it or run with VITE_PORT before bootstrap."
  fi

  log "Installing React UI dependencies"
  npm --prefix "$ROOT_DIR/u-ai" install

  log "Starting React UI dev server"
  mkdir -p "$ROOT_DIR/.u-ai-state"
  nohup npm --prefix "$ROOT_DIR/u-ai" run dev -- --host 0.0.0.0 > "$ROOT_DIR/.u-ai-state/frontend.log" 2>&1 &
  printf '%s\n' "$!" > "$ROOT_DIR/.u-ai-state/frontend.pid"

  if is_true "$BOOTSTRAP_WAIT"; then
    wait_for_http "React UI" "http://localhost:5173" 120
  fi
}

parse_args "$@"
check_prerequisites
ensure_env
ensure_hosts
start_stack
wait_for_services
seed_casdoor
sync_gateway
verify_gateway_quota_route
wait_for_gateway_route
start_ui

log "Bootstrap complete"
cat <<'EOF'
Gateway API:       http://localhost:7080/api/v1
Admin API:         http://localhost:7080/admin/tokens
U-AI token API:    http://localhost:23000
Custom UI:         http://localhost:5173
Casdoor:           http://localhost:28000
RAGFlow:           http://localhost:29380
RAGFlow API:       http://localhost:29381
RAGFlow MinIO:     http://localhost:29000
RAGFlow MinIO UI:  http://localhost:29001
OpenMeter:         http://localhost:48890
Dummy model:       http://localhost:25001

Default UI login:
  user / user

React UI:
  started by bootstrap unless --no-ui is used

Create a token:
  ./scripts/create-token.sh --name local-dev

Test a token:
  ./scripts/test-token.sh --token uai_...

RAGFlow must have an API key and chat assistant ID in .env for real chat calls.
EOF
