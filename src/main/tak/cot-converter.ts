import type { MeshNode } from '../../renderer/lib/types';
import type { MeshProtocol } from '../../shared/meshProtocol';
import type { TakRelayExtras, TakUnitStyle } from '../../shared/tak-types';
import { MS_PER_SECOND } from '../../shared/timeConstants';
import { escapeXml } from '../../shared/xmlEscape';
import { advertisedTakStyle } from './advertised-style';

/*
 * Events are written bare, with no `<?xml ...?>` declaration. A TAK stream is a run of
 * `<event>` elements, and a declaration is only legal at the very start of an XML document:
 * ATAK parsed the first event on a connection and dropped every later one.
 */

/** ATAK hides an event this long after it was sent unless a newer one arrives. */
export const COT_STALE_MS = 10 * 60 * 1000;

/** Bounds on a tracker's own stale window (`stale_sec`). */
const MIN_TRACKER_STALE_MS = 30 * 1000;
const MAX_TRACKER_STALE_MS = 60 * 60 * 1000;

/**
 * CoT uid prefix per protocol. Node ids from the three protocols share one uint32 space,
 * so the prefix keeps a MeshCore node and a Meshtastic node with the same id apart in ATAK.
 */
const COT_UID_PREFIX: Record<MeshProtocol, string> = {
  meshtastic: 'MESH-',
  meshcore: 'MC-',
  reticulum: 'RN-',
  meshcom: 'CM-',
};

/** Every uid prefix this app writes; inbound CoT with one of these is our own node echoed back. */
export const COT_UID_PREFIXES: readonly string[] = Object.values(COT_UID_PREFIX);

/**
 * `<contact endpoint>` saying a contact is reached through the server connection. ATAK only
 * offers chat with a contact that has one.
 */
export const COT_CHAT_ENDPOINT = '*:-1:stcp';

const MESH_NODE_UID_RE = /^(MESH|MC|RN|CM)-([1-9]\d{0,9})$/;
const PROTOCOL_BY_PREFIX: Record<string, MeshProtocol> = {
  MESH: 'meshtastic',
  MC: 'meshcore',
  RN: 'reticulum',
  CM: 'meshcom',
};

/** The mesh node a marker uid (`MC-123`) names, or null for any other uid. */
export function parseMeshNodeUid(uid: string): { protocol: MeshProtocol; nodeId: number } | null {
  const m = MESH_NODE_UID_RE.exec(uid);
  if (!m) return null;
  const nodeId = Number(m[2]);
  if (nodeId > 0xffffffff) return null;
  return { protocol: PROTOCOL_BY_PREFIX[m[1]], nodeId };
}

const PROTOCOL_LABEL: Record<MeshProtocol, string> = {
  meshtastic: 'Meshtastic',
  meshcore: 'MeshCore',
  reticulum: 'Reticulum',
  meshcom: 'MeshCom',
};

/**
 * Meshtastic nodes advertise a 4-char short name, which fits an ATAK callsign. MeshCore and
 * Reticulum nodes usually leave short_name empty and carry the advert/display name in long_name.
 */
const CALLSIGN_FIELD: Record<MeshProtocol, 'short_name' | 'long_name'> = {
  meshtastic: 'short_name',
  meshcore: 'long_name',
  reticulum: 'long_name',
  meshcom: 'long_name',
};

export type CotRelayNode = MeshNode & TakRelayExtras;

export interface CotRenderOptions {
  /** Overrides the style the node advertises. */
  style?: TakUnitStyle;
  /** Overrides the callsign derived from the node's names. */
  callsign?: string;
  /** Make the marker a contact ATAK can message ({@link COT_CHAT_ENDPOINT}). */
  chatEndpoint?: boolean;
  nowMs?: number;
}

/** The uid a node is sent under; also the identity main caches it by. */
export function cotUidFor(node: { node_id: number; uid?: string }, protocol: MeshProtocol): string {
  return node.uid ?? `${COT_UID_PREFIX[protocol]}${node.node_id}`;
}

/** The callsign a node is labelled with before any filter strips it. */
export function cotCallsignFor(node: CotRelayNode, protocol: MeshProtocol): string {
  return node[CALLSIGN_FIELD[protocol]] || String(node.node_id);
}

/** Feeds report last_heard in seconds (MeshCore, Reticulum) or milliseconds (MQTT). */
function lastHeardMs(lastHeard: number | undefined, nowMs: number): number | undefined {
  if (lastHeard == null || !Number.isFinite(lastHeard) || lastHeard <= 0) return undefined;
  const ms = lastHeard > 1e12 ? lastHeard : lastHeard * 1000;
  return Math.min(ms, nowMs);
}

function hopsOf(node: CotRelayNode): number | undefined {
  const hops = node.hops_away ?? node.hops;
  return hops != null && Number.isInteger(hops) && hops >= 0 ? hops : undefined;
}

/** ATAK reads `<color argb>` as a signed 32-bit integer. */
function hexToArgb(hex: string): number | undefined {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return undefined;
  return 0xff000000 | parseInt(m[1], 16) | 0;
}

/**
 * The `<detail>` elements a unit style adds after `<contact>`: team and role, colour, and icon.
 * Markers and companions' 0, 0 contacts use the same, so both look as the unit filters say.
 */
export function cotStyleDetail(style: TakUnitStyle): string {
  let detail = '';
  if (style.group || style.role) {
    const name = style.group ? ` name="${escapeXml(style.group)}"` : '';
    const role = style.role ? ` role="${escapeXml(style.role)}"` : '';
    detail += `<__group${name}${role}/>`;
  }
  const argb = style.color ? hexToArgb(style.color) : undefined;
  if (argb != null) detail += `<color argb="${argb}"/>`;
  if (style.iconsetPath) detail += `<usericon iconsetpath="${escapeXml(style.iconsetPath)}"/>`;
  return detail;
}

function heardRemarks(node: CotRelayNode, protocol: MeshProtocol, heardMs?: number): string {
  const parts: string[] = [];
  if (node.long_name) parts.push(node.long_name);
  const viaMqtt =
    node.source === 'mqtt' || node.heard_via_mqtt_only === true || Boolean(node.via_mqtt);
  parts.push(`Heard via ${PROTOCOL_LABEL[protocol]} ${viaMqtt ? 'MQTT' : 'RF'}`);
  const hops = hopsOf(node);
  if (hops != null) parts.push(hops === 0 ? 'direct' : `${hops} hop${hops === 1 ? '' : 's'}`);
  if (heardMs != null) parts.push(`last heard ${new Date(heardMs).toISOString()}`);
  return parts.join(' | ');
}

function staleWindowMs(node: CotRelayNode): number {
  const s = node.stale_sec;
  if (s == null || !Number.isFinite(s) || s <= 0) return COT_STALE_MS;
  return Math.min(Math.max(s * 1000, MIN_TRACKER_STALE_MS), MAX_TRACKER_STALE_MS);
}

function finite(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

/** Event type an EUD sends as a keepalive when its streaming connection is quiet. */
export const COT_PING_TYPE = 't-x-c-t';
/** Reply type; the uid is the one TAK Server answers with. */
const COT_PONG_TYPE = 't-x-c-t-r';
const COT_PONG_UID = 'takPong';
const COT_PONG_STALE_MS = 20 * MS_PER_SECOND;

/**
 * Keepalive reply to a client ping. ATAK, iTAK and WinTAK drop and redial a streaming
 * connection that delivers nothing for a few tens of seconds, so a quiet mesh needs this.
 */
export function cotPongEvent(nowMs: number = Date.now()): string {
  const time = new Date(nowMs).toISOString();
  const stale = new Date(nowMs + COT_PONG_STALE_MS).toISOString();
  return (
    `<event version="2.0" uid="${COT_PONG_UID}" type="${COT_PONG_TYPE}"` +
    ` time="${time}" start="${time}" stale="${stale}" how="h-g-i-g-o">` +
    `<point lat="0" lon="0" hae="0" ce="9999999" le="9999999"/>` +
    `</event>`
  );
}

/** Standard CoT delete (`t-x-d-d`) telling TAK clients to remove the marker with `targetUid`. */
export function cotDeleteEvent(targetUid: string, nowMs: number = Date.now()): string {
  const time = new Date(nowMs).toISOString();
  const stale = new Date(nowMs + COT_STALE_MS).toISOString();
  const target = escapeXml(targetUid);
  return (
    `<event version="2.0" uid="${target}-delete-${nowMs}" type="t-x-d-d"` +
    ` time="${time}" start="${time}" stale="${stale}" how="h-g-i-g-o">` +
    `<point lat="0" lon="0" hae="9999999" ce="9999999" le="9999999"/>` +
    `<detail><link uid="${target}" relation="none" type="none"/><__forcedelete/></detail>` +
    `</event>`
  );
}

/**
 * CoT for a relayed node. `time` is when we send it, `start` is when we last heard the node, and
 * `stale` is when ATAK should drop it without a refresh. Returns null without a position.
 */
export function meshNodeToCot(
  node: CotRelayNode,
  protocol: MeshProtocol = 'meshtastic',
  opts: CotRenderOptions = {},
): string | null {
  if (!finite(node.latitude) || !finite(node.longitude)) return null;

  const now = opts.nowMs ?? Date.now();
  const heardMs = lastHeardMs(node.last_heard, now);
  const time = new Date(now).toISOString();
  const start = new Date(heardMs ?? now).toISOString();
  const stale = new Date(now + staleWindowMs(node)).toISOString();
  const style = opts.style ?? advertisedTakStyle(node, protocol);
  const hae = finite(node.altitude) ? node.altitude : 0;
  const uid = escapeXml(cotUidFor(node, protocol));
  const callsign = escapeXml(opts.callsign || cotCallsignFor(node, protocol));
  const remarks = escapeXml(heardRemarks(node, protocol, heardMs));
  const battery = finite(node.battery) ? node.battery : 0;

  const endpoint = opts.chatEndpoint ? ` endpoint="${COT_CHAT_ENDPOINT}"` : '';
  let detail = `<contact callsign="${callsign}"${endpoint}/>`;
  detail += cotStyleDetail(style);
  detail += `<status battery="${battery}"/>`;
  if (finite(node.speed) || finite(node.course)) {
    const course = finite(node.course) ? ` course="${node.course}"` : '';
    const speed = finite(node.speed) ? ` speed="${node.speed}"` : '';
    detail += `<track${course}${speed}/>`;
  }
  detail += `<remarks>${remarks}</remarks>`;

  return (
    `<event version="2.0" uid="${uid}" type="${escapeXml(style.cotType)}"` +
    ` time="${time}" start="${start}" stale="${stale}" how="m-g">` +
    `<point lat="${node.latitude}" lon="${node.longitude}"` +
    ` hae="${hae}" ce="9999999" le="9999999"/>` +
    `<detail>${detail}</detail>` +
    `</event>`
  );
}
