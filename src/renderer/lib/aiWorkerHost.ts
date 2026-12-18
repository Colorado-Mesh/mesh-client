import type { Wllama } from '@wllama/wllama';

import type { AiLocalJob } from '@/shared/ai-types';
import { AI_MAX_OUTPUT_TOKENS } from '@/shared/ai-types';

import { hasRepetitiveAiOutput, RepetitiveAiOutputError } from './aiSummaryOutput';
import { getCoiMemorySnapshot } from './coiMemorySampler';
import { type MemoryProfile, resolveMemoryProfile } from './memoryProfile';

export type AiWorkerPhase = 'loadingModel' | 'readingMessages';

export interface AiWorkerGenerateOptions {
  /** Keep the loaded model for another generate on this host (multi-pass). */
  keepAlive?: boolean;
}

// wllama v4 SamplingParams fields.
const sampling = { penalty_repeat: 1.1, penalty_last_n: 64 };

/**
 * Comfort floor for bundled Catch up WASM threads (not a wall-clock guarantee;
 * core speed and model size still dominate). Used by App → AI to warn when the
 * budget is lower. See docs/development/ai-summarization.md for calibration notes.
 */
export const AI_BUNDLED_RECOMMENDED_MIN_THREADS = 6;

/**
 * WASM context tokens. Sized above the on-device prompt byte budget so chat
 * templates, system framing, and structured finals still fit after tokenization.
 */
export const AI_BUNDLED_N_CTX = 8192;

/**
 * Thread count for bundled CPU WASM. Multi-thread needs SharedArrayBuffer
 * (`crossOriginIsolated`); otherwise wllama falls back to 1 regardless.
 * Cap leaves headroom for the UI while using about half of logical cores.
 */
export function bundledWllamaThreadCount(
  cores: number = typeof navigator !== 'undefined' ? Math.max(1, navigator.hardwareConcurrency) : 1,
  isolated: boolean = typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : false,
  memoryProfile?: MemoryProfile,
): number {
  const profile =
    memoryProfile ?? (typeof localStorage !== 'undefined' ? resolveMemoryProfile() : 'default');
  if (profile === 'constrained') return 1;
  if (!isolated) return 1;
  const half = Math.floor(Math.max(1, cores) / 2);
  return Math.max(1, Math.min(8, half));
}

/** True when the WASM thread budget is below {@link AI_BUNDLED_RECOMMENDED_MIN_THREADS}. */
export function isBundledWllamaThreadBudgetLow(
  threads: number = bundledWllamaThreadCount(),
): boolean {
  return threads < AI_BUNDLED_RECOMMENDED_MIN_THREADS;
}

// Wllama owns the dedicated WASM worker. No runtime, worker or assets load at import time.
export class AiWorkerHost {
  private runtime: Wllama | null = null;
  private loadedModelUrl: string | null = null;
  private busy = false;
  private disposal: Promise<void> | null = null;
  private failRuntime: () => void = () => {};
  async generate(
    job: AiLocalJob,
    signal: AbortSignal,
    onDelta: (value: string) => void,
    onPhase?: (phase: AiWorkerPhase) => void,
    options?: AiWorkerGenerateOptions,
  ): Promise<void> {
    if (this.busy) throw new Error('busy');
    this.busy = true;
    const abort = () => {
      void this.dispose().catch((e: unknown) => {
        console.debug('[renderer/lib/aiWorkerHost] catch:', e);
      });
    };
    signal.addEventListener('abort', abort, { once: true });
    let failRuntime!: () => void;
    const fatal = new Promise<never>((_resolve, reject) => {
      failRuntime = () => {
        reject(new Error('engineNotReady'));
      };
    });
    this.failRuntime = failRuntime;
    // A worker can fail before the first runtime operation attaches its race.
    void fatal.catch((e: unknown) => {
      console.debug('[renderer/lib/aiWorkerHost] catch:', e);
    });
    const raced = <T>(work: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const cancel = () => {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException('AI generation cancelled', 'AbortError'),
          );
        };
        signal.addEventListener('abort', cancel, { once: true });
        Promise.race([work, fatal])
          .then(resolve, reject)
          .finally(() => {
            signal.removeEventListener('abort', cancel);
          });
        if (signal.aborted) cancel();
      });
    let completed = false;
    let cleanupFailure: { cause: unknown } | undefined;
    try {
      if (!this.runtime || this.loadedModelUrl !== job.modelUrl) {
        await this.dispose();
        const loadStartedAt = performance.now();
        const [{ Wllama }, { default: wasmUrl }] = await raced(
          Promise.all([
            import('@wllama/wllama'),
            import('@wllama/wllama/esm/wasm/wllama.wasm?url'), // source-policy-ok translation-no-bundled-models inert runtime, not model weights
          ]),
        );
        signal.throwIfAborted();
        const quiet = () => {};
        const runtime = new Wllama(
          { default: wasmUrl },
          {
            suppressNativeLog: true,
            logger: {
              debug: quiet,
              log: quiet,
              warn: quiet,
              error: (...args: unknown[]) => {
                const head = typeof args[0] === 'string' ? args[0] : '';
                // Inference failures log then throw WllamaError; racing failRuntime
                // would mask them as engineNotReady ("OS AI / download a model").
                if (
                  head.includes('Model returned an error') ||
                  head.includes('Failed to parse JSON')
                ) {
                  console.warn('mcL0778 [Catch up] wllama inference error');
                  return;
                }
                this.failRuntime();
              },
            },
          },
        );
        this.runtime = runtime;
        onPhase?.('loadingModel');
        const response = await raced(fetch(job.modelUrl, { signal }));
        if (!response.ok) throw new Error('engineNotReady');
        const blob = await raced(response.blob());
        signal.throwIfAborted();
        await raced(
          runtime.loadModel([blob], {
            n_ctx: AI_BUNDLED_N_CTX,
            n_threads: bundledWllamaThreadCount(),
            n_gpu_layers: 0,
            n_parallel: 1,
            n_batch: 128,
            n_ubatch: 128,
            // Qwen3 (and similar) default to thinking; disable so Catch up stays in n_ctx.
            jinja: true,
            reasoning: false,
            default_template_kwargs: { enable_thinking: false },
            ...(job.wllamaLoadOptions?.moeCpu ? { moe_cpu: true } : {}),
            ...(job.wllamaLoadOptions?.moeCacheMib != null
              ? { moe_cache_mib: job.wllamaLoadOptions.moeCacheMib }
              : {}),
            ...(job.wllamaLoadOptions?.moeDisk ? { moe_disk: true } : {}),
            ...(job.wllamaLoadOptions?.nCtxCheckpoints != null
              ? { n_ctx_checkpoints: job.wllamaLoadOptions.nCtxCheckpoints }
              : {}),
            ...(job.wllamaLoadOptions?.checkpointMinStep != null
              ? { checkpoint_min_step: job.wllamaLoadOptions.checkpointMinStep }
              : {}),
          }),
        );
        console.debug(
          '[Catch up] model loaded',
          JSON.stringify({
            elapsedMs: performance.now() - loadStartedAt,
            threads: bundledWllamaThreadCount(),
          }),
        );
        this.loadedModelUrl = job.modelUrl;
        signal.throwIfAborted();
      }
      onPhase?.('readingMessages');
      let text = '';
      const inferenceStartedAt = performance.now();
      const memoryBeforeSample = getCoiMemorySnapshot().samples.at(-1);
      const threads = bundledWllamaThreadCount();
      await raced(
        this.runtime.createChatCompletion({
          ...sampling,
          messages: [
            { role: 'system', content: job.system },
            { role: 'user', content: job.user },
          ],
          max_tokens: job.maxTokens > 0 ? job.maxTokens : AI_MAX_OUTPUT_TOKENS,
          temperature: 0.2,
          top_p: 0.9,
          stream: true,
          abortSignal: signal,
          chat_template_kwargs: { enable_thinking: false },
          onData: (chunk) => {
            signal.throwIfAborted();
            const delta = chunk.choices[0]?.delta.content;
            if (!delta) return;
            text += delta;
            if (hasRepetitiveAiOutput(text)) throw new RepetitiveAiOutputError();
            onDelta(delta);
          },
        }),
      );
      signal.throwIfAborted();
      if (hasRepetitiveAiOutput(text)) throw new RepetitiveAiOutputError();
      const memoryAfterSample = getCoiMemorySnapshot().samples.at(-1);
      const distinctSamples =
        memoryBeforeSample != null &&
        memoryAfterSample != null &&
        memoryBeforeSample.at !== memoryAfterSample.at;
      console.debug(
        '[Catch up] inference completed',
        JSON.stringify({
          elapsedMs: performance.now() - inferenceStartedAt,
          threads,
          memoryBeforeBytes: memoryBeforeSample?.bytes ?? null,
          memoryAfterBytes: memoryAfterSample?.bytes ?? null,
          memoryDeltaBytes: distinctSamples
            ? memoryAfterSample.bytes - memoryBeforeSample.bytes
            : null,
        }),
      );
      completed = true;
    } finally {
      signal.removeEventListener('abort', abort);
      try {
        if (!options?.keepAlive || !completed) await this.dispose();
      } catch (error) {
        console.debug('[renderer/lib/aiWorkerHost] catch:', error);

        if (completed) cleanupFailure = { cause: error };
      } finally {
        this.busy = false;
      }
    }
    if (cleanupFailure) throw cleanupFailure.cause;
  }
  async dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    const runtime = this.runtime;
    this.runtime = null;
    this.loadedModelUrl = null;
    if (runtime) {
      const disposal = runtime.exit();
      this.disposal = disposal;
      try {
        await disposal;
      } finally {
        this.disposal = null;
      }
    }
  }
}
