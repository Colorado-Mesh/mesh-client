#!/usr/bin/env bash
# Lint the applied Ratspeak overlays as workspace members.
#
# `reticulum-sidecar` compiles `.rsstack/*` crates as path dependencies, so
# `cargo clippy --all-targets` there never builds their `cfg(test)` targets and
# `-- -D warnings` does not apply to their warnings. A half-regenerated overlay
# can therefore ship dead production wiring plus test targets that do not
# compile and still pass `check:reticulum-sidecar`.
#
# This gate lints each stack workspace directly, denying only the lints that
# expose that rot (dead code and unused imports/variables). Upstream's unrelated
# clippy findings stay warnings, and `-A deprecated` tolerates pinned upstream
# deprecations.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKSPACE_ROOT="${WORKSPACE_ROOT:-${REPO_ROOT}/.rsstack}"
DENY=(-D dead_code -D unused_imports -D unused_variables -A deprecated)

if ! command -v cargo > /dev/null 2>&1; then
  echo "check:ratspeak-overlays: cargo not on PATH — skip" >&2
  exit 0
fi

missing=0
for repo in rsReticulum rsLXMF rsNomad; do
  if [[ ! -d "${WORKSPACE_ROOT}/${repo}/.git" ]]; then
    echo "check:ratspeak-overlays: ${WORKSPACE_ROOT}/${repo} missing — run scripts/clone-ratspeak-stack.sh" >&2
    missing=1
  fi
done
[[ "${missing}" -eq 0 ]] || exit 1

for repo in rsReticulum rsLXMF rsNomad; do
  echo "check:ratspeak-overlays: cargo clippy (${repo})" >&2
  (
    cd "${WORKSPACE_ROOT}/${repo}"
    cargo clippy --workspace --all-targets -- "${DENY[@]}"
  )
done
