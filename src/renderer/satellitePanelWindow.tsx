/// <reference types="vite/client" />
import './styles.css';

import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';

import ErrorBoundary from './components/ErrorBoundary';
import { GlobalInstantTooltip } from './components/GlobalInstantTooltip';
import { SatellitePanelWindow } from './components/satellite/SatellitePanelWindow';
import { ToastProvider } from './components/Toast';
import { getAppSettingsRaw } from './lib/appSettingsStorage';
import { installDevElectronApiStubIfNeeded } from './lib/devElectronApiStub';
import { applyFontScale, loadFontScale } from './lib/fontScale';
import i18n from './lib/i18n';
import { IconMotionProvider } from './lib/icons/iconMotionContext';
import { ensureLocaleLoaded } from './lib/localeResources';
import { parseStoredJson } from './lib/parseStoredJson';
import { syncReduceMotionDatasetFromStorage } from './lib/reduceMotionPreference';
import { installRendererUnhandledRejectionLogger } from './lib/rendererUnhandledRejection';
import { applyThemeColors, loadThemeColors } from './lib/themeColors';
import { resolveAppLocale } from './locales/languages';

/** Entry for satellite-panel.html, a popped-out map, chat, rooms, RRC, or Nomad page. */
async function start(): Promise<void> {
  installRendererUnhandledRejectionLogger();
  installDevElectronApiStubIfNeeded();
  applyThemeColors(loadThemeColors());
  applyFontScale(loadFontScale());
  syncReduceMotionDatasetFromStorage();
  const storedLocale = parseStoredJson<{ locale?: unknown }>(
    getAppSettingsRaw(),
    'restored locale',
  )?.locale;
  const language = resolveAppLocale(storedLocale);
  if ((await ensureLocaleLoaded(i18n, language)) && language !== i18n.language) {
    await i18n.changeLanguage(language);
  }
  createRoot(document.getElementById('root')!).render(
    <I18nextProvider i18n={i18n}>
      <ErrorBoundary>
        <IconMotionProvider>
          <ToastProvider>
            <GlobalInstantTooltip />
            <SatellitePanelWindow />
          </ToastProvider>
        </IconMotionProvider>
      </ErrorBoundary>
    </I18nextProvider>,
  );
}

start().catch((cause: unknown) => {
  console.error(
    'mcL1628 [satellite-panel] window boot failed:',
    cause instanceof Error ? (cause.stack ?? cause.message) : String(cause),
  );
});
