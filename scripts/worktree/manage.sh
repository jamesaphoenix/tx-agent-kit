#!/usr/bin/env bash
set -euo pipefail

SCRIPT_SOURCE="${BASH_SOURCE[0]}"
while [ -L "$SCRIPT_SOURCE" ]; do
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
  SCRIPT_SOURCE="$(readlink "$SCRIPT_SOURCE")"
  [[ "$SCRIPT_SOURCE" != /* ]] && SCRIPT_SOURCE="$SCRIPT_DIR/$SCRIPT_SOURCE"
done
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

source "$SCRIPT_DIR/lib/colors.sh"
source "$SCRIPT_DIR/lib/validation.sh"
source "$SCRIPT_DIR/lib/ports.sh"

DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/tx_agent_kit}"
PSQL_CONNECT_TIMEOUT="${PSQL_CONNECT_TIMEOUT:-3}"

if ! require_local_postgres_url "$DB_URL"; then
  exit 1
fi

# Kill any dev/integration server (api/worker/web) running INSIDE a worktree
# before it is removed. Without this, `git worktree remove` orphans those node
# processes: they keep holding ports and polling the shared Postgres/Temporal,
# which loads the Docker VM and spins the fans. Matched by cwd-under-worktree so
# it catches every runtime spawned there; a runtime filter keeps shells/editors
# safe.
reap_worktree_processes() {
  local wt="$1"
  local pids="" current_pid="" cwd cmd line

  while IFS= read -r line; do
    case "$line" in
      p*) current_pid="${line#p}" ;;
      n*)
        cwd="${line#n}"
        case "$cwd" in
          "$wt"|"$wt"/*) ;;
          *) continue ;;
        esac
        cmd="$(ps -p "$current_pid" -o command= 2>/dev/null || true)"
        case "$cmd" in
          *node*|*tsx*|*next*|*esbuild*) pids="$pids $current_pid" ;;
        esac
        ;;
    esac
  done < <(lsof -d cwd -Fpn 2>/dev/null || true)

  pids="$(printf '%s\n' $pids | sed '/^$/d' | sort -u | tr '\n' ' ')"
  [[ -z "${pids// /}" ]] && return 0

  log_info "Stopping dev/integration servers running inside the worktree..."
  # shellcheck disable=SC2086 # intentional word-splitting of the pid list
  kill $pids 2>/dev/null || true
  sleep 1
  for pid in $pids; do
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
}

show_help() {
  cat <<HELP
Usage: $0 <command> [options]

Commands:
  create <branch-name>           Create a git worktree
  list                           List worktrees + schema + deterministic ports
  setup [name-or-path]           Run worktree schema/env setup (defaults to current worktree)
  verify [name-or-path]          Verify worktree path, env, and schema
  teardown [name-or-path]        Stop dev servers and drop schema (keep directory; for T3 settle)
  remove <name-or-path> [--yes]  Remove worktree and drop schema
  help                           Show this help
HELP
}

primary_root() {
  local primary
  primary="$(git -C "$ROOT_DIR" worktree list --porcelain 2>/dev/null | awk '/^worktree /{print $2; exit}')"
  if [[ -n "$primary" && -d "$primary" ]]; then
    (cd "$primary" && pwd -P)
  else
    (cd "$ROOT_DIR" && pwd -P)
  fi
}

is_registered_linked_worktree() {
  local candidate="$1"
  local primary resolved wt_path wt_resolved
  [[ -d "$candidate" ]] || return 1
  primary="$(primary_root)"
  resolved="$(cd "$candidate" && pwd -P)"
  [[ "$resolved" != "$primary" ]] || return 1

  while IFS= read -r wt_path; do
    [[ -n "$wt_path" && -d "$wt_path" ]] || continue
    wt_resolved="$(cd "$wt_path" && pwd -P)"
    if [[ "$wt_resolved" == "$resolved" ]]; then
      return 0
    fi
  done < <(git -C "$primary" worktree list --porcelain 2>/dev/null | awk '/^worktree /{print $2}')

  return 1
}

worktree_path_from_name() {
  local name="$1"
  local primary wt_path wt_resolved
  primary="$(primary_root)"

  while IFS= read -r wt_path; do
    [[ -n "$wt_path" ]] || continue
    if [[ -d "$wt_path" ]]; then
      wt_resolved="$(cd "$wt_path" && pwd -P)"
      [[ "$wt_resolved" == "$primary" ]] && continue
    elif [[ "$wt_path" == "$primary" ]]; then
      continue
    fi
    if [[ "$(basename "$wt_path")" == "$name" ]]; then
      echo "$wt_path"
      return
    fi
  done < <(git -C "$primary" worktree list --porcelain 2>/dev/null | awk '/^worktree /{print $2}')

  echo "$primary/.worktrees/$name"
}

resolve_worktree_target() {
  local arg="${1:-}"
  local primary current_top
  primary="$(primary_root)"
  RESOLVED_WORKTREE_PATH=""
  RESOLVED_WORKTREE_NAME=""

  if [[ -z "$arg" ]]; then
    current_top="$(git -C "$PWD" rev-parse --show-toplevel 2>/dev/null || true)"
    if [[ -n "$current_top" ]] && is_registered_linked_worktree "$current_top"; then
      RESOLVED_WORKTREE_PATH="$(cd "$current_top" && pwd -P)"
      RESOLVED_WORKTREE_NAME="$(basename "$RESOLVED_WORKTREE_PATH")"
      return 0
    fi
    log_error "Worktree name or path required (or run from inside a linked worktree)."
    return 1
  fi

  if [[ "$arg" == */* || "$arg" == "." || "$arg" == ".." ]]; then
    if [[ ! -d "$arg" ]]; then
      log_error "Worktree path not found: $arg"
      return 1
    fi
    if ! is_registered_linked_worktree "$arg"; then
      log_error "Refusing path that is not a registered linked worktree of this repo: $arg"
      return 1
    fi
    RESOLVED_WORKTREE_PATH="$(cd "$arg" && pwd -P)"
    RESOLVED_WORKTREE_NAME="$(basename "$RESOLVED_WORKTREE_PATH")"
    return 0
  fi

  if ! validate_name "$arg" "worktree name"; then
    return 1
  fi

  RESOLVED_WORKTREE_NAME="$arg"
  RESOLVED_WORKTREE_PATH="$(worktree_path_from_name "$arg")"
}

resolve_worktree_schema() {
  local wt_path="$1"
  local wt_name="$2"
  local env_schema=""
  if [[ -f "$wt_path/.env" ]]; then
    env_schema="$(grep -E '^DATABASE_SCHEMA=' "$wt_path/.env" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d "\"'\r " || true)"
  fi
  if [[ -n "$env_schema" ]]; then
    echo "$env_schema"
  else
    generate_schema_name "$wt_name"
  fi
}

read_env_key() {
  local env_file="$1"
  local key="$2"
  [[ -f "$env_file" ]] || return 1
  local raw
  raw="$(grep -E "^${key}=" "$env_file" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d "\"'
 " || true)"
  [[ -n "$raw" ]] || return 1
  printf '%s\n' "$raw"
}

resolve_worktree_db_url() {
  local wt_path="${1:-}"
  local candidate=""
  local port=""
  local primary=""

  if [[ -n "${DATABASE_URL:-}" ]]; then
    candidate="${DATABASE_URL%%\?*}"
  elif [[ -n "$wt_path" ]] && candidate="$(read_env_key "$wt_path/.env" "DATABASE_URL")"; then
    candidate="${candidate%%\?*}"
  elif [[ -n "$wt_path" ]] && port="$(read_env_key "$wt_path/.env" "POSTGRES_PORT")" && [[ "$port" =~ ^[0-9]+$ ]]; then
    candidate="postgresql://postgres:postgres@localhost:${port}/tx_agent_kit"
  else
    primary="$(primary_root)"
    if candidate="$(read_env_key "$primary/.env" "DATABASE_URL")"; then
      candidate="${candidate%%\?*}"
    elif port="$(read_env_key "$primary/.env" "POSTGRES_PORT")" && [[ "$port" =~ ^[0-9]+$ ]]; then
      candidate="postgresql://postgres:postgres@localhost:${port}/tx_agent_kit"
    else
      candidate="$DB_URL"
    fi
  fi

  if ! require_local_postgres_url "$candidate"; then
    return 1
  fi
  printf '%s\n' "$candidate"
}

schema_exists() {
  local schema="$1"
  local db_url="${2:-$DB_URL}"
  local escaped_schema query output
  escaped_schema="${schema//\'/\'\'}"
  query="SELECT 1 FROM information_schema.schemata WHERE schema_name = '${escaped_schema}'"

  if ! output=$(PGCONNECT_TIMEOUT="$PSQL_CONNECT_TIMEOUT" psql "$db_url" -X -A -t -c "$query" 2>/dev/null); then
    return 2
  fi

  if echo "$output" | grep -q 1; then
    return 0
  fi

  return 1
}

collect_active_worktree_names() {
  git -C "$ROOT_DIR" worktree list --porcelain 2>/dev/null \
    | awk '/^worktree /{print $2}' \
    | while IFS= read -r worktree_path; do
      basename "$worktree_path"
    done
}

create_worktree() {
  local branch_name="${1:-}"
  local base_branch="${2:-}"
  if ! validate_name "$branch_name" "branch name"; then
    exit 1
  fi

  if [[ -n "$base_branch" ]]; then
    "$SCRIPT_DIR/create.sh" "$branch_name" "$base_branch"
  else
    "$SCRIPT_DIR/create.sh" "$branch_name"
  fi
}

list_worktrees() {
  local primary
  primary="$(primary_root)"
  cd "$primary"
  local active_worktree_names=()
  local _wt_name
  while IFS= read -r _wt_name; do
    [[ -n "$_wt_name" ]] && active_worktree_names+=("$_wt_name")
  done < <(collect_active_worktree_names)

  log_info "Active worktrees:"
  git worktree list | while IFS= read -r line; do
    local path branch name schema

    path=$(echo "$line" | awk '{print $1}')
    branch=$(echo "$line" | awk '{print $3}' | tr -d '[]')

    local resolved_path="$path"
    if [[ -d "$path" ]]; then
      resolved_path="$(cd "$path" && pwd -P)"
    fi
    if [[ "$resolved_path" == "$primary" ]]; then
      continue
    fi

    name=$(basename "$path")
    schema=$(resolve_worktree_schema "$path" "$name")
    local db_url
    db_url="$(resolve_worktree_db_url "$path" 2>/dev/null || echo "$DB_URL")"

    printf '\n%s%s%s\n' "$GREEN" "$name" "$NC"
    printf '  Path: %s\n' "$path"
    printf '  Branch: %s\n' "$branch"
    printf '  Schema: %s\n' "$schema"

    if schema_exists "$schema" "$db_url"; then
      printf '  Schema status: %sready%s\n' "$GREEN" "$NC"
    else
      case $? in
        1)
          printf '  Schema status: %smissing%s\n' "$YELLOW" "$NC"
          ;;
        2)
          printf '  Schema status: %sdb unreachable%s\n' "$RED" "$NC"
          ;;
      esac
    fi

    get_port_summary "$name" ${active_worktree_names[@]+"${active_worktree_names[@]}"} | while IFS= read -r summary; do
      printf '  %s\n' "$summary"
    done
  done
}

setup_worktree() {
  if ! resolve_worktree_target "${1:-}"; then
    exit 1
  fi

  "$SCRIPT_DIR/setup.sh" "$RESOLVED_WORKTREE_PATH"
}

verify_worktree() {
  if ! resolve_worktree_target "${1:-}"; then
    exit 1
  fi

  local path="$RESOLVED_WORKTREE_PATH"
  local name="$RESOLVED_WORKTREE_NAME"
  local schema env_file db_url
  schema="$(resolve_worktree_schema "$path" "$name")"
  env_file="$path/.env"

  if [[ ! -d "$path" ]]; then
    log_error "Worktree path missing: $path"
    exit 1
  fi

  log_success "Worktree path exists: $path"

  if [[ -f "$env_file" ]]; then
    log_success "Env file exists: $env_file"
  else
    log_warn "Env file missing: $env_file"
  fi

  if ! db_url="$(resolve_worktree_db_url "$path")"; then
    exit 1
  fi

  if schema_exists "$schema" "$db_url"; then
    log_success "Schema exists: $schema"
  else
    case $? in
      1)
        log_warn "Schema missing: $schema"
        ;;
      2)
        log_error "Database unreachable for schema verification. Check DATABASE_URL and local postgres."
        exit 1
        ;;
    esac
  fi
}

teardown_worktree() {
  if ! resolve_worktree_target "${1:-}"; then
    exit 1
  fi

  local path="$RESOLVED_WORKTREE_PATH"
  local name="$RESOLVED_WORKTREE_NAME"
  local schema quoted_schema db_url
  schema="$(resolve_worktree_schema "$path" "$name")"
  if ! db_url="$(resolve_worktree_db_url "$path")"; then
    exit 1
  fi

  if [[ -d "$path" ]]; then
    reap_worktree_processes "$path"
  fi

  quoted_schema=$(quote_identifier "$schema")
  if ! psql "$db_url" -c "DROP SCHEMA IF EXISTS $quoted_schema CASCADE;" >/dev/null 2>&1; then
    log_warn "Failed to drop schema '$schema' (database may be unreachable)."
  fi

  log_success "Tore down dev servers and schema '$schema' for worktree '$name'."
}

remove_worktree() {
  local target="${1:-}"
  local confirmation="${2:-}"

  if [[ -z "$target" ]]; then
    log_error "Worktree name or path required for remove."
    exit 1
  fi

  if ! resolve_worktree_target "$target"; then
    exit 1
  fi

  local path="$RESOLVED_WORKTREE_PATH"
  local name="$RESOLVED_WORKTREE_NAME"
  local schema primary db_url
  primary="$(primary_root)"
  schema="$(resolve_worktree_schema "$path" "$name")"
  if ! db_url="$(resolve_worktree_db_url "$path")"; then
    exit 1
  fi

  if [[ ! -d "$path" ]]; then
    log_error "Worktree not found: $path"
    exit 1
  fi

  if [[ "$confirmation" != "--yes" ]]; then
    log_warn "This will remove worktree '$name' ($path) and drop schema '$schema'."
    read -r -p "Continue? [y/N] " answer
    if [[ ! "$answer" =~ ^[Yy]$ ]]; then
      log_info "Cancelled"
      exit 0
    fi
  fi

  cd "$primary"
  reap_worktree_processes "$path"
  git worktree remove "$path" --force || true
  rm -rf "$path"

  local quoted_schema
  quoted_schema=$(quote_identifier "$schema")
  if ! psql "$db_url" -c "DROP SCHEMA IF EXISTS $quoted_schema CASCADE;" >/dev/null 2>&1; then
    log_warn "Failed to drop schema '$schema' (database may be unreachable)."
  fi

  log_success "Removed worktree '$name' and schema '$schema'."
}

main() {
  local command="${1:-help}"
  shift || true

  case "$command" in
    create)
      create_worktree "$@"
      ;;
    list)
      list_worktrees
      ;;
    setup)
      setup_worktree "$@"
      ;;
    verify)
      verify_worktree "$@"
      ;;
    teardown)
      teardown_worktree "$@"
      ;;
    remove)
      remove_worktree "$@"
      ;;
    help|--help|-h)
      show_help
      ;;
    *)
      log_error "Unknown command: $command"
      show_help
      exit 1
      ;;
  esac
}

main "$@"
