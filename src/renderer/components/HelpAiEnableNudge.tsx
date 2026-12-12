import { useTranslation } from 'react-i18next';

import { requestOpenSetting } from '@/renderer/lib/openSettingRequest';
import { AI_CATCH_UP_DOCS_URL } from '@/shared/docsSite';

import { buttonClassName } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';

export interface HelpAiEnableNudgeProps {
  variant: 'inline' | 'panel';
  /** Close the hosting modal/overlay before opening App → AI settings. */
  onBeforeOpenAiSettings?: () => void;
}

/**
 * Opt-in prompt for Catch up AI on troubleshooting surfaces. Opens App → AI settings only;
 * does not start downloads, probes, or inference.
 */
export function HelpAiEnableNudge({ variant, onBeforeOpenAiSettings }: HelpAiEnableNudgeProps) {
  const { t } = useTranslation();
  const openAiSettings = () => {
    onBeforeOpenAiSettings?.();
    requestOpenSetting({ slot: 'App', id: 'app.aiProvider' });
  };

  if (variant === 'panel') {
    return (
      <div
        className="border-ink-700 rounded-card space-y-3 border p-4"
        role="region"
        aria-label={t('help.aiEnableNudgeAria')}
      >
        <p className="text-ink-300 text-sm">{t('help.aiEnableNudge')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={buttonClassName('primary')}
            aria-label={t('help.aiEnableNudgeAria')}
            onClick={openAiSettings}
          >
            {t('help.aiEnableCta')}
          </button>
          <DocsSiteLink
            href={AI_CATCH_UP_DOCS_URL}
            labelKey="help.aiEnableLearnMore"
            aria-label={t('help.aiEnableLearnMore')}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className="border-ink-700 bg-secondary-dark/40 mt-2 flex flex-wrap items-center gap-2 rounded border px-3 py-2"
      role="region"
      aria-label={t('help.aiEnableNudgeAria')}
    >
      <p className="text-muted min-w-0 flex-1 text-xs leading-snug">{t('help.aiEnableNudge')}</p>
      <button
        type="button"
        className={buttonClassName('secondary')}
        aria-label={t('help.aiEnableNudgeAria')}
        onClick={openAiSettings}
      >
        {t('help.aiEnableCta')}
      </button>
      <DocsSiteLink
        href={AI_CATCH_UP_DOCS_URL}
        labelKey="help.aiEnableLearnMore"
        aria-label={t('help.aiEnableLearnMore')}
      />
    </div>
  );
}
