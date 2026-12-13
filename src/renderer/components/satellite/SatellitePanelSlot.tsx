import { AppWindow, ArrowDownToLine, ExternalLink } from 'lucide-react-motion';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useSatellitePanelWindow } from '@/renderer/hooks/useSatellitePanelWindow';
import type { SatellitePanelSlot as SatellitePanelSlotId } from '@/shared/satellitePanel';

import { Button, IconButton } from '../ui/Button';

export function SatellitePanelPopOutButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <IconButton
      size="sm"
      variant="ghost"
      aria-label={t('satellitePanel.open')}
      onClick={onClick}
      icon={<ExternalLink aria-hidden className="h-3.5 w-3.5" />}
    />
  );
}

export function SatellitePanelPlaceholder({
  onShow,
  onDock,
}: {
  onShow: () => void;
  onDock: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t('satellitePanel.openElsewhere')}
      className="bg-app-bg text-ink-200 flex h-full min-h-0 items-center justify-center p-5"
    >
      <div className="border-ink-700 bg-deep-black rounded-card shadow-level-1 max-w-sm border p-5 text-center">
        <AppWindow aria-hidden className="text-muted mx-auto mb-3 h-6 w-6" />
        <h2 className="mb-1 text-sm font-medium">{t('satellitePanel.openElsewhere')}</h2>
        <p className="text-muted mb-4 text-xs leading-relaxed">
          {t('satellitePanel.openElsewhereHint')}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            size="sm"
            onClick={onShow}
            icon={<ExternalLink aria-hidden className="h-3.5 w-3.5" />}
          >
            {t('satellitePanel.show')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onDock}
            icon={<ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />}
          >
            {t('satellitePanel.moveBack')}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function SatellitePanelSlot({
  slot,
  snapshot,
  active = true,
  children,
}: {
  slot: SatellitePanelSlotId;
  snapshot: unknown;
  /** When the tab is parked, keep publishing but don't paint the placeholder. */
  active?: boolean;
  children: (windowAction: ReactNode | null) => ReactNode;
}) {
  const panel = useSatellitePanelWindow(slot, snapshot);
  const action = panel.available ? <SatellitePanelPopOutButton onClick={panel.popOut} /> : null;
  if (panel.open) {
    if (!active) return null;
    return <SatellitePanelPlaceholder onShow={panel.popOut} onDock={panel.dock} />;
  }
  return children(action);
}
