import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

import {
  type MeshcoreTelemetryPushActions,
  MeshcoreTelemetryPushError,
} from '../hooks/meshcore/useMeshcoreTelemetryPush';
import {
  clampMeshcoreTelemetryPushTimeoutSecs,
  MESHCORE_TELEMETRY_PUSH_METRICS,
  MESHCORE_TELEMETRY_PUSH_MIN_TIMEOUT_SECS,
  meshcoreTelemetryPushMaxTimeoutSecs,
  type MeshcoreTelemetryPushMetric,
  type MeshcoreTelemetryPushRole,
  type MeshcoreTelemetryPushThresholds,
} from '../lib/meshcore/meshcoreTelemetryPush';
import { SettingsCollapsible } from './ui/SettingsSection';
import { Switch } from './ui/Switch';

export interface MeshcoreTelemetryPushSectionProps {
  nodeId: number;
  push: MeshcoreTelemetryPushActions;
  /** Prompt for / confirm sensor or repeater login before subscribing; false cancels. */
  ensureAccess: () => Promise<boolean>;
  /** Radio not connected: everything is read-only. */
  disabled: boolean;
  /** Target role: v1.18 sensors or v1.19 repeaters (which clamp the lease to one hour). */
  pushRole?: MeshcoreTelemetryPushRole;
  /** The node's latest telemetry includes a GPS fix, so a movement subscription is possible. */
  hasGps?: boolean;
}

const DEFAULT_THRESHOLDS: Record<MeshcoreTelemetryPushMetric, string> = {
  movement: '100',
  temperature: '0.5',
  humidity: '2',
  voltage: '0.1',
  pressure: '1',
};

const DEFAULT_LEASE_MINUTES = '60';
const MIN_LEASE_MINUTES = MESHCORE_TELEMETRY_PUSH_MIN_TIMEOUT_SECS / 60;

function parseThresholds(
  values: Record<MeshcoreTelemetryPushMetric, string>,
): MeshcoreTelemetryPushThresholds {
  const out: MeshcoreTelemetryPushThresholds = {};
  for (const metric of MESHCORE_TELEMETRY_PUSH_METRICS) {
    const n = Number.parseFloat(values[metric]);
    if (Number.isFinite(n) && n > 0) out[metric] = n;
  }
  return out;
}

/** v1.18 sensors: telemetry push (REQ_TYPE 0x08); v1.19 repeaters accept the same request. */
export default function MeshcoreTelemetryPushSection({
  nodeId,
  push,
  ensureAccess,
  disabled,
  pushRole = 'sensor',
  hasGps = false,
}: MeshcoreTelemetryPushSectionProps) {
  const { t } = useTranslation();
  const subscription = push.subscriptions.get(nodeId) ?? null;
  const metricLabels: Record<MeshcoreTelemetryPushMetric, string> = {
    movement: t('meshcoreTelemetryPush.metric.movement'),
    temperature: t('meshcoreTelemetryPush.metric.temperature'),
    humidity: t('meshcoreTelemetryPush.metric.humidity'),
    voltage: t('meshcoreTelemetryPush.metric.voltage'),
    pressure: t('meshcoreTelemetryPush.metric.pressure'),
  };
  const [thresholds, setThresholds] = useState(DEFAULT_THRESHOLDS);
  const [movementMode, setMovementMode] = useState(false);
  const [leaseMinutes, setLeaseMinutes] = useState(DEFAULT_LEASE_MINUTES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const maxLeaseMinutes = Math.floor(meshcoreTelemetryPushMaxTimeoutSecs(pushRole) / 60);
  const showMovement = hasGps && pushRole === 'sensor';
  // One predicate for the UI and the request so a GPS-less node never shows/submits movement.
  const movementActive = showMovement && movementMode;

  const start = async () => {
    setError(null);
    setBusy(true);
    try {
      if (!(await ensureAccess())) return;
      const minutes = Number.parseFloat(leaseMinutes);
      const movement = Number.parseFloat(thresholds.movement);
      const selected: MeshcoreTelemetryPushThresholds = movementActive
        ? Number.isFinite(movement) && movement > 0
          ? { movement }
          : {}
        : parseThresholds(thresholds);
      await push.subscribe(nodeId, {
        timeoutSecs: clampMeshcoreTelemetryPushTimeoutSecs(minutes * 60, pushRole),
        thresholds: selected,
        role: pushRole,
      });
    } catch (e) {
      console.warn(
        'mcL0464 [MeshcoreTelemetryPushSection] subscribe failed ' + errLikeToLogString(e),
      );
      if (e instanceof MeshcoreTelemetryPushError) {
        setError(
          e.code === 'noMetrics'
            ? t('meshcoreTelemetryPush.errorNoMetrics')
            : t('meshcoreTelemetryPush.errorRejected'),
        );
      } else {
        setError(t('meshcoreTelemetryPush.errorFailed'));
      }
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setError(null);
    setBusy(true);
    try {
      await push.unsubscribe(nodeId);
    } finally {
      setBusy(false);
    }
  };

  const inputsDisabled = disabled || busy || subscription != null;

  return (
    <SettingsCollapsible title={t('meshcoreTelemetryPush.summary')} titleAs="span">
      <Switch
        checked={subscription != null}
        onChange={(on) => {
          void (on ? start() : stop());
        }}
        label={
          pushRole === 'repeater'
            ? t('meshcoreTelemetryPush.enableLabelRepeater')
            : t('meshcoreTelemetryPush.enableLabel')
        }
        description={
          pushRole === 'repeater'
            ? t('meshcoreTelemetryPush.enableDescriptionRepeater')
            : t('meshcoreTelemetryPush.enableDescription')
        }
        disabled={disabled}
        busy={busy}
      />
      {pushRole === 'repeater' && (
        <p className="text-muted text-xs">{t('meshcoreTelemetryPush.repeaterHint')}</p>
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}
      {subscription && (
        <p className="text-muted text-sm" role="status">
          {subscription.lastPushAt != null
            ? t('meshcoreTelemetryPush.lastPush', {
                time: new Date(subscription.lastPushAt).toLocaleTimeString(),
              })
            : t('meshcoreTelemetryPush.waitingForPush')}
        </p>
      )}
      <fieldset className="space-y-2" disabled={inputsDisabled}>
        <legend className="text-ink-300 text-xs font-semibold">
          {t('meshcoreTelemetryPush.thresholdsLegend')}
        </legend>
        {showMovement && (
          <Switch
            checked={movementMode}
            onChange={(on) => {
              setMovementMode(on);
            }}
            label={t('meshcoreTelemetryPush.movementModeLabel')}
            description={t('meshcoreTelemetryPush.movementModeDescription')}
            disabled={inputsDisabled}
          />
        )}
        <p className="text-muted text-xs">
          {movementActive
            ? t('meshcoreTelemetryPush.movementHint')
            : t('meshcoreTelemetryPush.thresholdsHint')}
        </p>
        {movementActive ? (
          <label className="text-ink-300 flex flex-col gap-1 text-xs">
            {metricLabels.movement}
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              aria-label={metricLabels.movement}
              value={thresholds.movement}
              onChange={(e) => {
                const value = e.target.value;
                setThresholds((prev) => ({ ...prev, movement: value }));
              }}
              className="bg-secondary-dark border-ink-600 text-ink-200 rounded-control border px-2 py-1 text-sm disabled:opacity-50"
            />
          </label>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {MESHCORE_TELEMETRY_PUSH_METRICS.map((metric) => (
              <label key={metric} className="text-ink-300 flex flex-col gap-1 text-xs">
                {metricLabels[metric]}
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  aria-label={metricLabels[metric]}
                  value={thresholds[metric]}
                  onChange={(e) => {
                    const value = e.target.value;
                    setThresholds((prev) => ({ ...prev, [metric]: value }));
                  }}
                  className="bg-secondary-dark border-ink-600 text-ink-200 rounded-control border px-2 py-1 text-sm disabled:opacity-50"
                />
              </label>
            ))}
          </div>
        )}
        <label className="text-ink-300 flex flex-col gap-1 text-xs">
          {t('meshcoreTelemetryPush.leaseLabel')}
          <input
            type="number"
            inputMode="numeric"
            min={MIN_LEASE_MINUTES}
            max={maxLeaseMinutes}
            step={1}
            aria-label={t('meshcoreTelemetryPush.leaseLabel')}
            value={leaseMinutes}
            onChange={(e) => {
              setLeaseMinutes(e.target.value);
            }}
            className="bg-secondary-dark border-ink-600 text-ink-200 rounded-control border px-2 py-1 text-sm disabled:opacity-50"
          />
        </label>
        <p className="text-muted text-xs">
          {pushRole === 'repeater'
            ? t('meshcoreTelemetryPush.leaseHintRepeater')
            : t('meshcoreTelemetryPush.leaseHint')}
        </p>
      </fieldset>
    </SettingsCollapsible>
  );
}
