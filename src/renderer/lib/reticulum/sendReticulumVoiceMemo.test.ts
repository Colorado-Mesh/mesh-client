// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';

vi.mock('@/renderer/lib/i18n', () => ({
  default: { t: (key: string) => key },
}));

const tryGetReticulumSession = vi.hoisted(() => vi.fn());
const resolveReticulumOutboundVia = vi.hoisted(() => vi.fn(() => 'local'));
vi.mock('@/renderer/lib/sessions/reticulumSession', () => ({
  tryGetReticulumSession,
  resolveReticulumOutboundVia,
}));

const resolveReticulumChatDestHashDetailed = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/lib/reticulum/sendReticulumChatMessage', () => ({
  resolveReticulumChatDestHashDetailed,
}));

const stopReticulumVoiceMemoRecorder = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/lib/reticulum/reticulumVoiceMemo', () => ({
  stopReticulumVoiceMemoRecorder,
}));

const cacheReticulumVoiceMemoOgg = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/lib/reticulum/reticulumAudioAttachmentCache', () => ({
  cacheReticulumVoiceMemoOgg,
}));

const extractLxmfPayloadFromSendResponse = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/lib/reticulum/lxmfSendResponse', () => ({
  extractLxmfPayloadFromSendResponse,
}));

const shouldDeletePriorReticulumOutboundHash = vi.hoisted(() => vi.fn(() => false));
vi.mock('@/renderer/lib/reticulum/reticulumOutboundRetry', () => ({
  shouldDeletePriorReticulumOutboundHash,
}));

vi.mock('@/renderer/lib/reticulum/destHash', () => ({
  reticulumHashToNodeId: () => 0x1234,
}));

const ingestReticulumLxmfPayloadWithSideEffects = vi.hoisted(() => vi.fn());
const persistReticulumOutboundRecord = vi.hoisted(() => vi.fn());
const resolveReticulumOutboundSenderHash = vi.hoisted(() => vi.fn(() => 'aa'.repeat(16)));
vi.mock('@/renderer/lib/ingest/reticulumIngest', () => ({
  ingestReticulumLxmfPayloadWithSideEffects,
  persistReticulumOutboundRecord,
  resolveReticulumOutboundSenderHash,
}));

const flushPendingReticulumOutboundDeliveryStatus = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/lib/reticulum/applyReticulumOutboundDeliveryStatus', () => ({
  flushPendingReticulumOutboundDeliveryStatus,
}));

import { addMessage, useMessageStore } from '@/renderer/stores/messageStore';
import { useReticulumVoiceMemoStore } from '@/renderer/stores/reticulumVoiceMemoStore';
import { LXMF_AUDIO_MODE_OPUS_OGG } from '@/shared/reticulum-voice-memo-types';

import { sendReticulumVoiceMemo } from './sendReticulumVoiceMemo';

const IDENTITY = 'id-voice';
const DEST = 'bb'.repeat(16);
const HASH = 'cd'.repeat(32);

const voiceMemoStop = vi.fn();
const proxyPost = vi.fn();

function opts(overrides: Partial<Parameters<typeof sendReticulumVoiceMemo>[0]> = {}) {
  return {
    identityId: IDENTITY,
    destination: 0x42,
    onOversize: vi.fn(),
    onNoPropagationNode: vi.fn(),
    onTooLargeForPropagation: vi.fn(),
    onMissingLxmfDelivery: vi.fn(),
    ...overrides,
  };
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    selfNodeId: 0x99,
    getFullNodeLabel: () => 'Me',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useMessageStore.setState({ messages: {} });
  useReticulumVoiceMemoStore.getState().reset();
  tryGetReticulumSession.mockReturnValue(session());
  resolveReticulumChatDestHashDetailed.mockReturnValue({ status: 'ok', hash: DEST });
  stopReticulumVoiceMemoRecorder.mockResolvedValue('memo-session');
  cacheReticulumVoiceMemoOgg.mockResolvedValue('/cache/voice.ogg');
  voiceMemoStop.mockResolvedValue({
    ok: true,
    ogg_base64: 'T2dnUw==',
    duration_ms: 150,
    size_bytes: 4,
  });
  proxyPost.mockResolvedValue({ ok: true, message: { message_hash: HASH } });
  extractLxmfPayloadFromSendResponse.mockReturnValue({
    message_hash: HASH,
    sender_hash: 'aa'.repeat(16),
    text: '[voice:150]',
    timestamp: 1,
    direction: 'outbound',
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      reticulum: {
        voiceMemo: { stop: (...args: unknown[]) => voiceMemoStop(...args) },
        proxyPost: (...args: unknown[]) => proxyPost(...args),
      },
    },
  });
});

describe('sendReticulumVoiceMemo validation', () => {
  it('fails cleanly when the runtime, destination, or self node id is unavailable', () => {
    const warn = mockConsoleWarn();
    try {
      const missingSession = opts();
      tryGetReticulumSession.mockReturnValueOnce(null);
      expect(sendReticulumVoiceMemo(missingSession)).toBe(false);
      expect(useReticulumVoiceMemoStore.getState().phase).toBe('idle');

      const missingLxmf = opts();
      resolveReticulumChatDestHashDetailed.mockReturnValueOnce({ status: 'missing_lxmf' });
      expect(sendReticulumVoiceMemo(missingLxmf)).toBe(false);
      expect(missingLxmf.onMissingLxmfDelivery).toHaveBeenCalled();

      resolveReticulumChatDestHashDetailed.mockReturnValueOnce({ status: 'missing' });
      expect(sendReticulumVoiceMemo(opts())).toBe(false);

      tryGetReticulumSession.mockReturnValueOnce(session({ selfNodeId: undefined }));
      expect(sendReticulumVoiceMemo(opts())).toBe(false);
    } finally {
      warn.restore();
    }
  });

  it('rejects oversize Ogg files and reports the callback', async () => {
    const warn = mockConsoleWarn();
    const callbacks = opts();
    try {
      useReticulumVoiceMemoStore.getState().applyStopResult({
        oggBase64: 'A'.repeat(Math.ceil(((1024 * 1024) / 3) * 4)),
        durationMs: 10,
        sizeBytes: 1,
      });
      expect(sendReticulumVoiceMemo(callbacks)).toBe(true);
      await vi.waitFor(() => {
        expect(callbacks.onOversize).toHaveBeenCalled();
      });
      expect(proxyPost).not.toHaveBeenCalled();
      expect(useReticulumVoiceMemoStore.getState().phase).toBe('idle');
    } finally {
      warn.restore();
    }
  });
});

describe('sendReticulumVoiceMemo send flow', () => {
  it('uses an already-encoded memo and rejects missing push/attachment prerequisites', async () => {
    const warn = mockConsoleWarn();
    try {
      cacheReticulumVoiceMemoOgg.mockResolvedValueOnce(null);
      useReticulumVoiceMemoStore.getState().applyStopResult({
        oggBase64: 'T2dnUw==',
        durationMs: 150,
        sizeBytes: 4,
      });
      expect(sendReticulumVoiceMemo(opts())).toBe(true);
      await vi.waitFor(() => {
        expect(useReticulumVoiceMemoStore.getState().lastError).toBe('cache_failed');
      });
      expect(proxyPost).not.toHaveBeenCalled();
    } finally {
      warn.restore();
    }
  });

  it('stops recording, sends the memo, and persists the final hash', async () => {
    const callbacks = opts();
    expect(sendReticulumVoiceMemo(callbacks)).toBe(true);
    expect(stopReticulumVoiceMemoRecorder).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(proxyPost).toHaveBeenCalled();
    });
    expect(voiceMemoStop).toHaveBeenCalledWith({ session_id: 'memo-session' });
    expect(proxyPost).toHaveBeenCalledWith('/api/v1/lxmf/send', {
      destination_hash: DEST,
      text: '[voice:150]',
      audio: { mode: LXMF_AUDIO_MODE_OPUS_OGG, data_base64: 'T2dnUw==' },
    });
    await vi.waitFor(() => {
      expect(ingestReticulumLxmfPayloadWithSideEffects).toHaveBeenCalled();
    });
    expect(ingestReticulumLxmfPayloadWithSideEffects).toHaveBeenCalledWith(
      IDENTITY,
      expect.objectContaining({ message_hash: HASH }),
      expect.objectContaining({ attachmentPath: '/cache/voice.ogg', attachmentKind: 'audio' }),
    );
    expect(persistReticulumOutboundRecord).toHaveBeenCalled();
    expect(flushPendingReticulumOutboundDeliveryStatus).toHaveBeenCalledWith(IDENTITY, HASH);
    expect(callbacks.onOversize).not.toHaveBeenCalled();
  });

  it('reports stop failure and thrown stop errors without sending', async () => {
    const warn = mockConsoleWarn();
    try {
      voiceMemoStop.mockResolvedValueOnce({ ok: false, error: 'mic_busy' });
      expect(sendReticulumVoiceMemo(opts())).toBe(true);
      await vi.waitFor(() => {
        expect(useReticulumVoiceMemoStore.getState().lastError).toBe('mic_busy');
      });

      voiceMemoStop.mockRejectedValueOnce(new Error('boom'));
      expect(sendReticulumVoiceMemo(opts())).toBe(true);
      await vi.waitFor(() => {
        expect(useReticulumVoiceMemoStore.getState().lastError).toBe('stop_failed');
      });
      expect(proxyPost).not.toHaveBeenCalled();

      stopReticulumVoiceMemoRecorder.mockResolvedValueOnce(null);
      useReticulumVoiceMemoStore.getState().reset();
      useReticulumVoiceMemoStore.getState().setSending();
      expect(sendReticulumVoiceMemo(opts())).toBe(true);
      await vi.waitFor(() => {
        expect(useReticulumVoiceMemoStore.getState().phase).toBe('idle');
      });
    } finally {
      warn.restore();
    }
  });

  it('maps sidecar failures, missing hashes, and thrown send errors', async () => {
    const warn = mockConsoleWarn();
    try {
      useReticulumVoiceMemoStore.getState().applyStopResult({
        oggBase64: 'T2dnUw==',
        durationMs: 150,
        sizeBytes: 4,
      });

      const noPropagation = opts();
      proxyPost.mockResolvedValueOnce({ ok: false, error: 'no_propagation_node' });
      expect(sendReticulumVoiceMemo(noPropagation)).toBe(true);
      await vi.waitFor(() => {
        expect(noPropagation.onNoPropagationNode).toHaveBeenCalled();
      });
      expect(useReticulumVoiceMemoStore.getState().phase).toBe('idle');

      useReticulumVoiceMemoStore.getState().applyStopResult({
        oggBase64: 'T2dnUw==',
        durationMs: 150,
        sizeBytes: 4,
      });
      const tooLarge = opts();
      proxyPost.mockResolvedValueOnce({ ok: false, error: 'message_too_large_for_propagation' });
      expect(sendReticulumVoiceMemo(tooLarge)).toBe(true);
      await vi.waitFor(() => {
        expect(tooLarge.onTooLargeForPropagation).toHaveBeenCalled();
      });

      useReticulumVoiceMemoStore.getState().applyStopResult({
        oggBase64: 'T2dnUw==',
        durationMs: 150,
        sizeBytes: 4,
      });
      proxyPost.mockResolvedValueOnce({ ok: false, error: 'other_failure' });
      expect(sendReticulumVoiceMemo(opts())).toBe(true);
      await vi.waitFor(() => {
        expect(useReticulumVoiceMemoStore.getState().phase).toBe('idle');
      });

      useReticulumVoiceMemoStore.getState().applyStopResult({
        oggBase64: 'T2dnUw==',
        durationMs: 150,
        sizeBytes: 4,
      });
      extractLxmfPayloadFromSendResponse.mockReturnValueOnce({ message_hash: '' });
      proxyPost.mockResolvedValueOnce({ ok: true });
      expect(sendReticulumVoiceMemo(opts())).toBe(true);
      await vi.waitFor(() => {
        expect(proxyPost).toHaveBeenCalled();
      });
      await vi.waitFor(() => {
        expect(useReticulumVoiceMemoStore.getState().phase).toBe('idle');
      });

      useReticulumVoiceMemoStore.getState().applyStopResult({
        oggBase64: 'T2dnUw==',
        durationMs: 150,
        sizeBytes: 4,
      });
      const thrownNoPropagation = opts();
      proxyPost.mockRejectedValueOnce(
        new Error('no_propagation_node: message_too_large_for_propagation'),
      );
      expect(sendReticulumVoiceMemo(thrownNoPropagation)).toBe(true);
      await vi.waitFor(() => {
        expect(thrownNoPropagation.onNoPropagationNode).toHaveBeenCalled();
        expect(thrownNoPropagation.onTooLargeForPropagation).toHaveBeenCalled();
      });
      expect(useReticulumVoiceMemoStore.getState().phase).toBe('idle');
    } finally {
      warn.restore();
    }
  });

  it('keeps the sending status after a flushed row unless it is already terminal', async () => {
    useReticulumVoiceMemoStore.getState().applyStopResult({
      oggBase64: 'T2dnUw==',
      durationMs: 150,
      sizeBytes: 4,
    });
    extractLxmfPayloadFromSendResponse.mockReturnValueOnce({
      message_hash: HASH,
      sender_hash: 'aa'.repeat(16),
      text: '[voice:150]',
      timestamp: 1,
      direction: 'outbound',
    });
    proxyPost.mockImplementationOnce(() => {
      addMessage(IDENTITY, {
        id: HASH,
        from: 1,
        senderName: 'Me',
        to: 2,
        payload: '[voice:150]',
        channelIndex: 0,
        timestamp: 1,
        status: 'sending',
        receivedVia: 'rf',
      });
      return Promise.resolve({ ok: true, message: { message_hash: HASH } });
    });
    expect(sendReticulumVoiceMemo(opts())).toBe(true);
    await vi.waitFor(() => {
      expect(flushPendingReticulumOutboundDeliveryStatus).toHaveBeenCalledWith(IDENTITY, HASH);
    });
  });
});
