import fs from 'node:fs';
import path from 'node:path';

import {
  app,
  ipcMain,
  type IpcMainInvokeEvent,
  net,
  protocol,
  safeStorage,
  type WebContents,
} from 'electron';
import { fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';

import {
  AI_FOLLOW_UP_OUTPUT_TOKENS,
  AI_MAX_RESPONSE_BYTES,
  type AiActionResult,
  type AiMlxHelperReason,
  type AiMlxHelperStatus,
  type AiOsAiStatus,
  type AiProviderStatus,
  aiSummaryOutputTokens,
  aiSummaryPromptBudget,
  aiSummaryTimeoutMs,
  clampAiMaxCollectedMessages,
} from '../../shared/ai-types';
import { MS_PER_MINUTE, MS_PER_SECOND } from '../../shared/timeConstants';
import { AiClient } from '../ai/aiClient';
import { AiConfig } from '../ai/config';
import { aiErrorReason, AiFailure } from '../ai/errors';
import { querySummaryHistory, validateHistoryQuery } from '../ai/history';
import { loadAiLocalModels } from '../ai/loadAiLocalModels';
import { loadSummarizePromptPrepare } from '../ai/loadFollowUpPrompt';
import { loadNativeAiRuntime } from '../ai/loadNativeAiRuntime';
import { isAppleSiliconMac, isCatalogPackAvailable } from '../ai/local/modelManifest';
import { AiModelPackManager, isValidAiPackDirectoryId } from '../ai/local/modelPackManager';
import { createAiModelProtocol } from '../ai/local/protocol';
import { fingerprintMlxHelperInstall, measureHelperDirectory } from '../ai/os/helperStaleness';
import type { MlxAiHelper } from '../ai/os/mlxAiHelper';
import { isMlxHelperInstallComplete, resolveMlxBinaryPath } from '../ai/os/mlxHelperInstall';
import type { OsAiHelper } from '../ai/os/osAiHelper';
import { classifyEndpoint, validateAiEndpointUrl } from '../ai/urlPolicy';
import { validateAiConfig, validateAiRequest } from '../ai/validation';
import type { AiCleanupHooks, StaleAiHelperSummary } from '../app-data-cleanup';
import { getDbForIpc } from '../db-ipc-lifecycle';
import { createIpcRateLimiter } from '../ipcRateLimit';
import { sanitizeLogMessage } from '../sanitize-log-message';
import { assertIpcSender } from '../validate-ipc-sender';

export interface Dependencies {
  getSetting: (key: string) => string | undefined;
  setSetting: (key: string, value: string) => void;
  getWebContents: () => WebContents | undefined;
}
let cleanupHooks: AiCleanupHooks | null = null;
/** App-data cleanup hooks for retired models and a stale user-data MLX helper copy. */
export function getAiCleanupHooks(): AiCleanupHooks | null {
  return cleanupHooks;
}

/** Registration has no disk, network, model or subprocess side effects. */
export function registerAiHandlers(deps: Dependencies): () => void {
  const enabled = () => deps.getSetting('aiEnabled') === '1';
  const config = new AiConfig({
    read: () => deps.getSetting('aiProviderConfig'),
    write: (value) => {
      deps.setSetting('aiProviderConfig', value);
    },
    safeStorage,
  });
  const directory = () => path.join(app.getPath('userData'), 'ai-models');
  const send = (channel: string, payload: unknown) => {
    const web = deps.getWebContents();
    if (web && !web.isDestroyed()) web.send(channel, payload);
  };
  const packs = new AiModelPackManager({
    enabled,
    directory,
    fetch: globalThis.fetch,
    onProgress: (progress) => {
      send('ai:modelProgress', progress);
    },
  });
  const client = new AiClient((input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    // undici honors the pinned lookup dispatcher; Chromium net.fetch does not.
    return undiciFetch(href, init as UndiciRequestInit) as unknown as Promise<Response>;
  });
  const helperRoot = () =>
    path.join(
      app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
      app.isPackaged ? 'ai-helper' : 'ai-helper/active',
    );
  const mlxUserBinary = () => path.join(app.getPath('userData'), 'ai-helper', 'mesh-ai-mlx');
  const mlxBundledCandidates = () => [
    path.join(helperRoot(), 'mesh-ai-mlx'),
    path.join(app.getAppPath(), 'resources', 'ai-helper', 'staged', 'darwin', 'mesh-ai-mlx'),
    path.join(app.getAppPath(), 'resources', 'ai-helper', 'mesh-ai-mlx'),
  ];
  const mlxBinaryPath = () =>
    resolveMlxBinaryPath(mlxUserBinary(), mlxBundledCandidates()) ?? mlxUserBinary();
  /** Sync disk check — stays in index.js; helper spawn/classes load via sibling runtime. */
  const mlxAvailableOnHost = () =>
    isAppleSiliconMac() && isMlxHelperInstallComplete(mlxBinaryPath());
  let osHelper: OsAiHelper | null = null;
  let mlxHelper: MlxAiHelper | null = null;
  const getOsHelper = async (): Promise<OsAiHelper> => {
    if (!osHelper) {
      const { OsAiHelper } = await loadNativeAiRuntime();
      // OS-specific: Foundation Models and Windows AI APIs require native platform helpers.
      osHelper = new OsAiHelper(() =>
        path.join(helperRoot(), process.platform === 'win32' ? 'mesh-ai.exe' : 'mesh-ai'),
      );
    }
    return osHelper;
  };
  const getMlxHelper = async (): Promise<MlxAiHelper> => {
    if (!mlxHelper) {
      const { MlxAiHelper } = await loadNativeAiRuntime();
      // OS-specific: Apple Silicon MLX Metal Catch up helper (bundled, userData, or ensure-built).
      mlxHelper = new MlxAiHelper(() => mlxBinaryPath());
    }
    return mlxHelper;
  };
  let osStatus: AiOsAiStatus = { available: false, platform: null, reason: 'unsupported-platform' };
  let mlxHelperStatus: AiMlxHelperStatus = isAppleSiliconMac() ? 'unavailable' : 'unsupported';
  let mlxHelperReason: AiMlxHelperReason | null = isAppleSiliconMac() ? 'helperMissing' : null;
  let mlxEnsureInFlight: Promise<void> | null = null;
  let mlxEnsureAttempted = false;
  /** Bumped on dispose/stop so in-flight ensure cannot touch shared test settings or IPC. */
  let mlxEnsureEpoch = 0;
  let revision = 0;
  const active = new Map<string, AbortController>();
  const reads = createIpcRateLimiter({ max: 180, windowMs: MS_PER_MINUTE, label: 'ai:read' });
  const writes = createIpcRateLimiter({ max: 60, windowMs: MS_PER_MINUTE, label: 'ai:write' });
  const summaries = createIpcRateLimiter({
    max: 120,
    windowMs: MS_PER_MINUTE,
    label: 'ai:summarize',
  });
  /** Parent Catch up jobs whose child map/reduce passes skip the summarize rate limiter. */
  const multiPassJobs = new Set<string>();
  const guard = (event: IpcMainInvokeEvent, channel: string, write = false) => {
    assertIpcSender(event, channel);
    // Summary passes share the parent's admission; other calls use the read/write limits.
    if (channel !== 'ai:summarize') (write ? writes : reads).checkOrThrow();
  };
  const stop = () => {
    revision++;
    mlxEnsureEpoch++;
    mlxEnsureInFlight = null;
    for (const controller of active.values()) controller.abort();
    active.clear();
    multiPassJobs.clear();
    osHelper?.kill();
    mlxHelper?.kill();
  };
  const bundledModelReady = async (modelId: string): Promise<boolean> => {
    const catalog = await loadAiLocalModels();
    const model = catalog.find((entry) => entry.id === modelId);
    if (!model || !isCatalogPackAvailable(model)) return false;
    if (!(await packs.verify(model.id, true))) return false;
    if (model.runtime === 'mlx') {
      if (!mlxAvailableOnHost()) return false;
      return (await getMlxHelper()).probe();
    }
    return true;
  };
  const mlxPackSelectable = (pack: { runtime?: string }) =>
    pack.runtime !== 'mlx' || mlxAvailableOnHost();
  const syncMlxHelperFlagsFromDisk = () => {
    if (!isAppleSiliconMac()) {
      mlxHelperStatus = 'unsupported';
      mlxHelperReason = null;
      return;
    }
    if (mlxAvailableOnHost()) {
      mlxHelperStatus = 'ready';
      mlxHelperReason = 'ready';
    } else if (mlxHelperStatus !== 'preparing') {
      mlxHelperStatus = 'unavailable';
      if (
        !mlxHelperReason ||
        mlxHelperReason === 'ready' ||
        mlxHelperReason === 'preparing' ||
        mlxHelperReason === 'unsupported'
      )
        mlxHelperReason = 'helperMissing';
    }
  };
  const runEnsureMlxHelper = async (force = false): Promise<void> => {
    if (!isAppleSiliconMac()) {
      mlxHelperStatus = 'unsupported';
      mlxHelperReason = null;
      return;
    }
    if (!force && mlxAvailableOnHost()) {
      mlxHelperStatus = 'ready';
      mlxHelperReason = 'ready';
      mlxEnsureAttempted = true;
      return;
    }
    if (mlxEnsureInFlight) {
      await mlxEnsureInFlight;
      return;
    }
    mlxEnsureAttempted = true;
    mlxHelperStatus = 'preparing';
    mlxHelperReason = 'preparing';
    const epoch = mlxEnsureEpoch;
    mlxEnsureInFlight = (async () => {
      if (epoch !== mlxEnsureEpoch) return;
      send('ai:statusChanged', await statusSnapshot());
      if (epoch !== mlxEnsureEpoch) return;
      const { ensureMlxHelper } = await loadNativeAiRuntime();
      if (epoch !== mlxEnsureEpoch) return;
      const result = await ensureMlxHelper({
        userBinary: mlxUserBinary(),
        bundledCandidates: mlxBundledCandidates(),
        mlxPackageRoot: path.join(app.getAppPath(), 'native', 'ai', 'mlx'),
      });
      if (epoch !== mlxEnsureEpoch) return;
      mlxHelperStatus = result.available
        ? 'ready'
        : result.reason === 'unsupported'
          ? 'unsupported'
          : 'unavailable';
      mlxHelperReason = result.reason;
      mlxHelper?.kill();
      send('ai:statusChanged', await statusSnapshot());
    })().finally(() => {
      if (epoch === mlxEnsureEpoch) mlxEnsureInFlight = null;
    });
    await mlxEnsureInFlight;
  };
  const statusSnapshot = async (): Promise<AiProviderStatus> => {
    const c = config.read();
    const catalog = await loadAiLocalModels();
    const selectedPack = catalog.find((model) => model.id === c.localModelId);
    const selectedModel =
      selectedPack && isCatalogPackAvailable(selectedPack) ? selectedPack.id : null;
    syncMlxHelperFlagsFromDisk();
    return {
      enabled: enabled(),
      engine: c.engine,
      wireFormat: c.wireFormat,
      baseUrl: c.baseUrl,
      model: c.model,
      hasApiKey: Boolean(c.encryptedKey),
      timeoutSeconds: aiSummaryTimeoutMs(c.engine, c.timeoutSeconds) / MS_PER_SECOND,
      maxCollectedMessages: clampAiMaxCollectedMessages(c.maxCollectedMessages),
      allowRemote: c.allowRemote,
      isRemote: (() => {
        const policy = classifyEndpoint(c.baseUrl);
        return policy.ok && policy.cls === 'remote';
      })(),
      localEngine: {
        ready: enabled() && !!selectedModel && (await bundledModelReady(selectedModel)),
        modelId: selectedModel,
        downloading: packs.progress().length > 0,
      },
      mlxHelperAvailable: mlxAvailableOnHost(),
      mlxHelperStatus,
      mlxHelperReason:
        mlxHelperStatus === 'unavailable'
          ? mlxHelperReason &&
            mlxHelperReason !== 'ready' &&
            mlxHelperReason !== 'preparing' &&
            mlxHelperReason !== 'unsupported'
            ? mlxHelperReason
            : 'helperMissing'
          : mlxHelperStatus === 'preparing'
            ? 'preparing'
            : mlxHelperStatus === 'ready'
              ? 'ready'
              : null,
      osAi: osStatus,
    };
  };
  const status = async (): Promise<AiProviderStatus> => {
    if (
      enabled() &&
      isAppleSiliconMac() &&
      !mlxAvailableOnHost() &&
      !mlxEnsureAttempted &&
      !mlxEnsureInFlight
    ) {
      void runEnsureMlxHelper().catch((error: unknown) => {
        console.warn(
          'mcL0153 [ai] ensureMlxHelper failed',
          sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
        );
      });
    }
    return statusSnapshot();
  };
  const checkOs = async (): Promise<AiActionResult> => {
    osStatus = await (await getOsHelper()).probe();
    return { ok: osStatus.available, reason: osStatus.available ? undefined : 'engineNotReady' };
  };
  const checkBundled = async (c: ReturnType<typeof config.read>): Promise<AiActionResult> => {
    const catalog = await loadAiLocalModels();
    const model = catalog.find((entry) => entry.id === c.localModelId);
    const mlxOk =
      model?.runtime !== 'mlx' || (mlxAvailableOnHost() && (await (await getMlxHelper()).probe()));
    const ok = !!model && isCatalogPackAvailable(model) && (await packs.verify(model.id)) && mlxOk;
    return ok ? { ok } : { ok: false, reason: 'engineNotReady' };
  };
  const checkEndpoint = (c: ReturnType<typeof config.read>): AiActionResult => {
    const policy = validateAiEndpointUrl(c.baseUrl, c.allowRemote);
    if (
      !policy.ok ||
      (c.engine === 'local' && policy.cls !== 'local') ||
      (c.engine === 'remote' && (!c.allowRemote || !c.baseUrl.startsWith('https:')))
    ) {
      return { ok: false, reason: 'remoteNotAcknowledged' };
    }
    return c.wireFormat && c.model ? { ok: true } : { ok: false, reason: 'notConfigured' };
  };
  const check = async (): Promise<AiActionResult> => {
    if (!enabled()) return { ok: false, reason: 'disabled' };
    const c = config.read();
    if (!c.engine) return { ok: false, reason: 'notConfigured' };
    if (c.engine === 'os') return checkOs();
    if (c.engine === 'bundled') return checkBundled(c);
    return checkEndpoint(c);
  };
  const id = async (value: unknown) => {
    if (typeof value !== 'string') throw new Error('Invalid AI model');
    await packs.getPack(value);
    return value;
  };
  /** Catalog packs and retired on-disk orphans share this id grammar. */
  const packDirectoryId = (value: unknown) => {
    if (!isValidAiPackDirectoryId(value)) throw new Error('Invalid AI model');
    return value;
  };
  ipcMain.handle('ai:getHistory', (event, value: unknown) => {
    guard(event, 'ai:getHistory');
    if (!enabled()) return [];
    const query = validateHistoryQuery(value);
    const db = getDbForIpc('ai:getHistory');
    return db ? querySummaryHistory(db, query) : [];
  });
  ipcMain.handle('ai:getStatus', async (event) => {
    guard(event, 'ai:getStatus');
    return status();
  });
  ipcMain.handle('ai:setEnabled', async (event, value: unknown) => {
    guard(event, 'ai:setEnabled', true);
    if (typeof value !== 'boolean') throw new Error('Invalid AI opt-in');
    deps.setSetting('aiEnabled', value ? '1' : '0');
    stop();
    if (!value) await packs.cancelAll();
    if (value && isAppleSiliconMac()) {
      mlxEnsureAttempted = false;
      void runEnsureMlxHelper().catch((error: unknown) => {
        console.warn(
          'mcL0154 [ai] ensureMlxHelper on enable failed',
          sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
        );
      });
    }
    const next = await statusSnapshot();
    send('ai:statusChanged', next);
    return next;
  });
  ipcMain.handle('ai:ensureMlxHelper', async (event) => {
    guard(event, 'ai:ensureMlxHelper', true);
    if (!enabled()) return statusSnapshot();
    await runEnsureMlxHelper(true);
    return statusSnapshot();
  });
  ipcMain.handle('ai:probeOsAi', async (event) => {
    guard(event, 'ai:probeOsAi');
    if (!enabled()) return osStatus;
    osStatus = await (await getOsHelper()).probe(true);
    return osStatus;
  });
  ipcMain.handle('ai:setConfig', async (event, value: unknown) => {
    guard(event, 'ai:setConfig', true);
    if (!enabled()) return status();
    const input = validateAiConfig(value);
    if (input.localModelId) {
      const modelId = await id(input.localModelId);
      if (!isCatalogPackAvailable(await packs.getPack(modelId)))
        throw new Error('Invalid AI model');
    }
    config.write(input);
    stop();
    const next = await status();
    send('ai:statusChanged', next);
    return next;
  });
  ipcMain.handle('ai:listLocalModels', async (event) => {
    guard(event, 'ai:listLocalModels');
    // Full platform-eligible catalog (MLX twins + GGUF); helper only gates select/ready.
    return enabled() ? packs.list() : [];
  });
  ipcMain.handle('ai:installLocalModel', async (event, value: unknown) => {
    guard(event, 'ai:installLocalModel', true);
    const modelId = await id(value);
    const pack = await packs.getPack(modelId);
    // Allow MLX weight download without the Metal helper; select/Catch up stay gated.
    if (!isCatalogPackAvailable(pack)) throw new Error('Invalid AI model');
    return packs.install(modelId);
  });
  ipcMain.handle('ai:cancelLocalModel', async (event, value: unknown) => {
    guard(event, 'ai:cancelLocalModel', true);
    await packs.cancel(await id(value));
  });
  ipcMain.handle('ai:removeLocalModel', async (event, value: unknown) => {
    guard(event, 'ai:removeLocalModel', true);
    const modelId = packDirectoryId(value);
    if (!enabled()) return [];
    stop();
    await packs.delete(modelId);
    const stored = config.read();
    if (stored.localModelId === modelId) config.clearLocalModelSelection();
    const next = await status();
    send('ai:statusChanged', next);
    return enabled() ? packs.list() : [];
  });
  ipcMain.handle('ai:selectLocalModel', async (event, value: unknown) => {
    guard(event, 'ai:selectLocalModel', true);
    if (!enabled()) return statusSnapshot();
    if (value !== null) {
      const modelId = await id(value);
      const pack = await packs.getPack(modelId);
      if (!isCatalogPackAvailable(pack) || !mlxPackSelectable(pack))
        throw new Error('Invalid AI model');
    }
    config.write({ engine: 'bundled', localModelId: value as string | null });
    stop();
    const next = await statusSnapshot();
    send('ai:statusChanged', next);
    return next;
  });
  const endpointModels = async () => {
    if (!enabled()) throw new AiFailure('disabled');
    const c = config.read();
    const policy = validateAiEndpointUrl(c.baseUrl, c.allowRemote);
    if (
      !c.wireFormat ||
      !policy.ok ||
      (c.engine === 'local' && policy.cls !== 'local') ||
      !['local', 'remote'].includes(c.engine ?? '')
    )
      throw new AiFailure('notConfigured');
    const controller = new AbortController();
    const key = crypto.randomUUID();
    active.set(key, controller);
    try {
      return await client.list(
        c.wireFormat,
        {
          baseUrl: c.baseUrl,
          model: c.model,
          apiKey: config.key(),
          system: '',
          user: '',
          maxTokens: 1,
        },
        c.allowRemote,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10 * MS_PER_SECOND)]),
      );
    } finally {
      active.delete(key);
    }
  };
  ipcMain.handle('ai:listEndpointModels', async (event) => {
    guard(event, 'ai:listEndpointModels');
    return endpointModels();
  });
  ipcMain.handle('ai:testConfig', async (event) => {
    guard(event, 'ai:testConfig', true);
    const ready = await check();
    if (!ready.ok) return ready;
    const c = config.read();
    if (c.engine === 'bundled' || c.engine === 'os') return ready;
    try {
      await endpointModels();
      return { ok: true };
    } catch (e: unknown) {
      console.debug(
        '[main/ipc/ai-handlers] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );

      return {
        ok: false,
        reason: 'httpError',
      };
    }
  });
  ipcMain.handle('ai:cancel', (event, value: unknown) => {
    guard(event, 'ai:cancel', true);
    if (typeof value !== 'string' || value.length > 128) throw new Error('Invalid AI request id');
    const controller = active.get(value);
    active.delete(value);
    controller?.abort();
  });
  ipcMain.handle('ai:summarize', async (event, value: unknown): Promise<AiActionResult> => {
    guard(event, 'ai:summarize');
    const request = validateAiRequest(value);
    const mode = request.mode ?? 'final';
    const followUp = request.followUp;
    if (request.jobId && multiPassJobs.has(request.jobId)) {
      // Child multi-pass step — already counted when the first map registered the job.
    } else if (request.jobId && mode === 'map') {
      summaries.checkOrThrow();
      if (multiPassJobs.size >= 32) multiPassJobs.delete(multiPassJobs.values().next().value!);
      multiPassJobs.add(request.jobId);
    } else {
      // Follow-ups are single-pass and count like a final pass.
      summaries.checkOrThrow();
    }
    if (active.size >= 1) return { ok: false, reason: 'busy' };
    const controller = new AbortController();
    active.set(request.requestId, controller);
    let handedOff = false;
    const releaseActive = () => {
      if (active.get(request.requestId) === controller) active.delete(request.requestId);
      if (request.jobId && mode === 'final') multiPassJobs.delete(request.jobId);
    };
    const before = revision;
    try {
      let ready: AiActionResult;
      let cancelReadiness!: () => void;
      const cancelled = new Promise<never>((_resolve, reject) => {
        cancelReadiness = () => {
          reject(new AiFailure('cancelled'));
        };
        controller.signal.addEventListener('abort', cancelReadiness, { once: true });
      });
      try {
        ready = await Promise.race([check(), cancelled]);
      } catch (e: unknown) {
        console.debug(
          '[main/ipc/ai-handlers] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );

        return { ok: false, reason: controller.signal.aborted ? 'cancelled' : 'engineNotReady' };
      } finally {
        controller.signal.removeEventListener('abort', cancelReadiness);
      }
      if (
        !ready.ok ||
        before !== revision ||
        !enabled() ||
        controller.signal.aborted ||
        (!request.messages.length && !followUp)
      ) {
        if (!ready.ok) return ready;
        return {
          ok: false,
          reason:
            controller.signal.aborted || before !== revision || !enabled()
              ? 'cancelled'
              : 'noMessages',
        };
      }
      const c = config.read();
      if (!c.engine) return { ok: false, reason: 'notConfigured' };
      const budget = aiSummaryPromptBudget(c.engine);
      const { prepareSummarizePrompt } = await loadSummarizePromptPrepare();
      const prepared = await prepareSummarizePrompt(request, budget, () => net.isOnline());
      if (controller.signal.aborted) return { ok: false, reason: 'cancelled' };
      if (!prepared.ok) return { ok: false, reason: prepared.reason };
      let prompt = prepared.prompt;
      const finalStyle = prepared.finalStyle;
      // Qwen3 defaults to thinking mode; disable it so Catch up stays within completion budgets.
      if (
        c.engine === 'bundled' &&
        typeof c.localModelId === 'string' &&
        c.localModelId.startsWith('qwen3-') &&
        !prompt.user.includes('/no_think')
      )
        prompt = { ...prompt, user: `${prompt.user}\n/no_think` };
      const outputTokens = followUp
        ? AI_FOLLOW_UP_OUTPUT_TOKENS
        : aiSummaryOutputTokens(mode, finalStyle, request.surface);
      const catalog = await loadAiLocalModels();
      const bundledModel = catalog.find((m) => m.id === c.localModelId);
      if (c.engine === 'bundled' && bundledModel?.runtime !== 'mlx') {
        if (!bundledModel?.assets.length) return { ok: false, reason: 'engineNotReady' };
        return {
          ok: true,
          summaryInput: { messageCount: prompt.included, truncated: prompt.truncated },
          localJob: {
            modelUrl: `mesh-ai://${bundledModel.id}/${bundledModel.assets[0].file}`,
            system: prompt.system,
            user: prompt.user,
            messageCount: prompt.included,
            truncated: prompt.truncated,
            model: bundledModel.name,
            maxTokens: outputTokens,
          },
        };
      }
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(aiSummaryTimeoutMs(c.engine, c.timeoutSeconds)),
      ]);
      handedOff = true;
      void (async () => {
        let text = '';
        let pending = '';
        let timer: ReturnType<typeof setTimeout> | undefined;
        const flush = () => {
          clearTimeout(timer);
          timer = undefined;
          if (pending && before === revision && enabled()) {
            send('ai:summaryChunk', { requestId: request.requestId, delta: pending });
            pending = '';
          }
        };
        const delta = (value: string) => {
          signal.throwIfAborted();
          text += value;
          if (Buffer.byteLength(text) > AI_MAX_RESPONSE_BYTES) throw new AiFailure('tooLarge');
          pending += value;
          if (pending.length >= 24) flush();
          else timer ??= setTimeout(flush, 50);
        };
        try {
          if (c.engine === 'os')
            await (
              await getOsHelper()
            ).generate(
              {
                requestId: request.requestId,
                system: prompt.system,
                user: prompt.user,
                maxTokens: outputTokens,
              },
              signal,
              delta,
              aiSummaryTimeoutMs(c.engine, c.timeoutSeconds),
            );
          else if (c.engine === 'bundled' && bundledModel?.runtime === 'mlx') {
            const { promises: fsp } = await import('node:fs');
            const root = await fsp.realpath(directory());
            const modelPath = await fsp.realpath(await packs.packDirectory(bundledModel.id));
            if (!modelPath.startsWith(root + path.sep)) throw new AiFailure('engineNotReady');
            await (
              await getMlxHelper()
            ).generate(
              {
                requestId: request.requestId,
                system: prompt.system,
                user: prompt.user,
                maxTokens: outputTokens,
                modelPath,
              },
              signal,
              delta,
              aiSummaryTimeoutMs(c.engine, c.timeoutSeconds),
            );
          } else {
            if (!c.wireFormat) throw new AiFailure('notConfigured');
            for await (const part of client.stream(
              c.wireFormat,
              {
                baseUrl: c.baseUrl,
                model: c.model,
                apiKey: config.key(),
                system: prompt.system,
                user: prompt.user,
                maxTokens: outputTokens,
              },
              c.allowRemote,
              signal,
            ))
              delta(part);
          }
          signal.throwIfAborted();
          if (!text.trim()) throw new AiFailure('invalidResponse');
          flush();
          if (before === revision && enabled())
            send('ai:summaryDone', {
              requestId: request.requestId,
              text,
              provider:
                c.engine === 'os'
                  ? 'OS AI'
                  : c.engine === 'bundled'
                    ? 'MLX'
                    : new URL(c.baseUrl).host,
              model:
                c.engine === 'os'
                  ? (osStatus.modelLabel ?? 'OS AI')
                  : c.engine === 'bundled'
                    ? (bundledModel?.name ?? 'MLX')
                    : c.model,
              messageCount: prompt.included,
              truncated: prompt.truncated,
            });
        } catch (error) {
          console.debug(
            '[main/ipc/ai-handlers] catch:',
            sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
          );

          if (before === revision && enabled())
            send('ai:summaryError', {
              requestId: request.requestId,
              reason: aiErrorReason(error, signal),
            });
        } finally {
          clearTimeout(timer);
          releaseActive();
        }
      })();
      return {
        ok: true,
        summaryInput: { messageCount: prompt.included, truncated: prompt.truncated },
      };
    } finally {
      if (!handedOff) releaseActive();
    }
  });
  app
    .whenReady()
    .then(() => {
      protocol.handle(
        'mesh-ai',
        createAiModelProtocol({ enabled, directory, packs, fetchFile: (url) => net.fetch(url) }),
      );
    })
    .catch((e: unknown) => {
      console.debug(
        '[main/ipc/ai-handlers] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    });
  const aiHelperDir = () => path.join(app.getPath('userData'), 'ai-helper');
  const findBundledHelper = (): string | null => {
    for (const candidate of mlxBundledCandidates()) {
      if (isMlxHelperInstallComplete(candidate)) return candidate;
    }
    return null;
  };
  const getStaleHelperSummary = async (): Promise<StaleAiHelperSummary> => {
    const empty: StaleAiHelperSummary = { stale: false, bytes: 0, itemCount: 0 };
    if (!isAppleSiliconMac()) return empty;
    const dir = aiHelperDir();
    let dirStat: fs.Stats;
    try {
      dirStat = await fs.promises.lstat(dir);
    } catch {
      // catch-no-log-ok missing user AI helper directory is the normal first-run state
      return empty;
    }
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return empty;
    const bundled = findBundledHelper();
    if (!bundled) return empty;
    const bundledFingerprint = await fingerprintMlxHelperInstall(bundled);
    if (!bundledFingerprint) return empty;
    const userFingerprint = await fingerprintMlxHelperInstall(mlxUserBinary());
    if (userFingerprint === bundledFingerprint) return empty;
    const measured = await measureHelperDirectory(dir);
    if (measured.files <= 0) return empty;
    return { stale: true, bytes: measured.bytes, itemCount: 1 };
  };
  const hooks: AiCleanupHooks = {
    listRetiredModels: async () => {
      if (!enabled()) return [];
      const models = await packs.list();
      return models
        .filter((model) => model.orphan === true && model.installed)
        .map((model) => ({ id: model.id, diskBytes: model.diskBytes }));
    },
    removeRetiredModels: async (ids) => {
      if (!enabled()) return;
      const current = await packs.list();
      const orphanIds = new Set(
        current
          .filter((model) => model.orphan === true && model.installed)
          .map((model) => model.id),
      );
      const toRemove = ids.filter((id) => orphanIds.has(id));
      if (toRemove.length === 0) return;
      stop();
      for (const id of toRemove) {
        await packs.delete(id);
        const stored = config.read();
        if (stored.localModelId === id) config.clearLocalModelSelection();
      }
      const next = await status();
      send('ai:statusChanged', next);
    },
    getStaleHelperSummary,
    deleteStaleHelper: async () => {
      const summary = await getStaleHelperSummary();
      if (!summary.stale) return;
      stop();
      mlxHelper = null;
      await fs.promises.rm(aiHelperDir(), { recursive: true, force: true });
      mlxHelperStatus = isAppleSiliconMac() ? 'unavailable' : 'unsupported';
      mlxHelperReason = isAppleSiliconMac() ? 'helperMissing' : null;
      syncMlxHelperFlagsFromDisk();
      send('ai:statusChanged', await statusSnapshot());
    },
  };
  cleanupHooks = hooks;
  return () => {
    if (cleanupHooks === hooks) cleanupHooks = null;
    stop();
    void packs.cancelAll();
  };
}
