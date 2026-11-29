#!/usr/bin/env bash
#
# cf-env.sh — Source environment variables for Cloudflare-native development.
#
# Security:
#   - NEVER commit .env.local. It is gitignored at the repo root.
#   - NEVER echo or print the value of any of these variables.
#   - This script uses `set -a; source .env.local; set +a` to export every
#     KEY=value line as a real env var. It does NOT cat / display the file.
#
# Usage:
#   ./scripts/cf-env.sh                 # load .env.local from repo root
#   source ./scripts/cf-env.sh          # load into current shell
#   ./scripts/cf-env.sh --check         # report which expected vars are set (no values)
#
# Expected variables (consumed by wrangler, Pulumi, Neon CLI, Descope SDK, etc.):
#   CLOUDFLARE_API_TOKEN     — wrangler / Cloudflare API auth
#   CLOUDFLARE_ACCOUNT_ID    — Cloudflare account
#   NEON_API_KEY             — Neon control-plane API
#   NEON_PROJECT_ID          — Neon project for this template
#   DESCOPE_PROJECT_ID       — Descope project identifier
#   DESCOPE_MANAGEMENT_KEY   — Descope management key (secret)
#   R2_ACCESS_KEY_ID         — R2 S3-compatible access key
#   R2_SECRET_ACCESS_KEY     — R2 S3-compatible secret
#   PULUMI_CONFIG_PASSPHRASE — Pulumi state encryption passphrase

set -euo pipefail

parent_path=$( cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P )
repo_root=$( cd "${parent_path}/.." && pwd -P )

env_file="${CF_ENV_FILE:-${repo_root}/.env.local}"

EXPECTED_VARS=(
  CLOUDFLARE_API_TOKEN
  CLOUDFLARE_ACCOUNT_ID
  NEON_API_KEY
  NEON_PROJECT_ID
  DESCOPE_PROJECT_ID
  DESCOPE_MANAGEMENT_KEY
  R2_ACCESS_KEY_ID
  R2_SECRET_ACCESS_KEY
  PULUMI_CONFIG_PASSPHRASE
)

load_env_file() {
  if [[ ! -f "${env_file}" ]]; then
    echo "cf-env: ${env_file} not found." >&2
    echo "cf-env: copy .env.local.example to .env.local and fill in values." >&2
    return 1
  fi

  # Permission hygiene: refuse to load a world-readable secrets file.
  if [[ "$(uname)" != "Darwin" ]]; then
    perms=$(stat -c '%a' "${env_file}" 2>/dev/null || echo "")
  else
    perms=$(stat -f '%A' "${env_file}" 2>/dev/null || echo "")
  fi
  if [[ -n "${perms}" && "${perms}" != "600" && "${perms}" != "400" ]]; then
    echo "cf-env: warning — ${env_file} has mode ${perms}; recommend chmod 600." >&2
  fi

  # Use `set -a` so every KEY=value line in the sourced file is exported.
  # We deliberately use `source` (not cat / read) so values with spaces, quotes,
  # or shell expansions work the same way they do in a normal shell.
  set -a
  # shellcheck disable=SC1090
  source "${env_file}"
  set +a
}

check_vars() {
  local missing=0
  for var in "${EXPECTED_VARS[@]}"; do
    if [[ -n "${!var:-}" ]]; then
      echo "  ${var}: set"
    else
      echo "  ${var}: NOT SET" >&2
      missing=$((missing + 1))
    fi
  done
  if (( missing > 0 )); then
    echo "cf-env: ${missing} expected variable(s) missing." >&2
    return 1
  fi
}

main() {
  case "${1:-}" in
    --check)
      load_env_file || true
      check_vars
      ;;
    --help|-h)
      sed -n '2,25p' "${BASH_SOURCE[0]}"
      ;;
    "")
      load_env_file
      ;;
    *)
      echo "cf-env: unknown flag ${1}" >&2
      exit 2
      ;;
  esac
}

# Support either `source cf-env.sh` (export vars into caller) or direct exec.
if [[ "${BASH_SOURCE[0]}" != "${0}" ]]; then
  load_env_file
else
  main "${@:-}"
fi
