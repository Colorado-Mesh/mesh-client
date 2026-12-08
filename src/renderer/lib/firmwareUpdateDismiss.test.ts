// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  dismissFirmwareVersion,
  getFirmwareDismissVersion,
  readDismissedFirmwareVersion,
  resetFirmwareDismissForTests,
  subscribeFirmwareDismiss,
} from './firmwareUpdateDismiss';
import { REGISTERED_MESH_PROTOCOLS } from './types';

describe('firmwareUpdateDismiss', () => {
  beforeEach(() => {
    localStorage.clear();
    resetFirmwareDismissForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(REGISTERED_MESH_PROTOCOLS)(
    '%s: stores the dismissed version per protocol',
    (protocol) => {
      expect(readDismissedFirmwareVersion(protocol)).toBeNull();
      dismissFirmwareVersion(protocol, '1.2.3');
      expect(readDismissedFirmwareVersion(protocol)).toBe('1.2.3');
      for (const other of REGISTERED_MESH_PROTOCOLS) {
        if (other !== protocol) expect(readDismissedFirmwareVersion(other)).toBeNull();
      }
    },
  );

  it('notifies subscribers and bumps the version on every dismissal', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeFirmwareDismiss(listener);
    const before = getFirmwareDismissVersion();
    dismissFirmwareVersion('meshtastic', '2.7.0');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getFirmwareDismissVersion()).toBe(before + 1);
    unsubscribe();
    dismissFirmwareVersion('meshtastic', '2.7.1');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the dismissal for this session when localStorage writes fail', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const listener = vi.fn();
    subscribeFirmwareDismiss(listener);
    dismissFirmwareVersion('meshcom', '9.9.9');
    expect(readDismissedFirmwareVersion('meshcom')).toBe('9.9.9');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('prefers a newer session dismissal over an older stored one when the write fails', () => {
    dismissFirmwareVersion('meshtastic', '1.0.0');
    expect(readDismissedFirmwareVersion('meshtastic')).toBe('1.0.0');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    dismissFirmwareVersion('meshtastic', '1.1.0');
    // Storage still holds 1.0.0; the failed newer write must not be hidden behind it.
    expect(localStorage.getItem('mesh-client:firmwareUpdateDismissed:v2:meshtastic')).toBe('1.0.0');
    expect(readDismissedFirmwareVersion('meshtastic')).toBe('1.1.0');
  });

  it('drops the session fallback once a write succeeds so storage is the source of truth', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota');
    });
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    dismissFirmwareVersion('meshtastic', '1.0.0');
    expect(readDismissedFirmwareVersion('meshtastic')).toBe('1.0.0');
    setItem.mockRestore();
    dismissFirmwareVersion('meshtastic', '1.1.0');
    localStorage.clear();
    expect(readDismissedFirmwareVersion('meshtastic')).toBeNull();
  });

  it('falls back to the session value when localStorage reads fail', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    dismissFirmwareVersion('meshcore', '3.0.0');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    expect(readDismissedFirmwareVersion('meshcore')).toBe('3.0.0');
  });
});
