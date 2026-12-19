#!/usr/bin/env sh
# Bootstrap a fresh git worktree (e.g. created by T3 Code) before node_modules exists.
set -eu
SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
APP_ROOT="$(CDPATH='' cd -- "$SCRIPT_DIR/../.." && pwd)"
cd "$APP_ROOT"
pnpm install --frozen-lockfile
# Avoid macOS FSEvents EMFILE during local worktree bootstrap.
export CHOKIDAR_USEPOLLING="${CHOKIDAR_USEPOLLING:-1}"
exec pnpm worktree setup
