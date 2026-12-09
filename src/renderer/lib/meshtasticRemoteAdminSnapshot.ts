import { Admin } from '@meshtastic/protobufs';

import type { MeshtasticLoraConfig } from '@/shared/meshtasticUrlEncoder';

import { errLikeToLogString } from './errLikeToLogString';
import {
  delayMs,
  type MeshtasticRemoteAdminClient,
  normalizeRemoteAdminError,
  REMOTE_ADMIN_CHANNEL_FETCH_DELAY_MS,
  REMOTE_ADMIN_CHANNEL_LOOP_START_DELAY_MS,
  REMOTE_ADMIN_CHANNEL_MAX_ATTEMPTS,
  REMOTE_ADMIN_CHANNEL_RETRY_BACKOFF_MS,
  REMOTE_ADMIN_CONFIG_FETCH_DELAY_MS,
  REMOTE_ADMIN_ESSENTIAL_FETCH_DELAY_MS,
  REMOTE_ADMIN_ESSENTIAL_MAX_ATTEMPTS,
  REMOTE_ADMIN_ESSENTIAL_RESPONSE_TIMEOUT_MS,
  REMOTE_ADMIN_LORA_CONFIG_MAX_ATTEMPTS,
  REMOTE_ADMIN_LORA_CONFIG_RETRY_BACKOFF_MS,
  REMOTE_ADMIN_READ_SEND_OPTIONS,
} from './meshtasticRemoteAdmin';
import {
  REMOTE_ADMIN_MODULE_CONFIG_FETCH_COUNT,
  REMOTE_ADMIN_MODULE_CONFIG_FETCHES,
} from './meshtasticRemoteAdminModuleFetches';
import type { MeshtasticRemoteConfigSnapshot } from './types';

export { REMOTE_ADMIN_MODULE_CONFIG_FETCH_COUNT };

const MODULE_CONFIG_FETCHES = REMOTE_ADMIN_MODULE_CONFIG_FETCHES;

const DEFERRED_CONFIG_TYPES = [
  Admin.AdminMessage_ConfigType.DEVICE_CONFIG,
  Admin.AdminMessage_ConfigType.POSITION_CONFIG,
  Admin.AdminMessage_ConfigType.POWER_CONFIG,
  Admin.AdminMessage_ConfigType.NETWORK_CONFIG,
  Admin.AdminMessage_ConfigType.DISPLAY_CONFIG,
  Admin.AdminMessage_ConfigType.BLUETOOTH_CONFIG,
] as const;

function configPayloadCase(value: unknown): string | undefined {
  const cfg = value as { payloadVariant?: { case?: string; value?: unknown } };
  return cfg.payloadVariant?.case;
}

function configPayloadValue(value: unknown): unknown {
  const cfg = value as { payloadVariant?: { case?: string; value?: unknown } };
  return cfg.payloadVariant?.value;
}

function moduleConfigKeyFromResponse(value: unknown): string | undefined {
  const cfg = value as { payloadVariant?: { case?: string } };
  const rawCase = cfg.payloadVariant?.case;
  if (!rawCase) return undefined;
  if (rawCase === 'external_notification') return 'externalNotification';
  if (rawCase === 'store_forward') return 'storeForward';
  if (rawCase === 'range_test') return 'rangeTest';
  if (rawCase === 'canned_message') return 'cannedMessage';
  if (rawCase === 'remote_hardware') return 'remoteHardware';
  if (rawCase === 'neighbor_info') return 'neighborInfo';
  if (rawCase === 'ambient_lighting') return 'ambientLighting';
  if (rawCase === 'detection_sensor') return 'detectionSensor';
  if (rawCase === 'traffic_management') return 'trafficManagement';
  if (rawCase === 'mesh_beacon') return 'meshBeacon';
  if (rawCase === 'status_message' || rawCase === 'statusMessage') return 'statusmessage';
  return rawCase;
}

function parseChannelEntry(channel: unknown, index: number) {
  const ch = channel as {
    index?: number;
    role?: number;
    settings?: {
      name?: string;
      psk?: Uint8Array;
      uplinkEnabled?: boolean;
      downlinkEnabled?: boolean;
      positionPrecision?: number;
    };
  };
  const settings = ch.settings;
  return {
    index: ch.index ?? index,
    name: settings?.name ?? '',
    role: ch.role ?? 0,
    psk: settings?.psk ?? new Uint8Array(),
    uplinkEnabled: settings?.uplinkEnabled ?? false,
    downlinkEnabled: settings?.downlinkEnabled ?? false,
    positionPrecision: settings?.positionPrecision ?? 0,
  };
}

function isChannelEntryEmpty(entry: ReturnType<typeof parseChannelEntry>): boolean {
  return entry.role === 0 && entry.name.length === 0 && entry.psk.length === 0;
}

function parseSecurityConfig(value: unknown): MeshtasticRemoteConfigSnapshot['securityConfig'] {
  const sec = configPayloadValue(value) as {
    publicKey?: Uint8Array;
    privateKey?: Uint8Array;
    adminKey?: Uint8Array[];
    isManaged?: boolean;
    serialEnabled?: boolean;
    debugLogApiEnabled?: boolean;
    adminChannelEnabled?: boolean;
  } | null;
  if (!sec) return null;
  return {
    publicKey: sec.publicKey ?? new Uint8Array(),
    adminKey: sec.adminKey ?? [],
    isManaged: sec.isManaged ?? false,
    serialEnabled: sec.serialEnabled ?? false,
    debugLogApiEnabled: sec.debugLogApiEnabled ?? false,
    adminChannelEnabled: sec.adminChannelEnabled ?? false,
  };
}

function parseOwner(value: unknown): MeshtasticRemoteConfigSnapshot['deviceOwner'] {
  const owner = value as { longName?: string; shortName?: string; isLicensed?: boolean };
  if (!owner.longName && !owner.shortName) return null;
  return {
    longName: owner.longName ?? '',
    shortName: owner.shortName ?? '',
    isLicensed: owner.isLicensed ?? false,
  };
}

function applyConfigResultsToSnapshot(
  snapshot: Partial<MeshtasticRemoteConfigSnapshot>,
  configResults: { value: unknown }[],
): void {
  for (const { value } of configResults) {
    if (value == null) continue;
    const caseName = configPayloadCase(value);
    const payload = configPayloadValue(value);
    if (caseName && payload != null) {
      snapshot.configSlices ??= {};
      snapshot.configSlices[caseName] = payload;
    }
    if (caseName === 'lora') {
      snapshot.loraConfig = payload as MeshtasticLoraConfig;
    } else if (caseName === 'security') {
      snapshot.securityConfig = parseSecurityConfig(value);
    } else if (caseName === 'position') {
      const pos = payload as { fixedPosition?: boolean; gpsMode?: number } | undefined;
      if (pos) {
        snapshot.deviceFixedPosition = pos.fixedPosition ?? null;
        snapshot.deviceGpsMode = pos.gpsMode ?? null;
      }
    } else if (caseName === 'telemetry') {
      const tel = payload as {
        deviceUpdateInterval?: number;
        device_update_interval?: number;
      };
      const interval = tel.deviceUpdateInterval ?? tel.device_update_interval;
      if (typeof interval === 'number') {
        snapshot.telemetryDeviceUpdateInterval = interval;
      }
    }
  }
}

async function ensureRemoteSessionKey(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<void> {
  await client.ensureSessionKey(destNodeNum);
}

async function fetchConfigTypes(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
  configTypes: readonly (typeof Admin.AdminMessage_ConfigType)[keyof typeof Admin.AdminMessage_ConfigType][],
  interFetchDelayMs: number,
  options?: {
    continueOnNonLoraFailure?: boolean;
    loraRetryOptions?: {
      maxAttempts?: number;
      backoffMs?: number;
      sendOptions?: Parameters<MeshtasticRemoteAdminClient['getRemoteConfig']>[2];
    };
  },
): Promise<{
  configResults: { type: (typeof configTypes)[number]; value: unknown }[];
  loraConfigFetchFailed: boolean;
  loraConfigFetchError: string | undefined;
}> {
  const configResults: { type: (typeof configTypes)[number]; value: unknown }[] = [];
  let loraConfigFetchFailed = false;
  let loraConfigFetchError: string | undefined;

  for (const [index, type] of configTypes.entries()) {
    if (index > 0 && interFetchDelayMs > 0) {
      await delayMs(interFetchDelayMs);
    }

    if (type === Admin.AdminMessage_ConfigType.LORA_CONFIG) {
      try {
        const loraRetry = options?.loraRetryOptions;
        const value = await client.getRemoteConfigWithRetry(destNodeNum, type, {
          maxAttempts: loraRetry?.maxAttempts ?? REMOTE_ADMIN_LORA_CONFIG_MAX_ATTEMPTS,
          backoffMs: loraRetry?.backoffMs ?? REMOTE_ADMIN_LORA_CONFIG_RETRY_BACKOFF_MS,
          sendOptions: loraRetry?.sendOptions,
        });
        configResults.push({ type, value });
      } catch (e) {
        loraConfigFetchFailed = true;
        loraConfigFetchError = normalizeRemoteAdminError(e);
        console.warn(
          'mcL0972 [fetchMeshtasticRemoteConfigSnapshot] LoRa config fetch failed ' +
            errLikeToLogString(e),
        );
        configResults.push({ type, value: null });
      }
      continue;
    }

    if (options?.continueOnNonLoraFailure) {
      try {
        const value = await client.getRemoteConfig(destNodeNum, type);
        configResults.push({ type, value });
      } catch (e) {
        console.warn(
          'mcL0973 [fetchMeshtasticRemoteConfigSnapshot] config fetch failed type=' +
            String(type) +
            ' ' +
            errLikeToLogString(e),
        );
        configResults.push({ type, value: null });
      }
      continue;
    }

    configResults.push({ type, value: await client.getRemoteConfig(destNodeNum, type) });
  }

  return { configResults, loraConfigFetchFailed, loraConfigFetchError };
}

async function fetchRemoteChannelIndex(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
  index: number,
  options?: {
    maxAttempts?: number;
    backoffMs?: number;
    sendOptions?: Parameters<MeshtasticRemoteAdminClient['getRemoteChannel']>[2];
  },
): Promise<unknown> {
  return client.getRemoteChannelWithRetry(destNodeNum, index, {
    maxAttempts: options?.maxAttempts ?? REMOTE_ADMIN_CHANNEL_MAX_ATTEMPTS,
    backoffMs: options?.backoffMs ?? REMOTE_ADMIN_CHANNEL_RETRY_BACKOFF_MS,
    sendOptions: options?.sendOptions,
  });
}

const ESSENTIAL_READ_OPTIONS = {
  ...REMOTE_ADMIN_READ_SEND_OPTIONS,
  timeoutMs: REMOTE_ADMIN_ESSENTIAL_RESPONSE_TIMEOUT_MS,
};

const ESSENTIAL_RETRY_OPTIONS = {
  maxAttempts: REMOTE_ADMIN_ESSENTIAL_MAX_ATTEMPTS,
  backoffMs: REMOTE_ADMIN_LORA_CONFIG_RETRY_BACKOFF_MS,
  sendOptions: ESSENTIAL_READ_OPTIONS,
};

/** Primary channel uses tail-channel timeout/retry; essential 25s cap applies to LoRa only. */
const PRIMARY_CHANNEL_FETCH_OPTIONS = {
  maxAttempts: REMOTE_ADMIN_CHANNEL_MAX_ATTEMPTS,
  backoffMs: REMOTE_ADMIN_CHANNEL_RETRY_BACKOFF_MS,
  sendOptions: REMOTE_ADMIN_READ_SEND_OPTIONS,
};

async function fetchRemoteChannels(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
  interFetchDelayMs: number,
  options?: { startIndex?: number; loopStartDelayMs?: number },
): Promise<{
  channelResults: { index: number; value: unknown }[];
  failedChannelIndices: number[];
}> {
  const channelResults: { index: number; value: unknown }[] = [];
  const failedChannelIndices: number[] = [];
  const startIndex = options?.startIndex ?? 0;
  const loopStartDelayMs = options?.loopStartDelayMs ?? 0;

  if (startIndex > 0 && loopStartDelayMs > 0) {
    await delayMs(loopStartDelayMs);
  }

  for (let index = startIndex; index < 8; index++) {
    if (index > startIndex && interFetchDelayMs > 0) {
      await delayMs(interFetchDelayMs);
    }
    try {
      let value = await fetchRemoteChannelIndex(client, destNodeNum, index);
      let parsed = parseChannelEntry(value, index);
      if (index >= 1 && isChannelEntryEmpty(parsed)) {
        await delayMs(REMOTE_ADMIN_CHANNEL_RETRY_BACKOFF_MS);
        try {
          value = await fetchRemoteChannelIndex(client, destNodeNum, index);
          parsed = parseChannelEntry(value, index);
        } catch (e: unknown) {
          console.debug('[renderer/lib/meshtasticRemoteAdminSnapshot] catch:', e);
        }
      }
      channelResults.push({ index, value });
      if (index >= 1 && isChannelEntryEmpty(parsed)) {
        break;
      }
    } catch (e) {
      failedChannelIndices.push(index);
      console.warn(
        'mcL0974 [fetchMeshtasticRemoteConfigSnapshot] channel fetch failed index=' +
          String(index) +
          ' ' +
          errLikeToLogString(e),
      );
      channelResults.push({ index, value: null });
    }
  }

  return { channelResults, failedChannelIndices };
}

function channelFetchFlags(failedChannelIndices: number[]): {
  channelConfigFetchFailed: boolean;
  primaryChannelConfigFetchFailed: boolean;
} {
  return {
    channelConfigFetchFailed: failedChannelIndices.length > 0,
    primaryChannelConfigFetchFailed: failedChannelIndices.includes(0),
  };
}

function channelConfigsFromResults(
  channelResults: { index: number; value: unknown }[],
): MeshtasticRemoteConfigSnapshot['channelConfigs'] {
  return channelResults
    .filter(({ value }) => value != null)
    .map(({ index, value }) => parseChannelEntry(value, index))
    .filter((ch) => ch.role !== 0 || ch.name.length > 0 || ch.psk.length > 0);
}

async function fetchMeshtasticRemoteConfigTarget(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<MeshtasticRemoteConfigSnapshot> {
  // Single metadata read bootstraps session passkey and returns device metadata (no duplicate hop).
  const metadata = await client.getRemoteMetadata(destNodeNum);

  return {
    metadata,
    moduleConfigs: {},
  };
}

/** Which snapshot route to refetch when the user retries failed remote channels. */
export function remoteConfigChannelRetryRoute(snapshot: {
  failedChannelIndices?: number[];
  primaryChannelConfigFetchFailed?: boolean;
}): 'radio' | 'channelsTail' {
  const failed = snapshot.failedChannelIndices ?? [];
  if (snapshot.primaryChannelConfigFetchFailed === true || failed.includes(0)) {
    return 'radio';
  }
  return 'channelsTail';
}

/**
 * Channels route: channel 0 + LoRa only (Android ConfigRoute.CHANNELS). Caller must establish session
 * first (see fetchMeshtasticRemoteConfigSnapshotRadio).
 */
export async function fetchMeshtasticRemoteConfigSnapshotEssential(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<MeshtasticRemoteConfigSnapshot> {
  const snapshot: MeshtasticRemoteConfigSnapshot = { moduleConfigs: {} };
  const primaryChannelResults: { index: number; value: unknown }[] = [];
  const failedChannelIndices: number[] = [];
  try {
    const value = await fetchRemoteChannelIndex(
      client,
      destNodeNum,
      0,
      PRIMARY_CHANNEL_FETCH_OPTIONS,
    );
    primaryChannelResults.push({ index: 0, value });
  } catch (e) {
    failedChannelIndices.push(0);
    console.warn(
      'mcL0975 [fetchMeshtasticRemoteConfigSnapshot] channel fetch failed index=0 ' +
        errLikeToLogString(e),
    );
    primaryChannelResults.push({ index: 0, value: null });
  }

  const { configResults, loraConfigFetchFailed, loraConfigFetchError } = await fetchConfigTypes(
    client,
    destNodeNum,
    [Admin.AdminMessage_ConfigType.LORA_CONFIG],
    REMOTE_ADMIN_ESSENTIAL_FETCH_DELAY_MS,
    { loraRetryOptions: ESSENTIAL_RETRY_OPTIONS },
  );
  const channelFlags = channelFetchFlags(failedChannelIndices);

  applyConfigResultsToSnapshot(snapshot, configResults);
  snapshot.loraConfigFetchFailed = loraConfigFetchFailed;
  snapshot.loraConfigFetchError = loraConfigFetchError;
  snapshot.channelConfigFetchFailed = channelFlags.channelConfigFetchFailed;
  snapshot.primaryChannelConfigFetchFailed = channelFlags.primaryChannelConfigFetchFailed;
  snapshot.failedChannelIndices = failedChannelIndices;
  snapshot.channelConfigs = channelConfigsFromResults(primaryChannelResults);

  return snapshot;
}

/** Radio tab load: session bootstrap (metadata) then channel 0 + LoRa (Android ensure-then-CHANNELS). */
export async function fetchMeshtasticRemoteConfigSnapshotRadio(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<MeshtasticRemoteConfigSnapshot> {
  const target = await fetchMeshtasticRemoteConfigTarget(client, destNodeNum);
  return mergeMeshtasticRemoteConfigSnapshots(
    { moduleConfigs: {}, ...target },
    await fetchMeshtasticRemoteConfigSnapshotEssential(client, destNodeNum),
  );
}

export async function fetchMeshtasticRemoteConfigChannelsTail(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<Partial<MeshtasticRemoteConfigSnapshot>> {
  await ensureRemoteSessionKey(client, destNodeNum);
  const { channelResults, failedChannelIndices } = await fetchRemoteChannels(
    client,
    destNodeNum,
    REMOTE_ADMIN_CHANNEL_FETCH_DELAY_MS,
    {
      startIndex: 1,
      loopStartDelayMs: REMOTE_ADMIN_CHANNEL_LOOP_START_DELAY_MS,
    },
  );
  return {
    ...channelFetchFlags(failedChannelIndices),
    failedChannelIndices,
    channelConfigs: channelConfigsFromResults(channelResults),
  };
}

export async function fetchMeshtasticRemoteConfigSecurity(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<Partial<MeshtasticRemoteConfigSnapshot>> {
  await ensureRemoteSessionKey(client, destNodeNum);
  const value = await client.getRemoteConfig(
    destNodeNum,
    Admin.AdminMessage_ConfigType.SECURITY_CONFIG,
  );
  const partial: Partial<MeshtasticRemoteConfigSnapshot> = {};
  applyConfigResultsToSnapshot(partial, [{ value }]);
  return partial;
}

export async function fetchMeshtasticRemoteConfigOwner(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<Partial<MeshtasticRemoteConfigSnapshot>> {
  return {
    deviceOwner: parseOwner(await client.getRemoteOwner(destNodeNum)),
  };
}

export async function fetchMeshtasticRemoteConfigModules(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
  options?: {
    onPartial?: (partial: Partial<MeshtasticRemoteConfigSnapshot>) => void;
  },
): Promise<Partial<MeshtasticRemoteConfigSnapshot>> {
  const moduleConfigs: Record<string, unknown> = {};
  for (const { type, key } of MODULE_CONFIG_FETCHES) {
    try {
      const value = await client.getRemoteModuleConfig(destNodeNum, type);
      if (value == null) continue;
      const modKey = moduleConfigKeyFromResponse(value) ?? key;
      const modVal = configPayloadValue(value);
      if (modVal != null) {
        moduleConfigs[modKey] = modVal;
        options?.onPartial?.({ moduleConfigs: { ...moduleConfigs } });
      }
    } catch (e: unknown) {
      console.debug('[renderer/lib/meshtasticRemoteAdminSnapshot] catch:', e);
    }
  }
  return { moduleConfigs };
}

/** Deferred core configs only; callers opt into module/owner routes explicitly. */
export async function fetchMeshtasticRemoteConfigSnapshotDeferred(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<Partial<MeshtasticRemoteConfigSnapshot>> {
  const { configResults } = await fetchConfigTypes(
    client,
    destNodeNum,
    DEFERRED_CONFIG_TYPES,
    REMOTE_ADMIN_CONFIG_FETCH_DELAY_MS,
    { continueOnNonLoraFailure: true },
  );

  const partial: Partial<MeshtasticRemoteConfigSnapshot> = {};
  applyConfigResultsToSnapshot(partial, configResults);
  return partial;
}

export function mergeMeshtasticRemoteConfigSnapshots(
  base: MeshtasticRemoteConfigSnapshot,
  deferred: Partial<MeshtasticRemoteConfigSnapshot>,
): MeshtasticRemoteConfigSnapshot {
  let mergedChannelConfigs = base.channelConfigs;
  if (deferred.channelConfigs != null) {
    const byIndex = new Map<
      number,
      NonNullable<MeshtasticRemoteConfigSnapshot['channelConfigs']>[number]
    >();
    for (const ch of base.channelConfigs ?? []) {
      byIndex.set(ch.index, ch);
    }
    // Fresher deferred channels replace stale base entries on index match.
    for (const ch of deferred.channelConfigs) {
      byIndex.set(ch.index, ch);
    }
    mergedChannelConfigs = Array.from(byIndex.values()).sort((a, b) => a.index - b.index);
  }

  const succeededChannelIndices = new Set((deferred.channelConfigs ?? []).map((ch) => ch.index));
  const mergedFailedChannelSet = new Set<number>(base.failedChannelIndices ?? []);
  for (const idx of succeededChannelIndices) {
    mergedFailedChannelSet.delete(idx);
  }
  for (const idx of deferred.failedChannelIndices ?? []) {
    mergedFailedChannelSet.add(idx);
  }
  const hasFailedChannelField =
    base.failedChannelIndices != null || deferred.failedChannelIndices != null;
  const mergedFailedChannelIndices = hasFailedChannelField
    ? Array.from(mergedFailedChannelSet).sort((a, b) => a - b)
    : undefined;

  const loraConfigFetchFailed =
    deferred.loraConfig !== undefined
      ? false
      : (deferred.loraConfigFetchFailed ?? base.loraConfigFetchFailed ?? false);

  const loraConfigFetchError =
    deferred.loraConfig !== undefined
      ? undefined
      : (deferred.loraConfigFetchError ?? base.loraConfigFetchError);

  const primaryChannelConfigFetchFailed = succeededChannelIndices.has(0)
    ? false
    : (deferred.primaryChannelConfigFetchFailed ?? base.primaryChannelConfigFetchFailed ?? false);

  const channelConfigFetchFailed =
    mergedFailedChannelSet.size > 0
      ? true
      : (deferred.channelConfigFetchFailed ??
        (deferred.channelConfigs != null && succeededChannelIndices.size > 0
          ? false
          : (base.channelConfigFetchFailed ?? false)));

  const mergedConfigSlices =
    base.configSlices != null || deferred.configSlices != null
      ? {
          ...base.configSlices,
          ...deferred.configSlices,
        }
      : undefined;

  return {
    ...base,
    ...deferred,
    loraConfigFetchFailed,
    loraConfigFetchError,
    channelConfigFetchFailed,
    primaryChannelConfigFetchFailed,
    failedChannelIndices: mergedFailedChannelIndices,
    moduleConfigs: {
      ...base.moduleConfigs,
      ...deferred.moduleConfigs,
    },
    ...(mergedConfigSlices !== undefined ? { configSlices: mergedConfigSlices } : {}),
    channelConfigs: mergedChannelConfigs,
  };
}

/** Full snapshot (essential + deferred) for manual refresh. */
export async function fetchMeshtasticRemoteConfigSnapshot(
  client: MeshtasticRemoteAdminClient,
  destNodeNum: number,
): Promise<MeshtasticRemoteConfigSnapshot> {
  const essential = await fetchMeshtasticRemoteConfigSnapshotRadio(client, destNodeNum);
  const channels = await fetchMeshtasticRemoteConfigChannelsTail(client, destNodeNum);
  const security = await fetchMeshtasticRemoteConfigSecurity(client, destNodeNum);
  const owner = await fetchMeshtasticRemoteConfigOwner(client, destNodeNum);
  const modules = await fetchMeshtasticRemoteConfigModules(client, destNodeNum);
  const deferred = await fetchMeshtasticRemoteConfigSnapshotDeferred(client, destNodeNum);
  return [channels, security, owner, modules, deferred].reduce(
    (snapshot, partial) => mergeMeshtasticRemoteConfigSnapshots(snapshot, partial),
    essential,
  );
}
