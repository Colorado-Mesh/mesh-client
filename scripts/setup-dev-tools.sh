#!/usr/bin/env bash
# Optional prepare helper (warn-only Graphify/codegraph checks).
# Invoked by scripts/setup-dev-tools.mjs when Bash is available.
# Always exits 0. Never network-installs PyPI packages.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 0

warn() {
  printf 'setup-dev-tools: %s\n' "$*" >&2
}

info() {
  printf 'setup-dev-tools: %s\n' "$*"
}

# Graphify presence check only (never install from prepare)
if command -v graphify > /dev/null 2>&1 && command -v graphify-mcp > /dev/null 2>&1; then
  info "graphify + graphify-mcp on PATH"
else
  warn "Graphify optional — install manually: uv tool install \"graphifyy[mcp]\""
  warn "Never run: graphify install --platform … (any AI/IDE); policy lives in AGENTS.md"
  warn "Do not add Graphify network installs to prepare/CI lifecycle scripts"
fi

# Codegraph older-engine warn only (never full index)
resolve_codegraph() {
  if [[ -d node_modules ]] && command -v pnpm > /dev/null 2>&1; then
    if pnpm exec codegraph --version > /dev/null 2>&1; then
      echo "pnpm exec codegraph"
      return 0
    fi
  fi
  if command -v codegraph > /dev/null 2>&1; then
    echo "codegraph"
    return 0
  fi
  return 1
}

if [[ -d .codegraph ]]; then
  CG_CMD="$(resolve_codegraph || true)"
  if [[ -z "${CG_CMD}" ]]; then
    warn "local .codegraph/ present but codegraph CLI missing — run pnpm install"
  elif [[ ! -f .codegraph/codegraph.db ]]; then
    warn "codegraph index missing (.codegraph/codegraph.db absent) — run once per checkout/worktree: pnpm graph:index"
  else
    # shellcheck disable=SC2086
    STATUS_OUT="$(${CG_CMD} status 2>&1 || true)"
    if printf '%s' "${STATUS_OUT}" | grep -Eqi 'older CodeGraph engine|Index was built by|re-index to pick up|reindex recommended'; then
      warn "codegraph index engine may be older than CLI — run: pnpm graph:index (when convenient; sync still works)"
    fi
  fi
fi

exit 0
