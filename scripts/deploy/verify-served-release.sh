#!/usr/bin/env bash
# Poll https://<host>/health (or an explicit http(s) base URL) with bounded
# retries and assert that the deployed API server reports status="ok" and commit
# matching the expected commit SHA.
#
# Matches apps/api GET /health JSON contract:
#   { "status": "ok", "commit": "<sha>", "provider": "postgres", "runtime": "node" }
#
# Usage:
#   verify-served-release.sh <host-or-base-url> <expected-commit>
#
# Environment overrides:
#   VERIFY_SERVED_ATTEMPTS         default 20
#   VERIFY_SERVED_SLEEP_SECONDS    default 5
#   VERIFY_SERVED_TIMEOUT_SECONDS  default 15
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <host-or-base-url> <expected-commit>" >&2
  exit 1
fi

TARGET_HOST="$1"
EXPECTED_RAW="$2"

ATTEMPTS="${VERIFY_SERVED_ATTEMPTS:-20}"
SLEEP_SECONDS="${VERIFY_SERVED_SLEEP_SECONDS:-5}"
TIMEOUT_SECONDS="${VERIFY_SERVED_TIMEOUT_SECONDS:-15}"

if [[ ! "$ATTEMPTS" =~ ^[1-9][0-9]*$ ]]; then
  echo "verify-served-release: VERIFY_SERVED_ATTEMPTS must be a positive integer (got '$ATTEMPTS')" >&2
  exit 1
fi

if [[ ! "$SLEEP_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "verify-served-release: VERIFY_SERVED_SLEEP_SECONDS must be a non-negative integer (got '$SLEEP_SECONDS')" >&2
  exit 1
fi

EXPECTED_COMMIT="$(printf '%s' "$EXPECTED_RAW" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$EXPECTED_COMMIT" =~ ^[0-9a-f]{7,40}$ ]]; then
  echo "verify-served-release: expected commit must be a 7-40 char hex SHA (got '$EXPECTED_RAW')" >&2
  exit 1
fi

if [[ "$TARGET_HOST" =~ ^https?:// ]]; then
  BASE_URL="${TARGET_HOST%/}"
else
  BASE_URL="https://${TARGET_HOST%/}"
fi

if [[ "$BASE_URL" == */health ]]; then
  HEALTH_URL="$BASE_URL"
else
  HEALTH_URL="${BASE_URL}/health"
fi

echo "Verifying served release at ${HEALTH_URL}"
echo "Expecting commit: ${EXPECTED_COMMIT}"

last_commit=""
last_status=""
last_provider=""

for ((attempt = 1; attempt <= ATTEMPTS; attempt++)); do
  response="$(curl -fsS --max-time "$TIMEOUT_SECONDS" "$HEALTH_URL" 2>/dev/null || true)"
  if [[ -n "$response" ]]; then
    parsed_status=""
    parsed_commit=""
    parsed_provider=""
    {
      IFS= read -r parsed_status || true
      IFS= read -r parsed_commit || true
      IFS= read -r parsed_provider || true
    } < <(printf '%s' "$response" | node -e '
      let raw = "";
      process.stdin.on("data", (chunk) => { raw += chunk; });
      process.stdin.on("end", () => {
        try {
          const body = JSON.parse(raw);
          const clean = (value) =>
            typeof value === "string" ? value.replace(/[\r\n]/g, "") : "";
          const status = clean(body.status);
          const commit = clean(body.commit).toLowerCase();
          const provider = clean(body.provider);
          process.stdout.write(`${status}\n${commit}\n${provider}\n`);
        } catch {
          process.stdout.write("\n\n\n");
        }
      });
    ' 2>/dev/null || printf '\n\n\n')
    last_status="$parsed_status"
    last_commit="$parsed_commit"
    last_provider="$parsed_provider"

    if [[ "$parsed_status" == "ok" && "$parsed_commit" =~ ^[0-9a-f]{7,40}$ ]]; then
      if [[ "$parsed_commit" == "$EXPECTED_COMMIT" || "$EXPECTED_COMMIT" == "$parsed_commit"* || "$parsed_commit" == "$EXPECTED_COMMIT"* ]]; then
        echo "Served release confirmed: ${HEALTH_URL} is running commit ${parsed_commit} (status=${parsed_status}, provider=${parsed_provider:-unknown})."
        exit 0
      fi
    fi
  fi

  if [[ "$attempt" -lt "$ATTEMPTS" ]]; then
    echo "  attempt ${attempt}/${ATTEMPTS}: status=${last_status:-<unavailable>} commit=${last_commit:-<unavailable>}, retrying in ${SLEEP_SECONDS}s..."
    sleep "$SLEEP_SECONDS"
  fi
done

echo >&2
echo "SERVED RELEASE VERIFICATION FAILED." >&2
echo "  health url:      ${HEALTH_URL}" >&2
echo "  expected commit: ${EXPECTED_COMMIT}" >&2
echo "  served commit:   ${last_commit:-<unavailable>}" >&2
echo "  served status:   ${last_status:-<unavailable>}" >&2
echo "  served provider: ${last_provider:-<unavailable>}" >&2
exit 1
