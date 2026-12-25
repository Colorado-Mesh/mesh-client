import { array, assert, integer, property, uint8Array } from 'fast-check';
import { describe, expect, it } from 'vitest';

import { meshcoreAnalyzerPacketFields } from './meshcoreAnalyzerPacket';
import { parseMeshCoreRfPacket } from './meshcoreRfPacketParse';
import { decodeMeshCorePathPrefix } from './meshcoreRfPath';

const rawPacket = uint8Array({ minLength: 0, maxLength: 512 });
const rawPacketWithHeaderBytes = array(integer({ min: 0, max: 255 }), {
  minLength: 0,
  maxLength: 512,
}).map((bytes) => Uint8Array.from(bytes));
const RUN_OPTIONS = { numRuns: 300 } as const;

describe('MeshCore RF packet parser properties', () => {
  it('decodeMeshCorePathPrefix rejects malformed input or returns bounded path metadata', async () => {
    await assert(
      property(rawPacket, (raw) => {
        let decoded: ReturnType<typeof decodeMeshCorePathPrefix>;
        try {
          decoded = decodeMeshCorePathPrefix(raw);
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
          return;
        }

        expect(decoded.hops).toBeGreaterThanOrEqual(0);
        expect(decoded.hops).toBeLessThanOrEqual(63);
        expect([1, 2, 3]).toContain(decoded.hashSizeBytes);
        expect(decoded.pathEndOffset).toBeGreaterThanOrEqual(2);
        expect(decoded.pathEndOffset).toBeLessThanOrEqual(raw.length);
        expect(decoded.path.length).toBe(decoded.hops * decoded.hashSizeBytes);
        expect(decoded.path.length).toBeLessThanOrEqual(64);

        if (decoded.transportCodes) {
          expect(decoded.transportCodes).toHaveLength(2);
          for (const code of decoded.transportCodes) {
            expect(Number.isInteger(code)).toBe(true);
            expect(code).toBeGreaterThanOrEqual(0);
            expect(code).toBeLessThanOrEqual(0xffff);
          }
        }
      }),
      RUN_OPTIONS,
    );
  });

  it('parseMeshCoreRfPacket never throws and preserves parsed packet bounds', async () => {
    await assert(
      property(rawPacket, (raw) => {
        const parsed = parseMeshCoreRfPacket(raw);
        expect(typeof parsed.ok).toBe('boolean');

        if (!parsed.ok) {
          expect(parsed.reason.length).toBeGreaterThan(0);
          return;
        }

        expect(parsed.pathEndOffset).toBeGreaterThanOrEqual(2);
        expect(parsed.pathEndOffset).toBeLessThanOrEqual(raw.length);
        expect(parsed.innerPayload.length).toBe(raw.length - parsed.pathEndOffset);
        expect(parsed.hopCount).toBeGreaterThanOrEqual(0);
        expect(parsed.hopCount).toBeLessThanOrEqual(63);
        expect([1, 2, 3]).toContain(parsed.pathHashSizeBytes);
        expect(parsed.pathBytes.length).toBe(parsed.hopCount * parsed.pathHashSizeBytes);
        expect(parsed.messageFingerprintHex).toMatch(/^[0-9A-F]{8}$/);
        expect(parsed.structure.routeTypeString).toBe(parsed.routeTypeString);
        expect(parsed.structure.payloadTypeString).toBe(parsed.payloadTypeString);

        for (const segment of [...parsed.structure.segments, ...parsed.structure.payloadSegments]) {
          expect(Number.isInteger(segment.startByte)).toBe(true);
          expect(Number.isInteger(segment.endByte)).toBe(true);
          expect(segment.startByte).toBeGreaterThanOrEqual(0);
          expect(segment.startByte).toBeLessThanOrEqual(raw.length);
          expect(segment.endByte).toBeGreaterThanOrEqual(0);
          expect(segment.endByte).toBeLessThanOrEqual(raw.length);
        }

        if (parsed.advert) {
          expect(parsed.advert.publicKey.length).toBe(32);
          expect(parsed.advert.signature.length).toBe(64);
          expect(parsed.advert.timestampSec).toBeGreaterThanOrEqual(0);
          expect(parsed.advert.timestampSec).toBeLessThanOrEqual(0xffffffff);
          if (parsed.advert.latitudeDeg !== null) {
            expect(Number.isFinite(parsed.advert.latitudeDeg)).toBe(true);
          }
          if (parsed.advert.longitudeDeg !== null) {
            expect(Number.isFinite(parsed.advert.longitudeDeg)).toBe(true);
          }
        }
      }),
      RUN_OPTIONS,
    );
  });

  it('meshcoreAnalyzerPacketFields never throws and keeps field lengths coherent', async () => {
    await assert(
      property(rawPacketWithHeaderBytes, (raw) => {
        const fields = meshcoreAnalyzerPacketFields(raw);
        if (fields === null) return;

        expect(fields.len).toBe(raw.length);
        expect(fields.packetType).toBeGreaterThanOrEqual(0);
        expect(fields.packetType).toBeLessThanOrEqual(15);
        expect(['F', 'D', 'T']).toContain(fields.route);
        expect(fields.payloadLen).toBeGreaterThanOrEqual(0);
        expect(fields.payloadLen).toBeLessThanOrEqual(raw.length);
        expect(fields.hashInput.length).toBe(fields.payloadLen + (fields.packetType === 9 ? 3 : 1));
        expect(fields.hashInput[0]).toBe(fields.packetType);
        if (fields.route === 'D') {
          expect(typeof fields.path).toBe('string');
        } else {
          expect(fields.path).toBeUndefined();
        }
      }),
      RUN_OPTIONS,
    );
  });
});
