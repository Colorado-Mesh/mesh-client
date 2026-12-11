/** MeshCore contact tuple shared in a chat message: `<64-hex-public-key>:<type 1-4>:<name>`. */
const MESHCORE_CONTACT_KEY_HEX = 64;
const MESHCORE_CONTACT_NAME_MAX = 31;
const MESHCORE_CONTACT_TUPLE_MAX = 4;

export type MeshcoreContactType = 1 | 2 | 3 | 4;

export interface MeshcoreContactTuple {
  publicKeyHex: string;
  type: MeshcoreContactType;
  name: string;
}

function hexValue(char: string): number {
  if (char >= '0' && char <= '9') return char.charCodeAt(0) - 48;
  if (char >= 'a' && char <= 'f') return char.charCodeAt(0) - 87;
  if (char >= 'A' && char <= 'F') return char.charCodeAt(0) - 55;
  return -1;
}

function isMeshcoreContactKeyHex(value: string): boolean {
  if (value.length !== MESHCORE_CONTACT_KEY_HEX) return false;
  for (const char of value) if (hexValue(char) < 0) return false;
  return true;
}

function parseAt(text: string, start: number): (MeshcoreContactTuple & { end: number }) | null {
  if (text[start] !== '<') return null;
  const keyStart = start + 1;
  const keyEnd = keyStart + MESHCORE_CONTACT_KEY_HEX;
  if (keyEnd + 4 > text.length) return null;
  const key = text.slice(keyStart, keyEnd);
  if (!isMeshcoreContactKeyHex(key)) return null;
  if (text[keyEnd] !== ':' || text[keyEnd + 2] !== ':') return null;
  const typeChar = text[keyEnd + 1];
  if (!typeChar || typeChar < '1' || typeChar > '4') return null;
  const nameStart = keyEnd + 3;
  let nameEnd = nameStart;
  while (nameEnd < text.length && text[nameEnd] !== '>') {
    if (text[nameEnd] === '<' || nameEnd - nameStart >= MESHCORE_CONTACT_NAME_MAX) return null;
    nameEnd += 1;
  }
  if (nameEnd >= text.length || nameEnd === nameStart) return null;
  const name = text.slice(nameStart, nameEnd);
  if (!/\S/.test(name)) return null;
  return {
    publicKeyHex: key.toLowerCase(),
    type: Number(typeChar) as MeshcoreContactType,
    name,
    end: nameEnd + 1,
  };
}

/** First valid tuple at or after `from`, with its span in the original text. */
function findContactTuple(
  text: string,
  from = 0,
): { tuple: MeshcoreContactTuple; start: number; end: number } | null {
  for (let index = text.indexOf('<', from); index >= 0; index = text.indexOf('<', index + 1)) {
    const parsed = parseAt(text, index);
    if (parsed) {
      return {
        tuple: {
          publicKeyHex: parsed.publicKeyHex,
          type: parsed.type,
          name: parsed.name,
        },
        start: index,
        end: parsed.end,
      };
    }
  }
  return null;
}

export function findContactTuples(
  text: string,
  limit = MESHCORE_CONTACT_TUPLE_MAX,
): MeshcoreContactTuple[] {
  const out: MeshcoreContactTuple[] = [];
  let from = 0;
  while (out.length < limit) {
    const found = findContactTuple(text, from);
    if (!found) break;
    out.push(found.tuple);
    from = found.end;
  }
  return out;
}

function isSpace(char: string | undefined): boolean {
  return char === ' ' || char === '\t' || char === '\r' || char === '\n';
}

/**
 * Remove contact tuples from display text, collapsing the whitespace left behind.
 * Only the tuples represented as cards are removed so a message with more than the card limit
 * keeps the overflow visible. The stored payload is never rewritten.
 */
export function stripContactTuples(text: string, limit = MESHCORE_CONTACT_TUPLE_MAX): string {
  let out = '';
  let index = 0;
  let stripped = 0;
  while (index < text.length) {
    const at = text.indexOf('<', index);
    if (at < 0) {
      out += text.slice(index);
      break;
    }
    const parsed = stripped < limit ? parseAt(text, at) : null;
    if (!parsed) {
      out += text.slice(index, at + 1);
      index = at + 1;
      continue;
    }
    out += text.slice(index, at);
    // Drop exactly one adjacent space so "hi <..> there" becomes "hi there".
    let cursor = parsed.end;
    if (out.endsWith(' ') && isSpace(text[cursor])) cursor += 1;
    index = cursor;
    stripped += 1;
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

/** MeshCore deep link payload for the existing QR/contact import pipeline. */
export function contactTupleImportUri(tuple: MeshcoreContactTuple): string {
  const params = new URLSearchParams();
  params.set('name', tuple.name);
  params.set('public_key', tuple.publicKeyHex);
  params.set('type', String(tuple.type));
  return `meshcore://contact/add?${params.toString()}`;
}
