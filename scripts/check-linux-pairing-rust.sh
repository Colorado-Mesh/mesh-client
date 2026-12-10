#!/usr/bin/env bash
# Cross-target `cargo check` for the Linux-only BlueZ pairing module.
#
# `linux_pairing.rs` is cfg'd to Linux + `gatt-ble`, so the normal sidecar check on macOS never
# compiles it (a type error in its tests reached PR CI once). The `gatt-bluez` feature enables
# only bluer, and `cargo check` does not link, so a stub `pkg-config` satisfies libdbus-sys'
# build probe without a Linux sysroot. Pre-commit runs this when the module or its feature set
# changes. Linux hosts already compile it in check:reticulum-sidecar.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIDECAR_DIR="${REPO_ROOT}/reticulum-sidecar"
TARGET=x86_64-unknown-linux-gnu

if ! command -v cargo > /dev/null 2>&1 || ! command -v rustup > /dev/null 2>&1; then
  echo "check:linux-pairing-rust: cargo/rustup not on PATH — skip" >&2
  exit 0
fi

if [ "$(uname -s 2> /dev/null || echo unknown)" = "Linux" ]; then
  echo "check:linux-pairing-rust: Linux host compiles the module in check:reticulum-sidecar — skip" >&2
  exit 0
fi

if ! rustup target list --installed | grep -qx "$TARGET"; then
  echo "check:linux-pairing-rust: $TARGET not installed — skip (run: rustup target add $TARGET)" >&2
  exit 0
fi

# `cargo check` type-checks without linking, so the dbus link flags never matter. Keep the fake
# pkg-config scoped to this process so it cannot affect a real build.
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/mesh-linux-pairing-check.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT
cat > "$TMP_DIR/pkg-config" << 'SH'
#!/bin/sh
case "$*" in
  *--modversion*) echo "1.14.10" ;;
  *--variable=*) echo "" ;;
  *) echo "-ldbus-1" ;;
esac
SH
chmod +x "$TMP_DIR/pkg-config"

cd "$SIDECAR_DIR"
PATH="$TMP_DIR:$PATH" PKG_CONFIG_ALLOW_CROSS=1 \
  cargo check --quiet --target "$TARGET" --features gatt-bluez --all-targets
