import { useTranslation } from 'react-i18next';

import { useMeshProfiles } from '../hooks/useMeshProfiles';

export function MeshProfileSwitcher() {
  const { t } = useTranslation();
  const { profiles, activeProfileId, loaded, switchProfile } = useMeshProfiles();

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
          void switchProfile(value);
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
