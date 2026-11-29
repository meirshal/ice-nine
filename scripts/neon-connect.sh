#!/usr/bin/env bash
#
# neon-connect.sh — Print a psql connect command for a given Neon environment.
#
# Reads NEON_DATABASE_URL_<ENV> (env name uppercased) from the environment.
# Source scripts/cf-env.sh first if you keep those URLs in .env.local.
#
# Usage:
#   ./scripts/neon-connect.sh dev
#   ./scripts/neon-connect.sh staging
#   ./scripts/neon-connect.sh prod
#   ./scripts/neon-connect.sh preview-pr-123
#
# Security: we never print the URL itself. We print the `psql "$VAR"` command
# the user can copy-paste; psql expands the variable in their own shell.

set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <env>" >&2
  echo "  env: dev | staging | prod | preview-pr-<N>" >&2
  exit 2
fi

env_name="$1"
# Uppercase + replace non-alnum with underscore.
upper=$(echo "${env_name}" | tr '[:lower:]-' '[:upper:]_')
var="NEON_DATABASE_URL_${upper}"

if [[ -z "${!var:-}" ]]; then
  echo "neon-connect: ${var} is not set in the environment." >&2
  echo "  source ./scripts/cf-env.sh   # if it lives in .env.local" >&2
  exit 1
fi

# Print the command — NOT the URL value — so the user can run it safely.
echo "# To connect, run:"
echo "psql \"\$${var}\""
