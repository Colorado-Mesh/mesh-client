// @vitest-environment node
/**
 * Loopback integration for the connection troubleshooter probes. These use real sockets on
 * 127.0.0.1 (no Electron, no radio), so they run on Linux, macOS, and Windows in `check:pr`.
 * They cover the default probes that the preflight IPC uses; the TCP bridge's own drop and
 * reconnect behaviour is covered by the Electron connection smoke.
 */
import dgram from 'node:dgram';
import net from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createDefaultConnectionPreflightProbes,
  runConnectionPreflight,
} from './ipc/connection-preflight-handlers';

const servers: net.Server[] = [];
const sockets: dgram.Socket[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => {
            resolve();
          });
        }),
    ),
  );
  await Promise.all(
    sockets.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => {
            resolve();
          });
        }),
    ),
  );
});

function listen(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    servers.push(server);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('no port'));
    });
  });
}

/** A port that was just released: a fresh listener closed again, so nothing accepts on it. */
async function closedPort(): Promise<number> {
  const port = await listen();
  await new Promise<void>((resolve) => {
    const server = servers.pop();
    server?.close(() => {
      resolve();
    });
  });
  return port;
}

describe('connection preflight loopback probes', () => {
  it('reports an open TCP port on loopback', async () => {
    const port = await listen();
    const probes = createDefaultConnectionPreflightProbes({ platform: 'linux' });
    await expect(probes.probeTcp('127.0.0.1', port, 1_500)).resolves.toBe('open');
  });

  it('reports a refused TCP port on loopback', async () => {
    const port = await closedPort();
    const probes = createDefaultConnectionPreflightProbes({ platform: 'linux' });
    await expect(probes.probeTcp('127.0.0.1', port, 1_500)).resolves.toBe('refused');
  });

  it('suggests the sibling port that actually answers', async () => {
    // Meshtastic tries 4403 first. Only the HTTP sibling (80) answers, backed by a real listener.
    const httpListener = await listen();
    const probes = createDefaultConnectionPreflightProbes({ platform: 'linux' });
    const report = await runConnectionPreflight(
      { protocol: 'meshtastic', transport: 'tcp', host: '127.0.0.1', port: 4403 },
      {
        ...probes,
        probeTcp: (host, port, timeout) =>
          port === 80
            ? probes.probeTcp(host, httpListener, timeout)
            : Promise.resolve('refused' as const),
      },
    );
    const siblings = report.checks.find((c) => c.id === 'tcp_sibling_ports');
    expect(siblings).toMatchObject({ status: 'warn', code: 'sibling_port_open' });
    expect(siblings?.openPorts).toEqual([80]);
  });

  it('reports a UDP port that another socket already holds', async () => {
    const holder = dgram.createSocket('udp4');
    sockets.push(holder);
    await new Promise<void>((resolve) =>
      holder.bind(0, '0.0.0.0', () => {
        resolve();
      }),
    );
    const { port } = holder.address();

    const probes = createDefaultConnectionPreflightProbes({ platform: 'linux' });
    await expect(probes.probeUdpBind(port)).resolves.toBe('in_use');
  });

  it('reports a free UDP port once the holder has released it', async () => {
    const probeSocket = dgram.createSocket('udp4');
    await new Promise<void>((resolve) =>
      probeSocket.bind(0, '0.0.0.0', () => {
        resolve();
      }),
    );
    const { port } = probeSocket.address();
    await new Promise<void>((resolve) =>
      probeSocket.close(() => {
        resolve();
      }),
    );

    const probes = createDefaultConnectionPreflightProbes({ platform: 'linux' });
    await expect(probes.probeUdpBind(port)).resolves.toBe('free');
  });
});
