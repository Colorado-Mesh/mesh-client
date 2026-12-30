#!/usr/bin/env node
/**
 * Canonical macOS install notice for the DMG and the GitHub Releases companion asset.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

/** Source notice bundled in repo and DMG. */
export const MACOS_INSTALL_NOTICE_SOURCE = path.join(
  projectRoot,
  'resources',
  'macos',
  'IMPORTANT-macOS-install.txt',
);

/** Finder label inside the DMG window. */
export const MACOS_DMG_NOTICE_NAME = 'IMPORTANT-Read-Me.txt';

/** GitHub Releases companion asset (sorts near macOS ZIP downloads). */
export const MACOS_RELEASE_ASSET_NAME = '00-READ-ME-BEFORE-EXTRACTING-macOS-ZIP.txt';

/**
 * @returns {string}
 */
export function readMacosInstallNoticeText() {
  return fs.readFileSync(MACOS_INSTALL_NOTICE_SOURCE, 'utf8');
}

/**
 * Copy the canonical notice into release/ for GitHub upload.
 * @param {string} [releaseDir]
 * @returns {string} absolute path to staged asset
 */
export function stageMacosInstallNoticeReleaseAsset(
  releaseDir = path.join(projectRoot, 'release'),
) {
  fs.mkdirSync(releaseDir, { recursive: true });
  const dest = path.join(releaseDir, MACOS_RELEASE_ASSET_NAME);
  fs.copyFileSync(MACOS_INSTALL_NOTICE_SOURCE, dest);
  return dest;
}
