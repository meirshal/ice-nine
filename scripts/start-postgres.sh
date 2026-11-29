#!/usr/bin/env bash
#
# start-postgres.sh — Start the local-dev Postgres container.

set -euo pipefail

parent_path=$( cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P )
repo_root=$( cd "${parent_path}/.." && pwd -P )

exec docker compose -f "${repo_root}/docker-compose.dev.yml" up -d postgres
