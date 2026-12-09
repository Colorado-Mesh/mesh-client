/**
 * Source contracts for sender blocking on the monolithic runtimes. The blocked decision itself is
 * unit-tested in `lib/loraBlocklist.test.ts` and `lib/rrcBlocklist.test.ts`; these lock that each
 * runtime calls it before any store write, so a blocked sender leaves no trace.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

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
      'const storeId = meshcoreIdentityIdRef.current;',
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
    expect(blockedAt).toBeGreaterThan(-1);
    expect(blockedAt).toBeLessThan(cacheAt);
    expect(ingest).toContain('!senderBlocked &&');
    expect(RETICULUM_SOURCE).toContain(
      '!senderBlocked &&\n          lxmfBodyContainsRncpRequestEnable',
    );
    expect(RETICULUM_SOURCE).toContain('!senderBlocked &&\n          parseRncpReceiveDestShare');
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
