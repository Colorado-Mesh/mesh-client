#!/usr/bin/env bash
# Install apt packages using only official Ubuntu sources. Hosted runners can
# carry unrelated third-party repositories (for example packages.microsoft.com)
# whose update failures must not block build or release dependencies.
set -euo pipefail

if [[ "$#" -eq 0 ]]; then
  echo "usage: $0 <package>..." >&2
  exit 2
fi

official_source=""
if [[ -f /etc/apt/sources.list.d/ubuntu.sources ]]; then
  official_source="/etc/apt/sources.list.d/ubuntu.sources"
elif [[ -f /etc/apt/sources.list ]]; then
  official_source="/etc/apt/sources.list"
else
  echo "ci-apt-install: no Ubuntu apt source list found" >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT
if [[ "${official_source}" == */ubuntu.sources ]]; then
  # Apt selects the deb822 parser from the .sources suffix; a bare temp file is
  # parsed as legacy one-line format and fails on "Types:" lines.
  tmp_source="${tmp_dir}/ubuntu.sources"
else
  tmp_source="${tmp_dir}/sources.list"
fi
cp "${official_source}" "${tmp_source}"
chmod 0644 "${tmp_source}"

apt_opts=(
  -o "Dir::Etc::sourcelist=${tmp_source}"
  -o "Dir::Etc::sourceparts=-"
  -o "APT::Get::List-Cleanup=0"
)

sudo apt-get "${apt_opts[@]}" update
sudo DEBIAN_FRONTEND=noninteractive apt-get "${apt_opts[@]}" install -y --no-install-recommends "$@"
