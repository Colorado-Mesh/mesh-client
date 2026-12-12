import { useTranslation } from 'react-i18next';

import {
  maxConductedTxpowerForEirpCap,
  parseAntennaGainDbiField,
  reticulumRnodePresetAssumedAntennaGainDbi,
  reticulumRnodePresetMaxEirpDbm,
} from '@/shared/reticulumRnodeRfProfiles';

import { INPUT_BOX_CLASS } from '../ui/formClasses';

export function hzToMhzFieldValue(hz: number | null | undefined): string {
  if (hz == null) return '';
  return String(hz / 1_000_000);
}

export function parseMhzFieldToHz(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const mhz = Number.parseFloat(trimmed);
  if (!Number.isFinite(mhz) || mhz <= 0) return null;
  return Math.round(mhz * 1_000_000);
}

export function hzToKhzFieldValue(hz: number | null | undefined): string {
  if (hz == null) return '';
  return String(hz / 1_000);
}

export function parseKhzFieldToHz(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const khz = Number.parseFloat(trimmed);
  if (!Number.isFinite(khz) || khz <= 0) return null;
  return Math.round(khz * 1_000);
}

export interface RnodeRfFieldValues {
  frequencyMhz: string;
  bandwidthKhz: string;
  spreadingFactor: string;
  codingRate: string;
  txpower: string;
  antennaGainDbi: string;
}

export function RnodeRfParamFields({
  values,
  onChange,
  disabled,
  idPrefix,
  presetId,
  fieldsScope = 'full',
}: {
  values: RnodeRfFieldValues;
  onChange: (patch: Partial<RnodeRfFieldValues>) => void;
  disabled?: boolean;
  idPrefix: string;
  presetId?: string;
  /** Add flow for EIRP-capped presets: only antenna gain and conducted TX (preset owns other RF). */
  fieldsScope?: 'full' | 'eirpPowerOnly';
}) {
  const { t } = useTranslation();
  const maxEirpDbm = presetId ? reticulumRnodePresetMaxEirpDbm(presetId) : null;
  const antennaGain = parseAntennaGainDbiField(values.antennaGainDbi) ?? 0;
  const txpowerMax =
    maxEirpDbm != null ? maxConductedTxpowerForEirpCap(maxEirpDbm, antennaGain) : 30;
  const showFullRfParams = fieldsScope === 'full';
  return (
    <>
      {showFullRfParams ? (
        <>
          <label className="text-ink-400 text-xs" htmlFor={`${idPrefix}-frequency`}>
            {t('connectionPanel.reticulumInterfaces.rfFrequencyMhz')}
            <input
              id={`${idPrefix}-frequency`}
              type="number"
              step="0.001"
              min="0"
              value={values.frequencyMhz}
              disabled={disabled}
              onChange={(e) => {
                onChange({ frequencyMhz: e.target.value });
              }}
              className={`${INPUT_BOX_CLASS} mt-1 block w-28`}
            />
          </label>
          <label className="text-ink-400 text-xs" htmlFor={`${idPrefix}-bandwidth`}>
            {t('connectionPanel.reticulumInterfaces.rfBandwidthKhz')}
            <input
              id={`${idPrefix}-bandwidth`}
              type="number"
              step="1"
              min="0"
              value={values.bandwidthKhz}
              disabled={disabled}
              onChange={(e) => {
                onChange({ bandwidthKhz: e.target.value });
              }}
              className={`${INPUT_BOX_CLASS} mt-1 block w-24`}
            />
          </label>
          <label className="text-ink-400 text-xs" htmlFor={`${idPrefix}-sf`}>
            {t('connectionPanel.reticulumInterfaces.rfSpreadingFactor')}
            <input
              id={`${idPrefix}-sf`}
              type="number"
              step="1"
              min="5"
              max="12"
              value={values.spreadingFactor}
              disabled={disabled}
              onChange={(e) => {
                onChange({ spreadingFactor: e.target.value });
              }}
              className={`${INPUT_BOX_CLASS} mt-1 block w-16`}
            />
          </label>
          <label className="text-ink-400 text-xs" htmlFor={`${idPrefix}-cr`}>
            {t('connectionPanel.reticulumInterfaces.rfCodingRate')}
            <input
              id={`${idPrefix}-cr`}
              type="number"
              step="1"
              min="4"
              max="8"
              value={values.codingRate}
              disabled={disabled}
              onChange={(e) => {
                onChange({ codingRate: e.target.value });
              }}
              className={`${INPUT_BOX_CLASS} mt-1 block w-16`}
            />
          </label>
        </>
      ) : null}
      {maxEirpDbm != null ? (
        <label className="text-ink-400 text-xs" htmlFor={`${idPrefix}-antenna-gain`}>
          {t('connectionPanel.reticulumInterfaces.rfAntennaGainDbi')}
          <input
            id={`${idPrefix}-antenna-gain`}
            type="number"
            step="0.1"
            min="0"
            max="30"
            value={values.antennaGainDbi}
            disabled={disabled}
            onChange={(e) => {
              const antennaGainDbi = e.target.value;
              const gain = parseAntennaGainDbiField(antennaGainDbi) ?? 0;
              const cap = maxConductedTxpowerForEirpCap(maxEirpDbm, gain);
              const currentTx = Number.parseInt(values.txpower, 10);
              const patch: Partial<RnodeRfFieldValues> = { antennaGainDbi };
              if (Number.isFinite(currentTx) && currentTx > cap) {
                patch.txpower = String(cap);
              }
              onChange(patch);
            }}
            className={`${INPUT_BOX_CLASS} mt-1 block w-16`}
          />
        </label>
      ) : null}
      <label className="text-ink-400 text-xs" htmlFor={`${idPrefix}-txpower`}>
        {t('connectionPanel.reticulumInterfaces.rfTxPower')}
        <input
          id={`${idPrefix}-txpower`}
          type="number"
          step="1"
          min="1"
          max={txpowerMax}
          value={values.txpower}
          disabled={disabled}
          onChange={(e) => {
            onChange({ txpower: e.target.value });
          }}
          className={`${INPUT_BOX_CLASS} mt-1 block w-16`}
        />
      </label>
      {maxEirpDbm != null ? (
        <p className="text-2xs text-muted col-span-full max-w-md leading-snug">
          {t('connectionPanel.reticulumInterfaces.rfEirpCapHint', { maxEirp: maxEirpDbm })}
        </p>
      ) : null}
    </>
  );
}

export function defaultAntennaGainDbiForPreset(presetId: string): string {
  return String(reticulumRnodePresetAssumedAntennaGainDbi(presetId));
}
