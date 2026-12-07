#!/usr/bin/env bash
# All-in-one container supervisor (CMD of the `full` image). Bootstraps the deployment —
# Caddyfile rendering, database readiness, then schema migrations — and only afterwards runs the
# node app (origin, :3000) and Caddy (TLS edge, :7667) in ONE container. PID 1 is tini
# (compose `init: true`); this script is PID 2.
#
# Bootstrap failure semantics: a failed step exits the container non-zero, so compose
# `restart: unless-stopped` retries with Docker's built-in backoff (capped around once a
# minute). Permanent failures (e.g. a modified applied migration) therefore stay visible in
# `docker compose logs app` and self-heal as soon as the underlying cause is fixed, without
# leaving a separate exited one-shot container behind.
#
# Fail-fast after bootstrap: if EITHER process exits on its own, the container exits so
# compose `restart: unless-stopped` recycles both. Caddy is stable; node is the more likely
# failure. "Either dies = container died" is the correct unit here — they are a 1:1 dedicated
# couple, not independently scalable, so a real supervisor (s6-overlay) would buy nothing.
set -euo pipefail
cd /app
umask 077
# Validate the complete file configuration before database work. This is data, never shell code.
BACKEND_SOCKET="$(node docker/bootstrap.mjs socket)"

# --- 0. Bootstrap: prove database connectivity, then apply migrations ---
# Invalid startup files fail before any database wait.
# `wait` retries connection failures IN-PROCESS (a starting database is normal); it never
# exits while the budget lasts. `migrate` is a single attempt: idempotent via the
# schema_migrations ledger and serialized across replicas by the pg advisory lock, so
# concurrent app containers boot safely (first migrates, the rest no-op).
BOOTSTRAP_PID=0
on_bootstrap_signal() {
  trap '' TERM INT
  if [ "$BOOTSTRAP_PID" -gt 0 ]; then
    kill -TERM "$BOOTSTRAP_PID" 2>/dev/null || true
    wait "$BOOTSTRAP_PID" 2>/dev/null || true
  fi
  echo '[bootstrap] interrupted; exiting' >&2
  exit 143
}
bootstrap_step() {
  local label="$1"; shift
  echo "[bootstrap] $label" >&2
  "$@" &
  BOOTSTRAP_PID=$!
  set +e
  wait "$BOOTSTRAP_PID"
  local rc=$?
  set -e
  BOOTSTRAP_PID=0
  if [ "$rc" -ne 0 ]; then
    echo "[bootstrap] FAILED (exit $rc): $label" >&2
    exit "$rc"
  fi
}
trap on_bootstrap_signal TERM INT
bootstrap_step 'waiting for the database to accept connections' \
  node dist/scripts/migrate-db.js wait
bootstrap_step 'applying database migrations' \
  node dist/scripts/migrate-db.js migrate
trap - TERM INT

# --- 1. Start Caddy with a minimal bootstrap Caddyfile exposing the Unix-socket Admin API ---
# Caddy starts BEFORE Node so EdgeService.onModuleInit() can immediately push the persisted
# database edge configuration over the local Unix socket (hot-reloading without restarting Caddy).
CADDY_ADMIN_SOCKET="/tmp/soms/caddy-admin.sock"
CADDY_DIR="$(dirname "$CADDY_ADMIN_SOCKET")"
mkdir -p "$CADDY_DIR"
chmod 700 "$CADDY_DIR"
rm -f -- "$CADDY_ADMIN_SOCKET"

# Explicit certificate so IP and no-SNI clients do not depend on tls internal.
BOOTSTRAP_TLS_DIR="/app/data/bootstrap-tls"
mkdir -p "$BOOTSTRAP_TLS_DIR"
if [ ! -s "$BOOTSTRAP_TLS_DIR/cert.pem" ] || [ ! -s "$BOOTSTRAP_TLS_DIR/key.pem" ]; then
  SAN="DNS:localhost,IP:127.0.0.1,IP:::1"
  openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes \
    -keyout "$BOOTSTRAP_TLS_DIR/key.pem" \
    -out "$BOOTSTRAP_TLS_DIR/cert.pem" \
    -subj "/CN=localhost" \
    -addext "subjectAltName=${SAN}"
  chmod 600 "$BOOTSTRAP_TLS_DIR/key.pem"
fi

CADDYFILE="${CADDY_DIR}/bootstrap.Caddyfile"
node docker/bootstrap.mjs render > "$CADDYFILE"

caddy run --config "$CADDYFILE" --adapter caddyfile &
CADDY_PID=$!

for _ in $(seq 1 40); do
  if [ -S "$CADDY_ADMIN_SOCKET" ]; then
    chmod 600 "$CADDY_ADMIN_SOCKET" 2>/dev/null || true
    break
  fi
  if ! kill -0 "$CADDY_PID" 2>/dev/null; then
    echo 'ERROR [supervisor] Caddy exited before its admin socket was ready' >&2
    wait "$CADDY_PID" 2>/dev/null || true
    exit 1
  fi
  sleep 0.25
done
if [ ! -S "$CADDY_ADMIN_SOCKET" ]; then
  echo 'ERROR [supervisor] Caddy admin socket readiness deadline exceeded' >&2
  kill -KILL "$CADDY_PID" 2>/dev/null || true
  wait "$CADDY_PID" 2>/dev/null || true
  exit 1
fi

# --- 2. Start the node origin (plain HTTP/1.1 on :3000; Caddy terminates TLS at the edge) ---
if [ -n "$BACKEND_SOCKET" ]; then
  mkdir -p "$(dirname "$BACKEND_SOCKET")"
  if [ -e "$BACKEND_SOCKET" ] || [ -S "$BACKEND_SOCKET" ]; then
    [ -S "$BACKEND_SOCKET" ] || { echo 'Backend socket path is not a socket' >&2; exit 1; }
    # The image has one Node owner; never remove a socket still accepting connections.
    if node -e 'require("node:net").connect(process.argv[1]).on("connect",()=>process.exit(0)).on("error",()=>process.exit(1))' "$BACKEND_SOCKET"; then
      echo 'Backend socket already has a listener' >&2
      exit 1
    fi
    rm -f -- "$BACKEND_SOCKET"
  fi
fi
node dist/src/main.js &
NODE_PID=$!

# --- 4. Graceful shutdown on SIGTERM/SIGINT (docker compose stop / down) ---
# Return as soon as both children exit. Reserve time below Docker's 60s deadline
# for reporting and reaping any child that exceeded the graceful window.
stop_children() {
  local shutdown_deadline=$((SECONDS + 45))
  kill -TERM "$CADDY_PID" "$NODE_PID" 2>/dev/null || true
  while (( SECONDS < shutdown_deadline )); do
    if ! kill -0 "$CADDY_PID" 2>/dev/null && ! kill -0 "$NODE_PID" 2>/dev/null; then
      wait "$CADDY_PID" "$NODE_PID" 2>/dev/null || true
      [ -z "$BACKEND_SOCKET" ] || rm -f -- "$BACKEND_SOCKET"
      return 0
    fi
    sleep 0.1
  done
  echo '[supervisor] shutdown grace period expired; forcing remaining children to exit' >&2
  kill -KILL "$CADDY_PID" "$NODE_PID" 2>/dev/null || true
  wait "$CADDY_PID" "$NODE_PID" 2>/dev/null || true
  return 1
}
cleanup() {
  trap '' TERM INT
  if stop_children; then exit 0; else exit 1; fi
}
trap cleanup TERM INT

# --- 5. Block until the FIRST child exits, then take the other down and propagate the code ---
# `set +e` around `wait -n` so a child's non-zero exit is captured instead of aborting the script; a
# non-zero exit here means a crash, so the container exits non-zero and `restart: unless-stopped` reloops.
set +e
wait -n
EXIT_CODE=$?
set -e
# Only the signal handler represents a requested clean stop. An owner exiting
# on its own is a failure even if it mistakenly returns success.
if [ "$EXIT_CODE" -eq 0 ]; then EXIT_CODE=1; fi
if ! stop_children; then EXIT_CODE=1; fi
exit "$EXIT_CODE"
