import { useEffect, useRef } from 'react';

import { RETICULUM_LXMF_PAYLOAD_LIMIT } from '@/renderer/lib/chatComposerLimits';
import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import { sendChatOnIdentity } from '@/renderer/lib/sendChatOnIdentity';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import type { MeshProtocol } from '@/shared/meshProtocol';
import {
  type SatellitePanelCommand,
  type SatellitePanelCommandEvent,
  satellitePanelProtocol,
} from '@/shared/satellitePanel';

export interface SatelliteResendHint {
  id?: number;
  storeId?: string;
}

export interface SatellitePanelCommandHandlers {
  selectMapNode: (protocol: MeshProtocol, nodeId: number) => void;
  selectPeer: (peerHash: string) => void;
  loginRoom: (
    nodeId: number,
    password: string,
    opts?: {
      rememberPassword?: boolean;
      forceRelogin?: boolean;
      guestPassword?: string;
      adminPassword?: string;
    },
  ) => Promise<void>;
  cancelRoomLogin: (nodeId: number) => void;
  leaveRoom: (nodeId: number) => Promise<void>;
  postRoom: (nodeId: number, text: string) => Promise<void>;
  sendReaction: (
    protocol: MeshProtocol,
    glyph: string,
    replyId: number,
    channel: number,
  ) => Promise<void> | void;
  resendChat: (protocol: MeshProtocol, hint: SatelliteResendHint) => void;
  openDm: (destinationHash: string) => void;
  openMeshcoreDm: (nodeId: number) => void;
  openGlobalSearch?: () => void;
  openRepeaterOps?: (nodeId: number) => void;
  openRoomServers?: () => void;
  openRmapSettings?: () => void;
  clearRrcHistory?: (hubDestHash: string, room: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function payloadOf(command: SatellitePanelCommand): Record<string, unknown> {
  return isRecord(command.payload) ? command.payload : {};
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffff_ffff
    ? value
    : null;
}

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > max) return null;
  return text;
}

function identityMatches(protocol: MeshProtocol, identityId: unknown): identityId is string {
  return typeof identityId === 'string' && identityId.length > 0 && identityId.length <= 128
    ? identityId === getIdentityIdForProtocol(protocol)
    : false;
}

function logFailure(cause: unknown): void {
  console.warn(
    'mcL1631 [satellite-panel] command failed',
    cause instanceof Error ? cause.message : String(cause),
  );
}

async function refreshReticulumMap(): Promise<void> {
  const [
    { fetchReticulumRmapDiscovered, isReticulumSidecarRunning },
    { useReticulumDiscoveryMapStore },
  ] = await Promise.all([
    import('@/renderer/lib/reticulum/reticulumSidecarReads'),
    import('@/renderer/stores/reticulumDiscoveryMapStore'),
  ]);
  const store = useReticulumDiscoveryMapStore.getState();
  if (!(await isReticulumSidecarRunning())) {
    store.clear();
    return;
  }
  store.setDiscovered(await fetchReticulumRmapDiscovered());
}

async function sendRrc(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  const text = boundedText(payload.text, 2_000);
  if (!hub || !text || !identityMatches('reticulum', payload.identityId)) return;
  const room = typeof payload.room === 'string' ? payload.room.slice(0, 128) : undefined;
  const { rrcSendBounded } = await import('@/renderer/lib/rrc/rrcSendBounded');
  await rrcSendBounded({
    hub_dest_hash: hub,
    room: room && room.length > 0 ? room : undefined,
    body: text,
    type: 'msg',
  });
}

async function leaveRrc(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  const room = boundedText(payload.room, 128);
  if (!hub || !room || !identityMatches('reticulum', payload.identityId)) return;
  await window.electronAPI.reticulum.rrc.part({ hub_dest_hash: hub, room });
}

async function connectRrc(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  if (!hub || !identityMatches('reticulum', payload.identityId)) return;
  const { useRrcSessionStore } = await import('@/renderer/stores/rrcSessionStore');
  const session = useRrcSessionStore.getState();
  const existing = session.sessionsByHub.get(hub);
  if (
    existing?.status === 'active' ||
    existing?.status === 'connecting' ||
    existing?.status === 'awaiting_welcome'
  ) {
    session.setFocusedHub(hub);
    return;
  }
  session.setFocusedHub(hub);
  session.applyStatus('connecting', hub, null);
  const nickname = session.nickname.trim();
  const res = await window.electronAPI.reticulum.rrc.connect({
    dest_hash: hub,
    nickname: nickname || undefined,
  });
  if (!res.ok) {
    session.setError('connect failed', hub);
    const cur = session.sessionsByHub.get(hub);
    if (cur?.status === 'connecting' || cur?.status === 'awaiting_welcome') {
      session.clearHubSession(hub);
    }
  }
}

async function disconnectRrc(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  if (!hub || !identityMatches('reticulum', payload.identityId)) return;
  const { useRrcSessionStore } = await import('@/renderer/stores/rrcSessionStore');
  const session = useRrcSessionStore.getState();
  session.setDisconnectIntent(true, hub);
  const res = await window.electronAPI.reticulum.rrc.disconnect({ dest_hash: hub });
  if (!res.ok) {
    session.setDisconnectIntent(false, hub);
    session.setError('disconnect failed', hub);
    return;
  }
  session.clearHubSession(hub);
}

async function joinRrc(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  const room = boundedText(payload.room, 128);
  if (!hub || !room || !identityMatches('reticulum', payload.identityId)) return;
  const key = typeof payload.key === 'string' ? payload.key.slice(0, 128) : undefined;
  const [{ useRrcSessionStore }, { rrcRoomsMatch }] = await Promise.all([
    import('@/renderer/stores/rrcSessionStore'),
    import('@/renderer/lib/rrcRoomName'),
  ]);
  const session = useRrcSessionStore.getState();
  session.setFocusedHub(hub);
  const existingKey = [...session.rooms.keys()].find((name) => rrcRoomsMatch(name, room));
  if (existingKey) {
    session.setActiveRoom(existingKey, hub);
    return;
  }
  const res = await window.electronAPI.reticulum.rrc.join({
    hub_dest_hash: hub,
    room,
    key: key?.trim() || undefined,
  });
  if (!res.ok) {
    session.setError('join failed', hub);
    return;
  }
  session.setActiveRoom(room, hub);
}

async function selectRrcRoom(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  const room = boundedText(payload.room, 128);
  if (!hub || !room || !identityMatches('reticulum', payload.identityId)) return;
  if (payload.join === true) {
    await joinRrc(payload);
    return;
  }
  const { useRrcSessionStore } = await import('@/renderer/stores/rrcSessionStore');
  const { rrcRoomsMatch } = await import('@/renderer/lib/rrcRoomName');
  const session = useRrcSessionStore.getState();
  session.setFocusedHub(hub);
  const existingKey = [...session.rooms.keys()].find((name) => rrcRoomsMatch(name, room));
  session.setActiveRoom(existingKey ?? room, hub);
}

async function refreshRrcHubs(payload: Record<string, unknown>): Promise<void> {
  if (!identityMatches('reticulum', payload.identityId)) return;
  const { useRrcHubStore } = await import('@/renderer/stores/rrcHubStore');
  await useRrcHubStore.getState().refreshFromSidecar();
}

async function listRrcRooms(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  if (!hub || !identityMatches('reticulum', payload.identityId)) return;
  await window.electronAPI.reticulum.rrc.send({
    hub_dest_hash: hub,
    body: '/list',
    type: 'msg',
  });
}

async function whoRrc(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  const room = boundedText(payload.room, 128);
  if (!hub || !room || !identityMatches('reticulum', payload.identityId)) return;
  const { rrcWhoCommandToken } = await import('@/renderer/lib/rrcRoomName');
  const token = rrcWhoCommandToken(room);
  if (!token) return;
  await window.electronAPI.reticulum.rrc.send({
    hub_dest_hash: hub,
    room,
    body: `/who ${token}`,
    type: 'msg',
  });
}

async function setRrcNickname(payload: Record<string, unknown>): Promise<void> {
  const nickname = boundedText(payload.nickname, 128);
  if (!nickname || !identityMatches('reticulum', payload.identityId)) return;
  const { rrcApplyNicknameChange } = await import('@/renderer/lib/rrc/rrcApplyNickname');
  const applied = await rrcApplyNicknameChange(nickname);
  if (!applied.ok) {
    const { useRrcSessionStore } = await import('@/renderer/stores/rrcSessionStore');
    const hub = boundedText(payload.hubDestHash, 128);
    if (applied.kind === 'hub') {
      useRrcSessionStore
        .getState()
        .setError(applied.message, hub ?? useRrcSessionStore.getState().hubDestHash ?? undefined);
    }
  }
}

async function muteRrc(payload: Record<string, unknown>): Promise<void> {
  const hub = boundedText(payload.hubDestHash, 128);
  const room = boundedText(payload.room, 128);
  if (!hub || !room || !identityMatches('reticulum', payload.identityId)) return;
  const [{ loadMutedViews, notifyMutedViewsChanged }, { saveConversationMutes }, mention] =
    await Promise.all([
      import('@/renderer/lib/chatPanelProtocolStorage'),
      import('@/renderer/lib/conversationMuteStorage'),
      import('@/renderer/lib/rrcMention'),
    ]);
  const key = mention.rrcMuteViewKey(hub, room);
  const before = loadMutedViews('reticulum');
  const after = new Set(before);
  if (mention.isRrcRoomMuted(hub, room, before)) {
    for (const existing of after) {
      if (mention.isRrcRoomMuted(hub, room, new Set([existing]))) after.delete(existing);
    }
  } else {
    after.add(key);
  }
  if (saveConversationMutes('reticulum', before, after)) notifyMutedViewsChanged('reticulum');
}

async function navigateNomad(payload: Record<string, unknown>): Promise<void> {
  const hash = boundedText(payload.hash, 128);
  const path = typeof payload.path === 'string' ? payload.path.slice(0, 512) : '';
  if (!hash || !path || !identityMatches('reticulum', payload.identityId)) return;
  const requestData = isRecord(payload.requestData) ? payload.requestData : undefined;
  const { useNomadPageViewerStore } = await import('@/renderer/stores/nomadPageViewerStore');
  await useNomadPageViewerStore.getState().loadPage(hash, path, {
    requestData: requestData as Record<string, string> | undefined,
  });
}

async function downloadNomad(payload: Record<string, unknown>): Promise<void> {
  const hash = boundedText(payload.hash, 128);
  const path = typeof payload.path === 'string' ? payload.path.slice(0, 512) : '';
  if (!hash || !path || !identityMatches('reticulum', payload.identityId)) return;
  const [{ useNomadNetworkStore }, { downloadNomadFileFromBase64 }] = await Promise.all([
    import('@/renderer/stores/nomadNetworkStore'),
    import('@/renderer/lib/nomad/nomadFileDownload'),
  ]);
  const res = await useNomadNetworkStore.getState().fetchNomadFile(hash, path);
  if (!res.ok || !res.content_base64) return;
  const fileName = res.file_name ?? path.split('/').pop() ?? 'downloaded_file';
  downloadNomadFileFromBase64(fileName, res.content_base64);
}

function dispatchSatelliteCommand(
  event: SatellitePanelCommandEvent,
  handlers: SatellitePanelCommandHandlers,
): void {
  const protocol = satellitePanelProtocol(event.slot);
  const payload = payloadOf(event.command);
  switch (event.command.type) {
    case 'selectNode': {
      const nodeId = positiveInt(payload.nodeId);
      if (protocol && nodeId != null) handlers.selectMapNode(protocol, nodeId);
      return;
    }
    case 'selectPeer': {
      const peerHash = boundedText(payload.peerHash, 128);
      if (peerHash) handlers.selectPeer(peerHash);
      return;
    }
    case 'refreshReticulumMap': {
      if (event.slot !== 'reticulumMap') return;
      void refreshReticulumMap().catch((cause: unknown) => {
        console.warn(
          'mcL1633 [satellite-panel] reticulum map refresh failed',
          cause instanceof Error ? cause.message : String(cause),
        );
      });
      return;
    }
    case 'sendChat': {
      if (!protocol || !event.slot.startsWith('chat:')) return;
      const textLimit = protocol === 'reticulum' ? RETICULUM_LXMF_PAYLOAD_LIMIT : 4_000;
      const text = boundedText(payload.text, textLimit);
      const channel = payload.channel;
      const identityId = payload.identityId;
      if (!text || typeof channel !== 'number' || !Number.isInteger(channel)) return;
      if (typeof identityId !== 'string' || identityId.length === 0 || identityId.length > 128)
        return;
      const identity = useIdentityStore.getState().identities[identityId];
      if (identity?.protocol.type !== protocol) return;
      const destination = positiveInt(payload.destination) ?? undefined;
      const replyRef =
        typeof payload.replyRef === 'number' || typeof payload.replyRef === 'string'
          ? payload.replyRef
          : undefined;
      sendChatOnIdentity(identityId, {
        text,
        channelIndex: channel,
        destination,
        replyTo: replyRef == null ? undefined : String(replyRef).slice(0, 128),
      });
      return;
    }
    case 'reactChat': {
      if (!protocol || !identityMatches(protocol, payload.identityId)) return;
      const glyph = boundedText(payload.glyph, 16);
      const replyId = positiveInt(payload.replyId);
      const channel = payload.channel;
      if (!glyph || replyId == null || typeof channel !== 'number') return;
      void Promise.resolve(handlers.sendReaction(protocol, glyph, replyId, channel)).catch(
        logFailure,
      );
      return;
    }
    case 'resendChat': {
      if (!protocol || !event.slot.startsWith('chat:')) return;
      handlers.resendChat(protocol, {
        id: positiveInt(payload.id) ?? undefined,
        storeId: typeof payload.storeId === 'string' ? payload.storeId.slice(0, 128) : undefined,
      });
      return;
    }
    case 'loginRoom': {
      const nodeId = positiveInt(payload.nodeId);
      const password = typeof payload.password === 'string' ? payload.password.slice(0, 256) : '';
      if (nodeId == null || !identityMatches('meshcore', payload.identityId)) return;
      const guestPassword =
        typeof payload.guestPassword === 'string' ? payload.guestPassword.slice(0, 256) : password;
      void handlers
        .loginRoom(nodeId, password || guestPassword, {
          rememberPassword: payload.rememberPassword === true,
          forceRelogin: payload.forceRelogin === true,
          guestPassword,
          adminPassword:
            typeof payload.adminPassword === 'string' ? payload.adminPassword.slice(0, 256) : '',
        })
        .catch(logFailure);
      return;
    }
    case 'openMeshcoreDm': {
      const nodeId = positiveInt(payload.nodeId);
      if (
        nodeId == null ||
        event.slot !== 'rooms' ||
        !identityMatches('meshcore', payload.identityId)
      )
        return;
      handlers.openMeshcoreDm(nodeId);
      return;
    }
    case 'cancelRoomLogin': {
      const nodeId = positiveInt(payload.nodeId);
      if (nodeId == null || !identityMatches('meshcore', payload.identityId)) return;
      handlers.cancelRoomLogin(nodeId);
      return;
    }
    case 'leaveRoom': {
      const nodeId = positiveInt(payload.nodeId);
      if (nodeId == null || !identityMatches('meshcore', payload.identityId)) return;
      void handlers.leaveRoom(nodeId).catch(logFailure);
      return;
    }
    case 'postRoom': {
      const nodeId = positiveInt(payload.nodeId);
      const text = boundedText(payload.text, 4_000);
      if (nodeId == null || !text || !identityMatches('meshcore', payload.identityId)) return;
      void handlers.postRoom(nodeId, text).catch(logFailure);
      return;
    }
    case 'rrcSend':
      void sendRrc(payload).catch(logFailure);
      return;
    case 'rrcLeave':
      void leaveRrc(payload).catch(logFailure);
      return;
    case 'rrcMute':
      void muteRrc(payload).catch(logFailure);
      return;
    case 'rrcConnect':
      void connectRrc(payload).catch(logFailure);
      return;
    case 'rrcDisconnect':
      void disconnectRrc(payload).catch(logFailure);
      return;
    case 'rrcJoin':
      void joinRrc(payload).catch(logFailure);
      return;
    case 'rrcSelectRoom':
      void selectRrcRoom(payload).catch(logFailure);
      return;
    case 'rrcRefreshHubs':
      void refreshRrcHubs(payload).catch(logFailure);
      return;
    case 'rrcListRooms':
      void listRrcRooms(payload).catch(logFailure);
      return;
    case 'rrcWho':
      void whoRrc(payload).catch(logFailure);
      return;
    case 'rrcSetNickname':
      void setRrcNickname(payload).catch(logFailure);
      return;
    case 'nomadNavigate':
      void navigateNomad(payload).catch(logFailure);
      return;
    case 'nomadDownload':
      void downloadNomad(payload).catch((cause: unknown) => {
        console.warn(
          'mcL1632 [satellite-panel] nomad download failed',
          cause instanceof Error ? cause.message : String(cause),
        );
      });
      return;
    case 'nomadOpenDm': {
      const destinationHash = boundedText(payload.destinationHash, 128);
      if (!destinationHash || !identityMatches('reticulum', payload.identityId)) return;
      handlers.openDm(destinationHash);
      return;
    }
    case 'openGlobalSearch': {
      handlers.openGlobalSearch?.();
      return;
    }
    case 'openRepeaterOps': {
      const nodeId = positiveInt(payload.nodeId);
      if (nodeId == null || !identityMatches('meshcore', payload.identityId)) return;
      handlers.openRepeaterOps?.(nodeId);
      return;
    }
    case 'openRoomServers': {
      if (!identityMatches('meshcore', payload.identityId)) return;
      handlers.openRoomServers?.();
      return;
    }
    case 'openRmapSettings': {
      handlers.openRmapSettings?.();
      return;
    }
    case 'rrcClearHistory': {
      const hub = boundedText(payload.hubDestHash, 128);
      const room = typeof payload.room === 'string' ? payload.room.slice(0, 128) : '';
      if (!hub || !room || !identityMatches('reticulum', payload.identityId)) return;
      handlers.clearRrcHistory?.(hub, room);
      return;
    }
    case 'nomadBack':
    case 'nomadHistory': {
      if (!identityMatches('reticulum', payload.identityId)) return;
      const delta = payload.delta === 1 || payload.delta === -1 ? payload.delta : -1;
      void import('@/renderer/lib/satellite/nomadSatelliteActions').then(
        ({ getNomadSatelliteActions }) => {
          getNomadSatelliteActions()?.navigateHistory(delta);
        },
      );
      return;
    }
    case 'nomadClearCaches': {
      if (!identityMatches('reticulum', payload.identityId)) return;
      void import('@/renderer/lib/satellite/nomadSatelliteActions').then(
        ({ getNomadSatelliteActions }) => {
          getNomadSatelliteActions()?.clearCaches();
        },
      );
      return;
    }
    case 'nomadSubmitUrl': {
      const url = typeof payload.url === 'string' ? payload.url.slice(0, 512) : '';
      if (!url.trim() || !identityMatches('reticulum', payload.identityId)) return;
      void import('@/renderer/lib/satellite/nomadSatelliteActions').then(
        ({ getNomadSatelliteActions }) => {
          getNomadSatelliteActions()?.submitUrl(url);
        },
      );
      return;
    }
    case 'nomadToggleFavorite': {
      if (!identityMatches('reticulum', payload.identityId)) return;
      void import('@/renderer/lib/satellite/nomadSatelliteActions').then(
        ({ getNomadSatelliteActions }) => {
          getNomadSatelliteActions()?.toggleFavorite();
        },
      );
      return;
    }
    case 'nomadOpenNode': {
      const hash = boundedText(payload.hash, 128);
      if (!hash || !identityMatches('reticulum', payload.identityId)) return;
      void import('@/renderer/lib/satellite/nomadSatelliteActions').then(
        ({ getNomadSatelliteActions }) => {
          getNomadSatelliteActions()?.openNode(hash);
        },
      );
      return;
    }
    case 'nomadToggleIdentify': {
      if (!identityMatches('reticulum', payload.identityId)) return;
      void import('@/renderer/lib/satellite/nomadSatelliteActions').then(
        ({ getNomadSatelliteActions }) => {
          getNomadSatelliteActions()?.toggleIdentify();
        },
      );
      return;
    }
    default:
      return;
  }
}

/** Relays pop-out commands onto the main window's existing radio and sidecar handlers. */
export function useSatellitePanelCommandBridge(handlers: SatellitePanelCommandHandlers): void {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);
  useEffect(() => {
    const api = window.electronAPI.satellitePanel;
    if (!api.available) return;
    return api.onCommand((event) => {
      try {
        dispatchSatelliteCommand(event, handlersRef.current);
      } catch (cause: unknown) {
        console.warn(
          'mcL1631 [satellite-panel] command failed',
          cause instanceof Error ? cause.message : String(cause),
        );
      }
    });
  }, []);
}
