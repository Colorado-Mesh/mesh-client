import { useTranslation } from 'react-i18next';

import type { PathCapability } from '@/shared/remote-types';
import { resolveRemoteReasonI18nKey } from '@/shared/remote-types';

import { asAppTranslationKey } from '../../lib/i18nKeys';

const SPEED_CLASSES: Record<PathCapability['speed'], string> = {
  high: 'border-green-700 bg-green-900/30 text-green-300',
  constrained: 'border-orange-700 bg-orange-900/30 text-orange-300',
  mixed: 'border-orange-700 bg-orange-900/30 text-orange-300',
  unknown: 'border-ink-600 bg-ink-800/50 text-ink-400',
};

export interface RemotePathCapabilityChipProps {
  capability: PathCapability | null;
  loading?: boolean;
}

/** Small chip surfacing rnsh/rncp path-speed gating; soft-warns on constrained/unknown paths. */
export function RemotePathCapabilityChip({
  capability,
  loading,
}: Readonly<RemotePathCapabilityChipProps>) {
  const { t } = useTranslation();

  if (loading) {
    return (
      <span className="text-label border-ink-600 bg-ink-800/50 text-ink-400 rounded-full border px-2 py-0.5">
        {t('reticulumRemote.pathCapability.checking')}
      </span>
    );
  }
  if (!capability) return null;

  const reasonI18nKey = resolveRemoteReasonI18nKey(capability.reason_key);
  const warn = capability.speed === 'constrained' || capability.speed === 'unknown';

  return (
    <span
      className={`text-label inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${SPEED_CLASSES[capability.speed]}`}
      title={reasonI18nKey ? t(asAppTranslationKey(reasonI18nKey)) : undefined}
    >
      {t(`reticulumRemote.pathCapability.speed.${capability.speed}`)}
      {capability.hops != null && (
        <span className="text-2xs opacity-80">
          {t('reticulumRemote.pathCapability.hops', { count: capability.hops })}
        </span>
      )}
      {warn && reasonI18nKey && (
        <span className="text-2xs opacity-90">· {t(asAppTranslationKey(reasonI18nKey))}</span>
      )}
    </span>
  );
}
