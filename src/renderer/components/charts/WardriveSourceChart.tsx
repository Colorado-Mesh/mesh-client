import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChartTheme, wardriveRfMqttRows } from '@/renderer/lib/charts';
import type { WardriveSessionSummary } from '@/shared/hobbyistGapsContracts';

import { GroupedBarChart } from './GroupedBarChart';

export interface WardriveSourceChartProps {
  sessions: readonly WardriveSessionSummary[];
}

/** RF vs MQTT packet counts for recent wardrive sessions. */
export function WardriveSourceChart({ sessions }: WardriveSourceChartProps) {
  const { t } = useTranslation();
  const { theme } = useChartTheme();
  const rows = useMemo(
    () =>
      wardriveRfMqttRows(sessions).map((row) => ({
        label: row.label,
        a: row.rf,
        b: row.mqtt,
      })),
    [sessions],
  );

  return (
    <GroupedBarChart
      rows={rows}
      ariaLabel={t('charts.wardriveRfMqttAria')}
      title={t('charts.wardriveRfMqttTitle')}
      seriesA={t('tabs.rf')}
      seriesB={t('connectionPanel.tiles.mqtt')}
      colorA={theme.accent}
      colorB={theme.indigo}
      className="mt-2"
    />
  );
}
