import type { Translate } from '@/renderer/lib/translateTypes';
import type { TAKRemoteStatus } from '@/shared/tak-types';

import type { ConnectionStatus, ConnectionType, MeshProtocol, MQTTStatus } from './types';

/** Localized radio status for ConnectionPanel (reuses header `app.deviceStatus` keys). */
export function connectionPanelRadioStatusLabel(t: Translate, status: ConnectionStatus): string {
  switch (status) {
    case 'disconnected':
      return t('app.deviceStatus.disconnected');
    case 'connecting':
      return t('app.deviceStatus.connecting');
    case 'connected':
      return t('app.deviceStatus.connected');
    case 'configured':
      return t('app.deviceStatus.configured');
    case 'stale':
      return t('app.deviceStatus.stale');
    case 'reconnecting':
      return t('app.deviceStatus.reconnecting');
    default: {
      const _x: never = status;
      throw new Error(`Unhandled connection status: ${String(_x)}`);
    }
  }
}

/** Localized transport label matching the Connection type selector. */
export function connectionPanelConnectionTypeLabel(
  t: Translate,
  type: ConnectionType,
  protocol: MeshProtocol,
): string {
  switch (type) {
    case 'ble':
      return t('connectionPanel.bluetooth');
    case 'serial':
      return t('connectionPanel.usbSerial');
    case 'tcp':
      return t('connectionPanel.wifiTcp');
    case 'http':
      // MeshCore reuses the `'http'` ConnectionType for its WiFi companion TCP link
      // (binary protocol on TCP :5000 — not HTTP). Meshtastic `'http'` is WiFi/HTTP.
      // MeshCom reuses `'http'` for KISS/TCP (:8001).
      if (protocol === 'meshcore') return t('connectionPanel.tcpIp');
      if (protocol === 'meshcom') return t('connectionPanel.kissTcp');
      return t('connectionPanel.wifiHttp');
    case 'udp':
      return protocol === 'meshcom' ? t('connectionPanel.extUdp') : t('connectionPanel.udp');
    case 'netconsole':
      return t('connectionPanel.netConsole');
    default: {
      const _x: never = type;
      throw new Error(`Unhandled connection type: ${String(_x)}`);
    }
  }
}

/**
 * Status-bar transport token. Same copy as Connection type tiles/selector so MeshCore
 * TCP (stored as `'http'`) never surfaces as raw "HTTP".
 */
export function statusBarTransportLabel(
  t: Translate,
  type: ConnectionType | null | undefined,
  protocol: MeshProtocol,
): string {
  if (type == null) return '';
  return connectionPanelConnectionTypeLabel(t, type, protocol);
}

/** MQTT link status for the Connection tiles (sentence case, reuses `app.deviceStatus`). */
export function connectionPanelMqttStatusLabel(
  t: Translate,
  status: MQTTStatus,
  connectionLoss = false,
): string {
  if (status === 'error' || connectionLoss) return t('connectionPanel.tiles.error');
  if (status === 'connected') return t('app.deviceStatus.connected');
  if (status === 'connecting') return t('app.deviceStatus.connecting');
  return t('app.deviceStatus.disconnected');
}

/** TAK server status for the Connection tiles. */
export function connectionPanelTakStatusLabel(
  t: Translate,
  running: boolean,
  serverError: boolean,
  clientLoss: boolean,
): string {
  if (running && clientLoss) return t('connectionPanel.tiles.clientLost');
  if (running) return t('connectionPanel.tiles.running');
  if (serverError) return t('connectionPanel.tiles.error');
  return t('connectionPanel.tiles.stopped');
}

type TakRemoteLabelState = 'connected' | 'connecting' | 'error';

/** Remote relay state worth showing, or null while it is off without an error. */
function takRemoteLabelState(
  remote: Pick<TAKRemoteStatus, 'state' | 'error'>,
): TakRemoteLabelState | null {
  if (remote.state === 'connected') return 'connected';
  if (remote.error) return 'error';
  if (remote.state === 'connecting') return 'connecting';
  return null;
}

/** Remote relay status for the Connection TAK tile, or null while the relay is off. */
export function connectionPanelTakRemoteLabel(
  t: Translate,
  remote: Pick<TAKRemoteStatus, 'state' | 'error'>,
): string | null {
  switch (takRemoteLabelState(remote)) {
    case 'connected':
      return t('connectionPanel.tiles.remoteConnected');
    case 'connecting':
      return t('connectionPanel.tiles.remoteConnecting');
    case 'error':
      return t('connectionPanel.tiles.remoteError');
    default:
      return null;
  }
}

/** Status bar text and accessible name for the single TAK icon (local server + remote relay). */
export function takStatusBarLabels(
  t: Translate,
  running: boolean,
  clientLoss: boolean,
  remote: Pick<TAKRemoteStatus, 'state' | 'error'>,
): { label: string; ariaLabel: string } {
  const lost = running && clientLoss;
  const localLabel = lost ? t('app.takClientLost') : running ? t('app.takRunning') : null;
  const localAria = lost
    ? t('app.takClientLost')
    : running
      ? t('app.takServerRunning')
      : t('app.takServerStopped');
  const remoteState = takRemoteLabelState(remote);
  const remoteLabel =
    remoteState === 'connected'
      ? t('app.takRemoteConnected')
      : remoteState === 'connecting'
        ? t('app.takRemoteConnecting')
        : remoteState === 'error'
          ? t('app.takRemoteError')
          : null;
  if (!remoteLabel) {
    return { label: localLabel ?? t('app.takStopped'), ariaLabel: localAria };
  }
  if (!running) {
    const only = t('app.takRemoteOnly', { remote: remoteLabel });
    return { label: only, ariaLabel: only };
  }
  return {
    label: t('app.takWithRemote', { local: localLabel, remote: remoteLabel }),
    ariaLabel: t('app.takWithRemote', { local: localAria, remote: remoteLabel }),
  };
}
