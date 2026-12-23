#!/usr/bin/env bash
# Runs a built image as a deployment does, with an empty Postgres beside it: migrate, start
# the API and the worker, open the site, sign up, then stop both and expect a clean exit.
# Usage: scripts/deploy/ci/check-image.sh <image>
set -euo pipefail

image="${1:?Usage: check-image.sh <image>}"
name="image-check-$$"
app_url="http://app.test"

clean_up() {
  local status=$?
  if [[ $status -ne 0 ]]; then
    for part in db api worker; do
      echo "--- last lines of $part" >&2
      docker logs --tail 30 "$name-$part" >&2 || true
    done
  fi
  docker rm --force --volumes "$name-db" "$name-api" "$name-worker" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
}
trap clean_up EXIT

fail() {
  echo "Image check failed: $1" >&2
  exit 1
}

# Tries a command for 30 seconds: wait_for <what it proves> <command …>
wait_for() {
  local what="$1"
  shift
  for _ in $(seq 60); do
    if "$@" >/dev/null 2>&1; then
      echo "ok: $what"
      return
    fi
    sleep 0.5
  done
  fail "$what: not within 30 seconds"
}

in_database() {
  docker exec "$name-db" "$@"
}

worker_has_started() {
  [[ "$(docker logs "$name-worker" 2>&1)" == *"The worker process has started"* ]]
}

docker network create "$name" >/dev/null
docker run --detach --name "$name-db" --network "$name" --env POSTGRES_PASSWORD=check postgres:17-alpine >/dev/null
wait_for "Postgres accepts connections" in_database pg_isready --username postgres --host 127.0.0.1

settings=(
  --env ENVIRONMENT=staging
  --env APP_URL="$app_url"
  --env AUTH_SECRET=only-for-this-check-only-for-this-check
  --env DEFAULT_SHARD=shard-0
  --env TEMPORAL_ENABLED=false
  --env LIFECYCLE_EMAILS=off
)
for database in CONTROL_DB SHARD_0 SHARD_1; do
  in_database createdb --username postgres "$database"
  settings+=(--env "POSTGRES_${database}_URL=postgres://postgres:check@$name-db:5432/$database")
done

docker run --rm --network "$name" "${settings[@]}" "$image" ./node_modules/.bin/tsx scripts/migrate.ts staging
echo "ok: the migrations run"

docker run --detach --name "$name-api" --network "$name" --publish 127.0.0.1::4000 "${settings[@]}" "$image" >/dev/null
docker run --detach --name "$name-worker" --network "$name" "${settings[@]}" "$image" node --import tsx apps/worker/src/index.ts >/dev/null
api="http://$(docker port "$name-api" 4000/tcp)"

wait_for "the API is healthy" curl --fail --silent "$api/health"
wait_for "the worker has started" worker_has_started

site="$(curl --fail --silent --show-error "$api/")" || fail "the site does not open"
[[ "$site" == *"<title>"* ]] || fail "the site has no page"
echo "ok: the site opens"

curl --fail --silent --show-error --output /dev/null \
  --header "content-type: application/json" --header "origin: $app_url" \
  --data '{"name":"Check","email":"check@example.test","password":"only-for-this-check"}' \
  "$api/api/auth/sign-up/email" || fail "sign-up does not work"
echo "ok: sign-up works"

docker stop -t 70 "$name-api" "$name-worker" >/dev/null
for part in api worker; do
  code="$(docker inspect --format '{{.State.ExitCode}}' "$name-$part")"
  [[ "$code" == 0 ]] || fail "$part stopped with exit code $code"
done
echo "ok: both stop cleanly"
