#!/usr/bin/env sh
# SOMS one-click installer (POSIX sh — compatible with Ubuntu, Debian, CentOS,
# Rocky, Alma, Fedora, Alpine, Synology, fnOS, and other Linux distributions).
set -eu

INSTALL_DIR="${SOMS_INSTALL_DIR:-./soms}"
BOOTSTRAP_PORT="${SOMS_BOOTSTRAP_PORT:-7667}"
SOMS_IMAGE="${SOMS_IMAGE:-ghcr.io/simple-open-chat/soms:latest}"
COMPOSE_SOURCE_URL="${SOMS_COMPOSE_URL:-https://raw.githubusercontent.com/simple-open-chat/simple-open-chat-service/main/deploy/compose.yaml}"

info()  { printf '[soms] %s\n' "$*"; }
warn()  { printf '[soms] WARN: %s\n' "$*" >&2; }
fatal() { printf '[soms] ERROR: %s\n' "$*" >&2; exit 1; }

# 1. Detect Docker & privilege escalation
if ! command -v docker >/dev/null 2>&1; then
  fatal "Docker is not installed. Install Docker first (e.g. https://docs.docker.com/engine/install/) and re-run."
fi

DOCKER_CMD="docker"
if ! docker info >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
    DOCKER_CMD="sudo docker"
  else
    fatal "Cannot connect to the Docker daemon. Ensure Docker is running and your user has permission (or run with sudo)."
  fi
fi

# 2. Detect Compose v2 (`docker compose`) or legacy `docker-compose`
if $DOCKER_CMD compose version >/dev/null 2>&1; then
  COMPOSE_CMD="$DOCKER_CMD compose"
elif command -v docker-compose >/dev/null 2>&1; then
  if [ "$DOCKER_CMD" = "sudo docker" ]; then
    COMPOSE_CMD="sudo docker-compose"
  else
    COMPOSE_CMD="docker-compose"
  fi
else
  fatal "Neither 'docker compose' (v2) nor 'docker-compose' (v1) is available."
fi

# 3. Check port availability (best effort)
port_in_use() {
  port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | grep -q ":${port}[[:space:]]" && return 0
  elif command -v netstat >/dev/null 2>&1; then
    netstat -ltn 2>/dev/null | grep -q ":${port}[[:space:]]" && return 0
  fi
  return 1
}

if port_in_use "$BOOTSTRAP_PORT"; then
  warn "Port ${BOOTSTRAP_PORT} appears to be in use. Set SOMS_BOOTSTRAP_PORT=<port> to use a different port."
fi

# 4. Secure random generators (openssl with /dev/urandom fallback)
rand_hex() {
  bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    od -An -tx1 -N "$bytes" /dev/urandom | tr -d ' \n'
  fi
}

rand_bootstrap_password() {
  # Matches admin password policy [a-zA-Z0-9.@!#$%^&*()]{6,20} (16 chars)
  LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 16
}

# 5. Prepare installation directory and compose.yaml
mkdir -p "$INSTALL_DIR"
SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || true)"
LOCAL_COMPOSE="${SCRIPT_DIR}/compose.yaml"

if [ -f "$LOCAL_COMPOSE" ] && [ "$LOCAL_COMPOSE" != "${INSTALL_DIR}/compose.yaml" ]; then
  cp "$LOCAL_COMPOSE" "${INSTALL_DIR}/compose.yaml"
elif [ ! -f "${INSTALL_DIR}/compose.yaml" ]; then
  info "Downloading compose.yaml..."
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$COMPOSE_SOURCE_URL" -o "${INSTALL_DIR}/compose.yaml"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "${INSTALL_DIR}/compose.yaml" "$COMPOSE_SOURCE_URL"
  else
    fatal "Neither curl nor wget is available to download compose.yaml."
  fi
fi

# 6. Generate .env idempotently
ENV_FILE="${INSTALL_DIR}/.env"
if [ -f "$ENV_FILE" ]; then
  info "Keeping existing ${ENV_FILE}"
  # shellcheck disable=SC1090
  . "$ENV_FILE"
else
  POSTGRES_PASSWORD="$(rand_hex 24)"
  ADMIN_BOOTSTRAP_PASSWORD="$(rand_bootstrap_password)"
  umask 077
  cat > "$ENV_FILE" <<EOF
SOMS_IMAGE=${SOMS_IMAGE}
SOMS_BOOTSTRAP_PORT=${BOOTSTRAP_PORT}
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
ADMIN_BOOTSTRAP_PASSWORD=${ADMIN_BOOTSTRAP_PASSWORD}
EOF
  info "Generated ${ENV_FILE} (mode 0600)"
fi

# 7. Pull and start services
info "Starting SOMS in ${INSTALL_DIR}..."
(
  cd "$INSTALL_DIR"
  $COMPOSE_CMD pull
  $COMPOSE_CMD up -d
)

# 8. Detect LAN IP for friendly output
detect_lan_ip() {
  if command -v ip >/dev/null 2>&1; then
    ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}'
  elif command -v hostname >/dev/null 2>&1; then
    hostname -I 2>/dev/null | awk '{print $1}'
  fi
}

LAN_IP="$(detect_lan_ip || true)"
PORT_OUT="${SOMS_BOOTSTRAP_PORT:-$BOOTSTRAP_PORT}"

printf '\n'
printf '============================================================\n'
printf '  SOMS is starting!\n'
printf '============================================================\n'
printf '  Admin Console (local): https://127.0.0.1:%s/admin\n' "$PORT_OUT"
if [ -n "$LAN_IP" ]; then
  printf '  Admin Console (LAN):   https://%s:%s/admin\n' "$LAN_IP" "$PORT_OUT"
fi
printf '  Username:              admin\n'
printf '  Bootstrap Password:    %s\n' "${ADMIN_BOOTSTRAP_PASSWORD:-<see .env>}"
printf '------------------------------------------------------------\n'
printf '  1. Accept the temporary self-signed certificate warning.\n'
printf '  2. Sign in and set your permanent administrator password.\n'
printf '  3. Open Deployment & Edge to bind your domain & HTTPS cert.\n'
printf '============================================================\n'
