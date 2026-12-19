#!/usr/bin/env bash
# Emit PeerSyncEvent::OfferAnswered after the peer answers /offer, and still
# send /offer when the local inventory is empty so a capability probe can
# distinguish link establishment from an /offer outcome.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=lib/apply-ratspeak-overlay.sh
source "${SCRIPT_DIR}/lib/apply-ratspeak-overlay.sh"
PATCH_FILE="${REPO_ROOT}/reticulum-sidecar/patches/rsLXMF-peer-sync-offer-answered.patch"
LXMF_DIR="${RS_LXMF_DIR:-${REPO_ROOT}/.rsstack/rsLXMF}"
SYNC_RS="${LXMF_DIR}/crates/lxmf-core/src/propagation_sync.rs"

if [[ ! -d "${LXMF_DIR}/.git" ]]; then
  echo "error: rsLXMF not found at ${LXMF_DIR}" >&2
  exit 1
fi
if [[ ! -f "${PATCH_FILE}" ]]; then
  echo "error: patch not found at ${PATCH_FILE}" >&2
  exit 1
fi

if [[ -f "${SYNC_RS}" ]] && grep -q 'OfferAnswered' "${SYNC_RS}"; then
  echo "peer-sync-offer-answered overlay already present on rsLXMF @ $(git -C "${LXMF_DIR}" rev-parse --short HEAD)"
  exit 0
fi

if git -C "${LXMF_DIR}" apply --reverse --check "${PATCH_FILE}" > /dev/null 2>&1; then
  echo "peer-sync-offer-answered overlay already applied on rsLXMF @ $(git -C "${LXMF_DIR}" rev-parse --short HEAD)"
  exit 0
fi

apply_ratspeak_overlay_or_die "${LXMF_DIR}" "${PATCH_FILE}" "peer-sync-offer-answered"
