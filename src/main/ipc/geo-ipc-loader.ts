import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';

import { sanitizeLogMessage } from '../log-service';
import { assertIpcSender } from '../validate-ipc-sender';

/**
 * Load the geo IPC (place lookup + boundary packs) as the sibling `geo-handlers.js`.
 * The resolver, gazetteer cache and boundary orchestration stay out of the measured main bundle.
 */
export function registerGeoIpcHandlers(): void {
  void (async () => {
    try {
      const mod =
        // fallow-ignore-next-line test-only-branch -- mirrors the index/beacon lazy-load pattern
        (
          process.env.VITEST
            ? await import('./geo-handlers')
            : await import(pathToFileURL(path.join(__dirname, 'geo-handlers.js')).href)
        ) as {
          registerGeoIpcHandlers: (deps: {
            assertIpcSender: (event: IpcMainInvokeEvent | IpcMainEvent, channel: string) => void;
          }) => void;
        };
      mod.registerGeoIpcHandlers({ assertIpcSender });
    } catch (err: unknown) {
      console.error(
        'mcL1610 [main] geo IPC registration failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
    }
  })();
}
