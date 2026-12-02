import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveMeshcoreRoomNodeId } from '@/renderer/lib/meshcoreRoomNodeLookup';
import {
  navigateRoomMacro,
  navigateRoomMacroAndMaybeQueueText,
  peekPendingRoomMacroTextApply,
  queueRoomMacroTextApply,
  registerRoomMacroNavigator,
  resetRoomMacroNavigatorForTests,
  resetRoomMacroTextApplyForTests,
  resolveRoomMacroPlan,
  ROOM_MACRO_TEXT_APPLY_TTL_MS,
  type RoomMacroPlan,
  subscribeRoomMacroTextApply,
  takePendingRoomMacroTextApplyIfMatch,
} from '@/renderer/lib/roomMacros';
import {
  resetChatMacrosStoreForTests,
  useChatMacrosStore,
} from '@/renderer/stores/chatMacrosStore';
import { useNodeStore } from '@/renderer/stores/nodeStore';

describe('roomMacros registry', () => {
  beforeEach(() => {
    resetRoomMacroNavigatorForTests();
    resetRoomMacroTextApplyForTests();
    resetChatMacrosStoreForTests();
  });

  it('register → navigate returns true; unregister → false', () => {
    const seen: RoomMacroPlan[] = [];
    const unregister = registerRoomMacroNavigator((plan) => {
      seen.push(plan);
      return true;
    });
    const plan: RoomMacroPlan = {
      kind: 'rrc-room',
      protocol: 'reticulum',
      hubDestHash: 'aa',
      room: '#x',
    };
    expect(navigateRoomMacro(plan, 0)).toBe(true);
    expect(seen).toEqual([plan]);
    unregister();
    expect(navigateRoomMacro(plan, 1)).toBe(false);
  });
});

describe('roomMacro pending text apply', () => {
  const plan: RoomMacroPlan = {
    kind: 'rrc-room',
    protocol: 'reticulum',
    hubDestHash: 'aabb',
    room: '#weather',
  };

  beforeEach(() => {
    resetRoomMacroNavigatorForTests();
    resetRoomMacroTextApplyForTests();
    resetChatMacrosStoreForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('queue is a no-op when slot text is blank', () => {
    queueRoomMacroTextApply(0, plan);
    expect(peekPendingRoomMacroTextApply()).toBeNull();
  });

  it('queue / takeIfMatch / replace / notify listeners', () => {
    useChatMacrosStore.getState().setSlotText(0, 'Test');
    useChatMacrosStore.getState().setSlotText(1, 'Other');
    const listener = vi.fn();
    const unsub = subscribeRoomMacroTextApply(listener);

    queueRoomMacroTextApply(0, plan);
    expect(listener).toHaveBeenCalledTimes(1);
    const first = peekPendingRoomMacroTextApply();
    expect(first).toMatchObject({ slotIndex: 0, plan, text: 'Test' });
    expect(first?.jumpId).toEqual(expect.any(Number));
    expect(first?.expiresAt).toBeGreaterThan(Date.now());

    expect(
      takePendingRoomMacroTextApplyIfMatch((p) => p.kind === 'meshcore-room' && p.roomNodeId === 1),
    ).toBeNull();
    expect(peekPendingRoomMacroTextApply()?.slotIndex).toBe(0);

    const channelPlan: RoomMacroPlan = {
      kind: 'meshcore-channel',
      protocol: 'meshcore',
      identityId: 'mc1',
      channelIndex: 2,
    };
    queueRoomMacroTextApply(1, channelPlan);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(peekPendingRoomMacroTextApply()).toMatchObject({
      slotIndex: 1,
      plan: channelPlan,
      text: 'Other',
    });

    const taken = takePendingRoomMacroTextApplyIfMatch(
      (p) => p.kind === 'meshcore-channel' && p.channelIndex === 2,
    );
    expect(taken).toMatchObject({ slotIndex: 1, text: 'Other', plan: channelPlan });
    expect(peekPendingRoomMacroTextApply()).toBeNull();
    unsub();
  });

  it('captures text at queue time so later slot edits do not change the apply', () => {
    useChatMacrosStore.getState().setSlotText(0, 'Original');
    queueRoomMacroTextApply(0, plan);
    useChatMacrosStore.getState().setSlotText(0, 'Edited');
    const taken = takePendingRoomMacroTextApplyIfMatch((p) => p.kind === 'rrc-room');
    expect(taken?.text).toBe('Original');
  });

  it('clears pending text when a new room navigation starts', () => {
    useChatMacrosStore.getState().setSlotText(0, 'Stale');
    queueRoomMacroTextApply(0, plan);
    registerRoomMacroNavigator(() => true);
    expect(navigateRoomMacro(plan, 1)).toBe(true);
    expect(peekPendingRoomMacroTextApply()).toBeNull();
  });

  it('navigateRoomMacroAndMaybeQueueText queues only when navigate succeeds and text is set', () => {
    useChatMacrosStore.getState().setSlotText(3, 'Ping');
    registerRoomMacroNavigator(() => true);
    expect(navigateRoomMacroAndMaybeQueueText(plan, 3)).toBe(true);
    expect(peekPendingRoomMacroTextApply()).toMatchObject({ slotIndex: 3, text: 'Ping' });

    resetRoomMacroTextApplyForTests();
    resetRoomMacroNavigatorForTests();
    expect(navigateRoomMacroAndMaybeQueueText(plan, 3)).toBe(false);
    expect(peekPendingRoomMacroTextApply()).toBeNull();
  });

  it('successful blank-text navigate clears a prior pending apply', () => {
    useChatMacrosStore.getState().setSlotText(0, 'Stale');
    useChatMacrosStore.getState().setSlotText(1, '');
    registerRoomMacroNavigator(() => true);
    expect(navigateRoomMacroAndMaybeQueueText(plan, 0)).toBe(true);
    expect(peekPendingRoomMacroTextApply()?.slotIndex).toBe(0);

    const otherPlan: RoomMacroPlan = {
      kind: 'rrc-room',
      protocol: 'reticulum',
      hubDestHash: 'cccc',
      room: '#other',
    };
    expect(navigateRoomMacroAndMaybeQueueText(otherPlan, 1)).toBe(true);
    expect(peekPendingRoomMacroTextApply()).toBeNull();
  });

  it('peek and take discard pending applies older than the TTL', () => {
    vi.useFakeTimers();
    useChatMacrosStore.getState().setSlotText(0, 'Late');
    queueRoomMacroTextApply(0, plan);
    expect(peekPendingRoomMacroTextApply()?.slotIndex).toBe(0);
    vi.advanceTimersByTime(ROOM_MACRO_TEXT_APPLY_TTL_MS + 1);
    expect(peekPendingRoomMacroTextApply()).toBeNull();

    queueRoomMacroTextApply(0, plan);
    vi.advanceTimersByTime(ROOM_MACRO_TEXT_APPLY_TTL_MS + 1);
    expect(takePendingRoomMacroTextApplyIfMatch(() => true)).toBeNull();
  });
});

describe('resolveRoomMacroPlan', () => {
  it('returns meshcore plan when pubkey resolves', () => {
    const plan = resolveRoomMacroPlan(
      {
        kind: 'meshcore-room',
        identityId: 'mc1',
        roomPubKeyHex: 'ab'.repeat(32),
        label: 'Room',
      },
      {
        resolveMeshcoreRoomNodeId: (id, hex) =>
          id === 'mc1' && hex === 'ab'.repeat(32) ? 42 : undefined,
      },
    );
    expect(plan).toEqual({
      kind: 'meshcore-room',
      protocol: 'meshcore',
      identityId: 'mc1',
      roomNodeId: 42,
    });
  });

  it('returns null for unknown meshcore pubkey', () => {
    const plan = resolveRoomMacroPlan(
      {
        kind: 'meshcore-room',
        identityId: 'mc1',
        roomPubKeyHex: 'cd'.repeat(32),
        label: 'Gone',
      },
      { resolveMeshcoreRoomNodeId: () => undefined },
    );
    expect(plan).toBeNull();
  });

  it('resolves index-only chat channel targets when no live map is owned', () => {
    const plan = resolveRoomMacroPlan(
      {
        kind: 'meshcore-channel',
        identityId: 'mc1',
        channelIndex: 2,
        label: '#weather',
      },
      { resolveMeshcoreRoomNodeId: () => undefined },
    );
    expect(plan).toEqual({
      kind: 'meshcore-channel',
      protocol: 'meshcore',
      identityId: 'mc1',
      channelIndex: 2,
    });
  });

  it('returns null when a keyed channel target cannot resolve against a live map', () => {
    const plan = resolveRoomMacroPlan(
      {
        kind: 'meshcore-channel',
        identityId: 'mc1',
        channelIndex: 2,
        channelKey: 'missing-key',
        label: '#weather',
      },
      { resolveMeshcoreRoomNodeId: () => undefined },
    );
    expect(plan).toBeNull();
  });

  it('lowercases RRC hub hash', () => {
    const plan = resolveRoomMacroPlan(
      {
        kind: 'rrc-room',
        hubDestHash: 'AABBCC',
        room: '#weather',
        label: 'Wx',
      },
      { resolveMeshcoreRoomNodeId: () => undefined },
    );
    expect(plan).toEqual({
      kind: 'rrc-room',
      protocol: 'reticulum',
      hubDestHash: 'aabbcc',
      room: '#weather',
    });
  });

  it('maps MeshCom GRC ids straight to a MeshCom chat channel plan', () => {
    const plan = resolveRoomMacroPlan(
      {
        kind: 'meshcom-channel',
        identityId: 'cm1',
        grcId: 232,
        label: 'EU (232)',
      },
      { resolveMeshcoreRoomNodeId: () => undefined },
    );
    expect(plan).toEqual({
      kind: 'meshcom-channel',
      protocol: 'meshcom',
      identityId: 'cm1',
      channelIndex: 232,
    });
  });
});

describe('resolveMeshcoreRoomNodeId lookup', () => {
  beforeEach(() => {
    useNodeStore.setState({ nodes: {} });
  });

  it('matches publicKey bytes and publicKeyHex', () => {
    const hex = '11'.repeat(32);
    const bytes = Uint8Array.from({ length: 32 }, () => 0x11);
    useNodeStore.setState({
      nodes: {
        mc1: {
          7: {
            nodeId: 7,
            publicKey: bytes,
            longName: 'A',
          },
          8: {
            nodeId: 8,
            publicKeyHex: hex.toUpperCase(),
            longName: 'B',
          },
        },
      },
    });
    expect(resolveMeshcoreRoomNodeId('mc1', hex)).toBe(7);
    expect(resolveMeshcoreRoomNodeId('mc1', '22'.repeat(32))).toBeUndefined();
    useNodeStore.setState({
      nodes: {
        mc1: {
          8: {
            nodeId: 8,
            publicKeyHex: hex.toUpperCase(),
            longName: 'B',
          },
        },
      },
    });
    expect(resolveMeshcoreRoomNodeId('mc1', hex)).toBe(8);
  });
});
