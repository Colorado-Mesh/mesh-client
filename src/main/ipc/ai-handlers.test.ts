import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ipcMain, net } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AI_ON_DEVICE_MAX_PROMPT_BYTES } from '../../shared/ai-types';
import { AiModelPackManager } from '../ai/local/modelPackManager';
import * as ensureMlxHelperModule from '../ai/os/ensureMlxHelper';
import { MlxAiHelper } from '../ai/os/mlxAiHelper';
import * as mlxHelperInstall from '../ai/os/mlxHelperInstall';
import { assertIpcSender } from '../validate-ipc-sender';
import { registerAiHandlers } from './ai-handlers';

const fixture = vi.hoisted(() => ({ directory: '', fetch: vi.fn() }));
vi.mock('electron', () => ({
  app: {
    getPath: () => fixture.directory,
    getAppPath: () => fixture.directory,
    isPackaged: false,
    whenReady: () => Promise.resolve(),
  },
  ipcMain: { handle: vi.fn() },
  net: { fetch: fixture.fetch },
  protocol: { handle: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}));
vi.mock('undici', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('undici');
  return { ...actual, fetch: fixture.fetch };
});
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(() => Promise.resolve({ address: '8.8.8.8', family: 4 })),
}));
vi.mock('../validate-ipc-sender', () => ({ assertIpcSender: vi.fn() }));
vi.mock('../db-ipc-lifecycle', () => ({ getDbForIpc: vi.fn() }));
let dispose: () => void;
const settings = new Map<string, string>();
const send = vi.fn();
function handler(name: string) {
  const found = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === name);
  if (!found) throw new Error(name);
  return found[1] as (event: unknown, value?: unknown) => Promise<unknown>;
}
const request = {
  requestId: 'id',
  conversationLabel: 'chat',
  protocol: 'meshcore',
  surface: 'channel',
  locale: 'en',
  scope: { kind: 'unread' },
  messages: [{ at: 1, sender: 'Alice', body: 'private transcript' }],
};
beforeEach(async () => {
  vi.clearAllMocks();
  settings.clear();
  fixture.directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mesh-ai-ipc-'));
  vi.spyOn(ensureMlxHelperModule, 'ensureMlxHelper').mockResolvedValue({
    available: false,
    reason: 'helperMissing',
    binaryPath: null,
  });
  dispose = registerAiHandlers({
    getSetting: (key) => settings.get(key),
    setSetting: (key, value) => {
      settings.set(key, value);
    },
    getWebContents: () => ({ isDestroyed: () => false, send }) as unknown as Electron.WebContents,
  });
});
afterEach(async () => {
  dispose();
  await fs.rm(fixture.directory, { recursive: true, force: true });
});
describe('AI IPC lifecycle and opt-in', () => {
  it('charges the summarize limiter for every multi-pass child map step', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'llama3.2-3b-instruct-q4',
      }),
    );
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    try {
      for (let index = 0; index < 120; index++) {
        expect(
          await handler('ai:summarize')(
            {},
            { ...request, requestId: `pass-${index}`, jobId: 'one-job', mode: 'map' },
          ),
        ).toMatchObject({ ok: true });
      }
      await expect(
        handler('ai:summarize')(
          {},
          { ...request, requestId: 'too-many-same-job', jobId: 'one-job', mode: 'map' },
        ),
      ).rejects.toThrow(/rate limit exceeded/);
      await expect(
        handler('ai:summarize')(
          {},
          { ...request, requestId: 'too-many-new-job', jobId: 'new-job', mode: 'map' },
        ),
      ).rejects.toThrow(/rate limit exceeded/);
    } finally {
      verify.mockRestore();
    }
  });
  it('charges the summarize limiter before rejecting malformed payloads', async () => {
    for (let index = 0; index < 120; index++) {
      await expect(handler('ai:summarize')({}, { requestId: `bad-${index}` })).rejects.toThrow(
        'Invalid AI summary request',
      );
    }
    await expect(handler('ai:summarize')({}, { requestId: 'too-many-bad' })).rejects.toThrow(
      /rate limit exceeded/,
    );
  });
  it.each(['linux', 'darwin', 'win32'])('keeps disabled operations inert on %s', async () => {
    expect(await handler('ai:getStatus')({})).toMatchObject({ enabled: false, engine: null });
    expect(await handler('ai:summarize')({}, request)).toEqual({ ok: false, reason: 'disabled' });
    expect(await handler('ai:listLocalModels')({})).toEqual([]);
    expect(await handler('ai:installLocalModel')({}, 'llama3.2-3b-instruct-q4')).toEqual({
      ok: false,
      reason: 'disabled',
    });
    await handler('ai:probeOsAi')({});
    expect(net.fetch).not.toHaveBeenCalled();
    expect(await fs.readdir(fixture.directory)).toEqual([]);
  });
  it('guards sender, validates IPC shapes and refuses remote HTTP or unacknowledged endpoint', async () => {
    vi.mocked(assertIpcSender).mockImplementationOnce(() => {
      throw new Error('unauthorized');
    });
    await expect(handler('ai:getStatus')({})).rejects.toThrow('unauthorized');
    await handler('ai:setEnabled')({}, true);
    await expect(handler('ai:setEnabled')({}, 'true')).rejects.toThrow();
    for (const c of [
      { baseUrl: 'http://public.test', allowRemote: true },
      { baseUrl: 'https://public.test', allowRemote: false },
    ])
      await expect(
        handler('ai:setConfig')(
          {},
          { engine: 'remote', wireFormat: 'openai', model: 'test', ...c },
        ),
      ).rejects.toThrow();
    expect(net.fetch).not.toHaveBeenCalled();
  });
  it('distinguishes ready endpoint configuration from a missing model', async () => {
    await handler('ai:setEnabled')({}, true);
    await handler('ai:setConfig')(
      {},
      { engine: 'local', wireFormat: 'openai', baseUrl: 'http://127.0.0.1:1234', model: 'test' },
    );
    vi.mocked(net.fetch).mockResolvedValue(new Response('{"data":[{"id":"test"}]}'));
    expect(await handler('ai:testConfig')({})).toEqual({ ok: true });
    await handler('ai:setConfig')(
      {},
      { engine: 'local', wireFormat: 'openai', baseUrl: 'http://127.0.0.1:1234', model: '' },
    );
    expect(await handler('ai:testConfig')({})).toEqual({ ok: false, reason: 'notConfigured' });
  });
  it('reports bundled readiness without a failure reason on success', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'llama3.2-3b-instruct-q4',
      }),
    );
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    try {
      expect(await handler('ai:testConfig')({})).toEqual({ ok: true });
      verify.mockResolvedValue(false);
      expect(await handler('ai:testConfig')({})).toEqual({ ok: false, reason: 'engineNotReady' });
    } finally {
      verify.mockRestore();
    }
  });
  it('cancels stalled model verification and accepts a retry before it resolves', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'llama3.2-3b-instruct-q4',
      }),
    );
    let finish!: (value: boolean) => void;
    const verify = vi
      .spyOn(AiModelPackManager.prototype, 'verify')
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue(true);
    try {
      const pending = handler('ai:summarize')({}, request);
      await vi.waitFor(() => {
        expect(verify).toHaveBeenCalledOnce();
      });
      await handler('ai:cancel')({}, request.requestId);
      expect(await pending).toEqual({ ok: false, reason: 'cancelled' });
      const retry = await handler('ai:summarize')(
        {},
        {
          ...request,
          requestId: 'retry',
          messages: Array.from({ length: 98 }, (_, at) => ({
            at,
            sender: 'Alice',
            body: 'Dense message '.repeat(8),
          })),
        },
      );
      expect(retry).toMatchObject({ ok: true, localJob: { truncated: true } });
      const prompt = (retry as { localJob: { system: string; user: string } }).localJob;
      expect(Buffer.byteLength(prompt.system + prompt.user)).toBeLessThanOrEqual(
        AI_ON_DEVICE_MAX_PROMPT_BYTES,
      );
      finish(true);
      await Promise.resolve();
    } finally {
      verify.mockRestore();
    }
  });
  it.each([
    'removed-model',
    'qwen2.5-0.5b-instruct-q4',
    'qwen3-1.7b-instruct-q4',
    'llama3.2-1b-instruct-q4',
    'smollm2-1.7b-instruct-q4',
  ])(
    'reports removed model %s as not ready without verifying an unknown pack',
    async (localModelId) => {
      settings.set('aiEnabled', '1');
      settings.set(
        'aiProviderConfig',
        JSON.stringify({
          engine: 'bundled',
          model: '',
          baseUrl: '',
          localModelId,
        }),
      );
      const verify = vi.spyOn(AiModelPackManager.prototype, 'verify');
      try {
        expect(await handler('ai:testConfig')({})).toEqual({ ok: false, reason: 'engineNotReady' });
        expect(verify).not.toHaveBeenCalled();
        expect(await handler('ai:summarize')({}, request)).toEqual({
          ok: false,
          reason: 'engineNotReady',
        });
        expect(await handler('ai:getStatus')({})).toMatchObject({
          localEngine: { ready: false, modelId: null },
        });
        expect(await fs.readdir(fixture.directory)).toEqual([]);
      } finally {
        verify.mockRestore();
      }
    },
  );
  it('streams exactly one terminal event and hides stored API keys', async () => {
    await handler('ai:setEnabled')({}, true);
    const status = await handler('ai:setConfig')(
      {},
      {
        engine: 'remote',
        wireFormat: 'openai',
        model: 'test',
        baseUrl: 'https://provider.test',
        allowRemote: true,
        apiKey: 'secret',
      },
    );
    expect(status).toMatchObject({ hasApiKey: true });
    expect(JSON.stringify(status)).not.toContain('secret');
    vi.mocked(net.fetch).mockResolvedValue(
      new Response('data: {"choices":[{"delta":{"content":"summary"}}]}\n\ndata: [DONE]\n\n'),
    );
    expect(await handler('ai:summarize')({}, request)).toEqual({
      ok: true,
      summaryInput: { messageCount: 1, truncated: false },
    });
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        'ai:summaryDone',
        expect.objectContaining({ text: 'summary', messageCount: 1 }),
      );
    });
    expect(
      send.mock.calls.filter(
        ([channel]) => channel === 'ai:summaryDone' || channel === 'ai:summaryError',
      ),
    ).toHaveLength(1);
  });
  it('aborts pending requests and prevents late completion after disable', async () => {
    await handler('ai:setEnabled')({}, true);
    await handler('ai:setConfig')(
      {},
      { engine: 'local', wireFormat: 'openai', model: 'test', baseUrl: 'http://127.0.0.1:1234' },
    );
    vi.mocked(net.fetch).mockImplementation(
      async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('private provider detail'));
            },
            { once: true },
          );
        }),
    );
    await handler('ai:summarize')({}, request);
    await vi.waitFor(() => {
      expect(net.fetch).toHaveBeenCalled();
    });
    await handler('ai:setEnabled')({}, false);
    await Promise.resolve();
    expect(send.mock.calls.filter(([channel]) => channel === 'ai:summaryDone')).toHaveLength(0);
  });
  it('accepts empty messages for a follow-up on the bundled engine', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'llama3.2-3b-instruct-q4',
      }),
    );
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    try {
      const result = await handler('ai:summarize')(
        {},
        {
          ...request,
          messages: [],
          followUp: {
            question: 'How would they expand it?',
            summary: '• Trashcan13 suggested expanding the mesh.',
            turns: [],
            contextKind: 'none',
          },
        },
      );
      expect(result).toMatchObject({ ok: true });
      expect((result as { localJob?: { user: string } }).localJob?.user).toContain(
        'How would they expand it?',
      );
    } finally {
      verify.mockRestore();
    }
  });
  it('rejects a disabled follow-up without starting inference', async () => {
    expect(
      await handler('ai:summarize')(
        {},
        {
          ...request,
          messages: [],
          followUp: {
            question: 'How?',
            summary: '• Summary',
            turns: [],
            contextKind: 'none',
          },
        },
      ),
    ).toEqual({ ok: false, reason: 'disabled' });
  });

  it('clears the selected model when removing it from disk', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'llama3.2-3b-instruct-q4',
      }),
    );
    const remove = vi.spyOn(AiModelPackManager.prototype, 'delete').mockResolvedValue();
    const listed = [
      {
        id: 'llama3.2-3b-instruct-q4',
        name: 'Llama',
        paramsLabel: '3B',
        downloadBytes: 1,
        diskBytes: 1,
        license: 'MIT',
        installed: false,
        runtime: 'wllama' as const,
      },
    ];
    const list = vi.spyOn(AiModelPackManager.prototype, 'list').mockResolvedValue(listed);
    try {
      expect(await handler('ai:removeLocalModel')({}, 'llama3.2-3b-instruct-q4')).toEqual(listed);
      expect(remove).toHaveBeenCalledWith('llama3.2-3b-instruct-q4');
      expect(JSON.parse(settings.get('aiProviderConfig') ?? '{}')).toMatchObject({
        engine: 'bundled',
        localModelId: null,
      });
    } finally {
      remove.mockRestore();
      list.mockRestore();
    }
  });

  it('removes an orphan without clearing the selected engine', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'qwen3-1.7b-instruct-q4',
        timeoutSeconds: 600,
      }),
    );
    const remove = vi.spyOn(AiModelPackManager.prototype, 'delete').mockResolvedValue();
    const list = vi.spyOn(AiModelPackManager.prototype, 'list').mockResolvedValue([
      {
        id: 'qwen2.5-1.5b-instruct-q4',
        name: 'Qwen2.5',
        paramsLabel: '1.5B',
        downloadBytes: 1,
        diskBytes: 1,
        license: 'Apache-2.0',
        installed: true,
        runtime: 'wllama' as const,
      },
    ]);
    try {
      const result = await handler('ai:removeLocalModel')({}, 'qwen3-1.7b-instruct-q4');
      expect(result).toHaveLength(1);
      expect(JSON.parse(settings.get('aiProviderConfig') ?? '{}')).toEqual(
        expect.objectContaining({
          engine: 'bundled',
          localModelId: null,
          timeoutSeconds: 600,
        }),
      );
      expect(await handler('ai:getStatus')({})).toMatchObject({
        engine: 'bundled',
        timeoutSeconds: 600,
      });
    } finally {
      remove.mockRestore();
      list.mockRestore();
    }
  });

  it.each(['linux', 'darwin', 'win32'])(
    'rejects traversal ids in ai:removeLocalModel and keeps disabled removal inert on %s',
    async () => {
      const sentinel = path.join(fixture.directory, 'sentinel.db');
      await fs.writeFile(sentinel, 'keep');
      await fs.mkdir(path.join(fixture.directory, 'ai-models', 'llama3.2-1b-instruct-q4'), {
        recursive: true,
      });
      // Disabled AI still rejects invalid ids and does not touch disk for valid ids.
      for (const badId of ['.', '..', '...', '.hidden', 'a..b', 'model.']) {
        await expect(handler('ai:removeLocalModel')({}, badId)).rejects.toThrow('Invalid AI model');
      }
      expect(await handler('ai:removeLocalModel')({}, 'llama3.2-1b-instruct-q4')).toEqual([]);
      expect(await fs.readdir(path.join(fixture.directory, 'ai-models'))).toEqual([
        'llama3.2-1b-instruct-q4',
      ]);
      // Even when enabled, traversal ids are rejected and userData stays intact.
      settings.set('aiEnabled', '1');
      for (const badId of ['.', '..', '...', '.hidden', 'a..b']) {
        await expect(handler('ai:removeLocalModel')({}, badId)).rejects.toThrow('Invalid AI model');
      }
      expect(await fs.readFile(sentinel, 'utf8')).toBe('keep');
    },
  );

  it('releases the active summary slot when prompt preparation throws', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'llama3.2-3b-instruct-q4',
      }),
    );
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    const promptLoader = await import('../ai/loadFollowUpPrompt');
    const prepareSpy = vi
      .spyOn(promptLoader, 'loadSummarizePromptPrepare')
      .mockRejectedValueOnce(new Error('prompt boom'));
    try {
      await expect(
        handler('ai:summarize')({}, { ...request, requestId: 'throw-1' }),
      ).rejects.toThrow('prompt boom');
      const next = await handler('ai:summarize')({}, { ...request, requestId: 'recover-2' });
      expect(next).toMatchObject({ ok: true });
    } finally {
      prepareSpy.mockRestore();
      verify.mockRestore();
    }
  });

  it('sanitizes ensureMlxHelper rejection details in console.warn', async () => {
    const manifest = await import('../ai/local/modelManifest');
    const appleSilicon = vi.spyOn(manifest, 'isAppleSiliconMac').mockReturnValue(true);
    const host = vi.spyOn(mlxHelperInstall, 'isMlxHelperInstallComplete').mockReturnValue(false);
    const ensureSpy = vi
      .spyOn(ensureMlxHelperModule, 'ensureMlxHelper')
      .mockRejectedValueOnce(new Error('bad\r\nFAKE LINE'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await handler('ai:setEnabled')({}, true);
      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalledWith(
          'mcL0154 [ai] ensureMlxHelper on enable failed',
          expect.any(String),
        );
      });
      const loggedArg = String(warn.mock.calls[0]?.[1] ?? '');
      expect(loggedArg).not.toMatch(/[\r\n]/);
      expect(loggedArg).toContain('bad');
    } finally {
      warn.mockRestore();
      ensureSpy.mockRestore();
      host.mockRestore();
      appleSilicon.mockRestore();
    }
  });

  it('removes retired on-disk packs that are no longer in the catalog', async () => {
    settings.set('aiEnabled', '1');
    const remove = vi.spyOn(AiModelPackManager.prototype, 'delete').mockResolvedValue();
    const list = vi.spyOn(AiModelPackManager.prototype, 'list').mockResolvedValue([]);
    try {
      expect(await handler('ai:removeLocalModel')({}, 'llama3.2-1b-instruct-q4')).toEqual([]);
      expect(remove).toHaveBeenCalledWith('llama3.2-1b-instruct-q4');
    } finally {
      remove.mockRestore();
      list.mockRestore();
    }
  });

  it('rejects installing a catalog pack that is unavailable on this host', async () => {
    settings.set('aiEnabled', '1');
    const manifest = await import('../ai/local/modelManifest');
    const available = vi.spyOn(manifest, 'isCatalogPackAvailable').mockReturnValue(false);
    const install = vi.spyOn(AiModelPackManager.prototype, 'install');
    try {
      await expect(handler('ai:installLocalModel')({}, 'qwen2.5-1.5b-instruct-q4')).rejects.toThrow(
        'Invalid AI model',
      );
      expect(install).not.toHaveBeenCalled();
      expect(available).toHaveBeenCalled();
    } finally {
      available.mockRestore();
      install.mockRestore();
    }
  });

  it('rejects MLX install and select off Apple Silicon hosts', async () => {
    settings.set('aiEnabled', '1');
    const manifest = await import('../ai/local/modelManifest');
    const available = vi
      .spyOn(manifest, 'isCatalogPackAvailable')
      .mockImplementation((pack) => pack.runtime !== 'mlx');
    const install = vi.spyOn(AiModelPackManager.prototype, 'install');
    try {
      await expect(
        handler('ai:installLocalModel')({}, 'qwen2.5-1.5b-instruct-mlx-4bit'),
      ).rejects.toThrow('Invalid AI model');
      await expect(
        handler('ai:selectLocalModel')({}, 'qwen2.5-1.5b-instruct-mlx-4bit'),
      ).rejects.toThrow('Invalid AI model');
      expect(install).not.toHaveBeenCalled();
    } finally {
      available.mockRestore();
      install.mockRestore();
    }
  });

  it('allows MLX download but rejects select when the Metal helper binary is missing', async () => {
    settings.set('aiEnabled', '1');
    const manifest = await import('../ai/local/modelManifest');
    const appleSilicon = vi.spyOn(manifest, 'isAppleSiliconMac').mockReturnValue(true);
    const available = vi.spyOn(manifest, 'isCatalogPackAvailable').mockReturnValue(true);
    const host = vi.spyOn(mlxHelperInstall, 'isMlxHelperInstallComplete').mockReturnValue(false);
    const install = vi
      .spyOn(AiModelPackManager.prototype, 'install')
      .mockResolvedValue({ ok: true });
    const list = vi.spyOn(AiModelPackManager.prototype, 'list').mockResolvedValue([
      {
        id: 'qwen2.5-1.5b-instruct-mlx-4bit',
        name: 'Qwen',
        paramsLabel: '1.5B',
        downloadBytes: 1,
        diskBytes: 1,
        license: 'Apache-2.0',
        installed: false,
        runtime: 'mlx',
      },
      {
        id: 'llama3.2-3b-instruct-mlx-4bit',
        name: 'Llama',
        paramsLabel: '3B',
        downloadBytes: 1,
        diskBytes: 1,
        license: 'Llama',
        installed: false,
        runtime: 'mlx',
      },
    ]);
    try {
      expect(await handler('ai:listLocalModels')({})).toHaveLength(2);
      expect(await handler('ai:installLocalModel')({}, 'qwen2.5-1.5b-instruct-mlx-4bit')).toEqual({
        ok: true,
      });
      expect(install).toHaveBeenCalledWith('qwen2.5-1.5b-instruct-mlx-4bit');
      await expect(
        handler('ai:selectLocalModel')({}, 'qwen2.5-1.5b-instruct-mlx-4bit'),
      ).rejects.toThrow('Invalid AI model');
      await vi.waitFor(async () => {
        expect(await handler('ai:getStatus')({})).toMatchObject({
          mlxHelperAvailable: false,
          mlxHelperStatus: 'unavailable',
          mlxHelperReason: 'helperMissing',
        });
      });
    } finally {
      appleSilicon.mockRestore();
      available.mockRestore();
      host.mockRestore();
      install.mockRestore();
      list.mockRestore();
    }
  });

  it('reports MLX readiness engineNotReady when the helper is missing', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'qwen2.5-1.5b-instruct-mlx-4bit',
      }),
    );
    const manifest = await import('../ai/local/modelManifest');
    const appleSilicon = vi.spyOn(manifest, 'isAppleSiliconMac').mockReturnValue(true);
    const available = vi.spyOn(manifest, 'isCatalogPackAvailable').mockReturnValue(true);
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    const host = vi.spyOn(mlxHelperInstall, 'isMlxHelperInstallComplete').mockReturnValue(false);
    try {
      expect(await handler('ai:testConfig')({})).toEqual({ ok: false, reason: 'engineNotReady' });
      expect(await handler('ai:summarize')({}, request)).toEqual({
        ok: false,
        reason: 'engineNotReady',
      });
      await vi.waitFor(async () => {
        expect(await handler('ai:getStatus')({})).toMatchObject({
          localEngine: { ready: false, modelId: 'qwen2.5-1.5b-instruct-mlx-4bit' },
          mlxHelperAvailable: false,
          mlxHelperStatus: 'unavailable',
          mlxHelperReason: 'helperMissing',
        });
      });
    } finally {
      appleSilicon.mockRestore();
      available.mockRestore();
      verify.mockRestore();
      host.mockRestore();
    }
  });

  it('streams MLX Catch up through the helper without returning a localJob', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'qwen2.5-1.5b-instruct-mlx-4bit',
      }),
    );
    await fs.mkdir(path.join(fixture.directory, 'ai-models', 'qwen2.5-1.5b-instruct-mlx-4bit'), {
      recursive: true,
    });
    const manifest = await import('../ai/local/modelManifest');
    const appleSilicon = vi.spyOn(manifest, 'isAppleSiliconMac').mockReturnValue(true);
    const available = vi.spyOn(manifest, 'isCatalogPackAvailable').mockReturnValue(true);
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    const host = vi.spyOn(mlxHelperInstall, 'isMlxHelperInstallComplete').mockReturnValue(true);
    const probe = vi.spyOn(MlxAiHelper.prototype, 'probe').mockResolvedValue(true);
    const generate = vi
      .spyOn(MlxAiHelper.prototype, 'generate')
      .mockImplementation((_input, _signal, onDelta) => {
        onDelta('MLX ');
        onDelta('summary');
        return Promise.resolve();
      });
    try {
      const result = await handler('ai:summarize')({}, { ...request, requestId: 'mlx-stream' });
      expect(result).toEqual({
        ok: true,
        summaryInput: { messageCount: 1, truncated: false },
      });
      expect(result).not.toHaveProperty('localJob');
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledWith(
          'ai:summaryDone',
          expect.objectContaining({
            requestId: 'mlx-stream',
            text: 'MLX summary',
            provider: 'MLX',
          }),
        );
      });
      expect(generate).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'mlx-stream',
          modelPath: expect.stringContaining('qwen2.5-1.5b-instruct-mlx-4bit'),
        }),
        expect.any(AbortSignal),
        expect.any(Function),
        expect.any(Number),
      );
    } finally {
      appleSilicon.mockRestore();
      available.mockRestore();
      verify.mockRestore();
      host.mockRestore();
      probe.mockRestore();
      generate.mockRestore();
    }
  });

  it('does not append /no_think for bundled Qwen2.5 Catch up prompts', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'qwen2.5-1.5b-instruct-q4',
      }),
    );
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    try {
      const result = await handler('ai:summarize')(
        {},
        {
          ...request,
          requestId: 'qwen25-no-no-think',
          messages: [{ at: 1, sender: 'Alice', body: 'Net at 20:00.' }],
        },
      );
      expect(result).toMatchObject({ ok: true });
      const user = (result as { localJob: { user: string } }).localJob.user;
      expect(user).not.toContain('/no_think');
    } finally {
      verify.mockRestore();
    }
  });

  it('falls back to compact when structured cannot cover all multi-pass digests', async () => {
    settings.set('aiEnabled', '1');
    settings.set(
      'aiProviderConfig',
      JSON.stringify({
        engine: 'bundled',
        model: '',
        baseUrl: '',
        localModelId: 'llama3.2-3b-instruct-q4',
      }),
    );
    const verify = vi.spyOn(AiModelPackManager.prototype, 'verify').mockResolvedValue(true);
    // Fat digests that still exceed the on-device budget under structured framing.
    const messages = Array.from({ length: 35 }, (_, index) => ({
      at: index + 1,
      sender: `Part ${index + 1}`,
      body: 'x'.repeat(320),
    }));
    try {
      const result = await handler('ai:summarize')(
        {},
        {
          ...request,
          requestId: 'structured-fallback',
          jobId: 'job-structured-fallback',
          mode: 'final',
          messages,
        },
      );
      expect(result).toMatchObject({
        ok: true,
        localJob: { messageCount: messages.length, truncated: false },
      });
      const prompt = (result as { localJob: { system: string; maxTokens: number } }).localJob;
      expect(prompt.system).toContain('Output up to five short factual bullets');
      expect(prompt.system).not.toContain('Conversations:');
      expect(prompt.maxTokens).toBe(250);
    } finally {
      verify.mockRestore();
    }
  });
});

it.each(['linux', 'darwin', 'win32'])(
  'keeps endpoint streaming alive beyond the old minute on %s',
  async () => {
    vi.useFakeTimers();
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort(new DOMException('Timed out', 'TimeoutError'));
      }, ms);
      return controller.signal;
    });
    try {
      await handler('ai:setEnabled')({}, true);
      expect(
        await handler('ai:setConfig')(
          {},
          {
            engine: 'local',
            wireFormat: 'openai',
            model: 'test',
            baseUrl: 'http://127.0.0.1:1234',
            timeoutSeconds: 90,
          },
        ),
      ).toMatchObject({ timeoutSeconds: 90 });
      let finish!: () => void;
      vi.mocked(net.fetch).mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              finish = () => {
                controller.enqueue(
                  new TextEncoder().encode(
                    'data: {"choices":[{"delta":{"content":"summary"}}]}\n\ndata: [DONE]\n\n',
                  ),
                );
                controller.close();
              };
            },
          }),
        ),
      );
      expect(await handler('ai:summarize')({}, request)).toMatchObject({ ok: true });
      await vi.advanceTimersByTimeAsync(60001);
      expect(send.mock.calls.filter(([channel]) => channel === 'ai:summaryError')).toHaveLength(0);
      finish();
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenCalledWith(
        'ai:summaryDone',
        expect.objectContaining({ text: 'summary' }),
      );
      expect(deadline).toHaveBeenCalledWith(90000);
    } finally {
      deadline.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  },
);
