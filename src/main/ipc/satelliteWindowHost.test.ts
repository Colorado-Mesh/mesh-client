// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
}));
vi.mock('../windowContextMenu', () => ({ attachWindowContextMenu: vi.fn() }));

import {
  isSatelliteOnScreen,
  readSatelliteWindowState,
  resolveSatellitePageUrl,
  writeSatelliteWindowState,
} from './satelliteWindowHost';

describe('resolveSatellitePageUrl', () => {
  it.each([
    ['mesh-client://renderer/index.html', 'mesh-client://renderer/satellite-panel.html?slot=rooms'],
    [
      'file:///Applications/Mesh%20Client.app/Contents/Resources/app/dist/renderer/index.html',
      'file:///Applications/Mesh%20Client.app/Contents/Resources/app/dist/renderer/satellite-panel.html?slot=rooms',
    ],
  ])('places the page beside %s', (rendererUrl, expected) => {
    expect(
      resolveSatellitePageUrl(rendererUrl, 'satellite-panel.html', { slot: 'rooms' }, false),
    ).toBe(expected);
  });

  it('keeps a slot id that contains a colon', () => {
    const url = resolveSatellitePageUrl(
      'http://localhost:5173/',
      'satellite-panel.html',
      { slot: 'chat:meshtastic' },
      true,
    );
    expect(url).not.toBeNull();
    expect(new URL(url!).searchParams.get('slot')).toBe('chat:meshtastic');
  });

  it('uses the Vite server only in development', () => {
    expect(
      resolveSatellitePageUrl(
        'http://127.0.0.1:5173/index.html',
        'live-map.html',
        { protocol: 'meshcore' },
        true,
      ),
    ).toBe('http://127.0.0.1:5173/live-map.html?protocol=meshcore');
    expect(
      resolveSatellitePageUrl(
        'http://127.0.0.1:5173/index.html',
        'live-map.html',
        { protocol: 'meshcore' },
        false,
      ),
    ).toBeNull();
  });

  it.each([
    'https://example.com/index.html',
    'mesh-client://elsewhere/index.html',
    'mesh-client://renderer:8080/index.html',
    'http://user:pass@localhost:5173/',
    'about:blank',
    '',
  ])('refuses %s', (rendererUrl) => {
    expect(
      resolveSatellitePageUrl(rendererUrl, 'satellite-panel.html', { slot: 'nomad' }, true),
    ).toBeNull();
  });

  it('refuses a page name that is not a local html file', () => {
    expect(
      resolveSatellitePageUrl(
        'mesh-client://renderer/index.html',
        '../secret.html',
        { slot: 'nomad' },
        false,
      ),
    ).toBeNull();
    expect(
      resolveSatellitePageUrl(
        'mesh-client://renderer/index.html',
        'live-map.html',
        { slot: '' },
        false,
      ),
    ).toBeNull();
  });
});

describe('satellite window state', () => {
  let dir: string;

  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips slot bounds and drops entries that are not windows', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-satellite-window-'));
    const statePath = path.join(dir, 'satellite-panel-window-state.json');
    writeSatelliteWindowState(statePath, {
      rooms: { x: 10, y: 20, width: 800, height: 600, alwaysOnTop: true },
      nomad: { x: 4, y: 5, width: 900, height: 700, alwaysOnTop: false },
    });
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        rooms: { x: 10, y: 20, width: 800, height: 600, alwaysOnTop: true },
        broken: { x: 'nope' },
        __proto__: { x: 1, y: 1, width: 1, height: 1, alwaysOnTop: false },
      }),
    );
    expect(readSatelliteWindowState(statePath)).toEqual({
      rooms: { x: 10, y: 20, width: 800, height: 600, alwaysOnTop: true },
    });
    expect(readSatelliteWindowState(path.join(dir, 'missing.json'))).toEqual({});
  });

  it('treats bounds that miss every display as off screen', () => {
    expect(isSatelliteOnScreen({ x: 40, y: 50, width: 800, height: 600, alwaysOnTop: false })).toBe(
      true,
    );
    expect(
      isSatelliteOnScreen({ x: 5000, y: 5000, width: 800, height: 600, alwaysOnTop: false }),
    ).toBe(false);
  });
});
