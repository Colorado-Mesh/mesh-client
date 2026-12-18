/**
 * Picker allowlist for rngit local paths (clone parent, artifact download dir,
 * host repositories folder). Mirrors `reticulum-remote-paths.ts`: a renderer
 * cannot pass arbitrary filesystem paths to the sidecar; every path must come
 * from the most recent corresponding native dialog.
 */
import path from 'node:path';

import { dialog } from 'electron';

import { canonicalizePath, isUnderCanonicalRoot } from './pathCanonical';

const allowedCloneParents = new Set<string>();
const allowedDownloadDirs = new Set<string>();
const allowedHostContentSources = new Set<string>();

function settlePickedDirectory(
  title: string,
  result: Electron.OpenDialogReturnValue,
  allowlist: Set<string>,
): { canceled: boolean; path: string | null } {
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true, path: null };
  }
  const picked = canonicalizePath(result.filePaths[0]) ?? path.resolve(result.filePaths[0]);
  allowlist.add(picked);
  return { canceled: false, path: picked };
}

export async function showRngitCloneParentDialog(): Promise<{
  canceled: boolean;
  path: string | null;
}> {
  const result = await dialog.showOpenDialog({
    title: 'Choose folder for cloned repositories',
    properties: ['openDirectory', 'createDirectory'],
  });
  return settlePickedDirectory('rngit clone parent', result, allowedCloneParents);
}

export async function showRngitSaveDirectoryDialog(): Promise<{
  canceled: boolean;
  path: string | null;
}> {
  const result = await dialog.showOpenDialog({
    title: 'Choose folder for downloaded release artifacts',
    properties: ['openDirectory', 'createDirectory'],
  });
  return settlePickedDirectory('rngit download dir', result, allowedDownloadDirs);
}

export async function showRngitHostContentSourceDialog(): Promise<{
  canceled: boolean;
  path: string | null;
}> {
  const result = await dialog.showOpenDialog({
    title: 'Choose rngit repositories folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  return settlePickedDirectory('rngit host content source', result, allowedHostContentSources);
}

export function isAllowedRngitCloneParent(candidate: string | null | undefined): boolean {
  if (!candidate?.trim()) return false;
  for (const root of allowedCloneParents) {
    if (isUnderCanonicalRoot(candidate, root)) return true;
  }
  return false;
}

export function isAllowedRngitDownloadDir(candidate: string | null | undefined): boolean {
  if (!candidate?.trim()) return false;
  for (const root of allowedDownloadDirs) {
    if (isUnderCanonicalRoot(candidate, root)) return true;
  }
  return false;
}

export function isAllowedRngitHostContentSource(candidate: string | null | undefined): boolean {
  if (!candidate?.trim()) return false;
  for (const root of allowedHostContentSources) {
    if (isUnderCanonicalRoot(candidate, root)) return true;
  }
  return false;
}

export function isAllowedRngitRevealPath(candidate: string | null | undefined): boolean {
  return (
    isAllowedRngitCloneParent(candidate) ||
    isAllowedRngitDownloadDir(candidate) ||
    isAllowedRngitHostContentSource(candidate)
  );
}

export function clearRngitPickerAllowlist(): void {
  allowedCloneParents.clear();
  allowedDownloadDirs.clear();
  allowedHostContentSources.clear();
}
