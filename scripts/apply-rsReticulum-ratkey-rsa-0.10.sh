#!/usr/bin/env bash
# Apply mesh-client rsReticulum overlay: move rns-ratkey from rsa 0.9 → 0.10
# (Dependabot #252 / Marvin Attack, patched in rsa 0.10.0) together with the
# x509-cert 0.3 / der 0.8 / const-oid 0.10 API changes it requires.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=lib/apply-ratspeak-overlay.sh
source "${SCRIPT_DIR}/lib/apply-ratspeak-overlay.sh"
PATCH_FILE="${REPO_ROOT}/reticulum-sidecar/patches/rsReticulum-ratkey-rsa-0.10.patch"
RNS_DIR="${RS_RETICULUM_DIR:-${REPO_ROOT}/.rsstack/rsReticulum}"
RATKEY_TOML="${RNS_DIR}/crates/rns-ratkey/Cargo.toml"

if [[ ! -d "${RNS_DIR}/.git" ]]; then
  echo "error: rsReticulum not found at ${RNS_DIR}" >&2
  echo "Clone: git clone https://github.com/ratspeak/rsReticulum.git ${RNS_DIR}" >&2
  exit 1
fi

if [[ ! -f "${PATCH_FILE}" ]]; then
  echo "error: patch not found at ${PATCH_FILE}" >&2
  exit 1
fi

overlay_already_present() {
  [[ -f "${RATKEY_TOML}" ]] || return 1
  grep -qE '^rsa = \{ version = "0\.10"' "${RATKEY_TOML}"
}

if overlay_already_present; then
  echo "ratkey rsa 0.10 overlay already present on rsReticulum @ $(git -C "${RNS_DIR}" rev-parse --short HEAD)"
  exit 0
fi

apply_ratspeak_overlay_or_die "${RNS_DIR}" "${PATCH_FILE}" "ratkey-rsa-0.10"
