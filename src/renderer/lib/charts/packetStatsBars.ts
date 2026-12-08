export interface PacketStatsCounts {
  sent: number;
  recv: number;
  nSentFlood: number;
  nSentDirect: number;
  nRecvFlood: number;
  nRecvDirect: number;
}

export interface PacketSentRecvBar {
  key: 'sent' | 'recv';
  value: number;
}

export interface PacketFloodDirectRow {
  key: 'flood' | 'direct';
  sent: number;
  recv: number;
}

function count(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

/** Sent and received totals for the packet-stats comparison. */
export function packetSentRecvBars(stats: PacketStatsCounts): PacketSentRecvBar[] {
  return [
    { key: 'sent', value: count(stats.sent) },
    { key: 'recv', value: count(stats.recv) },
  ];
}

/** Flood and direct counts split by direction. */
export function packetFloodDirectRows(stats: PacketStatsCounts): PacketFloodDirectRow[] {
  return [
    { key: 'flood', sent: count(stats.nSentFlood), recv: count(stats.nRecvFlood) },
    { key: 'direct', sent: count(stats.nSentDirect), recv: count(stats.nRecvDirect) },
  ];
}
