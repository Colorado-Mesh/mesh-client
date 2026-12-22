import { useTranslation } from 'react-i18next';

import type { MeshcoreMqttPreset } from '@/renderer/lib/meshcoreMqttPresets';
import { MESHCORE_OBSERVER_ANALYZERS } from '@/renderer/lib/meshcoreObserverSettings';

import { CHECKBOX_CLASS, NOTICE_CLASS } from './ui/formClasses';

export interface MeshcorePacketLoggerFieldProps {
  /** Network preset of the chat connection being edited. */
  preset: MeshcoreMqttPreset;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/**
 * Packet logger on the chat connection. The observer does the same job for the analyzers it
 * covers, so there this only points to it, unless the logger is already on.
 */
export function MeshcorePacketLoggerField({
  preset,
  checked,
  onChange,
}: MeshcorePacketLoggerFieldProps) {
  const { t } = useTranslation();
  const observerCovers = MESHCORE_OBSERVER_ANALYZERS.some((analyzer) => analyzer.preset === preset);

  return (
    <div
      data-setting-anchor="connection.mqtt.meshcorePacketLogger"
      className={`flex items-start gap-2 ${NOTICE_CLASS.info}`}
    >
      {observerCovers && !checked ? (
        <p className="leading-snug">{t('connectionPanel.meshcorePacketLogger.useObserver')}</p>
      ) : (
        <>
          <input
            type="checkbox"
            id="meshcore-packet-logger"
            checked={checked}
            onChange={(e) => {
              onChange(e.target.checked);
            }}
            className={`${CHECKBOX_CLASS} mt-0.5`}
          />
          <label htmlFor="meshcore-packet-logger" className="cursor-pointer leading-snug">
            {t('connectionPanel.meshcorePacketLogger.label', {
              topic: `{topicPrefix}/meshcore/packets`,
            })}
          </label>
        </>
      )}
    </div>
  );
}
