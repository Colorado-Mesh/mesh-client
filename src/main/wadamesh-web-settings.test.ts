// @vitest-environment node
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';

import {
  registerWadameshWebSettingsHandlers,
  resetWadameshWebSettingsForTests,
} from './wadamesh-web-settings';

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

interface FakeDevice {
  url: string;
  close: () => Promise<void>;
}

interface FakeDeviceHooks {
  onHello?: (client: WebSocket, text: string) => void;
  onCode?: (client: WebSocket, text: string) => void;
  onCfg?: (
    client: WebSocket,
    command: string,
    reply: (message: Record<string, unknown>) => void,
  ) => void;
}

const clientId = '0123456789abcdef0123456789abcdef';

function qOf(command: string): number {
  return Number(command.split(/\s+/)[2] || 0);
}

async function startFakeDevice(hooks: FakeDeviceHooks): Promise<FakeDevice> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => {
    server.once('listening', () => {
      resolve();
    });
  });
  server.on('connection', (client) => {
    client.on('message', (data: unknown) => {
      const text = Buffer.from(data as Uint8Array)
        .toString('utf8')
        .trim();
      if (text.startsWith('HELLO ')) {
        hooks.onHello?.(client, text);
        return;
      }
      if (text.startsWith('CODE ')) {
        hooks.onCode?.(client, text);
        return;
      }
      if (text.startsWith('@cfg ')) {
        hooks.onCfg?.(client, text, (message) => {
          client.send(Buffer.concat([Buffer.from([0x01]), Buffer.from(JSON.stringify(message))]));
        });
      }
    });
  });
  const address = server.address();
  if (address == null || typeof address === 'string') throw new Error('server address missing');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

function registerHandlers(): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  registerWadameshWebSettingsHandlers(
    {
      handle(channel: string, fn: Handler) {
        handlers.set(channel, fn);
      },
    },
    () => undefined,
  );
  return handlers;
}

describe('WADAMESH web settings main client', () => {
  const devices: FakeDevice[] = [];

  afterEach(async () => {
    resetWadameshWebSettingsForTests();
    while (devices.length > 0) {
      const device = devices.pop();
      if (device) await device.close();
    }
  });

  it('handles approval, categories, views and staged run commands', async () => {
    const commands: string[] = [];
    const device = await startFakeDevice({
      onHello: (client) => {
        client.send(Buffer.from('WAIT'));
        setTimeout(() => {
          client.send(Buffer.from('AUTH OK'));
        }, 25);
      },
      onCfg: (_client, command, reply) => {
        commands.push(command);
        const q = qOf(command);
        if (command.startsWith('@cfg cats ')) {
          reply({
            t: 'cfg',
            q,
            k: 'cats',
            dev: 'ThinkNode M9',
            g: [{ t: 'Radio', c: [{ id: 1, l: 'Display', e: 'display' }] }],
          });
          return;
        }
        if (command.startsWith('@cfg view ')) {
          reply({ t: 'cfg', q, k: 'view', ti: 'Display', p: '-', n: 1 });
          reply({
            t: 'cfg',
            q,
            k: 'items',
            a: [{ i: 0, k: 'switch', t: 'Clock', v: 0 }],
          });
          reply({ t: 'cfg', q, k: 'end' });
          return;
        }
        if (command.includes(' clr ')) {
          reply({ t: 'cfg', q, k: 'ok' });
          return;
        }
        if (command.includes(' set ')) {
          reply({ t: 'cfg', q, k: 'ok' });
          return;
        }
        if (command.includes(' run ')) {
          reply({ t: 'cfg', q, k: 'done' });
        }
      },
    });
    devices.push(device);
    const handlers = registerHandlers();
    const connect = handlers.get('wadamesh:webSettingsConnect');
    const request = handlers.get('wadamesh:webSettingsRequest');
    if (!connect || !request) throw new Error('missing handlers');

    const first = (await connect({} as IpcMainInvokeEvent, device.url, clientId)) as {
      ok: boolean;
      status: string;
    };
    expect(first).toMatchObject({ ok: false, status: 'waiting' });

    await vi.waitFor(async () => {
      const status = (await connect({} as IpcMainInvokeEvent, device.url, clientId)) as {
        ok: boolean;
      };
      expect(status.ok).toBe(true);
    });

    const cats = (await request({} as IpcMainInvokeEvent, device.url, clientId, {
      op: 'cats',
    })) as {
      ok: boolean;
      kind: string;
    };
    expect(cats).toMatchObject({ ok: true, kind: 'cats' });

    const view = (await request({} as IpcMainInvokeEvent, device.url, clientId, {
      op: 'view',
      catId: 1,
      path: '-',
    })) as { ok: boolean; data: { view: { ti: string }; items: unknown[] } };
    expect(view.ok).toBe(true);
    expect(view.data.view.ti).toBe('Display');
    expect(view.data.items).toHaveLength(1);
    const badView = (await request({} as IpcMainInvokeEvent, device.url, clientId, {
      op: 'view',
      catId: 1,
      path: '../x',
    })) as { ok: boolean };
    expect(badView.ok).toBe(false);

    const run = (await request({} as IpcMainInvokeEvent, device.url, clientId, {
      op: 'run',
      catId: 1,
      path: '-',
      index: -1,
      itemCount: 1,
      confirm: false,
      changes: [{ index: 0, value: '1' }],
    })) as { ok: boolean; kind: string; data: { kind: string } };
    expect(run).toMatchObject({ ok: true, kind: 'run', data: { kind: 'done' } });
    expect(commands.some((command) => command.startsWith('@cfg clr '))).toBe(true);
    expect(
      commands.some((command) => command.startsWith('@cfg set ') && command.endsWith(' 0 1')),
    ).toBe(true);
    expect(
      commands.some(
        (command) => command.startsWith('@cfg run ') && command.endsWith(' 1 - -1 1 0'),
      ),
    ).toBe(true);
  });

  it('supports the 6-digit code fallback after WAIT', async () => {
    const device = await startFakeDevice({
      onHello: (client) => {
        client.send(Buffer.from('WAIT'));
      },
      onCode: (client, text) => {
        if (text === `CODE ${clientId} 123456`) client.send(Buffer.from('AUTH OK'));
        else client.send(Buffer.from('ERR invalid code'));
      },
    });
    devices.push(device);
    const handlers = registerHandlers();
    const connect = handlers.get('wadamesh:webSettingsConnect');
    const code = handlers.get('wadamesh:webSettingsCode');
    if (!connect || !code) throw new Error('missing handlers');
    const first = (await connect({} as IpcMainInvokeEvent, device.url, clientId)) as {
      status: string;
    };
    expect(first.status).toBe('waiting');

    const wrong = (await code({} as IpcMainInvokeEvent, device.url, clientId, '000000')) as {
      ok: boolean;
      status: string;
    };
    expect(wrong.ok).toBe(false);
    expect(wrong.status).toBe('error');

    const good = (await code({} as IpcMainInvokeEvent, device.url, clientId, '123456')) as {
      ok: boolean;
    };
    expect(good.ok).toBe(true);
  });

  it('waits for the device grant before retrying an owner-confirmed change', async () => {
    const device = await startFakeDevice({
      onHello: (client) => {
        client.send(Buffer.from('AUTH OK'));
      },
      onCfg: (client, command, reply) => {
        const q = qOf(command);
        if (command.includes(' run ') && command.endsWith(' 0')) {
          reply({ t: 'cfg', q, k: 'ask', m: 'Reset the device?', ap: 1 });
          setTimeout(() => {
            client.send(
              Buffer.concat([
                Buffer.from([0x01]),
                Buffer.from(JSON.stringify({ t: 'cfg', q, k: 'grant', g: 1 })),
              ]),
            );
          }, 15);
          return;
        }
        if (command.includes(' run ')) {
          reply({ t: 'cfg', q, k: 'done' });
          return;
        }
        reply({ t: 'cfg', q, k: 'ok' });
      },
    });
    devices.push(device);
    const handlers = registerHandlers();
    const connect = handlers.get('wadamesh:webSettingsConnect');
    const request = handlers.get('wadamesh:webSettingsRequest');
    if (!connect || !request) throw new Error('missing handlers');
    expect(
      (await connect({} as IpcMainInvokeEvent, device.url, clientId)) as { ok: boolean },
    ).toMatchObject({
      ok: true,
    });

    const ask = (await request({} as IpcMainInvokeEvent, device.url, clientId, {
      op: 'run',
      catId: 1,
      path: '-',
      index: 0,
      itemCount: 1,
      confirm: false,
      changes: [],
    })) as {
      ok: boolean;
      data: { kind: string; granted?: boolean };
    };
    expect(ask).toMatchObject({
      ok: true,
      data: { kind: 'ask', granted: true },
    });
  });

  it('rejects malformed addresses, browser ids and run paths', async () => {
    const handlers = registerHandlers();
    const connect = handlers.get('wadamesh:webSettingsConnect');
    const request = handlers.get('wadamesh:webSettingsRequest');
    if (!connect || !request) throw new Error('missing handlers');
    expect(
      (await connect({} as IpcMainInvokeEvent, 'ws://host:8765', clientId)) as { ok: boolean },
    ).toMatchObject({ ok: false });
    expect(
      (await connect({} as IpcMainInvokeEvent, 'http://host:8765', 'bad-id')) as {
        ok: boolean;
      },
    ).toMatchObject({ ok: false });

    const badView = (await request({} as IpcMainInvokeEvent, 'http://host:8765', clientId, {
      op: 'view',
      catId: 1,
      path: '../x',
    })) as { ok: boolean };
    expect(badView.ok).toBe(false);
  });
});
