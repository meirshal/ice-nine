#!/usr/bin/env bash
#
# with-config.sh — Wrap a command with Cloudflare-native env vars loaded.
#
# Sources scripts/cf-env.sh (which reads .env.local) and then exec's the
# command passed as arguments. This is the rough equivalent of the AWS-era
# with-config.sh, minus the S3/Secrets-Manager indirection — under Cloudflare
# the source of truth for local secrets is .env.local; for deployed Workers
# it is `wrangler secret put` / `wrangler secrets-store`.
#
# Usage:
#   ./scripts/with-config.sh wrangler deploy --env dev
#   ./scripts/with-config.sh pnpm --filter @ice-nine/api-app-1 dev

set -euo pipefail

parent_path=$( cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P )

# shellcheck source=cf-env.sh
source "${parent_path}/cf-env.sh"

if [[ $# -eq 0 ]]; then
  echo "with-config: no command given." >&2
  echo "Usage: with-config.sh <command> [args...]" >&2
  exit 2
fi

exec "$@"
