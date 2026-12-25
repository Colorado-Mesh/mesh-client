#!/usr/bin/env bash
set -e

LOCKFILE='pnpm-lock.yaml'

# Opt-in: reclaim reticulum-sidecar/target after a successful rebuild.
# Prefer CLEAN_SIDECAR_TARGET=1; --clean-target also works via
# `pnpm run update -- --clean-target`.
CLEAN_SIDECAR_TARGET="${CLEAN_SIDECAR_TARGET:-0}"
for arg in "$@"; do
  case "${arg}" in
    --clean-target)
      CLEAN_SIDECAR_TARGET=1
      ;;
    *)
      echo "Error: unknown argument: ${arg}" >&2
      echo 'Usage: scripts/update.sh [--clean-target]' >&2
      exit 1
      ;;
  esac
done

# Test hook: exercise arg parsing without running the rest of the update.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'parse-only' ]; then
  printf 'CLEAN_SIDECAR_TARGET=%s\n' "${CLEAN_SIDECAR_TARGET}"
  exit 0
fi

# Terminal colors
if [ -t 1 ]; then
  RED='\033[0;31m'
  YELLOW='\033[0;33m'
  BOLD='\033[1m'
  NC='\033[0m'
else
  RED=''
  YELLOW=''
  BOLD=''
  NC=''
fi

# Get resolved version of a package from pnpm-lock.yaml
# Usage: get_version "<lockfile-key>"
# Example: get_version "@jsr/meshtastic__core" -> "2.6.6"
get_version() {
  local key="$1"
  if [ -z "$key" ]; then
    echo ''
    return 0
  fi
  if ! command -v node > /dev/null 2>&1; then
    echo "Error: node is required to parse ${LOCKFILE}." >&2
    return 1
  fi
  node - "$key" "$LOCKFILE" << 'EOF'
const fs = require('node:fs');

const key = process.argv[2];
const lockfile = process.argv[3];
const lock = fs.readFileSync(lockfile, 'utf8');
const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const re = new RegExp(`^  ['"]?${escaped}@([^'":]+)['"]?:`, 'm');
const match = lock.match(re);
process.stdout.write(match?.[1] ?? '');
EOF
}

# Get resolved rustc version (empty if not installed)
get_rustc_version() {
  if command -v rustc > /dev/null 2>&1; then
    rustc --version 2> /dev/null | awk '{print $2}'
  else
    echo ''
  fi
}

# Update Rust toolchain when rustup or Homebrew rust is available
update_rust_toolchain() {
  if command -v rustup > /dev/null 2>&1; then
    echo 'Updating Rust toolchain (rustup update)...'
    rustup update
    return 0
  fi
  if [ "$(uname -s 2> /dev/null || true)" = 'Darwin' ] && command -v brew > /dev/null 2>&1; then
    if brew list rust > /dev/null 2>&1; then
      echo 'rustup not found; upgrading Homebrew rust...'
      brew upgrade rust
      return 0
    fi
  fi
  if command -v cargo > /dev/null 2>&1; then
    echo 'cargo found without rustup — skipping automatic Rust update.'
    echo '  Prefer https://rustup.rs for CI parity, or upgrade via your package manager.'
    return 0
  fi
  echo 'Rust not installed — skipping toolchain update and sidecar rebuild (optional; see docs/development-environment.md#reticulum-sidecar-optional).'
  return 0
}

# Keep Flatpak offline Electron archives aligned with package.json (CI check:flatpak).
# Idempotent when already in sync; fetches SHASUMS256.txt when Electron moved.
sync_flatpak_electron() {
  if [ ! -f 'scripts/sync-flatpak-electron.mjs' ]; then
    echo 'scripts/sync-flatpak-electron.mjs missing — skipping Flatpak Electron sync.' >&2
    return 0
  fi
  if ! command -v node > /dev/null 2>&1; then
    echo 'Error: node is required to sync Flatpak Electron archives.' >&2
    return 1
  fi
  echo 'Syncing Flatpak Electron vendored archives...'
  node scripts/sync-flatpak-electron.mjs
}

# Keep package.json#packageManager on the latest published pnpm release.
# Runs before `pnpm update` so the refreshed pin also drives the dependency
# bump. Non-fatal when Corepack is absent (npm/Homebrew pnpm setups) or the
# registry lookup fails, so a network blip does not abort the rest of the run.
#
# Bare `corepack use pnpm` resolves `*` with prereleases included, so a
# next-line alpha (pnpm 13.0.0-alpha.0) wins over the npm `latest` dist-tag.
# Flatpak sync and the store-version pin require X.Y.Z, so use `@latest`.
sync_pnpm_version() {
  if ! command -v corepack > /dev/null 2>&1; then
    echo 'corepack not found — skipping pnpm packageManager pin (npm install -g corepack@latest, then re-run).' >&2
    return 0
  fi
  echo 'Pinning latest pnpm via corepack use pnpm@latest...'
  if COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack use pnpm@latest; then
    return 0
  fi
  echo 'Warning: corepack use pnpm@latest failed — packageManager pin left unchanged.' >&2
  return 0
}

# Rebuild Reticulum sidecar after dependency/toolchain updates
rebuild_reticulum_sidecar() {
  if [ ! -f 'reticulum-sidecar/Cargo.toml' ]; then
    return 0
  fi
  if ! command -v cargo > /dev/null 2>&1; then
    echo 'cargo not on PATH — skipping Reticulum sidecar rebuild.'
    return 0
  fi
  echo 'Preparing rsReticulum, rsLXMF, rsNomad, rsLXST, and lrgp-rs functionality check...'
  local sidecar_dir='reticulum-sidecar'
  # Paths match reticulum-sidecar/Cargo.toml (../.rsstack/* from the sidecar dir).
  local rns_runtime='../.rsstack/rsReticulum/crates/rns-runtime/Cargo.toml'
  local lxmf_core='../.rsstack/rsLXMF/crates/lxmf-core/Cargo.toml'
  local nomad_core='../.rsstack/rsNomad/crates/nomad-core/Cargo.toml'
  local lxst_telephony='../.rsstack/rsLXST/crates/lxst-telephony/Cargo.toml'
  local lrgp_crate='../.rsstack/lrgp-rs/Cargo.toml'
  # Float stack SHAs + vendored vault to the latest published releases (no hand pins).
  if [ -f 'scripts/sync-ratspeak-releases.mjs' ] \
    && command -v gh > /dev/null 2>&1 \
    && command -v node > /dev/null 2>&1; then
    node scripts/sync-ratspeak-releases.mjs
  else
    echo 'Ratspeak release sync skipped (missing sync script, gh, or node) — using existing ratspeak-stack-pins.env.'
  fi
  bash scripts/clone-ratspeak-stack.sh
  local missing_manifest=''
  local manifest
  for manifest in "${rns_runtime}" "${lxmf_core}" "${nomad_core}" "${lxst_telephony}" "${lrgp_crate}"; do
    if [ ! -f "${sidecar_dir}/${manifest}" ]; then
      missing_manifest="${sidecar_dir}/${manifest}"
      break
    fi
  done
  if [ -n "${missing_manifest}" ]; then
    echo "Error: required rs stack manifest missing after preparation: ${missing_manifest}" >&2
    return 1
  fi
  echo 'Checking rsReticulum, rsLXMF, rsNomad, rsLXST, and lrgp-rs via full-feature sidecar build...'
  (cd "${sidecar_dir}" && cargo build --features rns-stack,rns-ble,rns-rnode-tcp)
  # Overlay workspaces are path dependencies of the sidecar; lint/test their own
  # targets so dead wiring and stale overlay tests cannot hide behind the build.
  bash scripts/check-ratspeak-overlays.sh
  if [ "${CLEAN_SIDECAR_TARGET}" = '1' ]; then
    echo 'CLEAN_SIDECAR_TARGET=1: removing reticulum-sidecar/target (next sidecar build will be cold)...'
    (cd "${sidecar_dir}" && cargo clean)
  fi
}

# Test hook: exercise rebuild_reticulum_sidecar with PATH stubs (no pnpm update).
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'rebuild-only' ]; then
  rebuild_reticulum_sidecar
  exit $?
fi

# Print a highlighted warning box for an updated package
warn_box() {
  local pkg="$1" old_ver="$2" new_ver="$3" url="$4"
  local divider='########################################################################'
  local padding='#                                                                      #'

  echo ''
  echo -e "${YELLOW}${divider}${NC}"
  echo -e "${YELLOW}${padding}${NC}"
  echo -e "${YELLOW}#  ${RED}⚠  WARNING:${YELLOW} ${BOLD}${pkg}${NC}${YELLOW} was updated                        #${NC}"
  echo -e "${YELLOW}${padding}${NC}"
  printf "${YELLOW}#     ${NC}${BOLD}%-12s${NC} ${YELLOW}→${NC} ${BOLD}%-12s${NC}${YELLOW}                                  #${NC}\n" "${old_ver}" "${new_ver}"
  echo -e "${YELLOW}${padding}${NC}"
  echo -e "${YELLOW}#  Review changes before committing:                                #${NC}"
  echo -e "${YELLOW}#  ${NC}${url}${YELLOW}  #${NC}"
  echo -e "${YELLOW}${padding}${NC}"
  echo -e "${YELLOW}#  Run manual checks:                                               #${NC}"
  echo -e "${YELLOW}#    pnpm run typecheck && pnpm run lint && pnpm run test:run       #${NC}"
  echo -e "${YELLOW}${padding}${NC}"
  echo -e "${YELLOW}${divider}${NC}"
  echo ''
}

# Query GitHub PR state for ratspeak overlays (merged|open|closed|unknown).
# Uses `gh` when available, otherwise unauthenticated api.github.com.
github_pr_state() {
  local repo="$1" pr="$2"
  local json=''
  if command -v gh > /dev/null 2>&1; then
    json="$(gh api "repos/${repo}/pulls/${pr}" 2> /dev/null || true)"
  elif command -v curl > /dev/null 2>&1; then
    json="$(
      curl -fsSL \
        -H 'Accept: application/vnd.github+json' \
        -H 'User-Agent: mesh-client-update' \
        "https://api.github.com/repos/${repo}/pulls/${pr}" 2> /dev/null || true
    )"
  else
    echo 'unknown'
    return 0
  fi
  if [ -z "${json}" ]; then
    echo 'unknown'
    return 0
  fi
  printf '%s' "${json}" | node -e '
let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { s += c; });
process.stdin.on("end", () => {
  try {
    const j = JSON.parse(s);
    if (j.merged === true || j.merged_at) process.stdout.write("merged");
    else if (j.state === "open") process.stdout.write("open");
    else if (j.state === "closed") process.stdout.write("closed");
    else process.stdout.write("unknown");
  } catch {
    process.stdout.write("unknown");
  }
});
' 2> /dev/null || echo 'unknown'
}

# Warn when a pinned override in pnpm-workspace.yaml is behind a newer major.
# Network-dependent and warn-only: exit 10 means unexplained drift, anything else
# (including offline) is treated as clean. See scripts/check-pinned-majors.mjs.
check_pinned_majors() {
  if ! command -v node > /dev/null 2>&1; then
    echo ''
    echo 'Checking every dependency against the latest published major... node missing — skip.'
    return 0
  fi

  local status=0
  node scripts/check-pinned-majors.mjs || status=$?
  if [ "${status}" -eq 10 ]; then
    HAS_WARNING=1
  elif [ "${status}" -ne 0 ]; then
    echo -e "  ${YELLOW}check-pinned-majors exited ${status} — treating as inconclusive.${NC}"
  fi
  return 0
}

# Test hook: exercise check_pinned_majors without running the rest of the update.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'pinned-majors-only' ]; then
  HAS_WARNING=0
  check_pinned_majors
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Warn when package.json engines.node no longer satisfies every locked dependency's
# Node engine range after a dependency bump. Offline: exit 10 means the Node floor is
# too low. See scripts/check-node-engine.mjs.
check_node_engine() {
  if ! command -v node > /dev/null 2>&1; then
    echo ''
    echo 'Checking package.json engines.node against locked dependency requirements... node missing — skip.'
    return 0
  fi

  echo ''
  echo 'Checking package.json engines.node against locked dependency requirements...'
  local status=0
  node scripts/check-node-engine.mjs || status=$?
  if [ "${status}" -eq 10 ]; then
    HAS_WARNING=1
  elif [ "${status}" -ne 0 ]; then
    echo -e "  ${YELLOW}check-node-engine exited ${status} — treating as inconclusive.${NC}"
  fi
  return 0
}

# Test hook: exercise check_node_engine without running the rest of the update.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'node-engine-only' ]; then
  HAS_WARNING=0
  check_node_engine
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Warn when an advisory in pnpm-workspace.yaml audit.ignore has a patched
# release (or was withdrawn) so the audit exception can be backed out. Warn-only:
# exit 10 means removable, anything else (including offline) is treated as clean.
# See scripts/check-audit-ignores.mjs.
check_audit_ignores() {
  if ! command -v node > /dev/null 2>&1; then
    echo ''
    echo 'Checking pnpm audit ignores for patched releases... node missing — skip.'
    return 0
  fi

  local status=0
  node scripts/check-audit-ignores.mjs || status=$?
  if [ "${status}" -eq 10 ]; then
    HAS_WARNING=1
  elif [ "${status}" -ne 0 ]; then
    echo -e "  ${YELLOW}check-audit-ignores exited ${status} — treating as inconclusive.${NC}"
  fi
  return 0
}

# Test hook: exercise check_audit_ignores without running the rest of the update.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'audit-ignores-only' ]; then
  HAS_WARNING=0
  check_audit_ignores
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Warn when a pinned Mozilla Firefox Translations (Bergamot) model or the WASM engine in
# src/main/translation/translationManifest.ts is behind Mozilla Remote Settings. Warn-only:
# --fail-on-drift makes the script exit 10 on drift; anything else (including offline) is
# treated as clean. See scripts/check-translation-upstream.mjs.
check_translation_upstream() {
  if ! command -v node > /dev/null 2>&1; then
    echo ''
    echo 'Checking pinned translation models against Mozilla Remote Settings... node missing — skip.'
    return 0
  fi

  echo ''
  echo 'Checking pinned translation models against Mozilla Remote Settings...'
  local status=0
  node scripts/check-translation-upstream.mjs --fail-on-drift || status=$?
  if [ "${status}" -eq 10 ]; then
    HAS_WARNING=1
  elif [ "${status}" -ne 0 ]; then
    echo -e "  ${YELLOW}check-translation-upstream exited ${status} — treating as inconclusive.${NC}"
  fi
  return 0
}

# Test hook: exercise check_translation_upstream without running the rest of the update.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'translation-upstream-only' ]; then
  HAS_WARNING=0
  check_translation_upstream
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Warn when local Ratspeak overlays may be obsolete after upstream merges.
# Keep patch basenames in sync with scripts/lib/ratspeak-overlay-apply-list.sh
# and reticulum-sidecar/patches/*.patch / patches/README.md.
check_ratspeak_patches() {
  # Format: "patch-basename|github-owner/repo|pr-number-or-empty|display-label|review-url"
  local RATSPEAK_PATCH_ENTRIES=(
    'rsReticulum-reply-file-query-metadata.patch|ratspeak/rsReticulum|26|rsReticulum ReplyFile / LinkClient query metadata|https://github.com/ratspeak/rsReticulum/pull/26'
    'rsReticulum-packet-tap.patch|ratspeak/rsReticulum|10|rsReticulum packet-tap|https://github.com/ratspeak/rsReticulum/pull/10'
    'rsReticulum-path-medium-slots.patch|ratspeak/rsReticulum||rsReticulum path-medium slots|'
    'rsReticulum-auto-beacon-utun.patch|ratspeak/rsReticulum|11|rsReticulum auto-beacon utun|https://github.com/ratspeak/rsReticulum/pull/11'
    'rsReticulum-link-client-proof-budget.patch|ratspeak/rsReticulum||rsReticulum LinkClient proof-budget remaining-deadline|'
    'rsReticulum-ble-rnode-pairing-transition-debounce.patch|ratspeak/rsReticulum|20|rsReticulum BLE RNode pairing-transition debounce|https://github.com/ratspeak/rsReticulum/pull/20'
    'rsReticulum-ble-rnode-bond-desync.patch|ratspeak/rsReticulum|21|rsReticulum BLE RNode bond-desync halt + bond-aware reconnect|https://github.com/ratspeak/rsReticulum/pull/21'
    'rsReticulum-discovery-announce-egress.patch|ratspeak/rsReticulum|19|rsReticulum discovery announce egress|https://github.com/ratspeak/rsReticulum/pull/19'
    'rsReticulum-inbound-raw-saturation-log.patch|ratspeak/rsReticulum||rsReticulum inbound-raw saturation log|'
    'rsReticulum-interface-tx-queue-stats.patch|ratspeak/rsReticulum||rsReticulum interface TX queue stats|'
    'rsReticulum-slow-rf-announce-filter.patch|ratspeak/rsReticulum||rsReticulum slow-RF announce filter (local + RF-learned + on-demand only)|'
    'rsReticulum-ble-rnode-flow-control-ready-timeout.patch|ratspeak/rsReticulum||rsReticulum BLE RNode flow-control READY timeout|'
    'rsReticulum-ble-rnode-host-rssi-cache.patch|ratspeak/rsReticulum||rsReticulum BLE RNode host-RSSI cache for Interface Signal meters|'
    'rsReticulum-btleplug-0.13.6.patch|ratspeak/rsReticulum||rsReticulum btleplug exact pin 0.13.4→0.13.6 (shared with mesh-client btleplug_win)|'
    'rsReticulum-response-resource-window-fast.patch|ratspeak/rsReticulum||rsReticulum response Resource WINDOW_MAX_FAST on sub-second RTT|'
    'rsReticulum-rncp-picker-pinned-jail.patch|ratspeak/rsReticulum||rsReticulum RNCP native-picker pinned fetch jail|'
    'rsReticulum-rncp-inbound-admission.patch|ratspeak/rsReticulum||rsReticulum RNCP pre-advertisement inbound admission|'
    'rsReticulum-nonexpanded-discovery-stamps.patch|ratspeak/rsReticulum||rsReticulum non-expanded interface-discovery stamp generation (RNS 1.6.2)|'
    'rsReticulum-ratkey-rsa-0.10.patch|ratspeak/rsReticulum||rsReticulum rns-ratkey rsa 0.9→0.10 (Dependabot #252)|'
    'rsNomad-picker-pinned-roots.patch|Colorado-Mesh/rsNomad||rsNomad native-picker pinned content roots|'
    'rsLXMF-file-attachments-list.patch|ratspeak/rsLXMF|7|rsLXMF multi-file attachment APIs|https://github.com/ratspeak/rsLXMF/pull/7'
    'rsLXMF-propagation-node-policy-setters.patch|ratspeak/rsLXMF|6|rsLXMF PropagationNode policy setters|https://github.com/ratspeak/rsLXMF/pull/6'
    'rsLXMF-propagation-node-deferred-messagestore-load.patch|ratspeak/rsLXMF||rsLXMF PropagationNode deferred messagestore load|'
    'rsLXMF-nonexpanded-stamp-generation.patch|ratspeak/rsLXMF||rsLXMF non-expanded stamp generation (LXMF 1.3.2) with legacy validation|'
    'rsLXMF-peer-sync-offer-answered.patch|ratspeak/rsLXMF||rsLXMF PeerSync /offer answered event|'
  )
  local patches_dir='reticulum-sidecar/patches'
  local has_ratspeak_warning=0

  echo ''
  echo 'Checking Ratspeak overlay patches (rsReticulum / rsLXMF)...'

  if [ ! -d "${patches_dir}" ]; then
    echo "  ${patches_dir} missing — skip."
    return 0
  fi

  # Flag patch files not listed in RATSPEAK_PATCH_ENTRIES (same sync rule as WATCH_ENTRIES).
  local known_basenames=()
  local entry
  for entry in "${RATSPEAK_PATCH_ENTRIES[@]}"; do
    IFS='|' read -r patch_base _rest <<< "${entry}"
    known_basenames+=("${patch_base}")
  done
  local patch_path
  for patch_path in "${patches_dir}"/*.patch; do
    [ -f "${patch_path}" ] || continue
    local base
    base="$(basename "${patch_path}")"
    local found=0
    local known
    for known in "${known_basenames[@]}"; do
      if [ "${known}" = "${base}" ]; then
        found=1
        break
      fi
    done
    if [ "${found}" -eq 0 ]; then
      echo -e "  ${YELLOW}Untracked overlay:${NC} ${base} — add to RATSPEAK_PATCH_ENTRIES in scripts/update.sh"
      has_ratspeak_warning=1
      HAS_WARNING=1
    fi
  done

  for entry in "${RATSPEAK_PATCH_ENTRIES[@]}"; do
    IFS='|' read -r patch_base repo pr label url <<< "${entry}"
    local file="${patches_dir}/${patch_base}"
    local patch_present=0
    if [ -f "${file}" ]; then
      patch_present=1
    fi
    if [ "${patch_present}" -eq 0 ] && [ -z "${pr}" ]; then
      echo "  ${label}: patch file absent (${patch_base}) — already removed?"
      continue
    fi
    if [ "${patch_present}" -eq 1 ] && [ -z "${pr}" ]; then
      echo "  ${label}: local overlay present; no tracked PR — review sunset"
      echo "    See reticulum-sidecar/patches/README.md (sunset when upstream lands)."
      continue
    fi
    local state
    state="$(github_pr_state "${repo}" "${pr}")"
    case "${state}" in
      merged)
        if [ "${patch_present}" -eq 1 ]; then
          warn_box "${label} (Ratspeak overlay)" "local patch" "upstream MERGED" "${url}"
          echo "  Reason tracked: ${repo}#${pr} merged — remove ${file} and drop apply steps"
          echo "    (clone-ratspeak-stack.sh / ensure-rsReticulum-patches.sh / apply-*.sh)."
          has_ratspeak_warning=1
          HAS_WARNING=1
        else
          echo "  ${label}: patch absent and ${repo}#${pr} merged — drop entry from RATSPEAK_PATCH_ENTRIES."
        fi
        ;;
      open)
        if [ "${patch_present}" -eq 1 ]; then
          echo "  ${label}: upstream PR still open — ${url}"
        else
          warn_box "${label} (Ratspeak overlay)" "patch absent" "PR still open" "${url}"
          echo "  Reason tracked: ${repo}#${pr} open but ${patch_base} missing — restore overlay or drop entry."
          has_ratspeak_warning=1
          HAS_WARNING=1
        fi
        ;;
      closed)
        # Still warn when the .patch is already gone so closed-without-merge stays visible
        # until sunset is confirmed and the entry is dropped from RATSPEAK_PATCH_ENTRIES.
        warn_box "${label} (Ratspeak overlay)" "local patch" "PR closed (not merged?)" "${url}"
        if [ "${patch_present}" -eq 1 ]; then
          echo "  Reason tracked: ${repo}#${pr} closed without merge — verify overlay still needed."
        else
          echo "  Reason tracked: ${repo}#${pr} closed without merge; ${patch_base} already absent —"
          echo "    confirm sunset (or restore overlay), then drop entry from RATSPEAK_PATCH_ENTRIES."
        fi
        has_ratspeak_warning=1
        HAS_WARNING=1
        ;;
      *)
        # Unknown PR state (gh/network unavailable). Still warn when the tracked
        # overlay file is missing so ratspeak-patches-only cannot report clean.
        if [ "${patch_present}" -eq 0 ]; then
          warn_box "${label} (Ratspeak overlay)" "patch absent" "PR state unknown" "${url}"
          echo "  ${label}: ${patch_base} missing and could not query ${repo}#${pr} — restore overlay or verify sunset."
          has_ratspeak_warning=1
          HAS_WARNING=1
        else
          echo "  ${label}: could not query ${repo}#${pr} (install gh or check network) — ${url}"
        fi
        ;;
    esac
  done

  if [ "${has_ratspeak_warning}" -eq 0 ]; then
    echo '  Ratspeak overlay check complete (no merge-ready removals detected).'
  fi
}

# GET GitHub API path (gh preferred, curl fallback). Body on stdout.
# Exit 0 = body (may be empty), exit 2 = rate-limit payload detected (empty body).
# Callers must handle exit 2 in the parent shell (command substitution drops side effects).
github_api_get() {
  local api_path="$1"
  local body=''
  if command -v gh > /dev/null 2>&1; then
    body="$(gh api "${api_path}" 2> /dev/null || true)"
  elif command -v curl > /dev/null 2>&1; then
    # Do not use curl -f: rate-limit JSON lives on non-2xx and must be inspectable.
    local resp
    resp="$(
      curl -sSL \
        -H 'Accept: application/vnd.github+json' \
        -H 'User-Agent: mesh-client-update' \
        -w $'\n%{http_code}' \
        "https://api.github.com/${api_path}" 2> /dev/null || true
    )"
    # Strip trailing HTTP status line written by -w; keep error JSON body for detection.
    body="${resp%$'\n'*}"
  else
    printf ''
    return 0
  fi
  if [[ -n "${body}" ]] && printf '%s' "${body}" | grep -qiE 'rate limit exceeded|API rate limit|secondary rate limit'; then
    printf ''
    return 2
  fi
  printf '%s' "${body}"
  return 0
}

warn_github_api_rate_limit_once() {
  if [[ "${GITHUB_API_RATE_LIMIT_WARNED:-0}" != '1' ]]; then
    echo -e "  ${YELLOW}GitHub API rate limit:${NC} further Ratspeak upstream checks may be incomplete (retry later or use authenticated gh)." >&2
    GITHUB_API_RATE_LIMIT_WARNED=1
    HAS_WARNING=1
  fi
}

# Verify a GitHub repository is readable (not renamed, deleted, or inaccessible).
# Exit status: 0 = accessible, 1 = unavailable/unknown, 2 = GitHub API rate limit.
github_repo_accessible() {
  local repo="$1" json='' api_rc=0 node_rc=0
  json="$(github_api_get "repos/${repo}")" || api_rc=$?
  if [ "${api_rc}" -eq 2 ]; then
    return 2
  fi
  if [ "${api_rc}" -ne 0 ] || [ -z "${json}" ]; then
    return 1
  fi
  printf '%s' "${json}" | node -e '
let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { s += c; });
process.stdin.on("end", () => {
  let j;
  try {
    j = JSON.parse(s);
  } catch {
    process.exit(1);
  }
  if (!j || typeof j !== "object" || Array.isArray(j) || j.message === "Not Found") {
    process.exit(1);
  }
  if (typeof j.full_name !== "string" && typeof j.id !== "number") {
    process.exit(1);
  }
  process.exit(0);
});
' 2> /dev/null
  node_rc=$?
  if [ "${node_rc}" -eq 0 ]; then
    return 0
  fi
  return 1
}

# Latest release summary: "tag|published_at|first_body_line|four" or empty for a
# verified "Not Found". Exit status: 0 = verified (possibly empty), 1 = lookup/parse
# failure, 2 = GitHub API rate limit. four is 1 when the published release body
# mentions Four in a Row. /releases/latest ignores drafts/prereleases.
github_latest_release_summary() {
  local repo="$1"
  local json='' out=''
  local api_rc=0 node_rc=0
  json="$(github_api_get "repos/${repo}/releases/latest")" || api_rc=$?
  if [ "${api_rc}" -eq 2 ]; then
    return 2
  fi
  if [ "${api_rc}" -ne 0 ] || [ -z "${json}" ]; then
    return 1
  fi
  out="$(
    printf '%s' "${json}" | node -e '
let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { s += c; });
process.stdin.on("end", () => {
  let j;
  try {
    j = JSON.parse(s);
  } catch {
    process.exit(1);
  }
  if (j && j.message === "Not Found") {
    process.stdout.write("");
    return;
  }
  if (!j || typeof j !== "object" || Array.isArray(j) || (!j.tag_name && !j.name)) {
    process.exit(1);
  }
  const tag = String(j.tag_name || j.name || "").replace(/\|/g, "/");
  const published = String(j.published_at || "").slice(0, 10);
  const rawBody = String(j.body || "");
  const body = rawBody.split(/\r?\n/).find((l) => l.trim()) || "";
  const first = body
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\|/g, "/")
    .slice(0, 120);
  const four = /four[\s_-]*in[\s_-]*a[\s_-]*row/i.test(rawBody) ? "1" : "0";
  process.stdout.write(`${tag}|${published}|${first}|${four}`);
});
' 2> /dev/null
  )" || node_rc=$?
  if [ "${node_rc}" -ne 0 ]; then
    return 1
  fi
  if [ -z "${out}" ]; then
    # GitHub returns "Not Found" both for a repo without releases and for a
    # renamed/deleted/inaccessible repo. Verify access before treating it as
    # verified absence so pinned upstreams cannot look current by mistake.
    local access_rc=0
    github_repo_accessible "${repo}" || access_rc=$?
    if [ "${access_rc}" -ne 0 ]; then
      return "${access_rc}"
    fi
  fi
  printf '%s' "${out}"
  return 0
}

# Latest commit SHA that touched path, or empty for a verified empty history.
# Exit status: 0 = verified (possibly empty), 1 = lookup/parse failure, 2 = rate limit.
github_file_latest_commit() {
  local repo="$1" file_path="$2"
  local json='' out=''
  local api_rc=0 node_rc=0
  json="$(github_api_get "repos/${repo}/commits?path=${file_path}&per_page=1")" || api_rc=$?
  if [ "${api_rc}" -eq 2 ]; then
    return 2
  fi
  if [ "${api_rc}" -ne 0 ] || [ -z "${json}" ]; then
    return 1
  fi
  out="$(
    printf '%s' "${json}" | node -e '
let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { s += c; });
process.stdin.on("end", () => {
  let j;
  try {
    j = JSON.parse(s);
  } catch {
    process.exit(1);
  }
  if (!Array.isArray(j)) {
    process.exit(1);
  }
  if (j.length === 0) {
    process.stdout.write("");
    return;
  }
  if (!j[0] || !j[0].sha) {
    process.exit(1);
  }
  process.stdout.write(String(j[0].sha).replace(/\|/g, ""));
});
' 2> /dev/null
  )" || node_rc=$?
  if [ "${node_rc}" -ne 0 ]; then
    return 1
  fi
  printf '%s' "${out}"
  return 0
}

# 1 if GitHub compare base...head mentions Four in a Row; else 0.
github_compare_mentions_four_in_a_row() {
  local repo="$1" base="$2" head="$3"
  local json=''
  local api_rc=0
  json="$(github_api_get "repos/${repo}/compare/${base}...${head}")" || api_rc=$?
  if [ "${api_rc}" -eq 2 ]; then
    warn_github_api_rate_limit_once
    echo '0'
    return 0
  fi
  if [ -z "${json}" ]; then
    echo '0'
    return 0
  fi
  printf '%s' "${json}" | node -e '
let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { s += c; });
process.stdin.on("end", () => {
  try {
    const j = JSON.parse(s);
    const files = Array.isArray(j.files) ? j.files : [];
    const hay = files
      .map((f) => `${f.filename || ""}\n${f.patch || ""}`)
      .join("\n");
    process.stdout.write(/four[\s_-]*in[\s_-]*a[\s_-]*row/i.test(hay) ? "1" : "0");
  } catch {
    process.stdout.write("0");
  }
});
' 2> /dev/null || echo '0'
}

# Compare published release tags (strip a leading v; case-insensitive).
release_refs_equal() {
  node -e '
const norm = (t) => String(t).trim().replace(/^v/i, "").toLowerCase();
const a = norm(process.argv[1]);
const b = norm(process.argv[2]);
process.exit(a && b && a === b ? 0 : 1);
' "$1" "$2" 2> /dev/null
}

# Compare git SHAs (lowercase hex; prefix match allowed).
commit_shas_equal() {
  node -e '
const norm = (s) => String(s).toLowerCase().replace(/[^0-9a-f]/g, "");
const a = norm(process.argv[1]);
const b = norm(process.argv[2]);
if (!a || !b) process.exit(1);
process.exit(a === b || a.startsWith(b) || b.startsWith(a) ? 0 : 1);
' "$1" "$2" 2> /dev/null
}

# Curated release watch + known org repos (keep in sync when adopting new ratspeak libs).
# Format: "owner/repo|stub-kind-or-empty|display-label|reviewed-ref"
# reviewed-ref: last published GitHub Release tag we reviewed, or
#   file:<path>@<sha> for repos without releases (vendored file commit).
#   Empty = no published release expected yet; tags/main/RCs are ignored.
# stub-kind: games → warn while mesh-client still has sidecar stubs only.
# stub-kind: games-parity → warn only when a published release is newer than reviewed-ref.
# (voice/games stubs cleared after lxst-telephony / lrgp-rs integration; empty stub = informational.)
RATSPEAK_RELEASE_WATCH_ENTRIES=(
  'ratspeak/rsLXST||rsLXST voice (lxst-telephony)|v0.6.0'
  'ratspeak/lrgp-rs||lrgp-rs games (LRGP)|v0.4.3'
  'ratspeak/Ratspeak|games-parity|Ratspeak client (review Games tab parity)|v2.0.2'
  'ratspeak/LXMFace||LXMFace identicons (vendored in renderer)|file:js/lxmface.js@d1af21c4f4d1c2250991b7fe02a23898fe054851'
  # Identity vault is refreshed from the latest ratspeak/ratspeak-core release by
  # scripts/sync-ratspeak-releases.mjs during `pnpm run update` — no file: watch.
)

# Non-Ratspeak vendored upstreams (same file:<path>@<sha> reviewed-ref format).
# Protocol + language packs: https://github.com/mecp-org/MECP (default branch main).
# Reference engine lives in https://github.com/mecp-org/mecp-app — mesh-client's
# freetext decode is intentionally ahead of mecp-app until that engine implements
# MECP 1.4.1 §6.1 patterns (R03 decimal-fraction rejection + envelope); bump the engine pin when re-syncing from mecp-app.
MECP_UPSTREAM_WATCH_ENTRIES=(
  'mecp-org/mecp-app||MECP engine (vendored in renderer)|file:engine/src@59090c8d157754216261018aba1bdae61c28184d'
  'mecp-org/MECP||MECP language packs (vendored in renderer)|file:languages@c69da17cc8c9dd6bd70f5abefd690cf3682cf2a9'
  'mecp-org/MECP||MECP freetext patterns (vendored in renderer)|file:freetext@75a8e3d81f09bdb816309244f60cc98e16d6da8b'
)

# MeshCom firmware wire contract (no npm SDK). Format matches RATSPEAK_RELEASE_WATCH_ENTRIES.
# On newer tag: review extudp_functions.cpp, phone_commands.cpp, ble_phone_frame.h, country
# profiles, EXTUDP JSON; update golden fixtures / meshcomCountryProfiles.ts; bump reviewed-ref.
MESHCOM_UPSTREAM_WATCH_ENTRIES=(
  'icssw-org/MeshCom-Firmware||MeshCom firmware (EXTUDP/BLE/serial wire)|v4.41a.12.20.P'
)

# MeshCore companion firmware published releases (the repo marks companion-vX.Y.Z as Latest;
# repeater-v* and room-server-v* point at the same commit). Keep the reviewed-ref at the last
# version whose BLE/serial wire, CLI, telemetry push, credentials and board asset set were checked.
MESHCORE_UPSTREAM_WATCH_ENTRIES=(
  'meshcore-dev/MeshCore||MeshCore companion firmware (wire, CLI, telemetry, boards)|companion-v1.19.0'
)

# rngit-rs (Git over Reticulum) client/host embedded in the Reticulum sidecar.
# Track the latest published GitHub Release. On a newer release: bump the rngit
# tag/version in reticulum-sidecar/Cargo.toml, check its Cargo.toml rsReticulum
# rev resolves to RS_RETICULUM_PIN, review protocol/Cargo changes, run sidecar
# full-feature clippy/tests, update docs/licenses, then bump reviewed-ref.
RNGIT_UPSTREAM_WATCH_ENTRIES=(
  'rettui-dev/rngit-rs||rngit-rs (Git over Reticulum)|v0.5.0'
)

# Open MECP upstream PRs carried locally ahead of the languages pin.
# Format: "github-owner/repo|pr-number|display-label|review-url"
# When PR merges: re-vendor languages/, bump MECP_UPSTREAM_WATCH_ENTRIES file:languages@sha, drop entry.
# Empty: M16 (#5) merged and already present in vendored languages/.
MECP_PR_WATCH_ENTRIES=(
)

RATSPEAK_KNOWN_ORG_REPOS=(
  '.github'
  'LXMFace'
  'Ratspeak'
  'lrgp-py'
  'lrgp-rs'
  'microReticulum'
  'ratkey'
  'rathole'
  'ratspeak-agent'
  'ratspeak-core'
  'ratspeak-docs'
  'ratspeak-handheld'
  'ratspeak-website'
  'revanity-go'
  'rsCardputer'
  'rsDeck'
  'rsLXMF'
  'rsLXMFLite'
  'rsLXST'
  'rsPager'
  'rsReticulum'
  'rsReticulumLite'
)

print_ratspeak_upstream_catalog() {
  local entry
  echo 'RATSPEAK_RELEASE_WATCH_ENTRIES:'
  for entry in "${RATSPEAK_RELEASE_WATCH_ENTRIES[@]}"; do
    echo "  ${entry}"
  done
  echo 'RATSPEAK_KNOWN_ORG_REPOS:'
  for entry in "${RATSPEAK_KNOWN_ORG_REPOS[@]}"; do
    echo "  ${entry}"
  done
  echo 'MECP_UPSTREAM_WATCH_ENTRIES:'
  for entry in "${MECP_UPSTREAM_WATCH_ENTRIES[@]}"; do
    echo "  ${entry}"
  done
  echo 'MECP_PR_WATCH_ENTRIES:'
  for entry in "${MECP_PR_WATCH_ENTRIES[@]}"; do
    echo "  ${entry}"
  done
  echo 'MESHCOM_UPSTREAM_WATCH_ENTRIES:'
  for entry in "${MESHCOM_UPSTREAM_WATCH_ENTRIES[@]}"; do
    echo "  ${entry}"
  done
  echo 'MESHCORE_UPSTREAM_WATCH_ENTRIES:'
  for entry in "${MESHCORE_UPSTREAM_WATCH_ENTRIES[@]}"; do
    echo "  ${entry}"
  done
  echo 'RNGIT_UPSTREAM_WATCH_ENTRIES:'
  for entry in "${RNGIT_UPSTREAM_WATCH_ENTRIES[@]}"; do
    echo "  ${entry}"
  done
}

# Shared file:<path>@<sha> watch used by Ratspeak + MECP vendored upstreams.
# Returns: 0 = current/skipped, 2 = drift warning emitted, 1 = not a file: ref.
check_vendored_file_watch_entry() {
  local repo="$1" label="$2" reviewed="$3"
  local file_spec file_path file_sha latest_sha latest_rc=0 short_pin short_latest

  if [[ "${reviewed}" != file:* ]]; then
    return 1
  fi
  file_spec="${reviewed#file:}"
  file_path="${file_spec%@*}"
  file_sha="${file_spec##*@}"
  if [ -z "${file_path}" ] || [ -z "${file_sha}" ] || [ "${file_path}" = "${file_spec}" ]; then
    return 0
  fi
  latest_sha="$(github_file_latest_commit "${repo}" "${file_path}")" || latest_rc=$?
  if [ "${latest_rc}" -eq 2 ]; then
    warn_github_api_rate_limit_once
  fi
  if [ "${latest_rc}" -ne 0 ]; then
    short_pin="${file_sha:0:12}"
    echo "  ${label}: could not verify ${file_path} changes (reviewed ${short_pin})"
    warn_box "${label}" "${short_pin}" "lookup failed" "https://github.com/${repo}/commits?path=${file_path}"
    echo "  Reason tracked: could not query commits for vendored ${file_path} — verify GitHub access and re-run"
    HAS_WARNING=1
    return 2
  fi
  if [ -z "${latest_sha}" ]; then
    return 0
  fi
  short_pin="${file_sha:0:12}"
  short_latest="${latest_sha:0:12}"
  if commit_shas_equal "${latest_sha}" "${file_sha}"; then
    echo "  ${label}: ${file_path} @ ${short_pin} (reviewed; current)"
    return 0
  fi
  warn_box "${label}" "${short_pin}" "${short_latest}" \
    "https://github.com/${repo}/commits?path=${file_path}"
  echo "  Reason tracked: vendored ${file_path} changed — compare with mesh-client vendored copy"
  HAS_WARNING=1
  return 2
}

check_mecp_upstream() {
  local entry repo stub label reviewed
  local has_upstream_warning=0
  local file_rc

  echo ''
  echo 'Checking MECP upstream vendored engine/languages...'

  for entry in "${MECP_UPSTREAM_WATCH_ENTRIES[@]}"; do
    IFS='|' read -r repo stub label reviewed <<< "${entry}"
    file_rc=0
    check_vendored_file_watch_entry "${repo}" "${label}" "${reviewed}" || file_rc=$?
    if [ "${file_rc}" -eq 2 ]; then
      has_upstream_warning=1
    fi
  done

  if [ "${has_upstream_warning}" -eq 0 ]; then
    echo '  MECP upstream watch complete (reviewed baselines current).'
  fi
}

# Warn when crates.io btleplug is newer than reticulum-sidecar Windows pin (btleplug_win).
# Non-Windows LoRa GATT stays on 0.11 (rsReticulum ObjC class conflict). rns-interface may
# exact-pin the same 0.13.x — bump via overlay (rsReticulum-btleplug-*.patch) until upstream floats.
check_btleplug_upstream() {
  local toml='reticulum-sidecar/Cargo.toml'
  local pinned latest
  local url='https://crates.io/crates/btleplug'

  echo ''
  echo 'Checking btleplug (Windows btleplug_win) on crates.io...'

  if [ ! -f "${toml}" ]; then
    echo '  reticulum-sidecar/Cargo.toml missing — skipping btleplug watch.'
    return 0
  fi
  if ! command -v cargo > /dev/null 2>&1; then
    echo '  cargo not on PATH — skipping btleplug watch.'
    return 0
  fi

  pinned="$(
    sed -n 's/^btleplug_win = { package = "btleplug", version = "\([^"]*\)".*/\1/p' "${toml}" | head -1
  )"
  if [ -z "${pinned}" ]; then
    echo '  btleplug_win pin not found in Cargo.toml — skipping.'
    return 0
  fi

  latest="$(cargo search btleplug --limit 1 2> /dev/null | sed -n 's/^btleplug = "\([^"]*\)".*/\1/p' | head -1)"
  if [ -z "${latest}" ]; then
    echo '  could not query crates.io for btleplug — skipping.'
    return 0
  fi

  if [ "${pinned}" = "${latest}" ]; then
    echo "  btleplug_win ${pinned} matches crates.io latest."
    return 0
  fi

  warn_box 'btleplug (btleplug_win)' "${pinned}" "${latest}" "${url}"
  echo '  Reason tracked: Windows LoRa GATT / shared rsReticulum BLE stack — bump Cargo.toml,'
  echo '  refresh rsReticulum exact-pin overlay if present, then cargo update -p btleplug@OLD --precise NEW.'
  HAS_WARNING=1
}

# Warn when a published MeshCom firmware release differs from reviewed-ref.
check_meshcom_upstream() {
  local entry repo stub label reviewed summary summary_rc tag published first four url
  local has_upstream_warning=0

  echo ''
  echo 'Checking MeshCom firmware published releases...'

  for entry in "${MESHCOM_UPSTREAM_WATCH_ENTRIES[@]}"; do
    IFS='|' read -r repo stub label reviewed <<< "${entry}"
    url="https://github.com/${repo}/releases"

    summary_rc=0
    summary="$(github_latest_release_summary "${repo}")" || summary_rc=$?
    if [ "${summary_rc}" -eq 2 ]; then
      warn_github_api_rate_limit_once
    fi
    if [ "${summary_rc}" -ne 0 ]; then
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: could not verify the published release (reviewed ${reviewed})"
        warn_box "${label}" "${reviewed}" "release lookup failed" "${url}"
        echo "  Reason tracked: could not query the latest MeshCom firmware release —"
        echo "    verify GitHub access and re-run, then review any new release before shipping."
      else
        echo "  ${label}: could not verify the published release"
      fi
      HAS_WARNING=1
      has_upstream_warning=1
      continue
    fi
    if [ -z "${summary}" ]; then
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: no published GitHub release (reviewed ${reviewed})"
      else
        echo "  ${label}: no published GitHub release"
      fi
      continue
    fi
    IFS='|' read -r tag published first four <<< "${summary}"
    if [ -n "${reviewed}" ] && release_refs_equal "${tag}" "${reviewed}"; then
      echo "  ${label}: ${tag} (${published}; reviewed; current)"
      continue
    fi
    echo "  ${label}: ${tag} (${published}) — ${first}"
    warn_box "${label}" "${reviewed:-none}" "${tag}" "${url}"
    echo "  Reason tracked: published release is newer than reviewed-ref ${reviewed:-none} —"
    echo "    review EXTUDP/BLE/serial wire (extudp_functions.cpp, phone_commands.cpp,"
    echo "    ble_phone_frame.h, country profiles), update fixtures / meshcomCountryProfiles.ts,"
    echo "    then bump MESHCOM_UPSTREAM_WATCH_ENTRIES reviewed-ref."
    has_upstream_warning=1
    HAS_WARNING=1
  done

  if [ "${has_upstream_warning}" -eq 0 ]; then
    echo '  MeshCom firmware watch complete (reviewed baselines current).'
  fi
}

# Warn when a published MeshCore companion firmware release differs from reviewed-ref.
check_meshcore_upstream() {
  local entry repo stub label reviewed summary summary_rc tag published first four url
  local has_upstream_warning=0

  echo ''
  echo 'Checking MeshCore companion firmware published releases...'

  for entry in "${MESHCORE_UPSTREAM_WATCH_ENTRIES[@]}"; do
    IFS='|' read -r repo stub label reviewed <<< "${entry}"
    url="https://github.com/${repo}/releases"

    summary_rc=0
    summary="$(github_latest_release_summary "${repo}")" || summary_rc=$?
    if [ "${summary_rc}" -eq 2 ]; then
      warn_github_api_rate_limit_once
    fi
    if [ "${summary_rc}" -ne 0 ]; then
      # A failed release lookup must never report the reviewed baseline as current.
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: could not verify the published release (reviewed ${reviewed})"
        warn_box "${label}" "${reviewed}" "release lookup failed" "${url}"
        echo "  Reason tracked: could not query the latest MeshCore companion release —"
        echo "    verify GitHub access and re-run, then review any new release before shipping."
      else
        echo "  ${label}: could not verify the published release"
      fi
      HAS_WARNING=1
      has_upstream_warning=1
      continue
    fi
    if [ -z "${summary}" ]; then
      # A readable repository with no Latest release still cannot verify a reviewed pin.
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: could not verify the published release (reviewed ${reviewed})"
        warn_box "${label}" "${reviewed}" "release lookup failed" "${url}"
        echo "  Reason tracked: no published GitHub release to compare against reviewed-ref ${reviewed} —"
        echo "    verify the upstream repository has a Latest release and re-run, then review any new release before shipping."
        HAS_WARNING=1
        has_upstream_warning=1
      else
        echo "  ${label}: no published GitHub release"
      fi
      continue
    fi
    IFS='|' read -r tag published first four <<< "${summary}"
    if [ -n "${reviewed}" ] && release_refs_equal "${tag}" "${reviewed}"; then
      echo "  ${label}: ${tag} (${published}; reviewed; current)"
      continue
    fi
    echo "  ${label}: ${tag} (${published}) — ${first}"
    warn_box "${label}" "${reviewed:-none}" "${tag}" "${url}"
    echo "  Reason tracked: MeshCore release is newer than reviewed-ref ${reviewed:-none} —"
    echo "    read the companion-v*/repeater-v*/room-server-v* release notes and diff"
    echo "    MyMesh.cpp / CommonCLI.* / ClientACL.* / SensorMesh.cpp / docs/cli_commands.md +"
    echo "    docs/companion_cli.md; update telemetry push, CLI settings, credentials and"
    echo "    DEVICE_FLASH_BOARDS asset prefixes; then bump the reviewed-ref."
    has_upstream_warning=1
    HAS_WARNING=1
  done

  if [ "${has_upstream_warning}" -eq 0 ]; then
    echo '  MeshCore firmware watch complete (reviewed baseline current).'
  fi
}

# Track open MECP upstream PRs whose language-pack changes are already vendored locally.
check_mecp_prs() {
  local entry repo pr label url state
  local has_mecp_pr_warning=0

  if [ "${#MECP_PR_WATCH_ENTRIES[@]}" -eq 0 ]; then
    return 0
  fi

  echo ''
  echo 'Checking MECP upstream PRs (local languages may be ahead of pin)...'

  for entry in "${MECP_PR_WATCH_ENTRIES[@]}"; do
    IFS='|' read -r repo pr label url <<< "${entry}"
    if [ -z "${pr}" ]; then
      echo "  ${label}: no PR number — drop stale entry from MECP_PR_WATCH_ENTRIES"
      continue
    fi
    state="$(github_pr_state "${repo}" "${pr}")"
    case "${state}" in
      open)
        echo "  ${label}: upstream PR still open — ${url}"
        echo "    Local languages may diverge from MECP_UPSTREAM_WATCH_ENTRIES pin until merge."
        ;;
      merged)
        warn_box "${label} (MECP upstream PR)" "local ahead of pin" "upstream MERGED" "${url}"
        echo "  Reason tracked: ${repo}#${pr} merged — re-vendor languages/,"
        echo "    bump MECP_UPSTREAM_WATCH_ENTRIES file:languages@sha, drop entry from MECP_PR_WATCH_ENTRIES."
        has_mecp_pr_warning=1
        HAS_WARNING=1
        ;;
      closed)
        warn_box "${label} (MECP upstream PR)" "local change present" "PR closed (not merged?)" "${url}"
        echo "  Reason tracked: ${repo}#${pr} closed without merge — keep local code or revert;"
        echo "    then drop entry from MECP_PR_WATCH_ENTRIES."
        has_mecp_pr_warning=1
        HAS_WARNING=1
        ;;
      *)
        echo "  ${label}: could not query ${repo}#${pr} (install gh or check network) — ${url}"
        ;;
    esac
  done

  if [ "${has_mecp_pr_warning}" -eq 0 ]; then
    echo '  MECP PR watch complete.'
  fi
}

# Warn when the latest published rngit-rs GitHub Release differs from reviewed-ref.
check_rngit_upstream() {
  local entry repo stub label reviewed summary summary_rc tag published first four url
  local has_upstream_warning=0
  echo ''
  echo 'Checking rngit-rs upstream published releases...'
  for entry in "${RNGIT_UPSTREAM_WATCH_ENTRIES[@]}"; do
    IFS='|' read -r repo stub label reviewed <<< "${entry}"
    url="https://github.com/${repo}/releases"
    summary_rc=0
    summary="$(github_latest_release_summary "${repo}")" || summary_rc=$?
    if [ "${summary_rc}" -eq 2 ]; then
      warn_github_api_rate_limit_once
    fi
    if [ "${summary_rc}" -ne 0 ]; then
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: could not verify the published release (reviewed ${reviewed})"
        warn_box "${label}" "${reviewed}" "release lookup failed" "${url}"
        echo "  Reason tracked: could not query the latest rngit-rs release —"
        echo "    verify GitHub access and re-run, then review any new release before bumping the pin."
      else
        echo "  ${label}: could not verify the published release"
      fi
      HAS_WARNING=1
      has_upstream_warning=1
      continue
    fi
    if [ -z "${summary}" ]; then
      # A readable repository with no Latest release still cannot verify a reviewed pin.
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: could not verify the published release (reviewed ${reviewed})"
        warn_box "${label}" "${reviewed}" "release lookup failed" "${url}"
        echo "  Reason tracked: no published GitHub release to compare against reviewed-ref ${reviewed} —"
        echo "    verify the upstream repository has a Latest release and re-run, then review any new release before shipping."
        HAS_WARNING=1
        has_upstream_warning=1
      else
        echo "  ${label}: no published GitHub release"
      fi
      continue
    fi
    IFS='|' read -r tag published first four <<< "${summary}"
    if [ -n "${reviewed}" ] && release_refs_equal "${tag}" "${reviewed}"; then
      echo "  ${label}: ${tag} (${published}; reviewed; current)"
      continue
    fi
    echo "  ${label}: ${tag} (${published}) — ${first}"
    warn_box "${label}" "${reviewed:-none}" "${tag}" "${url}"
    echo "  Reason tracked: rngit-rs published release ${tag} is newer than reviewed-ref ${reviewed:-none} —"
    echo "    bump reticulum-sidecar/Cargo.toml rngit tag/version, verify its Cargo.toml rsReticulum rev"
    echo "    resolves to RS_RETICULUM_PIN, review protocol/Cargo changes, run sidecar full-feature"
    echo "    clippy/tests, update docs/credits/licenses, then bump RNGIT_UPSTREAM_WATCH_ENTRIES reviewed-ref."
    has_upstream_warning=1
    HAS_WARNING=1
  done
  if [ "${has_upstream_warning}" -eq 0 ]; then
    echo '  rngit-rs upstream watch complete (reviewed baseline current).'
  fi
}

# Surface new Ratspeak library releases and brand-new org repos for reviewed pin updates.
# Warn only when a published GitHub Release (or vendored file commit) differs from reviewed-ref.
check_ratspeak_upstream() {
  local has_upstream_warning=0
  local entry repo stub label reviewed summary summary_rc tag published first four url
  local file_spec file_path file_sha latest_sha short_pin short_latest cmp_four

  echo ''
  echo 'Checking Ratspeak upstream published releases and new org repos...'
  echo '  (tags/main/RCs without a GitHub Release are ignored; stack SHAs refresh via sync-ratspeak-releases.mjs)'

  for entry in "${RATSPEAK_RELEASE_WATCH_ENTRIES[@]}"; do
    IFS='|' read -r repo stub label reviewed <<< "${entry}"
    url="https://github.com/${repo}/releases"

    if [[ "${reviewed}" == file:* ]]; then
      local file_rc=0
      check_vendored_file_watch_entry "${repo}" "${label}" "${reviewed}" || file_rc=$?
      if [ "${file_rc}" -eq 2 ]; then
        has_upstream_warning=1
      fi
      continue
    fi

    summary_rc=0
    summary="$(github_latest_release_summary "${repo}")" || summary_rc=$?
    if [ "${summary_rc}" -eq 2 ]; then
      warn_github_api_rate_limit_once
    fi
    if [ "${summary_rc}" -ne 0 ]; then
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: could not verify the published release (reviewed ${reviewed})"
        warn_box "${label}" "${reviewed}" "release lookup failed" "${url}"
        echo "  Reason tracked: could not query the latest Ratspeak release —"
        echo "    verify GitHub access and re-run, then review any new release before bumping the pin."
      else
        echo "  ${label}: could not verify the published release"
      fi
      HAS_WARNING=1
      has_upstream_warning=1
      continue
    fi
    if [ -z "${summary}" ]; then
      if [ -n "${reviewed}" ]; then
        echo "  ${label}: no published GitHub release (reviewed ${reviewed})"
      else
        echo "  ${label}: no published GitHub release"
      fi
      continue
    fi
    IFS='|' read -r tag published first four <<< "${summary}"
    if [ -n "${reviewed}" ] && release_refs_equal "${tag}" "${reviewed}"; then
      echo "  ${label}: ${tag} (${published}; reviewed; current)"
      continue
    fi
    echo "  ${label}: ${tag} (${published}) — ${first}"
    warn_box "${label}" "${reviewed:-none}" "${tag}" "${url}"
    if [ "${stub}" = 'voice' ] || [ "${stub}" = 'games' ]; then
      echo "  Reason tracked: mesh-client still stubs this feature; review integrating ${repo} @ ${tag}"
    elif [ "${stub}" = 'games-parity' ]; then
      echo "  Reason tracked: compare Ratspeak Games tab with mesh-client:"
      echo "    crates/ratspeak-host/src/commands/games.rs"
      echo "    dashboard/static/js/games_tab.js"
      echo "    docs/reticulum-games-parity.md"
      cmp_four='0'
      if [ "${four}" != '1' ] && [ -n "${reviewed}" ]; then
        cmp_four="$(github_compare_mentions_four_in_a_row "${repo}" "${reviewed}" "${tag}")"
      fi
      if [ "${four}" = '1' ] || [ "${cmp_four}" = '1' ]; then
        echo "  This published release includes Four in a Row — update Games UI + docs/reticulum-games-parity.md"
      fi
    else
      echo "  Reason tracked: published release is newer than reviewed-ref ${reviewed:-none} — bump the pin after review"
    fi
    has_upstream_warning=1
    HAS_WARNING=1
  done

  local repos_json=''
  local repos_rc=0
  repos_json="$(github_api_get 'orgs/ratspeak/repos?per_page=100&sort=created&direction=desc')" || repos_rc=$?
  if [ "${repos_rc}" -eq 2 ]; then
    warn_github_api_rate_limit_once
  fi
  if [ -z "${repos_json}" ]; then
    echo '  Could not list ratspeak org repos (install gh or check network) — skip new-repo scan.'
  else
    local new_repos
    new_repos="$(
      printf '%s' "${repos_json}" | node -e '
const known = new Set(process.argv.slice(2));
let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { s += c; });
process.stdin.on("end", () => {
  try {
    const repos = JSON.parse(s);
    if (!Array.isArray(repos)) return;
    const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
    for (const r of repos) {
      const name = String(r.name || "");
      const created = Date.parse(r.created_at || "");
      if (!name || !Number.isFinite(created) || created < cutoff) continue;
      if (known.has(name)) continue;
      process.stdout.write(`${name}\t${String(r.created_at || "").slice(0, 10)}\t${r.html_url || ""}\n`);
    }
  } catch {
    // ignore parse errors
  }
});
' "${RATSPEAK_KNOWN_ORG_REPOS[@]}"
    )"
    if [ -n "${new_repos}" ]; then
      while IFS=$'\t' read -r name created url; do
        [ -n "${name}" ] || continue
        warn_box "ratspeak/${name} (new org repo)" "unknown" "created ${created}" "${url}"
        echo "  Reason tracked: created within ~90 days and not in RATSPEAK_KNOWN_ORG_REPOS — review for mesh-client use"
        has_upstream_warning=1
        HAS_WARNING=1
      done <<< "${new_repos}"
    else
      echo '  No unfamiliar ratspeak org repos created in the last ~90 days.'
    fi
  fi

  if [ "${has_upstream_warning}" -eq 0 ]; then
    echo '  Ratspeak upstream watch complete (reviewed baselines current; no new-repo warnings).'
  fi
}

if [ "${UPDATE_SH_TEST_HOOK:-}" = 'upstream-catalog-only' ]; then
  print_ratspeak_upstream_catalog
  exit 0
fi

# Test hook: exercise check_ratspeak_upstream (fake gh/curl via PATH).
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'upstream-check-only' ]; then
  HAS_WARNING=0
  check_ratspeak_upstream
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Test hook: exercise the reviewed-pin MeshCore and rngit-rs release watches.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'pinned-release-empty-only' ]; then
  HAS_WARNING=0
  check_meshcore_upstream
  check_rngit_upstream
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Test hook: exercise check_ratspeak_patches (fake gh via PATH; cwd may supply patches/).
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'ratspeak-patches-only' ]; then
  HAS_WARNING=0
  check_ratspeak_patches
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Test hook: exercise check_rngit_upstream with a controlled release summary.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'rngit-release-only' ]; then
  github_latest_release_summary() {
    if [ -n "${RNGIT_TEST_LATEST_RELEASE:-}" ]; then
      printf '%s' "${RNGIT_TEST_LATEST_RELEASE}"
      return 0
    fi
    return 1
  }
  HAS_WARNING=0
  check_rngit_upstream
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Test hook: exercise check_meshcore_upstream with an unverifiable release lookup.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'meshcore-unverified-only' ]; then
  github_latest_release_summary() { return 1; }
  HAS_WARNING=0
  check_meshcore_upstream
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Test hook: exercise check_meshcom_upstream with an unverifiable release lookup.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'meshcom-unverified-only' ]; then
  github_latest_release_summary() { return 1; }
  HAS_WARNING=0
  check_meshcom_upstream
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Test hook: exercise check_mecp_upstream with an unverifiable vendored-file lookup.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'mecp-unverified-only' ]; then
  github_file_latest_commit() { return 1; }
  HAS_WARNING=0
  check_mecp_upstream
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# Test hook: exercise check_mecp_prs (fake gh via PATH).
# Injects a sample entry so PR-state coverage does not depend on a live watch list.
if [ "${UPDATE_SH_TEST_HOOK:-}" = 'mecp-prs-only' ]; then
  HAS_WARNING=0
  MECP_PR_WATCH_ENTRIES=(
    'mecp-org/MECP|5|M16 medical supply drop|https://github.com/mecp-org/MECP/pull/5'
  )
  check_mecp_prs
  printf 'HAS_WARNING=%s\n' "${HAS_WARNING}"
  exit 0
fi

# --- Guard: must be project root ---
if [ ! -f "${LOCKFILE}" ]; then
  echo "Error: ${LOCKFILE} not found. Run this script from the project root." >&2
  exit 1
fi

# --- Packages to watch ---
# Format: "lockfile-key|display-name|review-url|tracking-reason"
WATCH_ENTRIES=(
  '@jsr/meshtastic__core|@meshtastic/core|https://www.npmjs.com/package/@meshtastic/core|Custom patch (clean BLE disconnect + Queue unhandled-rejection guard) + upstream may introduce breaking changes'
  '@jsr/meshtastic__transport-web-serial|@jsr/meshtastic__transport-web-serial|https://www.npmjs.com/package/@jsr/meshtastic__transport-web-serial|Custom patch (USB serial clean disconnect)'
  '@jsr/meshtastic__protobufs|@meshtastic/protobufs|https://github.com/meshtastic/protobufs/tags|Schema drift: new enum values (regions, presets, hardware models) and messages need UI + decode review'
  '@jsr/meshtastic__transport-http|@meshtastic/transport-http|https://www.npmjs.com/package/@jsr/meshtastic__transport-http|HTTP transport for Meshtastic; upstream may introduce breaking changes'
  '@liamcottle/meshcore.js|@liamcottle/meshcore.js|https://www.npmjs.com/package/@liamcottle/meshcore.js|Custom patch (protocol fixes) + upstream may introduce breaking changes'
  '@michaelhart/meshcore-decoder|@michaelhart/meshcore-decoder|https://www.npmjs.com/package/@michaelhart/meshcore-decoder|MeshCore packet decoding; wire-format changes affect Sniffer/diagnostics'
  'usb|usb|https://www.npmjs.com/package/usb|Custom patch (macOS C++17 std compat)'
  'readable-stream|readable-stream|https://www.npmjs.com/package/readable-stream|Custom patch (bundler process/ path compat)'
  'debug|debug|https://www.npmjs.com/package/debug|Custom patch (inlined ms/humanize for bundler compat)'
  'mqtt-packet|mqtt-packet|https://www.npmjs.com/package/mqtt-packet|Custom patch (reject oversized inbound MQTT packets before buffering)'
  'eslint-plugin-jsx-a11y|eslint-plugin-jsx-a11y|https://www.npmjs.com/package/eslint-plugin-jsx-a11y|Custom patch (minimatch@11 named export compat for GHSA-g3hv-75wg-m249 floor)'
  'motion-dom|motion-dom|https://github.com/motiondivision/motion|Custom patch (prevent rAF-gated unmount retention leak in MotionNode/VisualElement/MotionValue)'
)

# --- Snapshot old versions ---
echo 'Snapshotting current dependency versions...'
KEYS=()
DISPLAYS=()
URLS=()
REASONS_TEXT=()
OLDS=()
idx=0
for entry in "${WATCH_ENTRIES[@]}"; do
  IFS='|' read -r key display url reason <<< "$entry"
  KEYS[idx]="$key"
  DISPLAYS[idx]="$display"
  URLS[idx]="$url"
  REASONS_TEXT[idx]="$reason"
  ver="$(get_version "$key")"
  OLDS[idx]="$ver"
  echo "  ${display} = ${ver}  (${reason})"
  idx=$((idx + 1))
done

OLD_RUSTC="$(get_rustc_version)"
if [ -n "${OLD_RUSTC}" ]; then
  echo "  rustc = ${OLD_RUSTC}"
fi

# --- Run updates ---
echo ''
sync_pnpm_version

echo ''
echo 'Running pnpm update...'
pnpm update

echo ''
echo 'Running pnpm dedupe...'
pnpm dedupe

echo ''
echo 'Running pnpm install...'
pnpm install

echo ''
echo 'Running pnpm prune...'
pnpm prune

echo ''
sync_flatpak_electron

HAS_WARNING=0

echo ''
update_rust_toolchain
NEW_RUSTC="$(get_rustc_version)"
if [ -n "${OLD_RUSTC}" ] && [ -n "${NEW_RUSTC}" ] && [ "${OLD_RUSTC}" != "${NEW_RUSTC}" ]; then
  warn_box 'rustc (rustup/brew)' "${OLD_RUSTC}" "${NEW_RUSTC}" 'https://rustup.rs/'
  echo '  Reason tracked: Reticulum sidecar toolchain — run pnpm run reticulum:sidecar:build if rebuild failed'
  HAS_WARNING=1
fi

rebuild_reticulum_sidecar

# --- Detect and warn on watched pnpm packages ---
for i in "${!KEYS[@]}"; do
  key="${KEYS[$i]}"
  display="${DISPLAYS[$i]}"
  url="${URLS[$i]}"
  reason="${REASONS_TEXT[$i]}"
  old="${OLDS[$i]}"
  new=$(get_version "$key")
  if [ -n "$old" ] && [ "$old" != "$new" ]; then
    warn_box "$display" "$old" "$new" "$url"
    echo "  Reason tracked: ${reason}"
    HAS_WARNING=1
  fi
done

check_pinned_majors
check_node_engine
check_audit_ignores
check_translation_upstream
check_ratspeak_patches
check_ratspeak_upstream
check_mecp_upstream
check_mecp_prs
check_meshcom_upstream
check_meshcore_upstream
check_rngit_upstream
check_btleplug_upstream

if [ "${HAS_WARNING}" -eq 0 ]; then
  echo 'No updates to watched packages — safe to proceed.'
fi
