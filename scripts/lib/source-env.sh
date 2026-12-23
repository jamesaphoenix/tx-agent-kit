#!/usr/bin/env bash
# Source a .env file into the current shell with `set -a` semantics, resolving
# 1Password `op://` references through a content-hashed 8h TTL local cache and
# automatic macOS Keychain token fallback.
#
# Cache settings:
#   TX_SOURCE_ENV_CACHE_DIR          default ${XDG_CACHE_HOME:-$HOME/.cache}/txak-node-env
#   TX_SOURCE_ENV_CACHE_TTL_SECONDS  default 28800 (8h); 0 disables caching
#   TX_SOURCE_ENV_NO_CACHE=1         bypass cache and resolve fresh
#   SOURCE_ENV_ALLOW_LITERAL_OP=1    source literal op:// strings without calling op
#
# Security guarantees:
#   - Cache directory is mode 700; cached files are mode 600.
#   - Cache writes use mktemp + chmod 600 + atomic mv inside the cache dir.
#   - Never `source`s or `eval`s raw env/op-inject output; parses KEY=VALUE safely.
#   - Cache digest includes OP_VAULT, so another vault never gets this one's values.
#   - `op` executes with an isolated HOME directory so macOS TCC prompts never wedge headless runs.
#   - Never mutates sourcing caller shell options (no top-level `set -euo pipefail`, no EXIT trap).

ensure_op_service_account_token() {
  if [[ -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]]; then
    return 0
  fi

  local keychain_service="${TX_OP_KEYCHAIN_SERVICE:-op_service_account_token_cli_automation}"
  if command -v security >/dev/null 2>&1; then
    local token=""
    token="$(security find-generic-password -s "$keychain_service" -w 2>/dev/null || true)"
    if [[ -n "$token" ]]; then
      export OP_SERVICE_ACCOUNT_TOKEN="$token"
    fi
  fi
}

__source_env_cache_file() {
  local env_file="$1"
  local ttl="${TX_SOURCE_ENV_CACHE_TTL_SECONDS:-28800}"

  if [[ "${TX_SOURCE_ENV_NO_CACHE:-0}" == "1" || ! "$ttl" =~ ^[0-9]+$ || "$ttl" -eq 0 ]]; then
    return 0
  fi

  local dir="${TX_SOURCE_ENV_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/txak-node-env}"
  (umask 077 && mkdir -p "$dir") >/dev/null 2>&1 || return 0
  chmod 700 "$dir" >/dev/null 2>&1 || return 0

  local hash_cmd=""
  if command -v shasum >/dev/null 2>&1; then
    hash_cmd="shasum -a 256"
  elif command -v sha256sum >/dev/null 2>&1; then
    hash_cmd="sha256sum"
  else
    return 0
  fi

  local digest=""
  digest="$({ printf '%s\n' "${OP_VAULT:-}"; cat "$env_file"; } | $hash_cmd 2>/dev/null | cut -c1-64)" || true
  [[ -n "$digest" ]] || return 0

  local file="${dir}/${digest}.env"
  if [[ -f "$file" ]]; then
    local mtime now
    mtime="$(stat -f %m "$file" 2>/dev/null || stat -c %Y "$file" 2>/dev/null || echo 0)"
    now="$(date +%s)"
    if (( now - mtime >= ttl )); then
      rm -f "$file" >/dev/null 2>&1 || true
    fi
  fi

  printf '%s\n' "$file"
}

__load_env_file_safely() {
  local target_file="$1"
  local line=""
  local trimmed=""
  local key=""
  local val=""

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    trimmed="${line#"${line%%[![:space:]]*}"}"
    if [[ -z "$trimmed" || "$trimmed" == \#* ]]; then
      continue
    fi
    if [[ "$trimmed" =~ ^export[[:space:]]+(.+)$ ]]; then
      trimmed="${BASH_REMATCH[1]}"
      trimmed="${trimmed#"${trimmed%%[![:space:]]*}"}"
    fi
    if [[ "$trimmed" != *=* ]]; then
      echo "source-env: invalid line in $target_file (expected KEY=VALUE)." >&2
      return 1
    fi
    key="${trimmed%%=*}"
    val="${trimmed#*=}"
    if [[ ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      echo "source-env: invalid variable name in $target_file." >&2
      return 1
    fi
    if [[ "$val" == \"* ]]; then
      if [[ "${#val}" -lt 2 || "$val" != *\" ]]; then
        echo "source-env: unterminated double-quoted value for $key in $target_file." >&2
        return 1
      fi
      val="${val:1:${#val}-2}"
    elif [[ "$val" == \'* ]]; then
      if [[ "${#val}" -lt 2 || "$val" != *\' ]]; then
        echo "source-env: unterminated single-quoted value for $key in $target_file." >&2
        return 1
      fi
      val="${val:1:${#val}-2}"
    fi
    export -- "$key=$val"
  done < "$target_file"
}

source_env() {
  local env_file="${1:-}"

  if [[ -z "$env_file" || ! -f "$env_file" ]]; then
    return 0
  fi

  local op_ref_pattern="^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=.*op://"
  if ! grep -Eq "$op_ref_pattern" "$env_file"; then
    __load_env_file_safely "$env_file"
    return $?
  fi

  if [[ "${SOURCE_ENV_ALLOW_LITERAL_OP:-0}" == "1" ]]; then
    echo "source-env: $env_file contains op:// references; SOURCE_ENV_ALLOW_LITERAL_OP=1 so loading literal values." >&2
    __load_env_file_safely "$env_file"
    return $?
  fi

  local cache_file=""
  cache_file="$(__source_env_cache_file "$env_file")"
  if [[ -n "$cache_file" && -f "$cache_file" ]]; then
    __load_env_file_safely "$cache_file"
    return $?
  fi

  if ! command -v op >/dev/null 2>&1; then
    echo "source-env: $env_file contains op:// references but op is not on PATH." >&2
    echo "source-env: install 1Password CLI or set SOURCE_ENV_ALLOW_LITERAL_OP=1 for an explicit literal fallback." >&2
    return 1
  fi

  ensure_op_service_account_token

  local resolved=""
  resolved="$(umask 077 && mktemp "${TMPDIR:-/tmp}/txak-node-env.XXXXXX")" || {
    echo "source-env: failed to create tempfile for op injection." >&2
    return 1
  }
  chmod 600 "$resolved" >/dev/null 2>&1 || true

  local isolated_home=""
  isolated_home="$(umask 077 && mktemp -d "${TMPDIR:-/tmp}/op-cli-home.XXXXXX")" || {
    rm -f "$resolved" >/dev/null 2>&1 || true
    echo "source-env: failed to create isolated HOME for op CLI." >&2
    return 1
  }
  chmod 700 "$isolated_home" >/dev/null 2>&1 || true

  local op_err=""
  local op_status=0
  # `op inject` looks up a reference in a comment too, and fails when that field does not exist.
  # The quotes let __load_env_file_safely tell a value's own quotes from those of the file.
  op_err="$(sed -E '/^[[:space:]]*#/d; s/=(op:[^[:space:]]+)/="\1"/' "$env_file" |
    HOME="$isolated_home" op inject -o "$resolved" -f 2>&1 >/dev/null)" || op_status=$?
  rm -rf "$isolated_home" >/dev/null 2>&1 || true

  if [[ "$op_status" -ne 0 ]]; then
    echo "source-env: op inject failed for $env_file (${op_err:-no stderr})." >&2
    rm -f "$resolved" >/dev/null 2>&1 || true
    return 1
  fi

  local source_status=0
  __load_env_file_safely "$resolved" || source_status=$?

  if [[ "$source_status" -eq 0 && -n "$cache_file" ]]; then
    local staged=""
    staged="$(umask 077 && mktemp "$(dirname "$cache_file")/.staging.XXXXXX" 2>/dev/null || true)"
    if [[ -n "$staged" ]]; then
      if chmod 600 "$staged" && cat "$resolved" >"$staged" && mv -f "$staged" "$cache_file"; then
        :
      else
        rm -f "$staged" >/dev/null 2>&1 || true
      fi
    fi
  fi

  rm -f "$resolved" >/dev/null 2>&1 || true
  return "$source_status"
}

should_source_env_file() {
  local env_file="${1:-}"
  if [[ -z "$env_file" || ! -f "$env_file" ]]; then
    return 1
  fi
  if [[ "${CI:-}" == "true" && "${TX_SOURCE_ENV_IN_CI:-0}" != "1" ]]; then
    echo "source-env: skipping local .env sourcing in CI (set TX_SOURCE_ENV_IN_CI=1 to opt in)." >&2
    return 1
  fi
  return 0
}

source_env_if_allowed() {
  local env_file="${1:-}"
  if should_source_env_file "$env_file"; then
    source_env "$env_file"
  fi
}

# Allow direct CLI invocation for standalone testing or verification.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  if [[ $# -ge 1 ]]; then
    source_env "$1"
  fi
fi
