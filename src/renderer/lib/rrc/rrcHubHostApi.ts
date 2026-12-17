/** Renderer helpers for local RRC hub hosting (`/api/v1/rrc/hub/*`). */

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import type {
  RrcHubAuditResponse,
  RrcHubBansResponse,
  RrcHubConfig,
  RrcHubModerationRequest,
  RrcHubModerationResponse,
  RrcHubPeopleResponse,
  RrcHubRoomRow,
  RrcHubRoomsResponse,
  RrcHubStatusResponse,
} from '@/shared/rrcHub-types';

function failed(
  e: unknown,
): RrcHubStatusResponse &
  RrcHubRoomsResponse &
  RrcHubPeopleResponse &
  RrcHubBansResponse &
  RrcHubAuditResponse &
  RrcHubModerationResponse {
  return { ok: false, error: errLikeToLogString(e) };
}

export type LocalRrcHubHostState = 'local-running' | 'local-stopped' | 'remote';

export async function getRrcHubStatus(): Promise<RrcHubStatusResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.getStatus();
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

/**
 * Classify a destination hash against the hub hosted by this sidecar.
 * `local-running` can bypass network transport/path discovery; `local-stopped` should defer.
 */
export async function resolveLocalRrcHubHostState(hubHash: string): Promise<LocalRrcHubHostState> {
  const target = hubHash.trim().toLowerCase();
  if (!target) return 'remote';
  const res = await getRrcHubStatus();
  const hostDest = res.hub?.destination_hash?.trim().toLowerCase();
  if (!res.ok || !hostDest || hostDest !== target) return 'remote';
  return res.hub?.running ? 'local-running' : 'local-stopped';
}

export async function updateRrcHubConfig(config: RrcHubConfig): Promise<RrcHubStatusResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.updateConfig(config);
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

export async function setRrcHubEnabled(enabled: boolean): Promise<RrcHubStatusResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.setEnabled(enabled);
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

export async function announceRrcHubNow(): Promise<RrcHubStatusResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.announceNow();
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

export async function regenerateRrcHubIdentity(): Promise<RrcHubStatusResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.regenerateIdentity();
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

export async function listRrcHubRooms(): Promise<RrcHubRoomsResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.listRooms();
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

export async function upsertRrcHubRoom(
  room: RrcHubRoomRow & { create_only?: boolean },
): Promise<RrcHubRoomsResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.upsertRoom(room);
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

export async function deleteRrcHubRoom(name: string): Promise<RrcHubRoomsResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.deleteRoom(name);
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] catch:', e);
    return failed(e);
  }
}

/** Map stable sidecar error codes to i18n keys (unknown errors use the action fallback). */
export function rrcHubErrorKey(error: string | null | undefined, fallbackKey: string): string {
  const raw = (error ?? '').trim();
  if (!raw) return fallbackKey;
  const known: Record<string, string> = {
    'RRC hub requires live rns-stack sidecar': 'rrcHub.errors.requiresLiveStack',
    hub_name_required: 'rrcHub.errors.hubNameRequired',
    hub_name_invalid: 'rrcHub.errors.hubNameInvalid',
    greeting_too_large: 'rrcHub.errors.greetingTooLarge',
    greeting_invalid: 'rrcHub.errors.greetingInvalid',
    invalid_identity_hash: 'rrcHub.errors.invalidIdentityHash',
    'invalid_identity_hash: trusted': 'rrcHub.errors.invalidIdentityHash',
    'invalid_identity_hash: banned': 'rrcHub.errors.invalidIdentityHash',
    'invalid_identity_hash: founder': 'rrcHub.errors.invalidIdentityHash',
    'invalid_identity_hash: invited': 'rrcHub.errors.invalidIdentityHash',
    'too_many_entries: trusted': 'rrcHub.errors.tooManyEntries',
    'too_many_entries: banned': 'rrcHub.errors.tooManyEntries',
    'too_many_entries: invited': 'rrcHub.errors.tooManyEntries',
    room_name_empty: 'rrcHub.errors.roomNameRequired',
    room_name_invalid: 'rrcHub.errors.roomNameInvalid',
    room_name_too_long: 'rrcHub.errors.roomNameTooLong',
    room_not_found: 'rrcHub.errors.roomNotFound',
    room_exists: 'rrcHub.errors.roomExists',
    too_many_rooms: 'rrcHub.errors.tooManyRooms',
    room_key_invalid: 'rrcHub.errors.roomKeyInvalid',
    topic_invalid: 'rrcHub.errors.topicInvalid',
    max_resource_bytes_out_of_range: 'rrcHub.errors.numberOutOfRange',
    max_pending_resource_expectations_out_of_range: 'rrcHub.errors.numberOutOfRange',
    'RRC hub is not running': 'rrcHub.errors.notRunning',
    'RRC hub is already running': 'rrcHub.errors.alreadyRunning',
    target_not_connected: 'rrcHub.errors.targetNotConnected',
    target_not_in_room: 'rrcHub.errors.targetNotInRoom',
    identity_is_banned: 'rrcHub.errors.identityIsBanned',
    identity_is_server_operator: 'rrcHub.errors.identityIsServerOperator',
    identity_is_room_banned: 'rrcHub.errors.identityIsRoomBanned',
    cannot_deop_founder: 'rrcHub.errors.cannotDeopFounder',
    cannot_ban_founder: 'rrcHub.errors.cannotBanFounder',
    room_name_required: 'rrcHub.errors.roomNameRequired',
    ban_reason_invalid: 'rrcHub.errors.banReasonInvalid',
    ban_duration_invalid: 'rrcHub.errors.banDurationInvalid',
    unknown_moderation_action: 'rrcHub.errors.unknownModerationAction',
  };
  if (known[raw]) return known[raw];
  if (raw.endsWith('_out_of_range')) return 'rrcHub.errors.numberOutOfRange';
  if (raw.includes('not running') || raw.includes('Reticulum sidecar is not running')) {
    return 'rrcHub.errors.sidecarNotRunning';
  }
  if (raw.startsWith('room name too long')) return 'rrcHub.errors.roomNameTooLong';
  if (raw.startsWith('moderation_state_uncertain')) {
    return 'rrcHub.errors.moderationUncertain';
  }
  return fallbackKey;
}

export async function listRrcHubPeople(query: string): Promise<RrcHubPeopleResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.listPeople(query);
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] people catch:', e);
    return failed(e);
  }
}

export async function listRrcHubBans(): Promise<RrcHubBansResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.listBans();
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] bans catch:', e);
    return failed(e);
  }
}

export async function listRrcHubAudit(): Promise<RrcHubAuditResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.listAudit();
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] audit catch:', e);
    return failed(e);
  }
}

export async function clearRrcHubAudit(): Promise<RrcHubAuditResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.clearAudit();
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] audit clear catch:', e);
    return failed(e);
  }
}

export async function moderateRrcHub(
  request: RrcHubModerationRequest,
): Promise<RrcHubModerationResponse> {
  try {
    return await window.electronAPI.reticulum.rrcHub.moderate(request);
  } catch (e) {
    console.debug('[renderer/lib/rrc/rrcHubHostApi] moderate catch:', e);
    return failed(e);
  }
}
