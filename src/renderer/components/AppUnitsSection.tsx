import { useTranslation } from 'react-i18next';

import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';

import { Button } from './ui/Button';
import { SELECT_BOX_CLASS } from './ui/formClasses';
import { SettingsCollapsible } from './ui/SettingsSection';

export function AppUnitsSection() {
  const { t } = useTranslation();
  const system = useDisplayUnitsStore((s) => s.system);
  const units = useDisplayUnitsStore((s) => s.units);
  const setSystem = useDisplayUnitsStore((s) => s.setSystem);
  const setDistance = useDisplayUnitsStore((s) => s.setDistance);
  const setTemperature = useDisplayUnitsStore((s) => s.setTemperature);
  const setWind = useDisplayUnitsStore((s) => s.setWind);
  const setPrecip = useDisplayUnitsStore((s) => s.setPrecip);
  const resetToSystem = useDisplayUnitsStore((s) => s.resetToSystem);

  const detectedSystemKey =
    units.distance === 'miles' && units.temperature === 'f'
      ? 'appPanel.unitsSystemImperial'
      : units.distance === 'km' && units.temperature === 'c'
        ? 'appPanel.unitsSystemMetric'
        : 'appPanel.unitsSystemCustom';

  return (
    <SettingsCollapsible title={t('appPanel.unitsSection')} anchorId="app.units">
      <div className="space-y-3">
        <label data-setting-anchor="app.units.system" className="block text-sm">
          {t('appPanel.unitsSystem')}
          <select
            aria-label={t('appPanel.unitsSystem')}
            className={`${SELECT_BOX_CLASS} mt-1 w-full`}
            value={system}
            onChange={(e) => {
              const value = e.target.value;
              if (
                value === 'auto' ||
                value === 'metric' ||
                value === 'imperial' ||
                value === 'custom'
              ) {
                setSystem(value);
              }
            }}
          >
            <option value="auto">{t('appPanel.unitsSystemAuto')}</option>
            <option value="metric">{t('appPanel.unitsSystemMetric')}</option>
            <option value="imperial">{t('appPanel.unitsSystemImperial')}</option>
            <option value="custom">{t('appPanel.unitsSystemCustom')}</option>
          </select>
        </label>
        {system === 'auto' ? (
          <p className="text-muted text-xs">
            {t('appPanel.unitsDetected', { system: t(detectedSystemKey) })}
          </p>
        ) : (
          <p className="text-muted text-xs">{t('appPanel.unitsAutoHint')}</p>
        )}

        <label data-setting-anchor="app.units.distance" className="block text-sm">
          {t('appPanel.unitsDistance')}
          <select
            aria-label={t('appPanel.unitsDistance')}
            className={`${SELECT_BOX_CLASS} mt-1 w-full`}
            value={units.distance}
            onChange={(e) => {
              if (e.target.value === 'miles' || e.target.value === 'km') {
                setDistance(e.target.value);
              }
            }}
          >
            <option value="miles">{t('appPanel.unitMiles')}</option>
            <option value="km">{t('appPanel.unitKm')}</option>
          </select>
        </label>

        <label data-setting-anchor="app.units.temperature" className="block text-sm">
          {t('appPanel.unitsTemperature')}
          <select
            aria-label={t('appPanel.unitsTemperature')}
            className={`${SELECT_BOX_CLASS} mt-1 w-full`}
            value={units.temperature}
            onChange={(e) => {
              if (e.target.value === 'c' || e.target.value === 'f') {
                setTemperature(e.target.value);
              }
            }}
          >
            <option value="c">{t('appPanel.unitCelsius')}</option>
            <option value="f">{t('appPanel.unitFahrenheit')}</option>
          </select>
        </label>

        <label data-setting-anchor="app.units.wind" className="block text-sm">
          {t('appPanel.unitsWind')}
          <select
            aria-label={t('appPanel.unitsWind')}
            className={`${SELECT_BOX_CLASS} mt-1 w-full`}
            value={units.wind}
            onChange={(e) => {
              const value = e.target.value;
              if (value === 'kmh' || value === 'mph' || value === 'ms' || value === 'kn') {
                setWind(value);
              }
            }}
          >
            <option value="kmh">{t('appPanel.unitKmh')}</option>
            <option value="mph">{t('appPanel.unitMph')}</option>
            <option value="ms">{t('appPanel.unitMs')}</option>
            <option value="kn">{t('appPanel.unitKnots')}</option>
          </select>
        </label>

        <label data-setting-anchor="app.units.precip" className="block text-sm">
          {t('appPanel.unitsPrecip')}
          <select
            aria-label={t('appPanel.unitsPrecip')}
            className={`${SELECT_BOX_CLASS} mt-1 w-full`}
            value={units.precip}
            onChange={(e) => {
              if (e.target.value === 'mm' || e.target.value === 'in') {
                setPrecip(e.target.value);
              }
            }}
          >
            <option value="mm">{t('appPanel.unitMillimeters')}</option>
            <option value="in">{t('appPanel.unitInches')}</option>
          </select>
        </label>

        <div data-setting-anchor="app.units.reset">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label={t('appPanel.unitsResetToSystem')}
            onClick={() => {
              resetToSystem();
            }}
          >
            {t('appPanel.unitsResetToSystem')}
          </Button>
        </div>
      </div>
    </SettingsCollapsible>
  );
}
