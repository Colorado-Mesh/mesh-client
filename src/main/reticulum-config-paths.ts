import { dialog } from 'electron';
import fs from 'fs';
import os from 'os';

import { joinUnderRoot } from '../shared/pathUnderRoot';
import { canonicalizePath, isSameCanonicalPath, resolveAbsoluteFsPath } from './pathCanonical';
import { readUtf8FileBounded } from './reticulum-config-read';
import { sanitizeLogMessage } from './sanitize-log-message';

/** Platform-default rnsd config file paths (first existing wins). */
export function defaultReticulumConfigPaths(): string[] {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? joinUnderRoot(home, 'AppData', 'Roaming');
    return [
      joinUnderRoot(appData, 'Reticulum', 'config'),
      joinUnderRoot(appData, 'rsReticulum', 'config'),
    ];
  }
  return [
    joinUnderRoot(home, '.reticulum', 'config'),
    joinUnderRoot(home, '.config', 'rsReticulum', 'config'),
    joinUnderRoot(home, '.rsReticulum', 'config'),
  ];
}

export function readFirstExistingConfig(): { path: string | null; content: string | null } {
  for (const candidate of defaultReticulumConfigPaths()) {
    try {
      if (fs.existsSync(candidate)) {
        return { path: candidate, content: readUtf8FileBounded(candidate) };
      }
    } catch (e: unknown) {
      console.debug(
        '[main/reticulum-config-paths] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }
  return { path: null, content: null };
}

export async function showReticulumConfigImportDialog(): Promise<{
  path: string | null;
  content: string | null;
}> {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Reticulum config', extensions: ['config', 'ini', 'toml', 'txt', '*'] }],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { path: null, content: null };
  }
  const filePath = result.filePaths[0];
  try {
    return { path: filePath, content: readUtf8FileBounded(filePath) };
  } catch (e: unknown) {
    console.debug(
      '[main/reticulum-config-paths] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return { path: filePath, content: null };
  }
}

/** Pick a Nomad site root or pages directory for live watched hosting. */
export async function showNomadContentSourceDialog(): Promise<{
  canceled: boolean;
  path: string | null;
}> {
  const result = await dialog.showOpenDialog({
    title: 'Choose Nomad pages folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true, path: null };
  }
  const picked =
    canonicalizePath(result.filePaths[0]) ?? resolveAbsoluteFsPath(result.filePaths[0]);
  rememberNomadContentSourcePick(picked);
  return { canceled: false, path: picked };
}

/** Last directory returned by {@link showNomadContentSourceDialog} (capability allowlist). */
let lastPickedNomadContentSource: string | null = null;

/** Record a picker result so {@link isAllowedNomadContentSourcePath} can authorize apply. */
export function rememberNomadContentSourcePick(pickedPath: string): void {
  lastPickedNomadContentSource = canonicalizePath(pickedPath) ?? resolveAbsoluteFsPath(pickedPath);
}

/** Clear the picker allowlist (tests / logout). */
export function clearNomadContentSourcePick(): void {
  lastPickedNomadContentSource = null;
}

/**
 * True when `candidate` matches the last native folder-picker result.
 * Blocks arbitrary filesystem paths and rejects null/empty (watch folder required).
 * Uses realpath so a spoofed symlink cannot be mistaken for the picked directory
 * (exact-path match only — nested paths are not authorized).
 */
export function isAllowedNomadContentSourcePath(candidate: string | null): boolean {
  return isSameCanonicalPath(candidate, lastPickedNomadContentSource);
}

/** Sidecar HTTP path for Nomad content-source mutations (must not go through generic proxyPut). */
export const NOMAD_CONTENT_SOURCE_API_PATH = '/api/v1/nomadnetwork/serving/content-source';

/** Strip query string and trailing slashes without regex backtracking. */
export function normalizeNomadContentSourceApiPath(apiPath: string): string {
  const q = apiPath.indexOf('?');
  const withoutQuery = q === -1 ? apiPath : apiPath.slice(0, q);
  let end = withoutQuery.length;
  while (end > 0 && withoutQuery.charAt(end - 1) === '/') {
    end -= 1;
  }
  return withoutQuery.slice(0, end);
}

export function isNomadContentSourceApiPath(apiPath: string): boolean {
  const normalized = normalizeNomadContentSourceApiPath(apiPath);
  return (
    normalized === NOMAD_CONTENT_SOURCE_API_PATH ||
    normalized.endsWith('/nomadnetwork/serving/content-source')
  );
}
