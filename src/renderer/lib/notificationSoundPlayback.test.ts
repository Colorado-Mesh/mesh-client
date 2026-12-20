import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mergeAppSetting } from './appSettingsStorage';
import {
  clearNotificationSoundCache,
  playMessageNotification,
  previewNotificationSound,
  resetChatNotificationAudioContextForTests,
  stopNotificationSoundPreview,
  validateNotificationSound,
} from './chatNotifications';

describe('configured notification playback', () => {
  const id = 'b'.repeat(64);
  const samples = btoa('test audio');
  const sources: {
    stop: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }[] = [];
  const levels: number[] = [];
  const decode = vi.fn();
  const createOscillator = vi.fn();
  const createBufferSource = vi.fn();
  const resume = vi.fn();
  const releaseMetadata = vi.fn();
  const revokeUrl = vi.fn();
  let metadataDuration: number;
  let metadataResult: 'loaded' | 'error' | 'timeout';
  let state: AudioContextState;
  const makeSource = () => {
    const source = {
      stop: vi.fn(),
      start: vi.fn(),
      disconnect: vi.fn(),
      connect: vi.fn(),
      onended: null as (() => void) | null,
      frequency: { value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
    };
    sources.push(source);
    return source;
  };

  beforeEach(() => {
    localStorage.clear();
    sources.length = 0;
    levels.length = 0;
    state = 'running';
    metadataDuration = 0.2;
    metadataResult = 'loaded';
    releaseMetadata.mockClear();
    revokeUrl.mockClear();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    vi.mocked(window.electronAPI.notificationSounds.playWav)
      .mockReset()
      .mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.notificationSounds.stopWav)
      .mockReset()
      .mockResolvedValue(undefined);
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL() {
          return 'blob:notification-sound';
        }
        static revokeObjectURL = revokeUrl;
      },
    );
    vi.stubGlobal(
      'Audio',
      class {
        onloadedmetadata: (() => void) | null = null;
        onerror: (() => void) | null = null;
        preload = '';
        get duration() {
          return metadataDuration;
        }
        set src(_url: string) {
          void Promise.resolve().then(() => {
            if (metadataResult === 'loaded') this.onloadedmetadata?.();
            else if (metadataResult === 'error') this.onerror?.();
          });
        }
        removeAttribute = vi.fn();
        load = releaseMetadata;
      },
    );
    decode.mockReset().mockResolvedValue({ duration: 0.2 });
    createOscillator.mockReset().mockImplementation(makeSource);
    createBufferSource.mockReset().mockImplementation(makeSource);
    resume.mockReset().mockImplementation(() => {
      state = 'running';
      return Promise.resolve();
    });
    resetChatNotificationAudioContextForTests();
    vi.stubGlobal(
      'AudioContext',
      class {
        currentTime = 0;
        destination = {};
        get state() {
          return state;
        }
        resume = resume;
        decodeAudioData = decode;
        createOscillator = createOscillator;
        createBufferSource = createBufferSource;
        createGain() {
          return {
            connect: vi.fn(),
            disconnect: vi.fn(),
            gain: {
              setValueAtTime: (level: number) => {
                levels.push(level);
              },
              exponentialRampToValueAtTime: vi.fn(),
            },
          };
        }
      },
    );
    vi.mocked(window.electronAPI.notificationSounds.read).mockReset().mockResolvedValue(samples);
  });
  afterEach(() => {
    resetChatNotificationAudioContextForTests();
    vi.useRealTimers();
  });

  it('plays the selected preset at its volume and honors a muted ordinary event', async () => {
    mergeAppSetting(
      'notificationSounds',
      { channel: { sound: 'chime', volume: 50 }, dm: { sound: 'bell', volume: 0 } },
      'test',
    );
    playMessageNotification('channel');
    await vi.waitFor(() => {
      expect(createOscillator).toHaveBeenCalledTimes(2);
    });
    expect(levels[0]).toBe(0.5);
    playMessageNotification('dm');
    await Promise.resolve();
    expect(createOscillator).toHaveBeenCalledTimes(2);
  });

  it('loads and decodes custom audio once for repeated incoming events', async () => {
    mergeAppSetting(
      'notificationSounds',
      { dm: { sound: { id, name: 'test' }, volume: 40 } },
      'test',
    );
    playMessageNotification('dm');
    playMessageNotification('dm');
    await vi.waitFor(() => {
      expect(createBufferSource).toHaveBeenCalledTimes(1);
    });
    expect(window.electronAPI.notificationSounds.read).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(levels).toEqual([0.4]);
  });

  it('falls back to the original emergency sound when custom audio is missing', async () => {
    vi.mocked(window.electronAPI.notificationSounds.read).mockResolvedValue(null);
    mergeAppSetting(
      'notificationSounds',
      { mecpSiren: { sound: { id, name: 'missing' }, volume: 0 } },
      'test',
    );
    playMessageNotification('mecpSiren');
    await vi.waitFor(() => {
      expect(createOscillator).toHaveBeenCalledTimes(6);
    });
    expect(levels[0]).toBe(0.1);
  });

  it('rejects corrupt and overlong imports before they become selectable', async () => {
    decode.mockRejectedValueOnce(new Error('bad codec'));
    await expect(validateNotificationSound(samples)).rejects.toThrow('bad codec');
    decode.mockResolvedValueOnce({ duration: 10.1 });
    await expect(validateNotificationSound(samples)).rejects.toThrow('10 seconds');
  });

  it.each([0, NaN, Infinity, 3600])(
    'rejects metadata duration %s before full decoding',
    async (duration) => {
      metadataDuration = duration;
      await expect(validateNotificationSound(samples)).rejects.toThrow('10 seconds');
      expect(decode).not.toHaveBeenCalled();
      expect(releaseMetadata).toHaveBeenCalledOnce();
      expect(revokeUrl).toHaveBeenCalledWith('blob:notification-sound');
    },
  );

  it('cleans up unsupported and stalled metadata probes without decoding', async () => {
    metadataResult = 'error';
    await expect(validateNotificationSound(samples)).rejects.toThrow('Unsupported audio metadata');
    metadataResult = 'timeout';
    vi.useFakeTimers();
    const failed = expect(validateNotificationSound(samples)).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(5000);
    await failed;
    expect(decode).not.toHaveBeenCalled();
    expect(releaseMetadata).toHaveBeenCalledTimes(2);
    expect(revokeUrl).toHaveBeenCalledTimes(2);
  });

  it('retries an incoming sound after a cooldown without repeatedly reading failed audio', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.mocked(window.electronAPI.notificationSounds.read).mockRejectedValueOnce(new Error('IPC'));
    mergeAppSetting(
      'notificationSounds',
      { dm: { sound: { id, name: 'retry.wav' }, volume: 100 } },
      'test',
    );
    playMessageNotification('dm');
    await vi.waitFor(() => {
      expect(createOscillator).toHaveBeenCalledTimes(2);
    });
    now.mockReturnValue(59_999);
    playMessageNotification('dm');
    await vi.waitFor(() => {
      expect(createOscillator).toHaveBeenCalledTimes(4);
    });
    expect(window.electronAPI.notificationSounds.read).toHaveBeenCalledOnce();
    now.mockReturnValue(60_000);
    playMessageNotification('dm');
    await vi.waitFor(() => {
      expect(createBufferSource).toHaveBeenCalledOnce();
    });
    expect(window.electronAPI.notificationSounds.read).toHaveBeenCalledTimes(2);
  });

  it('retries the same custom sound after its imported copy is repaired', async () => {
    const setting = { sound: { id, name: 'repaired.wav' }, volume: 100 };
    vi.mocked(window.electronAPI.notificationSounds.read).mockResolvedValueOnce(null);
    mergeAppSetting('notificationSounds', { dm: setting }, 'test');
    playMessageNotification('dm');
    await vi.waitFor(() => {
      expect(createOscillator).toHaveBeenCalledTimes(2);
    });
    clearNotificationSoundCache('dm');
    const preview = previewNotificationSound('dm', setting);
    await vi.waitFor(() => {
      expect(createBufferSource).toHaveBeenCalledOnce();
    });
    sources[2].onended?.();
    await preview;
    expect(window.electronAPI.notificationSounds.read).toHaveBeenCalledTimes(2);
  });

  it('allows an explicit preview retry after a transient read failure', async () => {
    const setting = { sound: { id, name: 'retry.wav' }, volume: 100 };
    vi.mocked(window.electronAPI.notificationSounds.read).mockRejectedValueOnce(new Error('IPC'));
    await expect(previewNotificationSound('dm', setting)).rejects.toThrow('IPC');
    const preview = previewNotificationSound('dm', setting);
    await vi.waitFor(() => {
      expect(createBufferSource).toHaveBeenCalledOnce();
    });
    sources[0].onended?.();
    await preview;
    expect(window.electronAPI.notificationSounds.read).toHaveBeenCalledTimes(2);
  });

  it('cancels a preview while resuming audio without scheduling it later', async () => {
    state = 'suspended';
    let resumed!: () => void;
    resume.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resumed = () => {
          state = 'running';
          resolve();
        };
      }),
    );
    const preview = previewNotificationSound('channel', { sound: 'default', volume: 100 });
    stopNotificationSoundPreview();
    resumed();
    await preview;
    expect(createOscillator).not.toHaveBeenCalled();
  });

  it('rejects preview when resume leaves the context suspended', async () => {
    state = 'suspended';
    resume.mockImplementationOnce(() => Promise.resolve());
    await expect(
      previewNotificationSound('channel', { sound: 'default', volume: 100 }),
    ).rejects.toThrow('Audio is unavailable');
    expect(createOscillator).not.toHaveBeenCalled();
  });

  it('stops only preview sources, leaving real incoming alerts running', async () => {
    playMessageNotification('channel');
    await vi.waitFor(() => {
      expect(sources[0]).toBeDefined();
    });
    const incoming = sources[0];
    const preview = previewNotificationSound('dm', { sound: 'default', volume: 100 });
    await vi.waitFor(() => {
      expect(sources.length).toBeGreaterThan(2);
    });
    stopNotificationSoundPreview();
    await preview;
    expect(incoming.stop).toHaveBeenCalledOnce(); // scheduled end only — preview stop must not touch it
    expect(sources[1]?.stop).toHaveBeenCalledTimes(2);
    expect(sources[2]?.stop).toHaveBeenCalledTimes(2);
  });

  it('finishes preview when its audio ends and reports an unavailable custom recording', async () => {
    const preview = previewNotificationSound('channel', { sound: 'bell', volume: 100 });
    await vi.waitFor(() => {
      expect(sources[0]).toBeDefined();
    });
    sources[0].onended?.();
    await preview;
    vi.mocked(window.electronAPI.notificationSounds.read).mockResolvedValue(null);
    await expect(
      previewNotificationSound('channel', { sound: { id, name: 'gone' }, volume: 50 }),
    ).rejects.toThrow('unavailable');
  });

  it('routes Windows preview and incoming tones through native playWav (#1487)', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    const startRendering = vi.fn().mockResolvedValue({
      length: 8,
      numberOfChannels: 1,
      sampleRate: 44_100,
      getChannelData: () => new Float32Array(8),
      duration: 8 / 44_100,
    });
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        currentTime = 0;
        destination = {};
        createOscillator = createOscillator;
        createBufferSource = createBufferSource;
        createGain() {
          return {
            connect: vi.fn(),
            disconnect: vi.fn(),
            gain: {
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
            },
          };
        }
        startRendering = startRendering;
      },
    );
    playMessageNotification('channel');
    await vi.waitFor(() => {
      expect(window.electronAPI.notificationSounds.playWav).toHaveBeenCalledOnce();
    });
    expect(startRendering).toHaveBeenCalledOnce();
    const wav = vi.mocked(window.electronAPI.notificationSounds.playWav).mock.calls[0]?.[0] ?? '';
    expect(wav.length).toBeGreaterThan(0);
    expect(atob(wav).slice(0, 4)).toBe('RIFF');
    // Incoming alerts supersede prior native playback; preview still uses previewNativeStop only.
    expect(window.electronAPI.notificationSounds.stopWav).toHaveBeenCalledOnce();

    vi.mocked(window.electronAPI.notificationSounds.playWav).mockClear();
    const preview = previewNotificationSound('dm', { sound: 'chime', volume: 80 });
    await preview;
    expect(window.electronAPI.notificationSounds.playWav).toHaveBeenCalledOnce();
  });

  it('catches rejected native stopWav calls for alerts and preview stop', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    vi.mocked(window.electronAPI.notificationSounds.stopWav).mockRejectedValue(
      new Error('rate limited'),
    );
    let finishPlay!: () => void;
    vi.mocked(window.electronAPI.notificationSounds.playWav)
      .mockImplementationOnce(() => Promise.resolve())
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishPlay = resolve;
          }),
      );
    const startRendering = vi.fn().mockResolvedValue({
      length: 8,
      numberOfChannels: 1,
      sampleRate: 44_100,
      getChannelData: () => new Float32Array(8),
      duration: 8 / 44_100,
    });
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        currentTime = 0;
        destination = {};
        createOscillator = createOscillator;
        createBufferSource = createBufferSource;
        createGain() {
          return {
            connect: vi.fn(),
            disconnect: vi.fn(),
            gain: {
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
            },
          };
        }
        startRendering = startRendering;
      },
    );
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      playMessageNotification('channel');
      await vi.waitFor(() => {
        expect(window.electronAPI.notificationSounds.playWav).toHaveBeenCalledTimes(1);
      });
      await vi.waitFor(() => {
        expect(debugSpy).toHaveBeenCalledWith(
          expect.stringContaining('stopWav failed'),
          expect.any(Error),
        );
      });

      debugSpy.mockClear();
      const playing = previewNotificationSound('dm', { sound: 'chime', volume: 80 });
      await vi.waitFor(() => {
        expect(window.electronAPI.notificationSounds.playWav).toHaveBeenCalledTimes(2);
      });
      stopNotificationSoundPreview();
      await vi.waitFor(() => {
        expect(debugSpy).toHaveBeenCalledWith(
          expect.stringContaining('stopWav failed'),
          expect.any(Error),
        );
      });
      finishPlay();
      await playing;
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('cancels Windows preview after render completes and stops in-flight native play', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('win32');
    let finishRender!: (value: {
      length: number;
      numberOfChannels: number;
      sampleRate: number;
      getChannelData: () => Float32Array;
      duration: number;
    }) => void;
    const startRendering = vi.fn(
      () =>
        new Promise<Parameters<typeof finishRender>[0]>((resolve) => {
          finishRender = resolve;
        }),
    );
    let finishPlay!: () => void;
    vi.mocked(window.electronAPI.notificationSounds.playWav).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishPlay = resolve;
        }),
    );
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        currentTime = 0;
        destination = {};
        createOscillator = createOscillator;
        createBufferSource = createBufferSource;
        createGain() {
          return {
            connect: vi.fn(),
            disconnect: vi.fn(),
            gain: {
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
            },
          };
        }
        startRendering = startRendering;
      },
    );

    const rendered = {
      length: 8,
      numberOfChannels: 1,
      sampleRate: 44_100,
      getChannelData: () => new Float32Array(8),
      duration: 8 / 44_100,
    };

    const cancelledDuringRender = previewNotificationSound('dm', { sound: 'chime', volume: 80 });
    await vi.waitFor(() => {
      expect(startRendering).toHaveBeenCalledOnce();
    });
    stopNotificationSoundPreview();
    finishRender(rendered);
    await cancelledDuringRender;
    expect(window.electronAPI.notificationSounds.playWav).not.toHaveBeenCalled();

    const playing = previewNotificationSound('channel', { sound: 'bell', volume: 100 });
    await vi.waitFor(() => {
      expect(startRendering).toHaveBeenCalledTimes(2);
    });
    finishRender(rendered);
    await vi.waitFor(() => {
      expect(window.electronAPI.notificationSounds.playWav).toHaveBeenCalledOnce();
    });
    stopNotificationSoundPreview();
    expect(window.electronAPI.notificationSounds.stopWav).toHaveBeenCalledOnce();
    finishPlay();
    await playing;
  });
});
