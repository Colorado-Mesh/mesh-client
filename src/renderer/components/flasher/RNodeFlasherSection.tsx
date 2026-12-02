import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sanitizeLogMessage } from '@/main/sanitize-log-message';
import { useElectronSerialPortPicker } from '@/renderer/hooks/useElectronSerialPortPicker';
import { bytesToHex } from '@/renderer/lib/flasher/binaryUtils';
import { rnodeDisplayBufferToPng } from '@/renderer/lib/flasher/displayUtils';
import { flashEsp32Firmware, readEsp32Flash } from '@/renderer/lib/flasher/esp32Flasher';
import { humanizeFlasherError } from '@/renderer/lib/flasher/flasherErrorHumanize';
import {
  connectRNode,
  requestFlasherRNodePort,
  requestFlasherSerialPort,
  safeCloseSerialPort,
} from '@/renderer/lib/flasher/flasherSerial';
import {
  clearFlasherFlashSession,
  clearFlasherProvisionCompleted,
  hasFlasherFlashCompleted,
  hasFlasherProvisionCompleted,
  hasFlasherSessionPort,
  markFlasherFlashCompleted,
  markFlasherProvisionCompleted,
  setFlasherSessionPortId,
  setFlasherSessionSerialPort,
} from '@/renderer/lib/flasher/flasherSessionPort';
import { Nrf52DfuFlasher } from '@/renderer/lib/flasher/nrf52DfuFlasher';
import {
  provisionEepromAndVerify,
  setFirmwareHashFromDevice,
} from '@/renderer/lib/flasher/provision';
import {
  RNODE_BT_PAIRING_TIMEOUT_MS,
  RNODE_COMMAND_TIMEOUT_MS,
  RNODE_POST_EEPROM_SETTLE_MS,
} from '@/renderer/lib/flasher/rnode';
import { RNodeBluetoothPairingSession } from '@/renderer/lib/flasher/rnodeBluetoothPairingSession';
import { ROM } from '@/renderer/lib/flasher/rom';
import type { RNodeModel, RNodeProduct } from '@/renderer/lib/flasher/types';
import { persistSerialPortIdentity } from '@/renderer/lib/serialPortSignature';
import { firmwareBackupFilename } from '@/shared/firmwareBackup';

import { ConfirmModal } from '../ConfirmModal';
import { AdvancedTools } from './AdvancedTools';
import { BluetoothConfig } from './BluetoothConfig';
import { DeviceSelector } from './DeviceSelector';
import { DfuModeTrigger } from './DfuModeTrigger';
import { DisplayCanvas } from './DisplayCanvas';
import { FirmwareDownloadLinks } from './FirmwareDownloadLinks';
import { FirmwareHashStep } from './FirmwareHashStep';
import { FirmwarePicker } from './FirmwarePicker';
import { FlasherSerialPortPicker } from './FlasherSerialPortPicker';
import { flasherStepButtonClass } from './flasherStepButtonStyles';
import { FlashProgress } from './FlashProgress';
import { ProvisionStep } from './ProvisionStep';
import { TncConfig } from './TncConfig';
import { WifiConfig } from './WifiConfig';

export interface RNodeFlasherSectionProps {
  portBlocked: boolean;
  /** Bumped when Admin Bluetooth focus is requested — scroll Bluetooth into view. */
  focusBluetoothNonce?: number;
  /** Optional host ref for the Bluetooth section (Admin scroll target). */
  bluetoothSectionRef?: RefObject<HTMLDivElement | null>;
}

/**
 * Bound an RNode command that is awaited before the pairing flow starts. `write()` has no
 * timeout; a stalled enable write must not keep the 90 s pairing wait from starting.
 */
function withRNodeTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('RNODE_COMMAND_TIMEOUT'));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export function RNodeFlasherSection({
  portBlocked,
  focusBluetoothNonce = 0,
  bluetoothSectionRef,
}: RNodeFlasherSectionProps) {
  const { t } = useTranslation();
  const { serialPorts, showSerialPicker, requestSerialPort, selectSerialPort, cancelSerialPicker } =
    useElectronSerialPortPicker();

  const selectFlasherSerialPort = useCallback(
    (portId: string) => {
      setFlasherSessionPortId(portId);
      selectSerialPort(portId);
    },
    [selectSerialPort],
  );
  const [selectedProduct, setSelectedProduct] = useState<RNodeProduct | null>(null);
  const [selectedModel, setSelectedModel] = useState<RNodeModel | null>(null);
  const [firmwareFile, setFirmwareFile] = useState<File | null>(null);
  const [flashing, setFlashing] = useState(false);
  const [flashProgress, setFlashProgress] = useState(0);
  const [esp32Syncing, setEsp32Syncing] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [backupProgress, setBackupProgress] = useState(0);
  const [backupSyncing, setBackupSyncing] = useState(false);
  const backupAbortRef = useRef<AbortController | null>(null);
  const [flashSucceeded, setFlashSucceeded] = useState(() => hasFlasherFlashCompleted());
  const [provisionSucceeded, setProvisionSucceeded] = useState(() =>
    hasFlasherProvisionCompleted(),
  );
  const [hashSetSucceeded, setHashSetSucceeded] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [settingHash, setSettingHash] = useState(false);
  const skipNextSelectionResetRef = useRef(true);
  const [pairingPin, setPairingPin] = useState<number | null>(null);
  const [pairingPending, setPairingPending] = useState(false);
  const pairingSessionRef = useRef(
    new RNodeBluetoothPairingSession({ timeoutMs: RNODE_BT_PAIRING_TIMEOUT_MS }),
  );
  const [wifiConfigSummary, setWifiConfigSummary] = useState<string | null>(null);
  const [displayImage, setDisplayImage] = useState<string | null>(null);
  const [showWipeConfirm, setShowWipeConfirm] = useState(false);
  const [showClearBondsConfirm, setShowClearBondsConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState(false);

  const showStatus = useCallback((message: string, isError = false) => {
    setStatusMessage(message);
    setStatusIsError(isError);
  }, []);

  const clearStatus = useCallback(() => {
    setStatusMessage(null);
    setStatusIsError(false);
  }, []);

  useEffect(() => {
    const pairingSession = pairingSessionRef.current;
    return () => {
      pairingSession.invalidate();
      backupAbortRef.current?.abort();
    };
  }, []);

  const actionsDisabled =
    portBlocked || busy || flashing || provisioning || settingHash || backingUp;
  const canFlash =
    !portBlocked &&
    !busy &&
    !provisioning &&
    !settingHash &&
    !flashing &&
    !backingUp &&
    selectedProduct != null &&
    firmwareFile != null;

  const flashButtonState = flashing
    ? 'busy'
    : flashSucceeded
      ? 'done'
      : canFlash
        ? 'ready'
        : 'disabled';

  const provisionButtonState = provisioning
    ? 'busy'
    : provisionSucceeded
      ? 'done'
      : flashSucceeded && !actionsDisabled
        ? 'ready'
        : 'disabled';

  const hashButtonState = settingHash
    ? 'busy'
    : hashSetSucceeded
      ? 'done'
      : provisionSucceeded && !actionsDisabled
        ? 'ready'
        : 'disabled';

  useEffect(() => {
    // Mount / first paint: keep session flash/provision marks across Admin remount.
    if (skipNextSelectionResetRef.current) {
      skipNextSelectionResetRef.current = false;
      setFlashSucceeded(hasFlasherFlashCompleted());
      setProvisionSucceeded(hasFlasherProvisionCompleted());
      return;
    }
    setFlashSucceeded(false);
    setProvisionSucceeded(false);
    setHashSetSucceeded(false);
    clearFlasherFlashSession();
  }, [firmwareFile, selectedProduct, selectedModel]);

  const runWithRNode = useCallback(
    async (
      fn: (rnode: Awaited<ReturnType<typeof connectRNode>>) => Promise<void>,
    ): Promise<boolean> => {
      if (portBlocked) {
        showStatus(t('flasher.errors.blockedByStack'), true);
        return false;
      }
      setBusy(true);
      clearStatus();
      let port: SerialPort | null = null;
      try {
        port = await requestFlasherRNodePort(requestSerialPort);
        setFlasherSessionSerialPort(port);
        const rnode = await connectRNode(port);
        await fn(rnode);
        await rnode.close();
        return true;
      } catch (e) {
        console.debug('[renderer/components/flasher/RNodeFlasherSection] catch:', e);

        const statusText = humanizeFlasherError(e);
        showStatus(statusText, true);
        await safeCloseSerialPort(port);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [portBlocked, t, showStatus, requestSerialPort, clearStatus],
  );

  const handleEnterDfu = useCallback(async () => {
    if (portBlocked) {
      showStatus(t('flasher.errors.blockedByStack'), true);
      return;
    }
    if (selectedProduct?.platform !== ROM.PLATFORM_NRF52) {
      showStatus(t('flasher.errors.selectProduct'), true);
      return;
    }
    setBusy(true);
    clearStatus();
    let port: SerialPort | null = null;
    try {
      port = await requestFlasherSerialPort(requestSerialPort);
      const flasher = new Nrf52DfuFlasher(port);
      await flasher.enterDfuMode();
      showStatus(t('flasher.dfuModeDone'));
    } catch (e) {
      console.debug('[renderer/components/flasher/RNodeFlasherSection] catch:', e);

      showStatus(humanizeFlasherError(e), true);
    } finally {
      await safeCloseSerialPort(port);
      setBusy(false);
    }
  }, [portBlocked, selectedProduct, t, showStatus, requestSerialPort, clearStatus]);

  const handleFlash = useCallback(async () => {
    if (portBlocked) {
      showStatus(t('flasher.errors.blockedByStack'), true);
      return;
    }
    if (!selectedProduct) {
      showStatus(t('flasher.errors.selectProduct'), true);
      return;
    }
    if (!firmwareFile) {
      showStatus(t('flasher.errors.selectFirmware'), true);
      return;
    }

    clearStatus();
    setFlashSucceeded(false);
    setProvisionSucceeded(false);
    setHashSetSucceeded(false);
    clearFlasherFlashSession();
    setFlashing(true);
    setFlashProgress(0);
    setEsp32Syncing(selectedProduct.platform === ROM.PLATFORM_ESP32);
    let port: SerialPort | null = null;

    console.warn('mcL0636 [RNodeFlasher] flash start', {
      product: selectedProduct.catalogKey,
      model: selectedModel?.id,
      platform: selectedProduct.platform,
      firmware: sanitizeLogMessage(firmwareFile.name),
    });

    try {
      port = await requestFlasherSerialPort(requestSerialPort, {
        preferSessionReuse: hasFlasherSessionPort(),
      });
      setFlasherSessionSerialPort(port);
      persistSerialPortIdentity(port);

      if (selectedProduct.platform === ROM.PLATFORM_NRF52) {
        const flasher = new Nrf52DfuFlasher(port);
        await flasher.flash(firmwareFile, setFlashProgress);
      } else if (selectedProduct.platform === ROM.PLATFORM_ESP32) {
        const flashConfig = selectedModel?.flash_config ?? selectedProduct.flash_config;
        if (!flashConfig) {
          showStatus(t('flasher.errors.flashConfigMissing'), true);
          return;
        }
        await flashEsp32Firmware(port, firmwareFile, flashConfig, (progress) => {
          if (progress > 0) {
            setEsp32Syncing(false);
          }
          setFlashProgress(progress);
        });
      } else {
        showStatus(t('flasher.errors.selectProduct'), true);
        return;
      }

      markFlasherFlashCompleted();
      setFlashSucceeded(true);
      showStatus(t('flasher.flashSuccess'));
      console.warn('mcL0637 [RNodeFlasher] flash success', { product: selectedProduct.catalogKey });
    } catch (e) {
      setFlashSucceeded(false);
      console.error('mcL0638 [RNodeFlasher] flash failed', e);

      showStatus(humanizeFlasherError(e), true);
    } finally {
      await safeCloseSerialPort(port);
      setEsp32Syncing(false);
      setFlashing(false);
      setFlasherSessionSerialPort(null);
    }
  }, [
    firmwareFile,
    portBlocked,
    requestSerialPort,
    selectedModel,
    selectedProduct,
    showStatus,
    t,
    clearStatus,
  ]);

  const handleBackup = useCallback(async () => {
    if (portBlocked) {
      showStatus(t('flasher.errors.blockedByStack'), true);
      return;
    }
    if (selectedProduct?.platform !== ROM.PLATFORM_ESP32) {
      showStatus(t('flasher.errors.selectProduct'), true);
      return;
    }

    clearStatus();
    const controller = new AbortController();
    backupAbortRef.current = controller;
    setBackingUp(true);
    setBackupProgress(0);
    setBackupSyncing(true);
    let port: SerialPort | null = null;
    console.warn('mcL0639 [RNodeFlasher] backup start', { product: selectedProduct.catalogKey });

    try {
      port = await requestFlasherSerialPort(requestSerialPort, {
        preferSessionReuse: hasFlasherSessionPort(),
      });
      setFlasherSessionSerialPort(port);
      persistSerialPortIdentity(port);

      const flashConfig = selectedModel?.flash_config ?? selectedProduct.flash_config;
      const { data, chipName } = await readEsp32Flash(port, {
        fallbackFlashSize: flashConfig?.flash_size,
        signal: controller.signal,
        progressCallback: (progress) => {
          if (progress > 0) setBackupSyncing(false);
          setBackupProgress(progress);
        },
      });
      setBackupSyncing(false);
      const result = await window.electronAPI.flasher.saveFirmwareBackup(
        firmwareBackupFilename(chipName),
        data,
      );
      if (result.saved && result.path) {
        showStatus(t('flasher.backupSaved', { path: result.path }));
        console.warn('mcL0640 [RNodeFlasher] backup saved', { bytes: data.byteLength });
      } else {
        showStatus(t('flasher.backupSaveCancelled'));
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message === 'ESP32_READ_CANCELLED') {
        console.debug('[RNodeFlasher] backup cancelled');
        showStatus(t('flasher.backupCancelled'));
      } else {
        console.error('mcL0641 [RNodeFlasher] backup failed', e);
        showStatus(humanizeFlasherError(e), true);
      }
    } finally {
      await safeCloseSerialPort(port);
      if (backupAbortRef.current === controller) backupAbortRef.current = null;
      setBackupSyncing(false);
      setBackingUp(false);
      setFlasherSessionSerialPort(null);
    }
  }, [portBlocked, requestSerialPort, selectedModel, selectedProduct, showStatus, t, clearStatus]);

  const handleProvision = useCallback(async () => {
    if (!flashSucceeded && !hasFlasherFlashCompleted()) {
      showStatus(t('flasher.provisionRequiresFlash'), true);
      return;
    }
    if (!selectedProduct || !selectedModel) {
      showStatus(
        !selectedProduct ? t('flasher.errors.selectProduct') : t('flasher.errors.selectModel'),
        true,
      );
      return;
    }

    clearStatus();
    setProvisioning(true);
    showStatus(t('flasher.provisioning'));
    console.warn('mcL0642 [RNodeFlasher] provision start', {
      product: selectedProduct.catalogKey,
      model: selectedModel.id,
    });
    try {
      const ok = await runWithRNode(async (rnode) => {
        const result = await provisionEepromAndVerify(rnode, {
          product: selectedProduct,
          model: selectedModel,
        });
        if (result === 'already_provisioned') {
          markFlasherProvisionCompleted();
          setProvisionSucceeded(true);
          showStatus(t('flasher.provisionAlreadyDone'));
          console.warn('mcL0643 [RNodeFlasher] provision already done', {
            product: selectedProduct.catalogKey,
          });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, RNODE_POST_EEPROM_SETTLE_MS));
        await rnode.reset();
        markFlasherProvisionCompleted();
        setProvisionSucceeded(true);
        showStatus(t('flasher.provisionSuccess'));
        console.warn('mcL0644 [RNodeFlasher] provision success', {
          product: selectedProduct.catalogKey,
        });
      });
      if (!ok) {
        console.error('mcL0645 [RNodeFlasher] provision failed');
      }
    } finally {
      setProvisioning(false);
    }
  }, [flashSucceeded, runWithRNode, selectedModel, selectedProduct, showStatus, t, clearStatus]);

  const handleSetFirmwareHash = useCallback(async () => {
    if (!provisionSucceeded && !hasFlasherProvisionCompleted()) {
      showStatus(t('flasher.firmwareHashNotProvisioned'), true);
      return;
    }

    clearStatus();
    setSettingHash(true);
    showStatus(t('flasher.settingFirmwareHash'));
    console.warn('mcL0646 [RNodeFlasher] firmware hash start');
    try {
      const ok = await runWithRNode(async (rnode) => {
        const rom = await rnode.getRomAsObject();
        const details = rom.parse();
        if (!details?.is_provisioned) {
          showStatus(t('flasher.firmwareHashNotProvisioned'), true);
          console.error('mcL0647 [RNodeFlasher] firmware hash aborted — not provisioned');
          return;
        }
        await setFirmwareHashFromDevice(rnode);
        await new Promise((resolve) => setTimeout(resolve, RNODE_POST_EEPROM_SETTLE_MS));
        await rnode.reset();
        setHashSetSucceeded(true);
        showStatus(t('flasher.firmwareHashSuccess'));
        console.warn('mcL0648 [RNodeFlasher] firmware hash success');
      });
      if (!ok) {
        console.error('mcL0649 [RNodeFlasher] firmware hash failed');
      }
    } finally {
      setSettingHash(false);
    }
  }, [provisionSucceeded, runWithRNode, showStatus, t, clearStatus]);

  const handleWipeEeprom = useCallback(async () => {
    setShowWipeConfirm(false);
    clearStatus();
    await runWithRNode(async (rnode) => {
      await rnode.wipeRom();
      await rnode.reset();
      clearFlasherProvisionCompleted();
      setProvisionSucceeded(false);
      setHashSetSucceeded(false);
      showStatus(t('flasher.wipeEepromSuccess'));
    });
  }, [runWithRNode, showStatus, t, clearStatus]);

  const isNrf52 = selectedProduct?.platform === ROM.PLATFORM_NRF52;
  const isEsp32 = selectedProduct?.platform === ROM.PLATFORM_ESP32;
  const recommendedFirmwareFilename =
    selectedModel?.firmware_filename ?? selectedProduct?.firmware_filename ?? null;

  return (
    <>
      <div className="space-y-4">
        {portBlocked ? (
          <p className="rounded border border-orange-600/40 bg-orange-950/20 p-2 text-xs text-orange-200">
            {t('flasher.portContentionWarning')}
          </p>
        ) : null}

        {showSerialPicker ? (
          <FlasherSerialPortPicker
            ports={serialPorts}
            onSelect={selectFlasherSerialPort}
            onCancel={cancelSerialPicker}
          />
        ) : null}

        {statusMessage ? (
          <p
            className={
              statusIsError
                ? 'rounded border border-red-700/50 bg-red-950/30 p-2 text-xs text-red-200'
                : 'rounded border border-green-700/50 bg-green-950/30 p-2 text-xs text-green-200'
            }
            role="status"
          >
            {statusMessage}
          </p>
        ) : null}

        <div className="border-ink-700 bg-ink-900/40 space-y-4 rounded border p-3">
          <h4 className="text-ink-200 text-sm font-medium">{t('flasher.flashSectionTitle')}</h4>

          <DeviceSelector
            selectedProduct={selectedProduct}
            selectedModel={selectedModel}
            disabled={actionsDisabled}
            onProductChange={setSelectedProduct}
            onModelChange={setSelectedModel}
          />

          <FirmwarePicker
            file={firmwareFile}
            disabled={actionsDisabled}
            onFileChange={setFirmwareFile}
          />

          <FirmwareDownloadLinks recommendedFilename={recommendedFirmwareFilename} />

          {isEsp32 ? <p className="text-ink-400 text-xs">{t('flasher.esp32BootHint')}</p> : null}

          {isNrf52 ? (
            <DfuModeTrigger disabled={actionsDisabled} busy={busy} onEnterDfu={handleEnterDfu} />
          ) : null}

          <button
            type="button"
            disabled={flashButtonState === 'disabled'}
            aria-label={t('flasher.flashFirmware')}
            aria-busy={flashing}
            onClick={() => {
              void handleFlash();
            }}
            className={`${flasherStepButtonClass(flashButtonState)} py-2 text-sm`}
          >
            {flashing
              ? t('flasher.flashing', { progress: flashProgress })
              : flashSucceeded
                ? t('flasher.flashDone')
                : t('flasher.flashFirmware')}
          </button>

          <FlashProgress active={flashing} progress={flashProgress} syncing={esp32Syncing} />

          {isEsp32 ? (
            <div className="space-y-2">
              <p className="text-ink-400 text-xs">{t('flasher.backupFirmwareHint')}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={actionsDisabled}
                  aria-label={t('flasher.backupFirmware')}
                  aria-busy={backingUp}
                  onClick={() => {
                    void handleBackup();
                  }}
                  className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded border px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {backingUp
                    ? t('flasher.backingUp', { progress: backupProgress })
                    : t('flasher.backupFirmware')}
                </button>
                {backingUp ? (
                  <button
                    type="button"
                    aria-label={t('flasher.cancelBackup')}
                    onClick={() => {
                      backupAbortRef.current?.abort();
                    }}
                    className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded border px-3 py-1.5 text-xs"
                  >
                    {t('flasher.cancelBackup')}
                  </button>
                ) : null}
              </div>
              <FlashProgress
                active={backingUp}
                progress={backupProgress}
                syncing={backupSyncing}
                label={t('flasher.backingUp', { progress: backupProgress })}
              />
            </div>
          ) : null}
        </div>

        <ProvisionStep
          state={provisionButtonState}
          onProvision={() => {
            void handleProvision();
          }}
        />

        <FirmwareHashStep
          state={hashButtonState}
          onSetHash={() => {
            void handleSetFirmwareHash();
          }}
        />

        <AdvancedTools
          disabled={actionsDisabled}
          onDetect={() => {
            void runWithRNode(async (rnode) => {
              const version = await rnode.getFirmwareVersion();
              console.debug('[RNodeFlasher] detect', {
                firmware_version: version,
                platform: await rnode.getPlatform(),
              });
              showStatus(`${t('flasher.detectDevice')}: v${version}`);
            });
          }}
          onReboot={() => {
            void runWithRNode(async (rnode) => {
              await rnode.reset();
              showStatus(t('flasher.rebootSuccess'));
            });
          }}
          onWipeEeprom={() => {
            setShowWipeConfirm(true);
          }}
          onDumpEeprom={() => {
            void runWithRNode(async (rnode) => {
              const eeprom = await rnode.getRom();
              console.debug('[RNodeFlasher] EEPROM', bytesToHex(eeprom));
            });
          }}
        />

        <div
          ref={bluetoothSectionRef}
          id="reticulum-admin-bluetooth"
          data-focus-bluetooth-nonce={focusBluetoothNonce || undefined}
        >
          <BluetoothConfig
            disabled={actionsDisabled}
            pairingPin={pairingPin}
            pairingPending={pairingPending}
            onEnable={() => {
              void runWithRNode(async (rnode) => {
                await rnode.enableBluetooth();
              });
            }}
            onDisable={() => {
              void runWithRNode(async (rnode) => {
                await rnode.disableBluetooth();
                pairingSessionRef.current.invalidate();
                setPairingPin(null);
                setPairingPending(false);
              });
            }}
            onStartPairing={() => {
              void runWithRNode(async (rnode) => {
                setPairingPin(null);
                setPairingPending(true);
                // Keeps the USB session open until CMD_BT_PIN or pairing timeout.
                const attempt = pairingSessionRef.current.begin(() => {
                  setPairingPending(false);
                });
                try {
                  // Firmware expects Bluetooth enabled before entering pairing mode; send the
                  // idempotent enable command first so Start pairing works on a fresh radio.
                  // Bound the write: a stalled enable would otherwise keep the pairing timer
                  // from ever starting.
                  await withRNodeTimeout(rnode.enableBluetooth(), RNODE_COMMAND_TIMEOUT_MS);
                  await rnode.startBluetoothPairing((pin) => {
                    if (!attempt.isCurrent()) return;
                    attempt.clearTimer();
                    const pinLabel = String(pin).padStart(6, '0');
                    setPairingPin(pin);
                    setPairingPending(false);
                    showStatus(t('flasher.pairingPin', { pin: pinLabel }));
                  });
                } catch (err) {
                  if (attempt.isCurrent()) {
                    attempt.clearTimer();
                    setPairingPending(false);
                  }
                  throw err;
                }
              });
            }}
            onClearPairedDevices={() => {
              setShowClearBondsConfirm(true);
            }}
          />
        </div>

        <WifiConfig
          disabled={actionsDisabled}
          configSummary={wifiConfigSummary}
          onWifiOff={() => {
            void runWithRNode(async (rnode) => {
              await rnode.setWifiMode('off');
              await rnode.saveConfig();
              showStatus(t('flasher.wifiOffSuccess'));
            });
          }}
          onEnableAp={(ssid, psk) => {
            void runWithRNode(async (rnode) => {
              if (ssid.trim()) {
                await rnode.setWifiSsid(ssid);
              }
              if (psk.trim()) {
                await rnode.setWifiPsk(psk);
              }
              await rnode.setWifiMode('ap');
              await rnode.saveConfig();
              showStatus(t('flasher.wifiApSuccess'));
            });
          }}
          onApplyStation={({ ssid, psk, channel, staticIp, staticNetmask }) => {
            void runWithRNode(async (rnode) => {
              await rnode.setWifiSsid(ssid);
              await rnode.setWifiPsk(psk);
              if (channel != null) {
                await rnode.setWifiChannel(channel);
              }
              if (staticIp && staticNetmask) {
                await rnode.setWifiStaticIp(staticIp);
                await rnode.setWifiStaticNetmask(staticNetmask);
              } else {
                await rnode.setWifiIpDhcp();
                await rnode.setWifiNetmaskDhcp();
              }
              await rnode.setWifiMode('station');
              await rnode.saveConfig();
              showStatus(t('flasher.wifiStationSuccess'));
            });
          }}
          onReadConfig={() => {
            void runWithRNode(async (rnode) => {
              const raw = await rnode.readDeviceConfig();
              const hex = raw.map((b) => b.toString(16).padStart(2, '0')).join(' ');
              setWifiConfigSummary(hex.length > 0 ? hex : t('flasher.wifiConfigEmpty'));
            });
          }}
        />

        <TncConfig
          disabled={actionsDisabled}
          onEnable={() => {
            void runWithRNode(async (rnode) => {
              await rnode.saveConfig();
            });
          }}
          onDisable={() => {
            void runWithRNode(async (rnode) => {
              await rnode.deleteConfig();
            });
          }}
        />

        <DisplayCanvas
          disabled={actionsDisabled}
          imageDataUrl={displayImage}
          onReadDisplay={() => {
            void runWithRNode(async (rnode) => {
              const buffer = await rnode.readDisplay();
              setDisplayImage(rnodeDisplayBufferToPng(buffer));
            });
          }}
          onSetRotation={(rotation) => {
            void runWithRNode(async (rnode) => {
              await rnode.setDisplayRotation(rotation);
            });
          }}
          onRecondition={() => {
            void runWithRNode(async (rnode) => {
              await rnode.startDisplayReconditioning();
            });
          }}
        />
      </div>

      {showWipeConfirm ? (
        <ConfirmModal
          title={t('flasher.wipeEepromConfirmTitle')}
          message={t('flasher.wipeEepromConfirmMessage')}
          confirmLabel={t('flasher.wipeEepromConfirm')}
          danger
          onConfirm={() => {
            void handleWipeEeprom();
          }}
          onCancel={() => {
            setShowWipeConfirm(false);
          }}
        />
      ) : null}
      {showClearBondsConfirm ? (
        <ConfirmModal
          title={t('flasher.clearPairedDevicesConfirmTitle')}
          message={t('flasher.clearPairedDevicesConfirmMessage')}
          confirmLabel={t('flasher.clearPairedDevicesConfirm')}
          danger
          onConfirm={() => {
            setShowClearBondsConfirm(false);
            void runWithRNode(async (rnode) => {
              await rnode.clearBluetoothBonds();
              showStatus(t('flasher.clearPairedDevicesSuccess'));
            });
          }}
          onCancel={() => {
            setShowClearBondsConfirm(false);
          }}
        />
      ) : null}
    </>
  );
}
