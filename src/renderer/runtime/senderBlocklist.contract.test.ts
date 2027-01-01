/**
 * Source contracts for sender blocking on the monolithic runtimes. The blocked decision itself is
 * unit-tested in `lib/loraBlocklist.test.ts` and `lib/rrcBlocklist.test.ts`; these lock that each
 * runtime calls it before any store write, so a blocked sender leaves no trace.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReticulumSidecarEvent } from '@/shared/reticulum-types';
import { LXMF_AUDIO_MODE_OPUS_OGG } from '@/shared/reticulum-voice-memo-types';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';
import { useBlockStore } from '../stores/blockStore';
import { useReticulumRuntime } from './useReticulumRuntime';

const MESHCORE_SOURCE = loadRuntimeSource('useMeshcoreRuntime.ts');
const RETICULUM_SOURCE = loadRuntimeSource('useReticulumRuntime.ts');
const RRC_PANEL_SOURCE = readFileSync(
  join(import.meta.dirname, '../components/RrcPanel.tsx'),
  'utf-8',
);

function indexOrFail(source: string, needle: string, from = 0): number {
  const at = source.indexOf(needle, from);
  expect(at, `missing: ${needle}`).toBeGreaterThanOrEqual(0);
  return at;
}

describe('useMeshcoreRuntime MQTT channel chat blocking', () => {
  it('drops a blocked sender (id, pubkey, or name) before any contact or message write', () => {
    // Scope to the MQTT handler so an unrelated `storeId` assignment elsewhere cannot match.
    const handler = indexOrFail(MESHCORE_SOURCE, 'window.electronAPI.mqtt.onMeshcoreChat(');
    const blockCheck = indexOrFail(
      MESHCORE_SOURCE,
      'if (isMeshcoreChannelSenderBlocked({ senderId: resolvedId, displayName })) return;',
      handler,
    );
    const storeWrite = indexOrFail(
      MESHCORE_SOURCE,
      'const storeId = resolveMeshcoreStoreIdentityId();',
      handler,
    );
    expect(blockCheck).toBeLessThan(storeWrite);
  });
});

describe('useReticulumRuntime sender blocking', () => {
  it('drops a blocked RRC line before it is merged, stored, counted, or notified', () => {
    const rrcHandler = indexOrFail(RETICULUM_SOURCE, "'rrc.message': (evt) => {");
    // Search from the handler so an unrelated call elsewhere cannot satisfy the contract.
    const blockCheck = indexOrFail(RETICULUM_SOURCE, 'isBlockedRrcInbound({', rrcHandler);
    expect(blockCheck).toBeGreaterThan(rrcHandler);
    // Before room routing too: a blocked sender's notice must not drive who/topic/moderation state.
    const routing = indexOrFail(
      RETICULUM_SOURCE,
      'const routedRoom = applyRrcInboundRoomRouting({',
      rrcHandler,
    );
    expect(blockCheck).toBeLessThan(routing);
    const merge = indexOrFail(RETICULUM_SOURCE, 'mergeRrcOpportunisticSender({', rrcHandler);
    const deliver = indexOrFail(RETICULUM_SOURCE, 'deliverRrcInboundMessage({', rrcHandler);
    expect(blockCheck).toBeLessThan(merge);
    expect(blockCheck).toBeLessThan(deliver);
  });

  it('skips the RNCP enable prompt and receive-dest share for a blocked LXMF peer', () => {
    expect(RETICULUM_SOURCE).toContain(
      'const senderBlocked = isReticulumLxmfSenderBlocked(p.sender_hash);',
    );
    const ingest = extractUseCallbackBody(RETICULUM_SOURCE, 'ingestLxmfPayload');
    const blockedAt = ingest.indexOf(
      'const senderBlocked = isReticulumLxmfSenderBlocked(p.sender_hash);',
    );
    const cacheAt = ingest.indexOf('await cacheReticulumInboundAttachments');
    const audioAt = ingest.indexOf('await cacheReticulumInboundAudio');
    const recheckAt = ingest.indexOf(
      'const senderBlockedNow = isReticulumLxmfSenderBlocked(p.sender_hash);',
    );
    expect(blockedAt).toBeGreaterThan(-1);
    expect(blockedAt).toBeLessThan(cacheAt);
    expect(audioAt).toBeGreaterThan(cacheAt);
    expect(recheckAt).toBeGreaterThan(audioAt);
    expect(RETICULUM_SOURCE).toContain(
      '!senderBlockedNow &&\n          lxmfBodyContainsRncpRequestEnable',
    );
    expect(RETICULUM_SOURCE).toContain('!senderBlockedNow &&\n          parseRncpReceiveDestShare');
  });
});

describe('RrcPanel blocked RRC senders', () => {
  it('feeds the chat view the blocked-filtered transcript, so lines reappear on unblock', () => {
    expect(RRC_PANEL_SOURCE).toContain(
      'filterBlockedRrcMessages(storedActiveMessages, localIdentityHash, reticulumBlockedHashes)',
    );
    expect(RRC_PANEL_SOURCE).toContain('messages={activeMessages}');
  });

  it('hides open-DM rows of blocked identities in the room list', () => {
    expect(RRC_PANEL_SOURCE).toContain('const peer = parseRrcDmRoomKey(r.name);');
    expect(RRC_PANEL_SOURCE).toContain('return !(peer && reticulumBlockedHashes?.has(peer));');
  });
});

const BLOCKED_SENDER = 'ab'.repeat(16);

describe('blocked LXMF attachments are not saved', () => {
  let eventHandler: ((evt: ReticulumSidecarEvent) => void) | null = null;

  beforeEach(() => {
    eventHandler = null;
    useBlockStore.setState({
      byProtocol: {
        reticulum: {
          identityId: 'offline-reticulum',
          hashes: new Set([BLOCKED_SENDER]),
          entries: [],
          loaded: true,
        },
      },
    });
    vi.mocked(window.electronAPI.chat.saveReticulumAttachment).mockClear();
    vi.mocked(window.electronAPI.reticulum.onEvent).mockImplementation((cb) => {
      eventHandler = cb;
      return () => {
        if (eventHandler === cb) eventHandler = null;
      };
    });
    vi.mocked(window.electronAPI.reticulum.start).mockResolvedValue({
      running: true,
      port: 19437,
      pid: 1,
    });
    vi.mocked(window.electronAPI.reticulum.getStatus).mockResolvedValue({
      running: true,
      port: 19437,
      pid: 1,
      healthy: true,
    });
  });

  afterEach(() => {
    useBlockStore.setState({ byProtocol: {} });
    vi.mocked(window.electronAPI.reticulum.onEvent).mockReset();
    vi.mocked(window.electronAPI.reticulum.onEvent).mockReturnValue(() => {});
  });

  async function deliver(payload: Record<string, unknown>, blocked = true): Promise<() => void> {
    const { result, unmount } = renderHook(() => useReticulumRuntime());
    await act(async () => {
      await result.current.connect();
    });
    useBlockStore.setState({
      byProtocol: blocked
        ? {
            reticulum: {
              identityId: 'offline-reticulum',
              hashes: new Set([BLOCKED_SENDER]),
              entries: [],
              loaded: true,
            },
          }
        : {},
    });
    expect(eventHandler).toBeTruthy();
    await act(async () => {
      eventHandler?.({ type: 'lxmf_message', payload });
      await Promise.resolve();
      await Promise.resolve();
    });
    return unmount;
  }

  it('saves an unblocked image so the blocked cases are on the live path', async () => {
    const unmount = await deliver(
      {
        sender_hash: BLOCKED_SENDER,
        text: 'pic',
        direction: 'inbound',
        timestamp: 1_000,
        attachment: { file_name: 'a.png', mime_type: 'image/png', data_base64: 'aaaa' },
      },
      false,
    );
    await waitFor(() => {
      expect(window.electronAPI.chat.saveReticulumAttachment).toHaveBeenCalled();
    });
    unmount();
  });

  it('does not save a blocked image attachment', async () => {
    const unmount = await deliver({
      sender_hash: BLOCKED_SENDER,
      text: 'pic',
      direction: 'inbound',
      timestamp: 1_000,
      attachment: { file_name: 'a.png', mime_type: 'image/png', data_base64: 'aaaa' },
    });
    expect(window.electronAPI.chat.saveReticulumAttachment).not.toHaveBeenCalled();
    unmount();
  });

  it('does not save a blocked audio attachment', async () => {
    const unmount = await deliver({
      sender_hash: BLOCKED_SENDER,
      text: 'voice',
      direction: 'inbound',
      timestamp: 1_000,
      audio: { mode: LXMF_AUDIO_MODE_OPUS_OGG, data_base64: 'bbbb' },
    });
    expect(window.electronAPI.chat.saveReticulumAttachment).not.toHaveBeenCalled();
    unmount();
  });
});
