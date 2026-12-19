/**
 * Picker allowlist for rngit local paths (clone parent, artifact download dir,
 * host repositories folder). Mirrors `reticulum-remote-paths.ts`: a renderer
 * cannot pass arbitrary filesystem paths to the sidecar; every path must come
 * from the most recent corresponding native dialog.
 */
import path from 'node:path';

import { dialog } from 'electron';

import { isPathInsideRoot } from '../shared/pathUnderRoot';
import { canonicalizePath } from './pathCanonical';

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
  allowlist.clear();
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

function hasDotDotSegment(candidate: string): boolean {
  return candidate.split(/[\\/]+/).some((segment) => segment === '..');
}

function resolveUnderAllowlistedRoots(
  candidate: string | null | undefined,
  roots: Set<string>,
): string | null {
  if (!candidate?.trim() || candidate.includes('\0') || hasDotDotSegment(candidate)) {
    return null;
  }
  const canonical = canonicalizePath(candidate);
  if (!canonical) return null;
  for (const root of roots) {
    if (isPathInsideRoot(root, canonical)) return canonical;
  }
  return null;
}

/** Canonical path under the picked clone parent, or null when unauthorized. */
export function resolveAllowedRngitCloneParent(
  candidate: string | null | undefined,
): string | null {
  return resolveUnderAllowlistedRoots(candidate, allowedCloneParents);
}

export function resolveAllowedRngitDownloadDir(
  candidate: string | null | undefined,
): string | null {
  return resolveUnderAllowlistedRoots(candidate, allowedDownloadDirs);
}

export function resolveAllowedRngitHostContentSource(
  candidate: string | null | undefined,
): string | null {
  return resolveUnderAllowlistedRoots(candidate, allowedHostContentSources);
}

export function resolveAllowedRngitRevealPath(candidate: string | null | undefined): string | null {
  return (
    resolveAllowedRngitCloneParent(candidate) ??
    resolveAllowedRngitDownloadDir(candidate) ??
    resolveAllowedRngitHostContentSource(candidate)
  );
}

export function isAllowedRngitCloneParent(candidate: string | null | undefined): boolean {
  return resolveAllowedRngitCloneParent(candidate) !== null;
}

export function isAllowedRngitDownloadDir(candidate: string | null | undefined): boolean {
  return resolveAllowedRngitDownloadDir(candidate) !== null;
}

export function isAllowedRngitHostContentSource(candidate: string | null | undefined): boolean {
  return resolveAllowedRngitHostContentSource(candidate) !== null;
}

export function isAllowedRngitRevealPath(candidate: string | null | undefined): boolean {
  return resolveAllowedRngitRevealPath(candidate) !== null;
}

export function clearRngitPickerAllowlist(): void {
  allowedCloneParents.clear();
  allowedDownloadDirs.clear();
  allowedHostContentSources.clear();
}
