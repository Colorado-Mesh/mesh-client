import { useCallback, useMemo, useRef, useState } from 'react';

import { sanitizeLogMessage } from '@/main/sanitize-log-message';

import { connectionDriver } from '../../lib/drivers/ConnectionDriver';
import { errLikeToLogString } from '../../lib/errLikeToLogString';
import type { MeshcomDeviceSettingsSnapshot } from '../../lib/meshcom/meshcomDeviceSettings';
import { isMeshcomLinkUsable } from '../../lib/meshcom/meshcomLinkUsable';
import type { MeshComDeviceHandle } from '../../lib/protocols/MeshComProtocol';
import type { IdentityId } from '../../lib/types';

export interface MeshcomDeviceCommandsActions {
  /** True when the active MeshCom link supports device `--` commands. */
  available: boolean;
  transport: MeshComDeviceHandle['transport'] | null;
  /** Last settings snapshot read from the radio (null until first refresh). */
  settings: MeshcomDeviceSettingsSnapshot | null;
  run(command: string): Promise<{ command: string }>;
  /** Send `--settime` with the host's current UTC clock. */
  settimeNow(): Promise<{ command: string }>;
  /**
   * Read current node settings (`--info` / BLE HELLO) into {@link settings}. Pass the radio's
   * handle right after it opened: a replaced link can still be the identity's first one then.
   */
  refreshSettings(
    openedHandle?: MeshComDeviceHandle | null,
  ): Promise<MeshcomDeviceSettingsSnapshot | null>;
}

/** Transports that carry the MeshCom console / APP command channel. */
function meshcomDeviceCommandTransport(
  value: string | null | undefined,
): 'serial' | 'ble' | 'netconsole' | null {
  if (value === 'serial' || value === 'ble' || value === 'netconsole') return value;
  return null;
}

export interface UseMeshcomDeviceCommandsDeps {
  resolveIdentityId: () => IdentityId;
  /** Current connection transport from runtime state (udp/tcp/serial/ble/netconsole). */
  connectionType: string | null | undefined;
  /** Called when a settings refresh yields a callsign / operator name. */
  onSettings?: (snap: MeshcomDeviceSettingsSnapshot) => void;
}

interface SettingsByConnection {
  /** `${identityId}:${transport}` that owns `snap`. */
  key: string;
  /** Radio handle that produced `snap` (object identity); null when cleared. */
  handle: MeshComDeviceHandle | null;
  snap: MeshcomDeviceSettingsSnapshot | null;
}

function connectionSettingsKey(
  identityId: IdentityId,
  transport: MeshComDeviceHandle['transport'] | null,
): string {
  return `${identityId}:${transport ?? ''}`;
}

export function useMeshcomDeviceCommands(
  deps: UseMeshcomDeviceCommandsDeps,
): MeshcomDeviceCommandsActions {
  const { resolveIdentityId, connectionType, onSettings } = deps;
  const [settingsByConnection, setSettingsByConnection] = useState<SettingsByConnection>({
    key: '',
    handle: null,
    snap: null,
  });
  // Bumped on successful `run` so an in-flight settings read that started before a
  // mutating command (e.g. `--setgrc`) cannot commit a stale snapshot afterward.
  const settingsGenerationRef = useRef(0);

  const transport = useMemo((): MeshComDeviceHandle['transport'] | null => {
    if (
      connectionType === 'serial' ||
      connectionType === 'ble' ||
      connectionType === 'udp' ||
      connectionType === 'tcp' ||
      connectionType === 'netconsole'
    ) {
      return connectionType;
    }
    const handle = connectionDriver.getHandle(resolveIdentityId()) as MeshComDeviceHandle | null;
    return handle?.transport ?? null;
  }, [connectionType, resolveIdentityId]);

  const available = meshcomDeviceCommandTransport(transport) != null;
  const identityId = resolveIdentityId();
  const settingsKey = connectionSettingsKey(identityId, transport);
  const activeHandle = connectionDriver.getHandle(identityId) as MeshComDeviceHandle | null;
  // Expose snapshot only for the same identity/transport *and* the same radio handle that
  // produced it — reconnect on the same key must not reuse a prior FWVER for the RM gate.
  const settings =
    settingsByConnection.key === settingsKey &&
    settingsByConnection.handle != null &&
    settingsByConnection.handle === activeHandle
      ? settingsByConnection.snap
      : null;

  const run = useCallback(
    async (command: string): Promise<{ command: string }> => {
      const handle = connectionDriver.getHandle(resolveIdentityId()) as MeshComDeviceHandle | null;
      if (!handle) {
        throw new Error('Not connected to MeshCom radio');
      }
      const { sendMeshcomDeviceCommand, formatMeshcomDeviceCommandForLog } =
        await import('../../lib/meshcom/meshcomDeviceCommands');
      try {
        const result = await sendMeshcomDeviceCommand(handle, command);
        settingsGenerationRef.current += 1;
        console.debug(
          '[useMeshcomDeviceCommands] sent ' +
            sanitizeLogMessage(formatMeshcomDeviceCommandForLog(result.command)),
        );
        return result;
      } catch (e) {
        console.warn(
          'mcL0699 [useMeshcomDeviceCommands] ' +
            sanitizeLogMessage(formatMeshcomDeviceCommandForLog(command)) +
            ' failed: ' +
            sanitizeLogMessage(errLikeToLogString(e)),
        );
        throw e;
      }
    },
    [resolveIdentityId],
  );

  const settimeNow = useCallback(async () => {
    const { buildMeshcomSettimeCommand } = await import('../../lib/meshcom/meshcomDeviceCommands');
    return run(buildMeshcomSettimeCommand());
  }, [run]);

  const refreshSettings = useCallback(
    async (openedHandle?: MeshComDeviceHandle | null) => {
      const refreshIdentityId = resolveIdentityId();
      const handle =
        openedHandle ??
        (connectionDriver.getHandle(refreshIdentityId) as MeshComDeviceHandle | null);
      if (!handle || meshcomDeviceCommandTransport(handle.transport) == null) {
        setSettingsByConnection({
          key: connectionSettingsKey(refreshIdentityId, handle?.transport ?? null),
          handle: null,
          snap: null,
        });
        return null;
      }
      // Link already lost / reconnecting: a settings read would only fail; the reconnect re-reads.
      if (!isMeshcomLinkUsable(refreshIdentityId)) {
        console.debug('[useMeshcomDeviceCommands] settings refresh skipped — link not connected');
        return null;
      }
      const startedTransport = handle.transport;
      const startedKey = connectionSettingsKey(refreshIdentityId, startedTransport);
      const startedGeneration = settingsGenerationRef.current;
      try {
        const { refreshMeshcomDeviceSettings } =
          await import('../../lib/meshcom/refreshMeshcomDeviceSettings');
        const snap = await refreshMeshcomDeviceSettings(handle, refreshIdentityId);
        const currentIdentity = resolveIdentityId();
        const current = connectionDriver.getHandle(currentIdentity) as MeshComDeviceHandle | null;
        // Do not commit if the user switched radios / transports while the refresh ran.
        if (
          currentIdentity !== refreshIdentityId ||
          !current ||
          current !== handle ||
          current.transport !== startedTransport
        ) {
          if (!current || meshcomDeviceCommandTransport(current.transport) == null) {
            setSettingsByConnection({
              key: connectionSettingsKey(currentIdentity, current?.transport ?? null),
              handle: null,
              snap: null,
            });
          }
          return null;
        }
        // A successful device command ran while this read was in flight — keep the
        // published listen list / UI until a refresh that started after that command.
        if (settingsGenerationRef.current !== startedGeneration) {
          console.debug(
            '[useMeshcomDeviceCommands] settings refresh discarded — superseded by device command',
          );
          return null;
        }
        setSettingsByConnection({ key: startedKey, handle, snap });
        onSettings?.(snap);
        console.debug(
          '[useMeshcomDeviceCommands] settings refreshed call=' +
            sanitizeLogMessage(snap.callsign || '(none)'),
        );
        return snap;
      } catch (e) {
        if (!isMeshcomLinkUsable(refreshIdentityId)) {
          // The link dropped while the read was in flight; reconnect handles recovery.
          console.debug(
            '[useMeshcomDeviceCommands] settings refresh aborted by link loss ' +
              errLikeToLogString(e),
          );
          return null;
        }
        console.warn(
          'mcL0700 [useMeshcomDeviceCommands] settings refresh failed ' + errLikeToLogString(e),
        );
        return null;
      }
    },
    [onSettings, resolveIdentityId],
  );

  return useMemo(
    () => ({
      available,
      transport,
      settings,
      run,
      settimeNow,
      refreshSettings,
    }),
    [available, refreshSettings, run, settings, settimeNow, transport],
  );
}
