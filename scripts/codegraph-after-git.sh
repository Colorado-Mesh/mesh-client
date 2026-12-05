#!/usr/bin/env bash
# Soft post-merge / post-checkout helper: codegraph sync -q only.
# Always exits 0 — never blocks git pull/merge/checkout; never runs full index.
#
# Usage:
#   scripts/codegraph-after-git.sh
#   scripts/codegraph-after-git.sh --checkout <flag>   # flag=0 → file checkout, skip
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 0

if [[ "${1:-}" == "--checkout" ]]; then
  flag="${2:-1}"
  if [[ "${flag}" == "0" ]]; then
    exit 0
  fi
fi

if [[ ! -d .codegraph ]]; then
  exit 0
fi

SYNC_OUT=""
if [[ -d node_modules ]] && command -v pnpm > /dev/null 2>&1 && pnpm exec codegraph --version > /dev/null 2>&1; then
  SYNC_OUT="$(pnpm exec codegraph sync -q 2>&1 || true)"
elif command -v codegraph > /dev/null 2>&1; then
  SYNC_OUT="$(codegraph sync -q 2>&1 || true)"
else
  printf 'codegraph-after-git: .codegraph/ present but CLI missing — run pnpm install\n' >&2
  exit 0
fi

if printf '%s' "${SYNC_OUT}" | grep -Eqi 'older CodeGraph engine|Index was built by|re-index to pick up|reindex recommended'; then
  printf 'codegraph-after-git: index engine is older than CLI — run pnpm graph:index when convenient (sync still applied).\n' >&2
fi

exit 0
