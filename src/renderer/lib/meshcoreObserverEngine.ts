/**
 * Keeps main's MeshCore observer in step with the settings, the connected radio and its key.
 *
 * Every trigger runs the same pass: work out what should be observed right now, tell main, and open
 * a session to each chosen analyzer nobody serves yet. While the switch is off a pass does nothing.
 * Main owns the broker sessions, the status heartbeat and the "offline" message.
 */
import {
  MESHCORE_OBSERVER_RENEW_MS,
  type MeshcoreObserverConfig,
  meshcoreObserverConnectionId,
  type MeshcoreObserverStats,
} from '@/shared/meshcoreObserver';
import { MS_PER_MINUTE } from '@/shared/timeConstants';

import { useMeshcoreMqttFeedStatusStore } from '../stores/meshcoreMqttFeedStatusStore';
import {
  type MeshcoreObserverPhase,
  type MeshcoreObserverRadioView,
  useMeshcoreObserverStore,
} from '../stores/meshcoreObserverStore';
import { errLikeToLogString } from './errLikeToLogString';
import {
  meshcoreClientKeyHexFromIdentity,
  meshcoreIdentityHasPrivateKey,
  readMeshcoreIdentityAsync,
} from './letsMeshJwt';
import { type MeshcoreMqttConnectFailure, prepareMeshcoreMqttConnect } from './meshcoreMqttConnect';
import {
  MESHCORE_OBSERVER_CHANGED_EVENT,
  meshcoreObserverProfileIdFromEvent,
} from './meshcoreObserverFlags';
import {
  loadMeshcoreObserverSettings,
  MESHCORE_OBSERVER_ANALYZERS,
  type MeshcoreObserverAnalyzer,
  type MeshcoreObserverAnalyzerId,
  meshcoreObserverMqttSettings,
  meshcoreObserverReady,
} from './meshcoreObserverSettings';
import { meshcoreSelfInfoBwToDisplayKhz, meshcoreSelfInfoFreqToDisplayHz } from './meshcoreUtils';

/** An analyzer whose retries ran out gets another chance this often. */
export const MESHCORE_OBSERVER_RETRY_MS = 30 * MS_PER_MINUTE;

const IDENTITY_UPDATED_EVENT = 'meshclient:meshcoreIdentityUpdated';
const LIMIT_ERROR_KEY = 'connectionPanel.meshcoreObserver.limit';

type ObservedRadio = Omit<MeshcoreObserverConfig, 'topicPrefix' | 'servers'>;

/** The radio as the analyzers see it. Location is left out on purpose. */
function observedRadio(view: MeshcoreObserverRadioView | null): ObservedRadio | null {
  if (view?.status !== 'configured' && view?.status !== 'stale') return null;
  // OpenHop companions close the link and stay "configured"; nothing is heard over it.
  if (view.isLinkClosed()) return null;
  const self = view.selfInfo;
  const publicKey = self
    ? meshcoreClientKeyHexFromIdentity({ public_key: Array.from(self.publicKey) })
    : null;
  if (!self || !publicKey) return null;
  const { radioFreq, radioBw, radioSf, radioCr } = self;
  return {
    publicKey,
    origin: self.name?.trim() || 'mesh-client',
    model: view.manufacturerModel?.trim() || undefined,
    firmwareVersion: view.firmwareVersion?.trim() || undefined,
    radio:
      radioFreq && radioBw && radioSf && radioCr
        ? [
            meshcoreSelfInfoFreqToDisplayHz(radioFreq) / 1e6,
            meshcoreSelfInfoBwToDisplayKhz(radioBw),
            radioSf,
            radioCr,
          ].join(',')
        : undefined,
    stats: observedStats(view),
  };
}

function observedStats({
  localStats,
}: MeshcoreObserverRadioView): MeshcoreObserverStats | undefined {
  if (!localStats) return undefined;
  const { recv, sent, nRecvErrors, ...rest } = localStats;
  const stats: MeshcoreObserverStats = {
    batteryMilliVolts: rest.batteryMilliVolts,
    uptimeSecs: rest.uptimeSecs,
    queueLen: rest.queueLen,
    noiseFloor: rest.noiseFloor,
    lastRssi: rest.lastRssi,
    lastSnr: rest.lastSnr,
    txAirSecs: rest.txAirSecs,
    rxAirSecs: rest.rxAirSecs,
    packetsReceived: recv,
    packetsSent: sent,
    receiveErrors: nRecvErrors,
  };
  return Object.fromEntries(Object.entries(stats).filter(([, value]) => Number.isFinite(value)));
}

/** True after main was given a config, so "off" costs no IPC for people who never use this. */
let mainObserving = false;

async function rest(phase: MeshcoreObserverPhase): Promise<void> {
  useMeshcoreObserverStore.setState({ phase, failures: {} });
  if (!mainObserving) return;
  mainObserving = false;
  await window.electronAPI.mqtt.setMeshcoreObserver(null);
}

function setFailure(
  id: MeshcoreObserverAnalyzerId,
  failure: MeshcoreMqttConnectFailure | undefined,
): void {
  const { failures } = useMeshcoreObserverStore.getState();
  if (failures[id] === failure) return;
  const others = Object.fromEntries(Object.entries(failures).filter(([key]) => key !== id));
  useMeshcoreObserverStore.setState({
    failures: failure ? { ...others, [id]: failure } : others,
  });
}

function connectFailure(error: unknown): MeshcoreMqttConnectFailure {
  const message = error instanceof Error ? error.message : String(error);
  return /limit reached/i.test(message) ? { errorKey: LIMIT_ERROR_KEY, message } : { message };
}

async function openSession(analyzer: MeshcoreObserverAnalyzer, topicPrefix: string): Promise<void> {
  setFailure(analyzer.id, undefined);
  const prepared = await prepareMeshcoreMqttConnect({
    preset: analyzer.preset,
    settings: meshcoreObserverMqttSettings(analyzer, topicPrefix),
  });
  if (!prepared.ok) {
    setFailure(analyzer.id, prepared.failure);
    return;
  }
  try {
    await window.electronAPI.mqtt.connect({
      ...prepared.settings,
      mqttTransportProtocol: 'meshcore',
      connectionId: meshcoreObserverConnectionId(analyzer.id),
      role: 'feed',
    });
  } catch (e) {
    // Main already logged it; the panel shows it beside the analyzer.
    console.debug('[meshcoreObserver] connect failed ' + errLikeToLogString(e));
    setFailure(analyzer.id, connectFailure(e));
  }
}

async function runPass(
  retryErrors: boolean,
  retryBackoff: boolean,
  profileIdOverride?: string,
): Promise<void> {
  const settings = loadMeshcoreObserverSettings(profileIdOverride);
  if (!settings.enabled) return rest('off');
  if (!meshcoreObserverReady(settings)) return rest('setup');
  const radio = observedRadio(useMeshcoreObserverStore.getState().radio);
  if (!radio) return rest('radio');
  // The login must be signed by the radio that is connected now, not by one used earlier.
  const identity = await readMeshcoreIdentityAsync();
  if (
    !meshcoreIdentityHasPrivateKey() ||
    meshcoreClientKeyHexFromIdentity(identity) !== radio.publicKey
  ) {
    return rest('key');
  }

  const analyzers = MESHCORE_OBSERVER_ANALYZERS.filter(({ id }) => settings.analyzers.includes(id));
  mainObserving = true;
  await window.electronAPI.mqtt.setMeshcoreObserver({
    ...radio,
    topicPrefix: settings.topicPrefix,
    servers: analyzers.map(({ server }) => server),
  });
  useMeshcoreObserverStore.setState({ phase: 'running' });

  const { servers, sharedServers, retryingServers } =
    await window.electronAPI.mqtt.getMeshcoreObserverState();
  for (const analyzer of analyzers) {
    const status = servers[analyzer.server];
    if (status === 'connected') setFailure(analyzer.id, undefined);
    if (status === 'connected' || status === 'connecting') continue;
    const failed = useMeshcoreObserverStore.getState().failures[analyzer.id] !== undefined;
    const shared = sharedServers?.includes(analyzer.server) === true;
    const retrying = retryingServers?.includes(analyzer.server) === true;
    if (status === 'error') {
      if (!retryErrors || shared) continue;
      // Main leaves a terminal-error session in place until retried.
      await window.electronAPI.mqtt.disconnect(
        'meshcore',
        meshcoreObserverConnectionId(analyzer.id),
      );
    } else if (retrying || shared) {
      // Main already holds a session waiting in exponential reconnect backoff; only a manual
      // Retry interrupts an observer-owned session, and shared chat/feed sessions stay untouched.
      if (!retryBackoff || shared) continue;
      await window.electronAPI.mqtt.disconnect(
        'meshcore',
        meshcoreObserverConnectionId(analyzer.id),
      );
    } else if (failed) {
      if (!retryErrors) continue;
      // Main leaves a failed session alone while it waits to try again; a retry does not wait.
      await window.electronAPI.mqtt.disconnect(
        'meshcore',
        meshcoreObserverConnectionId(analyzer.id),
      );
    }
    await openSession(analyzer, settings.topicPrefix);
  }
}

let running: Promise<void> | null = null;
let runAgain = false;
let retryRequested = false;
let retryBackoffRequested = false;
let profileOverride: string | undefined;

/**
 * Bring main in line with the current settings and radio. Calls during a pass share one follow-up
 * pass, so the last change always wins. `retryErrors` reopens analyzers that gave up or failed;
 * `retryBackoff` also interrupts observer-owned sessions currently waiting in reconnect backoff
 * (used only by an explicit user Retry click, never by the periodic background timer).
 */
export function reconcileMeshcoreObserver(options?: {
  retryErrors?: boolean;
  retryBackoff?: boolean;
  profileId?: string;
}): Promise<void> {
  if (options?.profileId !== undefined) profileOverride = options.profileId;
  retryRequested ||= options?.retryErrors === true;
  retryBackoffRequested ||= options?.retryBackoff === true;
  runAgain = true;
  running ??= (async () => {
    try {
      while (runAgain) {
        const retryErrors = retryRequested;
        const retryBackoff = retryBackoffRequested;
        const currentProfile = profileOverride;
        runAgain = false;
        retryRequested = false;
        retryBackoffRequested = false;
        await runPass(retryErrors, retryBackoff, currentProfile);
      }
    } catch (e) {
      console.warn('mcL1664 [meshcoreObserver] update failed ' + errLikeToLogString(e));
    } finally {
      running = null;
    }
  })();
  return running;
}

function analyzerIdForConnection(connectionId?: string): MeshcoreObserverAnalyzerId | undefined {
  return MESHCORE_OBSERVER_ANALYZERS.find(
    ({ id }) => meshcoreObserverConnectionId(id) === connectionId,
  )?.id;
}

/** Follow settings, radio, key and connection changes until the returned function is called. */
export function startMeshcoreObserver(profileIdOverride?: string): () => void {
  if (profileIdOverride) profileOverride = profileIdOverride;
  const reconcile = () => void reconcileMeshcoreObserver();
  let lastTopicPrefix = loadMeshcoreObserverSettings(profileOverride).topicPrefix;
  const onSettings = (event: Event) => {
    const nextProfileId = meshcoreObserverProfileIdFromEvent(event);
    profileOverride = nextProfileId;
    const next = loadMeshcoreObserverSettings(nextProfileId);
    const topicChanged = next.topicPrefix !== lastTopicPrefix;
    lastTopicPrefix = next.topicPrefix;
    if (!next.enabled || topicChanged) {
      useMeshcoreObserverStore.setState({ failures: {} });
    } else {
      // Keep failures on still-checked analyzers so toggling another box does not hide them.
      const prev = useMeshcoreObserverStore.getState().failures;
      const kept = Object.fromEntries(
        Object.entries(prev).filter(([id]) =>
          next.analyzers.includes(id as MeshcoreObserverAnalyzerId),
        ),
      );
      useMeshcoreObserverStore.setState({ failures: kept });
    }
    reconcile();
  };
  window.addEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, onSettings);
  window.addEventListener(IDENTITY_UPDATED_EVENT, reconcile);
  const offRadio = useMeshcoreObserverStore.subscribe((state, previous) => {
    if (state.radio !== previous.radio) reconcile();
  });
  const offStatus = useMeshcoreMqttFeedStatusStore.subscribe(() => {
    // A session elsewhere came or went, so a connection slot may be free again.
    for (const { id } of MESHCORE_OBSERVER_ANALYZERS) {
      const failure = useMeshcoreObserverStore.getState().failures[id];
      if (failure?.errorKey === LIMIT_ERROR_KEY) setFailure(id, undefined);
    }
    reconcile();
  });
  const offError = window.electronAPI.mqtt.onError(({ error, connectionId }) => {
    const id = analyzerIdForConnection(connectionId);
    if (id) setFailure(id, { message: error });
  });
  const renew = setInterval(reconcile, MESHCORE_OBSERVER_RENEW_MS);
  const retry = setInterval(() => {
    void reconcileMeshcoreObserver({ retryErrors: true });
  }, MESHCORE_OBSERVER_RETRY_MS);
  reconcile();
  return () => {
    window.removeEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, onSettings);
    window.removeEventListener(IDENTITY_UPDATED_EVENT, reconcile);
    offRadio();
    offStatus();
    offError();
    clearInterval(renew);
    clearInterval(retry);
  };
}

/** @internal */
export function resetMeshcoreObserverEngineForTests(): void {
  mainObserving = false;
  running = null;
  runAgain = false;
  retryRequested = false;
  retryBackoffRequested = false;
  profileOverride = undefined;
}
