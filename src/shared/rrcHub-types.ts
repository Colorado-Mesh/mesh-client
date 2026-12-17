/** Shared types for the local RRC hub (`/api/v1/rrc/hub/*`). */

export interface RrcHubConfig {
  enabled: boolean;
  hub_name: string;
  greeting: string | null;
  announce_on_start: boolean;
  announce_period_s: number;
  trusted_identities: string[];
  banned_identities: string[];
  room_registry_prune_after_s: number;
  room_registry_prune_interval_s: number;
  room_invite_timeout_s: number;
  include_joined_member_list: boolean;
  max_nick_bytes: number;
  max_rooms_per_session: number;
  max_room_name_bytes: number;
  max_msg_body_bytes: number;
  rate_limit_msgs_per_minute: number;
  ping_interval_s: number;
  ping_timeout_s: number;
  enable_resource_transfer: boolean;
  max_resource_bytes: number;
  max_pending_resource_expectations: number;
  resource_expectation_ttl_s: number;
}

export interface RrcHubStats {
  bytes_in: number;
  bytes_out: number;
  pkts_in: number;
  pkts_bad: number;
  rate_limited: number;
  errors_sent: number;
  joins: number;
  parts: number;
  msgs_forwarded: number;
  notices_forwarded: number;
  actions_forwarded: number;
  pings_in: number;
  pongs_in: number;
  pings_out: number;
  pongs_out: number;
  announces: number;
  resources_sent: number;
  resources_received: number;
  resources_rejected: number;
  resource_bytes_sent: number;
  resource_bytes_received: number;
}

export interface RrcHubClientCounts {
  total: number;
  identified: number;
  welcomed: number;
}

export interface RrcHubActiveMember {
  identity_hash: string | null;
  nickname: string | null;
}

export interface RrcHubActiveRoom {
  name: string;
  topic: string | null;
  registered: boolean;
  moderated: boolean;
  invite_only: boolean;
  topic_ops_only: boolean;
  no_outside_msgs: boolean;
  private: boolean;
  member_count: number;
  members: RrcHubActiveMember[];
}

export interface RrcHubRoomSummary {
  total: number;
  memberships: number;
  active: RrcHubActiveRoom[];
}

export interface RrcHubStatus {
  enabled: boolean;
  running: boolean;
  destination_hash: string | null;
  identity_hash: string | null;
  hub_name: string;
  started_at_ms: number | null;
  last_error: string | null;
  config: RrcHubConfig;
  stats: RrcHubStats;
  clients: RrcHubClientCounts;
  rooms: RrcHubRoomSummary;
}

export interface RrcHubRoomConfig {
  founder: string | null;
  topic: string | null;
  moderated: boolean;
  invite_only: boolean;
  topic_ops_only: boolean;
  no_outside_msgs: boolean;
  private: boolean;
  key: string | null;
  operators: string[];
  voiced: string[];
  bans: string[];
  invited: Record<string, number>;
  last_used_ts: number | null;
}

export interface RrcHubRoomRow extends RrcHubRoomConfig {
  name: string;
}

export interface RrcHubStatusResponse {
  ok: boolean;
  hub?: RrcHubStatus;
  error?: string;
}

export interface RrcHubRoomsResponse {
  ok: boolean;
  rooms?: RrcHubRoomRow[];
  error?: string;
}

export interface RrcHubBanRecord {
  identity_hash: string;
  room: string | null;
  reason: string | null;
  created_at_ms: number;
  expires_at_ms: number | null;
  created_by: string | null;
}

export interface RrcHubAuditEntry {
  id: number;
  timestamp_ms: number;
  actor: string;
  action: string;
  target_hash: string | null;
  room: string | null;
  reason: string | null;
  expires_at_ms: number | null;
}

export interface RrcHubPersonRoomRole {
  room: string;
  founder: boolean;
  operator: boolean;
  voiced: boolean;
  member: boolean;
}

export interface RrcHubPerson {
  identity_hash: string;
  nickname: string | null;
  nicknames: string[];
  rooms: string[];
  server_operator: boolean;
  session_count: number;
  roles: RrcHubPersonRoomRole[];
}

export interface RrcHubPeopleResponse {
  ok: boolean;
  people?: RrcHubPerson[];
  error?: string;
}

export interface RrcHubBansResponse {
  ok: boolean;
  bans?: RrcHubBanRecord[];
  error?: string;
}

export interface RrcHubAuditResponse {
  ok: boolean;
  entries?: RrcHubAuditEntry[];
  error?: string;
}

export interface RrcHubModerationRequest {
  action: string;
  identity_hash: string;
  room?: string | null;
  duration_seconds?: number | null;
  reason?: string | null;
}

export interface RrcHubModerationResponse {
  ok: boolean;
  bans?: RrcHubBanRecord[];
  audit_error?: string | null;
  live_error?: string | null;
  error?: string;
}
