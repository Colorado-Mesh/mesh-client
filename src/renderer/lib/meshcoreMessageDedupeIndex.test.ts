import { describe, expect, it } from 'vitest';

import { meshcoreMessageDedupeKey } from '../hooks/meshcore/meshcoreHookPreamble';
import {
  clearMeshcoreDedupeIndex,
  indexMeshcoreMessageForDedupe,
  lookupMeshcoreMessageIdByDedupeKey,
  lookupMeshcoreMessageIdByMqttTime,
  meshcoreDedupeIndexSize,
  rebuildMeshcoreDedupeIndex,
  rememberMeshcoreMqttTime,
  removeMeshcoreDedupeIndexByMessageIds,
} from './meshcoreMessageDedupeIndex';
import type { ChatMessage } from './types';

const IDENTITY = 'meshcore:test' as const;

function sampleMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    sender_id: 1,
    sender_name: 'A',
    payload: 'hello',
    timestamp: 1_700_000_000_000,
    channel: 0,
    ...overrides,
  };
}

describe('meshcoreMessageDedupeIndex', () => {
  it('lookup is O(1) after indexMeshcoreMessageForDedupe', () => {
    clearMeshcoreDedupeIndex(IDENTITY);
    const msg = sampleMsg();
    const id = 'ch:0:1700000000';
    indexMeshcoreMessageForDedupe(IDENTITY, msg, id);
    expect(lookupMeshcoreMessageIdByDedupeKey(IDENTITY, meshcoreMessageDedupeKey(msg))).toBe(id);
    expect(meshcoreDedupeIndexSize(IDENTITY)).toBe(1);
  });

  it('forgets the MQTT time of a message with its identity', () => {
    rememberMeshcoreMqttTime(IDENTITY, 0, 347, 'id-a');
    expect(lookupMeshcoreMessageIdByMqttTime(IDENTITY, 0, '347')).toBe('id-a');
    expect(lookupMeshcoreMessageIdByMqttTime(IDENTITY, 1, '347')).toBeUndefined();
    clearMeshcoreDedupeIndex(IDENTITY);
    expect(lookupMeshcoreMessageIdByMqttTime(IDENTITY, 0, '347')).toBeUndefined();
  });

  it('rebuildMeshcoreDedupeIndex replaces bucket for identity', () => {
    clearMeshcoreDedupeIndex(IDENTITY);
    const a = sampleMsg({ payload: 'a' });
    const b = sampleMsg({ payload: 'b', timestamp: 1_700_000_001_000 });
    rebuildMeshcoreDedupeIndex(IDENTITY, [
      { id: 'id-a', message: a },
      { id: 'id-b', message: b },
    ]);
    expect(meshcoreDedupeIndexSize(IDENTITY)).toBe(2);
    expect(lookupMeshcoreMessageIdByDedupeKey(IDENTITY, meshcoreMessageDedupeKey(b))).toBe('id-b');
  });

  it('removeMeshcoreDedupeIndexByMessageIds evicts stale ids when live window trims', () => {
    clearMeshcoreDedupeIndex(IDENTITY);
    const a = sampleMsg({ payload: 'old', timestamp: 1_700_000_000_000 });
    const b = sampleMsg({ payload: 'new', timestamp: 1_700_000_001_000 });
    indexMeshcoreMessageForDedupe(IDENTITY, a, 'id-old');
    indexMeshcoreMessageForDedupe(IDENTITY, b, 'id-new');
    removeMeshcoreDedupeIndexByMessageIds(IDENTITY, ['id-old']);
    expect(meshcoreDedupeIndexSize(IDENTITY)).toBe(1);
    expect(
      lookupMeshcoreMessageIdByDedupeKey(IDENTITY, meshcoreMessageDedupeKey(a)),
    ).toBeUndefined();
    expect(lookupMeshcoreMessageIdByDedupeKey(IDENTITY, meshcoreMessageDedupeKey(b))).toBe(
      'id-new',
    );
  });
});
