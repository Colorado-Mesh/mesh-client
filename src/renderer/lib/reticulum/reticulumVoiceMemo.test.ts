// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  VOICE_MEMO_FRAME_SAMPLES,
  VOICE_MEMO_SAMPLE_RATE_HZ,
} from '@/renderer/lib/reticulumVoiceAudio';
import { useReticulumVoiceMemoStore } from '@/renderer/stores/reticulumVoiceMemoStore';
import { useReticulumVoiceStore } from '@/renderer/stores/reticulumVoiceStore';

import {
  cancelReticulumVoiceMemo,
  startReticulumVoiceMemo,
  stopReticulumVoiceMemoRecorder,
} from './reticulumVoiceMemo';

let capturedOnSamples: ((samples: Float32Array) => void) | null = null;
const disconnectMock = vi.fn();

vi.mock('@/renderer/lib/reticulum/voicePcmCapture', () => ({
  attachVoicePcmCapture: vi.fn(
    (
      _ctx: AudioContext,
      _source: MediaStreamAudioSourceNode,
      onSamples: (samples: Float32Array) => void,
    ) => {
      capturedOnSamples = onSamples;
      return Promise.resolve({ disconnect: disconnectMock });
    },
  ),
}));

describe('reticulumVoiceMemo (RET-04)', () => {
  const trackStop = vi.fn();
  const audioCtxClose = vi.fn(() => Promise.resolve());
  const voiceMemoApi = {
    start: vi.fn(),
    sendAudio: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
  };

  beforeEach(() => {
    capturedOnSamples = null;
    disconnectMock.mockReset();
    trackStop.mockReset();
    audioCtxClose.mockReset();
    useReticulumVoiceMemoStore.getState().reset();
    useReticulumVoiceStore.getState().clearCall();
    voiceMemoApi.start.mockReset().mockResolvedValue({ ok: true, session_id: 'memo-1' });
    voiceMemoApi.sendAudio.mockReset().mockResolvedValue({ ok: true });
    voiceMemoApi.stop.mockReset().mockResolvedValue({
      ok: true,
      ogg_base64: 'T2dnUw==',
      duration_ms: 120,
      size_bytes: 64,
    });
    voiceMemoApi.cancel.mockReset().mockResolvedValue({ ok: true });

    class FakeAudioContext {
      sampleRate = VOICE_MEMO_SAMPLE_RATE_HZ;
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      close = audioCtxClose;
    }

    vi.stubGlobal('AudioContext', FakeAudioContext);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(() =>
          Promise.resolve({ getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream),
        ),
      },
    });
    Object.assign(window, {
      electronAPI: {
        media: {
          ensureMicrophoneAccess: vi.fn(() => Promise.resolve({ granted: true })),
        },
        reticulum: {
          voiceMemo: voiceMemoApi,
        },
      },
    });
  });

  afterEach(async () => {
    await cancelReticulumVoiceMemo();
    vi.unstubAllGlobals();
  });

  it('drains backlogged frames and the final padded partial frame on normal stop', async () => {
    let resolveFirstSend!: (res: { ok: boolean }) => void;
    voiceMemoApi.sendAudio
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean }>((resolve) => {
            resolveFirstSend = resolve;
          }),
      )
      .mockResolvedValue({ ok: true });

    const started = await startReticulumVoiceMemo();
    expect(started).toBe(true);
    expect(capturedOnSamples).toBeTypeOf('function');

    // Feed 1 full frame + a partial trailing frame (e.g. 500 samples < 1440).
    // Frame 1 is in flight (blocked on resolveFirstSend); partial samples sit in pendingSamples.
    const samples = new Float32Array(VOICE_MEMO_FRAME_SAMPLES + 500).fill(0.25);
    capturedOnSamples!(samples);
    await Promise.resolve();
    expect(voiceMemoApi.sendAudio).toHaveBeenCalledTimes(1);

    // Stop recording while frame 1 is still in flight: teardown flushes partial frame 2 onto sendQueue.
    const stopPromise = stopReticulumVoiceMemoRecorder();
    expect(trackStop).toHaveBeenCalledTimes(1);

    // Unblock frame 1 so frame 2 can drain.
    resolveFirstSend({ ok: true });
    const sessionId = await stopPromise;

    expect(sessionId).toBe('memo-1');
    expect(voiceMemoApi.sendAudio).toHaveBeenCalledTimes(2);
    expect(voiceMemoApi.sendAudio.mock.calls[1]?.[0]).toMatchObject({
      session_id: 'memo-1',
      channels: 1,
    });
  });

  it('abandons queued frames immediately on cancel', async () => {
    let resolveFirstSend!: (res: { ok: boolean }) => void;
    voiceMemoApi.sendAudio
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean }>((resolve) => {
            resolveFirstSend = resolve;
          }),
      )
      .mockResolvedValue({ ok: true });

    await startReticulumVoiceMemo();
    // Feed 2 full frames: frame 1 starts IPC, frame 2 waits in sendQueue.
    const twoFrames = new Float32Array(VOICE_MEMO_FRAME_SAMPLES * 2).fill(0.1);
    capturedOnSamples!(twoFrames);
    await Promise.resolve();
    expect(voiceMemoApi.sendAudio).toHaveBeenCalledTimes(1);

    await cancelReticulumVoiceMemo();
    resolveFirstSend({ ok: true });
    // Yield an event-loop turn so the queued .then(async ...).catch(...) chain settles fully.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Frame 2 must be abandoned and never sent after cancel.
    expect(voiceMemoApi.sendAudio).toHaveBeenCalledTimes(1);
    expect(voiceMemoApi.cancel).toHaveBeenCalledWith({ session_id: 'memo-1' });
  });

  it('abandons queued frames and cancels sidecar when cancel runs during normal-stop drain', async () => {
    let resolveFirstSend!: (res: { ok: boolean }) => void;
    voiceMemoApi.sendAudio
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean }>((resolve) => {
            resolveFirstSend = resolve;
          }),
      )
      .mockResolvedValue({ ok: true });

    await startReticulumVoiceMemo();
    const twoFrames = new Float32Array(VOICE_MEMO_FRAME_SAMPLES * 2).fill(0.2);
    capturedOnSamples!(twoFrames);
    await Promise.resolve();
    expect(voiceMemoApi.sendAudio).toHaveBeenCalledTimes(1);

    // Start normal stop (capture stops, frame 2 waits behind frame 1 in drain).
    const stopPromise = stopReticulumVoiceMemoRecorder();

    // User cancels mid-drain (e.g. switches DMs).
    await cancelReticulumVoiceMemo();
    resolveFirstSend({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(await stopPromise).toBeNull();
    expect(voiceMemoApi.sendAudio).toHaveBeenCalledTimes(1);
    expect(voiceMemoApi.cancel).toHaveBeenCalledWith({ session_id: 'memo-1' });
  });
});
