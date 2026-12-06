// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BleCoexistenceCoordinator } from './ble-coexistence-coordinator';

describe('BleCoexistenceCoordinator scan release event', () => {
  let coordinator: BleCoexistenceCoordinator;

  beforeEach(() => {
    coordinator = new BleCoexistenceCoordinator();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('notifies once when the scan lease is fully released', async () => {
    const listener = vi.fn();
    coordinator.onScanReleased(listener);

    await coordinator.acquireScan('reticulum');
    coordinator.releaseScan('reticulum');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not notify for a nested release that still holds the lease', async () => {
    const listener = vi.fn();
    coordinator.onScanReleased(listener);

    await coordinator.acquireScan('reticulum');
    await coordinator.acquireScan('reticulum');
    coordinator.releaseScan('reticulum');
    expect(listener).not.toHaveBeenCalled();

    coordinator.releaseScan('reticulum');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not notify when a non-owner releases', async () => {
    const listener = vi.fn();
    coordinator.onScanReleased(listener);

    await coordinator.acquireScan('reticulum');
    coordinator.releaseScan('gatt');

    expect(listener).not.toHaveBeenCalled();
  });

  it('stops notifying after unsubscribe', async () => {
    const listener = vi.fn();
    const unsubscribe = coordinator.onScanReleased(listener);
    unsubscribe();

    await coordinator.acquireScan('gatt');
    coordinator.releaseScan('gatt');

    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps the other listeners alive when one throws', async () => {
    const broken = vi.fn(() => {
      throw new Error('boom');
    });
    const healthy = vi.fn();
    coordinator.onScanReleased(broken);
    coordinator.onScanReleased(healthy);

    await coordinator.acquireScan('gatt');
    coordinator.releaseScan('gatt');

    expect(broken).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
  });
});
