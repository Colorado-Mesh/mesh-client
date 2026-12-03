#!/usr/bin/env bash
# Generate Reticulum interface-discovery stamps over the non-expanded workblock
# (RNS 1.6.2), while still validating the legacy 20-round form until 1.6.3.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=lib/apply-ratspeak-overlay.sh
source "${SCRIPT_DIR}/lib/apply-ratspeak-overlay.sh"
PATCH_FILE="${REPO_ROOT}/reticulum-sidecar/patches/rsReticulum-nonexpanded-discovery-stamps.patch"
RNS_DIR="${RS_RETICULUM_DIR:-${REPO_ROOT}/.rsstack/rsReticulum}"
CONSTANTS_RS="${RNS_DIR}/crates/rns-transport/src/discovery/constants.rs"

if [[ ! -d "${RNS_DIR}/.git" ]]; then
  echo "error: rsReticulum not found at ${RNS_DIR}" >&2
  exit 1
fi
if [[ ! -f "${PATCH_FILE}" ]]; then
  echo "error: patch not found at ${PATCH_FILE}" >&2
  exit 1
fi

short_head() {
  git -C "${RNS_DIR}" rev-parse --short HEAD
}

# Upstream merge sentinel: RNS keeps the legacy constant for validation.
if [[ -f "${CONSTANTS_RS}" ]] && grep -q 'WORKBLOCK_EXPAND_ROUNDS_LEGACY' "${CONSTANTS_RS}"; then
  echo "nonexpanded-discovery-stamps overlay already present on rsReticulum @ $(short_head)"
  exit 0
fi

if git -C "${RNS_DIR}" apply --reverse --check "${PATCH_FILE}" > /dev/null 2>&1; then
  echo "nonexpanded-discovery-stamps overlay already applied on rsReticulum @ $(short_head)"
  exit 0
fi

apply_ratspeak_overlay_or_die "${RNS_DIR}" "${PATCH_FILE}" "nonexpanded-discovery-stamps"
