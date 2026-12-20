import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: { getPath: () => state.userData },
}));

import { loadSavedTakSettingsRaw } from './settings';

describe('loadSavedTakSettingsRaw', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-tak-settings-'));
    state.userData = dir;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns null when no settings file exists', () => {
    expect(loadSavedTakSettingsRaw()).toBeNull();
  });

  it('returns saved settings and backfills autoStart when absent', () => {
    fs.writeFileSync(
      path.join(dir, 'tak-settings.json'),
      JSON.stringify({
        enabled: true,
        port: 9000,
        serverName: 'ops',
        requireClientCert: false,
      }),
    );
    expect(loadSavedTakSettingsRaw()).toEqual({
      enabled: true,
      port: 9000,
      serverName: 'ops',
      requireClientCert: false,
      autoStart: false,
    });
  });

  it('throws on malformed settings JSON so the IPC handler can report it', () => {
    fs.writeFileSync(path.join(dir, 'tak-settings.json'), '{not-json');
    expect(() => loadSavedTakSettingsRaw()).toThrow();
  });
});
