#!/usr/bin/env bash
# Soft prepare helper: hooksPath + warn-only Graphify/codegraph checks.
# Always exits 0 — never fails pnpm install / prepare.
#
# Security: do NOT network-install Python packages here (or from any pnpm
# lifecycle script). Unconstrained PyPI installs during prepare can run on CI
# release runners. Graphify stays opt-in: see docs / check:environment hints.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 0

warn() {
  printf 'setup-dev-tools: %s\n' "$*" >&2
}

info() {
  printf 'setup-dev-tools: %s\n' "$*"
}

# 1) Preserve hooks (same as historical prepare)
if [[ -d .git ]] || git rev-parse --git-dir > /dev/null 2>&1; then
  if git config core.hooksPath .githooks > /dev/null 2>&1; then
    info "core.hooksPath=.githooks"
  else
    warn "could not set core.hooksPath=.githooks (continuing)"
  fi
else
  info "no .git — skipping hooksPath"
fi

# 2) Graphify presence check only (never install from prepare)
if command -v graphify > /dev/null 2>&1 && command -v graphify-mcp > /dev/null 2>&1; then
  info "graphify + graphify-mcp on PATH"
else
  warn "Graphify optional — install manually: uv tool install \"graphifyy[mcp]\""
  warn "Never run: graphify install --platform … (any AI/IDE); policy lives in AGENTS.md"
  warn "Do not add Graphify network installs to prepare/CI lifecycle scripts"
fi

# 3) Codegraph older-engine warn only (never full index)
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
  else
    # shellcheck disable=SC2086
    STATUS_OUT="$(${CG_CMD} status 2>&1 || true)"
    if printf '%s' "${STATUS_OUT}" | grep -Eqi 'older CodeGraph engine|Index was built by|re-index to pick up|reindex recommended'; then
      warn "codegraph index engine may be older than CLI — run: pnpm graph:index (when convenient; sync still works)"
    fi
  fi
fi

exit 0
