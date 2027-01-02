/**
 * MeshCore contact capacity:
 * - 0x8F CONTACT_DELETED — one radio eviction; mark that contact off-radio and decrement count
 * - 0x90 CONTACTS_FULL — alarm / optional auto-offload
 * - App-side triggers (count near the radio limit, ERR_CODE_TABLE_FULL, overwrite eviction)
 *   share {@link requestMeshcoreAutoOffload} because firmware only sends 0x90 in auto-add mode
 *   with overwrite-oldest off.
 */
import { pushAppToast, type ToastAction } from '../../components/Toast';
import { upsertNodeRecord, useNodeStore } from '../../stores/nodeStore';
import { packetRouter, type PacketRouterListener } from '../drivers/PacketRouter';
import { errLikeToLogString } from '../errLikeToLogString';
import i18n from '../i18n';
import { isMeshcoreTableFullError } from '../meshcoreRadioErr';
import {
  MESHCORE_MAX_CONTACTS,
  meshcoreContactThresholds,
  meshcoreReportedMaxContactsIsProtocolCeiling,
} from '../meshcoreUtils';
import { MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS } from '../timeConstants';
import type { IdentityId } from '../types';

export const MESHCORE_AUTO_OFFLOAD_WHEN_FULL_KEY = 'mesh-client:meshcoreAutoOffloadWhenFull';
/** Permanent quiet for the sticky contacts-full alarm (manual Offload still available). */
export const MESHCORE_CONTACTS_FULL_ALARM_DISMISSED_KEY =
  'mesh-client:meshcoreContactsFullAlarmDismissed';

export type MeshcoreAutoOffloadReason =
  'firmware_full' | 'count_threshold' | 'table_full_error' | 'overwrite_eviction';

/** Firmware reported contacts-full; capacity UI treats as critical until cleared. */
let firmwareContactsFullActive = false;
const firmwareFullListeners = new Set<() => void>();
const contactCountRefreshListeners = new Set<() => void>();
const radioMaxContactsListeners = new Set<() => void>();

let lastContactsFullAlarmAt = 0;
/** The last check got an incomplete list. The next complete one can answer it at once. */
let fullCheckOpen = false;
let contactsFullOffloadInFlight = false;
let radioMaxContacts: number | null = null;
const contactsFullAlarmDismissedListeners = new Set<(value: boolean) => void>();

/** Contact table size reported by the companion (device query v3+), or the default. */
export function getMeshcoreRadioMaxContacts(): number {
  return radioMaxContacts ?? MESHCORE_MAX_CONTACTS;
}

export function setMeshcoreRadioMaxContacts(max: number | null): void {
  const next = max !== null && Number.isInteger(max) && max > 0 ? max : null;
  if (radioMaxContacts === next) return;
  radioMaxContacts = next;
  for (const listener of radioMaxContactsListeners) listener();
}

export function subscribeMeshcoreRadioMaxContacts(listener: () => void): () => void {
  radioMaxContactsListeners.add(listener);
  return () => {
    radioMaxContactsListeners.delete(listener);
  };
}

/**
 * Reads the contacts on the radio and offloads only when `confirmFull` accepts their number.
 * Resolves to how many left the radio, or to `undefined` when `confirmFull` refused.
 */
export type MeshcoreContactsFullOffloadRunner = (
  confirmFull: (onRadioCount: number, complete: boolean) => boolean,
) => Promise<number | undefined>;

let contactsFullOffloadRunner: MeshcoreContactsFullOffloadRunner | null = null;

/** Capacity UI: subscribe to firmware contacts-full latch. */
export function subscribeMeshcoreFirmwareContactsFull(listener: () => void): () => void {
  firmwareFullListeners.add(listener);
  return () => {
    firmwareFullListeners.delete(listener);
  };
}

/** Capacity UI: refresh on_radio count after CONTACT_DELETED / offload. */
export function subscribeMeshcoreContactCountRefresh(listener: () => void): () => void {
  contactCountRefreshListeners.add(listener);
  return () => {
    contactCountRefreshListeners.delete(listener);
  };
}

export function notifyMeshcoreContactCountMaybeChanged(): void {
  for (const listener of contactCountRefreshListeners) listener();
}

export function isMeshcoreFirmwareContactsFullActive(): boolean {
  return firmwareContactsFullActive;
}

function setFirmwareContactsFullActive(active: boolean): void {
  if (firmwareContactsFullActive === active) return;
  firmwareContactsFullActive = active;
  for (const listener of firmwareFullListeners) listener();
}

export function clearMeshcoreFirmwareContactsFullLatch(): void {
  setFirmwareContactsFullActive(false);
}

export function readMeshcoreAutoOffloadWhenFull(): boolean {
  try {
    return localStorage.getItem(MESHCORE_AUTO_OFFLOAD_WHEN_FULL_KEY) === 'true';
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcore/meshcoreContactCapacityPush] catch:', e);

    return false;
  }
}

export function writeMeshcoreAutoOffloadWhenFull(value: boolean): void {
  try {
    localStorage.setItem(MESHCORE_AUTO_OFFLOAD_WHEN_FULL_KEY, String(value));
    // Auto-offload is the stronger action — clear a permanent alarm dismiss.
    if (value) writeMeshcoreContactsFullAlarmDismissed(false);
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcore/meshcoreContactCapacityPush] catch:', e);
  }
}

export function readMeshcoreContactsFullAlarmDismissed(): boolean {
  try {
    return localStorage.getItem(MESHCORE_CONTACTS_FULL_ALARM_DISMISSED_KEY) === 'true';
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcore/meshcoreContactCapacityPush] catch:', e);
    return false;
  }
}

export function writeMeshcoreContactsFullAlarmDismissed(value: boolean): void {
  try {
    localStorage.setItem(MESHCORE_CONTACTS_FULL_ALARM_DISMISSED_KEY, String(value));
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcore/meshcoreContactCapacityPush] catch:', e);
    // Do not notify subscribers of an uncommitted value (settings would desync).
    return;
  }
  for (const listener of contactsFullAlarmDismissedListeners) listener(value);
}

/** App Radio settings stay in sync when the toast “Don’t remind” path writes storage. */
export function subscribeMeshcoreContactsFullAlarmDismissed(
  listener: (value: boolean) => void,
): () => void {
  contactsFullAlarmDismissedListeners.add(listener);
  return () => {
    contactsFullAlarmDismissedListeners.delete(listener);
  };
}

/** Runtime / panel registers the same Offload path used by Radio/Nodes buttons. */
export function registerMeshcoreContactsFullOffloadRunner(
  runner: MeshcoreContactsFullOffloadRunner | null,
): void {
  contactsFullOffloadRunner = runner;
}

function publicKeyToHex(publicKey: Uint8Array): string {
  return Array.from(publicKey)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * 0x8F: radio removed one contact. Update that row only; capacity count drops by at most 1.
 * Does not zero the counter or mark all contacts off-radio. No tombstone.
 */
export async function applyMeshcoreContactDeletedFromRadio(opts: {
  identityId: IdentityId;
  nodeId: number;
  publicKey: Uint8Array;
}): Promise<{ markedOffRadio: boolean }> {
  const { identityId, nodeId, publicKey } = opts;
  if (nodeId === 0 || publicKey.length !== 32) return { markedOffRadio: false };

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const existing = useNodeStore.getState().nodes[identityId]?.[nodeId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Node may be absent when its identity bucket is missing.
  if (existing) {
    upsertNodeRecord(identityId, { ...existing, nodeId, onRadio: false });
  }

  const publicKeyHex = publicKeyToHex(publicKey);
  try {
    const result = await window.electronAPI.db.markMeshcoreContactOffRadio(
      identityId,
      publicKeyHex,
    );
    if (result.changes > 0) {
      // One slot freed — clear full latch if firmware had reported full.
      setFirmwareContactsFullActive(false);
      notifyMeshcoreContactCountMaybeChanged();
    }
    return { markedOffRadio: result.changes > 0 };
  } catch (e) {
    console.warn(
      'mcL0885 [meshcoreContactCapacityPush] markMeshcoreContactOffRadio failed ' +
        errLikeToLogString(e),
    );
    return { markedOffRadio: false };
  }
}

/** True while manual or automatic contact offload holds the shared lock. */
export function isMeshcoreAutoOffloadInFlight(): boolean {
  return contactsFullOffloadInFlight;
}

/** Acquire the shared offload lock. False when manual or auto offload is already running. */
export function tryBeginMeshcoreOffload(): boolean {
  if (isMeshcoreAutoOffloadInFlight()) return false;
  contactsFullOffloadInFlight = true;
  return true;
}

export function endMeshcoreOffload(): void {
  contactsFullOffloadInFlight = false;
}

/** Checks a "full" signal against the number of contacts that the radio really holds. */
function isContactTableFull(reason: MeshcoreAutoOffloadReason, onRadioCount: number): boolean {
  const radioMax = getMeshcoreRadioMaxContacts();
  const sizeUnknown =
    radioMaxContacts === null || meshcoreReportedMaxContactsIsProtocolCeiling(radioMax);
  // Only a full table sends 0x90 and 0x8F. Error code 3 also answers commands that failed for
  // other reasons, so it always needs the count.
  if (sizeUnknown && (reason === 'firmware_full' || reason === 'overwrite_eviction')) return true;
  return onRadioCount >= meshcoreContactThresholds(radioMax).critical;
}

/**
 * Resolves to how many contacts left the radio, or to `undefined` when the table was not full. The
 * count of an incomplete list can be too low for that: `incomplete_list` leaves the question open.
 */
async function runContactsFullOffload(
  reason: MeshcoreAutoOffloadReason,
  onStart?: () => void,
): Promise<number | 'incomplete_list' | undefined> {
  const runner = contactsFullOffloadRunner;
  if (!runner) {
    console.warn(
      'mcL0886 [meshcoreContactCapacityPush] contacts-full offload requested but no runner',
    );
    return 0;
  }
  if (!tryBeginMeshcoreOffload()) return 0;
  try {
    const list = { unclear: false };
    const removed = await runner((onRadioCount, complete) => {
      const full = isContactTableFull(reason, onRadioCount);
      list.unclear = !full && !complete;
      fullCheckOpen = list.unclear;
      console.debug(
        `[meshcoreContactCapacityPush] offload reason=${reason} onRadio=${onRadioCount} complete=${complete} full=${full}`,
      );
      if (full) onStart?.();
      return full;
    });
    // Keeps the latch, and the debounce stamp: a radio can send an incomplete list every time.
    if (list.unclear) return 'incomplete_list';
    // Zero removals leave the table full — keep the firmware-full latch and debounce stamp.
    if (removed !== 0) {
      setFirmwareContactsFullActive(false);
      lastContactsFullAlarmAt = 0;
    }
    return removed;
  } finally {
    endMeshcoreOffload();
  }
}

/**
 * Single entry for every "radio is (nearly) full" signal. With auto-offload on, runs the
 * registered offload runner; otherwise shows the sticky alarm with an Offload CTA.
 * In-flight guard + debounce prevent loops when the post-offload contact refresh re-checks.
 */
export function requestMeshcoreAutoOffload(
  reason: MeshcoreAutoOffloadReason,
  now = Date.now(),
): void {
  const autoOffload = readMeshcoreAutoOffloadWhenFull();
  console.debug(
    `[meshcoreContactCapacityPush] auto-offload requested reason=${reason} enabled=${autoOffload}`,
  );
  if (reason === 'firmware_full' || reason === 'table_full_error') {
    setFirmwareContactsFullActive(true);
  }
  notifyMeshcoreContactCountMaybeChanged();

  if (isMeshcoreAutoOffloadInFlight()) {
    console.debug(
      `[meshcoreContactCapacityPush] auto-offload skipped (in flight) reason=${reason}`,
    );
    return;
  }
  if (
    lastContactsFullAlarmAt > 0 &&
    now - lastContactsFullAlarmAt < MESHCORE_CONTACTS_FULL_ALARM_DEBOUNCE_MS
  ) {
    console.debug(
      `[meshcoreContactCapacityPush] auto-offload skipped (debounced) reason=${reason}`,
    );
    return;
  }

  if (autoOffload) {
    if (!contactsFullOffloadRunner) {
      console.warn(
        `mcL0887 [meshcoreContactCapacityPush] auto-offload requested but no runner reason=${reason}`,
      );
      return;
    }
    lastContactsFullAlarmAt = now;
    console.debug(`[meshcoreContactCapacityPush] auto-offload starting reason=${reason}`);
    void runContactsFullOffload(reason, () => {
      pushAppToast(i18n.t('radioPanel.contactsFullAutoOffloadStarted'), 'warning', 6000);
    }).catch((e: unknown) => {
      console.warn(
        'mcL0888 [meshcoreContactCapacityPush] auto-offload failed ' + errLikeToLogString(e),
      );
      pushAppToast(i18n.t('radioPanel.failedOffloadContacts'), 'error');
    });
    return;
  }

  // Count/eviction signals stay silent when auto-offload is off; the capacity badge covers them.
  if (reason === 'count_threshold' || reason === 'overwrite_eviction') return;

  if (readMeshcoreContactsFullAlarmDismissed()) {
    console.debug(
      `[meshcoreContactCapacityPush] contacts-full alarm suppressed (dismissed) reason=${reason}`,
    );
    return;
  }

  lastContactsFullAlarmAt = now;

  const action: ToastAction = {
    label: i18n.t('radioPanel.contactsFullAlarmAction'),
    onClick: () => {
      void runContactsFullOffload(reason)
        .then((removed) => {
          // The table was not full after all: the click still needs an answer.
          if (removed === undefined) {
            pushAppToast(i18n.t('radioPanel.offloadedContacts', { count: 0 }), 'success');
          } else if (removed === 'incomplete_list') {
            pushAppToast(i18n.t('radioPanel.failedOffloadContacts'), 'error');
          }
        })
        .catch((e: unknown) => {
          console.warn(
            'mcL0889 [meshcoreContactCapacityPush] offload CTA failed ' + errLikeToLogString(e),
          );
          pushAppToast(i18n.t('radioPanel.failedOffloadContacts'), 'error');
        });
    },
  };
  const secondaryAction: ToastAction = {
    label: i18n.t('radioPanel.contactsFullAlarmDontRemind'),
    onClick: () => {
      writeMeshcoreContactsFullAlarmDismissed(true);
    },
  };
  pushAppToast(i18n.t('radioPanel.contactsFullAlarm'), 'error', 20_000, {
    action,
    secondaryAction,
  });
}

/** 0x90: companion contact table full. */
export function handleMeshcoreContactsFullPush(now = Date.now()): void {
  requestMeshcoreAutoOffload('firmware_full', now);
}

/**
 * App-side count check (connect, contact sync, new contact). Fires before the table is full so
 * offload wins over firmware overwrite-oldest. Returns true when a request was made.
 * `complete`: no contact of the list was lost. Only such a list shows that the radio is not full.
 */
export function maybeRequestMeshcoreAutoOffloadForCount(
  onRadioCount: number,
  complete: boolean,
  now = Date.now(),
): boolean {
  // Wait until DEVICE_INFO / setMeshcoreRadioMaxContacts established the real max.
  // Debounced rebuilds during initConn must not fire on the 350 fallback.
  if (radioMaxContacts == null) return false;
  const radioMax = getMeshcoreRadioMaxContacts();
  // DEVICE_INFO saturates at 510; count thresholds are unreliable for larger virtual companions.
  if (meshcoreReportedMaxContactsIsProtocolCeiling(radioMax)) return false;
  const { critical } = meshcoreContactThresholds(radioMax);
  if (onRadioCount < critical) {
    if (complete) setFirmwareContactsFullActive(false);
    return false;
  }
  if (!readMeshcoreAutoOffloadWhenFull()) return false;
  if (complete && fullCheckOpen) {
    fullCheckOpen = false;
    lastContactsFullAlarmAt = 0;
  }
  requestMeshcoreAutoOffload('count_threshold', now);
  return true;
}

/** Routes a TABLE_FULL rejection from add/import into auto-offload. Returns true when handled. */
export function maybeRequestMeshcoreAutoOffloadForError(err: unknown, now = Date.now()): boolean {
  if (!isMeshcoreTableFullError(err)) return false;
  requestMeshcoreAutoOffload('table_full_error', now);
  return true;
}

export function resetMeshcoreContactCapacityPushForTests(): void {
  firmwareContactsFullActive = false;
  lastContactsFullAlarmAt = 0;
  fullCheckOpen = false;
  contactsFullOffloadInFlight = false;
  contactsFullOffloadRunner = null;
  radioMaxContacts = null;
  firmwareFullListeners.clear();
  contactCountRefreshListeners.clear();
  radioMaxContactsListeners.clear();
  contactsFullAlarmDismissedListeners.clear();
}

export function attachMeshcoreContactCapacityPush(identityId: IdentityId): () => void {
  return packetRouter.addListener(createListener(identityId));
}

function createListener(identityId: IdentityId): PacketRouterListener {
  return (event, routedIdentityId) => {
    if (routedIdentityId !== identityId) return;
    switch (event.type) {
      case 'meshcore_contact_deleted':
        void applyMeshcoreContactDeletedFromRadio({
          identityId,
          nodeId: event.payload.nodeId,
          publicKey: event.payload.publicKey,
        });
        // Firmware only pushes 0x8F for overwrite-oldest: the table is full and evicting.
        requestMeshcoreAutoOffload('overwrite_eviction');
        break;
      case 'meshcore_contacts_full':
        handleMeshcoreContactsFullPush();
        break;
      default:
        break;
    }
  };
}
