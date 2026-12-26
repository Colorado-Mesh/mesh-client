import { describe, expect, it } from 'vitest';

import { MESHCOM_EXTUDP_PORT, MESHCOM_MAX_MSG_ID_LEN } from '@/shared/meshcomConstants';

import { parseMeshcomExtUdp, serializeMeshcomExtUdp } from './meshcomExtUdpCodec';

describe('meshcomExtUdpCodec', () => {
  it('exports the shared EXTUDP port', () => {
    expect(MESHCOM_EXTUDP_PORT).toBe(1799);
  });

  it('truncates EXTUDP msg by UTF-8 bytes, not UTF-16 code units', () => {
    const emoji = '😀'.repeat(80);
    const json = JSON.parse(serializeMeshcomExtUdp({ type: 'msg', dst: '*', msg: emoji }));
    expect(new TextEncoder().encode(json.msg).length).toBeLessThanOrEqual(150);
    expect(json.msg.length).toBeLessThan(emoji.length);
  });

  it('serializes outbound msg and tele', () => {
    expect(JSON.parse(serializeMeshcomExtUdp({ type: 'msg', dst: 'DH1FR-1', msg: 'hi' }))).toEqual({
      type: 'msg',
      dst: 'DH1FR-1',
      msg: 'hi',
    });
    expect(JSON.parse(serializeMeshcomExtUdp({ type: 'tele', temp: 21.5 }))).toEqual({
      type: 'tele',
      temp: 21.5,
    });
  });

  it('parses inbound msg and pos JSON', () => {
    const msg = parseMeshcomExtUdp(
      JSON.stringify({
        type: 'msg',
        src: 'DH1FR-2,OE1ABC-1',
        dst: '*',
        msg: 'hello',
        rssi: -90,
        snr: 5,
      }),
    );
    expect(msg).toMatchObject({
      type: 'msg',
      src: 'DH1FR-2,OE1ABC-1',
      dst: '*',
      msg: 'hello',
    });

    const pos = parseMeshcomExtUdp(
      JSON.stringify({
        type: 'pos',
        src: 'DH1FR-2',
        lat: 48.2,
        lat_dir: 'N',
        long: 16.3,
        long_dir: 'E',
        alt: 200,
        batt: 90,
      }),
    );
    expect(pos).toMatchObject({ type: 'pos', src: 'DH1FR-2', lat: 48.2, long: 16.3 });
  });

  it('preserves digipeater src paths on inbound msg/pos/tele (#1582)', () => {
    const path = 'IK5NJM-11,IW5EIA-12';
    const msg = parseMeshcomExtUdp(
      JSON.stringify({ type: 'msg', src: path, dst: '*', msg: 'ping' }),
    );
    expect(msg).toMatchObject({ type: 'msg', src: path });

    const pos = parseMeshcomExtUdp(JSON.stringify({ type: 'pos', src: path, lat: 43.7 }));
    expect(pos).toMatchObject({ type: 'pos', src: path });

    const tele = parseMeshcomExtUdp(JSON.stringify({ type: 'tele', src: path, temp: 20 }));
    expect(tele).toMatchObject({ type: 'tele', src: path });
  });

  it('parses inbound tele', () => {
    const tele = parseMeshcomExtUdp(
      JSON.stringify({
        type: 'tele',
        src: 'OE1WX-1',
        temp: 19.2,
        hum: 44,
        co2: 401,
      }),
    );
    expect(tele).toMatchObject({ type: 'tele', temp: 19.2, hum: 44, co2: 401 });
  });

  it('aliases firmware outbound tele keys temp1/qfe/gas', () => {
    const tele = parseMeshcomExtUdp(
      JSON.stringify({
        type: 'tele',
        src: 'SP2ONG-1',
        src_type: 'lora',
        temp1: 19.5,
        temp2: 0,
        hum: 43.1,
        qfe: 997.9,
        qnh: 1006.0,
        gas: 12.5,
        co2: 0,
        batt: 70,
      }),
    );
    expect(tele).toMatchObject({
      type: 'tele',
      temp: 19.5,
      temp2: 0,
      hum: 43.1,
      press: 997.9,
      qnh: 1006.0,
      gasres: 12.5,
      co2: 0,
      batt: 70,
    });
  });

  it('reads tele uv and ignores pressure_alt', () => {
    const tele = parseMeshcomExtUdp(
      JSON.stringify({
        type: 'tele',
        src: 'OE1WX-1',
        src_type: 'lora',
        temp1: 18.0,
        hum: 40,
        qfe: 990.0,
        uv: 3.2,
        pressure_alt: 412,
      }),
    );
    expect(tele).toMatchObject({ type: 'tele', temp: 18.0, hum: 40, press: 990.0, uv: 3.2 });
    expect(tele).not.toHaveProperty('pressure_alt');
  });

  // A node with `--via on` sends a routed destination (`VIA,...,<dest>`), and the firmware puts
  // that whole path in `dst`. The addressee is the text after the last comma (firmware
  // `decodeAPRS`: `msg_destination_call`).
  it.each([
    ['DB0XXX-12,262', '262'],
    ['DB0XXX-12,*', '*'],
    ['DB0XXX-12,OE1BBB-2', 'OE1BBB-2'],
    ['DB0XXX-12,DB0YYY-10,262', '262'],
    ['DB0XXX-12, 262', '262'],
  ])('reads the addressee of a via-routed dst %s as %s', (dst, addressee) => {
    const parsed = parseMeshcomExtUdp(
      JSON.stringify({ type: 'msg', src: 'OE1AAA-1', dst, msg: 'hi' }),
    );
    expect(parsed).toMatchObject({ type: 'msg', dst: addressee });
  });

  it.each(['*', '262', 'OE1BBB-2'])('keeps a dst without a via route as it is: %s', (dst) => {
    const parsed = parseMeshcomExtUdp(
      JSON.stringify({ type: 'msg', src: 'OE1AAA-1', dst, msg: 'hi' }),
    );
    expect(parsed).toMatchObject({ type: 'msg', dst });
  });

  it('drops a msg whose via-routed dst names no addressee', () => {
    expect(
      parseMeshcomExtUdp(
        JSON.stringify({ type: 'msg', src: 'OE1AAA-1', dst: 'DB0XXX-12,', msg: 'hi' }),
      ),
    ).toBeNull();
  });

  it('clamps oversized msg fields on inbound parse', () => {
    const longMsg = 'x'.repeat(200);
    const parsed = parseMeshcomExtUdp(
      JSON.stringify({ type: 'msg', src: 'ABCDEFGH', dst: 'DESTTOOLONG', msg: longMsg }),
    );
    expect(parsed?.type).toBe('msg');
    if (parsed?.type === 'msg') {
      expect(parsed.msg.length).toBe(150);
      expect(parsed.dst.length).toBeLessThanOrEqual(9);
    }
  });

  it('clamps oversized msg_id before emit/store key use', () => {
    const hugeId = 'm'.repeat(MESHCOM_MAX_MSG_ID_LEN + 40_000);
    const parsed = parseMeshcomExtUdp(
      JSON.stringify({
        type: 'msg',
        src: 'OE1AAA-1',
        dst: '*',
        msg: 'hi',
        msg_id: hugeId,
        src_type: 'x'.repeat(200),
        fw_sub: 'y'.repeat(200),
      }),
    );
    expect(parsed?.type).toBe('msg');
    if (parsed?.type === 'msg') {
      expect(parsed.msg_id).toHaveLength(MESHCOM_MAX_MSG_ID_LEN);
      expect(parsed.src_type).toHaveLength(64);
      expect(parsed.fw_sub).toHaveLength(64);
    }
  });

  it('returns null for invalid JSON', () => {
    expect(parseMeshcomExtUdp('not-json')).toBeNull();
    expect(parseMeshcomExtUdp('{"type":"msg"}')).toBeNull();
  });

  it.each([
    '{"type":"ack","msg_id":"0A1B2C3D","status":1,"from":"OE1ABC-1","via":"udp"}',
    '{"type":"ack","msg_id":"0A1B2C3D","status":0,"via":"udp"}',
    '{"type":"msgid","msg_id":"0A1B2C3D","dst":"OE1ABC","ref":"r1"}',
    '{"type":"reg","q":"SN"}',
  ])('ignores v4.41a status/register datagrams it does not consume: %s', (raw) => {
    expect(parseMeshcomExtUdp(raw)).toBeNull();
  });
});
