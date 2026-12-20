// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronAPIMock } from '../vitest.electronApiMock';
import {
  createDevElectronApiStub,
  installDevElectronApiStubIfNeeded,
  isDevElectronApiStub,
} from './devElectronApiStub';
import { meshTilesAvailable } from './mapBasemapUtils';

function expectSameApiSurface(expected: unknown, actual: unknown, path: string): void {
  expect(actual, `${path} is missing`).toBeDefined();
  if (typeof expected === 'function') {
    expect(typeof actual, `${path} should be a function`).toBe('function');
    return;
  }
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    expect(typeof actual === 'object' && actual !== null, `${path} should be an object`).toBe(true);
    const actualObj = actual as Record<string, unknown>;
    for (const [key, value] of Object.entries(expected as Record<string, unknown>)) {
      expectSameApiSurface(value, actualObj[key], `${path}.${key}`);
    }
  } else {
    expect(typeof actual, `${path} type`).toBe(typeof expected);
  }
}

describe('devElectronApiStub', () => {
  beforeEach(() => {
    vi.stubEnv('DEV', true);
    // @ts-expect-error test cleanup
    delete window.electronAPI;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    // @ts-expect-error test cleanup
    delete window.electronAPI;
  });

  it('installs stub only in DEV when electronAPI is missing', () => {
    expect(installDevElectronApiStubIfNeeded()).toBe(true);
    expect(window.electronAPI.getPlatform()).toBe('linux');
    expect(installDevElectronApiStubIfNeeded()).toBe(false);
  });

  it('marks only the installed stub, which has no mesh-tiles scheme behind it', () => {
    expect(isDevElectronApiStub()).toBe(false);
    expect(meshTilesAvailable()).toBe(true);
    expect(isDevElectronApiStub(createDevElectronApiStub())).toBe(false);
    installDevElectronApiStubIfNeeded();
    expect(isDevElectronApiStub()).toBe(true);
    expect(meshTilesAvailable()).toBe(false);
  });

  it('returns no-op IPC surface with expected namespaces', async () => {
    const api = createDevElectronApiStub();
    await expect(api.db.getMessages('offline-meshtastic')).resolves.toEqual([]);
    await expect(api.db.getBlockedContacts('reticulum', 'identity')).resolves.toEqual([]);
    await expect(api.db.blockContact('reticulum', 'identity', 'hash')).resolves.toEqual({
      changes: 1,
    });
    await expect(api.db.unblockContact('reticulum', 'identity', 'hash')).resolves.toEqual({
      changes: 1,
    });
    await expect(api.db.listReticulumRemoteAddresses()).resolves.toEqual([]);
    await expect(api.db.listReticulumInboundPolicy()).resolves.toEqual([]);
    await expect(api.mqtt.getClientId()).resolves.toBe('');
    await expect(api.mqtt.getChannelNameToIndex()).resolves.toEqual({});
    expect(api.getPlatform()).toBe('linux');
    expect(typeof api.onGattDisconnected(() => {})).toBe('function');
  });

  it('lets browser development reach getUserMedia for camera QR scanning', async () => {
    const api = createDevElectronApiStub();
    await expect(api.media.ensureCameraAccess()).resolves.toEqual({
      granted: true,
      status: 'granted',
    });
  });

  it('cancels native file-transfer pickers in browser development', async () => {
    const api = createDevElectronApiStub();
    await expect(api.reticulum.rncp.showSaveDirectoryDialog()).resolves.toEqual({
      canceled: true,
      path: null,
    });
    await expect(api.reticulum.rncp.showOpenFileDialog()).resolves.toEqual({
      canceled: true,
      path: null,
    });
    await expect(api.reticulum.rncp.getStatus()).resolves.toEqual({
      transfers: [],
      pending_offers: [],
    });
    await expect(api.reticulum.rncp.getListener()).resolves.toEqual({
      enabled: false,
      inbound_mode: 'off',
      allowed: [],
      blocked: [],
    });
    await expect(api.reticulum.rncp.setListener({ enabled: true })).resolves.toEqual({
      ok: false,
      error: 'stub',
    });
  });

  it('provides no-op place lookup and boundary pack APIs in browser development', async () => {
    const api = createDevElectronApiStub();
    await expect(api.geo.locatePoint({ lat: 39.3, lon: -104.7 })).resolves.toBeNull();
    await expect(api.geo.resolvePlace({ name: 'Denver', allowOnline: false })).resolves.toBeNull();
    await expect(api.geo.boundaryPacks.list()).resolves.toEqual([]);
    await expect(api.geo.boundaryPacks.pick()).resolves.toEqual({ ok: false, code: 'cancelled' });
    await expect(api.geo.boundaryPacks.remove('dev')).resolves.toEqual({ ok: true });
    await expect(
      api.geo.boundaryPacks.import({ inspectId: 'dev', confirmed: true }),
    ).resolves.toMatchObject({ id: 'dev-boundary-pack' });
  });

  it('implements every ElectronAPI namespace and method in the typed test mock', () => {
    expectSameApiSurface(createElectronAPIMock(), createDevElectronApiStub(), 'electronAPI');
  });

  it('assigns unique outbox IDs to queued messages', async () => {
    const api = createDevElectronApiStub();
    const entry = {
      protocol: 'meshtastic',
      viewKey: 'ch:0',
      channel: 0,
      toNode: null,
      payload: 'queued message',
      replyId: null,
      status: 'queued' as const,
      error: null,
      nextRetryAt: null,
      groupId: null,
      groupIndex: null,
      groupTotal: null,
    };

    const first = await api.chat.outbox.add(entry);
    const second = await api.chat.outbox.add({ ...entry, payload: 'another queued message' });

    expect(first.id).toBe(1);
    expect(second.id).toBe(2);
  });
});
