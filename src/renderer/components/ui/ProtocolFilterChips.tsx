import { useTranslation } from 'react-i18next';

import type {
  ProtocolFilterProtocol,
  ProtocolFilterValue,
} from '@/renderer/lib/protocolFilterStorage';

import { SegmentedControl } from './SegmentedControl';

const PROTOCOL_ORDER: readonly ProtocolFilterProtocol[] = [
  'meshtastic',
  'meshcore',
  'reticulum',
  'meshcom',
];

export interface ProtocolFilterChipsProps {
  value: ProtocolFilterValue;
  onChange: (value: ProtocolFilterValue) => void;
  /** Protocols present in the current candidate list; chips for absent ones are hidden. */
  available: readonly ProtocolFilterProtocol[];
}

/**
 * `All | Meshtastic | MeshCore | Reticulum | MeshCom` protocol filter for room/channel pickers.
 * Only protocols that actually have candidates render, so a single-radio user sees no dead tabs.
 */
export function ProtocolFilterChips({ value, onChange, available }: ProtocolFilterChipsProps) {
  const { t } = useTranslation();
  const present = new Set<ProtocolFilterProtocol>(available);
  const labels: Record<ProtocolFilterProtocol, string> = {
    meshtastic: t('weatherForecast.protocol.meshtastic'),
    meshcore: t('weatherForecast.protocol.meshcore'),
    reticulum: t('weatherForecast.protocol.reticulum'),
    meshcom: t('weatherForecast.protocol.meshcom'),
  };
  const options = [
    { value: 'all' as const, label: t('protocolFilter.all') },
    ...PROTOCOL_ORDER.filter((protocol) => present.has(protocol)).map((protocol) => ({
      value: protocol,
      label: labels[protocol],
    })),
  ];
  return (
    <SegmentedControl
      value={value}
      onChange={onChange}
      options={options}
      aria-label={t('protocolFilter.aria')}
      className="w-full"
    />
  );
}
