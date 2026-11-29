#!/usr/bin/env bash
#
# create-migration.sh — Create / apply a Prisma migration in dev.
#
# Wrapper around `pnpm --filter @ice-nine/database migrate:dev`.
# Assumes DATABASE_URL (and optionally DIRECT_URL) is already in the
# environment — typically loaded via `source scripts/cf-env.sh` or from
# `.env.local`. We deliberately do NOT read .env files here.
#
# Usage:
#   ./scripts/create-migration.sh                  # interactive prompt
#   ./scripts/create-migration.sh add_users_table  # named migration

set -euo pipefail

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "create-migration: DATABASE_URL is not set." >&2
  echo "  source ./scripts/cf-env.sh   # or export it before running" >&2
  exit 1
fi

name="${1:-}"
if [[ -n "${name}" ]]; then
  exec pnpm --filter @ice-nine/database migrate:dev --name "${name}"
else
  exec pnpm --filter @ice-nine/database migrate:dev
fi
