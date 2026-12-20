#!/bin/sh
# Electron2 BaseApp provides zypak-wrapper; Chromium binary comes from node_modules/electron.
set -eu

APP_ROOT=/app/lib/mesh-client
ELECTRON="${APP_ROOT}/electron/electron"
# package.json "main"; launch via "." from APP_ROOT
MAIN_REL=dist-electron/main/index.js

export TMPDIR="${XDG_RUNTIME_DIR:-/tmp}/app/${FLATPAK_ID:-org.coloradomesh.MeshClient}"
mkdir -p "$TMPDIR"
export CHROME_WRAPPER=/app/bin/mesh-client

for path in "$ELECTRON" "${APP_ROOT}/${MAIN_REL}" "${APP_ROOT}/package.json"; do
  if [ ! -e "$path" ]; then
    echo "mesh-client: missing ${path}" >&2
    exit 1
  fi
done

# VMware guests need vmwgfx/3D enabled in the VM (especially macOS hosts); see docs/troubleshooting.md.
# When vmwgfx is present but Mesa DRI fails in the Flatpak sandbox, auto software rendering.
# Bare-metal aarch64 and x86_64 use full GPU acceleration by default (same finish-args).
gpu_args=
if [ "${MESH_CLIENT_ENABLE_GPU:-}" != "1" ] && [ "${MESH_CLIENT_DISABLE_GPU:-}" != "0" ]; then
  case "${MESH_CLIENT_DISABLE_GPU:-}" in
    1) ;;
    *)
      # Check each DRM card uevent explicitly (avoid recursive grep over many cards).
      vmwgfx=0
      for uevent in /sys/class/drm/card*/device/uevent; do
        [ -f "$uevent" ] || continue
        if grep -Fq 'DRIVER=vmwgfx' "$uevent" 2> /dev/null; then
          vmwgfx=1
          break
        fi
      done
      if [ "$vmwgfx" = 1 ]; then
        export MESH_CLIENT_DISABLE_GPU=1
      fi
      ;;
  esac
fi
if [ "${MESH_CLIENT_DISABLE_GPU:-}" = "1" ]; then
  gpu_args=--disable-gpu
fi

electron_args=--disable-setuid-sandbox
if [ "${XDG_SESSION_TYPE:-}" = "wayland" ]; then
  electron_args="${electron_args} --ozone-platform-hint=wayland"
fi

# Containers and some homelab hosts run the app as uid 0. Chromium cannot create its
# sandbox there and Electron fatals ("Running as root without --no-sandbox"). Do NOT
# silently drop the renderer sandbox for that: the renderer fetches peer-controlled
# content (Nomad media), and the outer Flatpak sandbox still grants device, network,
# BlueZ, and scoped read-only Reticulum config access. Refuse, and require the
# documented explicit opt-in.
if [ "$(id -u)" = "0" ] && [ "${MESH_CLIENT_NO_SANDBOX:-}" != "1" ]; then
  echo "mesh-client: running as root — Chromium cannot create its sandbox." >&2
  echo "mesh-client: launch as a non-root user, or set MESH_CLIENT_NO_SANDBOX=1 to run" >&2
  echo "mesh-client: with the outer Flatpak sandbox only (renderer sandbox disabled)." >&2
  exit 1
fi

cd "$APP_ROOT"

# Explicit opt-in: single attempt with --no-sandbox (outer bubblewrap sandbox still active).
if [ "${MESH_CLIENT_NO_SANDBOX:-}" = "1" ]; then
  # shellcheck disable=SC2086
  exec zypak-wrapper "$ELECTRON" $gpu_args $electron_args --no-sandbox . "$@"
fi

retry_log="$(mktemp "${TMPDIR}/mesh-client-sandbox.XXXXXX")"
trap 'rm -f "$retry_log"' EXIT

# First attempt keeps the zypak/Chromium sandbox. On hosts blocking unprivileged user
# namespaces (Ubuntu 23.10+ AppArmor, etc.) Chromium fatals with "No usable sandbox!";
# retry once with --no-sandbox (same as scripts/start-electron.mjs fallback). The root
# fatal above is deliberately NOT retried — a root run must opt in explicitly.
# Capture exit code inside the else branch (in POSIX /bin/sh, $? after `fi` is always 0).
# shellcheck disable=SC2086
if zypak-wrapper "$ELECTRON" $gpu_args $electron_args . "$@" 2> "$retry_log"; then
  if [ -s "$retry_log" ]; then
    cat "$retry_log" >&2
  fi
  exit 0
else
  retry_code=$?
fi
if grep -q 'No usable sandbox!' "$retry_log"; then
  echo "mesh-client: host blocks user namespaces; retrying with --no-sandbox (outer Flatpak sandbox still active)" >&2
  rm -f "$retry_log"
  trap - EXIT
  # shellcheck disable=SC2086
  exec zypak-wrapper "$ELECTRON" $gpu_args $electron_args --no-sandbox . "$@"
fi
if [ -s "$retry_log" ]; then
  cat "$retry_log" >&2
fi
exit "$retry_code"
