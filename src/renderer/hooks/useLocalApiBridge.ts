import { useEffect } from 'react';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { isIdentityChannelSendBlockedUntilLiveDump } from '@/renderer/lib/liveChannelDumpGate';
import { isReticulumSidecarRunning } from '@/renderer/lib/reticulum/reticulumSidecarReads';
import { sendChatOnIdentity } from '@/renderer/lib/sendChatOnIdentity';
import type { IdentityId } from '@/renderer/lib/types';
import { LINK_UP_STATUSES, useConnectionStore } from '@/renderer/stores/connectionStore';
import type { IdentityRecord } from '@/renderer/stores/identityStore';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { isMeshProtocol } from '@/shared/meshProtocol';
import { isMeshtasticBroadcastNodeNum } from '@/shared/nodeNameUtils';

/**
 * Handles local API send requests from the main-process HTTP server on the active identity.
 */
export function useLocalApiBridge(identityId: IdentityId | null): void {
  const protocol = useIdentityStore((s) =>
    identityId ? s.identities[identityId]?.protocol.type : undefined,
  );

  // Main scopes /nodes and /messages to this identity; null until its record exists.
  useEffect(() => {
    window.electronAPI.localApi.reportFocus(
      identityId && protocol && isMeshProtocol(protocol) ? { identityId, protocol } : null,
    );
  }, [identityId, protocol]);

  useEffect(() => {
    const unsub = window.electronAPI.localApi.onSendRequest(({ id, body }) => {
      void (async () => {
        const targetIdentityId = body.identityId ?? identityId;
        if (!targetIdentityId) {
          window.electronAPI.localApi.respondSend(id, { ok: false, error: 'disconnected' });
          return;
        }
        const identity: IdentityRecord | undefined =
          useIdentityStore.getState().identities[targetIdentityId];
        if (!identity) {
          window.electronAPI.localApi.respondSend(id, { ok: false, error: 'disconnected' });
          return;
        }
        if (identity.protocol.type === 'reticulum') {
          if (!(await isReticulumSidecarRunning())) {
            window.electronAPI.localApi.respondSend(id, { ok: false, error: 'disconnected' });
            return;
          }
        } else {
          const conn = useConnectionStore.getState().connections[targetIdentityId];
          const linkUp = conn != null && LINK_UP_STATUSES.has(conn.status);
          const mqttUp = conn?.mqttStatus === 'connected';
          if (!linkUp && !mqttUp) {
            window.electronAPI.localApi.respondSend(id, { ok: false, error: 'disconnected' });
            return;
          }
        }
        let destination: number | undefined = body.toNode ?? undefined;
        let channelSend =
          body.toNode == null ||
          (identity.protocol.type === 'meshtastic' && isMeshtasticBroadcastNodeNum(body.toNode));
        let destinationHash: string | undefined;
        if (identity.protocol.type === 'reticulum') {
          if (body.toDestination) {
            destination = undefined;
            destinationHash = body.toDestination;
          } else if (body.toNode != null) {
            destination = body.toNode;
          } else {
            window.electronAPI.localApi.respondSend(id, { ok: false, error: 'send_failed' });
            return;
          }
          channelSend = false;
        }
        if (channelSend && isIdentityChannelSendBlockedUntilLiveDump(targetIdentityId)) {
          window.electronAPI.localApi.respondSend(id, { ok: false, error: 'send_failed' });
          return;
        }
        try {
          const messageId = sendChatOnIdentity(targetIdentityId, {
            text: body.text,
            channelIndex: body.channel ?? 0,
            destination: channelSend ? undefined : destination,
            ...(destinationHash != null ? { destinationHash } : {}),
          });
          if (!messageId) {
            window.electronAPI.localApi.respondSend(id, { ok: false, error: 'send_failed' });
            return;
          }
          window.electronAPI.localApi.respondSend(id, { ok: true, messageId });
        } catch (e: unknown) {
          console.warn('mcL1541 [useLocalApiBridge] send failed ' + errLikeToLogString(e));
          window.electronAPI.localApi.respondSend(id, { ok: false, error: 'send_failed' });
        }
      })();
    });
    return unsub;
  }, [identityId]);
}
