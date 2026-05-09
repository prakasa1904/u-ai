#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOVE_VOLUMES=false

usage() {
  cat <<'EOF'
Usage: ./scripts/stop.sh [options]

Options:
  --volumes    Also remove Docker volumes. This deletes local databases and usage data.
  -h, --help   Show this help.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --volumes)
      REMOVE_VOLUMES=true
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

cd "$ROOT_DIR"

if [ -f "$ROOT_DIR/.u-ai-state/frontend.pid" ]; then
  UI_PID="$(cat "$ROOT_DIR/.u-ai-state/frontend.pid")"
  if [ -n "$UI_PID" ] && kill -0 "$UI_PID" >/dev/null 2>&1; then
    kill "$UI_PID" >/dev/null 2>&1 || true
  fi
  rm -f "$ROOT_DIR/.u-ai-state/frontend.pid"
fi

if [ "$REMOVE_VOLUMES" = true ]; then
  docker compose down --volumes
else
  docker compose down
fi
