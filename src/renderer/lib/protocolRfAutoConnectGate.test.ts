import { beforeEach, describe, expect, it } from 'vitest';

import {
  armProtocolSerialAutoConnectOpenGuard,
  cancelProtocolRfAutoConnect,
  clearProtocolSerialAutoConnectOpenGuard,
  consumeProtocolSerialAutoConnectOpenGuard,
  isProtocolRfAutoConnectCancelled,
  isProtocolSerialAutoConnectOpenRejected,
  markProtocolSerialAutoConnectOpenGuardRejected,
  resetProtocolRfAutoConnectCancel,
} from './protocolRfAutoConnectGate';

describe('protocolRfAutoConnectGate', () => {
  beforeEach(() => {
    resetProtocolRfAutoConnectCancel('meshcore');
    resetProtocolRfAutoConnectCancel('meshtastic');
  });

  it('tracks cancel per protocol', () => {
    expect(isProtocolRfAutoConnectCancelled('meshcore')).toBe(false);
    cancelProtocolRfAutoConnect('meshcore');
    expect(isProtocolRfAutoConnectCancelled('meshcore')).toBe(true);
    expect(isProtocolRfAutoConnectCancelled('meshtastic')).toBe(false);
    resetProtocolRfAutoConnectCancel('meshcore');
    expect(isProtocolRfAutoConnectCancelled('meshcore')).toBe(false);
  });

  it('rejects only the armed serial open after that guard is consumed', () => {
    const first = armProtocolSerialAutoConnectOpenGuard('meshcom');
    expect(consumeProtocolSerialAutoConnectOpenGuard('meshcom')).toBe(first);
    expect(consumeProtocolSerialAutoConnectOpenGuard('meshcom')).toBeUndefined();
    markProtocolSerialAutoConnectOpenGuardRejected(first);
    expect(isProtocolSerialAutoConnectOpenRejected(first)).toBe(true);
    expect(isProtocolSerialAutoConnectOpenRejected(undefined)).toBe(false);
    const newer = armProtocolSerialAutoConnectOpenGuard('meshcom');
    expect(consumeProtocolSerialAutoConnectOpenGuard('meshcom')).toBe(newer);
    expect(isProtocolSerialAutoConnectOpenRejected(newer)).toBe(false);
    expect(isProtocolSerialAutoConnectOpenRejected(first)).toBe(true);
    clearProtocolSerialAutoConnectOpenGuard(first);
    expect(isProtocolSerialAutoConnectOpenRejected(first)).toBe(false);
  });

  it('keeps the in-flight serial open rejected when the gate is cancelled', () => {
    const guard = armProtocolSerialAutoConnectOpenGuard('meshtastic');
    expect(consumeProtocolSerialAutoConnectOpenGuard('meshtastic')).toBe(guard);
    cancelProtocolRfAutoConnect('meshtastic');
    expect(isProtocolSerialAutoConnectOpenRejected(guard)).toBe(true);
    const newer = armProtocolSerialAutoConnectOpenGuard('meshtastic');
    cancelProtocolRfAutoConnect('meshtastic');
    expect(isProtocolSerialAutoConnectOpenRejected(newer)).toBe(true);
    expect(isProtocolSerialAutoConnectOpenRejected(guard)).toBe(true);
  });
});
