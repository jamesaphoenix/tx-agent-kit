#!/usr/bin/env bash
# Configure the pnpm content-addressed store for Linux and macOS corepack
# compatibility, print the active store path, and install dependencies from the
# frozen lockfile preferring the cached store.
set -euo pipefail

store_dir="${PNPM_STORE_DIR:-${pnpm_config_store_dir:-${npm_config_store_dir:-${XDG_CACHE_HOME:-$HOME/.cache}/tx-agent-kit-ci/pnpm-store}}}"
case "$store_dir" in
  "~") store_dir="$HOME" ;;
  "~/"*) store_dir="${HOME}${store_dir#\~}" ;;
esac
mkdir -p "$store_dir"

# Debian/Linux corepack shims honour npm_config_store_dir while macOS corepack
# shims honour pnpm_config_store_dir. Export all three for consistent cache reuse.
export PNPM_STORE_DIR="$store_dir"
export npm_config_store_dir="$store_dir"
export pnpm_config_store_dir="$store_dir"

if [[ -n "${GITHUB_ENV:-}" ]]; then
  {
    echo "PNPM_STORE_DIR=$PNPM_STORE_DIR"
    echo "npm_config_store_dir=$npm_config_store_dir"
    echo "pnpm_config_store_dir=$pnpm_config_store_dir"
  } >> "$GITHUB_ENV"
fi

echo "pnpm store path: $(pnpm store path)"

if [[ "${1:-}" == "--no-install" ]]; then
  exit 0
fi

pnpm install --frozen-lockfile --prefer-offline
