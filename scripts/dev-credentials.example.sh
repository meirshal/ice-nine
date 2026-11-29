# Local credentials for running Pulumi (and credential-bearing CLIs) outside CI.
#
# Usage:
#   1. cp scripts/dev-credentials.example.sh scripts/dev-credentials.sh
#   2. Fill in the values in the copy (scripts/dev-credentials.sh is gitignored;
#      NEVER fill in this .example file).
#   3. source scripts/dev-credentials.sh
#   4. Launch your tools from the same shell, e.g.:  claude --continue
#
# This file must be SOURCED, not executed — exports from a child process
# don't reach your shell.

# --- Cloudflare -------------------------------------------------------------
# API token for the Pulumi Cloudflare provider (Access apps, Hyperdrive, KV,
# Queues, R2, custom domains). Create at: dash → My Profile → API Tokens.
export CLOUDFLARE_API_TOKEN="REPLACE_ME"

# --- Pulumi state backend (Cloudflare R2, S3-compatible) ---------------------
# These are the R2 API token's key pair — NOT AWS credentials. The names are
# fixed by Pulumi's S3-protocol state driver. Create at: dash → R2 → Manage
# API Tokens → Object Read & Write, scoped to the state bucket.
export AWS_ACCESS_KEY_ID="REPLACE_ME"
export AWS_SECRET_ACCESS_KEY="REPLACE_ME"

# Encrypts secret config values inside Pulumi state. You invent it; keep it
# consistent forever (losing it means losing access to encrypted config).
export PULUMI_CONFIG_PASSPHRASE="REPLACE_ME"

# --- Neon --------------------------------------------------------------------
# Used by the Pulumi Neon wrappers (project + branch REST calls).
# Create at: console.neon.tech → Account settings → API keys.
export NEON_API_KEY="REPLACE_ME"

# ------------------------------------------------------------------------------
missing=0
for v in CLOUDFLARE_API_TOKEN AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY PULUMI_CONFIG_PASSPHRASE NEON_API_KEY; do
  if [ -z "$(eval echo "\$$v")" ] || [ "$(eval echo "\$$v")" = "REPLACE_ME" ]; then
    echo "✗ $v is not set"
    missing=1
  else
    echo "✓ $v"
  fi
done
[ "$missing" = "0" ] && echo "All credentials set — launch your tools from THIS shell."
