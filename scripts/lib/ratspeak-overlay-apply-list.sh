#!/usr/bin/env bash
# Single source of apply-script order for clone-ratspeak-stack / ensure-rsReticulum-patches / flake.nix.
# Keep patch basenames in sync with RATSPEAK_PATCH_ENTRIES in scripts/update.sh.
# shellcheck shell=bash

RS_RETICULUM_APPLY_SCRIPTS=(
  apply-rsReticulum-reply-file-query-metadata.sh
  apply-rsReticulum-packet-tap.sh
  apply-rsReticulum-auto-beacon-utun.sh
  apply-rsReticulum-link-client-proof-budget.sh
  apply-rsReticulum-ble-rnode-pairing-transition-debounce.sh
  apply-rsReticulum-ble-rnode-bond-desync.sh
  apply-rsReticulum-discovery-announce-egress.sh
  apply-rsReticulum-path-medium-slots.sh
  apply-rsReticulum-inbound-raw-saturation-log.sh
  apply-rsReticulum-interface-tx-queue-stats.sh
  apply-rsReticulum-slow-rf-announce-filter.sh
  apply-rsReticulum-ble-rnode-flow-control-ready-timeout.sh
  apply-rsReticulum-ble-rnode-host-rssi-cache.sh
  apply-rsReticulum-btleplug-0.13.6.sh
  apply-rsReticulum-response-resource-window-fast.sh
  apply-rsReticulum-rncp-picker-pinned-jail.sh
  apply-rsReticulum-rncp-inbound-admission.sh
  apply-rsReticulum-nonexpanded-discovery-stamps.sh
  apply-rsReticulum-ratkey-rsa-0.10.sh
)

RS_LXMF_APPLY_SCRIPTS=(
  apply-rsLXMF-file-attachments-list.sh
  apply-rsLXMF-propagation-node-policy-setters.sh
  apply-rsLXMF-propagation-node-deferred-messagestore-load.sh
  apply-rsLXMF-nonexpanded-stamp-generation.sh
  apply-rsLXMF-peer-sync-offer-answered.sh
)

RS_NOMAD_APPLY_SCRIPTS=(
  apply-rsNomad-picker-pinned-roots.sh
)

apply_ratspeak_rns_overlays() {
  local script_dir="$1"
  local s
  for s in "${RS_RETICULUM_APPLY_SCRIPTS[@]}"; do
    "${script_dir}/${s}" || return 1
  done
}

apply_ratspeak_lxmf_overlays() {
  local script_dir="$1"
  local s
  for s in "${RS_LXMF_APPLY_SCRIPTS[@]}"; do
    "${script_dir}/${s}" || return 1
  done
}

apply_ratspeak_nomad_overlays() {
  local script_dir="$1"
  local s
  for s in "${RS_NOMAD_APPLY_SCRIPTS[@]}"; do
    "${script_dir}/${s}" || return 1
  done
}

# apply_ratspeak_overlays_resetting_stale REPO_DIR APPLY_FN SCRIPT_DIR [WORKSPACE_ROOT]
# A revised patch file cannot apply over its previous revision, so a dirty
# checkout in the repository's own disposable .rsstack workspace is reset to
# HEAD and every overlay re-applied once. Only the known direct-child workspace
# checkouts (rsReticulum/rsLXMF/rsNomad) qualify: nested directories, manually
# named clones, other projects' .rsstack dirs, and RS_*_DIR overrides may hold
# real work and keep failing loud.
apply_ratspeak_overlays_resetting_stale() {
  local repo_dir="$1" apply_fn="$2" script_dir="$3" workspace_root="${4:-}"
  if "${apply_fn}" "${script_dir}"; then
    return 0
  fi
  local repo_real='' workspace_real='' repo_parent='' repo_label=''
  if [[ -n "${workspace_root}" && -d "${workspace_root}" && -d "${repo_dir}" ]]; then
    repo_real="$(cd -P -- "${repo_dir}" 2> /dev/null && pwd -P)" || repo_real=''
    workspace_real="$(cd -P -- "${workspace_root}" 2> /dev/null && pwd -P)" || workspace_real=''
  fi
  if [[ -z "${repo_real}" || -z "${workspace_real}" ]]; then
    return 1
  fi
  repo_parent="$(dirname -- "${repo_real}")"
  repo_label="$(basename -- "${repo_real}")"
  if [[ "${repo_parent}" != "${workspace_real}" ]]; then
    return 1
  fi
  case "${repo_label}" in
    rsReticulum | rsLXMF | rsNomad) ;;
    *) return 1 ;;
  esac
  if [[ -z "$(git -C "${repo_dir}" status --porcelain)" ]]; then
    return 1
  fi
  echo "warning: discarding stale overlays in ${repo_dir} and re-applying from $(git -C "${repo_dir}" rev-parse --short HEAD)" >&2
  git -C "${repo_dir}" reset --hard HEAD > /dev/null
  git -C "${repo_dir}" clean -fd > /dev/null
  "${apply_fn}" "${script_dir}"
}
