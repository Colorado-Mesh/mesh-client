/**
 * Condensed download, install, and database guide for the top of GitHub release notes.
 * Built only from a validated tag and schema numbers; reads no files (CodeQL
 * `js/file-access-to-http`).
 */
import { trustedReleaseTag } from './github-release-version.mjs';
import { canonicalLinuxZipNames } from './rename-linux-zip-artifacts.mjs';
import { canonicalWinZipNames } from './rename-win-zip-artifacts.mjs';

const DOWNLOAD_BASE = 'https://github.com/Colorado-Mesh/mesh-client/releases/download';
const INSTALL_URL = 'https://colorado-mesh.github.io/mesh-client/install/';
const VERIFY_URL = 'https://colorado-mesh.github.io/mesh-client/verifying-releases/';
const MAC_ZIP_HELP_URL =
  'https://colorado-mesh.github.io/mesh-client/troubleshooting/#macos-library-not-loaded-squirrelframework-after-zip-extract';

/**
 * Release assets per platform and architecture. The first entry is recommended.
 * @param {string} version
 * @returns {Array<{ platform: string, x64: string[][], arm64: string[][] }>}
 */
function releaseDownloads(version) {
  const winZips = canonicalWinZipNames(version);
  const linuxZips = canonicalLinuxZipNames(version);
  const app = `Mesh-client-${version}`;
  const flatpak = 'org.coloradomesh.MeshClient.flatpak';
  return [
    {
      platform: 'Windows 10/11',
      x64: [
        ['Installer', `Mesh-client-Setup-${version}.exe`],
        ['Zip', winZips.x64],
      ],
      arm64: [
        ['Installer', `Mesh-client-Setup-${version}-arm64.exe`],
        ['Zip', winZips.arm64],
      ],
    },
    {
      platform: 'macOS 13+',
      x64: [
        ['DMG', `${app}.dmg`],
        ['Zip', `${app}-mac.zip`],
      ],
      arm64: [
        ['DMG', `${app}-arm64.dmg`],
        ['Zip', `${app}-arm64-mac.zip`],
      ],
    },
    {
      platform: 'Linux',
      x64: [
        ['AppImage', `${app}.AppImage`],
        ['deb', `mesh-client_${version}_amd64.deb`],
        ['rpm', `mesh-client-${version}.x86_64.rpm`],
        ['Flatpak', `${flatpak}-x86_64.flatpak`],
        ['Zip', linuxZips.x64],
      ],
      arm64: [
        ['AppImage', `${app}-arm64.AppImage`],
        ['deb', `mesh-client_${version}_arm64.deb`],
        ['rpm', `mesh-client-${version}.aarch64.rpm`],
        ['Flatpak', `${flatpak}-aarch64.flatpak`],
        ['Zip', linuxZips.arm64],
      ],
    },
  ];
}

/** @param {string} tag @returns {string} */
export function formatReleaseDownloadsMarkdown(tag) {
  const safeTag = trustedReleaseTag(tag);
  /** @param {string[][]} downloads */
  const cell = (downloads) =>
    downloads
      .map(([label, file], index) => {
        const link = `[${label}](${DOWNLOAD_BASE}/${safeTag}/${file})`;
        return index === 0 ? `**${link}**` : link;
      })
      .join(' · ');
  return [
    '### Downloads',
    '',
    '| | Intel/AMD (x86-64) | ARM (arm64, Apple Silicon) |',
    '| --- | --- | --- |',
    ...releaseDownloads(safeTag.slice(1)).map(
      (row) => `| **${row.platform}** | ${cell(row.x64)} | ${cell(row.arm64)} |`,
    ),
    '',
    'Windows and Linux zips need no install and update manually. ' +
      'Windows may show SmartScreen: More info, Run anyway. ' +
      `[Install help](${INSTALL_URL}) · [Verify downloads](${VERIFY_URL})`,
    '',
    '**macOS zip:** extract with [Keka](https://www.keka.io/en/) or `ditto -xk`. ' +
      '7-Zip and Finder can break the app ' +
      `(\`Squirrel.framework\` crash, see [troubleshooting](${MAC_ZIP_HELP_URL})).`,
  ].join('\n');
}

/**
 * @param {{ currSchema: number, prevSchema: number | null, prevTag: string | null }} opts
 * @returns {string}
 */
export function formatReleaseSchemaLine({ currSchema, prevSchema, prevTag }) {
  if (prevSchema == null || prevTag == null) {
    return `Database schema ${currSchema}. Couldn't compare with a previous release.`;
  }
  if (currSchema > prevSchema) {
    return (
      `**Database upgrade (${prevSchema} → ${currSchema}):** one-way. ` +
      "Older versions can't open the upgraded database. You'll be asked to confirm on first launch."
    );
  }
  if (currSchema < prevSchema) {
    return `Database schema ${currSchema} (${prevTag} used ${prevSchema}).`;
  }
  return `Database schema ${currSchema}, unchanged since ${prevTag}.`;
}
