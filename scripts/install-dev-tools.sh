#!/usr/bin/env bash
#
# install-dev-tools.sh — Local developer onboarding.
#   - Verifies prerequisites (node, pnpm, gh)
#   - Installs a git pre-commit hook that runs `pnpm lint` for changed packages
#   - Builds @ice-nine/dev-tools so the `sdlc` CLI is on disk
#
# Idempotent: safe to re-run.

set -euo pipefail

parent_path=$( cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P )
repo_root=$( cd "${parent_path}/.." && pwd -P )

echo "=== ice-nine dev-tools install ==="

command -v node >/dev/null 2>&1 || { echo "node is required (use nvm)." >&2; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "pnpm is required: npm i -g pnpm." >&2; exit 1; }

if command -v gh >/dev/null 2>&1; then
  echo "gh: $(gh --version | head -1)"
else
  echo "gh: NOT installed (https://cli.github.com/) — required for CI helpers." >&2
fi

hook_dir="${repo_root}/.git/hooks"
if [[ -d "${hook_dir}" ]]; then
  hook="${hook_dir}/pre-commit"
  cat > "${hook}" <<'HOOK_EOF'
#!/usr/bin/env bash
# Auto-installed by scripts/install-dev-tools.sh — lints changed packages only.
set -e
pnpm lint --filter "...[HEAD]" 2>/dev/null || pnpm lint
HOOK_EOF
  chmod +x "${hook}"
  echo "Installed pre-commit hook at ${hook}"
else
  echo "Skipping pre-commit hook: ${hook_dir} not found." >&2
fi

echo "Building @ice-nine/dev-tools..."
pnpm --filter @ice-nine/dev-tools build || echo "(dev-tools build skipped — run 'pnpm install' first)"

echo "=== done ==="
