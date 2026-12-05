#!/usr/bin/env bash
# Soft prepare helper: hooksPath + optional Graphify CLI + codegraph engine warn.
# Always exits 0 — never fails pnpm install / prepare.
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

# 2) Optional Graphify CLI (never graphify install --platform …)
ensure_graphify() {
  if command -v graphify > /dev/null 2>&1 && command -v graphify-mcp > /dev/null 2>&1; then
    info "graphify + graphify-mcp already on PATH"
    return 0
  fi

  local pkg='graphifyy[mcp]'
  if command -v uv > /dev/null 2>&1; then
    info "installing ${pkg} via uv tool…"
    if uv tool install --reinstall "${pkg}" > /dev/null 2>&1; then
      info "graphify installed via uv"
      return 0
    fi
    warn "uv tool install failed for ${pkg}"
  fi

  if command -v pipx > /dev/null 2>&1; then
    info "installing ${pkg} via pipx…"
    if pipx install "${pkg}" > /dev/null 2>&1 || pipx upgrade graphifyy > /dev/null 2>&1; then
      info "graphify installed/upgraded via pipx"
      return 0
    fi
    warn "pipx install/upgrade failed for ${pkg}"
  fi

  if command -v pip3 > /dev/null 2>&1; then
    info "installing ${pkg} via pip3 --user…"
    if pip3 install --user "${pkg}" > /dev/null 2>&1; then
      info "graphify installed via pip3 --user"
      return 0
    fi
    warn "pip3 install --user failed for ${pkg}"
  elif command -v pip > /dev/null 2>&1; then
    info "installing ${pkg} via pip --user…"
    if pip install --user "${pkg}" > /dev/null 2>&1; then
      info "graphify installed via pip --user"
      return 0
    fi
    warn "pip install --user failed for ${pkg}"
  fi

  warn "Graphify optional — install uv (recommended) then re-run: uv tool install \"graphifyy[mcp]\""
  warn "Never run: graphify install --platform … (any AI/IDE); policy lives in AGENTS.md"
  return 0
}

ensure_graphify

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
