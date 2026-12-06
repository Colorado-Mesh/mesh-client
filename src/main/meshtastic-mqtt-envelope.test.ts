import { create, toBinary } from '@bufbuild/protobuf';
import { Mesh, Mqtt as MqttProto, Portnums } from '@meshtastic/protobufs';
import { createCipheriv } from 'crypto';
import { describe, expect, it } from 'vitest';

import { computeMeshtasticChannelHash } from '../shared/meshtasticChannelHash';
import { formatMeshtasticNodeId } from '../shared/nodeNameUtils';
import {
  buildDecodedJsonMirror,
  buildEncryptedEnvelope,
  cipherForKey,
  MESHTASTIC_DEFAULT_PSK,
  portNumEnumToProtoName,
} from './meshtastic-mqtt-envelope';

const { ServiceEnvelopeSchema } = MqttProto;
const { DataSchema, MeshPacketSchema, UserSchema } = Mesh;
const { PortNum } = Portnums;

function textData(text: string): Uint8Array {
  return toBinary(
    DataSchema,
    create(DataSchema, {
      portnum: PortNum.TEXT_MESSAGE_APP,
      payload: new TextEncoder().encode(text),
    }),
  );
}

/** Independent reference of the pre-extraction `MQTTManager.publishEncryptedData` wire build. */
function referenceEnvelope(args: {
  from: number;
  to: number;
  channelName: string;
  psk: Buffer;
  dataBytes: Uint8Array;
  packetId: number;
  prefix: string;
}): { topic: string; payload: Buffer } {
  const nonce = Buffer.alloc(16, 0);
  nonce.writeUInt32LE(args.packetId >>> 0, 0);
  nonce.writeUInt32LE(args.from >>> 0, 8);
  const cipher = createCipheriv(
    args.psk.length === 16 ? 'aes-128-ctr' : 'aes-256-ctr',
    args.psk,
    nonce,
  );
  const encrypted = Buffer.concat([cipher.update(Buffer.from(args.dataBytes)), cipher.final()]);
  const gatewayId = formatMeshtasticNodeId(args.from >>> 0);
  const packet = create(MeshPacketSchema, {
    from: args.from >>> 0,
    to: args.to >>> 0,
    id: args.packetId,
    channel: computeMeshtasticChannelHash(args.channelName, args.psk),
    hopLimit: 3,
    payloadVariant: { case: 'encrypted', value: encrypted },
  });
  const envelope = create(ServiceEnvelopeSchema, {
    packet,
    channelId: args.channelName,
    gatewayId,
  });
  return {
    topic: `${args.prefix}2/e/${args.channelName}/${gatewayId}`,
    payload: Buffer.from(toBinary(ServiceEnvelopeSchema, envelope)),
  };
}

describe('buildEncryptedEnvelope', () => {
  it.each([
    ['default public PSK', MESHTASTIC_DEFAULT_PSK],
    ['AES-256 PSK', Buffer.alloc(32, 7)],
  ])('is byte-identical to the reference build (%s)', (_label, psk) => {
    const dataBytes = textData('hello feed');
    const ref = referenceEnvelope({
      from: 0xdeadbeef,
      to: 0xffffffff,
      channelName: 'LongFast',
      psk,
      dataBytes,
      packetId: 0x12345678,
      prefix: 'msh/US/',
    });
    const built = buildEncryptedEnvelope({
      from: 0xdeadbeef,
      to: 0xffffffff,
      channelName: 'LongFast',
      psk,
      dataBytes,
      topicPrefix: 'msh/US/',
      packetId: 0x12345678,
    });
    expect(built.topic).toBe(ref.topic);
    expect(built.payload.equals(ref.payload)).toBe(true);
    expect(built.gatewayId).toBe('!deadbeef');
  });

  it('normalizes a missing trailing slash on the topic prefix', () => {
    const built = buildEncryptedEnvelope({
      from: 1,
      to: 2,
      channelName: 'LongFast',
      psk: MESHTASTIC_DEFAULT_PSK,
      dataBytes: textData('x'),
      topicPrefix: 'msh/US',
    });
    expect(built.topic).toBe('msh/US/2/e/LongFast/!00000001');
  });

  it('generates distinct random packet ids when none is supplied', () => {
    const ids = new Set(
      Array.from(
        { length: 20 },
        () =>
          buildEncryptedEnvelope({
            from: 1,
            to: 2,
            channelName: 'LongFast',
            psk: MESHTASTIC_DEFAULT_PSK,
            dataBytes: textData('x'),
            topicPrefix: 'msh/',
          }).packetId,
      ),
    );
    expect(ids.size).toBeGreaterThan(1);
  });

  it('rejects invalid PSK lengths', () => {
    expect(() => cipherForKey(Buffer.alloc(5))).toThrow(/Invalid PSK length/);
  });
});

describe('buildDecodedJsonMirror', () => {
  const base = {
    fromId: 0x11,
    toId: 0xffffffff,
    channelHash: 8,
    channelName: 'LongFast',
    gatewayId: '!00000011',
    packetId: 5,
    topicPrefix: 'msh/US/',
    timestampSec: 1000,
  };

  it('builds a text JSON mirror on the json topic', () => {
    const m = buildDecodedJsonMirror({ ...base, dataBytes: textData('hi') });
    expect(m?.topic).toBe('msh/US/2/json/LongFast/!00000011');
    expect(JSON.parse(m?.payload ?? '{}')).toMatchObject({
      type: 'text',
      portnum: 'TEXT_MESSAGE_APP',
      payload: { text: 'hi' },
      timestamp: 1000,
      sender: '!00000011',
    });
  });

  it('builds a nodeinfo JSON mirror', () => {
    const user = toBinary(
      UserSchema,
      create(UserSchema, { id: '!00000011', longName: 'Alice', shortName: 'AL' }),
    );
    const data = toBinary(
      DataSchema,
      create(DataSchema, { portnum: PortNum.NODEINFO_APP, payload: user }),
    );
    const m = buildDecodedJsonMirror({ ...base, dataBytes: data });
    expect(JSON.parse(m?.payload ?? '{}')).toMatchObject({
      type: 'nodeinfo',
      payload: { longname: 'Alice', shortname: 'AL' },
    });
  });

  it('returns null for unsupported portnums and undecodable data', () => {
    const data = toBinary(
      DataSchema,
      create(DataSchema, { portnum: PortNum.TELEMETRY_APP, payload: new Uint8Array([1]) }),
    );
    expect(buildDecodedJsonMirror({ ...base, dataBytes: data })).toBeNull();
    expect(
      buildDecodedJsonMirror({ ...base, dataBytes: new Uint8Array([0xff, 0xff, 0xff]) }),
    ).toBeNull();
  });
});

describe('portNumEnumToProtoName', () => {
  it('maps known and unknown ports', () => {
    expect(portNumEnumToProtoName(PortNum.TEXT_MESSAGE_APP)).toBe('TEXT_MESSAGE_APP');
    expect(portNumEnumToProtoName(99999)).toBe('UNKNOWN_APP');
  });
});
