import { LifeBuoy } from 'lucide-react-motion';
import { useTranslation } from 'react-i18next';

import { ICON_MD } from '@/renderer/lib/icons/iconClass';
import { requestOpenTroubleshoot } from '@/renderer/lib/openTroubleshootRequest';

/**
 * Header entry for the app-wide Troubleshoot panel (logs, docs, AI). Accent foreground
 * (`text-bright-green`, contrast-checked against appBg) so it stands out from muted Search and
 * cyan Language without reading as an emergency (Quit stays red and last).
 */
export function TroubleshootHeaderButton() {
  const { t } = useTranslation();
  const label = t('help.supportOpenAria');

  return (
    <button
      type="button"
      onClick={() => {
        requestOpenTroubleshoot({ tab: 'now' });
      }}
      aria-label={label}
      title={label}
      className="text-bright-green hover:bg-sidebar-active-bg flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors"
    >
      <LifeBuoy aria-hidden className={ICON_MD} size={16} />
    </button>
  );
}
