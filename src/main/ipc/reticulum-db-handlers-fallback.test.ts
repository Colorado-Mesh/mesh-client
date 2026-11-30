// @vitest-environment node
import type { IpcMainInvokeEvent } from 'electron';
import { describe, expect, it } from 'vitest';

import { registerReticulumDbIpcFallbackHandlers } from './reticulum-db-handlers-fallback';

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

describe('registerReticulumDbIpcFallbackHandlers', () => {
  it('returns empty lists for reads and rejects mutations', () => {
    const handlers = new Map<string, IpcHandler>();
    registerReticulumDbIpcFallbackHandlers({
      assertIpcSender: () => {},
      ipcMain: {
        handle(channel, fn) {
          handlers.set(channel, fn);
        },
      },
    });
    const event = {} as IpcMainInvokeEvent;
    expect(handlers.get('db:getReticulumIdentityActivity')?.(event)).toEqual([]);
    expect(handlers.get('db:getReticulumMessages')?.(event)).toEqual([]);
    expect(handlers.get('db:importBlockedContacts')?.(event, 'reticulum', 'id', [])).toEqual({
      imported: 0,
      skipped: 0,
    });
    expect(() =>
      handlers.get('db:importBlockedContacts')?.(event, 'reticulum', 'id', ['abcd']),
    ).toThrow(/Reticulum database unavailable/);
    expect(() => handlers.get('db:saveReticulumMessage')?.(event)).toThrow(
      /Reticulum database unavailable/,
    );
  });
});
