/// <reference types="vite/client" />
import './styles.css';

import { type ComponentType, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';

import ErrorBoundary from './components/ErrorBoundary';
import { SecureSecretsStartup } from './components/SecureSecretsStartup';
import { getAppSettingsRaw, mergeAppSetting } from './lib/appSettingsStorage';
import { installBundledEmojiData } from './lib/bundledEmojiData';
import { convertSavedReadMarksOnce, observeSavedReadMarks } from './lib/chatPanelProtocolStorage';
import { installDevElectronApiStubIfNeeded } from './lib/devElectronApiStub';
import { errLikeToLogString } from './lib/errLikeToLogString';
import { hydrateDurableRendererSettings } from './lib/hydrateDurableRendererSettings';
import i18n from './lib/i18n';
import { IconMotionProvider } from './lib/icons/iconMotionContext';
import { installKeyboardOwnerGuard } from './lib/keyboardOwnerLayer';
import { ensureLocaleLoaded } from './lib/localeResources';
import { startLongTaskProbe } from './lib/longTaskProbe';
import { parseStoredJson } from './lib/parseStoredJson';
import {
  initReduceMotionDefaultIfAbsent,
  syncReduceMotionDatasetFromStorage,
} from './lib/reduceMotionPreference';
import {
  finalizeRendererPreferences,
  installRendererPreferencePersistence,
} from './lib/rendererPreferences';
import { installRendererUnhandledRejectionLogger } from './lib/rendererUnhandledRejection';
import { detectAppLocale, normalizeLocaleTag, resolveAppLocale } from './locales/languages';
import { hydrateDisplayUnits } from './stores/displayUnitsStore';
import { hydrateIncidentStore } from './stores/incidentStore';
import { hydrateReticulumDismissedContacts } from './stores/reticulumPeerStore';
import { hydrateScheduledBroadcastsStore } from './stores/scheduledBroadcastsStore';
import { hydrateWeatherFilterPreferences } from './stores/weatherFilterStore';

let appModulePromise: Promise<{ default: ComponentType }> | null = null;
function loadAppModule(): Promise<{ default: ComponentType }> {
  appModulePromise ??= import('./App').catch((err: unknown) => {
    appModulePromise = null;
    throw err;
  });
  return appModulePromise;
}

/** Shell-first: paint splash while App + protocol runtimes chunk loads in parallel. */
const App = lazy(loadAppModule);

function AppBootSplash() {
  return (
    <main className="bg-app-bg flex h-screen w-screen items-center justify-center">
      <output className="block" aria-busy="true">
        <h1 className="sr-only">{i18n.t('app.loadingApp')}</h1>
        <div className="bg-ink-700 h-8 w-8 animate-pulse rounded-full" aria-hidden />
      </output>
    </main>
  );
}

let stopPreferencePersistence: (() => void) | undefined;
import.meta.hot?.dispose(() => stopPreferencePersistence?.());

async function prepareRendererStorage(): Promise<void> {
  await Promise.all([
    hydrateDurableRendererSettings(),
    hydrateIncidentStore(),
    hydrateScheduledBroadcastsStore(),
    // Own chunk: keep team roster store out of the entry graph until hydrate runs.
    import('./stores/teamRosterStore').then((m) => m.hydrateTeamRosterStore()),
  ]);
}

async function finishRendererStorage(): Promise<void> {
  await finalizeRendererPreferences();
  hydrateDisplayUnits();
  // Durable localStorage keys are now populated for Zustand persist stores; overlap App chunk
  // load/parse with locale and read-mark initialization.
  void loadAppModule().catch(() => undefined);
  hydrateWeatherFilterPreferences();
  hydrateReticulumDismissedContacts();
  const storedLocale = parseStoredJson<{ locale?: unknown }>(
    getAppSettingsRaw(),
    'restored locale',
  )?.locale;
  const normalizedStored = normalizeLocaleTag(storedLocale);
  let language = resolveAppLocale(storedLocale);
  if (!normalizedStored) {
    const freshDb = await window.electronAPI.db.wasCreatedThisLaunch().catch((e: unknown) => {
      console.warn('mcL1614 [main] wasCreatedThisLaunch failed ' + errLikeToLogString(e));
      return false;
    });
    language = freshDb ? detectAppLocale() : 'en';
    mergeAppSetting('locale', language, 'main locale bootstrap');
    void window.electronAPI.appSettings.set('locale', language).catch((e: unknown) => {
      console.warn('mcL1615 [main] persist locale failed ' + errLikeToLogString(e));
    });
  }
  if (language !== i18n.language) {
    if (await ensureLocaleLoaded(i18n, language)) {
      await i18n.changeLanguage(language);
    }
  }
  stopPreferencePersistence ??= installRendererPreferencePersistence();
  // After the write-through (its flag must reach SQLite) and before App reads any read mark.
  convertSavedReadMarksOnce();
  // Every start: new receipts land above the saved marks, even while this clock is set back.
  observeSavedReadMarks();
  initReduceMotionDefaultIfAbsent();
  syncReduceMotionDatasetFromStorage();
  // Own chunk (not App): avoids deliver/store edges reshuffling the App entry past 1000 kB.
  void import('./lib/scheduledBroadcasts/bootScheduler')
    .then((m) => m.bootScheduledBroadcastScheduler())
    .catch((e: unknown) => {
      console.warn(
        'mcL1175 [main] scheduled broadcast scheduler boot failed:',
        e instanceof Error ? e.message : String(e),
      );
    });
}

if (import.meta.env.DEV) {
  void import('react')
    .then((React) =>
      import('react-dom').then((ReactDOM) =>
        import('@axe-core/react').then((axe) => axe.default(React.default, ReactDOM.default, 1000)),
      ),
    )
    .catch((e: unknown) => {
      console.warn(
        'mcL1176 [main] axe-core load failed:',
        e instanceof Error ? e.message : String(e),
      );
    });
}

installRendererUnhandledRejectionLogger();
// Always-on: long tasks land in Support rendererTimings without mesh-client:perf.
startLongTaskProbe();
// Linux emoji picker reads vendored data instead of cdn.jsdelivr.net (works offline).
installBundledEmojiData();
// Before the first render, so it runs ahead of every modal's own key listener.
installKeyboardOwnerGuard();

void (async () => {
  await ensureLocaleLoaded(i18n, i18n.language);

  installDevElectronApiStubIfNeeded();
  createRoot(document.getElementById('root')!).render(
    <I18nextProvider i18n={i18n}>
      <ErrorBoundary>
        <SecureSecretsStartup prepare={prepareRendererStorage} finish={finishRendererStorage}>
          <IconMotionProvider>
            <Suspense fallback={<AppBootSplash />}>
              <App />
            </Suspense>
          </IconMotionProvider>
        </SecureSecretsStartup>
      </ErrorBoundary>
    </I18nextProvider>,
  );
})().catch((e: unknown) => {
  console.error(
    'mcL1177 [main] renderer boot failed:',
    e instanceof Error ? (e.stack ?? e.message) : String(e),
  );
});
