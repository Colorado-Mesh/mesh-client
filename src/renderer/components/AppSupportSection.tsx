import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  latestConnectionFailureAt,
  shouldPromptForConnectionCapture,
} from '@/renderer/lib/connectionCapturePrompt';
import { requestOpenTroubleshoot } from '@/renderer/lib/openTroubleshootRequest';
import { useConnectionDiagnosticsStore } from '@/renderer/stores/connectionDiagnosticsStore';
import type { SupportBundleMode } from '@/shared/support-bundle.types';

import { buttonClassName } from './ui/Button';
import { SettingsCollapsible } from './ui/SettingsSection';

export interface AppSupportSectionProps {
  exporting: SupportBundleMode | null;
  onExport: (mode: SupportBundleMode) => Promise<void>;
}

export function AppSupportSection({ exporting, onExport }: AppSupportSectionProps) {
  const { t } = useTranslation();
  const [capturePrompt, setCapturePrompt] = useState(false);

  const handleExportGithub = useCallback(async (): Promise<void> => {
    let promptNeeded = false;
    try {
      const failureAt = latestConnectionFailureAt(
        useConnectionDiagnosticsStore.getState().byProtocol,
      );
      if (failureAt !== null) {
        const capture = await window.electronAPI.log.getConnectionDebugCaptureStatus();
        promptNeeded = shouldPromptForConnectionCapture(failureAt, capture, Date.now());
      }
    } catch (err) {
      // Never block an export on the capture check.
      console.debug('[AppSupportSection] capture check failed:', err);
    }
    if (promptNeeded) {
      setCapturePrompt(true);
      return;
    }
    await onExport('github');
  }, [onExport]);

  const handleStartCaptureFromPrompt = useCallback(async (): Promise<void> => {
    try {
      await window.electronAPI.log.startConnectionDebugCapture();
    } catch (err) {
      console.debug('[AppSupportSection] start capture failed:', err);
    }
    setCapturePrompt(false);
  }, []);

  return (
    <SettingsCollapsible
      title={t('appPanel.supportSection')}
      description={t('appPanel.supportSectionDesc')}
    >
      <p className="text-muted mb-3 text-xs" role="note">
        {t('appPanel.verboseLoggingSupportHint')}
      </p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div data-setting-anchor="app.support.troubleshoot" className="space-y-2">
          <button
            type="button"
            aria-label={t('help.supportOpenAria')}
            onClick={() => {
              requestOpenTroubleshoot({ tab: 'now' });
            }}
            className={buttonClassName('secondary', 'md')}
          >
            {t('help.supportOpen')}
          </button>
          <p className="text-muted text-xs">{t('help.aiEnableNudge')}</p>
        </div>
        <div data-setting-anchor="app.support.exportForGitHub" className="space-y-2">
          <button
            type="button"
            aria-label={t('appPanel.exportForGitHub')}
            disabled={exporting !== null}
            onClick={() => void handleExportGithub()}
            className={buttonClassName('primary', 'md')}
          >
            {exporting === 'github' ? t('common.loading') : t('appPanel.exportForGitHubButton')}
          </button>
          <p className="text-muted text-xs">{t('appPanel.exportForGitHubDesc')}</p>
          {capturePrompt ? (
            <div
              role="group"
              aria-label={t('connectionTroubleshooter.exportPrompt.title')}
              className="border-ink-700 rounded-card space-y-2 border p-3"
            >
              <p className="text-ink-200 text-xs font-semibold">
                {t('connectionTroubleshooter.exportPrompt.title')}
              </p>
              <p className="text-muted text-xs">
                {t('connectionTroubleshooter.exportPrompt.body')}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonClassName('primary', 'sm')}
                  aria-label={t('connectionTroubleshooter.exportPrompt.startCaptureAria')}
                  onClick={() => void handleStartCaptureFromPrompt()}
                >
                  {t('connectionTroubleshooter.exportPrompt.startCapture')}
                </button>
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  aria-label={t('connectionTroubleshooter.exportPrompt.exportAnywayAria')}
                  onClick={() => {
                    setCapturePrompt(false);
                    void onExport('github');
                  }}
                >
                  {t('connectionTroubleshooter.exportPrompt.exportAnyway')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
        <div data-setting-anchor="app.support.exportForDeveloper" className="space-y-2">
          <button
            type="button"
            aria-label={t('appPanel.exportForDeveloper')}
            disabled={exporting !== null}
            onClick={() => void onExport('developer')}
            className={buttonClassName('secondary', 'md')}
          >
            {exporting === 'developer'
              ? t('common.loading')
              : t('appPanel.exportForDeveloperButton')}
          </button>
          <p className="text-xs text-orange-300">{t('appPanel.exportForDeveloperWarning')}</p>
        </div>
      </div>
    </SettingsCollapsible>
  );
}
