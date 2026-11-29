#!/usr/bin/env bash
#
# stop-postgres.sh — Stop the local-dev Postgres container.

set -euo pipefail

parent_path=$( cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P )
repo_root=$( cd "${parent_path}/.." && pwd -P )

exec docker compose -f "${repo_root}/docker-compose.dev.yml" down
