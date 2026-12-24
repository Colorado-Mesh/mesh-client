import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  COLORADO_MESH_ALLOWED_IATA_LIST,
  suggestColoradoMeshIata,
  unsupportedColoradoMeshIata,
} from '@/renderer/lib/coloradoMeshIata';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  loadMeshcoreIataAirports,
  meshcoreTopicPrefixFromIataSegment,
} from '@/renderer/lib/meshcoreMqttIataCatalog';

import { Button } from './ui/Button';

export interface ColoradoMeshIataWarningProps {
  id?: string;
  topicPrefix: string;
  onApplyTopicPrefix: (topicPrefix: string) => void;
  className?: string;
}

/**
 * Inline warning when Colorado Mesh is paired with an Area IATA outside its 16 allowed Colorado
 * codes (or `test`). Offers a one-click switch when a nearby Colorado code can be suggested.
 */
export function ColoradoMeshIataWarning({
  id,
  topicPrefix,
  onApplyTopicPrefix,
  className,
}: ColoradoMeshIataWarningProps) {
  const { t } = useTranslation();
  const unsupportedIata = unsupportedColoradoMeshIata(topicPrefix);
  const [suggested, setSuggested] = useState<{ forIata: string; code: string } | null>(null);

  useEffect(() => {
    if (!unsupportedIata) return;
    let cancelled = false;
    loadMeshcoreIataAirports()
      .then((airports) => {
        if (cancelled) return;
        const code = suggestColoradoMeshIata(unsupportedIata, airports);
        setSuggested(code ? { forIata: unsupportedIata, code } : null);
      })
      .catch((e: unknown) => {
        console.debug('[ColoradoMeshIataWarning] catalog load failed ' + errLikeToLogString(e));
      });
    return () => {
      cancelled = true;
    };
  }, [unsupportedIata]);

  if (!unsupportedIata) return null;
  const suggestion = suggested?.forIata === unsupportedIata ? suggested.code : null;

  return (
    <div
      id={id}
      role="status"
      className={`flex flex-wrap items-center gap-2 text-xs text-orange-400${className ? ` ${className}` : ''}`}
    >
      <p className="min-w-0 flex-1">
        {t('connectionPanel.coloradoUnsupportedIata', {
          iata: unsupportedIata,
          codes: COLORADO_MESH_ALLOWED_IATA_LIST,
        })}
      </p>
      {suggestion ? (
        <Button
          size="sm"
          onClick={() => {
            onApplyTopicPrefix(meshcoreTopicPrefixFromIataSegment(suggestion));
          }}
        >
          {t('connectionPanel.coloradoUseSuggestedIata', { iata: suggestion })}
        </Button>
      ) : null}
    </div>
  );
}
