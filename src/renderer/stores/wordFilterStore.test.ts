import { beforeEach, describe, expect, it } from 'vitest';

import type { ChatMessage } from '../lib/types';
import {
  buildWordFilterConversationKey,
  hydrateWordFilterPreferences,
  isHiddenByWordFilter,
  messageMatchesWordFilter,
  useWordFilterStore,
} from './wordFilterStore';

function msg(partial: Partial<ChatMessage> & Pick<ChatMessage, 'payload'>): ChatMessage {
  return {
    sender_id: 1,
    sender_name: 'A',
    channel: 0,
    timestamp: 1,
    ...partial,
  };
}

describe('wordFilterStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWordFilterStore.setState({
      enabled: false,
      words: [],
      disabledConversations: new Set(),
    });
  });

  it('matches case-insensitive substrings', () => {
    expect(messageMatchesWordFilter('Hello SPAM world', ['spam'])).toBe(true);
    expect(messageMatchesWordFilter('clean', ['spam'])).toBe(false);
  });

  it('hides matching channel messages when enabled', () => {
    useWordFilterStore.getState().setEnabled(true);
    useWordFilterStore.getState().setWordsText('spam,bad');
    expect(isHiddenByWordFilter(msg({ payload: 'this is SPAM' }), 'meshtastic')).toBe(true);
    expect(isHiddenByWordFilter(msg({ payload: 'hello' }), 'meshtastic')).toBe(false);
  });

  it('never filters MECP / MAYDAY / URGENT payloads', () => {
    useWordFilterStore.getState().setEnabled(true);
    useWordFilterStore.getState().setWordsText('urgent,mayday,mecp');
    expect(
      isHiddenByWordFilter(msg({ payload: 'MECP/0/M01 M07 P05 2pax 48.65,20.13' }), 'meshtastic'),
    ).toBe(false);
    expect(isHiddenByWordFilter(msg({ payload: 'MECP/1/M05' }), 'meshcore')).toBe(false);
  });

  it('builds a room conversation key and honors that exception', () => {
    expect(buildWordFilterConversationKey('meshcore', { kind: 'room', roomServerId: 42 })).toBe(
      'meshcore:room:42',
    );
    useWordFilterStore.getState().setEnabled(true);
    useWordFilterStore.getState().setWordsText('spam');
    useWordFilterStore.getState().setConversationDisabled('meshcore:room:7', true);
    const spam = msg({ payload: 'spam' });
    expect(isHiddenByWordFilter(spam, 'meshcore', 'meshcore:room:7')).toBe(false);
    expect(isHiddenByWordFilter(spam, 'meshcore', 'meshcore:room:8')).toBe(true);
  });

  it('respects per-conversation disable and hydrates', () => {
    useWordFilterStore.getState().setEnabled(true);
    useWordFilterStore.getState().setWordsText('spam');
    useWordFilterStore.getState().setConversationDisabled('meshtastic:ch:0', true);
    expect(isHiddenByWordFilter(msg({ payload: 'spam' }), 'meshtastic', 'meshtastic:ch:0')).toBe(
      false,
    );
    // MeshCore channel 0 is a different exception key.
    expect(isHiddenByWordFilter(msg({ payload: 'spam' }), 'meshcore', 'meshcore:ch:0')).toBe(true);
    hydrateWordFilterPreferences();
    expect(useWordFilterStore.getState().enabled).toBe(true);
    expect(useWordFilterStore.getState().words).toContain('spam');
    expect(useWordFilterStore.getState().disabledConversations.has('meshtastic:ch:0')).toBe(true);
  });
});
