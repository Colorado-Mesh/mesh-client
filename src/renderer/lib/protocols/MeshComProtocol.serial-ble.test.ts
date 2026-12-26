/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/meshcomConstants', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- vi.importOriginal needs typeof import()
  const actual = await importOriginal<typeof import('@/shared/meshcomConstants')>();
  return {
    ...actual,
    // Shrink caps in this file so eviction / text clamp tests stay fast.
    MESHCOM_CONTACT_CAP_DEFAULT: 3,
    MESHCOM_MAX_TEXT_LEN: 32,
  };
});

import { MESHCOM_MAX_TEXT_LEN } from '@/shared/meshcomConstants';

import { kissSlipEncode } from '../meshcom/kissSlip';
import { buildAx25UiFrame, formatAprsAddressee } from '../meshcom/meshcomAx25';
import { encodeMeshcomBleCommand } from '../meshcom/meshcomBleFrame';
import { clearMeshcomCallRegistry, registerMeshcomCallsign } from '../meshcom/meshcomCallRegistry';
import { callsignToNodeId } from '../meshcom/meshcomCallsign';
import { emptyMeshcomDeviceSettingsAccum } from '../meshcom/meshcomDeviceSettings';
import { composeMeshcomFirmwareMsgId } from '../meshcom/meshcomFwMsgId';
import {
  MESHCOM_KISS_TYPE_DATA,
  MESHCOM_KISS_TYPE_RX_META,
  MESHCOM_KISS_TYPE_TX_RESULT,
  MeshcomKissSession,
} from '../meshcom/meshcomKissCodec';
import {
  resetMeshcomListenGroupIdsForTests,
  setMeshcomListenGroupIds,
} from '../meshcom/meshcomListenGroups';
import type { MeshComConnection } from './meshcom/MeshComTransport';
import {
  MESHCOM_KISS_PENDING_DATA_FLUSH_MS,
  type MeshComDeviceHandle,
  meshcomProtocol,
} from './MeshComProtocol';
import type { DomainEvent } from './Protocol';

function wrapKiss(type: number, body: Uint8Array): Uint8Array {
  const payload = new Uint8Array(1 + body.length);
  payload[0] = type;
  payload.set(body, 1);
  return kissSlipEncode(payload);
}

function mockConnection(transport: MeshComDeviceHandle['transport']): {
  conn: MeshComConnection;
  writes: Uint8Array[];
} {
  const writes: Uint8Array[] = [];
  const conn: MeshComConnection = {
    transport,
    onData: null,
    onDisconnected: null,
    write: vi.fn((bytes: Uint8Array | number[]) => {
      writes.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      return Promise.resolve();
    }),
    close: vi.fn(() => Promise.resolve()),
  };
  return { conn, writes };
}

function makeHandle(
  transport: MeshComDeviceHandle['transport'],
  conn: MeshComConnection,
  opts?: { operatorCallsign?: string },
): MeshComDeviceHandle {
  return {
    connection: conn,
    transport,
    operatorCallsign: opts?.operatorCallsign ?? 'N0CALL-1',
    callsignByNodeId: new Map(),
    kissSession: null,
    nextMsgNumber: 1,
    firmwareMsgSeq: 1,
    firmwareGwIdPrefix: null,
    kissTxWaiters: new Map(),
    deviceSettings: emptyMeshcomDeviceSettingsAccum(),
    deviceSettingsWaiters: [],
    mheardInFlight: null,
    recentOutbound: [],
  };
}

describe('MeshComProtocol serial/BLE', () => {
  beforeEach(() => {
    resetMeshcomListenGroupIdsForTests();
  });

  it('serial subscribe parses EXTUDP JSON lines and brace-directed text', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const jsonLine = `${JSON.stringify({
      type: 'msg',
      src: 'OE1AAA-1',
      dst: '*',
      msg: 'hello udp',
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(jsonLine));
    conn.onData?.(new TextEncoder().encode('{OE1BBB-2}brace text\n'));

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(2);
    expect(texts[0]?.payload.payload).toBe('hello udp');
    expect(texts[1]?.payload.payload).toBe('brace text');
    expect(texts[1]?.payload.from).toBeGreaterThan(0);
    expect(texts[1]?.payload.channelIndex).toBe(-1);
    // Inbound `{CALL}text` attributes the peer as both from and DM `to`.
    expect(texts[1]?.payload.to).toBe(texts[1]?.payload.from);

    unsub();
  });

  it('serial sendMessage uses meshcomSerialSendText framing', async () => {
    const { conn, writes } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    handle.callsignByNodeId.set(42, 'OE1CCC-1');

    await meshcomProtocol.sendMessage(handle, { text: 'ping', destination: 42 });
    expect(writes).toHaveLength(1);
    expect(new TextDecoder().decode(writes[0])).toBe('{OE1CCC-1}ping\r\n');
  });

  it.each(['udp', 'serial', 'netconsole', 'ble'] as const)(
    'failed write does not rewind firmwareMsgSeq past a concurrent send (%s)',
    async (transport) => {
      const { conn } = mockConnection(transport);
      let rejectFirst: (err: Error) => void = () => {};
      let writes = 0;
      conn.write = vi.fn(() => {
        writes += 1;
        if (writes === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        return Promise.resolve();
      });
      const handle = makeHandle(transport, conn);

      const first = meshcomProtocol.sendMessage(handle, { text: 'first' });
      const second = await meshcomProtocol.sendMessage(handle, { text: 'second' });
      rejectFirst(new Error('write failed'));
      await expect(first).rejects.toThrow('write failed');
      const third = await meshcomProtocol.sendMessage(handle, { text: 'third' });
      const fourth = await meshcomProtocol.sendMessage(handle, { text: 'fourth' });

      const ids = [second.packetId, third.packetId, fourth.packetId];
      expect(new Set(ids).size).toBe(ids.length);
    },
  );

  it('ble sendMessage wraps with encodeMeshcomBleCommand', async () => {
    const { conn, writes } = mockConnection('ble');
    const handle = makeHandle('ble', conn);

    await meshcomProtocol.sendMessage(handle, { text: 'all call' });
    expect(writes).toEqual([encodeMeshcomBleCommand('all call')]);
  });

  it('ble subscribe routes plain console lines to device_log', () => {
    const { conn } = mockConnection('ble');
    const handle = makeHandle('ble', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const body = new TextEncoder().encode('plain ble');
    const frame = new Uint8Array(2 + body.length);
    frame[0] = frame.length;
    frame[1] = 0xa0;
    frame.set(body, 2);
    conn.onData?.(frame);

    const logs = events.filter((e) => e.type === 'device_log');
    expect(logs).toHaveLength(1);
    expect(logs[0]?.payload.message).toBe('plain ble');
    expect(events.some((e) => e.type === 'text_message')).toBe(false);
    unsub();
  });

  it('serial console ::text becomes ALL chat; --info replies stay device_log', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(new TextEncoder().encode('::hello all\n'));
    conn.onData?.(new TextEncoder().encode('Firmware v4.0\n'));

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.payload).toBe('hello all');
    const logs = events.filter((e) => e.type === 'device_log');
    expect(logs).toHaveLength(1);
    expect(logs[0]?.payload.message).toBe('Firmware v4.0');
    unsub();
  });

  it('serial keeps --MeshCom firmware banner but drops --info command echoes', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    // Stay within this file's mocked MESHCOM_MAX_TEXT_LEN (32).
    const banner = '--MeshCom 4.40a (build: Mar 20)';
    expect(banner.length).toBeLessThanOrEqual(MESHCOM_MAX_TEXT_LEN);
    conn.onData?.(new TextEncoder().encode('--info\n'));
    conn.onData?.(new TextEncoder().encode('--wx\n'));
    conn.onData?.(new TextEncoder().encode(`${banner}\n`));
    conn.onData?.(new TextEncoder().encode('...Call: <N0CALL>\n'));

    const logs = events.filter((e) => e.type === 'device_log');
    expect(logs.map((e) => e.payload.message)).toEqual([banner, '...Call: <N0CALL>']);
    unsub();
  });

  it('clamps oversized serial :: chat and device_log before emit', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const huge = 'z'.repeat(MESHCOM_MAX_TEXT_LEN + 200);
    conn.onData?.(new TextEncoder().encode(`::${huge}\n`));
    conn.onData?.(new TextEncoder().encode(`${huge}\n`));

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.payload).toHaveLength(MESHCOM_MAX_TEXT_LEN);
    const logs = events.filter((e) => e.type === 'device_log');
    expect(logs).toHaveLength(1);
    expect(logs[0]?.payload.message).toHaveLength(MESHCOM_MAX_TEXT_LEN);
    unsub();
  });

  it('evicts oldest callsignByNodeId entries at the contact cap', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const unsub = meshcomProtocol.subscribe(handle, () => {});

    for (const call of ['AA1AA-1', 'BB1BB-1', 'CC1CC-1', 'DD1DD-1']) {
      conn.onData?.(new TextEncoder().encode(`{${call}}hi\n`));
    }

    expect(handle.callsignByNodeId.size).toBe(3);
    const values = [...handle.callsignByNodeId.values()];
    expect(values).not.toContain('AA1AA-1');
    expect(values).toEqual(expect.arrayContaining(['BB1BB-1', 'CC1CC-1', 'DD1DD-1']));
    unsub();
  });

  it('BLE companion settings JSON updates handle and emits device_self_info on CONFFIN', () => {
    const { conn } = mockConnection('ble');
    const handle = makeHandle('ble', conn);
    const events: DomainEvent[] = [];
    let confFinResolved = false;
    handle.deviceSettingsWaiters.push(() => {
      confFinResolved = true;
    });
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    // Firmware pads notifies with trailing NULs (blelen+2); parse must still ingest.
    const infoBody =
      'D{"TYP":"I","CALL":"OE1ABC-1","CTRY":"EU","BPIN":111111,"BATP":81,"BATV":4.05}';
    const info = new Uint8Array(infoBody.length + 2);
    info.set(new TextEncoder().encode(infoBody), 0);
    conn.onData?.(info);
    expect(handle.deviceSettings.call).toBe('OE1ABC-1');
    expect(handle.deviceSettings.battPercent).toBe(81);
    expect(events.some((e) => e.type === 'device_self_info')).toBe(true);
    const battTelemetry = events.filter((e) => e.type === 'telemetry');
    expect(battTelemetry.some((e) => e.payload.batteryLevel === 81)).toBe(true);

    conn.onData?.(
      new TextEncoder().encode(
        'D{"TYP":"W","TEMP":20.1,"HUM":40,"PRES":1010,"CO2":400,"UVI":2.5,"WSPD":36,"WGST":54}',
      ),
    );
    expect(handle.deviceSettings.temperatureC).toBe(20.1);
    expect(events.some((e) => e.type === 'telemetry' && e.payload.temperature === 20.1)).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === 'telemetry' &&
          e.payload.uvIndex === 2.5 &&
          e.payload.windSpeed === 10 &&
          e.payload.windGust === 15,
      ),
    ).toBe(true);

    conn.onData?.(new TextEncoder().encode('D{"TYP":"CONFFIN"}'));
    expect(handle.deviceSettings.complete).toBe(true);
    expect(confFinResolved).toBe(true);
    unsub();
  });

  it('EXTUDP tele frames emit telemetry DomainEvents', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const tele = `${JSON.stringify({
      type: 'tele',
      src: 'OE1WX-1',
      temp: 18.2,
      hum: 60,
      press: 1005,
      batt: 55,
      gasres: 90000,
      co2: 450,
      uv: 4.1,
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(tele));

    const telemetry = events.filter((e) => e.type === 'telemetry');
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0]?.payload).toMatchObject({
      batteryLevel: 55,
      temperature: 18.2,
      relativeHumidity: 60,
      barometricPressure: 1005,
      gasResistance: 90000,
      co2: 450,
      uvIndex: 4.1,
    });
    unsub();
  });

  it('EXTUDP tele temp2 fills temperature when temp is absent', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const tele = `${JSON.stringify({
      type: 'tele',
      src: 'OE1WX-2',
      temp2: 21.5,
      hum: 55,
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(tele));

    const telemetry = events.filter((e) => e.type === 'telemetry');
    expect(telemetry[0]?.payload.temperature).toBe(21.5);
    unsub();
  });

  it('EXTUDP firmware tele temp1 wins over outdoor temp2=0', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const tele = `${JSON.stringify({
      type: 'tele',
      src: 'SP2ONG-1',
      temp1: 19.5,
      temp2: 0,
      hum: 43.1,
      qfe: 997.9,
      qnh: 1006.0,
      gas: 0,
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(tele));

    const telemetry = events.filter((e) => e.type === 'telemetry');
    expect(telemetry[0]?.payload).toMatchObject({
      temperature: 19.5,
      relativeHumidity: 43.1,
      barometricPressure: 997.9,
    });
    unsub();
  });

  it('KISS gatewayRelay RX meta sets text_message receivedVia network', () => {
    const { conn } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const ax25 = buildAx25UiFrame({
      dest: 'APRSMC',
      src: 'OE1GW-1',
      info: `:${formatAprsAddressee('*')}:via gateway`,
    });
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_DATA, ax25));
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_RX_META, new Uint8Array([0, 0x63, 0x00])));

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.payload).toBe('via gateway');
    expect(texts[0]?.payload.receivedVia).toBe('network');
    unsub();
  });

  it('KISS TX_RESULT does not emit peer routing_ack (local TX only)', () => {
    const { conn } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    // FEND 0xF0 status=0x01 msgId LE 0x12345678 FEND
    const body = new Uint8Array([0xf0, 0x01, 0x78, 0x56, 0x34, 0x12]);
    const frame = new Uint8Array(1 + body.length + 1);
    frame[0] = 0xc0;
    frame.set(body, 1);
    frame[frame.length - 1] = 0xc0;
    conn.onData?.(frame);

    const acks = events.filter((e) => e.type === 'meshtastic_routing_ack');
    expect(acks).toHaveLength(0);
    expect(events.some((e) => e.type === 'device_log')).toBe(true);
    unsub();
  });

  it('EXTUDP pos carries firmware onto node_info', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const pos = `${JSON.stringify({
      type: 'pos',
      src: 'OE1FW-1',
      lat: 48.2,
      long: 16.3,
      alt: 200,
      batt: 70,
      hw_id: 43,
      firmware: '4.35p',
      fw_sub: 'eu',
      rssi: -80,
      snr: 6,
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(pos));

    const info = events.find((e) => e.type === 'node_info');
    expect(info?.payload).toMatchObject({
      hwModel: 'HELTEC-V3',
      firmwareVersion: '4.35p (eu)',
      altitude: 200,
      batteryLevel: 70,
      rssi: -80,
    });
    unsub();
  });

  it('EXTUDP msg to a GRC group uses positive channelIndex', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const msg = `${JSON.stringify({
      type: 'msg',
      src: 'OE1GRP-1',
      dst: '232',
      msg: 'group cq',
      msg_id: 'g1',
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(msg));
    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts[0]?.payload.channelIndex).toBe(232);
    unsub();
  });

  // A sender with `--via on` routes through a digipeater, so `dst` arrives as `VIA,<dest>`.
  it.each([
    ['DB0XXX-12,262', 262],
    ['DB0XXX-12,*', 0],
  ])('EXTUDP msg routed via a digipeater (dst %s) keeps channelIndex %i', (dst, channelIndex) => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({ type: 'msg', src: 'OE1AAA-1', dst, msg: 'hallo', msg_id: 'v1' }),
      ),
    );
    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.channelIndex).toBe(channelIndex);
    expect(texts[0]?.payload.to).toBe(0xffffffff);
    unsub();
  });

  it('EXTUDP DM routed via a digipeater is addressed to the callsign after the route', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'OE1AAA-1',
          dst: 'DB0XXX-12,N0CALL-1',
          msg: 'hallo',
          msg_id: 'v2',
        }),
      ),
    );
    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.channelIndex).toBe(-1);
    expect(texts[0]?.payload.to).toBe(callsignToNodeId('N0CALL-1'));
    unsub();
  });

  it('EXTUDP ACK routed via a digipeater still settles a DM sent by this operator', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'OE1PEER-1',
          dst: 'DB0XXX-12,N0CALL-1',
          msg: 'N0CALL-1 :ack425',
          msg_id: 'v3',
        }),
      ),
    );
    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    const acks = events.filter((e) => e.type === 'meshtastic_routing_ack');
    expect(acks).toHaveLength(1);
    expect(acks[0]?.payload).toMatchObject({ requestId: 425, isAck: true });
    unsub();
  });

  it('EXTUDP echo of an own group send routed via a digipeater clears its send record', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    handle.recentOutbound = [{ dst: '262', msg: 'cq gruppe', at: Date.now() }];
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src_type: 'node',
          src: 'N0CALL-1',
          dst: 'DB0XXX-12,262',
          msg: 'cq gruppe',
          msg_id: 'v4',
        }),
      ),
    );
    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    expect(handle.recentOutbound).toHaveLength(0);
    unsub();
  });

  it('serial JSON line routed via a digipeater keeps the group channelIndex', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const line = `${JSON.stringify({
      type: 'msg',
      src: 'OE1AAA-1',
      dst: 'DB0XXX-12,262',
      msg: 'hallo',
      msg_id: 'v5',
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(line));
    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.channelIndex).toBe(262);
    expect(texts[0]?.payload.to).toBe(0xffffffff);
    unsub();
  });

  it('EXTUDP ACK payload emits routing_ack and no text_message', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const msg = `${JSON.stringify({
      type: 'msg',
      src: 'OE1PEER-1',
      dst: 'N0CALL-1',
      msg: 'N0CALL-1 :ack425',
      msg_id: 'a1',
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(msg));
    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    const acks = events.filter((e) => e.type === 'meshtastic_routing_ack');
    expect(acks).toHaveLength(1);
    expect(acks[0]?.payload).toMatchObject({
      requestId: 425,
      isAck: true,
      attributionCall: 'OE1PEER-1',
    });
    unsub();
  });

  it('EXTUDP ACK for another destination suppresses chat but skips delivery routing_ack', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const msg = `${JSON.stringify({
      type: 'msg',
      src: 'OE1PEER-1',
      dst: 'W1AW-1',
      msg: 'W1AW-1   :ack099',
      msg_id: 'a2',
    })}\r\n`;
    conn.onData?.(new TextEncoder().encode(msg));
    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    expect(events.filter((e) => e.type === 'meshtastic_routing_ack')).toHaveLength(0);
    expect(events.some((e) => e.type === 'meshcom_rx' && e.payload.kind === 'ack')).toBe(true);
    unsub();
  });

  it('serial brace ACK emits routing_ack and no text_message', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(new TextEncoder().encode('{OE1PEER-1}:ack042\n'));
    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    const acks = events.filter((e) => e.type === 'meshtastic_routing_ack');
    expect(acks).toHaveLength(1);
    expect(acks[0]?.payload).toMatchObject({
      requestId: 42,
      isAck: true,
      attributionCall: 'OE1PEER-1',
    });
    unsub();
  });

  it('KISS ackNN emits routing_ack and no text_message', () => {
    const { conn } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    // Addressee is exactly 9 chars then ':' (same shape as gatewayRelay RX test).
    // DATA is latched until RX_META (MeshcomKissSession).
    const ax25 = buildAx25UiFrame({
      dest: 'APRSMC',
      src: 'OE1GW-1',
      info: ':N0CALL-1 :ack012',
    });
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_DATA, ax25));
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_RX_META, new Uint8Array([0x0c, 0xc4, 0xff])));
    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    const acks = events.filter((e) => e.type === 'meshtastic_routing_ack');
    expect(acks).toHaveLength(1);
    expect(acks[0]?.payload).toMatchObject({
      requestId: 12,
      isAck: true,
      attributionCall: 'OE1GW-1',
    });
    unsub();
  });

  it('BLE @ phone APRS text becomes text_message', () => {
    const { conn } = mockConnection('ble');
    const handle = makeHandle('ble', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    // @: msgid(4) hop path>dest:text\\0 hw mod fcs
    const body = new Uint8Array([
      0x3a,
      0x11,
      0x22,
      0x33,
      0x44,
      0x05,
      ...'OE1BLE-1'.split('').map((c) => c.charCodeAt(0)),
      0x3e,
      0x2a, // *
      0x3a,
      ...'hi ble'.split('').map((c) => c.charCodeAt(0)),
      0x00,
      0x01,
      0x00,
      0x00,
      0x00,
    ]);
    const framed = new Uint8Array(1 + body.length);
    framed[0] = 0x40;
    framed.set(body, 1);
    conn.onData?.(framed);

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.payload).toBe('hi ble');
    expect(texts[0]?.payload.channelIndex).toBe(0);
    expect(texts[0]?.payload.receivedVia).toBe('rf');
    unsub();
  });

  it('BLE @ phone APRS viaServer sets receivedVia network', () => {
    const { conn } = mockConnection('ble');
    const handle = makeHandle('ble', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const body = new Uint8Array([
      0x3a,
      0x11,
      0x22,
      0x33,
      0x44,
      0x85, // viaServer | hops
      ...'OE1GW-1'.split('').map((c) => c.charCodeAt(0)),
      0x3e,
      0x2a,
      0x3a,
      ...'hi gw'.split('').map((c) => c.charCodeAt(0)),
      0x00,
      0x01,
      0x00,
      0x00,
      0x00,
    ]);
    const framed = new Uint8Array(1 + body.length);
    framed[0] = 0x40;
    framed.set(body, 1);
    conn.onData?.(framed);

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.receivedVia).toBe('network');
    unsub();
  });

  it('BLE position comment /S= emits a UV telemetry reading', () => {
    const { conn } = mockConnection('ble');
    const handle = makeHandle('ble', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const payload = '4812.00N/01618.00E#/S=3.2';
    const body = new Uint8Array([
      0x21,
      0x11,
      0x22,
      0x33,
      0x44,
      0x01,
      ...'OE1WX-1'.split('').map((c) => c.charCodeAt(0)),
      0x3e,
      0x2a,
      0x21,
      ...payload.split('').map((c) => c.charCodeAt(0)),
      0x00,
      0x01,
      0x00,
      0x00,
      0x00,
    ]);
    const framed = new Uint8Array(1 + body.length);
    framed[0] = 0x40;
    framed.set(body, 1);
    conn.onData?.(framed);

    expect(events.some((e) => e.type === 'telemetry' && e.payload.uvIndex === 3.2)).toBe(true);
    unsub();
  });

  it('sendMessage with positive channelIndex frames a GRC group', async () => {
    const { conn, writes } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    await meshcomProtocol.sendMessage(handle, { text: 'grp', channelIndex: 20 });
    expect(new TextDecoder().decode(writes[0])).toBe('{20}grp\r\n');
  });

  it('sendMessage DM peer wins over stale positive channelIndex', async () => {
    const { conn, writes } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    handle.callsignByNodeId.set(42, 'W9GIL');

    await meshcomProtocol.sendMessage(handle, {
      text: 'dm hi',
      channelIndex: 312,
      destination: 42,
    });
    expect(new TextDecoder().decode(writes[0])).toBe('{W9GIL}dm hi\r\n');
  });

  it.each(['udp', 'serial', 'ble'] as const)(
    '%s sendMessage resolves a DM peer that only the callsign registry knows',
    async (transport) => {
      clearMeshcomCallRegistry();
      const peerId = registerMeshcomCallsign('OE1BBB-2');
      const send = { text: 'dm after restart', destination: peerId };

      // Reference: the frame written when this connection has heard the peer.
      const heard = mockConnection(transport);
      const heardHandle = makeHandle(transport, heard.conn);
      heardHandle.callsignByNodeId.set(peerId, 'OE1BBB-2');
      await meshcomProtocol.sendMessage(heardHandle, send);

      // After a restart the connection has heard nobody; history filled the registry.
      const fresh = mockConnection(transport);
      const freshHandle = makeHandle(transport, fresh.conn);
      await meshcomProtocol.sendMessage(freshHandle, send);

      expect(heard.writes).toHaveLength(1);
      expect(new TextDecoder().decode(heard.writes[0])).toContain('OE1BBB-2');
      expect(fresh.writes).toEqual(heard.writes);
      clearMeshcomCallRegistry();
    },
  );

  it('sendMessage rejects a DM peer that neither the connection nor the registry knows', async () => {
    clearMeshcomCallRegistry();
    const { conn, writes } = mockConnection('udp');
    const handle = makeHandle('udp', conn);

    await expect(
      meshcomProtocol.sendMessage(handle, { text: 'nobody home', destination: 4242 }),
    ).rejects.toThrow('no callsign mapping');
    expect(writes).toHaveLength(0);
  });

  it('sendMessage uses the callsign this connection heard before the registry entry', async () => {
    clearMeshcomCallRegistry();
    const peerId = registerMeshcomCallsign('OE1BBB-2');
    const { conn, writes } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    handle.callsignByNodeId.set(peerId, 'OE9ZZZ-9');

    await meshcomProtocol.sendMessage(handle, { text: 'dm hi', destination: peerId });
    expect(new TextDecoder().decode(writes[0])).toBe('{OE9ZZZ-9}dm hi\r\n');
    clearMeshcomCallRegistry();
  });

  it('BLE TYP MH updates a heard station node_info', () => {
    const { conn } = mockConnection('ble');
    const handle = makeHandle('ble', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));
    conn.onData?.(new TextEncoder().encode('D{"TYP":"MH","CALL":"OE8MH-1","RSSI":-88,"SNR":4.5}'));
    const nodes = events.filter((e) => e.type === 'node_info');
    expect(nodes.some((e) => e.payload.longName === 'OE8MH-1')).toBe(true);
    unsub();
  });

  it('TCP sendMessage waits for KISS TX_RESULT before resolving', async () => {
    const { conn, writes } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const unsub = meshcomProtocol.subscribe(handle, () => undefined);

    const pending = meshcomProtocol.sendMessage(handle, { text: 'via kiss', channelIndex: 0 });
    expect(writes).toHaveLength(1);
    expect(handle.kissTxWaiters.size).toBe(1);

    // Firmware: status 0x01 + little-endian msg id matching nextMsgNumber-1 (1).
    const body = new Uint8Array([0x01, 0x01, 0x00, 0x00, 0x00]);
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, body));

    await expect(pending).resolves.toEqual({ packetId: 1 });
    expect(handle.kissTxWaiters.size).toBe(0);
    unsub();
  });

  it('TCP sendMessage returns firmware RF id when TX_RESULT mid differs from local msgNumber', async () => {
    const { conn, writes } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const unsub = meshcomProtocol.subscribe(handle, () => undefined);

    const pending = meshcomProtocol.sendMessage(handle, { text: 'via kiss', channelIndex: 0 });
    expect(writes).toHaveLength(1);
    expect(handle.kissTxWaiters.has(1)).toBe(true);

    const firmwareMid = composeMeshcomFirmwareMsgId(0x0a0b0c, 1);
    const body = new Uint8Array([
      0x01,
      firmwareMid & 0xff,
      (firmwareMid >> 8) & 0xff,
      (firmwareMid >> 16) & 0xff,
      (firmwareMid >> 24) & 0xff,
    ]);
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, body));

    await expect(pending).resolves.toEqual({ packetId: firmwareMid });
    expect(handle.kissTxWaiters.size).toBe(0);
    unsub();
  });

  it('TCP sendMessage rejects when KISS TX_RESULT is a NACK', async () => {
    const { conn } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const unsub = meshcomProtocol.subscribe(handle, () => undefined);

    const pending = meshcomProtocol.sendMessage(handle, { text: 'nope', channelIndex: 0 });
    // Reject status without msg_id — single pending waiter is settled by emitKissEvents.
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, new Uint8Array([0x03])));

    await expect(pending).rejects.toThrow(/KISS TX rejected status=0x3/);
    expect(handle.kissTxWaiters.size).toBe(0);
    unsub();
  });

  it('drops EXTUDP msg when src matches operatorCallsign', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'N0CALL-1',
          dst: '999',
          msg: 'Test',
          msg_id: '42',
        }),
      ),
    );

    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    expect(handle.firmwareMsgSeq).toBeGreaterThan(1);
    unsub();
  });

  it('keeps EXTUDP msg from a foreign callsign', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'SP2ONG-1',
          dst: '*',
          msg: 'hello peer',
        }),
      ),
    );

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.payload).toBe('hello peer');
    unsub();
  });

  it('drops EXTUDP foreign DM chat but keeps sniffer meshcom_rx', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'DL5RAZ-14',
          dst: 'OTHER-1',
          msg: 'Hallo de dl5raz',
        }),
      ),
    );

    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    expect(events.some((e) => e.type === 'meshcom_rx')).toBe(true);
    unsub();
  });

  it('maps a truncated local EXTUDP destination onto the operator callsign', () => {
    clearMeshcomCallRegistry();
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn, { operatorCallsign: 'OE1ABCDE-12' });
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'DL5RAZ-14',
          dst: 'OE1ABCDE',
          msg: 'truncated dm',
        }),
      ),
    );

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    const localId = callsignToNodeId('OE1ABCDE-12');
    expect(texts[0]?.payload.to).toBe(localId);
    expect(texts[0]?.payload.to).not.toBe(callsignToNodeId('OE1ABCDE'));
    unsub();
  });

  it('unsubscribe releases local listeners without closing the connection', () => {
    const { conn } = mockConnection('tcp');
    const releaseLocal = vi.fn();
    conn.releaseLocal = releaseLocal;
    const handle = makeHandle('tcp', conn);
    const unsub = meshcomProtocol.subscribe(handle, () => {});
    unsub();
    expect(releaseLocal).toHaveBeenCalledOnce();
    expect(conn.close).not.toHaveBeenCalled();
  });

  it('keeps EXTUDP DM addressed to the local operator', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'DL5RAZ-14',
          dst: 'N0CALL-1',
          msg: 'direct to me',
        }),
      ),
    );

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.channelIndex).toBe(-1);
    expect(texts[0]?.payload.payload).toBe('direct to me');
    unsub();
  });

  it('keeps EXTUDP group msg when listen filter is empty', () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'DL5RAZ-14',
          dst: '262',
          msg: 'group traffic',
        }),
      ),
    );

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.channelIndex).toBe(262);
    unsub();
  });

  it('drops EXTUDP group msg not in the booked listen filter', () => {
    setMeshcomListenGroupIds([20]);
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'DL5RAZ-14',
          dst: '262',
          msg: 'other group',
        }),
      ),
    );

    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    expect(events.some((e) => e.type === 'meshcom_rx')).toBe(true);
    unsub();
  });

  it('drops KISS message with foreign addressee from chat', () => {
    const { conn } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const ax25 = buildAx25UiFrame({
      dest: 'APRSMC',
      src: 'DL5RAZ-14',
      info: `:${formatAprsAddressee('OTHER-1')}:overheard dm`,
    });
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_DATA, ax25));
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_RX_META, new Uint8Array([0x0c, 0xc4, 0xff])));

    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    expect(events.some((e) => e.type === 'meshcom_rx')).toBe(true);
    unsub();
  });

  it('does not learn operatorCallsign from a foreign station matching recent outbound text', async () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn, { operatorCallsign: '' });
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    await meshcomProtocol.sendMessage(handle, { text: 'echo me', channelIndex: 999 });
    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'SP2ONG-1',
          dst: '999',
          msg: 'echo me',
          msg_id: '7',
        }),
      ),
    );

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.payload).toBe('echo me');
    expect(handle.operatorCallsign).toBe('');
    expect(events.some((e) => e.type === 'device_self_info')).toBe(false);
    unsub();
  });

  it('keeps foreign peer traffic that repeats recent outbound dest+text', async () => {
    const { conn } = mockConnection('udp');
    const handle = makeHandle('udp', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    await meshcomProtocol.sendMessage(handle, { text: 'same text', channelIndex: 999 });
    conn.onData?.(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'msg',
          src: 'SP2ONG-1',
          dst: '999',
          msg: 'same text',
        }),
      ),
    );

    const texts = events.filter((e) => e.type === 'text_message');
    expect(texts).toHaveLength(1);
    expect(texts[0]?.payload.payload).toBe('same text');
    expect(handle.operatorCallsign).toBe('N0CALL-1');
    expect(events.some((e) => e.type === 'device_self_info')).toBe(false);
    unsub();
  });

  it('drops serial DM console echo by destination callsign when operatorCallsign is unset', async () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn, { operatorCallsign: '' });
    handle.callsignByNodeId.set(42, 'W9GIL-1');
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    await meshcomProtocol.sendMessage(handle, { text: 'dm ping', destination: 42 });
    conn.onData?.(new TextEncoder().encode('{W9GIL-1}dm ping\n'));

    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    expect(handle.operatorCallsign).toBe('');
    unsub();
  });

  it('drops brace console line when fromCall is local operator', () => {
    const { conn } = mockConnection('serial');
    const handle = makeHandle('serial', conn);
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    conn.onData?.(new TextEncoder().encode('{N0CALL-1}own echo\n'));

    expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);
    unsub();
  });

  it('LORA-05 & LORA-06: serializes concurrent KISS sendMessage calls and adopts unsigned uint32 firmware msgIds', async () => {
    const { conn, writes } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const events: DomainEvent[] = [];
    const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

    const p1 = meshcomProtocol.sendMessage(handle, { text: 'chunk 1', channelIndex: 0 });
    const p2 = meshcomProtocol.sendMessage(handle, { text: 'chunk 2', channelIndex: 0 });

    // Only chunk 1 is on the wire until its TX_RESULT settles.
    await vi.waitFor(() => {
      expect(writes).toHaveLength(1);
    });
    expect(handle.kissTxWaiters.size).toBe(1);

    // Bit-31-set firmware msg_id 0x92345678 (little-endian).
    conn.onData?.(
      wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, new Uint8Array([0x01, 0x78, 0x56, 0x34, 0x92])),
    );
    await expect(p1).resolves.toEqual({ packetId: 0x92345678 });

    // Chunk 2 writes next and settles cleanly with its own TX_RESULT.
    await vi.waitFor(() => {
      expect(writes).toHaveLength(2);
    });
    conn.onData?.(
      wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, new Uint8Array([0x01, 0x79, 0x56, 0x34, 0x92])),
    );
    await expect(p2).resolves.toEqual({ packetId: 0x92345679 });
    expect(handle.firmwareGwIdPrefix).toBe(0x92345679 >>> 10);
    unsub();
  });

  it('LORA-19: flushes solitary KISS DATA after debounce when no RX_META follows, without duplicating DATA+RX_META', () => {
    vi.useFakeTimers();
    try {
      const { conn } = mockConnection('tcp');
      const handle = makeHandle('tcp', conn);
      handle.kissSession = new MeshcomKissSession();
      const events: DomainEvent[] = [];
      const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

      const ax25Solitary = buildAx25UiFrame({
        dest: 'APRSMC',
        src: 'OE1AAA-1',
        info: `:${formatAprsAddressee('*')}:meta off msg`,
      });
      conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_DATA, ax25Solitary));
      expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);

      vi.advanceTimersByTime(MESHCOM_KISS_PENDING_DATA_FLUSH_MS);
      const afterFlush = events.filter((e) => e.type === 'text_message');
      expect(afterFlush).toHaveLength(1);
      expect(afterFlush[0]?.payload.payload).toBe('meta off msg');

      // DATA followed quickly by RX_META emits once with snr/rssi and no duplicate on timer.
      const ax25WithMeta = buildAx25UiFrame({
        dest: 'APRSMC',
        src: 'OE1BBB-2',
        info: `:${formatAprsAddressee('*')}:meta on msg`,
      });
      conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_DATA, ax25WithMeta));
      vi.advanceTimersByTime(10);
      conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_RX_META, new Uint8Array([8, 0xa6, 0xff])));
      vi.advanceTimersByTime(MESHCOM_KISS_PENDING_DATA_FLUSH_MS * 2);

      const texts = events.filter((e) => e.type === 'text_message');
      expect(texts).toHaveLength(2);
      expect(texts[1]?.payload.payload).toBe('meta on msg');
      expect(texts[1]?.payload.rxSnr).toBe(8);
      expect(texts[1]?.payload.rxRssi).toBe(-90);
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });

  it('KISS TX ambiguous timeout closes the session instead of advancing FIFO onto queued sends', async () => {
    vi.useFakeTimers();
    try {
      const { conn, writes } = mockConnection('tcp');
      const handle = makeHandle('tcp', conn);
      handle.kissSession = new MeshcomKissSession();
      const unsub = meshcomProtocol.subscribe(handle, () => {});

      const p1 = meshcomProtocol.sendMessage(handle, { text: 'send A', channelIndex: 0 });
      const p2 = meshcomProtocol.sendMessage(handle, { text: 'send B', channelIndex: 0 });
      const p1Settled = p1.catch((err: unknown) => err);
      const p2Settled = p2.catch((err: unknown) => err);

      expect(writes).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(8_000);

      const err1 = await p1Settled;
      const err2 = await p2Settled;
      expect(err1).toBeInstanceOf(Error);
      expect((err1 as Error).message).toMatch(/KISS TX timeout/);
      expect(err2).toBeInstanceOf(Error);
      expect((err2 as Error).message).toMatch(/MeshCom connection closed/);
      expect(writes).toHaveLength(1);
      expect(conn.close).toHaveBeenCalledTimes(1);

      // A late TX_RESULT from send A must not revive or settle anything.
      conn.onData?.(
        wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, new Uint8Array([0x01, 0x01, 0x00, 0x00, 0x00])),
      );
      expect(handle.kissTxWaiters.size).toBe(0);
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });

  it('KISS TX explicit rejection keeps the session open and advances FIFO to the next queued send', async () => {
    const { conn, writes } = mockConnection('tcp');
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const unsub = meshcomProtocol.subscribe(handle, () => {});

    const p1 = meshcomProtocol.sendMessage(handle, { text: 'rejected A', channelIndex: 0 });
    const p2 = meshcomProtocol.sendMessage(handle, { text: 'queued B', channelIndex: 0 });

    await vi.waitFor(() => {
      expect(writes).toHaveLength(1);
    });
    // Firmware explicitly rejects A with status=0x02 (not an ambiguous timeout).
    conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, new Uint8Array([0x02])));
    await expect(p1).rejects.toThrow(/KISS TX rejected status=0x2/);
    expect(conn.close).not.toHaveBeenCalled();

    // FIFO advances cleanly to B.
    await vi.waitFor(() => {
      expect(writes).toHaveLength(2);
    });
    conn.onData?.(
      wrapKiss(MESHCOM_KISS_TYPE_TX_RESULT, new Uint8Array([0x01, 0x22, 0x00, 0x00, 0x00])),
    );
    await expect(p2).resolves.toEqual({ packetId: 0x22 });
    unsub();
  });

  it('FEND-only keepalive chunks do not reset the pending KISS DATA flush deadline', () => {
    vi.useFakeTimers();
    try {
      const { conn } = mockConnection('tcp');
      const handle = makeHandle('tcp', conn);
      handle.kissSession = new MeshcomKissSession();
      const events: DomainEvent[] = [];
      const unsub = meshcomProtocol.subscribe(handle, (e) => events.push(e));

      const ax25Solitary = buildAx25UiFrame({
        dest: 'APRSMC',
        src: 'OE1CCC-3',
        info: `:${formatAprsAddressee('*')}:survives fend keepalives`,
      });
      conn.onData?.(wrapKiss(MESHCOM_KISS_TYPE_DATA, ax25Solitary));
      expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);

      // Periodic FEND-only (0xC0) chunks arrive every 50ms while DATA is pending.
      vi.advanceTimersByTime(MESHCOM_KISS_PENDING_DATA_FLUSH_MS / 2);
      conn.onData?.(new Uint8Array([0xc0]));
      expect(events.filter((e) => e.type === 'text_message')).toHaveLength(0);

      vi.advanceTimersByTime(MESHCOM_KISS_PENDING_DATA_FLUSH_MS / 2);
      const texts = events.filter((e) => e.type === 'text_message');
      expect(texts).toHaveLength(1);
      expect(texts[0]?.payload.payload).toBe('survives fend keepalives');
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retiring a TCP handle via unsubscribe fails queued KISS sends before writing to the shared socket', async () => {
    const { conn, writes } = mockConnection('tcp');
    const releaseLocal = vi.fn();
    conn.releaseLocal = releaseLocal;
    const handle = makeHandle('tcp', conn);
    handle.kissSession = new MeshcomKissSession();
    const unsub = meshcomProtocol.subscribe(handle, () => {});

    const p1 = meshcomProtocol.sendMessage(handle, { text: 'in flight A', channelIndex: 0 });
    const p2 = meshcomProtocol.sendMessage(handle, { text: 'queued B', channelIndex: 0 });
    expect(writes).toHaveLength(1);

    // Superseded open retires this handle without closing the shared TCP socket.
    unsub();

    await expect(p1).rejects.toThrow(/MeshCom connection closed/);
    await expect(p2).rejects.toThrow(/MeshCom connection closed/);
    expect(writes).toHaveLength(1);
    expect(releaseLocal).toHaveBeenCalledOnce();
    expect(conn.close).not.toHaveBeenCalled();
  });
});
