import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { showOpenDialogMock } = vi.hoisted(() => ({
  showOpenDialogMock: vi.fn(),
}));

vi.mock('electron', () => ({
  dialog: { showOpenDialog: showOpenDialogMock },
  shell: { showItemInFolder: vi.fn() },
}));

import {
  clearRngitPickerAllowlist,
  isAllowedRngitCloneParent,
  isAllowedRngitDownloadDir,
  isAllowedRngitHostContentSource,
  isAllowedRngitRevealPath,
  resolveAllowedRngitCloneParent,
  resolveAllowedRngitDownloadDir,
  resolveAllowedRngitHostContentSource,
  showRngitCloneParentDialog,
  showRngitHostContentSourceDialog,
  showRngitSaveDirectoryDialog,
} from './reticulum-rngit-paths';

describe('reticulum-rngit-paths picker allowlist', () => {
  beforeEach(() => {
    clearRngitPickerAllowlist();
    showOpenDialogMock.mockReset();
  });

  it('allows paths only from the matching picker dialog', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'rngit-paths-'));
    try {
      const child = path.join(root, 'child');
      mkdirSync(child);
      showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [root] });
      const picked = await showRngitCloneParentDialog();
      expect(picked.canceled).toBe(false);
      expect(picked.path).toBeTruthy();
      expect(isAllowedRngitCloneParent(root)).toBe(true);
      expect(isAllowedRngitCloneParent(child)).toBe(true);
      expect(isAllowedRngitCloneParent('/tmp/other')).toBe(false);
      expect(isAllowedRngitDownloadDir(root)).toBe(false);
      expect(isAllowedRngitHostContentSource(root)).toBe(false);
      expect(isAllowedRngitRevealPath(child)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not authorize a cancelled dialog', async () => {
    showOpenDialogMock.mockResolvedValue({ canceled: true, filePaths: [] });
    expect(await showRngitSaveDirectoryDialog()).toEqual({ canceled: true, path: null });
    expect(isAllowedRngitDownloadDir('/tmp/anything')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'rejects symlink plus .. candidates and returns canonical paths for allowed pickers',
    async () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'rngit-paths-root-'));
      const outside = mkdtempSync(path.join(os.tmpdir(), 'rngit-paths-outside-'));
      try {
        mkdirSync(path.join(outside, 'child'));
        mkdirSync(path.join(outside, 'target'));
        symlinkSync(path.join(outside, 'child'), path.join(root, 'link'));
        const traversal = `${root}${path.sep}link${path.sep}..${path.sep}target`;
        const canonicalRoot = realpathSync.native(root);

        showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [root] });
        expect((await showRngitCloneParentDialog()).path).toBe(canonicalRoot);
        showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [root] });
        expect((await showRngitSaveDirectoryDialog()).path).toBe(canonicalRoot);
        showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [root] });
        expect((await showRngitHostContentSourceDialog()).path).toBe(canonicalRoot);

        expect(isAllowedRngitCloneParent(traversal)).toBe(false);
        expect(isAllowedRngitDownloadDir(traversal)).toBe(false);
        expect(isAllowedRngitHostContentSource(traversal)).toBe(false);
        expect(resolveAllowedRngitCloneParent(traversal)).toBeNull();
        expect(resolveAllowedRngitDownloadDir(traversal)).toBeNull();
        expect(resolveAllowedRngitHostContentSource(traversal)).toBeNull();
        mkdirSync(path.join(root, 'child'));
        expect(resolveAllowedRngitCloneParent(path.join(root, 'child'))).toBe(
          path.join(canonicalRoot, 'child'),
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    },
  );

  it('keeps only the most recent pick for each role', async () => {
    const first = mkdtempSync(path.join(os.tmpdir(), 'rngit-paths-first-'));
    const second = mkdtempSync(path.join(os.tmpdir(), 'rngit-paths-second-'));
    try {
      showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [first] });
      await showRngitCloneParentDialog();
      expect(isAllowedRngitCloneParent(first)).toBe(true);
      showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [second] });
      await showRngitCloneParentDialog();
      expect(isAllowedRngitCloneParent(first)).toBe(false);
      expect(isAllowedRngitCloneParent(second)).toBe(true);
    } finally {
      rmSync(first, { recursive: true, force: true });
      rmSync(second, { recursive: true, force: true });
    }
  });

  it('tracks host content source separately', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'rngit-host-'));
    try {
      showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [root] });
      const picked = await showRngitHostContentSourceDialog();
      expect(picked.canceled).toBe(false);
      expect(picked.path).toBeTruthy();
      expect(isAllowedRngitHostContentSource(root)).toBe(true);
      expect(isAllowedRngitCloneParent(root)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
