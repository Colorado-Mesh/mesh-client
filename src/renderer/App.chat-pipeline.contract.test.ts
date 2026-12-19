/**
 * Chat pipeline ownership: App still derives ChatMessage[] for roster/notifiers;
 * ChatSurface freezes parked protocol panels so memo can skip ChatPanel work.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const TEST_DIR = import.meta.dirname ?? __dirname;
const APP_SOURCE = readFileSync(join(TEST_DIR, 'App.tsx'), 'utf-8');
const CHAT_SURFACE_SOURCE = readFileSync(join(TEST_DIR, 'components/ChatSurface.tsx'), 'utf-8');
const USE_PROTOCOL_CHAT = readFileSync(join(TEST_DIR, 'hooks/useProtocolChatMessages.ts'), 'utf-8');

describe('App chat pipeline (source contract)', () => {
  it('freezes parked ChatSurface messages while inactive', () => {
    expect(CHAT_SURFACE_SOURCE).toContain('frozenMessagesRef');
    expect(CHAT_SURFACE_SOURCE).toContain('isActive ? messages : frozenMessagesRef.current');
  });

  it('derives per-protocol chat in App via useProtocolChatMessages only', () => {
    expect(APP_SOURCE).toMatch(/useProtocolChatMessages\(\s*'meshtastic'/);
    expect(APP_SOURCE).toMatch(/useProtocolChatMessages\(\s*'meshcore'/);
    expect(APP_SOURCE).toMatch(/useProtocolChatMessages\(\s*'reticulum'/);
    expect(APP_SOURCE).toMatch(/useProtocolChatMessages\(\s*'meshcom'/);
    const hookCalls = APP_SOURCE.match(/useProtocolChatMessages\s*\(/g) ?? [];
    expect(hookCalls.length).toBe(4);
    expect(USE_PROTOCOL_CHAT).toContain('Mount from App for chat UI maps');
  });

  it('uses scalar useMessageCount for unread badges instead of full chat lists', () => {
    expect(APP_SOURCE).toContain('useMessageCount(focusedIdentityId)');
    expect(APP_SOURCE).toContain('useMessageCount(meshtasticIdentityId)');
    expect(APP_SOURCE).toContain('useMessageCount(meshcoreIdentityId)');
    expect(APP_SOURCE).toContain('useMessageCount(reticulumIdentityId)');
    expect(APP_SOURCE).toContain('useMessageCount(meshcomIdentityId)');
  });

  it('wires ChatSurface with isActive for parked keep-alive protocols', () => {
    expect(APP_SOURCE).toContain('<ChatSurface');
    expect(APP_SOURCE).toContain('isActive={chatActive}');
  });

  it('does not seed history chips from per-protocol last-read keys', () => {
    expect(APP_SOURCE).not.toContain('channelIndicesFromLastRead');
    expect(APP_SOURCE).toContain('mergeIncompleteDumpChatChannels');
    expect(APP_SOURCE).toContain('liveChannels: []');
    expect(APP_SOURCE).toContain('meshcoreRuntime.channelDumpComplete');
    expect(APP_SOURCE).toContain('meshcoreRuntime.channelDumpSendReady');
  });
});
