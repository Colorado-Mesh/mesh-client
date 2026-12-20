import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useReticulumPropagationStore } from '@/renderer/stores/reticulumPropagationStore';
import { type PnHostingPolicy } from '@/shared/pnHostingPolicy';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfirmModal } from './ConfirmModal';
import { useToast } from './Toast';

export interface ReticulumPnHostingDangerZoneProps {
  disabled?: boolean;
}

function NumberField({
  id,
  label,
  value,
  min,
  max,
  onChange,
  disabled,
}: Readonly<{
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
  disabled?: boolean;
}>) {
  return (
    <label htmlFor={id} className="text-xs text-orange-200/90">
      {label}
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (!Number.isFinite(n)) return;
          onChange(n);
        }}
        className="text-body bg-app-bg mt-1 block h-8 w-full max-w-[10rem] rounded-lg border border-orange-700/60 px-2.5 text-orange-100 focus:border-orange-500 focus:outline-none pointer-coarse:h-10"
        aria-label={label}
      />
    </label>
  );
}

function parseStaticPeersInput(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Yellow advanced danger zone for LXMF PN hosting / peering policy.
 * Collapsed by default; lives on Network after Propagation.
 */
export default function ReticulumPnHostingDangerZone({
  disabled = false,
}: Readonly<ReticulumPnHostingDangerZoneProps>) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const hostingPolicy = useReticulumPropagationStore((s) => s.hostingPolicy);
  const setHostingPolicyOnSidecar = useReticulumPropagationStore(
    (s) => s.setHostingPolicyOnSidecar,
  );
  const refreshFromSidecar = useReticulumPropagationStore((s) => s.refreshFromSidecar);

  const [draft, setDraft] = useState<PnHostingPolicy>(hostingPolicy);
  const [staticPeersText, setStaticPeersText] = useState<string>(() =>
    hostingPolicy.static_peers.join('\n'),
  );
  const [policySnapshot, setPolicySnapshot] = useState(hostingPolicy);
  const [draftDirty, setDraftDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingSave, setPendingSave] = useState(false);

  if (hostingPolicy !== policySnapshot && !draftDirty) {
    setPolicySnapshot(hostingPolicy);
    setDraft(hostingPolicy);
    setStaticPeersText(hostingPolicy.static_peers.join('\n'));
  }

  useEffect(() => {
    void refreshFromSidecar();
  }, [refreshFromSidecar]);

  const patch = <K extends keyof PnHostingPolicy>(key: K, value: PnHostingPolicy[K]) => {
    setDraftDirty(true);
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <>
      <details
        data-setting-anchor="radio.reticulumPnHosting.settings"
        className="rounded-lg border border-orange-700 bg-orange-900/30 px-3 py-2 text-orange-300"
      >
        <summary className="cursor-pointer text-sm font-medium text-orange-200">
          {t('networkPanel.reticulumPnHosting.title')}
        </summary>
        <p className="mt-2 text-xs text-orange-200/80">
          {t('networkPanel.reticulumPnHosting.warning')}
        </p>
        <div className="mt-3 flex flex-wrap gap-3">
          <NumberField
            id="pn-peering-cost"
            label={t('networkPanel.reticulumPnHosting.peeringCost')}
            value={draft.peering_cost}
            min={0}
            max={255}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('peering_cost', n);
            }}
          />
          <NumberField
            id="pn-max-peering-cost"
            label={t('networkPanel.reticulumPnHosting.maxPeeringCost')}
            value={draft.max_peering_cost}
            min={0}
            max={255}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('max_peering_cost', n);
            }}
          />
          <NumberField
            id="pn-autopeer-maxdepth"
            label={t('networkPanel.reticulumPnHosting.autopeerMaxdepth')}
            value={draft.autopeer_maxdepth}
            min={0}
            max={64}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('autopeer_maxdepth', n);
            }}
          />
          <NumberField
            id="pn-max-peers"
            label={t('networkPanel.reticulumPnHosting.maxPeers')}
            value={draft.max_peers}
            min={1}
            max={256}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('max_peers', n);
            }}
          />
          <NumberField
            id="pn-stamp-cost"
            label={t('networkPanel.reticulumPnHosting.stampCost')}
            value={draft.propagation_stamp_cost}
            min={0}
            max={255}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('propagation_stamp_cost', n);
            }}
          />
          <NumberField
            id="pn-stamp-flex"
            label={t('networkPanel.reticulumPnHosting.stampFlex')}
            value={draft.propagation_stamp_flex}
            min={0}
            max={255}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('propagation_stamp_flex', n);
            }}
          />
          <NumberField
            id="pn-storage-mb"
            label={t('networkPanel.reticulumPnHosting.storageMb')}
            value={draft.message_storage_limit_mb}
            min={1}
            max={10_240}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('message_storage_limit_mb', n);
            }}
          />
          <NumberField
            id="pn-prop-limit"
            label={t('networkPanel.reticulumPnHosting.propagationLimitKb')}
            value={draft.propagation_limit_kb}
            min={1}
            max={102_400}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('propagation_limit_kb', n);
            }}
          />
          <NumberField
            id="pn-sync-limit"
            label={t('networkPanel.reticulumPnHosting.syncLimitKb')}
            value={draft.sync_limit_kb}
            min={1}
            max={102_400}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('sync_limit_kb', n);
            }}
          />
          <NumberField
            id="pn-delivery-limit"
            label={t('networkPanel.reticulumPnHosting.deliveryLimitKb')}
            value={draft.delivery_limit_kb}
            min={1}
            max={102_400}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('delivery_limit_kb', n);
            }}
          />
          <NumberField
            id="pn-announce-interval"
            label={t('networkPanel.reticulumPnHosting.announceIntervalSec')}
            value={draft.pn_announce_interval_sec}
            min={0}
            max={86_400}
            disabled={disabled || saving}
            onChange={(n) => {
              patch('pn_announce_interval_sec', n);
            }}
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-4 text-xs text-orange-100">
          <label
            data-setting-anchor="radio.reticulumPnHosting.autopeer"
            className="flex items-center gap-2"
          >
            <input
              type="checkbox"
              checked={draft.autopeer}
              disabled={disabled || saving}
              onChange={(e) => {
                patch('autopeer', e.target.checked);
              }}
              aria-label={t('networkPanel.reticulumPnHosting.autopeer')}
            />
            {t('networkPanel.reticulumPnHosting.autopeer')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.announce_at_start}
              disabled={disabled || saving}
              onChange={(e) => {
                patch('announce_at_start', e.target.checked);
              }}
              aria-label={t('networkPanel.reticulumPnHosting.announceAtStart')}
            />
            {t('networkPanel.reticulumPnHosting.announceAtStart')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.from_static_only}
              disabled={disabled || saving}
              onChange={(e) => {
                patch('from_static_only', e.target.checked);
              }}
              aria-label={t('networkPanel.reticulumPnHosting.fromStaticOnly')}
            />
            {t('networkPanel.reticulumPnHosting.fromStaticOnly')}
          </label>
          <label
            data-setting-anchor="radio.reticulumPnHosting.authRequired"
            className="flex items-center gap-2"
          >
            <input
              type="checkbox"
              checked={draft.auth_required}
              disabled={disabled || saving}
              onChange={(e) => {
                patch('auth_required', e.target.checked);
              }}
              aria-label={t('networkPanel.reticulumPnHosting.authRequired')}
            />
            {t('networkPanel.reticulumPnHosting.authRequired')}
          </label>
        </div>
        <p className="mt-2 text-xs text-orange-200">
          {t('networkPanel.reticulumPnHosting.enforceUnavailableTip')}
        </p>
        <label
          htmlFor="pn-node-name"
          data-setting-anchor="radio.reticulumPnHosting.nodeName"
          className="mt-3 block text-xs text-orange-200/90"
        >
          {t('networkPanel.reticulumPnHosting.nodeName')}
          <input
            id="pn-node-name"
            type="text"
            value={draft.node_name ?? ''}
            disabled={disabled || saving}
            onChange={(e) => {
              patch('node_name', e.target.value.trim() ? e.target.value : null);
            }}
            className="text-body bg-app-bg mt-1 block h-8 w-full max-w-md rounded-lg border border-orange-700/60 px-2.5 text-orange-100 focus:border-orange-500 focus:outline-none pointer-coarse:h-10"
            aria-label={t('networkPanel.reticulumPnHosting.nodeName')}
          />
        </label>
        <label
          htmlFor="pn-static-peers"
          data-setting-anchor="radio.reticulumPnHosting.staticPeers"
          className="mt-3 block text-xs text-orange-200/90"
        >
          {t('networkPanel.reticulumPnHosting.staticPeers')}
          <textarea
            id="pn-static-peers"
            rows={3}
            value={staticPeersText}
            disabled={disabled || saving}
            onChange={(e) => {
              const raw = e.target.value;
              setStaticPeersText(raw);
              patch('static_peers', parseStaticPeersInput(raw));
            }}
            onBlur={() => {
              setStaticPeersText(draft.static_peers.join('\n'));
            }}
            className="bg-app-bg mt-1 block w-full max-w-xl rounded-lg border border-orange-700/60 px-2 py-1.5 font-mono text-xs text-orange-100 focus:border-orange-500 focus:outline-none"
            aria-label={t('networkPanel.reticulumPnHosting.staticPeers')}
            placeholder={t('networkPanel.reticulumPnHosting.staticPeersPlaceholder')}
          />
        </label>
        <button
          type="button"
          disabled={disabled || saving}
          className="mt-3 rounded border border-orange-600 bg-orange-900/50 px-3 py-1.5 text-sm text-orange-100 hover:bg-orange-800/50 disabled:opacity-40"
          aria-label={t('networkPanel.reticulumPnHosting.saveAria')}
          onClick={() => {
            setPendingSave(true);
          }}
        >
          {saving
            ? t('networkPanel.reticulumPnHosting.saving')
            : t('networkPanel.reticulumPnHosting.save')}
        </button>
      </details>
      {pendingSave ? (
        <ConfirmModal
          title={t('networkPanel.reticulumPnHosting.saveConfirmTitle')}
          message={t('networkPanel.reticulumPnHosting.saveConfirmBody')}
          confirmLabel={t('networkPanel.reticulumPnHosting.saveConfirm')}
          danger
          onConfirm={() => {
            setPendingSave(false);
            setSaving(true);
            void (async () => {
              try {
                const ok = await setHostingPolicyOnSidecar(draft);
                if (ok) {
                  setDraftDirty(false);
                  setPolicySnapshot(draft);
                  setStaticPeersText(draft.static_peers.join('\n'));
                  addToast(t('networkPanel.reticulumPnHosting.saveOk'), 'success');
                } else {
                  const errKey =
                    useReticulumPropagationStore.getState().lastHostingPolicyError ??
                    'networkPanel.reticulumPnHosting.saveFailed';
                  addToast(t(asAppTranslationKey(errKey)), 'error');
                }
              } finally {
                setSaving(false);
              }
            })();
          }}
          onCancel={() => {
            setPendingSave(false);
          }}
        />
      ) : null}
    </>
  );
}
