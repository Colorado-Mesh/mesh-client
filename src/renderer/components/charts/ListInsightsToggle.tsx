import { ChartColumn } from 'lucide-react-motion';
import { useTranslation } from 'react-i18next';

import { ICON_SM_PLUS } from '@/renderer/lib/icons/iconClass';
import { useListInsightsStore } from '@/renderer/stores/listInsightsStore';

import { Button } from '../ui/Button';

/** Toolbar control that shows/hides the list insights rail (app-wide). */
export function ListInsightsToggle() {
  const { t } = useTranslation();
  const railVisible = useListInsightsStore((s) => s.railVisible);
  const toggleRail = useListInsightsStore((s) => s.toggleRail);

  return (
    <Button
      size="sm"
      // Secondary when charts are hidden so the control is easier to find in dense list headers.
      variant={railVisible ? 'ghost' : 'secondary'}
      data-list-insights-toggle=""
      aria-label={t('charts.insightsToggleAria')}
      aria-pressed={railVisible}
      title={
        railVisible
          ? t('charts.insightsToggleHide')
          : `${t('charts.insightsToggle')} — ${t('charts.insightsHiddenHint')}`
      }
      onClick={() => {
        toggleRail();
      }}
      icon={<ChartColumn aria-hidden className={ICON_SM_PLUS} size={14} />}
    >
      {railVisible ? t('charts.insightsToggleHide') : t('charts.insightsToggle')}
    </Button>
  );
}
