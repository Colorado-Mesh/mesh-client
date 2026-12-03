#!/usr/bin/env bash
# Generate LXMF stamps over non-expanded workblocks (LXMF 1.3.2), while still
# validating the legacy expanded forms from LXMF 1.3.1 and earlier senders.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=lib/apply-ratspeak-overlay.sh
source "${SCRIPT_DIR}/lib/apply-ratspeak-overlay.sh"
PATCH_FILE="${REPO_ROOT}/reticulum-sidecar/patches/rsLXMF-nonexpanded-stamp-generation.patch"
LXMF_DIR="${RS_LXMF_DIR:-${REPO_ROOT}/.rsstack/rsLXMF}"
CONSTANTS_RS="${LXMF_DIR}/crates/lxmf-core/src/constants.rs"

if [[ ! -d "${LXMF_DIR}/.git" ]]; then
  echo "error: rsLXMF not found at ${LXMF_DIR}" >&2
  exit 1
fi
if [[ ! -f "${PATCH_FILE}" ]]; then
  echo "error: patch not found at ${PATCH_FILE}" >&2
  exit 1
fi

short_head() {
  git -C "${LXMF_DIR}" rev-parse --short HEAD
}

# Upstream merge sentinel: LXMF 1.3.2 keeps the legacy constants for validation.
if [[ -f "${CONSTANTS_RS}" ]] && grep -q 'STAMP_WORKBLOCK_EXPAND_ROUNDS_LEGACY' "${CONSTANTS_RS}"; then
  echo "nonexpanded-stamp-generation overlay already present on rsLXMF @ $(short_head)"
  exit 0
fi

if git -C "${LXMF_DIR}" apply --reverse --check "${PATCH_FILE}" > /dev/null 2>&1; then
  echo "nonexpanded-stamp-generation overlay already applied on rsLXMF @ $(short_head)"
  exit 0
fi

apply_ratspeak_overlay_or_die "${LXMF_DIR}" "${PATCH_FILE}" "nonexpanded-stamp-generation"
