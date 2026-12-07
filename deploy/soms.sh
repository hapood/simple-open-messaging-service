#!/usr/bin/env sh
# Run as root, either from a verified local file or via curl/wget | sudo sh.
# All operator choices come from the controlling terminal, never script stdin.
set -eu
umask 077

DEFAULT_INSTANCE_DIR='/var/lib/soms/app'
CONFIG_ENTRY='/etc/soms/compose.yaml'
LOCK_FILE='/run/lock/soms-installer.lock'
DEFAULT_COMPOSE_URL='https://raw.githubusercontent.com/simple-open-chat/simple-open-chat-service/main/deploy/compose.yaml'
INSTANCE_DIR=''
REGISTERED_DIR=''
PROJECT_NAME='soms'
APP_IMAGE='ghcr.io/simple-open-chat/soms:latest'
BOOTSTRAP_PORT='7667'
COMPOSE_SOURCE_URL=''
WORK_DIR=''
STAGED_DATA=''
TTY_STATE=''
ADMIN_PASSWORD=''

info() { printf '[soms] %s\n' "$*"; }
fatal() { printf '[soms] ERROR: %s\n' "$*" >&2; exit 1; }
cleanup() {
  if [ -n "$TTY_STATE" ]; then stty "$TTY_STATE" <&3 || true; fi
  if [ -n "$STAGED_DATA" ]; then rm -rf -- "$STAGED_DATA"; fi
  if [ -n "$WORK_DIR" ]; then rm -rf -- "$WORK_DIR"; fi
}
prompt() {
  printf '%s' "$1" >&3
  IFS= read -r ANSWER <&3 || fatal 'Input ended; operation cancelled.'
}
exists() { [ -e "$1" ] || [ -L "$1" ]; }
empty_directory() { [ -z "$(find "$1" -mindepth 1 -maxdepth 1 -print -quit)" ]; }

require_trusted_ancestors() {
  # A secure leaf can still be replaced through an untrusted parent. A root-owned
  # sticky directory (such as /tmp) protects its already root-owned child.
  ancestor="$(dirname "$1")"
  while :; do
    if exists "$ancestor"; then
      [ -d "$ancestor" ] && [ ! -L "$ancestor" ] || fatal "Invalid control ancestor: $ancestor"
      [ "$(stat -c %u -- "$ancestor")" = 0 ] || fatal "Control ancestor must be owned by root: $ancestor"
      ancestor_mode="$(stat -c %a -- "$ancestor")"
      [ "$((0$ancestor_mode & 0022))" -eq 0 ] || [ "$((0$ancestor_mode & 01000))" -ne 0 ] || fatal "Control ancestor is writable by another user: $ancestor"
    fi
    [ "$ancestor" != / ] || break
    ancestor="$(dirname "$ancestor")"
  done
}
require_no_nested_mounts() {
  # findmnt raw output escapes spaces as \\x20. Accepted paths contain no backslash.
  mount_targets="$(findmnt -rn -o TARGET)" || fatal 'Cannot inspect mount boundaries'
  escaped_root="$(printf '%s' "$INSTANCE_DIR" | sed 's/ /\\x20/g')"
  while IFS= read -r mount_target; do
    case "$mount_target" in
      "$escaped_root") fatal 'Use a dedicated instance subdirectory below the disk mount, not the mountpoint itself' ;;
      "$escaped_root"/*) fatal "Nested mount beneath the instance; unmount it before proceeding: $mount_target" ;;
    esac
  done <<EOF
$mount_targets
EOF
}
require_identity() {
  [ "$(stat -c %u -- "$1")" = "$2" ] && [ "$(stat -c %g -- "$1")" = "$3" ] && [ "$(stat -c %a -- "$1")" = "$4" ] || fatal "Invalid ownership or mode for $1; expected $2:$3 mode $4. Repair explicitly before retrying."
}

validate_image() {
  case "$APP_IMAGE" in ''|*[!a-zA-Z0-9._/:@-]*|-*) fatal 'Invalid application image reference' ;; esac
}
validate_port() {
  case "$BOOTSTRAP_PORT" in ''|*[!0-9]*|0*) fatal 'Bootstrap port must be an integer from 1 to 65535' ;; esac
  [ "${#BOOTSTRAP_PORT}" -le 5 ] && [ "$BOOTSTRAP_PORT" -le 65535 ] || fatal 'Bootstrap port must be an integer from 1 to 65535'
}
validate_root_path() {
  # Literal absolute paths only: no shell/Compose interpolation or YAML quoting.
  case "$1" in /*) ;; *) fatal 'Instance data directory must be an absolute path' ;; esac
  case "$1" in *[!a-zA-Z0-9/._\ -]*) fatal 'Instance path contains unsupported characters' ;; esac
  [ "$(realpath -m -- "$1")" = "$1" ] || fatal 'Use a canonical instance path without symlinks, dot segments, or a trailing slash'
  require_trusted_ancestors "$1"
  case "$1" in /|/app|/bin|/boot|/dev|/etc|/home|/lib|/lib64|/media|/mnt|/opt|/proc|/root|/run|/sbin|/srv|/sys|/tmp|/usr|/var|/var/lib|/var/lib/soms|/var/lib/docker) fatal 'Choose a dedicated instance subdirectory, not a system directory' ;; esac
  case "$(pwd -P)/" in "$1/"*) fatal 'The instance directory must not contain the current working directory' ;; esac
  case "$CONFIG_ENTRY" in "$1"/*) fatal 'The fixed configuration entry must be outside the instance directory' ;; esac
  case "$1/" in "$(dirname "$CONFIG_ENTRY")/"*) fatal 'Application data must not be placed in the configuration entry directory' ;; esac
}
require_private_control_path() {
  [ ! -L "$1" ] || fatal "Control path must not be a symlink: $1"
  [ "$(stat -c %u -- "$1")" = 0 ] || fatal "Control path must be owned by root: $1"
  mode="$(stat -c %a -- "$1")"
  [ "$((0$mode & 0022))" -eq 0 ] || fatal "Control path must not be group/world writable: $1"
}
validate_compose_base() {
  if grep -Eq '\$|env_file:' "$1"; then fatal 'Environment-based Compose templates are unsupported.'; fi
  if grep -Eq '^[[:space:]]*(include|extends):' "$1"; then fatal 'Compose includes and extensions are unsupported; use one complete configuration'; fi
  for marker in soms-project-name soms-instance-root soms-app-image soms-bootstrap-port soms-postgres-data soms-database-password soms-app-data; do
    [ "$(grep -c " # $marker\$" "$1")" = 1 ] || fatal "Compose configuration requires exactly one $marker marker"
  done
  [ "$(grep -c '^      - type: bind$' "$1")" = 3 ] || fatal 'Compose must use the three instance bind mounts; named-volume installations require manual migration'
  [ "$(grep -c '^        source: ' "$1")" = 3 ] || fatal 'Unexpected Compose mount sources'
  [ "$(grep -c '^          create_host_path: false$' "$1")" = 3 ] || fatal 'Compose must not create missing bind sources automatically'
  for target in /app/data /var/lib/postgresql/data /run/secrets/database_password; do
    [ "$(grep -c "^        target: $target\$" "$1")" = 1 ] || fatal "Compose is missing the required mount target $target"
  done
  if grep -q '^volumes:' "$1"; then fatal 'Named-volume installations require manual migration'; fi
}
validate_bound_paths() {
  [ "$(sed -n "s|^x-soms-instance-root: '\(.*\)' # soms-instance-root\$|\1|p" "$1")" = "$INSTANCE_DIR" ] || fatal 'Compose instance root does not match its directory; relocation requires manual review'
  [ "$(sed -n 's/^name: \(.*\) # soms-project-name$/\1/p' "$1")" = "$PROJECT_NAME" ] || fatal 'Unexpected Compose project identity'
  for binding in postgres:soms-postgres-data data/database_password:soms-database-password data:soms-app-data; do
    suffix="${binding%%:*}"
    marker="${binding#*:}"
    actual="$(sed -n "s|^        source: '\(.*\)' # $marker\$|\1|p" "$1")"
    [ "$actual" = "$INSTANCE_DIR/$suffix" ] || fatal "Compose binding $marker must stay inside the selected instance"
  done
}
load_install_config() {
  if ! exists "$INSTANCE_DIR/compose.yaml"; then return; fi
  [ -f "$INSTANCE_DIR/compose.yaml" ] || fatal 'Installed compose.yaml must be a regular file'
  require_private_control_path "$INSTANCE_DIR/compose.yaml"
  validate_compose_base "$INSTANCE_DIR/compose.yaml"
  validate_bound_paths "$INSTANCE_DIR/compose.yaml"
  APP_IMAGE="$(sed -n 's/^    image: \(.*\) # soms-app-image$/\1/p' "$INSTANCE_DIR/compose.yaml")"
  BOOTSTRAP_PORT="$(sed -n "s/^      - '\([0-9]*\):7667' # soms-bootstrap-port$/\1/p" "$INSTANCE_DIR/compose.yaml")"
  validate_image
  validate_port
  info "Loaded current configuration from $INSTANCE_DIR/compose.yaml"
}
discover_installation() {
  require_trusted_ancestors "$CONFIG_ENTRY"
  if exists "$(dirname "$CONFIG_ENTRY")"; then
    [ -d "$(dirname "$CONFIG_ENTRY")" ] || fatal 'Configuration entry parent is not a directory'
    require_private_control_path "$(dirname "$CONFIG_ENTRY")"
  fi
  if exists "$CONFIG_ENTRY"; then
    [ -L "$CONFIG_ENTRY" ] || fatal 'Fixed configuration entry must be a symlink; refusing to replace an existing file'
    registered_file="$(readlink -- "$CONFIG_ENTRY")"
    case "$registered_file" in /*/compose.yaml) ;; *) fatal 'Fixed configuration entry has an invalid target' ;; esac
    [ -f "$registered_file" ] && [ ! -L "$registered_file" ] || fatal 'Fixed configuration entry is broken or indirect; repair it explicitly'
    REGISTERED_DIR="$(dirname "$registered_file")"
    validate_root_path "$REGISTERED_DIR"
    require_private_control_path "$REGISTERED_DIR"
  fi
}
select_instance() {
  discover_installation
  prompt "Instance data directory [${REGISTERED_DIR:-$DEFAULT_INSTANCE_DIR}]: "
  INSTANCE_DIR="${ANSWER:-${REGISTERED_DIR:-$DEFAULT_INSTANCE_DIR}}"
  validate_root_path "$INSTANCE_DIR"
  if [ -n "$REGISTERED_DIR" ] && [ "$INSTANCE_DIR" != "$REGISTERED_DIR" ]; then
    fatal 'Another instance is registered. Relocation or replacement is a separate maintenance operation.'
  fi
  if exists "$INSTANCE_DIR"; then
    [ -d "$INSTANCE_DIR" ] || fatal 'Instance path must be a directory'
    require_private_control_path "$INSTANCE_DIR"
  fi
  if exists "$INSTANCE_DIR/.env"; then fatal 'Legacy .env installation is unsupported. No files or data were changed.'; fi
  require_no_nested_mounts
  if [ -d "$INSTANCE_DIR" ] && ! exists "$INSTANCE_DIR/compose.yaml" && ! empty_directory "$INSTANCE_DIR"; then
    initialization_pending || fatal 'Refusing to adopt a nonempty directory without an existing SOMS configuration'
  fi
  load_install_config
}
require_installation() {
  [ -f "$INSTANCE_DIR/compose.yaml" ] || fatal "No installation found at $INSTANCE_DIR"
}
local_docker() {
  # Bind sources live on this host. Never let an inherited context redirect
  # operations to another daemon with an unrelated project of the same name.
  (
    unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH
    unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES COMPOSE_PATH_SEPARATOR
    docker --host unix:///var/run/docker.sock "$@"
  )
}
connect_docker() {
  command -v docker >/dev/null 2>&1 || fatal 'Docker is not installed. Install Docker Engine and Compose first.'
  local_docker info </dev/null >/dev/null 2>&1 || fatal 'Cannot connect to Docker. Ensure the local system daemon is running.'
  local_docker compose version </dev/null >/dev/null 2>&1 || fatal 'Docker Compose v2 is required.'
}
compose_file() {
  compose_path="$1"; shift
  # The project identity and all bind sources are explicit, independent of cwd
  # or the /etc symlink. No implicit .env or override discovery is permitted.
  local_docker compose --env-file /dev/null --project-directory "$INSTANCE_DIR" -p "$PROJECT_NAME" -f "$compose_path" "$@"
}
compose() { compose_file "$INSTANCE_DIR/compose.yaml" "$@"; }
require_project_ownership() {
  # A stable name alone is not proof of ownership when the fixed entry was lost
  # or a backup was restored elsewhere. Inspect mounts before Compose can replace
  # or stop containers from an existing project with that name.
  container_ids="$(local_docker ps -a --filter "label=com.docker.compose.project=$PROJECT_NAME" --format '{{.ID}}')" || fatal 'Cannot inspect existing Compose project'
  for container_id in $container_ids; do
    container="$(local_docker inspect "$container_id")" || fatal 'Cannot inspect project container'
    printf '%s' "$container" | jq -e --arg root "$INSTANCE_DIR" --arg project "$PROJECT_NAME" '
      length == 1 and all(.[];
        .Config.Labels["com.docker.compose.project"] == $project
        and (if .Config.Labels["com.docker.compose.service"] == "app" then
          (.Mounts | length) == 1 and .Mounts[0].Type == "bind"
          and .Mounts[0].Source == $root + "/data" and .Mounts[0].Destination == "/app/data"
        elif .Config.Labels["com.docker.compose.service"] == "db" then
          (.Mounts | length) == 2
          and any(.Mounts[]; .Type == "bind" and .Source == $root + "/postgres" and .Destination == "/var/lib/postgresql/data")
          and any(.Mounts[]; .Type == "bind" and .Source == $root + "/data/database_password" and .Destination == "/run/secrets/database_password" and .RW == false)
        else false end))
    ' >/dev/null || fatal 'Existing Compose project belongs to another storage layout; no containers were changed'
  done
}
validate_compose_model() {
  # Compose parses YAML; jq validates the effective model, including short mounts
  # and aliases. Text markers are for rendering, never the security boundary.
  model="$(compose_file "$1" config --format json </dev/null)" || fatal 'Compose configuration is invalid'
  printf '%s' "$model" | jq -e --arg root "$INSTANCE_DIR" --arg image "$APP_IMAGE" --arg port "$BOOTSTRAP_PORT" --arg project "$PROJECT_NAME" '
    def bind_at($source; $target; $readonly):
      .type == "bind" and .source == $source and .target == $target
      and ((.read_only // false) == $readonly)
      and ((.bind.create_host_path // false) == false);
    .name == $project and .["x-soms-instance-root"] == $root
    and (.services | keys) == ["app", "db"]
    and ((.volumes // {}) | length) == 0
    and ((.configs // {}) | length) == 0
    and ((.secrets // {}) | length) == 0
    and all(.services[];
      (.build == null) and (.entrypoint == null) and (.command == null)
      and (.container_name == null) and (.profiles == null)
      and (.network_mode == null) and (.volumes_from == null)
      and ((.privileged // false) == false)
      and ((.cap_add // []) | length) == 0
      and ((.devices // []) | length) == 0
      and ((.secrets // []) | length) == 0
      and ((.configs // []) | length) == 0)
    and .services.app.image == $image
    and .services.app.working_dir == "/app"
    and (.services.app.user == null or .services.app.user == "1000:1000")
    and ((.services.app.environment // {}) | length) == 0
    and (.services.app.volumes | length) == 1
    and (.services.app.volumes[0] | bind_at($root + "/data"; "/app/data"; false))
    and ([.services.app.ports[]? | select(.target == 7667 and .protocol == "tcp")] | length) == 1
    and all(.services.app.ports[]? | select(.target == 7667); .published == $port)
    and .services.db.image == "postgres:17-alpine"
    and .services.db.user == null
    and ((.services.db.ports // []) | length) == 0
    and .services.db.environment == {"POSTGRES_DB":"soms", "POSTGRES_USER":"soms", "POSTGRES_PASSWORD_FILE":"/run/secrets/database_password"}
    and (.services.db.volumes | length) == 2
    and ([.services.db.volumes[] | select(bind_at($root + "/postgres"; "/var/lib/postgresql/data"; false))] | length) == 1
    and ([.services.db.volumes[] | select(bind_at($root + "/data/database_password"; "/run/secrets/database_password"; true))] | length) == 1
  ' >/dev/null || fatal 'Resolved Compose configuration violates the confirmed image, port, service, or storage layout'
}

initialization_pending() {
  if ! exists "$INSTANCE_DIR/.installation-pending"; then return 1; fi
  [ -f "$INSTANCE_DIR/.installation-pending" ] && [ ! -L "$INSTANCE_DIR/.installation-pending" ] || fatal 'Invalid installation journal'
  require_private_control_path "$INSTANCE_DIR/.installation-pending"
  [ "$(stat -c %a -- "$INSTANCE_DIR/.installation-pending")" = 600 ] && [ "$(stat -c %h -- "$INSTANCE_DIR/.installation-pending")" = 1 ] || fatal 'Invalid installation journal permissions'
  PENDING_PHASE="$(cat "$INSTANCE_DIR/.installation-pending")"
  case "$PENDING_PHASE" in soms-install-v1|soms-start-requested-v1) ;; *) fatal 'Unknown installation journal' ;; esac
}
inspect_instance_data() {
  DATA_STATE=new
  pending=false
  if initialization_pending; then pending=true; fi
  if [ -L "$INSTANCE_DIR/data" ] || [ -L "$INSTANCE_DIR/postgres" ]; then
    fatal 'Instance data and PostgreSQL directories must not be symlinks'
  fi
  for directory in data postgres; do
    if exists "$INSTANCE_DIR/$directory"; then
      [ -d "$INSTANCE_DIR/$directory" ] && [ ! -L "$INSTANCE_DIR/$directory" ] || fatal "Instance $directory must be a real directory"
    fi
  done
  for name in startup.json database_password admin_bootstrap_password; do
    file="$INSTANCE_DIR/data/$name"
    if exists "$file"; then
      [ -f "$file" ] && [ ! -L "$file" ] && [ "$(stat -c %h -- "$file")" = 1 ] || fatal 'Startup and secret files must be regular, unlinked files'
      [ -s "$file" ] || fatal 'Incomplete startup or secret files; refusing to overwrite existing data'
    fi
  done
  for legacy in database_url postgres_password; do
    if exists "$INSTANCE_DIR/data/$legacy"; then fatal 'Unsupported legacy database secret files; migrate manually'; fi
  done
  if [ -s "$INSTANCE_DIR/data/database_password" ] && [ -s "$INSTANCE_DIR/data/startup.json" ]; then
    require_identity "$INSTANCE_DIR/data" 1000 1000 700
    require_identity "$INSTANCE_DIR/data/startup.json" 1000 1000 600
    require_identity "$INSTANCE_DIR/data/database_password" 1000 70 640
    if exists "$INSTANCE_DIR/data/admin_bootstrap_password"; then require_identity "$INSTANCE_DIR/data/admin_bootstrap_password" 1000 1000 600; fi
    jq -e '.runtime == "docker" and .database.host == "db" and .database.port == 5432 and .database.name == "soms" and .database.user == "soms"' "$INSTANCE_DIR/data/startup.json" >/dev/null || fatal 'Startup database configuration does not match this installation'
    if [ -d "$INSTANCE_DIR/postgres" ]; then require_identity "$INSTANCE_DIR/postgres" 70 70 700; fi
    if [ -s "$INSTANCE_DIR/postgres/PG_VERSION" ]; then
      [ ! -L "$INSTANCE_DIR/postgres/PG_VERSION" ] && [ "$(cat "$INSTANCE_DIR/postgres/PG_VERSION")" = 17 ] || fatal 'Expected PostgreSQL 17 data; upgrades require explicit migration'
    elif [ "$pending" = false ] || [ "$PENDING_PHASE" != soms-install-v1 ]; then
      fatal 'Existing instance has missing PostgreSQL data after startup may have begun; restore it instead of initializing an empty replacement'
    fi
    DATA_STATE=ready
    return
  fi
  if [ "$pending" = true ] && [ "$PENDING_PHASE" = soms-start-requested-v1 ]; then
    fatal 'Startup was already requested but instance data is incomplete; restore it before continuing'
  fi
  if exists "$INSTANCE_DIR/compose.yaml" && [ "$pending" = false ]; then
    fatal 'Existing configuration has incomplete instance data; restore the matching data and credentials'
  fi
  if [ -d "$INSTANCE_DIR/data" ] && ! empty_directory "$INSTANCE_DIR/data"; then
    fatal 'Incomplete startup or secret files; refusing to overwrite existing data'
  fi
  if [ -d "$INSTANCE_DIR/postgres" ] && ! empty_directory "$INSTANCE_DIR/postgres"; then
    fatal 'Existing database has no matching startup credentials; refusing to generate replacements'
  fi
}
seed_instance_data() {
  inspect_instance_data
  if [ "$DATA_STATE" = new ]; then
    STAGED_DATA="$(mktemp -d "$INSTANCE_DIR/.data.XXXXXX")"
    # Generate directly into private files; secret values never enter arguments.
    openssl rand -hex 24 > "$STAGED_DATA/database_password"
    openssl rand -hex 8 > "$STAGED_DATA/admin_bootstrap_password"
    printf '%s\n' '{"runtime":"docker","database":{"host":"db","port":5432,"name":"soms","user":"soms"}}' > "$STAGED_DATA/startup.json"
    chmod 700 "$STAGED_DATA"
    chown 1000:1000 "$STAGED_DATA" "$STAGED_DATA/startup.json" "$STAGED_DATA/admin_bootstrap_password"
    chmod 600 "$STAGED_DATA/startup.json" "$STAGED_DATA/admin_bootstrap_password"
    # PostgreSQL 17 Alpine uses uid/gid 70. Only this shared password is group readable.
    chown 1000:70 "$STAGED_DATA/database_password"
    chmod 640 "$STAGED_DATA/database_password"
    ADMIN_PASSWORD="$(cat "$STAGED_DATA/admin_bootstrap_password")"
    mv -T -- "$STAGED_DATA" "$INSTANCE_DIR/data"
    STAGED_DATA=''
  fi
  if ! exists "$INSTANCE_DIR/postgres"; then
    mkdir -m 700 "$INSTANCE_DIR/postgres"
    chown 70:70 "$INSTANCE_DIR/postgres"
  fi
  if [ "$DATA_STATE" = new ]; then
    chmod 700 "$INSTANCE_DIR/postgres"
    chown 70:70 "$INSTANCE_DIR/postgres"
  fi
}
register_instance() {
  if exists "$CONFIG_ENTRY"; then
    [ -L "$CONFIG_ENTRY" ] && [ "$(readlink -- "$CONFIG_ENTRY")" = "$INSTANCE_DIR/compose.yaml" ] || fatal 'Configuration entry changed; refusing to replace it'
    return
  fi
  mkdir -p -- "$(dirname "$CONFIG_ENTRY")"
  require_private_control_path "$(dirname "$CONFIG_ENTRY")"
  ln -s -- "$INSTANCE_DIR/compose.yaml" "$CONFIG_ENTRY"
}
render_compose() {
  sed -e "s|^name: .* # soms-project-name$|name: $PROJECT_NAME # soms-project-name|" \
      -e "s|^x-soms-instance-root: .* # soms-instance-root$|x-soms-instance-root: '$INSTANCE_DIR' # soms-instance-root|" \
      -e "s|^    image: .* # soms-app-image$|    image: $APP_IMAGE # soms-app-image|" \
      -e "s|^      - .* # soms-bootstrap-port$|      - '$BOOTSTRAP_PORT:7667' # soms-bootstrap-port|" \
      -e "s|^        source: .* # soms-app-data$|        source: '$INSTANCE_DIR/data' # soms-app-data|" \
      -e "s|^        source: .* # soms-postgres-data$|        source: '$INSTANCE_DIR/postgres' # soms-postgres-data|" \
      -e "s|^        source: .* # soms-database-password$|        source: '$INSTANCE_DIR/data/database_password' # soms-database-password|" "$1"
}
cmd_install() {
  prompt "Application image [$APP_IMAGE]: "
  APP_IMAGE="${ANSWER:-$APP_IMAGE}"
  validate_image
  prompt "Bootstrap HTTPS host port [$BOOTSTRAP_PORT]: "
  BOOTSTRAP_PORT="${ANSWER:-$BOOTSTRAP_PORT}"
  validate_port
  prompt 'Compose template URL (blank: use current or bundled template): '
  COMPOSE_SOURCE_URL="$ANSWER"
  case "$COMPOSE_SOURCE_URL" in ''|http://*|https://*) ;; *) fatal 'Compose template URL must use HTTP(S)' ;; esac
  inspect_instance_data
  printf '\nResolved installation configuration:\n'
  printf '  Instance / backup root: %s\n  Fixed entry: %s\n' "$INSTANCE_DIR" "$CONFIG_ENTRY"
  printf '  Compose project: %s\n  Application image: %s\n' "$PROJECT_NAME" "$APP_IMAGE"
  printf '  Bootstrap HTTPS mapping: %s:7667\n' "$BOOTSTRAP_PORT"
  printf '  App data and Caddy storage: %s/data\n  PostgreSQL data: %s/postgres\n' "$INSTANCE_DIR" "$INSTANCE_DIR"
  printf '  Shared database password: %s/data/database_password\n' "$INSTANCE_DIR"
  printf '  Template: %s\n' "${COMPOSE_SOURCE_URL:-current or bundled template}"
  printf '  Startup files: %s; domain and TLS setup remains in the administration console.\n' "$DATA_STATE"
  prompt 'Type INSTALL to apply this configuration: '
  if [ "$ANSWER" != INSTALL ]; then info 'Installation cancelled.'; return; fi

  validate_root_path "$INSTANCE_DIR"
  require_no_nested_mounts
  connect_docker
  require_project_ownership
  command -v openssl >/dev/null 2>&1 || fatal 'OpenSSL is required to generate startup credentials.'
  if ! exists "$INSTANCE_DIR"; then mkdir -p -- "$INSTANCE_DIR"; fi
  require_private_control_path "$INSTANCE_DIR"
  chmod 700 "$INSTANCE_DIR"
  WORK_DIR="$(mktemp -d "$INSTANCE_DIR/.install.XXXXXX")"
  template="$INSTANCE_DIR/compose.yaml"
  if [ ! -f "$template" ] || [ -n "$COMPOSE_SOURCE_URL" ]; then
    template="$WORK_DIR/template.yaml"
    # A streamed shell has no script location; never load a template from cwd.
    script_dir=''
    case "$0" in
      */soms.sh) if [ -f "$0" ]; then script_dir="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)"; fi ;;
    esac
    if [ -z "$COMPOSE_SOURCE_URL" ] && [ -n "$script_dir" ] && [ -f "$script_dir/compose.yaml" ]; then
      cp -- "$script_dir/compose.yaml" "$template"
    elif command -v curl >/dev/null 2>&1; then
      curl -fsSL "${COMPOSE_SOURCE_URL:-$DEFAULT_COMPOSE_URL}" -o "$template" </dev/null
    elif command -v wget >/dev/null 2>&1; then
      wget -qO "$template" "${COMPOSE_SOURCE_URL:-$DEFAULT_COMPOSE_URL}" </dev/null
    else
      fatal 'Neither curl nor wget is available to download the Compose template.'
    fi
  fi
  validate_compose_base "$template"
  render_compose "$template" > "$WORK_DIR/compose.yaml"
  validate_compose_base "$WORK_DIR/compose.yaml"
  validate_bound_paths "$WORK_DIR/compose.yaml"
  compose_file "$WORK_DIR/compose.yaml" config --quiet </dev/null
  validate_compose_model "$WORK_DIR/compose.yaml"
  compose_file "$WORK_DIR/compose.yaml" pull </dev/null
  validate_root_path "$INSTANCE_DIR"
  require_private_control_path "$INSTANCE_DIR"
  require_no_nested_mounts
  inspect_instance_data
  # A root-owned journal distinguishes interrupted first startup from loss of
  # an established database. Remove it only after both services become healthy.
  if [ "$DATA_STATE" = new ] && ! initialization_pending; then
    (set -C; printf '%s\n' soms-install-v1 > "$INSTANCE_DIR/.installation-pending")
    chmod 600 "$INSTANCE_DIR/.installation-pending"
  fi
  seed_instance_data
  chmod 600 "$WORK_DIR/compose.yaml"
  mv -T -- "$WORK_DIR/compose.yaml" "$INSTANCE_DIR/compose.yaml"
  register_instance
  if initialization_pending; then
    # Record possible database creation BEFORE invoking Docker. An interrupted
    # health wait must never authorize a later empty-database replacement.
    printf '%s\n' soms-start-requested-v1 > "$WORK_DIR/pending"
    chmod 600 "$WORK_DIR/pending"
    mv -T -- "$WORK_DIR/pending" "$INSTANCE_DIR/.installation-pending"
  fi
  compose up -d --wait --wait-timeout 120 </dev/null
  [ -s "$INSTANCE_DIR/postgres/PG_VERSION" ] && [ ! -L "$INSTANCE_DIR/postgres/PG_VERSION" ] && [ "$(cat "$INSTANCE_DIR/postgres/PG_VERSION")" = 17 ] || fatal 'PostgreSQL initialization did not produce the expected data directory'
  if initialization_pending; then rm -- "$INSTANCE_DIR/.installation-pending"; fi
  printf '\nSOMS is ready!\n  Admin Console: https://127.0.0.1:%s/admin\n  Username: admin\n' "$BOOTSTRAP_PORT"
  if [ -n "$ADMIN_PASSWORD" ]; then
    printf '  Bootstrap Password: %s\n' "$ADMIN_PASSWORD" >&3
  else
    printf '  Bootstrap Password: <already seeded; select Reset administrator password if needed>\n'
  fi
  printf '  1. Accept the temporary self-signed certificate warning.\n'
  printf '  2. Sign in and set your permanent administrator password.\n'
  printf '  3. Open Deployment & Edge to bind your domain & HTTPS cert.\n'
  printf '  Later edge port changes require explicit Compose port mappings.\n'
}
cmd_reset_admin_password() {
  require_installation
  info "Resetting the bootstrap administrator for $INSTANCE_DIR (project $PROJECT_NAME)"
  TTY_STATE="$(stty -g <&3)"
  stty -echo <&3
  prompt 'New admin password: '
  password="$ANSWER"
  printf '\n' >&3
  [ -n "$password" ] || fatal 'Password must not be empty'
  prompt 'Confirm new admin password: '
  confirmation="$ANSWER"
  printf '\n' >&3
  stty "$TTY_STATE" <&3
  TTY_STATE=''
  [ "$password" = "$confirmation" ] || fatal 'Passwords do not match'
  validate_root_path "$INSTANCE_DIR"
  require_private_control_path "$INSTANCE_DIR"
  require_no_nested_mounts
  connect_docker
  require_project_ownership
  validate_compose_model "$INSTANCE_DIR/compose.yaml"
  printf '%s' "$password" | compose exec -T app node dist/scripts/reset-admin-password.js
  unset password confirmation ANSWER
  info 'Administrator password reset and console sessions revoked.'
}
cmd_uninstall() {
  require_installation
  info "Instance / backup root: $INSTANCE_DIR"
  info "Compose project: $PROJECT_NAME"
  printf 'This permanently removes this instance, including its database, uploads, certificates, and secrets.\n'
  printf 'Keep a verified backup outside this directory. Nothing deleted here can be recovered.\n'
  prompt 'Type DELETE to permanently remove this installation: '
  if [ "$ANSWER" != DELETE ]; then info 'Uninstall cancelled.'; return; fi
  validate_root_path "$INSTANCE_DIR"
  require_private_control_path "$INSTANCE_DIR"
  require_no_nested_mounts
  connect_docker
  require_project_ownership
  validate_compose_model "$INSTANCE_DIR/compose.yaml"
  compose down --remove-orphans </dev/null
  # Check mounts again after shutdown, before deleting anything. Device-boundary
  # protection alone would not stop traversal into a same-filesystem bind mount.
  validate_root_path "$INSTANCE_DIR"
  require_private_control_path "$INSTANCE_DIR"
  require_no_nested_mounts
  rm -rf --one-file-system -- "$INSTANCE_DIR"
  [ ! -e "$INSTANCE_DIR" ] || fatal 'Instance directory was not fully removed; inspect nested mounts before continuing'
  if [ -L "$CONFIG_ENTRY" ] && [ "$(readlink -- "$CONFIG_ENTRY")" = "$INSTANCE_DIR/compose.yaml" ]; then
    rm -- "$CONFIG_ENTRY"
    rmdir -- "$(dirname "$CONFIG_ENTRY")" 2>/dev/null || true
  fi
  info 'SOMS has been uninstalled. All instance data has been deleted.'
}
main() {
  [ "$#" -eq 0 ] || fatal 'Command-line arguments are not supported. Run the script without arguments and use the interactive menu.'
  [ "$(id -u)" = 0 ] || fatal 'Run this installer as root, for example: sudo sh ./soms.sh'
  ( : <>/dev/tty ) 2>/dev/null || fatal 'A controlling terminal is required for interactive operation.'
  exec 3<>/dev/tty
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  for required in flock findmnt jq realpath stat; do
    command -v "$required" >/dev/null 2>&1 || fatal "Required system utility is missing: $required"
  done
  require_trusted_ancestors "$LOCK_FILE"
  [ ! -L "$LOCK_FILE" ] || fatal 'Installer lock must not be a symlink'
  if exists "$LOCK_FILE"; then
    [ -f "$LOCK_FILE" ] || fatal 'Installer lock is not a regular file'
    require_private_control_path "$LOCK_FILE"
  fi
  exec 9>"$LOCK_FILE"
  flock -n 9 || fatal 'Another SOMS installation operation is running.'
  printf 'SOMS system deployment\n  1. Install / reconfigure\n  2. Reset administrator password\n  3. Uninstall\n  0. Exit\n' >&3
  prompt 'Choose an operation [0]: '
  operation="${ANSWER:-0}"
  case "$operation" in 0) return ;; 1|2|3) ;; *) fatal 'Choose 0, 1, 2, or 3' ;; esac
  select_instance
  case "$operation" in
    1) cmd_install ;;
    2) cmd_reset_admin_password ;;
    3) cmd_uninstall ;;
  esac
}
main "$@"
