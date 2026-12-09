# Bash load-testing automation script
# Its job is to automatically:
# 1. Set up an isolated testing environment.
# 2. Start PostgreSQL and Redis.
# 3. Create a fresh test database.
# 4. Run database migrations.
# 5. Build and start your application.
# 6. Start a background click worker (if Redis is enabled).
# 7. Seed test users and links.
# 8. Run k6 load tests.
# 9. Measure how quickly the click queue drains.
# 10. Verify that click counts are correctly persisted in PostgreSQL.



#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

# mixed    = realistic workload (default)
# redirect = hot-redirect ceiling, no think time, one hot code
PROFILE="${1:-mixed}"
case "$PROFILE" in
    mixed) SCRIPT="load-test/mixed.js" ;;
    redirect) SCRIPT="load-test/redirect.js" ;;
    capacity) SCRIPT="load-test/capacity.js" ;;
    *)
        echo "usage: $0 [mixed|redirect|capacity]" >&2
        exit 1
        ;;
esac

# Isolated from dev: separate database, Redis index 2, no real email delivery.
export DB_NAME=url_shortener_loadtest
export EMAIL_PROVIDER=console
export PORT=3100
export BASE_URL=http://localhost:3100

# NO_REDIS=1 runs the same workload with Redis unavailable, so the app falls
# back to Postgres. This is the "before Redis" comparison.
if [ "${NO_REDIS:-0}" = "1" ]; then
    export REDIS_URL=redis://127.0.0.1:6399/2
    echo "==> Redis disabled (NO_REDIS=1): app will fall back to Postgres"
else
    export REDIS_URL=redis://localhost:6379/2
fi

echo "==> Starting containers"
docker compose up -d postgres redis >/dev/null

echo "==> Recreating loadtest database"
docker compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --if-exists url_shortener_loadtest'
docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" url_shortener_loadtest'
if [ "${NO_REDIS:-0}" != "1" ]; then
    docker compose exec -T redis redis-cli -n 2 FLUSHDB >/dev/null
fi

echo "==> Running migrations"
npm run migrate >/dev/null

echo "==> Building and starting server on :3100"
npm run build >/dev/null
node dist/server.js > /tmp/url-shortener-loadtest.log 2>&1 &
SERVER_PID=$!
WORKER_PID=""

cleanup() {
    kill "$SERVER_PID" 2>/dev/null || true
    if [ -n "$WORKER_PID" ]; then
        kill "$WORKER_PID" 2>/dev/null || true
    fi
}
trap cleanup EXIT

# With NO_REDIS=1 the app falls back to synchronous writes, so there is no
# queue for a worker to read.
if [ "${NO_REDIS:-0}" != "1" ]; then
    echo "==> Starting click worker"
    node dist/workers/clickWorker.js > /tmp/url-shortener-click-worker.log 2>&1 &
    WORKER_PID=$!

    sleep 1
    if ! kill -0 "$WORKER_PID" 2>/dev/null; then
        echo "Click worker failed to start:" >&2
        cat /tmp/url-shortener-click-worker.log >&2
        exit 1
    fi
fi

for _ in $(seq 1 40); do
    if curl -s -o /dev/null --max-time 1 "$BASE_URL/"; then
        break
    fi
    sleep 0.5
done

echo "==> Seeding auth data"
npx tsx load-test/seed.ts

set -a
. load-test/.env.seed
set +a

echo "==> Running k6 ($PROFILE)"
if [ "$PROFILE" = "capacity" ]; then
    # Steady stages, so each summary is one concurrency level rather than a ramp.
    for VUS in ${CAPACITY_VUS:-100 200 300}; do
        echo "==> Steady state: ${VUS} VUs for ${STAGE_DURATION:-40s}"
        k6 run \
            -e BASE_URL="$BASE_URL" \
            -e VUS="$VUS" \
            -e DURATION="${STAGE_DURATION:-40s}" \
            "$SCRIPT"
    done
else
    k6 run \
        -e BASE_URL="$BASE_URL" \
        -e ACCESS_TOKEN="$ACCESS_TOKEN" \
        -e LINK_ID="$LINK_ID" \
        "$SCRIPT"
fi

if [ "${NO_REDIS:-0}" != "1" ]; then
    # Clicks waiting in the Redis list.
    queue_len() {
        docker compose exec -T redis redis-cli -n 2 LLEN "clicks:queue" 2>/dev/null || echo 0
    }

    LEFT_AFTER_K6=$(queue_len)
    echo "==> Queue after k6: ${LEFT_AFTER_K6} waiting"

    DRAIN_TIMEOUT_SECONDS="${DRAIN_TIMEOUT_SECONDS:-120}"
    echo "==> Draining the queue (up to ${DRAIN_TIMEOUT_SECONDS}s)"
    DRAIN_STARTED=$SECONDS
    for _ in $(seq 1 "$DRAIN_TIMEOUT_SECONDS"); do
        if [ "$(queue_len)" = "0" ]; then
            break
        fi
        sleep 1
    done
    DRAIN_SECONDS=$((SECONDS - DRAIN_STARTED))
    LEFT_AFTER=$(queue_len)
    echo "==> Queue after ${DRAIN_SECONDS}s: ${LEFT_AFTER} waiting"

    # LLEN reaches 0 as soon as the worker pops the last batch, but the write may
    # still be in flight. Give it a moment so the totals below are not a false
    # mismatch of up to one batch.
    sleep 2

    if [ "${LEFT_AFTER:-1}" = "0" ] && [ "${LEFT_AFTER_K6:-0}" -gt 0 ]; then
        RATE=$((LEFT_AFTER_K6 / (DRAIN_SECONDS > 0 ? DRAIN_SECONDS : 1)))
        echo "==> Drained ${LEFT_AFTER_K6} clicks in ${DRAIN_SECONDS}s (~${RATE} clicks/s)"
    fi

    echo "==> Click totals (rows in clicks / sum of links.click_count)"
    docker compose exec -T postgres sh -c \
        'psql -U "$POSTGRES_USER" -d url_shortener_loadtest -t -A -c \
         "SELECT (SELECT COUNT(*) FROM clicks), (SELECT COALESCE(SUM(click_count), 0) FROM links);"'
fi
