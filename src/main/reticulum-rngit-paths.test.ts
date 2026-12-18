import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
