import { useTranslation } from 'react-i18next';

import { useMqttProtocolRateStats } from '../hooks/useMqttProtocolRateStats';
import type { MeshProtocol } from '../lib/types';
import { MqttRateChart } from './charts/MqttRateChart';
import { PersistedCollapsible } from './ui/PersistedCollapsible';

/** One RX/TX rate chart for every MQTT session of the active protocol. */
export function MqttProtocolRateSection({
  protocol,
  active,
}: {
  protocol: MeshProtocol;
  active: boolean;
}) {
  const { t } = useTranslation();
  const rateSamples = useMqttProtocolRateStats({ protocol, active });
  if (!active || rateSamples.length === 0) return null;
  return (
    <div data-setting-anchor="connection.mqtt.protocolRate">
      <PersistedCollapsible
        sectionId="mqtt.protocolRate"
        title={t('charts.mqttProtocolRateTitle')}
        className="mt-1"
      >
        <MqttRateChart samples={rateSamples} />
      </PersistedCollapsible>
    </div>
  );
}
