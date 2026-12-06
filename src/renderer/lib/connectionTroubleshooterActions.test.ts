// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  mergeTroubleshooterActions,
  registerGlobalTroubleshooterActions,
  registerTroubleshooterActions,
  useTroubleshooterActionsStore,
} from './connectionTroubleshooterActions';

describe('troubleshooter action registry', () => {
  afterEach(() => {
    useTroubleshooterActionsStore.setState({
      byProtocol: {},
      global: useTroubleshooterActionsStore.getState().global,
    });
  });

  it.each(REGISTERED_MESH_PROTOCOLS)('keeps %s handlers separate from other protocols', (p) => {
    const handler = vi.fn();
    const off = registerTroubleshooterActions(p, { repair_device: handler });
    const state = useTroubleshooterActionsStore.getState();
    expect(state.byProtocol[p]?.repair_device).toBe(handler);
    for (const other of REGISTERED_MESH_PROTOCOLS.filter((x) => x !== p)) {
      expect(state.byProtocol[other]?.repair_device).toBeUndefined();
    }
    off();
    expect(useTroubleshooterActionsStore.getState().byProtocol[p]?.repair_device).toBeUndefined();
  });

  it('does not remove a handler a newer registration replaced', () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = registerTroubleshooterActions('meshcore', { reselect_serial: first });
    registerTroubleshooterActions('meshcore', { reselect_serial: second });
    offFirst();
    expect(useTroubleshooterActionsStore.getState().byProtocol.meshcore?.reselect_serial).toBe(
      second,
    );
  });

  it('lets protocol handlers override global ones', () => {
    const global = vi.fn();
    const specific = vi.fn();
    const off = registerGlobalTroubleshooterActions({ switch_protocol_tab: global });
    expect(
      mergeTroubleshooterActions(useTroubleshooterActionsStore.getState().global, undefined)
        .switch_protocol_tab,
    ).toBe(global);
    expect(
      mergeTroubleshooterActions(useTroubleshooterActionsStore.getState().global, {
        switch_protocol_tab: specific,
      }).switch_protocol_tab,
    ).toBe(specific);
    off();
    expect(useTroubleshooterActionsStore.getState().global.switch_protocol_tab).toBeUndefined();
  });

  it('ships a self-contained clear-hold action that calls the main process', async () => {
    const clear = vi.fn().mockResolvedValue(undefined);
    window.electronAPI = {
      clearGattBondRecoveryExclusive: clear,
    } as unknown as typeof window.electronAPI;
    await useTroubleshooterActionsStore.getState().global.clear_ble_hold?.();
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
