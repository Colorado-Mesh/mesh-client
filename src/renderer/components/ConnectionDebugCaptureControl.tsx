import { useTranslation } from 'react-i18next';

import { useConnectionDebugCapture } from '../hooks/useConnectionDebugCapture';
import { buttonClassName } from './ui/Button';

/**
 * "Capture debug for 10 min" with the remaining window. Starting again while a window is open
 * extends it. Connection-only debug and info lines go to the log; it reverts by itself.
 */
export function ConnectionDebugCaptureControl() {
  const { t } = useTranslation();
  const { capture, failed, start } = useConnectionDebugCapture();
  const active = capture?.active === true && capture.untilMs !== null;
  return (
    <div className="space-y-1">
      <p className="text-muted text-2xs leading-snug" role="status">
        {active && capture.untilMs !== null
          ? t('connectionTroubleshooter.capture.active', {
              time: new Date(capture.untilMs).toLocaleTimeString(),
            })
          : capture && capture.linesCaptured > 0
            ? t('connectionTroubleshooter.capture.done', { count: capture.linesCaptured })
            : t('connectionTroubleshooter.capture.idle')}
      </p>
      <button
        type="button"
        className={buttonClassName('secondary', 'sm')}
        onClick={() => void start()}
        aria-label={
          active
            ? t('connectionTroubleshooter.capture.extendAria')
            : t('connectionTroubleshooter.capture.startAria')
        }
      >
        {active
          ? t('connectionTroubleshooter.capture.extend')
          : t('connectionTroubleshooter.capture.start')}
      </button>
      {failed ? (
        <p role="alert" className="text-2xs text-orange-300">
          {t('connectionTroubleshooter.capture.failed')}
        </p>
      ) : null}
    </div>
  );
}
