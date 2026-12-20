/* eslint-disable react-hooks/set-state-in-effect -- reset sort default when switching serial vs BLE */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  ReticulumDevicePickerMode,
  ReticulumDevicePickerSelection,
  ReticulumPickerDevice,
} from '@/renderer/hooks/useReticulumInterfaceDevicePicker';
import { ConnectionIcon } from '@/renderer/lib/icons/connectionIcons';
import { SpinnerIcon } from '@/renderer/lib/icons/spinnerIcon';
import {
  defaultPickerSort,
  nextPickerSort,
  sortPickerItems,
  useDebouncedPickerSort,
} from '@/renderer/lib/pickerListSort';
import { reticulumPickerScanErrorI18nKey } from '@/renderer/lib/reticulum/reticulumPickerScanError';
import { isWeakBleRssi, weakestBleRssi } from '@/renderer/lib/signal';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { BleWeakSignalBanner } from '../BleWeakSignalBanner';
import { PickerSortControls } from '../PickerSortControls';
import SignalBars from '../SignalBars';
import { INPUT_BOX_CLASS } from '../ui/formClasses';

export interface ReticulumInterfaceDevicePickerModalProps {
  open: boolean;
  mode: ReticulumDevicePickerMode;
  devices: ReticulumPickerDevice[];
  serialPorts: { path: string; label?: string }[];
  scanning: boolean;
  scanError: string | null;
  manualPath: string;
  onManualPathChange: (value: string) => void;
  onSelect: (selection: ReticulumDevicePickerSelection) => void;
  onCancel: () => void;
  onRefreshSerial: () => void;
  onRescanBle: () => void;
}

function titleKey(mode: ReticulumDevicePickerMode): string {
  if (mode === 'serial') return 'connectionPanel.reticulumInterfaces.pickerSerialTitle';
  if (mode === 'ble-peer') return 'connectionPanel.reticulumInterfaces.pickerBlePeerTitle';
  return 'connectionPanel.reticulumInterfaces.pickerBleRnodeTitle';
}

export function ReticulumInterfaceDevicePickerModal({
  open,
  mode,
  devices,
  serialPorts,
  scanning,
  scanError,
  manualPath,
  onManualPathChange,
  onSelect,
  onCancel,
  onRefreshSerial,
  onRescanBle,
}: ReticulumInterfaceDevicePickerModalProps) {
  const { t } = useTranslation();
  const isSerial = mode === 'serial';
  const [sortPref, setSortPref] = useState(() => defaultPickerSort(isSerial ? 'serial' : 'ble'));

  useEffect(() => {
    setSortPref(defaultPickerSort(isSerial ? 'serial' : 'ble'));
  }, [isSerial]);

  const getBleName = useCallback(
    (device: ReticulumPickerDevice) => device.name?.trim() || device.address,
    [],
  );
  const getBleId = useCallback(
    (device: ReticulumPickerDevice) => `${device.address}-${device.kind ?? 'ble'}`,
    [],
  );
  const getBleRssi = useCallback((device: ReticulumPickerDevice) => device.rssi, []);
  const sortedDevices = useDebouncedPickerSort(devices, sortPref.key, sortPref.dir, {
    getName: getBleName,
    getId: getBleId,
    getRssi: getBleRssi,
  });
  const getSerialName = useCallback(
    (port: { path: string; label?: string }) => port.label?.trim() || port.path,
    [],
  );
  const getSerialId = useCallback((port: { path: string; label?: string }) => port.path, []);
  const sortedSerialPorts = useMemo(
    () =>
      sortPickerItems(serialPorts, sortPref.key, sortPref.dir, {
        getName: getSerialName,
        getId: getSerialId,
      }),
    [getSerialId, getSerialName, serialPorts, sortPref.dir, sortPref.key],
  );

  if (!open) return null;

  const count = isSerial ? serialPorts.length : devices.length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label={t('common.cancel')}
        className="absolute inset-0 cursor-pointer border-0 bg-black/60 p-0"
        onClick={onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t(asAppTranslationKey(titleKey(mode)))}
        className="bg-deep-black rounded-modal shadow-level-4 border-ink-600 relative w-full max-w-lg overflow-hidden border"
      >
        <div className="bg-secondary-dark border-ink-600 flex items-center justify-between border-b px-4 py-2.5">
          <span className="text-ink-200 text-sm font-medium">
            {t(asAppTranslationKey(titleKey(mode)))}
          </span>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-ink-300 text-xs" aria-live="polite">
              {t('connectionPanel.devicesFound', { count })}
            </span>
            {count > 0 ? (
              <PickerSortControls
                mode={isSerial ? 'serial' : 'ble'}
                sortKey={sortPref.key}
                sortDir={sortPref.dir}
                onSortClick={(key) => {
                  setSortPref((prev) => nextPickerSort(prev, key));
                }}
              />
            ) : null}
            {isSerial ? (
              <button
                type="button"
                className="text-xs text-orange-300 hover:text-orange-200"
                aria-label={t('connectionPanel.reticulumInterfaces.refreshPorts')}
                onClick={onRefreshSerial}
              >
                {t('connectionPanel.reticulumInterfaces.refreshPorts')}
              </button>
            ) : (
              <button
                type="button"
                className="text-xs text-orange-300 hover:text-orange-200"
                aria-label={t('connectionPanel.reticulumInterfaces.rescanBle')}
                disabled={scanning}
                onClick={onRescanBle}
              >
                {t('connectionPanel.reticulumInterfaces.rescanBle')}
              </button>
            )}
            <button
              type="button"
              className="text-ink-400 hover:text-ink-200 text-xs"
              aria-label={t('common.cancel')}
              onClick={onCancel}
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>

        {scanError ? (
          <p className="border-ink-700 border-b px-4 py-2 text-xs text-orange-300" role="alert">
            {(() => {
              const { key, params } = reticulumPickerScanErrorI18nKey(scanError);
              return t(asAppTranslationKey(key), params ?? {});
            })()}
          </p>
        ) : null}

        <div className="max-h-60 overflow-y-auto">
          {isSerial ? (
            serialPorts.length === 0 ? (
              <div className="text-muted px-4 py-4 text-sm">
                <p>{t('connectionPanel.reticulumInterfaces.pickerSerialEmpty')}</p>
                <label className="text-ink-400 mt-3 block text-xs">
                  {t('connectionPanel.reticulumInterfaces.serialPort')}
                  <input
                    value={manualPath}
                    onChange={(e) => {
                      onManualPathChange(e.target.value);
                    }}
                    className={`${INPUT_BOX_CLASS} mt-1 block w-full`}
                  />
                </label>
                {manualPath.trim() ? (
                  <button
                    type="button"
                    className="mt-3 rounded bg-orange-700 px-3 py-1.5 text-sm text-white hover:bg-orange-600"
                    aria-label={t('connectionPanel.reticulumInterfaces.useManualPort')}
                    onClick={() => {
                      onSelect({ value: manualPath.trim(), deviceName: manualPath.trim() });
                    }}
                  >
                    {t('connectionPanel.reticulumInterfaces.useManualPort')}
                  </button>
                ) : null}
              </div>
            ) : (
              sortedSerialPorts.map((port) => (
                <button
                  key={port.path}
                  type="button"
                  aria-label={port.label ?? port.path}
                  onClick={() => {
                    onSelect({
                      value: port.path,
                      deviceName: port.label?.trim() || port.path,
                    });
                  }}
                  className="hover:bg-secondary-dark border-ink-700 w-full border-b px-4 py-3 text-left transition-colors last:border-b-0"
                >
                  <div className="text-ink-200 flex items-center gap-2 text-sm">
                    <ConnectionIcon type="serial" />
                    {port.label ?? port.path}
                  </div>
                  <div className="text-muted ml-7 font-mono text-xs">{port.path}</div>
                </button>
              ))
            )
          ) : scanning && devices.length === 0 ? (
            <div className="text-muted px-4 py-6 text-center text-sm">
              <SpinnerIcon className="text-muted mx-auto mb-2 h-5 w-5" />
              {t('connectionPanel.scanningDevices', {
                protocol: t('connectionPanel.bleOwner.reticulum'),
              })}
            </div>
          ) : devices.length === 0 ? (
            <p className="text-muted px-4 py-6 text-center text-sm">
              {mode === 'ble-peer'
                ? t('connectionPanel.reticulumInterfaces.pickerBlePeerEmpty')
                : mode === 'ble-rnode'
                  ? t('connectionPanel.reticulumInterfaces.pickerBleRnodeEmpty')
                  : t('connectionPanel.reticulumInterfaces.pickerBleEmpty')}
            </p>
          ) : (
            sortedDevices.map((device) => {
              const displayName = device.name?.trim() || device.address;
              const value = mode === 'ble-rnode' ? `ble://${device.address}` : device.address;
              const hasRssi = device.rssi != null && Number.isFinite(device.rssi);
              return (
                <button
                  key={`${device.address}-${device.kind ?? 'ble'}`}
                  type="button"
                  aria-label={
                    hasRssi
                      ? t('connectionPanel.reticulumInterfaces.pickerDeviceAriaWithRssi', {
                          name: displayName,
                          address: device.address,
                          rssi: Math.round(device.rssi!),
                        })
                      : t('connectionPanel.reticulumInterfaces.pickerDeviceAria', {
                          name: displayName,
                          address: device.address,
                        })
                  }
                  onClick={() => {
                    onSelect({ value, deviceName: displayName });
                  }}
                  className="hover:bg-secondary-dark border-ink-700 w-full border-b px-4 py-3 text-left transition-colors last:border-b-0"
                >
                  <div className="text-ink-200 flex items-center gap-2 text-sm">
                    <ConnectionIcon type="ble" />
                    <span className="min-w-0 flex-1 truncate">{displayName}</span>
                    {hasRssi ? (
                      <span className="text-muted flex shrink-0 items-center gap-1 text-xs">
                        <SignalBars rssi={device.rssi} className="h-3 w-4" />
                        {t('connectionPanel.bleRssiDbm', { rssi: Math.round(device.rssi!) })}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-muted ml-7 font-mono text-xs">{device.address}</div>
                </button>
              );
            })
          )}
        </div>
        {!isSerial ? (
          <BleWeakSignalBanner
            rssi={(() => {
              const weakest = weakestBleRssi(devices);
              return isWeakBleRssi(weakest) ? weakest : null;
            })()}
          />
        ) : null}
      </div>
    </div>
  );
}
