#!/usr/bin/env bash
set -euo pipefail

ADMIN_URL="${U_AI_ADMIN_URL:-http://localhost:23000/admin/tokens}"
ADMIN_KEY="${U_AI_ADMIN_KEY:-dev-admin-key}"
NAME="Local development token"
QUOTA=""
REQUESTS_PER_DAY=""

usage() {
  cat <<'EOF'
Usage: ./scripts/create-token.sh [options]

Options:
  --name <name>        Token display name. Default: Local development token.
  --quota <tokens>     Optional observed token quota. Omit for unlimited.
  --requests-per-day <n>
                       Optional APISIX request limit per day. Omit for unlimited.
  --admin-url <url>    Admin token endpoint. Default: http://localhost:23000/admin/tokens.
  --admin-key <key>    Admin key. Default: U_AI_ADMIN_KEY or dev-admin-key.
  -h, --help           Show this help.

Examples:
  ./scripts/create-token.sh --name smoke-test
  ./scripts/create-token.sh --name quota-test --quota 5000 --requests-per-day 100
EOF
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command not found: $1"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --name)
      NAME="${2:-}"
      shift
      ;;
    --quota)
      QUOTA="${2:-}"
      shift
      ;;
    --requests-per-day)
      REQUESTS_PER_DAY="${2:-}"
      shift
      ;;
    --admin-url)
      ADMIN_URL="${2:-}"
      shift
      ;;
    --admin-key)
      ADMIN_KEY="${2:-}"
      shift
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

[ -n "$NAME" ] || fail "--name cannot be empty"
if [ -n "$QUOTA" ]; then
  [[ "$QUOTA" =~ ^[0-9]+$ ]] || fail "--quota must be a non-negative integer"
fi
if [ -n "$REQUESTS_PER_DAY" ]; then
  [[ "$REQUESTS_PER_DAY" =~ ^[0-9]+$ ]] || fail "--requests-per-day must be a non-negative integer"
fi

require_command curl
require_command node
require_command mktemp

payload="$(
  TOKEN_NAME="$NAME" TOKEN_QUOTA="$QUOTA" TOKEN_REQUESTS_PER_DAY="$REQUESTS_PER_DAY" node <<'NODE'
const payload = {name: process.env.TOKEN_NAME};
const limits = {};
if (process.env.TOKEN_QUOTA) limits.totalTokens = Number(process.env.TOKEN_QUOTA);
if (process.env.TOKEN_REQUESTS_PER_DAY) limits.requestsPerDay = Number(process.env.TOKEN_REQUESTS_PER_DAY);
if (Object.keys(limits).length) payload.limits = limits;
process.stdout.write(JSON.stringify(payload));
NODE
)"

response_file="$(mktemp)"
error_file="$(mktemp)"

set +e
curl -sS \
  -o "$response_file" \
  -w '%{http_code}' \
  -H "X-U-AI-Admin-Key: ${ADMIN_KEY}" \
  -H "Content-Type: application/json" \
  --data "$payload" \
  "$ADMIN_URL" >"$error_file"
curl_exit=$?
http_status="$(cat "$error_file")"
set -e

response="$(cat "$response_file")"
rm -f "$response_file" "$error_file"

if [ "$curl_exit" -ne 0 ]; then
  fail "Token create request failed with curl exit ${curl_exit}: ${response}"
fi

case "$http_status" in
  2??)
    ;;
  *)
    fail "Token create request failed with HTTP ${http_status}: ${response}"
    ;;
esac

RESPONSE="$response" node <<'NODE'
const payload = JSON.parse(process.env.RESPONSE);
const token = payload.data?.token || payload.token || {};
console.log("Token created");
console.log(`ID:     ${token.id || ""}`);
console.log(`Name:   ${token.name || ""}`);
console.log(`Prefix: ${token.prefix || ""}`);
console.log(`Secret: ${token.value || token.secret || ""}`);
console.log("");
console.log("This secret is an APISIX key-auth token. Store it somewhere safe.");
NODE
