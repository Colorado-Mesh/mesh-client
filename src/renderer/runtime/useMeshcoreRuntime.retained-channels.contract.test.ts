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
    const disconnectSlice = SOURCE.slice(idx, keepIdx + 380);
    expect(disconnectSlice).not.toMatch(/setChannels\(\[\]\)/);
    expect(disconnectSlice).toContain('Keep channel chips after disconnect');
    expect(disconnectSlice).toContain('setChannelDumpReady(false)');
    expect(disconnectSlice).toContain('setChannelDumpComplete(false)');
    expect(disconnectSlice).toContain('setChannelDumpSendReady(false)');
  });

  it('exports channelDumpComplete so Chat can tell a partial dump from a finished table', () => {
    expect(SOURCE).toContain('channelDumpComplete,');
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
    expect(dropWindow).toContain('setRestoredChatChannels([])');
  });

  it('restores last-radio Chat chips from storage on a cold start', () => {
    expect(SOURCE).toContain('applyRestoredMeshcoreChannelLayout');
    expect(SOURCE).toContain("loadLastChannelLayout('meshcore'");
    expect(SOURCE).toContain('setRestoredChatChannels(layout.channels)');
    expect(SOURCE).toContain('restoredChatChannels');
    expect(SOURCE).toContain('restoredChannelKeyByIndex');
  });

  it('persists configured MeshCore chips without writing channel secrets', () => {
    expect(SOURCE).toContain("saveLastChannelLayout('meshcore'");
    expect(SOURCE).toContain('meshcoreConfiguredChatChannels');
    expect(SOURCE).toContain('buildMeshcoreChannelKeyByIndex');
    expect(SOURCE).toContain('if (!channelDumpReady || !channelDumpComplete) return;');
    expect(SOURCE).toContain('mergeReportedMeshcoreChannelsIntoLastLayout');
    expect(SOURCE).toContain('if (!channelDumpReady || channelDumpComplete) return;');
  });

  it('does not mark a partial MeshCore dump complete after a single-slot edit', () => {
    const setIdx = SOURCE.indexOf('const setMeshcoreChannel = useCallback(');
    const deleteIdx = SOURCE.indexOf('const deleteMeshcoreChannel = useCallback(');
    expect(setIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(setIdx);
    const setBody = SOURCE.slice(setIdx, deleteIdx);
    const deleteEnd = SOURCE.indexOf('const meshcoreDeviceBackupBridge', deleteIdx);
    expect(deleteEnd).toBeGreaterThan(deleteIdx);
    const deleteBody = SOURCE.slice(deleteIdx, deleteEnd);
    expect(setBody).toContain('setChannelDumpReady(true)');
    expect(setBody).not.toContain('setChannelDumpComplete(true)');
    expect(setBody).toContain('applyConfirmedMeshcoreChannelSlotToLastLayout');
    expect(deleteBody).toContain('setChannelDumpReady(true)');
    expect(deleteBody).not.toContain('setChannelDumpComplete(true)');
    expect(deleteBody).toContain('applyConfirmedMeshcoreChannelSlotToLastLayout');
  });

  it('clears retained chips on mesh-profile history rebind while disconnected', () => {
    const handlerIdx = SOURCE.indexOf(
      'const onHistoryIdentity = (ev: Event) => {\n      const detail = (ev as CustomEvent<MeshProfileHistoryIdentityDetail>).detail;\n      if (!detail?.meshcore) return;',
    );
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerWindow = SOURCE.slice(handlerIdx, handlerIdx + 1600);
    expect(handlerWindow).toContain('setChannels([])');
    expect(handlerWindow).toContain('setChannelListNodeId(null)');
    expect(handlerWindow).toContain('setRestoredChatChannels([])');
    expect(handlerWindow).toContain('setChannelDumpReady(false)');
    expect(handlerWindow).toContain('setChannelDumpComplete(false)');
    expect(handlerWindow).toContain('applyRestoredMeshcoreChannelLayout(detail.meshcore)');
    expect(handlerWindow).toContain('setMeshcoreIdentityId(detail.meshcore)');
  });

  it('exposes channelListNodeId on the runtime return for Chat remap', () => {
    expect(SOURCE).toMatch(
      /channels:\s*latest_channelsRef\.current,\s*\/\*\* Owns `channels`[\s\S]*?channelListNodeId,/,
    );
  });
});
