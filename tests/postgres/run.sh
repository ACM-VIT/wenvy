#!/usr/bin/env bash
set -euo pipefail
root=$(mktemp -d /tmp/wenvy-pg.XXXXXXXX)
trap 'pg_ctl -D "$root/db" -m immediate -w stop >/dev/null 2>&1 || true; rm -rf "$root"' EXIT
initdb -D "$root/db" -U wenvy -A trust --no-locale -E UTF8 >/dev/null
# Socket only, inside a private temporary directory. Never use a configured development DB.
pg_ctl -D "$root/db" -l "$root/postgres.log" -o "-k $root -h ''" -w start
export WENVY_TEST_CLUSTER="postgresql://wenvy@localhost/postgres?host=$root"
pnpm exec vitest run tests/postgres
