/** MeshCore path-hash collision analysis over known repeater/room public keys. */
export interface MeshcorePathHashContact {
  nodeId: number;
  name: string;
  publicKey: Uint8Array;
}

export interface MeshcorePathHashCollisionMember {
  nodeId: number;
  name: string;
  /** Shortest 1–4 byte prefix unique among the analyzed contacts; null if even 4 bytes collide. */
  shortestUniquePrefixLength: number | null;
}

export interface MeshcorePathHashCollisionGroup {
  prefix: string;
  members: MeshcorePathHashCollisionMember[];
}

export interface MeshcorePathHashCollisionLength {
  length: number;
  groups: MeshcorePathHashCollisionGroup[];
}

export interface MeshcorePathHashCollisionReport {
  considered: number;
  ignoredMissingKey: number;
  ignoredInvalidKey: number;
  lengths: MeshcorePathHashCollisionLength[];
}

const MESHCORE_PATH_HASH_LENGTHS = [1, 2, 3, 4] as const;

function hexPrefix(key: Uint8Array, bytes: number): string {
  return Array.from(key.slice(0, bytes))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Group repeater/room contacts by shared path-hash prefixes for each supported byte width.
 * Input order does not matter; contacts with the same node id are merged once. This is a
 * read-only display aid and never changes radio settings or route matching.
 */
export function findMeshcorePathHashCollisions(input: {
  contacts: readonly MeshcorePathHashContact[];
  totalContacts?: number;
  lengths?: readonly number[];
}): MeshcorePathHashCollisionReport {
  const byNode = new Map<number, MeshcorePathHashContact>();
  let ignoredInvalidKey = 0;
  let ignoredMissingKey = 0;
  for (const contact of input.contacts) {
    if (contact.nodeId <= 0) continue;
    if (contact.publicKey.length === 0) {
      ignoredMissingKey += 1;
      continue;
    }
    if (contact.publicKey.length !== 32) {
      ignoredInvalidKey += 1;
      continue;
    }
    if (!byNode.has(contact.nodeId)) byNode.set(contact.nodeId, contact);
  }
  const contacts = [...byNode.values()];
  const lengths = [...new Set(input.lengths ?? MESHCORE_PATH_HASH_LENGTHS)]
    .filter((length) => Number.isInteger(length) && length >= 1 && length <= 4)
    .toSorted((a, b) => a - b);
  const countsByLength = new Map<number, Map<string, number>>();
  for (const length of MESHCORE_PATH_HASH_LENGTHS) {
    const counts = new Map<string, number>();
    for (const contact of contacts) {
      const prefix = hexPrefix(contact.publicKey, length);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
    countsByLength.set(length, counts);
  }
  const shortestUnique = (contact: MeshcorePathHashContact): number | null => {
    for (let length = 1; length <= 4; length += 1) {
      if ((countsByLength.get(length)?.get(hexPrefix(contact.publicKey, length)) ?? 0) === 1) {
        return length;
      }
    }
    return null;
  };
  const reportLengths: MeshcorePathHashCollisionLength[] = lengths.map((length) => {
    const groups = new Map<string, MeshcorePathHashContact[]>();
    for (const contact of contacts) {
      const prefix = hexPrefix(contact.publicKey, length);
      const members = groups.get(prefix) ?? [];
      members.push(contact);
      groups.set(prefix, members);
    }
    return {
      length,
      groups: [...groups.entries()]
        .filter(([, members]) => members.length > 1)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([prefix, members]) => ({
          prefix,
          members: members
            .toSorted((a, b) => a.name.localeCompare(b.name) || a.nodeId - b.nodeId)
            .map((contact) => ({
              nodeId: contact.nodeId,
              name: contact.name,
              shortestUniquePrefixLength: shortestUnique(contact),
            })),
        })),
    };
  });
  return {
    considered: contacts.length,
    ignoredMissingKey,
    ignoredInvalidKey,
    lengths: reportLengths,
  };
}
