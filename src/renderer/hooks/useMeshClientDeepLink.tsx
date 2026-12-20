import { type ReactElement, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmModal } from '@/renderer/components/ConfirmModal';
import { useToast } from '@/renderer/components/Toast';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { getIdentityIdForProtocolClear } from '@/renderer/lib/identityByProtocol';
import {
  applyLxmaContactImport,
  applyLxmContactImport,
  applyMeshcoreChannelAdd,
  applyMeshcoreContactAdd,
} from '@/renderer/lib/meshClientDeepLinkApply';
import { offerMeshcoreChannelQr } from '@/renderer/lib/qrChannelHandoff';
import { handleReticulumQrIngest } from '@/renderer/lib/reticulum/handleReticulumQrIngest';
import { showReticulumQrIngestToast } from '@/renderer/lib/reticulum/showReticulumQrIngestToast';
import { classifyMeshClientDeepLink } from '@/shared/meshClientDeepLink';

import { asAppTranslationKey } from '../lib/i18nKeys';

type PendingImport =
  | { kind: 'lxmContact'; destinationHash: string; name: string | null }
  | { kind: 'lxmaContact'; destinationHash: string; publicKeyHex: string }
  | {
      kind: 'meshcoreContactAdd';
      name: string;
      publicKeyHex: string;
      type: number;
    }
  | {
      kind: 'meshcoreChannelAdd';
      name: string;
      secretHex: string;
      regionScope?: string;
    };

/**
 * Mount once from App: listen for lxm:// / lxma:// / meshcore:// / OS deep links and route actions.
 * External imports require explicit confirmation.
 */
export function MeshClientDeepLinkHost(): ReactElement | null {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  useEffect(() => {
    const api = window.electronAPI?.deepLink;
    if (!api?.onOpenUrl) return undefined;

    const unsub = api.onOpenUrl((url) => {
      const parsed = classifyMeshClientDeepLink(url);
      if (parsed.kind === 'lxmPaperMessage') {
        void (async () => {
          const outcome = await handleReticulumQrIngest(parsed.uri);
          showReticulumQrIngestToast(outcome, { t, addToast });
        })().catch((err: unknown) => {
          console.error(
            'mcL0754 [MeshClientDeepLinkHost] paper ingest failed: ' + errLikeToLogString(err),
          );
          addToast(t('qrIngest.unknownLink'), 'error');
        });
        return;
      }
      if (parsed.kind === 'lxmContact') {
        setPending({
          kind: 'lxmContact',
          destinationHash: parsed.destinationHash,
          name: parsed.name ?? null,
        });
        return;
      }
      if (parsed.kind === 'lxmaContact') {
        setPending({
          kind: 'lxmaContact',
          destinationHash: parsed.destinationHash,
          publicKeyHex: parsed.publicKeyHex,
        });
        return;
      }
      if (parsed.kind === 'meshcoreContactAdd') {
        setPending({
          kind: 'meshcoreContactAdd',
          name: parsed.name,
          publicKeyHex: parsed.publicKeyHex,
          type: parsed.type,
        });
        return;
      }
      if (parsed.kind === 'meshcoreChannelAdd') {
        setPending({
          kind: 'meshcoreChannelAdd',
          name: parsed.name,
          secretHex: parsed.secretHex,
          ...(parsed.regionScope !== undefined ? { regionScope: parsed.regionScope } : {}),
        });
        return;
      }
      if (parsed.kind === 'lxmIdentity') {
        addToast(t('qrIngest.identityShown'), 'success');
        return;
      }
      if (parsed.kind === 'lxmGameSession') {
        window.dispatchEvent(
          new CustomEvent('mesh-client:openGamesSession', {
            detail: { sessionId: parsed.sessionId },
          }),
        );
        return;
      }
      if (parsed.kind === 'meshtasticChannel') {
        window.dispatchEvent(
          new CustomEvent('mesh-client:meshtasticChannelUrl', { detail: parsed.url }),
        );
        addToast(t('qrIngest.channelLinkReceived'), 'success');
        return;
      }
      addToast(t('qrIngest.unknownLink'), 'error');
    });

    return unsub;
  }, [addToast, t]);

  const confirmImport = async () => {
    if (!pending || importBusy) return;
    setImportBusy(true);
    try {
      if (pending.kind === 'lxmContact') {
        const result = await applyLxmContactImport({
          destinationHash: pending.destinationHash,
          name: pending.name,
        });
        if (result.ok) {
          addToast(t('qrIngest.contactImported'), 'success');
          setPending(null);
        } else {
          addToast(t(asAppTranslationKey(result.errorKey)), 'error');
        }
        return;
      }
      if (pending.kind === 'lxmaContact') {
        const result = await applyLxmaContactImport({
          destinationHash: pending.destinationHash,
          publicKeyHex: pending.publicKeyHex,
        });
        if (result.ok) {
          addToast(t('qrIngest.contactImported'), 'success');
          setPending(null);
        } else {
          addToast(t(asAppTranslationKey(result.errorKey)), 'error');
        }
        return;
      }
      if (pending.kind === 'meshcoreContactAdd') {
        const result = await applyMeshcoreContactAdd(pending, {
          saveContact: async ({ nodeId, publicKeyHex, name, contactType }) => {
            try {
              await window.electronAPI.db.saveMeshcoreContact({
                identity_id: getIdentityIdForProtocolClear('meshcore'),
                node_id: nodeId,
                public_key: publicKeyHex,
                adv_name: name,
                contact_type: contactType,
                on_radio: 0,
              });
              window.dispatchEvent(
                new CustomEvent('mesh-client:meshcoreContactFromQr', {
                  detail: { nodeId, publicKeyHex, name, contactType },
                }),
              );
              return true;
            } catch (err) {
              console.error(
                'mcL0755 [MeshClientDeepLinkHost] meshcore contact save failed: ' +
                  errLikeToLogString(err),
              );
              return false;
            }
          },
        });
        if (result.ok) {
          addToast(t('qrIngest.meshcoreContactImported'), 'success');
          setPending(null);
        } else {
          addToast(t(asAppTranslationKey(result.errorKey)), 'error');
        }
        return;
      }
      if (pending.kind === 'meshcoreChannelAdd') {
        const result = await applyMeshcoreChannelAdd(pending, {
          applyChannel: (opts) => offerMeshcoreChannelQr(opts),
        });
        if (result.ok && result.deferred) {
          addToast(t('qrIngest.meshcoreChannelPending'), 'info');
          return;
        }
        if (result.ok) {
          // MeshcoreChannelSection owns the prefill success toast.
          setPending(null);
        } else {
          const variant =
            result.errorKey === 'qrIngest.meshcoreChannelAlreadyPending' ? 'info' : 'error';
          addToast(t(asAppTranslationKey(result.errorKey)), variant);
        }
      }
    } finally {
      setImportBusy(false);
    }
  };

  if (!pending) return null;

  const label =
    pending.kind === 'lxmContact'
      ? (pending.name ?? pending.destinationHash.slice(0, 12))
      : pending.kind === 'lxmaContact'
        ? pending.destinationHash.slice(0, 12)
        : pending.name;

  const titleKey =
    pending.kind === 'meshcoreChannelAdd'
      ? 'qrIngest.confirmMeshcoreChannelImportTitle'
      : pending.kind === 'meshcoreContactAdd'
        ? 'qrIngest.confirmMeshcoreContactImportTitle'
        : 'qrIngest.confirmContactImportTitle';
  const bodyKey =
    pending.kind === 'meshcoreChannelAdd'
      ? 'qrIngest.confirmMeshcoreChannelImportBody'
      : pending.kind === 'meshcoreContactAdd'
        ? 'qrIngest.confirmMeshcoreContactImportBody'
        : 'qrIngest.confirmContactImportBody';
  const actionKey =
    pending.kind === 'meshcoreChannelAdd'
      ? 'qrIngest.confirmMeshcoreChannelImportAction'
      : pending.kind === 'meshcoreContactAdd'
        ? 'qrIngest.confirmMeshcoreContactImportAction'
        : 'qrIngest.confirmContactImportAction';

  return (
    <ConfirmModal
      title={t(titleKey)}
      message={t(bodyKey, { name: label })}
      confirmLabel={t(actionKey)}
      confirmDisabled={importBusy}
      onCancel={() => {
        if (!importBusy) setPending(null);
      }}
      onConfirm={() => {
        void confirmImport();
      }}
    />
  );
}
