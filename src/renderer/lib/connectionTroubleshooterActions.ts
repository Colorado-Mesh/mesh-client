import { create } from 'zustand';

import type { MeshProtocol } from '@/shared/meshProtocol';

/**
 * One-click fixes the troubleshooter can offer. Each is a safe, user-visible action that already
 * exists elsewhere in the app; the troubleshooter only points at it.
 */
export type TroubleshooterActionId =
  | 'repair_device'
  | 'clear_ble_hold'
  | 'switch_to_sibling_port'
  | 'reselect_serial'
  | 'switch_protocol_tab'
  | 'restart_reticulum_stack'
  | 'open_troubleshoot_now'
  | 'start_connection_capture'
  | 'open_mqtt_settings';

/** Static keys so the i18n checker sees every one. */
export const TROUBLESHOOTER_ACTION_LABEL_KEYS: Record<TroubleshooterActionId, string> = {
  repair_device: 'connectionTroubleshooter.actions.repairDevice',
  clear_ble_hold: 'connectionTroubleshooter.actions.clearBleHold',
  switch_to_sibling_port: 'connectionTroubleshooter.actions.switchToSiblingPort',
  reselect_serial: 'connectionTroubleshooter.actions.reselectSerial',
  switch_protocol_tab: 'connectionTroubleshooter.actions.switchProtocolTab',
  restart_reticulum_stack: 'connectionTroubleshooter.actions.restartReticulumStack',
  open_troubleshoot_now: 'connectionTroubleshooter.actions.openTroubleshootNow',
  start_connection_capture: 'connectionTroubleshooter.actions.startConnectionCapture',
  open_mqtt_settings: 'connectionTroubleshooter.actions.openMqttSettings',
};

/**
 * `detail` is the finding's short technical detail (a port number or a protocol id), `peripheralId`
 * the Bluetooth radio that was checked.
 */
export type TroubleshooterActionHandler = (
  detail?: string,
  peripheralId?: string,
) => void | Promise<void>;

export type TroubleshooterActionHandlers = Partial<
  Record<TroubleshooterActionId, TroubleshooterActionHandler>
>;

interface ActionsState {
  byProtocol: Partial<Record<MeshProtocol, TroubleshooterActionHandlers>>;
  /** Not tied to one protocol tab (for example switching tabs, or clearing the shared BLE hold). */
  global: TroubleshooterActionHandlers;
}

export const useTroubleshooterActionsStore = create<ActionsState>()(() => ({
  byProtocol: {},
  global: {
    // Self-contained: clears the sidecar's RNode bond-recovery hold (it also times out by itself).
    clear_ble_hold: async () => {
      await window.electronAPI.clearGattBondRecoveryExclusive();
    },
  },
}));

/** Drops only the handlers this registration installed (a newer registration may have replaced one). */
function withoutOwnedHandlers(
  current: TroubleshooterActionHandlers | undefined,
  owned: TroubleshooterActionHandlers,
): TroubleshooterActionHandlers {
  return Object.fromEntries(
    Object.entries(current ?? {}).filter(
      ([id, handler]) => handler !== owned[id as TroubleshooterActionId],
    ),
  );
}

/** Registers per-protocol handlers; returns the unregister function for effect cleanup. */
export function registerTroubleshooterActions(
  protocol: MeshProtocol,
  handlers: TroubleshooterActionHandlers,
): () => void {
  useTroubleshooterActionsStore.setState((s) => ({
    byProtocol: { ...s.byProtocol, [protocol]: { ...s.byProtocol[protocol], ...handlers } },
  }));
  return () => {
    useTroubleshooterActionsStore.setState((s) => ({
      byProtocol: {
        ...s.byProtocol,
        [protocol]: withoutOwnedHandlers(s.byProtocol[protocol], handlers),
      },
    }));
  };
}

/** Registers handlers that apply to any protocol tab. */
export function registerGlobalTroubleshooterActions(
  handlers: TroubleshooterActionHandlers,
): () => void {
  useTroubleshooterActionsStore.setState((s) => ({ global: { ...s.global, ...handlers } }));
  return () => {
    useTroubleshooterActionsStore.setState((s) => ({
      global: withoutOwnedHandlers(s.global, handlers),
    }));
  };
}

/** Protocol-specific handlers win over global ones. */
export function mergeTroubleshooterActions(
  global: TroubleshooterActionHandlers,
  specific: TroubleshooterActionHandlers | undefined,
): TroubleshooterActionHandlers {
  return specific ? { ...global, ...specific } : global;
}
