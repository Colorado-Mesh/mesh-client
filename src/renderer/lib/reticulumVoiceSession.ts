/**
 * High-level LXST voice session helpers (dial / answer / hangup + mic stream).
 */

import { pushAppToast } from '@/renderer/components/Toast';
import i18n from '@/renderer/lib/i18n';
import { asAppTranslationKey } from '@/renderer/lib/i18nKeys';
import {
  attachVoicePcmCapture,
  type VoicePcmCaptureHandle,
} from '@/renderer/lib/reticulum/voicePcmCapture';
import {
  encodeF32LeBase64,
  LXST_QUALITY_HIGH_CHANNELS,
  LXST_QUALITY_HIGH_FRAME_SAMPLES,
  LXST_QUALITY_HIGH_PROFILE,
  LXST_QUALITY_HIGH_SAMPLE_RATE_HZ,
  packQualityHighFrame,
  resolveVoiceDialIdentityHash,
} from '@/renderer/lib/reticulumVoiceAudio';
import {
  isOutgoingConnectToneSequenceActive,
  promoteOutgoingConnectSequenceToRingback,
  startOutgoingConnectToneSequence,
  startVoiceRingback,
  stopVoiceCallTones,
  stopVoiceProgressTones,
} from '@/renderer/lib/reticulumVoiceCallTones';
import {
  applyVoiceTerminalFeedback,
  humanizeVoiceIpcError,
} from '@/renderer/lib/reticulumVoiceFeedback';
import { classifyVoiceTerminalReason } from '@/renderer/lib/reticulumVoiceOutcome';
import { collectIdentityHashesForLxmfPeer } from '@/renderer/lib/rncpOfferPeerMatch';
import { RETICULUM_VOICE_OUTGOING_SAFETY_HANGUP_MS } from '@/renderer/lib/timeConstants';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';
import { useReticulumVoiceStore } from '@/renderer/stores/reticulumVoiceStore';
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';
import { isReticulumVoiceSessionBusy, isVoiceStatusResponse } from '@/shared/voice-types';

let captureCtx: AudioContext | null = null;
let captureSource: MediaStreamAudioSourceNode | null = null;
let capturePcm: VoicePcmCaptureHandle | null = null;
let captureStream: MediaStream | null = null;
let captureGeneration = 0;
let playbackCtx: AudioContext | null = null;
let playbackCursor = 0;
let audioUnsub: (() => void) | null = null;
let txTimer: ReturnType<typeof setInterval> | null = null;
let pendingSamples: number[] = [];
let safetyHangupTimer: ReturnType<typeof setTimeout> | null = null;
/** Call generation for which capture/playback were last started (dedupe Answer + overlay). */
let mediaStartedForCallGeneration = -1;
/**
 * In-flight media start promise keyed by callGeneration — concurrent Answer + overlay
 * effect must share one getUserMedia (Columba inbound thrash).
 */
let mediaStartInFlight: Promise<void> | null = null;
let mediaStartInFlightGeneration = -1;
/** Throttle hot-path sendAudio failure logs. */
let lastTxDropWarnAtMs = 0;
/**
 * Contexts created during Call/Answer click (user gesture) before await.
 * Taken over by startCapture/startPlayback so Chromium does not leave them suspended.
 */
let primedCaptureCtx: AudioContext | null = null;
let primedPlaybackCtx: AudioContext | null = null;

/** Cap pending mic samples (~3 QualityHigh frames) when IPC backs up. */
const PENDING_SAMPLES_MAX = LXST_QUALITY_HIGH_FRAME_SAMPLES * 3;

function discardCaptureResources(
  stream: MediaStream | null,
  ctx: AudioContext | null,
  source: MediaStreamAudioSourceNode | null,
  pcm: VoicePcmCaptureHandle | null,
): void {
  try {
    pcm?.disconnect();
  } catch (e: unknown) {
    console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
  }
  try {
    source?.disconnect();
  } catch (e: unknown) {
    console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
  }
  if (stream) {
    for (const t of stream.getTracks()) {
      t.stop();
    }
  }
  if (ctx) {
    void ctx.close().catch((e: unknown) => {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    });
  }
}

async function ensureMicAccess(): Promise<boolean> {
  try {
    const result = await window.electronAPI.media.ensureMicrophoneAccess();
    if (!result.granted) return false;
  } catch (e: unknown) {
    console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
  }
  return true;
}

async function resumeAudioContext(ctx: AudioContext): Promise<void> {
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch (e: unknown) {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    }
  }
}

/**
 * Create/resume primed media contexts while still in a user-gesture stack
 * (Call / Answer click) so Chromium does not leave them suspended.
 */
function warmReticulumVoiceAudioContexts(): void {
  try {
    if (!primedCaptureCtx || primedCaptureCtx.state === 'closed') {
      primedCaptureCtx = new AudioContext({ sampleRate: LXST_QUALITY_HIGH_SAMPLE_RATE_HZ });
    }
    void resumeAudioContext(primedCaptureCtx);
  } catch (e: unknown) {
    console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
  }
  try {
    if (!primedPlaybackCtx || primedPlaybackCtx.state === 'closed') {
      primedPlaybackCtx = new AudioContext({ sampleRate: LXST_QUALITY_HIGH_SAMPLE_RATE_HZ });
    }
    void resumeAudioContext(primedPlaybackCtx);
  } catch (e: unknown) {
    console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
  }
}

function takePrimedCaptureCtx(): AudioContext | null {
  const ctx = primedCaptureCtx;
  primedCaptureCtx = null;
  return ctx && ctx.state !== 'closed' ? ctx : null;
}

function takePrimedPlaybackCtx(): AudioContext | null {
  const ctx = primedPlaybackCtx;
  primedPlaybackCtx = null;
  return ctx && ctx.state !== 'closed' ? ctx : null;
}

function discardPrimedAudioContexts(): void {
  if (primedCaptureCtx) {
    void primedCaptureCtx.close().catch((e: unknown) => {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    });
    primedCaptureCtx = null;
  }
  if (primedPlaybackCtx) {
    void primedPlaybackCtx.close().catch((e: unknown) => {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    });
    primedPlaybackCtx = null;
  }
}

function stopCapture(): void {
  captureGeneration += 1;
  if (txTimer != null) {
    clearInterval(txTimer);
    txTimer = null;
  }
  pendingSamples = [];
  discardCaptureResources(captureStream, captureCtx, captureSource, capturePcm);
  capturePcm = null;
  captureSource = null;
  captureStream = null;
  captureCtx = null;
}

function stopPlayback(): void {
  if (audioUnsub) {
    audioUnsub();
    audioUnsub = null;
  }
  playbackCursor = 0;
  if (playbackCtx) {
    void playbackCtx.close().catch((e: unknown) => {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    });
    playbackCtx = null;
  }
}

export function stopReticulumVoiceMedia(): void {
  mediaStartedForCallGeneration = -1;
  mediaStartInFlight = null;
  mediaStartInFlightGeneration = -1;
  discardPrimedAudioContexts();
  stopCapture();
  stopPlayback();
}

function clearSafetyHangupTimer(): void {
  if (safetyHangupTimer != null) {
    clearTimeout(safetyHangupTimer);
    safetyHangupTimer = null;
  }
}

/** @internal Test helper */
export function resetReticulumVoiceSessionTimersForTests(): void {
  clearSafetyHangupTimer();
  mediaStartedForCallGeneration = -1;
  mediaStartInFlight = null;
  mediaStartInFlightGeneration = -1;
  lastTxDropWarnAtMs = 0;
}

function scheduleOutgoingSafetyHangup(generation: number): void {
  clearSafetyHangupTimer();
  safetyHangupTimer = setTimeout(() => {
    safetyHangupTimer = null;
    const state = useReticulumVoiceStore.getState();
    if (state.callGeneration !== generation) return;
    // Established for this generation — leave the call alone.
    if (state.activeCall?.status === 'established' || state.callEstablishedAtMs != null) {
      return;
    }
    // Fire even when activeCall was cleared without terminal feedback (e.g. silent snapshot).
    console.warn('mcL1087 [reticulumVoice] safety hangup — outgoing never established');
    void reticulumVoiceHangup({ terminalReason: 'safety_timeout' });
  }, RETICULUM_VOICE_OUTGOING_SAFETY_HANGUP_MS);
}

function noteLocalTxDrop(reason: string): void {
  useReticulumVoiceStore.getState().incrementLocalTxDrops();
  const now = Date.now();
  if (now - lastTxDropWarnAtMs < 5000) return;
  lastTxDropWarnAtMs = now;
  console.debug(`[reticulumVoice] sendAudio drop: ${reason}`);
}

async function startCaptureAndTx(): Promise<void> {
  const primed = takePrimedCaptureCtx();
  stopCapture();
  const generation = captureGeneration;
  if (!(await ensureMicAccess())) {
    if (primed) {
      void primed.close().catch((e: unknown) => {
        console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
      });
    }
    if (generation !== captureGeneration) return;
    pushAppToast(i18n.t('reticulumVoice.errors.micFailed'), 'error');
    return;
  }
  if (generation !== captureGeneration) {
    if (primed) {
      void primed.close().catch((e: unknown) => {
        console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
      });
    }
    return;
  }

  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = primed;
  let source: MediaStreamAudioSourceNode | null = null;
  let pcm: VoicePcmCaptureHandle | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    if (generation !== captureGeneration) {
      discardCaptureResources(stream, ctx, null, null);
      return;
    }
    if (!ctx || ctx.state === 'closed') {
      ctx = new AudioContext({ sampleRate: LXST_QUALITY_HIGH_SAMPLE_RATE_HZ });
    }
    await resumeAudioContext(ctx);
    if (generation !== captureGeneration) {
      discardCaptureResources(stream, ctx, null, null);
      return;
    }
    source = ctx.createMediaStreamSource(stream);
    pcm = await attachVoicePcmCapture(ctx, source, (input) => {
      if (useReticulumVoiceStore.getState().microphoneMuted) return;
      for (const s of input) {
        pendingSamples.push(s);
      }
      if (pendingSamples.length > PENDING_SAMPLES_MAX) {
        const drop = pendingSamples.length - PENDING_SAMPLES_MAX;
        pendingSamples.splice(0, drop);
        noteLocalTxDrop('pending_samples_cap');
      }
    });

    if (generation !== captureGeneration) {
      discardCaptureResources(stream, ctx, source, pcm);
      return;
    }

    captureStream = stream;
    captureCtx = ctx;
    captureSource = source;
    capturePcm = pcm;
  } catch (e) {
    discardCaptureResources(stream, ctx, source, pcm);
    throw e;
  }

  // One QualityHigh frame ≈ 60 ms @ 48 kHz; tick near frame duration (not 2×) so we
  // stay around ~16–17 IPC posts/s under the dedicated voiceSendAudio rate limit.
  const frameMs = (LXST_QUALITY_HIGH_FRAME_SAMPLES / LXST_QUALITY_HIGH_SAMPLE_RATE_HZ) * 1000;
  txTimer = setInterval(
    () => {
      const voiceState = useReticulumVoiceStore.getState();
      if (voiceState.microphoneMuted) {
        pendingSamples = [];
        return;
      }
      // Defense in depth with sidecar soft-drop: never TX before Established
      // (Answer used to open the mic early and fatal-error lxst on Columba inbound).
      if (voiceState.activeCall?.status !== 'established') {
        if (pendingSamples.length >= LXST_QUALITY_HIGH_FRAME_SAMPLES) {
          pendingSamples = [];
          noteLocalTxDrop('not_established');
        }
        return;
      }
      if (pendingSamples.length < LXST_QUALITY_HIGH_FRAME_SAMPLES) return;
      const chunk = pendingSamples.splice(0, LXST_QUALITY_HIGH_FRAME_SAMPLES);
      const packed = packQualityHighFrame(
        Float32Array.from(chunk),
        LXST_QUALITY_HIGH_SAMPLE_RATE_HZ,
        1,
      );
      if (!packed) return;
      void window.electronAPI.reticulum.voice
        .sendAudio({
          profile: LXST_QUALITY_HIGH_PROFILE,
          channels: LXST_QUALITY_HIGH_CHANNELS,
          samples_b64: encodeF32LeBase64(packed),
        })
        .then((resp) => {
          if (!resp.ok) {
            noteLocalTxDrop(resp.error ?? 'send_not_ok');
          }
        })
        .catch(() => {
          noteLocalTxDrop('send_ipc_throw');
        });
    },
    Math.max(20, frameMs),
  );
}

async function startPlayback(expectedCallGeneration: number): Promise<boolean> {
  const primed = takePrimedPlaybackCtx();
  if (audioUnsub) {
    audioUnsub();
    audioUnsub = null;
  }
  playbackCursor = 0;
  if (playbackCtx) {
    void playbackCtx.close().catch((e: unknown) => {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    });
    playbackCtx = null;
  }
  playbackCtx = primed ?? new AudioContext({ sampleRate: LXST_QUALITY_HIGH_SAMPLE_RATE_HZ });
  await resumeAudioContext(playbackCtx);
  if (useReticulumVoiceStore.getState().callGeneration !== expectedCallGeneration) {
    void playbackCtx.close().catch((e: unknown) => {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    });
    playbackCtx = null;
    return false;
  }
  playbackCursor = playbackCtx.currentTime;
  audioUnsub = useReticulumVoiceStore.getState().subscribeAudio((channels, samples) => {
    const ctx = playbackCtx;
    if (!ctx || samples.length === 0) return;
    const frames = Math.floor(samples.length / Math.max(1, channels));
    if (frames <= 0) return;
    const buffer = ctx.createBuffer(Math.max(1, channels), frames, ctx.sampleRate);
    if (channels <= 1) {
      buffer.copyToChannel(Float32Array.from(samples), 0);
    } else {
      for (let c = 0; c < channels; c += 1) {
        const ch = new Float32Array(frames);
        for (let i = 0; i < frames; i += 1) {
          ch[i] = samples[i * channels + c] ?? 0;
        }
        buffer.copyToChannel(ch, c);
      }
    }
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    const startAt = Math.max(playbackCursor, ctx.currentTime);
    node.start(startAt);
    playbackCursor = startAt + buffer.duration;
  });
  return true;
}

export async function startReticulumVoiceMediaForActiveCall(): Promise<void> {
  const generation = useReticulumVoiceStore.getState().callGeneration;
  // Claimed generation (including 0 after a start) must not re-enter getUserMedia.
  if (mediaStartedForCallGeneration === generation) {
    return;
  }
  if (mediaStartInFlight && mediaStartInFlightGeneration === generation) {
    await mediaStartInFlight;
    return;
  }

  mediaStartInFlightGeneration = generation;
  const startPromise = (async () => {
    // Claim generation before awaits so concurrent callers coalesce.
    mediaStartedForCallGeneration = generation;
    try {
      const playbackOk = await startPlayback(generation);
      if (!playbackOk || useReticulumVoiceStore.getState().callGeneration !== generation) {
        stopReticulumVoiceMedia();
        return;
      }
      await startCaptureAndTx();
      if (useReticulumVoiceStore.getState().callGeneration !== generation) {
        stopReticulumVoiceMedia();
      }
    } catch (e) {
      // Keep mediaStartedForCallGeneration claimed so overlay does not thrash getUserMedia
      // unless the call generation already moved on.
      if (useReticulumVoiceStore.getState().callGeneration === generation) {
        console.warn('mcL1088 [reticulumVoice] mic capture failed', e);
        pushAppToast(i18n.t('reticulumVoice.errors.micFailed'), 'error');
      } else {
        stopReticulumVoiceMedia();
      }
    } finally {
      if (mediaStartInFlightGeneration === generation) {
        mediaStartInFlight = null;
        mediaStartInFlightGeneration = -1;
      }
    }
  })();
  mediaStartInFlight = startPromise;
  await startPromise;
}

function peerIdentityForLxmfDest(lxmfPeerHash: string): string | null {
  const dest = canonicalizeReticulumDestinationHash(lxmfPeerHash);
  if (!dest) return null;
  const peer = useReticulumPeerStore.getState().getPeer(dest);
  return peer?.identity_hash ? canonicalizeReticulumDestinationHash(peer.identity_hash) : null;
}

function toastCallFailed(detail?: unknown): void {
  console.warn('mcL1089 [reticulumVoice] call IPC failed', detail);
  pushAppToast(i18n.t('reticulumVoice.errors.callFailed'), 'error');
}

function abortOutgoingCallAttempt(message?: string): void {
  clearSafetyHangupTimer();
  const raw = message?.trim() || 'connect_failed';
  const lower = raw.toLowerCase();
  if (lower.includes('not available')) {
    stopVoiceCallTones();
    const humanized = i18n.t('reticulumVoice.errors.notRunning');
    useReticulumVoiceStore.getState().applyError(humanized);
    pushAppToast(humanized, 'error');
  } else {
    const kind = classifyVoiceTerminalReason(raw);
    const reason = kind === 'busy' || kind === 'connectFailed' ? raw : 'connect_failed';
    applyVoiceTerminalFeedback(reason);
    useReticulumVoiceStore.getState().applyError(humanizeVoiceIpcError(reason));
  }
  // Clear sticky lxst line if dial IPC failed while discovery may still be held.
  void window.electronAPI.reticulum.voice.hangup().catch((e: unknown) => {
    console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
  });
}

function terminalEventMatchesActiveCall(opts: {
  linkId?: string | null;
  callGeneration?: number | null;
  remoteIdentity?: string | null;
  /**
   * When true and event has no link_id: accept only if the local call also has no link yet,
   * or the event remote_identity matches the active call (outgoing_failed before link).
   */
  allowMissingLinkId?: boolean;
}): boolean {
  const state = useReticulumVoiceStore.getState();
  if (
    opts.callGeneration != null &&
    Number.isFinite(opts.callGeneration) &&
    opts.callGeneration !== state.callGeneration
  ) {
    return false;
  }
  const active = state.activeCall;
  if (!active) return false;
  const eventLink = (opts.linkId ?? '').trim().toLowerCase();
  const activeLink = active.link_id.trim().toLowerCase();
  if (eventLink && activeLink && eventLink !== activeLink) {
    return false;
  }
  if (!eventLink && activeLink) {
    if (!opts.allowMissingLinkId) return false;
    const eventRemote = (opts.remoteIdentity ?? '').trim().toLowerCase();
    const activeRemote = active.remote_identity.trim().toLowerCase();
    // Established (or link-assigned) call: require remote match so a stale
    // link-less error cannot tear down a newer session.
    if (!eventRemote || !activeRemote || eventRemote !== activeRemote) {
      return false;
    }
  }
  if (!eventLink && !activeLink && opts.allowMissingLinkId) {
    const eventRemote = (opts.remoteIdentity ?? '').trim().toLowerCase();
    const activeRemote = active.remote_identity.trim().toLowerCase();
    if (eventRemote && activeRemote && eventRemote !== activeRemote) {
      return false;
    }
  }
  return true;
}

export async function reticulumVoiceCallPeer(
  lxmfPeerHash: string,
  opts?: { identityHash?: string | null },
): Promise<void> {
  const busyCall =
    useReticulumVoiceStore.getState().activeCall ?? useReticulumVoiceStore.getState().incomingCall;
  if (isReticulumVoiceSessionBusy(busyCall)) {
    pushAppToast(i18n.t('reticulumVoice.errors.callInProgress'), 'error');
    return;
  }

  // Warm AudioContexts in the click stack before any await.
  warmReticulumVoiceAudioContexts();

  const api = window.electronAPI.reticulum.voice;
  let statusRaw: unknown;
  try {
    statusRaw = await api.getStatus();
  } catch (e) {
    console.warn('mcL1090 [reticulumVoice] getStatus IPC failed', e);
    toastCallFailed(e);
    return;
  }
  if (!isVoiceStatusResponse(statusRaw)) {
    toastCallFailed('invalid voice status');
    return;
  }
  useReticulumVoiceStore.getState().applyStatus(statusRaw);
  if (!statusRaw.enabled || statusRaw.running === false) {
    pushAppToast(i18n.t('reticulumVoice.errors.notRunning'), 'error');
    return;
  }
  const dest = canonicalizeReticulumDestinationHash(lxmfPeerHash);
  const peerIdentity = opts?.identityHash
    ? canonicalizeReticulumDestinationHash(opts.identityHash)
    : peerIdentityForLxmfDest(lxmfPeerHash);
  const candidates = dest ? collectIdentityHashesForLxmfPeer(dest) : new Set<string>();
  const resolved = resolveVoiceDialIdentityHash({
    identityHash: peerIdentity,
    candidateIdentityHashes: candidates,
    destinationHash: dest,
  });
  if ('errorKey' in resolved) {
    console.warn('mcL1091 [reticulumVoice] dial aborted — no identity or destination hash');
    pushAppToast(i18n.t(asAppTranslationKey(resolved.errorKey)), 'error');
    return;
  }

  console.info(
    `[reticulumVoice] call start role=outgoing remote=${resolved.dialHash.slice(0, 16)} source=${resolved.source}`,
  );

  // Optimistic UI so Hang up is available before WS voice.update.
  useReticulumVoiceStore.getState().beginOutgoing(resolved.dialHash);
  const generation = useReticulumVoiceStore.getState().callGeneration;
  syncReticulumVoiceProgressTones('calling');
  scheduleOutgoingSafetyHangup(generation);

  try {
    const resp = await api.call({ identity_hash: resolved.dialHash });
    if (!resp.ok) {
      const msg = resp.error || i18n.t('reticulumVoice.errors.callFailed');
      console.warn(`mcL1092 [reticulumVoice] call failed reason=${msg}`);
      abortOutgoingCallAttempt(msg);
    }
  } catch (e) {
    console.warn('mcL1093 [reticulumVoice] call IPC failed', e);
    abortOutgoingCallAttempt(i18n.t('reticulumVoice.errors.callFailed'));
  }
}

export async function reticulumVoiceAnswer(): Promise<void> {
  // Warm AudioContext in the user-gesture stack; defer getUserMedia/TX until
  // Established (overlay starts media) so early PCM cannot fatal-error lxst.
  warmReticulumVoiceAudioContexts();
  try {
    const resp = await window.electronAPI.reticulum.voice.answer();
    if (!resp.ok) {
      console.warn(
        'mcL1094 [reticulumVoice] answer failed',
        typeof resp.error === 'string' ? resp.error : JSON.stringify(resp),
      );
      pushAppToast(humanizeVoiceIpcError(resp.error), 'error');
      return;
    }
    console.info('[reticulumVoice] answer ok');
  } catch (e) {
    console.warn('mcL1095 [reticulumVoice] answer IPC failed', e);
    pushAppToast(i18n.t('reticulumVoice.errors.callFailed'), 'error');
    return;
  }
  stopVoiceCallTones();
}

/**
 * Decide whether local voice media/state should be cleared after a failed reject/hangup IPC.
 *
 * If the sidecar already has no active call (peer hung up, sidecar down, or `getStatus` confirms
 * `active_call` is null / unreachable), return true so we never leave a hot microphone or stuck
 * overlay. If `getStatus` confirms the sidecar STILL has an active call (e.g. a transient proxy
 * or rate-limit rejection prevented `/hangup` from reaching the sidecar), return false so the
 * overlay and Hang up control remain available rather than orphaning a live sidecar call.
 */
async function shouldClearVoiceCallAfterFailure(respError?: string): Promise<boolean> {
  if (
    respError &&
    /no active call|no incoming call|not running|requires live|not available|control closed/i.test(
      respError,
    )
  ) {
    return true;
  }
  const getStatus = window.electronAPI.reticulum.voice.getStatus as
    (() => Promise<{ active_call?: unknown } | undefined>) | undefined;
  if (typeof getStatus !== 'function') return true;
  try {
    const status = await getStatus();
    return status?.active_call == null;
  } catch (e) {
    console.debug('[renderer/lib/reticulumVoiceSession] voice.getStatus check failed:', e);
    return true;
  }
}

export async function reticulumVoiceReject(): Promise<void> {
  const startGeneration = useReticulumVoiceStore.getState().callGeneration;
  clearSafetyHangupTimer();
  stopVoiceCallTones();
  let shouldClear = false;
  try {
    const resp = await window.electronAPI.reticulum.voice.reject();
    if (resp.ok) {
      shouldClear = true;
    } else {
      pushAppToast(humanizeVoiceIpcError(resp.error), 'error');
      shouldClear = await shouldClearVoiceCallAfterFailure(resp.error);
    }
  } catch (e) {
    console.warn('mcL1096 [reticulumVoice] reject IPC failed', e);
    pushAppToast(i18n.t('reticulumVoice.errors.callFailed'), 'error');
    shouldClear = await shouldClearVoiceCallAfterFailure();
  } finally {
    if (shouldClear && useReticulumVoiceStore.getState().callGeneration === startGeneration) {
      stopReticulumVoiceMedia();
      useReticulumVoiceStore.getState().clearCall();
    }
  }
}

export async function reticulumVoiceHangup(opts?: {
  terminalReason?: string | null;
}): Promise<void> {
  const startGeneration = useReticulumVoiceStore.getState().callGeneration;
  clearSafetyHangupTimer();
  const reason = opts?.terminalReason ?? 'hangup';
  applyVoiceTerminalFeedback(reason);

  console.info(`[reticulumVoice] hangup reason=${reason}`);
  let shouldClear = false;
  try {
    const resp = await window.electronAPI.reticulum.voice.hangup();
    if (resp.ok) {
      shouldClear = true;
    } else {
      pushAppToast(humanizeVoiceIpcError(resp.error), 'error');
      shouldClear = await shouldClearVoiceCallAfterFailure(resp.error);
    }
  } catch (e) {
    console.warn('mcL1097 [reticulumVoice] hangup IPC failed', e);
    pushAppToast(i18n.t('reticulumVoice.errors.callFailed'), 'error');
    shouldClear = await shouldClearVoiceCallAfterFailure();
  } finally {
    if (shouldClear && useReticulumVoiceStore.getState().callGeneration === startGeneration) {
      stopReticulumVoiceMedia();
      useReticulumVoiceStore.getState().clearCall();
    }
  }
}

export async function reticulumVoiceSetMuted(muted: boolean): Promise<void> {
  try {
    const resp = await window.electronAPI.reticulum.voice.mute({ muted });
    if (!resp.ok) {
      pushAppToast(humanizeVoiceIpcError(resp.error ?? 'mute'), 'error');
      return;
    }
  } catch (e) {
    console.warn('mcL1098 [reticulumVoice] mute IPC failed', e);
    pushAppToast(i18n.t('reticulumVoice.errors.muteFailed'), 'error');
    return;
  }
  useReticulumVoiceStore.getState().setMicrophoneMuted(muted);
}

/**
 * Handle terminal signalling from WS (busy / rejected / timeout / completed).
 * Clears media, tones, safety timer; toast for connect-fail and busy only.
 */
export function handleReticulumVoiceTerminal(opts: {
  linkId?: string | null;
  reason?: string | null;
  errorMessage?: string | null;
  callGeneration?: number | null;
  remoteIdentity?: string | null;
}): void {
  if (
    !terminalEventMatchesActiveCall({
      ...opts,
      // Errors may omit link_id (outgoing_failed / mid-call Error before link fill).
      allowMissingLinkId: Boolean(opts.errorMessage),
    })
  ) {
    console.debug(
      '[reticulumVoice] ignoring stale terminal event',
      JSON.stringify({
        linkId: opts.linkId ?? null,
        reason: opts.reason ?? null,
        errorMessage: opts.errorMessage ?? null,
        callGeneration: opts.callGeneration ?? null,
      }),
    );
    return;
  }
  clearSafetyHangupTimer();
  stopReticulumVoiceMedia();
  const active = useReticulumVoiceStore.getState().activeCall;
  let reason = opts.errorMessage ?? opts.reason ?? null;
  // lxst unanswered outbound ends with CallTerminated { reason: None } → reason null/"terminated".
  // Treat incomplete outgoing as connect-failed (busy + toast), not silent completed.
  if (
    !opts.errorMessage &&
    (!reason || reason === 'terminated') &&
    active?.role === 'outgoing' &&
    active.status !== 'established'
  ) {
    reason = 'connect_failed';
  }
  if (opts.errorMessage) {
    console.warn(
      `mcL1099 [reticulumVoice] voice.error message=${JSON.stringify(opts.errorMessage)} linkId=${opts.linkId ?? ''}`,
    );
  } else {
    console.info(
      `[reticulumVoice] voice.terminated reason=${JSON.stringify(reason)} linkId=${opts.linkId ?? ''}`,
    );
  }

  applyVoiceTerminalFeedback(reason);

  if (opts.errorMessage) {
    // Best-effort hangup so lxst active_call / outgoing_discovery cannot stick busy.
    void window.electronAPI.reticulum.voice.hangup().catch((e: unknown) => {
      console.debug('[renderer/lib/reticulumVoiceSession] catch:', e);
    });
    useReticulumVoiceStore.getState().applyError(humanizeVoiceIpcError(opts.errorMessage), {
      callGeneration: useReticulumVoiceStore.getState().callGeneration,
    });
  } else {
    useReticulumVoiceStore.getState().applyTerminated(opts.linkId ?? null, reason);
  }
}

/** Sync dial / ringback / stop tones from active call status (overlay / runtime). */
export function syncReticulumVoiceProgressTones(status: string | null | undefined): void {
  if (status === 'calling') {
    const remote = useReticulumVoiceStore.getState().activeCall?.remote_identity ?? '';
    startOutgoingConnectToneSequence(remote);
    return;
  }
  if (status === 'connecting' || status === 'ringing') {
    // Cut dial/DTMF/modem immediately and start UK ringback on connect.
    if (isOutgoingConnectToneSequenceActive()) {
      promoteOutgoingConnectSequenceToRingback();
      return;
    }
    startVoiceRingback();
    return;
  }
  if (status === 'established') {
    stopVoiceCallTones();
    clearSafetyHangupTimer();
    return;
  }
  if (!status) {
    // Progress tones only — do not cancel one-shot busy/fail after terminal feedback.
    stopVoiceProgressTones();
    clearSafetyHangupTimer();
  }
}
