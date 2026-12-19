#!/usr/bin/env bash
# Guard CI and local test runs against disk exhaustion:
#   1. Prune stale Vitest /tmp/<21-char nanoid>/client directories
#      older than RUNNER_DISK_GUARD_STALE_MINUTES (default 60).
#   2. Fail fast if free disk space on RUNNER_DISK_GUARD_CHECK_PATH drops below
#      RUNNER_DISK_GUARD_MIN_FREE_MB (default 2048 MB).
set -euo pipefail

TMP_ROOT="${RUNNER_DISK_GUARD_TMP_DIR:-/tmp}"
STALE_MINUTES="${RUNNER_DISK_GUARD_STALE_MINUTES:-60}"
MIN_FREE_MB="${RUNNER_DISK_GUARD_MIN_FREE_MB:-2048}"
CHECK_PATH="${RUNNER_DISK_GUARD_CHECK_PATH:-$PWD}"
DRY_RUN="${RUNNER_DISK_GUARD_DRY_RUN:-0}"

if [[ ! "$STALE_MINUTES" =~ ^[0-9]+$ ]]; then
  echo "runner-disk-guard: RUNNER_DISK_GUARD_STALE_MINUTES must be a non-negative integer (got '$STALE_MINUTES')" >&2
  exit 1
fi

if [[ ! "$MIN_FREE_MB" =~ ^[0-9]+$ ]]; then
  echo "runner-disk-guard: RUNNER_DISK_GUARD_MIN_FREE_MB must be a non-negative integer (got '$MIN_FREE_MB')" >&2
  exit 1
fi

pruned=0
if [[ -d "$TMP_ROOT" ]]; then
  # Iterate safely even when no entries match.
  shopt -s nullglob
  for entry in "$TMP_ROOT"/*; do
    [[ ! -L "$entry" && -d "$entry" ]] || continue
    base="$(basename "$entry")"
    # Vitest temporary dirs use 21-character nanoid names containing a `client` subdirectory.
    if [[ "$base" =~ ^[A-Za-z0-9_-]{21}$ && ! -L "$entry/client" && -d "$entry/client" ]]; then
      if [[ "$STALE_MINUTES" -eq 0 ]] || [[ -n "$(find "$entry/client" -maxdepth 0 -mmin "+$STALE_MINUTES" 2>/dev/null || true)" ]]; then
        pruned=$((pruned + 1))
        if [[ "$DRY_RUN" == "1" ]]; then
          echo "runner-disk-guard: [dry-run] would prune $entry"
        else
          echo "runner-disk-guard: pruning stale Vitest temp dir $entry"
          rm -rf "$entry"
        fi
      fi
    fi
  done
  shopt -u nullglob
fi

echo "runner-disk-guard: pruned ${pruned} stale Vitest temp director$([[ "$pruned" -eq 1 ]] && echo 'y' || echo 'ies') under ${TMP_ROOT}"

# POSIX -Pk reports 1024-byte blocks consistently on both Linux and macOS.
avail_kb="$(df -Pk "$CHECK_PATH" | awk 'NR==2 { print $4 }')"
if [[ ! "$avail_kb" =~ ^[0-9]+$ ]]; then
  echo "runner-disk-guard: failed to determine available disk space for $CHECK_PATH" >&2
  exit 1
fi

avail_mb=$((avail_kb / 1024))
echo "runner-disk-guard: free disk space at ${CHECK_PATH} is ${avail_mb} MB (minimum ${MIN_FREE_MB} MB)"

if (( avail_mb < MIN_FREE_MB )); then
  echo "runner-disk-guard: FAILED - free disk space (${avail_mb} MB) is below required minimum (${MIN_FREE_MB} MB)." >&2
  exit 1
fi
