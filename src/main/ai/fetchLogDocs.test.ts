// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearLogDocsCacheForTests,
  fetchLogDocsForAnalysis,
  LogDocsUnavailableError,
} from './fetchLogDocs';

afterEach(() => {
  clearLogDocsCacheForTests();
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

describe('fetchLogDocsForAnalysis', () => {
  it('selects sections from allowlisted markdown', async () => {
    const markdown = `## BLE connection\n\nCheck pairing.\n\n## Other\n\nNope.\n`;
    const fetchImpl = vi.fn((input: RequestInfo | URL) => {
      expect(requestUrl(input)).toContain(
        'raw.githubusercontent.com/Colorado-Mesh/mesh-client/main/docs/',
      );
      return Promise.resolve(new Response(markdown, { status: 200 }));
    });
    const result = await fetchLogDocsForAnalysis('meshtastic', ['ble-connection'], 50_000, {
      fetch: fetchImpl as unknown as typeof fetch,
      isOnline: () => true,
    });
    expect(result.docsUrl).toContain('/troubleshooting/');
    expect(result.docsText).toContain('BLE connection');
    expect(fetchImpl).toHaveBeenCalled();
  });

  it('fails closed when offline', async () => {
    await expect(
      fetchLogDocsForAnalysis('meshcore', ['mqtt'], 10_000, {
        fetch: vi.fn() as unknown as typeof fetch,
        isOnline: () => false,
      }),
    ).rejects.toBeInstanceOf(LogDocsUnavailableError);
  });

  it('fails closed on non-allowlisted redirects via fetch error', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new Error('redirect')));
    await expect(
      fetchLogDocsForAnalysis('reticulum', ['sidecar'], 10_000, {
        fetch: fetchImpl as unknown as typeof fetch,
        isOnline: () => true,
      }),
    ).rejects.toBeInstanceOf(LogDocsUnavailableError);
  });

  it('fetches preferred help-topic pages so MeshCore MQTT grounds on shared troubleshooting', async () => {
    const meshcoreMd = `## Trace route times out\n\nOne-way contacts or foreign nodes.\n`;
    const sharedMd = `### MQTT keeps disconnecting\n\nWireless interference or broker downtime.\n`;
    const fetchImpl = vi.fn((input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith('/troubleshooting-meshcore.md')) {
        return Promise.resolve(new Response(meshcoreMd, { status: 200 }));
      }
      if (url.endsWith('/troubleshooting.md')) {
        return Promise.resolve(new Response(sharedMd, { status: 200 }));
      }
      if (url.endsWith('/log-analysis.md')) {
        return Promise.resolve(new Response('## Log analysis\n\nHint.\n', { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected url ${url}`));
    });
    const result = await fetchLogDocsForAnalysis(
      'meshcore',
      ['mqtt', 'keepalive'],
      50_000,
      { fetch: fetchImpl as unknown as typeof fetch, isOnline: () => true },
      [{ anchor: 'mqtt-keeps-disconnecting', docsPage: 'troubleshooting' }],
      ['https://colorado-mesh.github.io/mesh-client/troubleshooting/#mqtt-keeps-disconnecting'],
    );
    expect(result.docsText).toContain('MQTT keeps disconnecting');
    expect(result.docsText).not.toContain('One-way contacts');
    expect(result.primaryDocsUrl).toContain('mqtt-keeps-disconnecting');
    expect(fetchImpl).toHaveBeenCalled();
  });
});
