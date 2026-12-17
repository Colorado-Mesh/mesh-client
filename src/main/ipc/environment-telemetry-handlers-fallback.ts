import { BrowserWindow, type IpcMain, type IpcMainInvokeEvent, session } from 'electron';

const WADAMESH_CONSOLE_PARTITION = 'persist:wadamesh-console';

export interface EnvironmentTelemetryIpcFallbackHandles {
  clearWadameshSessions: () => Promise<void>;
  closeWadameshSessionsForQuit: () => void;
}

export interface EnvironmentTelemetryIpcFallbackDeps {
  ipcMain: Pick<IpcMain, 'handle' | 'on'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

/** Channels registered by {@link registerEnvironmentTelemetryIpcHandlers} (preload must stay in sync). */
const ENVIRONMENT_TELEMETRY_IPC_CHANNELS = [
  'db:saveEnvironmentTelemetry',
  'db:getEnvironmentTelemetry',
  'db:claimLegacyEnvironmentTelemetryIdentity',
  'db:clearEnvironmentTelemetry',
  'db:pruneEnvironmentTelemetry',
  'db:saveRadioHealthSample',
  'db:getRadioHealthSamples',
  'db:clearRadioHealth',
  'db:pruneRadioHealth',
  'db:saveLinkTestRun',
  'db:getLinkTestRuns',
  'db:clearLinkTestRuns',
  'wadamesh:probeConsole',
  'wadamesh:openConsole',
  'wadamesh:webSettingsCode',
  'wadamesh:webSettingsConnect',
  'wadamesh:webSettingsRequest',
] as const;

/**
 * Lightweight IPC stubs when `environment-telemetry-handlers.js` fails to load.
 * Env history is non-critical — return empty / zero-change results instead of throwing.
 */
export function registerEnvironmentTelemetryIpcFallbackHandlers(
  deps: EnvironmentTelemetryIpcFallbackDeps,
): EnvironmentTelemetryIpcFallbackHandles {
  const { ipcMain, assertIpcSender } = deps;
  for (const channel of ENVIRONMENT_TELEMETRY_IPC_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      assertIpcSender(event, channel);
      if (channel === 'db:getEnvironmentTelemetry') return [];
      if (channel === 'db:getRadioHealthSamples' || channel === 'db:getLinkTestRuns') return [];
      if (channel === 'db:pruneEnvironmentTelemetry' || channel === 'db:pruneRadioHealth') return 0;
      if (channel === 'db:saveLinkTestRun') return { id: null };
      if (channel === 'wadamesh:probeConsole') {
        return { ok: false, error: 'Device console integration is unavailable.' };
      }
      if (channel === 'wadamesh:openConsole') return { ok: false };
      if (channel === 'wadamesh:webSettingsCode' || channel === 'wadamesh:webSettingsConnect') {
        return {
          ok: false,
          status: 'error',
          error: 'Device settings integration is unavailable.',
        };
      }
      if (channel === 'wadamesh:webSettingsRequest') {
        return { ok: false, error: 'Device settings integration is unavailable.' };
      }
      return { changes: 0 };
    });
  }
  ipcMain.on('db:saveLinkTestRunSync', (event) => {
    try {
      assertIpcSender(event, 'db:saveLinkTestRunSync');
    } catch {
      // catch-no-log-ok fallback sync handler must always reply before unload
    }
    event.returnValue = { id: null };
  });

  return {
    clearWadameshSessions: async () => {
      const consoleSession = session.fromPartition(WADAMESH_CONSOLE_PARTITION);
      const allWindows =
        typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [];
      for (const win of allWindows) {
        if (!win.isDestroyed() && win.webContents.session === consoleSession) {
          win.destroy();
        }
      }
      await consoleSession.clearStorageData();
      await consoleSession.clearCache();
      consoleSession.flushStorageData();
    },
    closeWadameshSessionsForQuit: () => undefined,
  };
}
