/**
 * Connect sub-stages shown as a stepper while a radio connects. The panel tracks its stage as an
 * i18n key; this maps those keys onto a small ordered set so the stepper, the diagnostics trace,
 * and the troubleshooter all agree on stage ids.
 */

export type ConnectStageId = 'scanning' | 'connecting' | 'pairing' | 'configuring';

export const CONNECT_STAGE_ORDER: readonly ConnectStageId[] = [
  'scanning',
  'connecting',
  'pairing',
  'configuring',
];

const STAGE_KEY_TO_ID: Readonly<Record<string, ConnectStageId>> = {
  'connectionPanel.stageSelectDevice': 'scanning',
  'connectionPanel.stageSelectSerial': 'scanning',
  'connectionPanel.stageScanning': 'scanning',
  'connectionPanel.stageConnecting': 'connecting',
  'connectionPanel.stageConnectingLast': 'connecting',
  'connectionPanel.stageAutoConnectingBle': 'connecting',
  'connectionPanel.stagePleaseWait': 'connecting',
  'connectionPanel.stageCheckingPairing': 'pairing',
  'connectionPanel.stageEnterPin': 'pairing',
  'connectionPanel.stageEnterPinPair': 'pairing',
  'connectionPanel.stageEnterPinLinux': 'pairing',
  'connectionPanel.stageEnterPinWindows': 'pairing',
  'connectionPanel.stagePairingBluetooth': 'pairing',
  'connectionPanel.stagePairingPin': 'pairing',
  'connectionPanel.stagePairingWindows': 'pairing',
  'connectionPanel.stageConfiguring': 'configuring',
};

/** Map the panel's stage i18n key to a stepper stage id; null for terminal/non-progress keys. */
export function connectStageIdFromKey(key: string): ConnectStageId | null {
  return STAGE_KEY_TO_ID[key] ?? null;
}

export type ConnectStepStatus = 'done' | 'active' | 'pending';

export interface ConnectStep {
  id: ConnectStageId;
  status: ConnectStepStatus;
}

/**
 * Ordered steps with status relative to `active`. With no active stage every step is pending, so
 * the stepper can render before the first stage arrives without claiming progress.
 */
export function buildConnectStepper(active: ConnectStageId | null): ConnectStep[] {
  const activeIndex = active == null ? -1 : CONNECT_STAGE_ORDER.indexOf(active);
  return CONNECT_STAGE_ORDER.map((id, index) => ({
    id,
    status:
      activeIndex < 0
        ? 'pending'
        : index < activeIndex
          ? 'done'
          : index === activeIndex
            ? 'active'
            : 'pending',
  }));
}
