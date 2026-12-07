import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useBlockStore } from '../../stores/blockStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { getDevice, useDeviceStore } from '../../stores/deviceStore';
import { addIdentity, useIdentityStore } from '../../stores/identityStore';
import { useMessageStore } from '../../stores/messageStore';
import { useNodeStore } from '../../stores/nodeStore';
import {
  prearmMeshcoreBleMacSuppressionFromStorage,
  resetConnectedMeshcoreBleMacForTests,
  setConnectedMeshcoreBleMac,
} from '../connectedMeshcoreBleMac';
import { LORA_BLOCKLIST_SCOPE_ID, meshcoreChannelNameBlockKey } from '../loraBlocklist';
import {
  clearMeshtasticConfigIngressGuardsForTests,
  setMeshtasticRemoteConfigTarget,
} from '../meshtastic/meshtasticConfigIngressGuard';
import { meshcomProtocol } from '../protocols/MeshComProtocol';
import { meshcoreProtocol } from '../protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../protocols/MeshtasticProtocol';
import type { DomainEvent } from '../protocols/Protocol';
import { attachTypedPacketListener } from './attachTypedPacketListener';
import { packetRouter } from './PacketRouter';

const ID = 'packet-router-test';
const ID_MT = 'packet-router-meshtastic';
const ID_MC = 'packet-router-meshcom';

describe('PacketRouter', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.db.updateMessagePacketId).mockClear();
  });

  afterEach(() => {
    useMessageStore.setState({ messages: {} });
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    useConnectionStore.setState({ connections: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useDeviceStore.setState({ devices: {} });
    clearMeshtasticConfigIngressGuardsForTests();
    resetConnectedMeshcoreBleMacForTests();
  });

  const cases: { event: DomainEvent; assert: () => void }[] = [
    {
      event: {
        type: 'text_message',
        payload: {
          id: '42',
          from: 1,
          to: 2,
          payload: 'hello',
          channelIndex: 0,
          timestamp: 5000,
        },
      },
      assert: () => {
        expect(useMessageStore.getState().messages[ID]['42'].payload).toBe('hello');
        expect(useMessageStore.getState().messages[ID]['42'].senderName).toBe('!00000001');
      },
    },
    {
      event: {
        type: 'node_info',
        payload: { nodeId: 9, longName: 'Alpha', shortName: 'AL' },
      },
      assert: () => {
        expect(useNodeStore.getState().nodes[ID][9].longName).toBe('Alpha');
      },
    },
    {
      event: {
        type: 'queue_status',
        payload: { free: 3, maxlen: 16 },
      },
      assert: () => {
        expect(useConnectionStore.getState().connections[ID].queueFree).toBe(3);
        expect(useConnectionStore.getState().connections[ID].queueMax).toBe(16);
      },
    },
    {
      event: {
        type: 'device_status',
        payload: { status: 'configured' },
      },
      assert: () => {
        expect(useConnectionStore.getState().connections[ID].status).toBe('configured');
      },
    },
  ];

  it.each(cases)('dispatches $event.type into identity stores', ({ event, assert }) => {
    packetRouter.dispatch(event, ID);
    assert();
  });

  it('upserts text_message by id (dedupe optimistic echo)', () => {
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '99',
          from: 1,
          to: 0xffffffff,
          payload: 'first',
          channelIndex: 0,
          timestamp: 1,
        },
      },
      ID,
    );
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '99',
          from: 1,
          to: 0xffffffff,
          payload: 'first',
          channelIndex: 0,
          timestamp: 1,
          rxSnr: 8,
        },
      },
      ID,
    );
    expect(useMessageStore.getState().messages[ID]['99'].rxSnr).toBe(8);
    expect(Object.keys(useMessageStore.getState().messages[ID])).toHaveLength(1);
  });

  it('upgrades receivedVia to both when RF follows MQTT on the same id', () => {
    useMessageStore.setState({
      messages: {
        [ID]: {
          msg1: {
            id: 'msg1',
            from: 1,
            to: 0xffffffff,
            payload: 'hello',
            channelIndex: 0,
            timestamp: 1000,
            receivedVia: 'mqtt',
          },
        },
      },
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: 'msg1',
          from: 1,
          to: 0xffffffff,
          payload: 'hello',
          channelIndex: 0,
          timestamp: 1000,
          rxSnr: 10,
        },
      },
      ID,
    );
    expect(useMessageStore.getState().messages[ID].msg1.receivedVia).toBe('both');
    expect(useMessageStore.getState().messages[ID].msg1.rxSnr).toBe(10);
  });

  it('preserves receivedVia both when RF re-upserts the same id', () => {
    useMessageStore.setState({
      messages: {
        [ID]: {
          msg1: {
            id: 'msg1',
            from: 1,
            to: 0xffffffff,
            payload: 'hello',
            channelIndex: 0,
            timestamp: 1000,
            receivedVia: 'both',
          },
        },
      },
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: 'msg1',
          from: 1,
          to: 0xffffffff,
          payload: 'hello',
          channelIndex: 0,
          timestamp: 1000,
        },
      },
      ID,
    );
    expect(useMessageStore.getState().messages[ID].msg1.receivedVia).toBe('both');
  });

  it('honors MeshCom text_message receivedVia network vs rf', () => {
    addIdentity({
      id: ID_MC,
      protocol: meshcomProtocol,
      signature: 'sig-meshcom-pr',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: 'cm-gw',
          from: 1,
          to: 0xffffffff,
          payload: 'via gw',
          channelIndex: 0,
          timestamp: 1000,
          receivedVia: 'network',
        },
      },
      ID_MC,
    );
    expect(useMessageStore.getState().messages[ID_MC]['cm-gw'].receivedVia).toBe('network');

    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: 'cm-rf',
          from: 2,
          to: 0xffffffff,
          payload: 'via rf',
          channelIndex: 0,
          timestamp: 1001,
          receivedVia: 'rf',
        },
      },
      ID_MC,
    );
    expect(useMessageStore.getState().messages[ID_MC]['cm-rf'].receivedVia).toBe('rf');
  });

  it('renames a repeated non-room message after its sender becomes known', () => {
    const textEvent: DomainEvent = {
      type: 'text_message',
      payload: {
        id: 'msg2',
        from: 0x1234,
        to: 0xffffffff,
        payload: 'hello',
        channelIndex: 0,
        timestamp: 1000,
      },
    };
    packetRouter.dispatch(textEvent, ID);
    expect(useMessageStore.getState().messages[ID].msg2.senderName).toBe('!00001234');
    packetRouter.dispatch(
      { type: 'node_info', payload: { nodeId: 0x1234, longName: 'Alfa Node', shortName: 'ALFA' } },
      ID,
    );
    packetRouter.dispatch(textEvent, ID);
    expect(useMessageStore.getState().messages[ID].msg2.senderName).toBe('ALFA');
  });

  it('keeps a stored author only for room posts', () => {
    // The stored text equals the wire text after its first 4 characters, as a room post body
    // does; without a roomServerId the router still writes the event as it came.
    useMessageStore.setState({
      messages: {
        [ID]: {
          msg3: {
            id: 'msg3',
            from: 0x1234,
            to: 0xffffffff,
            payload: 'hello',
            channelIndex: 0,
            timestamp: 1000,
            senderName: '!00001234',
          },
        },
      },
    });
    packetRouter.dispatch(
      { type: 'node_info', payload: { nodeId: 0x1234, longName: 'Alfa Node', shortName: 'ALFA' } },
      ID,
    );
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: 'msg3',
          from: 0x1234,
          to: 0xffffffff,
          payload: 'abcdhello',
          channelIndex: 0,
          timestamp: 1000,
        },
      },
      ID,
    );
    const row = useMessageStore.getState().messages[ID].msg3;
    expect({ payload: row.payload, senderName: row.senderName }).toEqual({
      payload: 'abcdhello',
      senderName: 'ALFA',
    });
  });

  it('re-keys optimistic tapback row when RF echo arrives (no duplicate)', () => {
    const tempId = '289800531';
    const realId = '672866887';
    const ts = Date.now();
    useMessageStore.setState({
      messages: {
        [ID]: {
          [tempId]: {
            id: tempId,
            from: 649425065,
            to: 0xffffffff,
            payload: '✈️',
            channelIndex: 0,
            timestamp: ts,
            status: 'sending',
            tapback: true,
            replyTo: '3608225609',
          },
        },
      },
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: realId,
          from: 649425065,
          to: 0xffffffff,
          payload: '✈️',
          channelIndex: 0,
          timestamp: ts,
          tapback: true,
          replyTo: '3608225609',
        },
      },
      ID,
    );
    const byId = useMessageStore.getState().messages[ID] ?? {};
    expect(Object.keys(byId)).toHaveLength(1);
    expect(byId[realId]).toBeDefined();
    expect(byId[tempId]).toBeUndefined();
    expect(byId[realId].tapback).toBe(true);
    expect(byId[realId].status).toBe('acked');
  });

  it('calls updateMessagePacketId for Meshtastic tapback re-key', () => {
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    const tempId = '289800531';
    const realId = '672866887';
    const ts = Date.now();
    useMessageStore.setState({
      messages: {
        [ID_MT]: {
          [tempId]: {
            id: tempId,
            from: 649425065,
            to: 0xffffffff,
            payload: '✈️',
            channelIndex: 0,
            timestamp: ts,
            status: 'sending',
            tapback: true,
            replyTo: '3608225609',
          },
        },
      },
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: realId,
          from: 649425065,
          to: 0xffffffff,
          payload: '✈️',
          channelIndex: 0,
          timestamp: ts,
          tapback: true,
          replyTo: '3608225609',
        },
      },
      ID_MT,
    );
    expect(window.electronAPI.db.updateMessagePacketId).toHaveBeenCalledWith(
      ID_MT,
      289800531,
      672866887,
      649425065,
    );
  });

  it('re-keys optimistic tapback with timestamp skew within extended window', () => {
    const tempId = '289800531';
    const realId = '672866887';
    const clientTs = Date.now();
    const radioTs = clientTs - 120_000;
    useMessageStore.setState({
      messages: {
        [ID]: {
          [tempId]: {
            id: tempId,
            from: 649425065,
            to: 0xffffffff,
            payload: '✈️',
            channelIndex: 0,
            timestamp: clientTs,
            status: 'sending',
            tapback: true,
            replyTo: '3608225609',
          },
        },
      },
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: realId,
          from: 649425065,
          to: 0xffffffff,
          payload: '✈️',
          channelIndex: 0,
          timestamp: radioTs,
          tapback: true,
          replyTo: '3608225609',
        },
      },
      ID,
    );
    const byId = useMessageStore.getState().messages[ID] ?? {};
    expect(Object.keys(byId)).toHaveLength(1);
    expect(byId[realId]).toBeDefined();
  });

  it('does not write local config events while remote admin targets another node', () => {
    packetRouter.dispatch(
      {
        type: 'module_config',
        payload: { configType: 'mqtt', value: { enabled: false } },
      },
      ID,
    );
    expect(getDevice(ID).moduleConfigs.mqtt).toEqual({ enabled: false });

    setMeshtasticRemoteConfigTarget(ID, 0x1234);
    packetRouter.dispatch(
      {
        type: 'module_config',
        payload: { configType: 'mqtt', value: { enabled: true } },
      },
      ID,
    );
    packetRouter.dispatch(
      {
        type: 'meshtastic_config_slice',
        payload: { configCase: 'lora', value: { region: 1 } },
      },
      ID,
    );

    expect(getDevice(ID).moduleConfigs.mqtt).toEqual({ enabled: false });
    expect(getDevice(ID).meshtasticConfigSlices.lora).toBeUndefined();
  });

  it('skips listeners when a local config write is suppressed', () => {
    const listener = vi.fn();
    const detach = attachTypedPacketListener(ID, 'module_config', listener);
    setMeshtasticRemoteConfigTarget(ID, 0x1234);

    packetRouter.dispatch(
      {
        type: 'module_config',
        payload: { configType: 'mqtt', value: { enabled: true } },
      },
      ID,
    );

    expect(listener).not.toHaveBeenCalled();
    expect(getDevice(ID).moduleConfigs.mqtt).toBeUndefined();
    detach();
  });

  it('dispatches general and typed listeners in registration order', () => {
    const calls: string[] = [];
    const detachGeneral = packetRouter.addListener(() => calls.push('general'));
    const detachTyped = attachTypedPacketListener(ID, 'queue_status', () => calls.push('typed'));

    packetRouter.dispatch({ type: 'queue_status', payload: { free: 1, maxlen: 2 } }, ID);

    expect(calls).toEqual(['general', 'typed']);
    detachGeneral();
    detachTyped();
  });

  it('uses a listener snapshot when a callback detaches another listener', () => {
    const calls: string[] = [];
    let detachSecond: () => void = () => undefined;
    const detachFirst = packetRouter.addListener(() => {
      calls.push('first');
      detachSecond();
    });
    detachSecond = packetRouter.addListener(() => calls.push('second'));

    packetRouter.dispatch({ type: 'queue_status', payload: { free: 1, maxlen: 2 } }, ID);
    packetRouter.dispatch({ type: 'queue_status', payload: { free: 1, maxlen: 2 } }, ID);

    expect(calls).toEqual(['first', 'second', 'first']);
    detachFirst();
  });

  it('ignores unknown event types without throwing', () => {
    expect(() => {
      packetRouter.dispatch({ type: 'nonexistent' } as unknown as DomainEvent, ID);
    }).not.toThrow();
  });

  it('skips Meshtastic node_info store writes for MeshCore BLE MAC ghost nodes', () => {
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt-ghost',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    const ghostId = 0xe3da2e2f;
    const priorHeard = 1_700_000_000_000;
    useNodeStore.setState({
      nodes: {
        [ID_MT]: {
          [ghostId]: {
            nodeId: ghostId,
            longName: 'Blue',
            shortName: 'BLUE',
            lastHeardAt: priorHeard,
          },
        },
      },
    });
    setConnectedMeshcoreBleMac('cc:2e:e3:da:2e:2f');
    const listener = vi.fn();
    const detach = packetRouter.addListener(listener);
    packetRouter.dispatch(
      {
        type: 'node_info',
        payload: {
          nodeId: ghostId,
          longName: 'Blue',
          shortName: 'BLUE',
          lastHeardAt: Date.now(),
        },
      },
      ID_MT,
    );
    expect(useNodeStore.getState().nodes[ID_MT][ghostId].lastHeardAt).toBe(priorHeard);
    expect(listener).not.toHaveBeenCalled();
    detach();
  });

  it('skips node_info last_heard bumps when suppress MAC is only pre-armed from storage', () => {
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt-ghost-prearm',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    const ghostId = 0xe3da2e2f;
    const priorHeard = 1_700_000_000_000;
    useNodeStore.setState({
      nodes: {
        [ID_MT]: {
          [ghostId]: {
            nodeId: ghostId,
            longName: 'Blue',
            shortName: 'BLUE',
            lastHeardAt: priorHeard,
          },
        },
      },
    });
    // Simulate prior session: persist then clear live MAC, then pre-arm before MeshCore BLE.
    setConnectedMeshcoreBleMac('cc:2e:e3:da:2e:2f');
    setConnectedMeshcoreBleMac(null);
    expect(prearmMeshcoreBleMacSuppressionFromStorage(null)).toBe('cc:2e:e3:da:2e:2f');
    packetRouter.dispatch(
      {
        type: 'node_info',
        payload: {
          nodeId: ghostId,
          longName: 'Blue',
          shortName: 'BLUE',
          lastHeardAt: Date.now(),
        },
      },
      ID_MT,
    );
    expect(useNodeStore.getState().nodes[ID_MT][ghostId].lastHeardAt).toBe(priorHeard);
  });

  it('drops text from a fully blocked Meshtastic sender before store write and listeners', () => {
    addIdentity({
      id: ID_MT,
      protocol: meshtasticProtocol,
      signature: 'sig-mt-blocked',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    useBlockStore.setState({
      byProtocol: {
        meshtastic: {
          identityId: LORA_BLOCKLIST_SCOPE_ID,
          hashes: new Set(['77']),
          entries: [],
          loaded: true,
        },
      },
    });
    const listener = vi.fn();
    const detach = packetRouter.addListener(listener);
    try {
      const text = (id: string, from: number): DomainEvent => ({
        type: 'text_message',
        payload: { id, from, to: 0xffffffff, payload: 'MECP/0/M01', channelIndex: 0, timestamp: 1 },
      });
      packetRouter.dispatch(text('blocked', 77), ID_MT);
      packetRouter.dispatch(text('allowed', 78), ID_MT);
      const stored = useMessageStore.getState().messages[ID_MT] ?? {};
      expect(stored.blocked).toBeUndefined();
      expect(stored.allowed).toBeDefined();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      detach();
      useBlockStore.setState({ byProtocol: {} });
    }
  });

  it('drops a MeshCore channel line from a name-blocked sender (from 0) before the store write', () => {
    const ID_MC_NAME = 'packet-router-meshcore-name';
    addIdentity({
      id: ID_MC_NAME,
      protocol: meshcoreProtocol,
      signature: 'sig-mc-name',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    const spammerKey = meshcoreChannelNameBlockKey('Spammer') ?? 'missing';
    useBlockStore.setState({
      byProtocol: {
        meshcore: {
          identityId: LORA_BLOCKLIST_SCOPE_ID,
          hashes: new Set([spammerKey]),
          entries: [],
          loaded: true,
        },
      },
    });
    try {
      const text = (id: string, payload: string): DomainEvent => ({
        type: 'text_message',
        payload: { id, from: 0, to: 0xffffffff, payload, channelIndex: 0, timestamp: 1 },
      });
      packetRouter.dispatch(text('spam', 'Spammer: buy now'), ID_MC_NAME);
      packetRouter.dispatch(text('fine', 'Friend: hi'), ID_MC_NAME);
      const stored = useMessageStore.getState().messages[ID_MC_NAME] ?? {};
      expect(stored.spam).toBeUndefined();
      expect(stored.fine).toBeDefined();
    } finally {
      useBlockStore.setState({ byProtocol: {} });
    }
  });

  it('drops a MeshCom text from a blocked callsign node id before the store write', () => {
    addIdentity({
      id: ID_MC,
      protocol: meshcomProtocol,
      signature: 'sig-mc-blocked',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    useBlockStore.setState({
      byProtocol: {
        meshcom: {
          identityId: LORA_BLOCKLIST_SCOPE_ID,
          hashes: new Set(['77']),
          entries: [],
          loaded: true,
        },
      },
    });
    try {
      const text = (id: string, from: number): DomainEvent => ({
        type: 'text_message',
        payload: { id, from, to: 0xffffffff, payload: 'hello', channelIndex: 0, timestamp: 1 },
      });
      packetRouter.dispatch(text('blocked', 77), ID_MC);
      packetRouter.dispatch(text('allowed', 78), ID_MC);
      const stored = useMessageStore.getState().messages[ID_MC] ?? {};
      expect(stored.blocked).toBeUndefined();
      expect(stored.allowed).toBeDefined();
    } finally {
      useBlockStore.setState({ byProtocol: {} });
    }
  });
});
