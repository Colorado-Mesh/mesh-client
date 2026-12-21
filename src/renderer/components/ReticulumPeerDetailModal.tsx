import { Copy, MessageCircle, Star, X } from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useReticulumPeer } from '@/renderer/hooks/useReticulumPeer';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatRelativeOrIsoDate } from '@/renderer/lib/formatRelativeOrIsoDate';
import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import { Z_NODE_DETAIL_MODAL } from '@/renderer/lib/modalZIndex';
import { normalizeLastHeardMs } from '@/renderer/lib/nodeStatus';
import { getOfflineIdentityIdForProtocol } from '@/renderer/lib/offlineProtocolIdentities';
import { collectIdentityAnnouncedDestinations } from '@/renderer/lib/reticulum/collectIdentityAnnouncedDestinations';
import {
  registerReticulumDestinationHash,
  reticulumHashToNodeId,
} from '@/renderer/lib/reticulum/destHash';
import { resolveReticulumChatLxmfDestination } from '@/renderer/lib/reticulum/resolveReticulumChatLxmfDest';
import { reticulumAnnounceAspectLabel } from '@/renderer/lib/reticulum/reticulumAnnounceAspectLabel';
import { notifyReticulumDestinationVerificationChanged } from '@/renderer/lib/reticulum/reticulumDestinationVerificationEvents';
import {
  isDefaultReticulumProfileIcon,
  resolveReticulumProfileIconName,
} from '@/renderer/lib/reticulum/reticulumIconAppearance';
import {
  activeReticulumPathSlot,
  backupReticulumPathSlots,
  refreshReticulumPeerRouteFromPaths,
  RETICULUM_PATH_RETRY_MS,
  RETICULUM_PATH_SETTLE_MS,
  type ReticulumPeerPathsResult,
} from '@/renderer/lib/reticulum/reticulumPathMedium';
import {
  formatReticulumPeerPathToast,
  formatReticulumPeerProbeToast,
  probeReticulumPeer,
  requestReticulumPeerPath,
} from '@/renderer/lib/reticulum/reticulumSidecarReads';
import type { TeamLinkCandidate } from '@/renderer/lib/teamRoster/durableKey';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { useFriendsStore } from '@/renderer/stores/friendsStore';
import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import {
  refreshReticulumPeersFromSidecar,
  resolveReticulumPeerLabel,
  useReticulumPeerStore,
} from '@/renderer/stores/reticulumPeerStore';
import { buildLxmaContactUri, buildLxmContactUri } from '@/shared/meshClientDeepLink';
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';
import { formatReticulumIdentityFingerprint } from '@/shared/reticulumIdentityFingerprint';

import { ConfirmModal } from './ConfirmModal';
import QrCodeImage from './QrCodeImage';
import { type ReticulumProfileIconName, ReticulumProfileIconSlot } from './ReticulumProfileIcon';
import { SuggestToTeamContactModalLazy } from './teamRoster/SuggestToTeamContactModalLazy';
import { useToast } from './Toast';
import { INPUT_BOX_CLASS, SELECT_BOX_CLASS } from './ui/formClasses';

export interface ReticulumPeerDetailModalProps {
  peerHash: string;
  onClose: () => void;
  onSendMessage: (nodeNum: number) => void;
  /** `pane` renders inline beside the Peers list (Option B) without backdrop or Escape handling. */
  variant?: 'modal' | 'pane';
}

export default function ReticulumPeerDetailModal({
  peerHash,
  onClose,
  onSendMessage,
  variant = 'modal',
}: ReticulumPeerDetailModalProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [suggestTeamCandidate, setSuggestTeamCandidate] = useState<TeamLinkCandidate | null>(null);
  const peer = useReticulumPeer(peerHash);
  const isContact = useReticulumPeerStore((s) => s.isContact(peerHash));
  const toggleFavorite = useReticulumPeerStore((s) => s.toggleFavorite);
  const setCustomDisplayName = useReticulumPeerStore((s) => s.setCustomDisplayName);
  const removeContact = useReticulumPeerStore((s) => s.removeContact);
  const updatePeer = useReticulumPeerStore((s) => s.updatePeer);

  const identityId =
    getIdentityIdForProtocol('reticulum') ?? getOfflineIdentityIdForProtocol('reticulum');
  // Friends key on the LXMF delivery node id (Friends rows open DMs), not the raw path aspect.
  // Resolve per render: the resolver reads identity activity, which loads asynchronously after
  // the modal opens (a peerHash-only memo would keep the first, pre-activity answer).
  const friendIdentityId = getIdentityIdForProtocol('reticulum');
  const friendDestination = resolveReticulumChatLxmfDestination(peerHash);
  // Friends are keyed by chat node id, but must not require an already-heard `lxmf.delivery`
  // aspect: peers discovered via Nomad/telephony/other aspects can be shortlisted now and the
  // LXMF hash resolves lazily when it is heard.
  const friendNodeId = reticulumHashToNodeId(peerHash);
  const isFriend = useFriendsStore((s) =>
    friendIdentityId != null && friendNodeId != null
      ? s.isFriend(friendIdentityId, friendNodeId)
      : false,
  );
  const isBlocked = useBlockStore((s) => s.isBlocked(peerHash, 'reticulum'));
  const blockContact = useBlockStore((s) => s.block);
  const unblockContact = useBlockStore((s) => s.unblock);
  const activityKey = peerHash.replace(/[^0-9a-f]/gi, '').toLowerCase();
  const byDestination = useReticulumIdentityActivityStore((s) => s.byDestination);
  const activityRows = byDestination.get(activityKey);
  const loadActivity = useReticulumIdentityActivityStore((s) => s.loadForDestination);
  const loadActivityForIdentity = useReticulumIdentityActivityStore((s) => s.loadForIdentity);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const [showContactQr, setShowContactQr] = useState(false);
  const [pathStatus, setPathStatus] = useState<string | null>(null);
  const [probeStatus, setProbeStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pathsResult, setPathsResult] = useState<ReticulumPeerPathsResult | null>(null);
  const [iconColor, setIconColor] = useState('green');
  const [iconName, setIconName] = useState<ReticulumProfileIconName>('circle');
  const [verified, setVerified] = useState(false);
  const [verifiedIdentityHash, setVerifiedIdentityHash] = useState<string | null>(null);

  const hydratePaths = useCallback(
    async (opts?: { settleMs?: number; retryMs?: number }) => {
      const result = await refreshReticulumPeerRouteFromPaths(peerHash, opts);
      setPathsResult(result);
      return result;
    },
    [peerHash],
  );

  useEffect(() => {
    void loadActivity(peerHash);
  }, [loadActivity, peerHash]);

  const liveIdentityHash = useMemo(() => {
    const rows = activityRows ?? [];
    for (const row of rows) {
      const h = typeof row.identity_hash === 'string' ? row.identity_hash.trim().toLowerCase() : '';
      if (h) return h;
    }
    const peerId =
      typeof peer?.identity_hash === 'string' ? peer.identity_hash.trim().toLowerCase() : '';
    return peerId;
  }, [activityRows, peer]);

  useEffect(() => {
    if (!liveIdentityHash) return;
    void loadActivityForIdentity(liveIdentityHash);
  }, [liveIdentityHash, loadActivityForIdentity]);

  const announcedDestinations = useMemo(
    () => collectIdentityAnnouncedDestinations(peerHash, liveIdentityHash || null, byDestination),
    [byDestination, liveIdentityHash, peerHash],
  );

  // Hydrate Network fields from sidecar path slots (path may already exist for Chat).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await refreshReticulumPeerRouteFromPaths(peerHash);
        if (!cancelled) setPathsResult(result);
      } catch (e) {
        if (!cancelled) {
          console.debug('[ReticulumPeerDetailModal] path hydrate ' + errLikeToLogString(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [peerHash]);

  const verificationMismatch =
    verified &&
    Boolean(verifiedIdentityHash) &&
    Boolean(liveIdentityHash) &&
    verifiedIdentityHash !== liveIdentityHash;

  const fingerprint = liveIdentityHash
    ? formatReticulumIdentityFingerprint(liveIdentityHash)
    : null;

  const contactQrUri = useMemo(() => {
    try {
      const label = peer ? resolveReticulumPeerLabel(peer) : peerHash.slice(0, 12);
      const pub = peer?.public_key?.trim();
      if (pub && /^[0-9a-f]{128}$/i.test(pub)) {
        return buildLxmaContactUri(peerHash, pub);
      }
      return buildLxmContactUri(peerHash, label);
    } catch (e: unknown) {
      console.debug('[renderer/components/ReticulumPeerDetailModal] catch:', e);

      return null;
    }
  }, [peer, peerHash]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = (await window.electronAPI.db.getReticulumDestinations()) as Record<
          string,
          unknown
        >[];
        const key = canonicalizeReticulumDestinationHash(peerHash);
        const row = rows.find(
          (r) =>
            typeof r.destination_hash === 'string' &&
            canonicalizeReticulumDestinationHash(r.destination_hash) === key,
        );
        if (cancelled || !row) return;
        setVerified(row.verified === 1 || row.verified === true);
        setVerifiedIdentityHash(
          typeof row.verified_identity_hash === 'string' ? row.verified_identity_hash : null,
        );
      } catch (err) {
        console.warn(
          'mcL0563 [ReticulumPeerDetailModal] load verified state failed: ' +
            errLikeToLogString(err),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [peerHash]);

  useEffect(() => {
    const key = canonicalizeReticulumDestinationHash(peerHash);
    if (!key) return;
    let cancelled = false;
    void (async () => {
      try {
        const rows = (await window.electronAPI.db.getReticulumDestinations()) as {
          destination_hash?: string;
          icon_name?: string | null;
          icon_color?: string | null;
        }[];
        if (cancelled) return;
        const row = rows.find(
          (r) =>
            typeof r.destination_hash === 'string' &&
            canonicalizeReticulumDestinationHash(r.destination_hash) === key,
        );
        if (!row) return;
        const resolvedName = resolveReticulumProfileIconName(row.icon_name);
        const color = row.icon_color?.trim() || 'green';
        if (isDefaultReticulumProfileIcon(resolvedName, color)) {
          setIconName('circle');
          setIconColor('green');
        } else {
          setIconName(resolvedName);
          setIconColor(color);
        }
      } catch (err) {
        console.warn(
          'mcL0564 [ReticulumPeerDetailModal] load icon appearance failed: ' +
            errLikeToLogString(err),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [peerHash]);

  const saveIconAppearance = async (patch: { icon_color?: string; icon_name?: string }) => {
    const nextName = (patch.icon_name as ReticulumProfileIconName | undefined) ?? iconName;
    const nextColor = patch.icon_color ?? iconColor;
    const cleared = isDefaultReticulumProfileIcon(nextName, nextColor);
    const persistPatch = cleared
      ? { icon_name: 'circle', icon_color: 'green' }
      : {
          icon_name: nextName,
          icon_color: nextColor,
        };

    const previousName = iconName;
    const previousColor = iconColor;
    const previousAppearance = useReticulumPeerStore
      .getState()
      .peerAppearanceByHash.get(
        canonicalizeReticulumDestinationHash(peerHash) ??
          peerHash.replace(/[^0-9a-f]/gi, '').toLowerCase(),
      );

    setIconName(persistPatch.icon_name as ReticulumProfileIconName);
    setIconColor(persistPatch.icon_color);

    const key = canonicalizeReticulumDestinationHash(peerHash);
    if (!key) {
      setIconName(previousName);
      setIconColor(previousColor);
      console.warn('mcL0565 [ReticulumPeerDetailModal] icon appearance: invalid destination hash');
      addToast(t('reticulumProfileIcon.iconSaveFailed'), 'error');
      return;
    }

    useReticulumPeerStore.getState().patchPeerAppearance(key, persistPatch);

    try {
      await window.electronAPI.db.upsertReticulumDestination({
        destination_hash: key,
        ...persistPatch,
      });
    } catch (e) {
      setIconName(previousName);
      setIconColor(previousColor);
      if (previousAppearance) {
        useReticulumPeerStore.getState().patchPeerAppearance(key, previousAppearance);
      } else {
        useReticulumPeerStore.getState().patchPeerAppearance(key, {
          icon_name: 'circle',
          icon_color: 'green',
        });
      }
      console.warn('mcL0566 [ReticulumPeerDetailModal] icon appearance ' + errLikeToLogString(e));
      addToast(t('reticulumProfileIcon.iconSaveFailed'), 'error');
    }
  };

  useEffect(() => {
    if (variant === 'pane' || suggestTeamCandidate != null) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
    };
  }, [onClose, variant, suggestTeamCandidate]);

  const displayLabel = peer
    ? resolveReticulumPeerLabel(peer, peer.display_name ?? peer.custom_display_name)
    : peerHash.slice(0, 12);

  const copyDestinationHash = useCallback(
    async (hash: string) => {
      try {
        await writeClipboardText(hash);
        addToast(t('peerDetailModal.hashCopied'), 'success');
      } catch (e) {
        console.warn('mcL0567 [ReticulumPeerDetailModal] copy ' + errLikeToLogString(e));
        addToast(t('peerDetailModal.hashCopyFailed'), 'error');
      }
    },
    [addToast, t],
  );

  const requestPath = async () => {
    setBusy(true);
    setPathStatus(null);
    try {
      const result = await requestReticulumPeerPath(peerHash);
      const toast = formatReticulumPeerPathToast(t, result);
      setPathStatus(toast.message);
      if (result.ok) {
        await hydratePaths({
          settleMs: RETICULUM_PATH_SETTLE_MS,
          retryMs: RETICULUM_PATH_RETRY_MS,
        });
      }
    } catch (e) {
      console.warn('mcL0568 [ReticulumPeerDetailModal] path ' + errLikeToLogString(e));
      setPathStatus(
        formatReticulumPeerPathToast(t, { ok: false, error: errLikeToLogString(e) }).message,
      );
    } finally {
      setBusy(false);
    }
  };

  const probePeer = async () => {
    setBusy(true);
    setProbeStatus(null);
    try {
      const result = await probeReticulumPeer(peerHash);
      const toast = formatReticulumPeerProbeToast(t, result);
      setProbeStatus(toast.message);
      if (result.ok && result.hops != null) {
        updatePeer(peerHash, { hops: result.hops });
      }
      if (result.ok) {
        await hydratePaths();
      }
    } catch (e) {
      console.warn('mcL0569 [ReticulumPeerDetailModal] probe ' + errLikeToLogString(e));
      setProbeStatus(
        formatReticulumPeerProbeToast(t, { ok: false, error: errLikeToLogString(e) }).message,
      );
    } finally {
      setBusy(false);
    }
  };

  const saveName = async () => {
    try {
      await setCustomDisplayName(peerHash, nameDraft);
    } catch (err) {
      console.warn(
        'mcL0570 [ReticulumPeerDetailModal] save name failed: ' + errLikeToLogString(err),
      );
      addToast(t('peerDetailModal.renameFailed'), 'error');
    } finally {
      setEditingName(false);
    }
  };

  const lastSeenMs = peer
    ? normalizeLastHeardMs(
        'last_heard' in peer ? (peer.last_heard ?? peer.last_seen ?? 0) : (peer.last_seen ?? 0),
      )
    : 0;

  const activePathSlot = useMemo(
    () => (pathsResult?.ok ? activeReticulumPathSlot(pathsResult.paths) : null),
    [pathsResult],
  );
  const backupPathSlots = useMemo(
    () => (pathsResult?.ok ? backupReticulumPathSlots(pathsResult.paths) : []),
    [pathsResult],
  );
  const mediumLabel =
    activePathSlot?.medium === 'rf'
      ? t('peerListPanel.pathsPreferRf')
      : activePathSlot?.medium === 'network'
        ? t('peerListPanel.pathsPreferNetwork')
        : '—';

  const openChat = () => {
    const resolved = resolveReticulumChatLxmfDestination(peerHash);
    if (resolved.status === 'missing_lxmf') {
      addToast(t('peerListPanel.chatNeedsLxmfDelivery'), 'error');
      return;
    }
    if (resolved.status !== 'ok') {
      addToast(t('peerListPanel.lookupInvalid'), 'error');
      return;
    }
    const nodeId = reticulumHashToNodeId(resolved.hash);
    registerReticulumDestinationHash(nodeId, resolved.hash);
    onSendMessage(nodeId);
    onClose();
  };

  const saveAsContact = useCallback(async () => {
    if (!peer) {
      addToast(t('peerDetailModal.saveContactFailed'), 'error');
      return;
    }
    setBusy(true);
    try {
      const key = canonicalizeReticulumDestinationHash(peerHash);
      if (!key) {
        console.warn('mcL0571 [ReticulumPeerDetailModal] save contact invalid hash');
        addToast(t('peerDetailModal.saveContactFailed'), 'error');
        return;
      }
      const label = resolveReticulumPeerLabel(peer, peer.display_name);
      await useReticulumPeerStore.getState().saveContact(key, { display_name: label });
      registerReticulumDestinationHash(reticulumHashToNodeId(key), key);
      await refreshReticulumPeersFromSidecar();
    } catch (e) {
      console.warn('mcL0572 [ReticulumPeerDetailModal] save contact ' + errLikeToLogString(e));
      addToast(t('peerDetailModal.saveContactFailed'), 'error');
    } finally {
      setBusy(false);
    }
  }, [addToast, peer, peerHash, t]);

  const handleRemoveContact = useCallback(async () => {
    setBusy(true);
    try {
      await removeContact(peerHash);
      setShowRemoveConfirm(false);
      onClose();
    } catch (e) {
      console.warn('mcL0573 [ReticulumPeerDetailModal] remove contact ' + errLikeToLogString(e));
    } finally {
      setBusy(false);
    }
  }, [onClose, peerHash, removeContact]);

  const closeLabel = variant === 'pane' ? t('nodeDetailModal.closePane') : t('aria.closeDialog');
  const detailBody = (
    <>
      <div className="mb-4 flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {editingName ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => {
                  setNameDraft(e.target.value);
                }}
                className={`${INPUT_BOX_CLASS} flex-1`}
                aria-label={t('peerDetailModal.editNameAria')}
              />
              <button
                type="button"
                className="bg-brand-green text-app-bg rounded px-2 py-1 text-xs"
                onClick={() => {
                  void saveName();
                }}
              >
                {t('common.save')}
              </button>
              <button
                type="button"
                className="border-ink-600 text-ink-300 rounded border px-2 py-1 text-xs"
                onClick={() => {
                  setEditingName(false);
                }}
              >
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <ReticulumProfileIconSlot
                iconName={iconName}
                iconColor={iconColor}
                size={20}
                destinationHash={peerHash}
              />
              <h2
                id="reticulum-peer-detail-title"
                className="text-ink-100 truncate text-lg font-semibold"
              >
                {displayLabel}
              </h2>
              <button
                type="button"
                className="text-xs text-yellow-400 hover:underline"
                onClick={() => {
                  setNameDraft(peer?.custom_display_name ?? peer?.display_name ?? '');
                  setEditingName(true);
                }}
              >
                {t('common.edit')}
              </button>
              <button
                type="button"
                className={peer?.favorited ? 'text-yellow-400' : 'text-muted'}
                aria-label={t('peerListPanel.toggleFavorite')}
                onClick={() => {
                  void (async () => {
                    try {
                      await toggleFavorite(peerHash, !peer?.favorited);
                    } catch (e) {
                      console.warn(
                        'mcL1659 [ReticulumPeerDetailModal] toggle favorite ' +
                          errLikeToLogString(e),
                      );
                    }
                  })();
                }}
              >
                <Star className="h-5 w-5" fill={peer?.favorited ? 'currentColor' : 'none'} />
              </button>
            </div>
          )}
          <div className="text-ink-400 mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span
              className={
                isContact
                  ? 'bg-brand-green/12 text-bright-green text-2xs rounded px-1.5 py-0.5 font-sans font-medium'
                  : 'text-muted text-2xs rounded px-1.5 py-0.5 font-sans'
              }
            >
              {isContact ? t('peerListPanel.contactYes') : t('peerListPanel.contactNo')}
            </span>
            {verified && !verificationMismatch ? (
              <span className="text-2xs rounded bg-cyan-600/30 px-1.5 py-0.5 font-sans font-medium text-cyan-200">
                {t('peerDetailModal.verifiedBadge')}
              </span>
            ) : null}
            {verificationMismatch ? (
              <span className="text-2xs rounded bg-red-900/50 px-1.5 py-0.5 font-sans font-medium text-red-300">
                {t('peerDetailModal.verifyMismatch')}
              </span>
            ) : null}
          </div>
          <div className="border-ink-700/60 mt-2 space-y-1.5 rounded border p-2">
            <div className="text-muted text-2xs">{t('peerDetailModal.announcedDestinations')}</div>
            <ul className="space-y-1.5" aria-label={t('peerDetailModal.announcedDestinations')}>
              {announcedDestinations.map((row) => {
                const aspectLabel = reticulumAnnounceAspectLabel(row.aspect, t);
                const trunc = `${row.destination_hash.slice(0, 12)}…`;
                return (
                  <li
                    key={`${row.destination_hash}:${row.aspect}`}
                    className={`flex min-w-0 flex-wrap items-center gap-2 rounded px-1.5 py-1 ${
                      row.isOpened ? 'bg-cyan-950/40 ring-1 ring-cyan-700/40' : ''
                    }`}
                  >
                    <span className="text-2xs bg-ink-700/80 text-ink-200 rounded px-1.5 py-0.5 font-sans font-medium">
                      {aspectLabel}
                    </span>
                    {row.isOpened ? (
                      <span className="text-2xs rounded bg-cyan-800/50 px-1.5 py-0.5 font-sans font-medium text-cyan-100">
                        {t('peerDetailModal.openedDestinationBadge')}
                      </span>
                    ) : null}
                    <span
                      className="text-ink-300 min-w-0 flex-1 truncate font-mono text-xs"
                      title={row.destination_hash}
                    >
                      {trunc}
                    </span>
                    <button
                      type="button"
                      className="shrink-0 text-orange-400 hover:text-orange-300"
                      aria-label={t('peerDetailModal.copyAnnouncedHashAria', {
                        aspect: aspectLabel,
                        hash: row.destination_hash,
                      })}
                      onClick={() => {
                        void copyDestinationHash(row.destination_hash);
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="border-ink-700/60 mt-2 space-y-1 rounded border p-2">
            {fingerprint ? (
              <>
                <div className="text-muted text-2xs">{t('peerDetailModal.verifyFingerprint')}</div>
                <div className="text-ink-200 font-mono text-xs break-all">{fingerprint}</div>
              </>
            ) : (
              <>
                <div className="text-muted text-2xs">{t('peerDetailModal.identityUnknown')}</div>
                <div className="text-muted text-2xs">
                  {t('peerDetailModal.identityUnknownDestination')}
                </div>
                <div className="text-ink-200 font-mono text-xs break-all">{peerHash}</div>
              </>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                className="rounded bg-cyan-800/60 px-2 py-1 text-xs text-cyan-100 hover:bg-cyan-700/60"
                disabled={!liveIdentityHash || busy}
                onClick={() => {
                  void (async () => {
                    setBusy(true);
                    try {
                      const result = await window.electronAPI.db.setReticulumDestinationVerified({
                        destination_hash: peerHash,
                        verified: true,
                        identity_hash: liveIdentityHash,
                      });
                      if (result.changes === 0) {
                        throw new Error('verification was not persisted');
                      }
                      setVerified(true);
                      setVerifiedIdentityHash(liveIdentityHash);
                      notifyReticulumDestinationVerificationChanged();
                    } catch (err) {
                      console.error(
                        'mcL0574 [ReticulumPeerDetailModal] verify failed: ' +
                          errLikeToLogString(err),
                      );
                    } finally {
                      setBusy(false);
                    }
                  })();
                }}
              >
                {t('peerDetailModal.verifyMark')}
              </button>
              <button
                type="button"
                className="bg-ink-700 text-ink-200 hover:bg-ink-600 rounded px-2 py-1 text-xs"
                disabled={!verified || busy}
                onClick={() => {
                  void (async () => {
                    setBusy(true);
                    try {
                      const result = await window.electronAPI.db.setReticulumDestinationVerified({
                        destination_hash: peerHash,
                        verified: false,
                      });
                      if (result.changes === 0) {
                        throw new Error('verification was not persisted');
                      }
                      setVerified(false);
                      setVerifiedIdentityHash(null);
                      notifyReticulumDestinationVerificationChanged();
                    } catch (err) {
                      console.error(
                        'mcL0575 [ReticulumPeerDetailModal] revoke verify failed: ' +
                          errLikeToLogString(err),
                      );
                    } finally {
                      setBusy(false);
                    }
                  })();
                }}
              >
                {t('peerDetailModal.verifyRevoke')}
              </button>
              {contactQrUri ? (
                <button
                  type="button"
                  className="bg-ink-700 text-ink-200 hover:bg-ink-600 rounded px-2 py-1 text-xs"
                  aria-label={t('peerDetailModal.shareContactQrAria')}
                  onClick={() => {
                    setShowContactQr((v) => !v);
                  }}
                >
                  {t('peerDetailModal.shareContactQr')}
                </button>
              ) : null}
            </div>
            {showContactQr && contactQrUri ? (
              <div className="pt-2">
                <QrCodeImage
                  value={contactQrUri}
                  size={160}
                  ariaLabel={t('peerDetailModal.shareContactQrAria')}
                />
              </div>
            ) : null}
          </div>
          <div className="mt-2 flex flex-wrap gap-3">
            <label className="text-ink-400 block text-xs" htmlFor="peer-icon-name">
              {t('reticulumProfileIcon.iconName')}
              <select
                id="peer-icon-name"
                value={iconName}
                className={`${SELECT_BOX_CLASS} mt-1 block`}
                aria-label={t('reticulumProfileIcon.iconNameAria')}
                onChange={(e) => {
                  const name = e.target.value as ReticulumProfileIconName;
                  if (name === 'circle') {
                    void saveIconAppearance({ icon_name: 'circle', icon_color: 'green' });
                  } else {
                    void saveIconAppearance({ icon_name: name });
                  }
                }}
              >
                <option value="circle">{t('reticulumProfileIcon.iconNone')}</option>
                <option value="star">{t('reticulumProfileIcon.iconStar')}</option>
                <option value="heart">{t('reticulumProfileIcon.iconHeart')}</option>
                <option value="shield">{t('reticulumProfileIcon.iconShield')}</option>
                <option value="user">{t('reticulumProfileIcon.iconUser')}</option>
              </select>
            </label>
            <label className="text-ink-400 block text-xs" htmlFor="peer-icon-color">
              {t('peerDetailModal.iconColor')}
              <select
                id="peer-icon-color"
                value={iconColor}
                className={`${SELECT_BOX_CLASS} mt-1 block`}
                aria-label={t('peerDetailModal.iconColorAria')}
                onChange={(e) => {
                  void saveIconAppearance({ icon_color: e.target.value });
                }}
              >
                <option value="green">{t('common.colorGreen')}</option>
                <option value="cyan">{t('common.colorCyan')}</option>
                <option value="amber">{t('common.colorAmber')}</option>
                <option value="red">{t('common.colorRed')}</option>
                <option value="purple">{t('common.colorPurple')}</option>
              </select>
            </label>
          </div>
        </div>
        <button
          type="button"
          className="text-muted hover:bg-sidebar-active-bg hover:text-ink-200 rounded-lg p-1.5"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <X aria-hidden className="h-5 w-5" />
        </button>
      </div>

      <section className="border-ink-800 mb-4 rounded-xl border p-4">
        <h3 className="text-ink-200 text-sm font-medium">{t('peerDetailModal.networkSection')}</h3>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted">{t('peerListPanel.colInterface')}</dt>
          <dd>{peer?.interface ?? '—'}</dd>
          <dt className="text-muted">{t('connectionPanel.reticulumPeers.hops')}</dt>
          <dd>{peer?.hops ?? '—'}</dd>
          <dt className="text-muted">{t('peerListPanel.pathsMedium')}</dt>
          <dd>{mediumLabel}</dd>
          <dt className="text-muted">{t('peerListPanel.colLastSeen')}</dt>
          <dd>{lastSeenMs ? formatRelativeOrIsoDate(lastSeenMs, t, normalizeLastHeardMs) : '—'}</dd>
          <dt className="text-muted">{t('peerDetailModal.backupPaths')}</dt>
          <dd>
            {backupPathSlots.length === 0 ? (
              '—'
            ) : (
              <ul className="space-y-1" aria-label={t('peerDetailModal.backupPaths')}>
                {backupPathSlots.map((slot, index) => (
                  <li
                    key={`${slot.interface_id ?? 'x'}-${slot.via_hash ?? index}-${slot.hops ?? 'h'}`}
                    className="text-ink-300"
                  >
                    <span className="text-ink-400">{t('peerListPanel.pathsBackupBadge')}</span>
                    {' · '}
                    {t('connectionPanel.reticulumPeers.hops')}: {slot.hops ?? '—'}
                    {' · '}
                    {slot.interface ?? '—'}
                    {' · '}
                    {slot.medium === 'rf'
                      ? t('peerListPanel.pathsPreferRf')
                      : slot.medium === 'network'
                        ? t('peerListPanel.pathsPreferNetwork')
                        : '—'}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </dl>
      </section>

      <section className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          className="rounded border border-orange-600 px-3 py-1.5 text-sm text-orange-300 hover:bg-orange-950/40 disabled:opacity-40"
          onClick={() => {
            void requestPath();
          }}
        >
          {t('connectionPanel.reticulumPeers.path')}
        </button>
        <button
          type="button"
          disabled={busy}
          className="rounded border border-orange-600 px-3 py-1.5 text-sm text-orange-300 hover:bg-orange-950/40 disabled:opacity-40"
          onClick={() => {
            void probePeer();
          }}
        >
          {t('connectionPanel.reticulumPeers.probe')}
        </button>
        <button
          type="button"
          className="border-brand-green/35 text-bright-green flex items-center gap-1 rounded border px-3 py-1.5 text-sm hover:bg-green-950/30"
          onClick={openChat}
        >
          <MessageCircle className="h-4 w-4" aria-hidden />
          {t('peerDetailModal.sendMessage')}
        </button>
        {!isContact ? (
          <button
            type="button"
            disabled={busy}
            className="border-ink-500 text-ink-200 hover:bg-ink-800 rounded border px-3 py-1.5 text-sm disabled:opacity-40"
            onClick={() => {
              void saveAsContact();
            }}
          >
            {t('peerDetailModal.saveContact')}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            className="rounded border border-red-800 px-3 py-1.5 text-sm text-red-300 hover:bg-red-950/40 disabled:opacity-40"
            onClick={() => {
              setShowRemoveConfirm(true);
            }}
          >
            {t('peerDetailModal.removeContact')}
          </button>
        )}
        {friendIdentityId != null && friendNodeId > 0 ? (
          <button
            type="button"
            disabled={busy}
            className="border-ink-500 text-ink-200 hover:bg-ink-800 rounded border px-3 py-1.5 text-sm disabled:opacity-40"
            aria-label={
              isFriend
                ? t('friends.removeAria', { name: displayLabel })
                : t('friends.addAria', { name: displayLabel })
            }
            onClick={() => {
              if (friendIdentityId == null || friendNodeId <= 0) return;
              if (isFriend) {
                useFriendsStore.getState().removeFriend(friendIdentityId, friendNodeId);
                return;
              }
              if (friendDestination.status === 'ok') {
                registerReticulumDestinationHash(friendNodeId, friendDestination.hash);
              }
              useFriendsStore.getState().addFriend(friendIdentityId, friendNodeId);
            }}
          >
            {isFriend ? t('friends.removeFromFriends') : t('friends.add')}
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          className="border-ink-500 text-ink-200 hover:bg-ink-800 rounded border px-3 py-1.5 text-sm disabled:opacity-40"
          aria-label={t('teamRoster.suggestButton')}
          onClick={() => {
            const hash = canonicalizeReticulumDestinationHash(peerHash) ?? peerHash;
            const displayName = peer ? resolveReticulumPeerLabel(peer) : null;
            void import('@/renderer/lib/teamRoster/durableKey')
              .then(({ teamLinkFromReticulumPeer }) => {
                const candidate = teamLinkFromReticulumPeer({
                  destinationHash: hash,
                  displayName,
                  nodeId: reticulumHashToNodeId(hash),
                  identityId,
                });
                if (!candidate) {
                  addToast(t('teamRoster.linkFailed'), 'error');
                  return;
                }
                setSuggestTeamCandidate(candidate);
              })
              .catch((e: unknown) => {
                console.warn(
                  'mcL0576 [ReticulumPeerDetailModal] team link helper failed ' +
                    errLikeToLogString(e),
                );
                addToast(t('teamRoster.linkFailed'), 'error');
              });
          }}
        >
          {t('teamRoster.suggestButton')}
        </button>
        {identityId ? (
          isBlocked ? (
            <button
              type="button"
              disabled={busy}
              className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded border px-3 py-1.5 text-sm disabled:opacity-40"
              onClick={() => {
                void unblockContact('reticulum', identityId, peerHash);
              }}
            >
              {t('peerDetailModal.unblockContact')}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              className="rounded border border-red-900 px-3 py-1.5 text-sm text-red-400 hover:bg-red-950/30 disabled:opacity-40"
              onClick={() => {
                void blockContact('reticulum', identityId, peerHash);
              }}
            >
              {t('peerDetailModal.blockContact')}
            </button>
          )
        ) : null}
      </section>

      {pathStatus ? <p className="text-ink-300 mb-2 text-xs">{pathStatus}</p> : null}
      {probeStatus ? <p className="text-ink-300 mb-2 text-xs">{probeStatus}</p> : null}
    </>
  );
  const removeConfirm = showRemoveConfirm ? (
    <ConfirmModal
      title={t('peerDetailModal.removeContactConfirmTitle')}
      message={t('peerDetailModal.removeContactConfirmBody')}
      confirmLabel={t('peerDetailModal.removeContact')}
      danger
      confirmDisabled={busy}
      onConfirm={() => {
        void handleRemoveContact();
      }}
      onCancel={() => {
        if (busy) return;
        setShowRemoveConfirm(false);
      }}
    />
  ) : null;

  const suggestTeamContactModal =
    suggestTeamCandidate != null ? (
      <SuggestToTeamContactModalLazy
        candidate={suggestTeamCandidate}
        onClose={() => {
          setSuggestTeamCandidate(null);
        }}
      />
    ) : null;

  if (variant === 'pane') {
    return (
      <>
        <aside
          aria-labelledby="reticulum-peer-detail-title"
          className="bg-deep-black border-ink-800 h-full min-h-0 overflow-y-auto rounded-xl border p-4"
        >
          {detailBody}
        </aside>
        {removeConfirm}
        {suggestTeamContactModal}
      </>
    );
  }

  return (
    <div
      className="fixed inset-0 flex items-center justify-center p-4"
      style={{ zIndex: Z_NODE_DETAIL_MODAL }}
    >
      <button
        type="button"
        aria-label={t('aria.closeDialog')}
        className="absolute inset-0 cursor-pointer border-0 bg-black/70 p-0"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reticulum-peer-detail-title"
        className="bg-deep-black rounded-modal shadow-level-4 border-ink-800 relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto border p-4"
      >
        {detailBody}
      </div>
      {removeConfirm}
      {suggestTeamContactModal}
    </div>
  );
}
