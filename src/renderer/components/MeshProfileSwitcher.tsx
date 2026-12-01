import { useTranslation } from 'react-i18next';

import { useMeshProfiles } from '../hooks/useMeshProfiles';
import { errLikeToLogString } from '../lib/errLikeToLogString';
import { useToast } from './Toast';

export function MeshProfileSwitcher() {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { profiles, activeProfileId, loaded, switchProfile } = useMeshProfiles();

  const handleSwitch = async (id: string) => {
    try {
      await switchProfile(id);
    } catch (err) {
      console.warn('mcL1558 [MeshProfileSwitcher] switch failed ' + errLikeToLogString(err));
      addToast(
        t('appPanel.actionFailed', {
          message: err instanceof Error ? err.message : t('appPanel.unknownError'),
        }),
        'error',
      );
    }
  };

  if (!loaded || profiles.length <= 1) return null;

  return (
    <div
      data-setting-anchor="app.meshProfiles.activeProfile"
      className="max-w-[11rem] min-w-[8rem]"
    >
      <label className="sr-only" htmlFor="mesh-profile-header-select">
        {t('meshProfiles.headerSwitcherAria')}
      </label>
      <select
        id="mesh-profile-header-select"
        aria-label={t('meshProfiles.headerSwitcherAria')}
        className="bg-ink-900 border-ink-700 text-ink-100 focus:border-brand-green rounded-control w-full border px-2 py-1.5 text-sm"
        value={activeProfileId ?? ''}
        onChange={(e) => {
          const value = e.target.value;
          if (!value || value === activeProfileId) return;
          void handleSwitch(value);
        }}
      >
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );
}
