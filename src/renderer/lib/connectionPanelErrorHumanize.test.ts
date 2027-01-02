// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHCORE_SETUP_ABORT_MESSAGE } from './bleConnectErrors';
import {
  hostFromAddressInput,
  humanizeBleError,
  humanizeHttpError,
  humanizeReticulumSidecarError,
  humanizeSerialError,
  isMeshtasticLocalAddress,
} from './connectionPanelErrorHumanize';
import type { Translate } from './translateTypes';

function mockT(): Translate {
  return ((key: string, opts?: Record<string, unknown>) => {
    if (key === 'connectionPanel.humanize.prefixedHint' && opts) {
      return `${opts.message as string} — ${opts.hint as string}`;
    }
    if (opts?.message) {
      return `${key}:${opts.message as string}`;
    }
    return key;
  }) as unknown as Translate;
}

/** Marks every key it translates, so a raw key passed through untranslated is visible. */
function markT(): Translate {
  return ((key: string, opts?: Record<string, unknown>) => {
    if (key === 'connectionPanel.humanize.prefixedHint' && opts) {
      return `${opts.message as string} — ${opts.hint as string}`;
    }
    return `T(${key})`;
  }) as unknown as Translate;
}

function mockPlatform(platform: 'linux' | 'darwin' | 'win32'): void {
  if (typeof window === 'undefined') {
    vi.stubGlobal('window', {
      electronAPI: { getPlatform: vi.fn(() => platform) },
      navigator: { userAgent: '' },
    });
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!window.electronAPI) {
    window.electronAPI = { getPlatform: vi.fn(() => platform) } as typeof window.electronAPI;
  }
  vi.spyOn(window.electronAPI, 'getPlatform').mockReturnValue(platform);
}

describe('hostFromAddressInput / isMeshtasticLocalAddress', () => {
  it('parses host from bare IP and mdns hostname', () => {
    expect(hostFromAddressInput('192.168.1.10')).toBe('192.168.1.10');
    expect(hostFromAddressInput('http://meshtastic.local')).toBe('meshtastic.local');
    expect(isMeshtasticLocalAddress('meshtastic.local')).toBe(true);
    expect(isMeshtasticLocalAddress('node.meshtastic.local')).toBe(true);
    expect(isMeshtasticLocalAddress('radio.local')).toBe(true);
    // Regression #610: private/ULA/loopback are local hosts but not mDNS — Bonjour copy must not apply.
    expect(isMeshtasticLocalAddress('192.168.1.10')).toBe(false);
    expect(isMeshtasticLocalAddress('fd00::1')).toBe(false);
    expect(isMeshtasticLocalAddress('fe80::1')).toBe(false);
    expect(isMeshtasticLocalAddress('::1')).toBe(false);
    expect(isMeshtasticLocalAddress('8.8.8.8')).toBe(false);
    expect(isMeshtasticLocalAddress('2001:db8::1')).toBe(false);
  });

  it('parses IPv6 from bracketed host:port input', () => {
    expect(hostFromAddressInput('[fd00::1]:8080')).toBe('fd00::1');
  });
});

describe('humanizeSerialError', () => {
  const t = mockT();

  it.each(['win32', 'darwin', 'linux'] as const)(
    'does not report chooser cancellation as a cable failure on %s',
    (platform) => {
      mockPlatform(platform);
      expect(
        humanizeSerialError(
          new DOMException(
            "Failed to execute 'requestPort' on 'Serial': No port selected by the user.",
            'NotFoundError',
          ),
          t,
        ),
      ).toBe('');
    },
  );

  it.each([
    ['win32', 'win32', 'access denied', 'accessDeniedWindowsHint'],
    ['linux', 'linux', 'permission denied', 'accessDeniedLinuxHint'],
    ['darwin', 'darwin', 'access denied', 'disconnectedHint'],
    ['any', 'linux', 'device not found', 'disconnectedHint'],
    ['any', 'linux', 'connection timed out', 'timeoutHint'],
    ['any', 'linux', 'port is already open', 'portStillOpenHint'],
    [
      'chromium open fail linux',
      'linux',
      "Failed to execute 'open' on 'SerialPort': Failed to open serial port.",
      'openFailedLinuxHint',
    ],
    ['chromium open fail win32', 'win32', 'Failed to open serial port.', 'openFailedWindowsHint'],
    ['chromium open fail darwin', 'darwin', 'Failed to open serial port.', 'openFailedGenericHint'],
  ] as const)('maps %s serial error "%s"', (_label, platform, message, hintKey) => {
    mockPlatform(platform);
    const result = humanizeSerialError(new Error(message), t);
    expect(result).toContain(message);
    expect(result).toContain(`connectionPanel.humanize.serial.${hintKey}`);
  });

  it('returns raw message when no pattern matches', () => {
    mockPlatform('linux');
    expect(humanizeSerialError(new Error('unknown serial fault'), t)).toBe('unknown serial fault');
  });

  it.each(['win32', 'darwin', 'linux'] as const)(
    'adds the USB firmware hint when a MeshCore radio does not answer on %s',
    (platform) => {
      mockPlatform(platform);
      expect(humanizeSerialError(new Error('meshcore.errors.serialNoAnswer'), markT())).toBe(
        'T(meshcore.errors.serialNoAnswer) — T(connectionPanel.humanize.serial.meshcoreUsbFirmwareHint)',
      );
    },
  );

  it('leaves the MeshCore hint out when a radio does not answer Meshtastic', () => {
    mockPlatform('linux');
    const noAnswer = new Error('meshcore.errors.serialNoAnswer');
    expect(humanizeSerialError(noAnswer, markT(), { protocol: 'meshtastic' })).toBe(
      'T(meshcore.errors.serialNoAnswer)',
    );
  });

  it('translates other MeshCore error keys instead of showing them raw', () => {
    mockPlatform('darwin');
    expect(humanizeSerialError(new Error('meshcore.errors.connectionFailed'), markT())).toBe(
      'T(meshcore.errors.connectionFailed)',
    );
  });

  it('uses in-app hold hint when another protocol still holds serial', () => {
    mockPlatform('win32');
    const result = humanizeSerialError(new Error('Failed to open serial port.'), t, {
      inAppHolders: ['meshtastic'],
    });
    expect(result).toContain('connectionPanel.humanize.serial.inAppHoldHint');
    expect(result).not.toContain('openFailedWindowsHint');
  });

  it('keeps external open-failed hint when no in-app holders', () => {
    mockPlatform('win32');
    const result = humanizeSerialError(new Error('Failed to open serial port.'), t, {
      inAppHolders: [],
    });
    expect(result).toContain('openFailedWindowsHint');
    expect(result).not.toContain('inAppHoldHint');
  });

  it('uses in-app hold hint for already-open when holders are present', () => {
    mockPlatform('darwin');
    const result = humanizeSerialError(new Error('The port is already open.'), t, {
      inAppHolders: ['meshcore', 'meshcom'],
    });
    expect(result).toContain('connectionPanel.humanize.serial.inAppHoldHint');
    expect(result).not.toContain('portStillOpenHint');
  });

  it('maps multiple matching serial devices to the ambiguous-match hint', () => {
    mockPlatform('win32');
    const result = humanizeSerialError(new Error('Multiple matching serial devices found'), t);
    expect(result).toContain('Multiple matching serial devices found');
    expect(result).toContain('connectionPanel.humanize.serial.ambiguousMatchHint');
  });

  it('maps no matching previously used serial device to the no-match hint', () => {
    mockPlatform('win32');
    const result = humanizeSerialError(
      new Error('No matching previously used serial device found'),
      t,
    );
    expect(result).toContain('No matching previously used serial device found');
    expect(result).toContain('connectionPanel.humanize.serial.noMatchHint');
  });
});

describe('humanizeHttpError', () => {
  const t = mockT();

  it.each([
    [
      'mdns windows timeout',
      'win32',
      'meshtastic.local',
      'request timed out',
      'timeoutMdnsWindows',
    ],
    ['mdns non-windows timeout', 'linux', 'meshtastic.local', 'timeout', 'timeoutMdnsNonWindows'],
    ['private ip timeout linux', 'linux', '192.168.1.10', 'aborted', 'timeoutGeneric'],
    ['private ip timeout darwin', 'darwin', '192.168.4.35', 'timeout', 'timeoutGeneric'],
    ['private ip timeout win32', 'win32', '192.168.1.10', 'timed out', 'timeoutGeneric'],
    ['public ip timeout', 'linux', '8.8.8.8', 'aborted', 'timeoutGeneric'],
    ['unauthorized', 'linux', '192.168.1.10', '401 unauthorized', 'unauthorizedHint'],
    ['refused', 'linux', '192.168.1.10', 'ECONNREFUSED', 'econnrefusedHint'],
  ] as const)('%s', (_label, platform, address, message, hintKey) => {
    mockPlatform(platform);
    const result = humanizeHttpError(address, new Error(message), t);
    expect(result).toContain(message);
    expect(result).toContain(`connectionPanel.humanize.http.${hintKey}`);
  });

  // Regression #610: do not re-broaden isMeshtasticLocalAddress to isLocalConnectHost.
  it.each(['win32', 'darwin', 'linux'] as const)(
    'does not attach Bonjour/mDNS timeout hints to private IPs on %s',
    (platform) => {
      mockPlatform(platform);
      const result = humanizeHttpError('192.168.4.35', new Error('connection timed out'), t);
      expect(result).toContain('timeoutGeneric');
      expect(result).not.toContain('timeoutMdnsWindows');
      expect(result).not.toContain('timeoutMdnsNonWindows');
      expect(result).not.toContain('suffixMdnsWindows');
      expect(result).not.toContain('suffixMdnsNonWindows');
    },
  );

  it('adds mDNS suffix on non-timeout errors for .local hosts only', () => {
    mockPlatform('win32');
    const mdnsResult = humanizeHttpError('meshtastic.local', new Error('weird failure'), t);
    expect(mdnsResult).toContain('suffixMdnsWindows');

    mockPlatform('linux');
    const mdnsNonWin = humanizeHttpError('meshtastic.local', new Error('weird failure'), t);
    expect(mdnsNonWin).toContain('suffixMdnsNonWindows');
  });

  it('translates MeshCore error keys from a TCP connect instead of showing them raw', () => {
    mockPlatform('darwin');
    expect(
      humanizeHttpError('192.168.1.10', new Error('meshcore.errors.connectionFailed'), markT()),
    ).toBe('T(meshcore.errors.connectionFailed)');
  });

  it('returns raw message for private-IP non-timeout errors (no Bonjour suffix)', () => {
    mockPlatform('win32');
    expect(humanizeHttpError('192.168.1.10', new Error('weird failure'), t)).toBe('weird failure');
  });

  it('returns raw message for generic public IP errors', () => {
    mockPlatform('linux');
    expect(humanizeHttpError('8.8.8.8', new Error('weird failure'), t)).toBe('weird failure');
  });

  it.each(['win32', 'darwin'] as const)(
    'suppresses MeshCore setup AbortError on private IP (%s)',
    (platform) => {
      mockPlatform(platform);
      const err = new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
      expect(humanizeHttpError('192.168.4.35', err, t)).toBe('');
    },
  );
});

describe('humanizeBleError', () => {
  const t = mockT();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('suppresses MeshCore setup AbortError', () => {
    mockPlatform('linux');
    const err = new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
    expect(humanizeBleError(err, t)).toBe('');
  });

  it('stringifies object errors', () => {
    mockPlatform('win32');
    expect(humanizeBleError({ reason: 'adapter glitch' }, t)).toContain(
      '"reason":"adapter glitch"',
    );
  });

  it.each([
    ['win32 adapter', 'win32', 'Bluetooth adapter is not available', 'adapterWindowsHint'],
    ['linux adapter', 'linux', 'Bluetooth adapter not found', 'adapterGenericHint'],
    ['darwin adapter', 'darwin', 'adapter is not available', 'adapterGenericHint'],
  ] as const)('%s', (_label, platform, message, hintKey) => {
    mockPlatform(platform);
    const result = humanizeBleError(new Error(message), t);
    expect(result).toContain(`connectionPanel.humanize.ble.${hintKey}`);
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'tells the user to fix the RNode when bond recovery holds the adapter on %s',
    (platform) => {
      mockPlatform(platform);
      expect(
        humanizeBleError(new Error('RNode bond recovery holds the Bluetooth adapter'), t),
      ).toBe('connectionPanel.humanize.ble.rnodeBondRecoveryHold');
    },
  );

  it.each([
    ['win32', 'stackUnresponsiveWindowsRePair'],
    ['linux', 'stackUnresponsiveGeneric'],
    ['darwin', 'stackUnresponsiveGeneric'],
  ] as const)('maps wedged Bluetooth stack errors on %s to %s', (platform, hintKey) => {
    mockPlatform(platform);
    const messages = [
      'connect_timeout: connect timed out: Bluetooth stack unresponsive',
      'adapter_missing: scan refused: Bluetooth stack unresponsive (1 earlier call(s) still stuck)',
    ];
    for (const message of messages) {
      const result = humanizeBleError(new Error(message), t);
      expect(result).toBe(`connectionPanel.humanize.ble.${hintKey}`);
      expect(result).not.toContain('adapter_missing');
    }
    expect(
      humanizeBleError(
        { code: 'adapter_missing', message: 'scan refused: Bluetooth stack unresponsive' },
        t,
      ),
    ).toBe(`connectionPanel.humanize.ble.${hintKey}`);
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'maps sidecar resolve failures on GATT connect to the Reticulum sidecar copy on %s',
    (platform) => {
      mockPlatform(platform);
      expect(
        humanizeBleError(
          new Error('sidecar_down: RETICULUM_RNS_PATCH_APPLY_FAILED: patch does not apply'),
          t,
        ),
      ).toBe('connectionPanel.reticulumSidecarPatchMissing');
      expect(humanizeBleError(new Error('RETICULUM_CARGO_MISSING'), t)).toBe(
        'connectionPanel.reticulumSidecarCargoMissing',
      );
    },
  );

  it('maps sidecar GATT error codes to connectionPanel.errors.ble.*', () => {
    mockPlatform('darwin');
    expect(humanizeBleError(new Error('adapter_missing: no bluetooth adapter'), t)).toBe(
      'connectionPanel.errors.ble.adapter_missing',
    );
    expect(humanizeBleError(new Error('connect_timeout: connect timed out'), t)).toBe(
      'connectionPanel.errors.ble.connect_timeout',
    );
    expect(humanizeBleError({ code: 'pairing_required', message: 'need pin' }, t)).toBe(
      'connectionPanel.errors.ble.pairing_required',
    );
  });

  it('maps scan_busy messages to connectionPanel.errors.ble.scan_busy', () => {
    mockPlatform('darwin');
    expect(humanizeBleError(new Error('Bluetooth scan in progress (reticulum)'), t)).toBe(
      'connectionPanel.errors.ble.scan_busy',
    );
  });

  it('handles SecurityError in message', () => {
    mockPlatform('linux');
    const result = humanizeBleError(new Error('SecurityError: not allowed to access'), t);
    expect(result).toContain('securityPermissionHint');
  });

  it('handles GATT disconnected', () => {
    mockPlatform('linux');
    const result = humanizeBleError(new Error('GATT Server is disconnected'), t);
    expect(result).toContain('gattDisconnectedHint');
  });

  it('handles GATT not supported with Linux PIN hint', () => {
    mockPlatform('linux');
    const result = humanizeBleError(new Error('GATT Error: Not supported'), t);
    expect(result).toContain('gattNotSupportedBase');
    expect(result).toContain('gattNotSupportedLinuxPin');
  });

  it('handles DOMException SecurityError with Linux PIN', () => {
    mockPlatform('linux');
    const err = new DOMException('pairing required', 'SecurityError');
    const result = humanizeBleError(err, t);
    expect(result).toContain('authFailedBase');
    expect(result).toContain('authFailedLinuxPin');
  });

  it('handles DOMException NetworkError on Linux vs non-Linux', () => {
    mockPlatform('linux');
    const linuxResult = humanizeBleError(new DOMException('failed', 'NetworkError'), t);
    expect(linuxResult).toContain('networkFailedLinuxHint');

    mockPlatform('win32');
    const winResult = humanizeBleError(new DOMException('failed', 'NetworkError'), t);
    expect(winResult).toContain('networkFailedNonLinuxHint');
  });

  it('handles connection attempt failed with Linux hint', () => {
    mockPlatform('linux');
    const result = humanizeBleError(new Error('Connection Error: Connection attempt failed'), t);
    expect(result).toContain('connectionAttemptFailedLinuxHint');
  });

  it('handles MeshCore handshake with Windows extra', () => {
    mockPlatform('win32');
    const result = humanizeBleError(
      new Error(
        'Bluetooth connected but MeshCore protocol handshake did not complete before disconnect/timeout.',
      ),
      t,
    );
    expect(result).toContain('meshcoreHandshakeHint');
    expect(result).toContain('meshcoreHandshakeWindowsExtra');
  });

  it('handles MeshCore GATT timeout with Windows extra', () => {
    mockPlatform('win32');
    const result = humanizeBleError(
      new Error('Bluetooth connection timed out while opening MeshCore over Noble IPC'),
      t,
    );
    expect(result).toContain('meshcoreHandshakeWindowsExtra');
  });

  it('surfaces GATT Server disconnected with reconnect hint', () => {
    mockPlatform('darwin');
    const result = humanizeBleError(new Error('GATT Server is disconnected'), t);
    expect(result).toContain('gattDisconnectedHint');
  });

  it('surfaces GATT Not supported with pairing guidance', () => {
    mockPlatform('linux');
    const result = humanizeBleError(new Error('GATT Error: Not supported'), t);
    expect(result).toContain('gattNotSupportedBase');
    expect(result).toContain('gattNotSupportedLinuxPin');
  });

  it('humanizes same-device conflict with GATT owner label', () => {
    mockPlatform('darwin');
    const result = humanizeBleError(
      new Error('BLE peripheral aa:bb:cc:dd:ee:ff already in use by gatt:meshcore'),
      t,
    );
    expect(result).toContain('sameDeviceConflict');
  });

  it('adds dual-protocol contention hint for already-in-progress BLE errors', () => {
    mockPlatform('darwin');
    const result = humanizeBleError(
      new Error(
        'Bluetooth connection already in progress. Wait for it to finish or try Serial/USB instead.',
      ),
      t,
    );
    expect(result).toContain('dualProtocolContentionHint');
  });

  it.each([
    ['connectAsync timed out', 'BLE connectAsync timed out'],
    ['unknown peripheral', 'unknown peripheral id in noble cache'],
    ['peripheral not found', 'BLE peripheral not found after scan'],
  ] as const)('handles Darwin wake recovery for %s', (_label, message) => {
    mockPlatform('darwin');
    const result = humanizeBleError(new Error(message), t);
    expect(result).toContain(message);
    expect(result).toContain('macWakeRecoveryHint');
  });

  it('does not double-append macOS wake hint when message already includes guidance', () => {
    mockPlatform('darwin');
    const message = 'BLE connectAsync timed out — toggle Bluetooth off/on';
    const result = humanizeBleError(new Error(message), t);
    expect(result).toContain('macWakeRecoveryHint');
    expect(result.split('macWakeRecoveryHint').length - 1).toBe(1);
  });

  it('humanizes missing bluetoothctl with a non-empty hint', () => {
    mockPlatform('linux');
    const result = humanizeBleError(new Error('bluetoothctl not found'), t);
    expect(result).not.toBe('');
    expect(result).toContain('bluetoothctlMissingHint');
  });

  it('humanizes BlueZ D-Bus unavailable with the same hint', () => {
    mockPlatform('linux');
    const result = humanizeBleError(
      new Error('BlueZ D-Bus unavailable — ensure bluetoothd is running'),
      t,
    );
    expect(result).not.toBe('');
    expect(result).toContain('bluetoothctlMissingHint');
  });
});

describe('humanizeReticulumSidecarError', () => {
  const t = mockT();

  it('maps missing sidecar binary to build hint', () => {
    expect(
      humanizeReticulumSidecarError(
        new Error('Reticulum sidecar binary not found: /tmp/mesh-client-reticulum'),
        t,
      ),
    ).toBe('connectionPanel.reticulumSidecarMissing');
  });

  it('maps missing packaged sidecar to upgrade hint', () => {
    expect(
      humanizeReticulumSidecarError(
        new Error('RETICULUM_SIDECAR_BUNDLED_MISSING: packaged sidecar binary not found'),
        t,
      ),
    ).toBe('connectionPanel.reticulumSidecarBundledMissing');
  });

  it('maps missing cargo to rustup hint', () => {
    expect(
      humanizeReticulumSidecarError(new Error('RETICULUM_CARGO_MISSING: cargo not found'), t),
    ).toBe('connectionPanel.reticulumSidecarCargoMissing');
  });

  it('maps missing rsReticulum packet-tap overlay to patch hint', () => {
    expect(
      humanizeReticulumSidecarError(
        new Error('RETICULUM_RNS_PATCH_MISSING: register_packet_tap not found'),
        t,
      ),
    ).toBe('connectionPanel.reticulumSidecarPatchMissing');
  });
});
