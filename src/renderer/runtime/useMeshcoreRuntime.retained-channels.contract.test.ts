// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshcoreRuntime.ts');

describe('useMeshcoreRuntime retained channel chips across disconnect', () => {
  it('does not clear channel chips in finalizeDriverDisconnect', () => {
    const idx = SOURCE.indexOf('const finalizeDriverDisconnect = useCallback(');
    expect(idx).toBeGreaterThan(-1);
    const keepIdx = SOURCE.indexOf('Keep channel chips after disconnect', idx);
    expect(keepIdx).toBeGreaterThan(idx);
    const disconnectSlice = SOURCE.slice(idx, keepIdx + 200);
    expect(disconnectSlice).not.toMatch(/setChannels\(\[\]\)/);
    expect(disconnectSlice).toContain('Keep channel chips after disconnect');
  });

  it('drops retained chips for a different radio before identity rebind', () => {
    expect(SOURCE).toContain('shouldReplaceRetainedChannelList');
    const marker = 'shouldReplaceRetainedChannelList(channelListNodeIdRef.current, myNodeId)';
    const idx = SOURCE.indexOf(marker);
    expect(idx).toBeGreaterThan(-1);
    const identityIdx = SOURCE.indexOf('setMeshcoreIdentityId(identityId)', idx);
    expect(identityIdx).toBeGreaterThan(idx);
    const dropWindow = SOURCE.slice(idx, identityIdx);
    expect(dropWindow).toContain('setChannels([])');
    expect(dropWindow).toContain('setChannelListNodeId(null)');
  });

  it('clears retained chips on mesh-profile history rebind while disconnected', () => {
    const handlerIdx = SOURCE.indexOf(
      'const onHistoryIdentity = (ev: Event) => {\n      const detail = (ev as CustomEvent<MeshProfileHistoryIdentityDetail>).detail;\n      if (!detail?.meshcore) return;',
    );
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerWindow = SOURCE.slice(handlerIdx, handlerIdx + 900);
    expect(handlerWindow).toContain('setChannels([])');
    expect(handlerWindow).toContain('setChannelListNodeId(null)');
    expect(handlerWindow).toContain('setMeshcoreIdentityId(detail.meshcore)');
  });

  it('exposes channelListNodeId on the runtime return for Chat remap', () => {
    expect(SOURCE).toMatch(
      /channels:\s*latest_channelsRef\.current,\s*\/\*\* Owns `channels`[\s\S]*?channelListNodeId,/,
    );
  });
});
