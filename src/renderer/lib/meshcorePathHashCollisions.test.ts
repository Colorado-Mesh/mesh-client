import { describe, expect, it } from 'vitest';

import { findMeshcorePathHashCollisions } from './meshcorePathHashCollisions';

function key(firstBytes: number[]): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set(firstBytes);
  return bytes;
}

function contact(nodeId: number, name: string, firstBytes: number[]) {
  return { nodeId, name, publicKey: key(firstBytes) };
}

describe('findMeshcorePathHashCollisions', () => {
  it('reports one-byte collisions and shortest distinguishing prefixes', () => {
    const report = findMeshcorePathHashCollisions({
      contacts: [
        contact(1, 'North', [0xaa, 0x10]),
        contact(2, 'South', [0xaa, 0x20]),
        contact(3, 'West', [0xbb, 0x10]),
      ],
    });
    const oneByte = report.lengths.find((entry) => entry.length === 1);
    expect(oneByte?.groups).toEqual([
      {
        prefix: 'aa',
        members: [
          { nodeId: 1, name: 'North', shortestUniquePrefixLength: 2 },
          { nodeId: 2, name: 'South', shortestUniquePrefixLength: 2 },
        ],
      },
    ]);
    expect(report.lengths.find((entry) => entry.length === 2)?.groups).toEqual([]);
    expect(report.considered).toBe(3);
  });

  it('reports deeper collisions when two keys share two bytes', () => {
    const report = findMeshcorePathHashCollisions({
      contacts: [
        contact(1, 'A', [0xaa, 0xbb, 0x01]),
        contact(2, 'B', [0xaa, 0xbb, 0x02]),
        contact(3, 'C', [0xaa, 0xbb, 0x03]),
      ],
    });
    expect(report.lengths.find((entry) => entry.length === 1)?.groups).toHaveLength(1);
    const twoByte = report.lengths.find((entry) => entry.length === 2);
    expect(twoByte?.groups[0]?.prefix).toBe('aabb');
    expect(twoByte?.groups[0]?.members.map((member) => member.shortestUniquePrefixLength)).toEqual([
      3, 3, 3,
    ]);
  });

  it('handles deep collisions that need more than four bytes', () => {
    const report = findMeshcorePathHashCollisions({
      contacts: [contact(1, 'A', [1, 2, 3, 4, 5]), contact(2, 'B', [1, 2, 3, 4, 6])],
    });
    for (const length of report.lengths) {
      expect(
        length.groups[0]?.members.every((member) => member.shortestUniquePrefixLength === null),
      ).toBe(true);
    }
  });

  it('ignores contacts without a valid key and merges duplicate node ids', () => {
    const report = findMeshcorePathHashCollisions({
      contacts: [
        contact(1, 'A', [0xaa, 1]),
        contact(1, 'A duplicate', [0xaa, 1]),
        { nodeId: 2, name: 'No key', publicKey: new Uint8Array() },
        { nodeId: 3, name: 'Short key', publicKey: new Uint8Array(4) },
      ],
    });
    expect(report.considered).toBe(1);
    expect(report.ignoredMissingKey).toBe(1);
    expect(report.ignoredInvalidKey).toBe(1);
    expect(report.lengths.every((entry) => entry.groups.length === 0)).toBe(true);
  });

  it('computes shortestUnique across all widths even when custom lengths are requested', () => {
    const report = findMeshcorePathHashCollisions({
      contacts: [contact(1, 'A', [0xaa, 0xbb, 0x01]), contact(2, 'B', [0xaa, 0xbb, 0x02])],
      lengths: [2, 1],
    });
    expect(report.lengths.map((entry) => entry.length)).toEqual([1, 2]);
    expect(report.lengths[1]?.groups[0]?.members.map((m) => m.shortestUniquePrefixLength)).toEqual([
      3, 3,
    ]);
  });
});
