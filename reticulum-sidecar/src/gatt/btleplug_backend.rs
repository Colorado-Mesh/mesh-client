//! Real btleplug central for Meshtastic / MeshCore GATT sessions.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

#[cfg(target_os = "windows")]
use btleplug_win as btleplug;

use btleplug::api::{
    Central, CentralEvent, CentralState, CharPropFlags, Characteristic, Manager as _,
    Peripheral as _, ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager as BtleManager, Peripheral};
use futures_util::{Stream, StreamExt};
use tokio::sync::{Mutex, Notify, OwnedMutexGuard, mpsc};
use tokio::task::JoinHandle;
use uuid::Uuid;

use super::backend::{BackendConnId, BackendEvent, BleBackend, ScannedDevice};
use super::error::{GattError, GattErrorCode};
use super::profile::{self, GattProfile, ble_id_match_key, ble_ids_match, normalize_address};
#[cfg(target_os = "windows")]
use super::windows_gatt_session::GattKeepAlive;

/// Lookup + connect + GATT setup. Deadline plus `SETUP_CLEANUP_TIMEOUT` must leave slack
/// under the isolated `CONNECT_BUDGET` (41s): overrunning it reports "Bluetooth stack
/// unresponsive" and latches new connects, which an ordinary no-response radio must not do.
pub(super) const CONNECT_DEADLINE: Duration = Duration::from_secs(32);
pub(super) const SETUP_CLEANUP_TIMEOUT: Duration = Duration::from_secs(5);

fn connect_timeout() -> Duration {
    if cfg!(target_os = "macos") {
        Duration::from_secs(15)
    } else {
        Duration::from_secs(30)
    }
}

fn discovery_timeout() -> Duration {
    if cfg!(target_os = "macos") {
        Duration::from_secs(15)
    } else {
        Duration::from_secs(30)
    }
}

/// First `discover_services` on Windows must fail fast (#1571): btleplug's Cached
/// characteristic fallback can hang for minutes, which would burn the whole connect
/// deadline and skip rediscover/uuid_probe recovery. Align with recovery rediscover.
fn first_discovery_timeout() -> Duration {
    if cfg!(target_os = "windows") {
        Duration::from_secs(10)
    } else {
        discovery_timeout()
    }
}

fn characteristic_write_type(properties: CharPropFlags) -> Result<WriteType, GattError> {
    if properties.contains(CharPropFlags::WRITE) {
        Ok(WriteType::WithResponse)
    } else if properties.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE) {
        Ok(WriteType::WithoutResponse)
    } else {
        Err(GattError::new(
            GattErrorCode::GattDiscoverFailed,
            "write characteristic is not writable",
        ))
    }
}

/// Encrypted characteristics on an unpaired / half-paired radio surface as WinRT
/// access-denied or ATT insufficient-auth errors; report those as `PairingRequired`
/// so the UI can offer in-app pairing.
fn classify_setup_error(msg: String, fallback: GattErrorCode) -> GattError {
    const AUTH_MARKERS: [&str; 7] = [
        "pair",
        "access denied",
        "accessdenied",
        "0x80070005",
        "insufficient authentication",
        "insufficient encryption",
        "unauthorized",
    ];
    let lower = msg.to_ascii_lowercase();
    let code = if AUTH_MARKERS.iter().any(|m| lower.contains(m)) {
        GattErrorCode::PairingRequired
    } else {
        fallback
    };
    GattError::new(code, msg)
}

/// When `ignore_recovery_disconnect` is set, swallow `DeviceDisconnected` for this
/// peripheral (Windows rediscover intentionally disconnects while setup still races this waiter).
async fn wait_for_disconnect(
    events: &mut (impl Stream<Item = CentralEvent> + Unpin),
    peripheral_id: &str,
    ignore_recovery_disconnect: Option<&AtomicBool>,
) -> &'static str {
    while let Some(event) = events.next().await {
        match event {
            CentralEvent::DeviceDisconnected(id) if id.to_string() == peripheral_id => {
                if ignore_recovery_disconnect.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                    tracing::debug!(
                        target: "gatt",
                        "gatt: ignoring expected recovery DeviceDisconnected"
                    );
                    continue;
                }
                return "link_lost";
            }
            CentralEvent::StateUpdate(CentralState::PoweredOff) => return "adapter_powered_off",
            _ => {}
        }
    }
    "adapter_events_ended"
}

async fn setup_with_cleanup<T>(
    setup: impl Future<Output = Result<T, GattError>>,
    disconnect: impl Future<Output = Result<(), btleplug::Error>>,
) -> Result<T, GattError> {
    let result = setup.await;
    if result.is_err() {
        match tokio::time::timeout(SETUP_CLEANUP_TIMEOUT, disconnect).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => tracing::warn!("gatt: failed setup disconnect: {e}"),
            Err(_) => tracing::warn!("gatt: failed setup disconnect timed out"),
        }
    }
    result
}

struct ScanLease {
    lock: Option<OwnedMutexGuard<()>>,
    stop: Option<Pin<Box<dyn Future<Output = ()> + Send>>>,
}

impl ScanLease {
    async fn finish(mut self) {
        if let Some(stop) = self.stop.as_mut() {
            stop.await;
        }
        self.stop.take();
        self.lock.take();
    }
}

impl Drop for ScanLease {
    fn drop(&mut self) {
        if let (Some(lock), Some(stop)) = (self.lock.take(), self.stop.take()) {
            // A connect deadline can cancel discovery after start_scan reached the OS.
            // Keep the next scan out until that scan has actually been stopped.
            tokio::spawn(async move {
                stop.await;
                drop(lock);
            });
        }
    }
}

/// Test helper around [`serialized_scan_abortable`] without Cancel handles.
#[cfg(test)]
async fn serialized_scan<T>(
    lock: &Arc<Mutex<()>>,
    scan: impl Future<Output = Result<T, GattError>>,
    stop: impl Future<Output = ()> + Send + 'static,
) -> Result<T, GattError> {
    match serialized_scan_abortable(lock, None, None, scan, stop).await? {
        Some(v) => Ok(v),
        None => Err(GattError::new(
            GattErrorCode::Internal,
            "scan cancelled without abort handles",
        )),
    }
}

/// Cancel during the lock wait returns `Ok(None)` without a lease.
async fn serialized_scan_abortable<T>(
    lock: &Arc<Mutex<()>>,
    abort: Option<&Notify>,
    abort_pending: Option<&AtomicBool>,
    scan: impl Future<Output = Result<T, GattError>>,
    stop: impl Future<Output = ()> + Send + 'static,
) -> Result<Option<T>, GattError> {
    let owned = match (abort, abort_pending) {
        (Some(abort), Some(pending)) => loop {
            if pending.load(Ordering::SeqCst) {
                return Ok(None);
            }
            let notified = abort.notified();
            tokio::pin!(notified);
            // Register before re-check so Cancel between check and wait is not lost.
            if pending.load(Ordering::SeqCst) {
                return Ok(None);
            }
            tokio::select! {
                guard = Arc::clone(lock).lock_owned() => break guard,
                () = &mut notified => {
                    if pending.load(Ordering::SeqCst) {
                        return Ok(None);
                    }
                }
            }
        },
        _ => Arc::clone(lock).lock_owned().await,
    };
    let lease = ScanLease {
        lock: Some(owned),
        stop: Some(Box::pin(stop)),
    };
    let result = scan.await;
    lease.finish().await;
    Ok(Some(result?))
}

/// WinRT `ReadValueAsync` has no deadline of its own; one wedged read must not stall
/// every later FromRadio drain while writes keep succeeding.
const FROM_RADIO_READ_TIMEOUT: Duration = Duration::from_secs(5);
/// Pull FromRadio when no fromNum notification or write has requested a drain for this
/// long (some Windows stacks stop delivering fromNum after the config replay).
const FROM_RADIO_POLL_INTERVAL: Duration = Duration::from_secs(2);
/// Empty reads before a requested drain decides the mailbox is really empty.
const FROM_RADIO_REQUESTED_EMPTY_STREAK: u8 = 5;
/// A fallback poll only needs one empty read to confirm there is nothing queued.
const FROM_RADIO_POLL_EMPTY_STREAK: u8 = 1;
/// Consecutive drains that read nothing and ended on an error / timeout before the
/// session reports `read_pump_stalled` so the app reconnects instead of sitting silent.
const FROM_RADIO_MAX_FAILED_DRAINS: u8 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
enum DrainEnd {
    Empty,
    ReceiverClosed,
    ReadError(String),
    Timeout,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DrainOutcome {
    packets: usize,
    end: DrainEnd,
}

impl DrainOutcome {
    fn failed(&self) -> bool {
        self.packets == 0 && matches!(self.end, DrainEnd::ReadError(_) | DrainEnd::Timeout)
    }
}

#[derive(Debug, Default)]
struct ReadPumpHealth {
    consecutive_failures: u8,
}

impl ReadPumpHealth {
    /// Returns true once the read path counts as stalled.
    fn record(&mut self, outcome: &DrainOutcome) -> bool {
        if outcome.failed() {
            self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        } else {
            self.consecutive_failures = 0;
        }
        self.consecutive_failures >= FROM_RADIO_MAX_FAILED_DRAINS
    }
}

/// Meshtastic FromRadio queue: read until empty, with short empty retries while the
/// radio finishes filling the mailbox (parity with meshtastic-python / Android).
async fn drain_meshtastic_from_radio<F, Fut, E>(
    mut read: F,
    max_empty_streak: u8,
    tx: &mpsc::UnboundedSender<BackendEvent>,
) -> DrainOutcome
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<Vec<u8>, E>>,
    E: std::fmt::Display,
{
    let mut packets = 0usize;
    let mut empty_streak = 0u8;
    let end = loop {
        match tokio::time::timeout(FROM_RADIO_READ_TIMEOUT, read()).await {
            Ok(Ok(data)) if !data.is_empty() => {
                empty_streak = 0;
                packets = packets.saturating_add(1);
                if tx.send(BackendEvent::Bytes(data)).is_err() {
                    break DrainEnd::ReceiverClosed;
                }
            }
            Ok(Ok(_)) => {
                empty_streak = empty_streak.saturating_add(1);
                if empty_streak >= max_empty_streak.max(1) {
                    break DrainEnd::Empty;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Ok(Err(e)) => break DrainEnd::ReadError(e.to_string()),
            Err(_) => break DrainEnd::Timeout,
        }
    };
    DrainOutcome { packets, end }
}

fn log_drain_outcome(outcome: &DrainOutcome, polled: bool, consecutive_failures: u8) {
    match &outcome.end {
        DrainEnd::ReadError(e) if outcome.failed() => tracing::warn!(
            target: "gatt",
            polled,
            consecutive_failures,
            "meshtastic fromRadio read failed: {e}"
        ),
        DrainEnd::Timeout if outcome.failed() => tracing::warn!(
            target: "gatt",
            polled,
            consecutive_failures,
            timeout_ms = u64::try_from(FROM_RADIO_READ_TIMEOUT.as_millis()).unwrap_or(u64::MAX),
            "meshtastic fromRadio read timed out"
        ),
        end => tracing::debug!(
            target: "gatt",
            polled,
            packets = outcome.packets,
            end = ?end,
            "meshtastic fromRadio drain"
        ),
    }
}

/// Runs FromRadio drains on request (fromNum notification / write) or on the fallback
/// poll, returning once the read path is stalled.
async fn run_meshtastic_read_pump<F, Fut, E>(
    mut read: F,
    read_request: &Notify,
    tx: &mpsc::UnboundedSender<BackendEvent>,
) where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<Vec<u8>, E>>,
    E: std::fmt::Display,
{
    let mut health = ReadPumpHealth::default();
    let mut recovered_by_poll = false;
    loop {
        let polled = tokio::select! {
            () = read_request.notified() => false,
            () = tokio::time::sleep(FROM_RADIO_POLL_INTERVAL) => true,
        };
        let empty_streak = if polled {
            FROM_RADIO_POLL_EMPTY_STREAK
        } else {
            FROM_RADIO_REQUESTED_EMPTY_STREAK
        };
        let outcome = drain_meshtastic_from_radio(&mut read, empty_streak, tx).await;
        if outcome.end == DrainEnd::ReceiverClosed {
            return;
        }
        let stalled = health.record(&outcome);
        log_drain_outcome(&outcome, polled, health.consecutive_failures);
        if polled && outcome.packets > 0 && !recovered_by_poll {
            // Data waiting without a fromNum notification: notifications are not arriving.
            recovered_by_poll = true;
            tracing::warn!(
                target: "gatt",
                packets = outcome.packets,
                "meshtastic fromRadio data found by fallback poll (fromNum notification missed)"
            );
        }
        if stalled {
            tracing::warn!(
                target: "gatt",
                failed_drains = health.consecutive_failures,
                "meshtastic fromRadio read pump stalled; reporting disconnect"
            );
            return;
        }
    }
}

fn is_usable_mac(addr: &str) -> bool {
    let hex = ble_id_match_key(addr);
    hex.len() == 12 && hex != "000000000000"
}

/// Only WinRT can open a peripheral by MAC without an advertisement (btleplug
/// `add_peripheral`); CoreBluetooth ids are UUIDs.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn should_probe_os_link(os_is_windows: bool, address: &str) -> bool {
    os_is_windows && is_usable_mac(address)
}

/// `add_peripheral` accepts any MAC, so an absent radio would burn the whole connect
/// deadline. Only a radio Windows reports as connected (held by the pairing link or
/// another app, so it stopped advertising) is worth opening by address; a present,
/// unconnected radio advertises and the scan already finds it.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn should_try_address_fallback(
    os_is_windows: bool,
    address: &str,
    os_connected: Option<bool>,
) -> bool {
    should_probe_os_link(os_is_windows, address) && os_connected == Some(true)
}

/// How long a scan miss waits for the OS link probe that ran alongside the scan.
#[cfg(target_os = "windows")]
const OS_LINK_PROBE_GRACE: Duration = Duration::from_secs(1);

#[cfg(target_os = "windows")]
struct AbortOnDrop<T>(JoinHandle<T>);

#[cfg(target_os = "windows")]
impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Windows idles a btleplug link without a held `GattSession`; both LoRa pipes need it.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn wants_windows_keep_alive(profile: GattProfile) -> bool {
    matches!(profile, GattProfile::Meshtastic | GattProfile::Meshcore)
}

/// Settle after a forced disconnect before reconnecting (WinRT stale service cache / #484).
#[cfg(target_os = "windows")]
const WINDOWS_REDISCOVER_SETTLE: Duration = Duration::from_millis(300);
/// Skip rediscover when the connect deadline has less than this remaining.
#[cfg(target_os = "windows")]
const WINDOWS_RECOVERY_MIN_REMAINING: Duration = Duration::from_secs(8);
#[cfg(target_os = "windows")]
const WINDOWS_RECOVERY_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
#[cfg(target_os = "windows")]
const WINDOWS_RECOVERY_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(10);

fn profile_pipe_uuids(profile: GattProfile) -> Result<(Uuid, Uuid, Option<Uuid>), GattError> {
    match profile {
        GattProfile::Meshtastic => Ok((
            profile::meshtastic::to_radio(),
            profile::meshtastic::from_num(),
            Some(profile::meshtastic::from_radio()),
        )),
        GattProfile::Meshcore | GattProfile::Rnode => {
            Ok((profile::nus::rx(), profile::nus::tx(), None))
        }
        GattProfile::Peer => Err(GattError::new(
            GattErrorCode::InvalidProfile,
            "peer profile has no gatt pipe",
        )),
    }
}

/// Used from the Windows rediscover path and unit tests (not referenced in non-Windows builds).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn is_missing_characteristic_error(err: &GattError) -> bool {
    err.code == GattErrorCode::GattDiscoverFailed && err.message.contains("characteristic missing")
}

/// WinRT/btleplug discovery failures that may recover after disconnect + rediscover (#1528 / #325).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn is_windows_discovery_recoverable(err: &GattError) -> bool {
    cfg!(target_os = "windows")
        && matches!(
            err.code,
            GattErrorCode::GattDiscoverFailed | GattErrorCode::ConnectTimeout
        )
}

fn remaining_until(deadline: tokio::time::Instant) -> Duration {
    deadline.saturating_duration_since(tokio::time::Instant::now())
}

fn clamp_timeout(budget: Duration, preferred: Duration) -> Duration {
    preferred.min(budget)
}

#[cfg(target_os = "windows")]
async fn windows_peripheral_address_u64(peripheral: &Peripheral) -> Option<u64> {
    peripheral
        .properties()
        .await
        .ok()
        .flatten()
        .map(|props| u64::from(props.address))
}

#[cfg(target_os = "windows")]
async fn open_windows_keep_alive(
    peripheral: &Peripheral,
    profile: GattProfile,
) -> Option<GattKeepAlive> {
    if !wants_windows_keep_alive(profile) {
        return None;
    }
    match windows_peripheral_address_u64(peripheral).await {
        Some(addr) => GattKeepAlive::open(addr).await,
        None => {
            tracing::warn!(
                target: "gatt",
                "gatt: windows keep-alive skipped — peripheral address unavailable"
            );
            None
        }
    }
}

/// Disconnect → settle → reconnect so btleplug clears `ble_services` and discovers again.
/// Holds `ignore_recovery_disconnect` for the whole cycle so setup's parallel
/// `wait_for_disconnect` does not treat the intentional drop as `link_lost`.
#[cfg(target_os = "windows")]
async fn windows_recovery_reconnect(
    peripheral: &Peripheral,
    profile: GattProfile,
    deadline: tokio::time::Instant,
    ignore_recovery_disconnect: &AtomicBool,
) -> Result<Option<GattKeepAlive>, GattError> {
    ignore_recovery_disconnect.store(true, Ordering::SeqCst);
    let outcome = async {
        match tokio::time::timeout(SETUP_CLEANUP_TIMEOUT, peripheral.disconnect()).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                tracing::warn!(target: "gatt", "gatt: rediscover disconnect: {e}")
            }
            Err(_) => {
                tracing::warn!(target: "gatt", "gatt: rediscover disconnect timed out")
            }
        }
        tokio::time::sleep(WINDOWS_REDISCOVER_SETTLE).await;
        tokio::time::timeout(
            clamp_timeout(remaining_until(deadline), WINDOWS_RECOVERY_CONNECT_TIMEOUT),
            peripheral.connect(),
        )
        .await
        .map_err(|_| {
            GattError::new(
                GattErrorCode::ConnectTimeout,
                "rediscover connect timed out",
            )
        })?
        .map_err(|e| classify_setup_error(e.to_string(), GattErrorCode::ConnectTimeout))?;
        Ok(open_windows_keep_alive(peripheral, profile).await)
    }
    .await;
    ignore_recovery_disconnect.store(false, Ordering::SeqCst);
    outcome
}

/// Prefer a real MAC when CoreBluetooth/WinRT exposes one; otherwise compact peripheral UUID hex
/// (matches Noble `lastBleDevice` ids on macOS).
fn connect_address_for(
    peripheral: &Peripheral,
    props: &btleplug::api::PeripheralProperties,
) -> String {
    let mac = props.address.to_string();
    if is_usable_mac(&mac) {
        return mac.to_ascii_lowercase();
    }
    let id_str = format!("{}", peripheral.id());
    let id_hex = ble_id_match_key(&id_str);
    if !id_hex.is_empty() {
        return id_hex;
    }
    ble_id_match_key(&format!("{:?}", peripheral.id()))
}

const MAX_SCANNED_RSSI_KEYS: usize = 512;

#[derive(Default)]
struct ScannedRssiCache {
    entries: HashMap<String, i16>,
}

impl ScannedRssiCache {
    fn insert_bounded(&mut self, key: String, rssi: i16) {
        if self.entries.len() < MAX_SCANNED_RSSI_KEYS || self.entries.contains_key(&key) {
            self.entries.insert(key, rssi);
        }
    }

    fn remember_latest(&mut self, devices: &[ScannedDevice]) {
        // Keep only the latest scan so rotating BLE addresses and long-running sessions
        // cannot grow the cache indefinitely.
        self.entries.clear();
        for d in devices {
            let Some(rssi) = d.rssi else { continue };
            // Match connect-time `normalize_address` keys (MAC punctuation stripped).
            if let Ok(norm) = normalize_address(&d.address) {
                self.insert_bounded(norm, rssi);
            }
            let lower = d.address.to_ascii_lowercase();
            self.insert_bounded(lower.clone(), rssi);
            let compact: String = lower.chars().filter(char::is_ascii_hexdigit).collect();
            if compact.len() >= 12 {
                self.insert_bounded(compact, rssi);
            }
        }
    }

    fn get(&self, address: &str) -> Option<i16> {
        let key = address.to_ascii_lowercase();
        if let Some(rssi) = self.entries.get(&key).copied() {
            return Some(rssi);
        }
        if let Some(rssi) = normalize_address(address)
            .ok()
            .and_then(|norm| self.entries.get(&norm).copied())
        {
            return Some(rssi);
        }
        let compact: String = key.chars().filter(char::is_ascii_hexdigit).collect();
        if compact.len() >= 12 {
            return self.entries.get(&compact).copied();
        }
        None
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

struct OpenConn {
    peripheral: Peripheral,
    write_char: Characteristic,
    /// Last advertisement / property RSSI (CoreBluetooth often only exposes this at discovery).
    last_rssi: Option<i16>,
    write_type: WriteType,
    write_lock: Arc<Mutex<()>>,
    read_request: Arc<Notify>,
    meshtastic: bool,
    event_task: JoinHandle<()>,
    #[cfg(target_os = "windows")]
    _keep_alive: Option<GattKeepAlive>,
}

pub struct BtleplugBackend {
    adapter: Adapter,
    scan_lock: Arc<Mutex<()>>,
    scan_needs_stop: Arc<AtomicBool>,
    /// Wakes an in-flight scan sleep so Cancel can stop the adapter promptly.
    scan_abort: Arc<Notify>,
    /// Retained Cancel bit shared with [`LazyBtleplugBackend`] (Notify alone loses waiters).
    scan_abort_pending: Arc<AtomicBool>,
    open: Mutex<HashMap<String, OpenConn>>,
    /// RSSI from the most recent advertisement / scan, keyed by normalized connect address.
    /// `std` mutex: sync helpers must not silently drop samples via `try_lock`.
    last_seen_rssi: std::sync::Mutex<ScannedRssiCache>,
}

/// Outcome of the adapter scan sleep. A cancelled wait must not treat the
/// adapter's cached peripheral list as a completed scan.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ScanWait {
    Finished,
    Aborted,
}

fn scan_wait_reads_peripherals(wait: Option<ScanWait>) -> bool {
    matches!(wait, Some(ScanWait::Finished))
}

impl BtleplugBackend {
    /// Whether this instance opened `conn` and still tracks it.
    pub async fn owns(&self, conn: &BackendConnId) -> bool {
        self.open.lock().await.contains_key(&conn.0)
    }

    pub async fn has_connections(&self) -> bool {
        !self.open.lock().await.is_empty()
    }

    /// Construct with shared abort handles so [`LazyBtleplugBackend`] can cancel scans.
    pub async fn try_new_with_abort(
        scan_abort: Arc<Notify>,
        scan_abort_pending: Arc<AtomicBool>,
    ) -> Result<Self, GattError> {
        let manager = BtleManager::new().await.map_err(|e| {
            GattError::new(
                GattErrorCode::AdapterMissing,
                format!("btleplug manager: {e}"),
            )
        })?;
        let adapters = manager.adapters().await.map_err(|e| {
            GattError::new(GattErrorCode::AdapterMissing, format!("list adapters: {e}"))
        })?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| GattError::new(GattErrorCode::AdapterMissing, "no bluetooth adapter"))?;
        Ok(Self {
            adapter,
            scan_lock: Arc::new(Mutex::new(())),
            scan_needs_stop: Arc::new(AtomicBool::new(false)),
            scan_abort,
            scan_abort_pending,
            open: Mutex::new(HashMap::new()),
            last_seen_rssi: std::sync::Mutex::new(ScannedRssiCache::default()),
        })
    }

    fn matches_profile(profile: GattProfile, services: &[String]) -> bool {
        Self::service_uuid(profile).is_none_or(|required| {
            services
                .iter()
                .any(|service| service.parse::<Uuid>() == Ok(required))
        })
    }

    fn service_uuid(profile: GattProfile) -> Option<Uuid> {
        match profile {
            GattProfile::Meshtastic => Some(profile::meshtastic::service()),
            GattProfile::Rnode => Some(profile::nus::service()),
            // MeshCore companions can advertise their name without the NUS service UUID.
            // Use the same unfiltered discovery as connect-by-id; validate NUS after connecting.
            GattProfile::Meshcore | GattProfile::Peer => None,
        }
    }

    fn peripheral_id_str(peripheral: &Peripheral) -> String {
        // Prefer Display (bare UUID / MAC) over Debug (`PeripheralId(...)`) so hex keys match
        // stored Noble / CoreBluetooth ids without wrapper noise.
        let display = format!("{}", peripheral.id());
        if !ble_id_match_key(&display).is_empty() {
            return display;
        }
        format!("{:?}", peripheral.id())
    }

    async fn find_peripheral(&self, address: &str) -> Result<Peripheral, GattError> {
        let key = normalize_address(address)?;
        let peris =
            self.adapter.peripherals().await.map_err(|e| {
                GattError::new(GattErrorCode::Internal, format!("peripherals: {e}"))
            })?;
        for p in peris {
            let props = p.properties().await.ok().flatten();
            let id_str = Self::peripheral_id_str(&p);
            let addr = props
                .as_ref()
                .map(|x| x.address.to_string())
                .unwrap_or_default();
            if ble_ids_match(&key, &id_str) || (!addr.is_empty() && ble_ids_match(&key, &addr)) {
                return Ok(p);
            }
        }
        Err(GattError::new(
            GattErrorCode::ConnectTimeout,
            format!("peripheral {key} not found — scan first"),
        ))
    }

    /// Unfiltered scan so connect-by-id works when the radio does not advertise its GATT
    /// service UUID (common for MeshCore / some RNodes — filtered UI scans still use NUS).
    async fn scan_unfiltered(&self, timeout_secs: u64) -> Result<Vec<ScannedDevice>, GattError> {
        self.scan_devices(ScanFilter::default(), timeout_secs).await
    }

    async fn scan_devices(
        &self,
        filter: ScanFilter,
        timeout_secs: u64,
    ) -> Result<Vec<ScannedDevice>, GattError> {
        let stop_adapter = self.adapter.clone();
        let needs_stop = Arc::clone(&self.scan_needs_stop);
        let scanned = serialized_scan_abortable(
            &self.scan_lock,
            Some(&self.scan_abort),
            Some(&self.scan_abort_pending),
            async {
                if self.scan_needs_stop.load(Ordering::Relaxed) {
                    tokio::time::timeout(Duration::from_secs(3), self.adapter.stop_scan())
                        .await
                        .map_err(|_| {
                            GattError::new(
                                GattErrorCode::ScanBusy,
                                "previous scan cleanup timed out",
                            )
                        })?
                        .map_err(|e| {
                            GattError::new(
                                GattErrorCode::ScanBusy,
                                format!("previous scan cleanup failed: {e}"),
                            )
                        })?;
                    self.scan_needs_stop.store(false, Ordering::Relaxed);
                }
                self.scan_needs_stop.store(true, Ordering::Relaxed);
                self.adapter.start_scan(filter).await.map_err(|e| {
                    GattError::new(GattErrorCode::Internal, format!("start_scan: {e}"))
                })?;
                let sleep = tokio::time::sleep(Duration::from_secs(timeout_secs.max(1)));
                tokio::pin!(sleep);
                let abort = self.scan_abort.notified();
                tokio::pin!(abort);
                // Register before consuming pending so Cancel mid-setup is not lost.
                let wait = if self.scan_abort_pending.swap(false, Ordering::SeqCst) {
                    tracing::info!(target: "gatt", "gatt scan aborted before sleep");
                    ScanWait::Aborted
                } else {
                    tokio::select! {
                        () = &mut sleep => ScanWait::Finished,
                        () = &mut abort => {
                            self.scan_abort_pending.store(false, Ordering::SeqCst);
                            tracing::info!(target: "gatt", "gatt scan aborted by client");
                            ScanWait::Aborted
                        }
                    }
                };
                Ok(wait)
            },
            async move {
                match tokio::time::timeout(Duration::from_secs(3), stop_adapter.stop_scan()).await {
                    Ok(Ok(())) => {
                        needs_stop.store(false, Ordering::Relaxed);
                    }
                    Ok(Err(e)) => tracing::warn!("gatt: stop_scan failed: {e}"),
                    Err(_) => tracing::warn!("gatt: stop_scan timed out"),
                }
            },
        )
        .await?;
        if !scan_wait_reads_peripherals(scanned) {
            self.scan_abort_pending.store(false, Ordering::SeqCst);
            return Ok(Vec::new());
        }
        let peris =
            self.adapter.peripherals().await.map_err(|e| {
                GattError::new(GattErrorCode::Internal, format!("peripherals: {e}"))
            })?;
        let mut out = Vec::new();
        for p in peris {
            let Some(props) = p.properties().await.ok().flatten() else {
                continue;
            };
            out.push(ScannedDevice {
                address: connect_address_for(&p, &props),
                name: props.local_name,
                rssi: props.rssi,
                service_uuids: props
                    .services
                    .iter()
                    .map(std::string::ToString::to_string)
                    .collect(),
            });
        }
        self.remember_scanned_rssi(&out);
        Ok(out)
    }

    async fn find_peripheral_scanning(
        &self,
        profile: GattProfile,
        address: &str,
    ) -> Result<Peripheral, GattError> {
        if let Ok(p) = self.find_peripheral(address).await {
            return Ok(p);
        }
        tracing::info!(
            target: "gatt",
            address,
            profile = %profile,
            "peripheral not cached — unfiltered scan before connect"
        );
        // OS-specific: the WinRT link-status lookup can block for seconds, so it runs in
        // parallel with the scan instead of delaying the address fallback after it.
        #[cfg(target_os = "windows")]
        let os_link_probe = should_probe_os_link(true, address).then(|| {
            let addr = address.to_owned();
            AbortOnDrop(tokio::spawn(async move {
                super::windows_pairing::os_connected(&addr).await
            }))
        });
        // Ignore empty Ok; surface hard scan failures so callers do not spin on stale "scan first".
        let scanned = self.scan_unfiltered(8).await?;
        self.remember_scanned_rssi(&scanned);
        match self.find_peripheral(address).await {
            #[cfg(target_os = "windows")]
            Err(scan_miss) if os_link_probe.is_some() => {
                self.address_fallback(address, scan_miss, os_link_probe)
                    .await
            }
            result => result,
        }
    }

    /// OS-specific: an OS-connected radio stops advertising (MeshCore companions do while
    /// any central holds the link), so the scan misses it. WinRT can still open it by
    /// address, as Chrome Web Bluetooth does.
    #[cfg(target_os = "windows")]
    async fn address_fallback(
        &self,
        address: &str,
        scan_miss: GattError,
        os_link_probe: Option<AbortOnDrop<Option<bool>>>,
    ) -> Result<Peripheral, GattError> {
        use btleplug::api::BDAddr;

        let os_connected = match os_link_probe {
            Some(mut probe) => {
                match tokio::time::timeout(OS_LINK_PROBE_GRACE, &mut probe.0).await {
                    Ok(Ok(connected)) => connected,
                    _ => None,
                }
            }
            None => None,
        };
        if !should_try_address_fallback(true, address, os_connected) {
            tracing::info!(
                target: "gatt",
                address,
                ?os_connected,
                "peripheral not advertising and not OS-connected — skipping address fallback (windows)"
            );
            return Err(scan_miss);
        }
        let Some(bdaddr) = super::windows_pairing::ble_address_u64(address)
            .and_then(|raw| BDAddr::try_from(raw).ok())
        else {
            return Err(scan_miss);
        };
        tracing::info!(
            target: "gatt",
            address,
            ?os_connected,
            "peripheral not advertising — connecting by address (windows)"
        );
        match self.adapter.add_peripheral(&bdaddr.into()).await {
            Ok(p) => Ok(p),
            Err(e) => {
                tracing::warn!(target: "gatt", address, "windows add_peripheral failed: {e}");
                Err(scan_miss)
            }
        }
    }

    fn remember_scanned_rssi(&self, devices: &[ScannedDevice]) {
        self.last_seen_rssi
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remember_latest(devices);
    }

    fn cached_rssi_for(&self, address: &str) -> Option<i16> {
        self.last_seen_rssi
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(address)
    }
}

impl BleBackend for BtleplugBackend {
    async fn adapter_available(&self) -> Result<(), GattError> {
        match self.adapter.adapter_state().await {
            Ok(CentralState::PoweredOn) => Ok(()),
            Ok(_) => Err(GattError::new(
                GattErrorCode::AdapterMissing,
                "Bluetooth adapter is powered off",
            )),
            Err(e) => Err(GattError::new(
                GattErrorCode::AdapterMissing,
                format!("adapter state: {e}"),
            )),
        }
    }

    async fn scan(
        &self,
        profile: GattProfile,
        timeout_secs: u64,
    ) -> Result<Vec<ScannedDevice>, GattError> {
        let filter = match Self::service_uuid(profile) {
            Some(u) => ScanFilter { services: vec![u] },
            None => ScanFilter::default(),
        };
        let mut devices = self.scan_devices(filter, timeout_secs).await?;
        // btleplug retains peripherals from earlier unfiltered scans (notably on Windows).
        devices.retain(|device| Self::matches_profile(profile, &device.service_uuids));
        Ok(devices)
    }

    async fn connect(
        &self,
        profile: GattProfile,
        address: &str,
    ) -> Result<
        (
            BackendConnId,
            mpsc::UnboundedReceiver<BackendEvent>,
            Option<u16>,
        ),
        GattError,
    > {
        let key = normalize_address(address)?;
        let started = tokio::time::Instant::now();
        let deadline = started + CONNECT_DEADLINE;
        let stage = |name: &'static str| {
            let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            tracing::info!(target: "gatt", stage = name, elapsed_ms, profile = %profile, "gatt connect stage");
        };
        stage("lookup");
        let peripheral =
            tokio::time::timeout_at(deadline, self.find_peripheral_scanning(profile, &key))
                .await
                .map_err(|_| {
                    GattError::new(GattErrorCode::ConnectTimeout, "peripheral lookup timed out")
                })??;
        let peripheral_id = Self::peripheral_id_str(&peripheral);
        stage("found");
        let mut central_events = tokio::time::timeout_at(deadline, self.adapter.events())
            .await
            .map_err(|_| GattError::new(GattErrorCode::ConnectTimeout, "adapter events timed out"))?
            .map_err(|e| GattError::new(GattErrorCode::Internal, format!("adapter events: {e}")))?;
        // Windows rediscover disconnects intentionally while setup races wait_for_disconnect.
        let ignore_recovery_disconnect = AtomicBool::new(false);

        let setup = async {
            let (write_uuid, notify_uuid, from_radio_uuid) = profile_pipe_uuids(profile)?;

            stage("connect");
            tokio::time::timeout(
                clamp_timeout(remaining_until(deadline), connect_timeout()),
                peripheral.connect(),
            )
            .await
            .map_err(|_| GattError::new(GattErrorCode::ConnectTimeout, "connect timed out"))?
            .map_err(|e| classify_setup_error(e.to_string(), GattErrorCode::ConnectTimeout))?;

            // OS-specific: open MaintainConnection before discover so WinRT discovery
            // does not race an idle link (btleplug#325 / mesh-client#1528 / #1571).
            #[cfg(target_os = "windows")]
            let mut keep_alive = open_windows_keep_alive(&peripheral, profile).await;
            #[cfg(not(target_os = "windows"))]
            let keep_alive: Option<()> = None;

            let resolve_chars = |peripheral: &Peripheral| -> Result<
                (
                    Characteristic,
                    WriteType,
                    Characteristic,
                    Option<Characteristic>,
                ),
                GattError,
            > {
                let chars = peripheral.characteristics();
                let find_char = |uuid, label| {
                    chars
                        .iter()
                        .find(|c| c.uuid == uuid)
                        .cloned()
                        .ok_or_else(|| {
                            GattError::new(
                                GattErrorCode::GattDiscoverFailed,
                                format!("{label} characteristic missing"),
                            )
                        })
                };
                let write_char = find_char(write_uuid, "write")?;
                let write_type = characteristic_write_type(write_char.properties)?;
                let notify_char = find_char(notify_uuid, "notify")?;
                let from_radio_char = from_radio_uuid
                    .map(|uuid| find_char(uuid, "fromRadio"))
                    .transpose()?;
                Ok((write_char, write_type, notify_char, from_radio_char))
            };

            let discover_once = |discovery_budget: Duration| {
                let peripheral = &peripheral;
                async move {
                    stage("discover_services");
                    tokio::time::timeout(discovery_budget, peripheral.discover_services())
                        .await
                        .map_err(|_| {
                            GattError::new(
                                GattErrorCode::GattDiscoverFailed,
                                "service discovery timed out",
                            )
                        })?
                        .map_err(|e| {
                            classify_setup_error(e.to_string(), GattErrorCode::GattDiscoverFailed)
                        })?;
                    let resolved = resolve_chars(peripheral)?;
                    stage("characteristics");
                    Ok(resolved)
                }
            };

            // #1571: warm WinRT cache before the first btleplug discover_services. On some
            // adapters (e.g. Killer AX1675 + MeshCore T1000E) Uncached char discovery times
            // out and the Cached fallback hangs for minutes, so post-failure recovery never
            // runs. UUID probe is spawn_blocking-bounded; on Found, reconnect so btleplug
            // clears empty ble_services entries before discover.
            // WinRT GetGattServicesForUuid during the probe can emit a transient
            // DeviceDisconnected on some adapters/radios (MeshCom NUS / dual-central). Hold the
            // recovery latch for the probe itself — Found still uses windows_recovery_reconnect
            // which re-arms the latch for its intentional drop.
            #[cfg(target_os = "windows")]
            if wants_windows_keep_alive(profile)
                && remaining_until(deadline)
                    >= super::windows_gatt_uuid_probe::UUID_PROBE_TIMEOUT
                        + WINDOWS_RECOVERY_CONNECT_TIMEOUT
                        + WINDOWS_REDISCOVER_SETTLE
                        + WINDOWS_RECOVERY_DISCOVERY_TIMEOUT
            {
                stage("uuid_probe_pre");
                if let Some(addr) = windows_peripheral_address_u64(&peripheral).await {
                    match super::windows_gatt_uuid_probe::UuidProbeRequest::for_profile(
                        addr, profile,
                    ) {
                        Ok(req) => {
                            ignore_recovery_disconnect.store(true, Ordering::SeqCst);
                            let probe_outcome =
                                super::windows_gatt_uuid_probe::probe_profile_characteristics(req)
                                    .await;
                            match probe_outcome {
                                super::windows_gatt_uuid_probe::UuidProbeOutcome::Found => {
                                    tracing::info!(
                                        target: "gatt",
                                        profile = %profile,
                                        "gatt: windows pre-discover UUID probe found characteristics — reconnecting to refresh btleplug cache"
                                    );
                                    keep_alive = None;
                                    // windows_recovery_reconnect clears the latch when done.
                                    keep_alive = windows_recovery_reconnect(
                                        &peripheral,
                                        profile,
                                        deadline,
                                        &ignore_recovery_disconnect,
                                    )
                                    .await?;
                                }
                                outcome => {
                                    ignore_recovery_disconnect.store(false, Ordering::SeqCst);
                                    tracing::info!(
                                        target: "gatt",
                                        ?outcome,
                                        profile = %profile,
                                        "gatt: windows pre-discover UUID probe did not warm cache — continuing to discover"
                                    );
                                }
                            }
                        }
                        Err(e) => {
                            tracing::debug!(target: "gatt", "gatt: skip pre-discover UUID probe: {e}");
                        }
                    }
                }
            }

            #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
            let mut chars_result = discover_once(clamp_timeout(
                remaining_until(deadline),
                first_discovery_timeout(),
            ))
            .await;

            #[cfg(target_os = "windows")]
            if let Err(ref first_err) = chars_result
                && is_windows_discovery_recoverable(first_err)
                && remaining_until(deadline) >= WINDOWS_RECOVERY_MIN_REMAINING
            {
                tracing::warn!(
                    target: "gatt",
                    error = %first_err,
                    profile = %profile,
                    "gatt: windows discovery failed — disconnect/reconnect/rediscover once"
                );
                stage("rediscover");
                keep_alive = None;
                keep_alive = windows_recovery_reconnect(
                    &peripheral,
                    profile,
                    deadline,
                    &ignore_recovery_disconnect,
                )
                .await?;
                chars_result = discover_once(clamp_timeout(
                    remaining_until(deadline),
                    WINDOWS_RECOVERY_DISCOVERY_TIMEOUT,
                ))
                .await;

                if let Err(ref after_rediscover) = chars_result
                    && is_missing_characteristic_error(after_rediscover)
                    && remaining_until(deadline)
                        >= super::windows_gatt_uuid_probe::UUID_PROBE_TIMEOUT
                            + WINDOWS_RECOVERY_CONNECT_TIMEOUT
                            + WINDOWS_REDISCOVER_SETTLE
                            + WINDOWS_RECOVERY_DISCOVERY_TIMEOUT
                {
                    stage("uuid_probe");
                    if let Some(addr) = windows_peripheral_address_u64(&peripheral).await {
                        match super::windows_gatt_uuid_probe::UuidProbeRequest::for_profile(
                            addr, profile,
                        ) {
                            Ok(req) => {
                                ignore_recovery_disconnect.store(true, Ordering::SeqCst);
                                let probe_outcome =
                                    super::windows_gatt_uuid_probe::probe_profile_characteristics(
                                        req,
                                    )
                                    .await;
                                match probe_outcome {
                                    super::windows_gatt_uuid_probe::UuidProbeOutcome::Found => {
                                        tracing::info!(
                                            target: "gatt",
                                            profile = %profile,
                                            "gatt: windows UUID probe found characteristics — reconnecting to refresh btleplug cache"
                                        );
                                        // btleplug skips service UUIDs already in ble_services
                                        // (including empty char sets). disconnect/connect clears
                                        // that map so the warmed WinRT cache is fetched again.
                                        keep_alive = None;
                                        keep_alive = windows_recovery_reconnect(
                                            &peripheral,
                                            profile,
                                            deadline,
                                            &ignore_recovery_disconnect,
                                        )
                                        .await?;
                                        chars_result = discover_once(clamp_timeout(
                                            remaining_until(deadline),
                                            WINDOWS_RECOVERY_DISCOVERY_TIMEOUT,
                                        ))
                                        .await;
                                    }
                                    outcome => {
                                        ignore_recovery_disconnect.store(false, Ordering::SeqCst);
                                        tracing::warn!(
                                            target: "gatt",
                                            ?outcome,
                                            profile = %profile,
                                            "gatt: windows UUID probe did not warm cache"
                                        );
                                    }
                                }
                            }
                            Err(e) => {
                                tracing::debug!(target: "gatt", "gatt: skip UUID probe: {e}");
                            }
                        }
                    }
                }
            }

            let (write_char, write_type, notify_char, from_radio_char) = chars_result?;

            // Subscribe the receiver before CCCD so early notifications stay queued.
            let notifications = peripheral.notifications().await.map_err(|e| {
                GattError::new(GattErrorCode::Internal, format!("notifications: {e}"))
            })?;
            stage("subscribe");
            tokio::time::timeout(
                clamp_timeout(remaining_until(deadline), discovery_timeout()),
                peripheral.subscribe(&notify_char),
            )
            .await
            .map_err(|_| GattError::new(GattErrorCode::GattDiscoverFailed, "subscribe timed out"))?
            .map_err(|e| {
                classify_setup_error(format!("subscribe: {e}"), GattErrorCode::GattDiscoverFailed)
            })?;
            let seed_rssi = peripheral
                .properties()
                .await
                .ok()
                .flatten()
                .and_then(|p| p.rssi)
                .or_else(|| self.cached_rssi_for(&key));
            Ok((
                write_char,
                write_type,
                notify_uuid,
                from_radio_char,
                notifications,
                seed_rssi,
                keep_alive,
            ))
        };
        let setup_until_disconnect = async {
            tokio::select! {
                result = tokio::time::timeout_at(deadline, setup) => {
                    result.unwrap_or_else(|_| Err(GattError::new(GattErrorCode::ConnectTimeout, "GATT setup timed out")))
                },
                reason = wait_for_disconnect(
                    &mut central_events,
                    &peripheral_id,
                    Some(&ignore_recovery_disconnect),
                ) => {
                    Err(GattError::new(GattErrorCode::GattDiscoverFailed, reason))
                }
            }
        };
        let (
            write_char,
            write_type,
            notify_uuid,
            from_radio_char,
            mut notifications,
            seed_rssi,
            keep_alive,
        ) = setup_with_cleanup(setup_until_disconnect, peripheral.disconnect())
            .await
            .inspect_err(|e| {
                let elapsed_ms =
                    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                tracing::warn!(target: "gatt", elapsed_ms, profile = %profile, "gatt connect failed: {e}");
            })?;
        stage("ready");

        let (tx, rx) = mpsc::unbounded_channel();
        if let Some(rssi) = seed_rssi {
            let _ = tx.send(BackendEvent::Rssi(rssi));
        }
        let read_request = Arc::new(Notify::new());
        if from_radio_char.is_some() {
            read_request.notify_one();
        }
        let reads_for_events = Arc::clone(&read_request);
        let peripheral_for_events = peripheral.clone();
        let event_task = tokio::spawn(async move {
            let forward_notifications = async {
                while let Some(notification) = notifications.next().await {
                    if notification.uuid != notify_uuid {
                        continue;
                    }
                    if from_radio_char.is_some() {
                        reads_for_events.notify_one();
                    } else if tx.send(BackendEvent::Bytes(notification.value)).is_err() {
                        break;
                    }
                }
            };
            let drain_reads = async {
                let Some(ref from_radio) = from_radio_char else {
                    return std::future::pending::<()>().await;
                };
                run_meshtastic_read_pump(
                    || peripheral_for_events.read(from_radio),
                    &reads_for_events,
                    &tx,
                )
                .await;
            };
            let poll_rssi = async {
                let mut last = seed_rssi;
                loop {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    if let Some(rssi) = peripheral_for_events
                        .properties()
                        .await
                        .ok()
                        .flatten()
                        .and_then(|p| p.rssi)
                    {
                        last = Some(rssi);
                    }
                    if let Some(rssi) = last
                        && tx.send(BackendEvent::Rssi(rssi)).is_err()
                    {
                        break;
                    }
                }
            };
            // Notifications survive disconnects in btleplug. Central events must also
            // interrupt a pending FromRadio read, while Notify coalesces queue drains.
            let reason = tokio::select! {
                reason = wait_for_disconnect(&mut central_events, &peripheral_id, None) => reason,
                () = forward_notifications => "notifications_ended",
                () = drain_reads => "read_pump_stalled",
                () = poll_rssi => "rssi_poll_ended",
                () = tx.closed() => return,
            };
            let _ = tx.send(BackendEvent::Disconnected {
                reason: reason.into(),
            });
        });

        let conn = BackendConnId(Uuid::new_v4().to_string());
        #[cfg(not(target_os = "windows"))]
        let _ = keep_alive;
        self.open.lock().await.insert(
            conn.0.clone(),
            OpenConn {
                peripheral,
                write_char,
                last_rssi: seed_rssi,
                write_type,
                write_lock: Arc::new(Mutex::new(())),
                read_request,
                meshtastic: profile == GattProfile::Meshtastic,
                event_task,
                #[cfg(target_os = "windows")]
                _keep_alive: keep_alive,
            },
        );
        Ok((conn, rx, None))
    }

    async fn write(&self, conn: &BackendConnId, payload: &[u8]) -> Result<(), GattError> {
        let (peripheral, write_char, write_type, write_lock, read_request, meshtastic) = {
            let open = self.open.lock().await;
            let session = open
                .get(&conn.0)
                .ok_or_else(|| GattError::new(GattErrorCode::SessionNotFound, "not connected"))?;
            (
                session.peripheral.clone(),
                session.write_char.clone(),
                session.write_type,
                Arc::clone(&session.write_lock),
                Arc::clone(&session.read_request),
                session.meshtastic,
            )
        };
        let _write = write_lock.lock().await;
        peripheral
            .write(&write_char, payload, write_type)
            .await
            .map_err(|err| {
                GattError::new(GattErrorCode::WriteFailed, format!("write failed: {err}"))
            })?;
        if meshtastic {
            read_request.notify_one();
        }
        Ok(())
    }

    async fn disconnect(&self, conn: &BackendConnId) -> Result<(), GattError> {
        let peripheral = {
            let open = self.open.lock().await;
            let Some(session) = open.get(&conn.0) else {
                return Ok(());
            };
            session.event_task.abort();
            session.peripheral.clone()
        };
        // Do not `?` out of timeout — always free the backend slot below.
        let result = match tokio::time::timeout(Duration::from_secs(5), async {
            if !peripheral.is_connected().await? {
                return Ok(());
            }
            peripheral.disconnect().await
        })
        .await
        {
            Ok(inner) => inner.map_err(|e: btleplug::Error| {
                GattError::new(GattErrorCode::Internal, format!("disconnect: {e}"))
            }),
            Err(_) => Err(GattError::new(
                GattErrorCode::Internal,
                "disconnect timed out",
            )),
        };
        // Always drop the backend slot so a failed/timed-out teardown cannot
        // block same-profile reconnect after peripheral power loss.
        self.open.lock().await.remove(&conn.0);
        result
    }

    async fn rssi(&self, conn: &BackendConnId) -> Result<i16, GattError> {
        let (peripheral, last_rssi) = {
            let open = self.open.lock().await;
            let session = open
                .get(&conn.0)
                .ok_or_else(|| GattError::new(GattErrorCode::SessionNotFound, "not connected"))?;
            (session.peripheral.clone(), session.last_rssi)
        };
        if let Some(rssi) = peripheral
            .properties()
            .await
            .ok()
            .flatten()
            .and_then(|p| p.rssi)
        {
            let mut open = self.open.lock().await;
            if let Some(session) = open.get_mut(&conn.0) {
                session.last_rssi = Some(rssi);
            }
            return Ok(rssi);
        }
        last_rssi.ok_or_else(|| GattError::new(GattErrorCode::Internal, "rssi unavailable"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aborted_scan_wait_skips_cached_peripherals() {
        assert!(!scan_wait_reads_peripherals(None));
        assert!(!scan_wait_reads_peripherals(Some(ScanWait::Aborted)));
        assert!(scan_wait_reads_peripherals(Some(ScanWait::Finished)));
    }

    #[test]
    fn scanned_rssi_cache_is_bounded_and_evicts_rotating_addresses() {
        let mut cache = ScannedRssiCache::default();
        let devices: Vec<_> = (0..300)
            .map(|i| ScannedDevice {
                address: format!("AA:BB:CC:DD:{:02X}:{:02X}", (i >> 8) & 0xff, i & 0xff),
                name: None,
                rssi: Some(-40 - (i % 40) as i16),
                service_uuids: Vec::new(),
            })
            .collect();
        cache.remember_latest(&devices);
        assert!(cache.len() <= MAX_SCANNED_RSSI_KEYS);
        assert_eq!(cache.get(&devices[0].address), Some(-40));
        assert_eq!(cache.get("aabbccdd0000"), Some(-40));
        assert_eq!(cache.get(&devices[299].address), None);
    }

    #[test]
    fn scanned_rssi_cache_keeps_only_the_latest_scan() {
        let mut cache = ScannedRssiCache::default();
        cache.remember_latest(&[ScannedDevice {
            address: "AA:BB:CC:DD:EE:01".into(),
            name: None,
            rssi: Some(-50),
            service_uuids: Vec::new(),
        }]);
        cache.remember_latest(&[ScannedDevice {
            address: "AA:BB:CC:DD:EE:02".into(),
            name: None,
            rssi: Some(-60),
            service_uuids: Vec::new(),
        }]);
        assert_eq!(cache.get("AA:BB:CC:DD:EE:01"), None);
        assert_eq!(cache.get("AA:BB:CC:DD:EE:02"), Some(-60));
    }

    #[test]
    fn meshcore_picker_does_not_require_advertised_nus() {
        assert_eq!(BtleplugBackend::service_uuid(GattProfile::Meshcore), None);
        assert_eq!(
            BtleplugBackend::service_uuid(GattProfile::Meshtastic),
            Some(profile::meshtastic::service())
        );
        assert_eq!(
            BtleplugBackend::service_uuid(GattProfile::Rnode),
            Some(profile::nus::service())
        );
    }

    #[test]
    fn filtered_profiles_exclude_devices_cached_by_meshcore_scan() {
        let cached = vec![
            vec![profile::nus::service().to_string()],
            vec![],
            vec![profile::meshtastic::service().to_string()],
        ];
        let meshcore: Vec<_> = cached
            .into_iter()
            .filter(|services| BtleplugBackend::matches_profile(GattProfile::Meshcore, services))
            .collect();
        assert_eq!(meshcore.len(), 3);
        for (mode, expected) in [
            (GattProfile::Meshtastic, profile::meshtastic::service()),
            (GattProfile::Rnode, profile::nus::service()),
        ] {
            let filtered: Vec<_> = meshcore
                .iter()
                .filter(|services| BtleplugBackend::matches_profile(mode, services))
                .collect();
            assert_eq!(filtered, vec![&vec![expected.to_string()]]);
        }
    }

    #[test]
    fn os_link_probe_only_for_windows_macs() {
        assert!(should_probe_os_link(true, "ef4f4f1c2373"));
        assert!(should_probe_os_link(true, "EF:4F:4F:1C:23:73"));
        assert!(!should_probe_os_link(false, "ef4f4f1c2373"));
        assert!(
            !should_probe_os_link(true, "6e400001b5a3f393e0a9e50e24dcca9e"),
            "CoreBluetooth UUIDs are not MACs"
        );
        assert!(!should_probe_os_link(true, "000000000000"));
    }

    #[test]
    fn address_fallback_requires_an_os_connected_radio() {
        assert!(should_try_address_fallback(
            true,
            "EF:4F:4F:1C:23:73",
            Some(true)
        ));
        assert!(
            !should_try_address_fallback(true, "d7baee7fb118", Some(false)),
            "absent / unconnected radio keeps the fast scan-miss error"
        );
        assert!(
            !should_try_address_fallback(true, "d7baee7fb118", None),
            "unknown link state (probe timed out) does not fall back"
        );
        assert!(!should_try_address_fallback(
            false,
            "ef4f4f1c2373",
            Some(true)
        ));
        assert!(!should_try_address_fallback(
            true,
            "6e400001b5a3f393e0a9e50e24dcca9e",
            Some(true)
        ));
    }

    #[test]
    fn windows_keep_alive_covers_both_lora_pipes() {
        assert!(wants_windows_keep_alive(GattProfile::Meshtastic));
        assert!(wants_windows_keep_alive(GattProfile::Meshcore));
        assert!(!wants_windows_keep_alive(GattProfile::Rnode));
        assert!(!wants_windows_keep_alive(GattProfile::Peer));
    }

    #[test]
    fn missing_characteristic_errors_are_detectable() {
        assert!(is_missing_characteristic_error(&GattError::new(
            GattErrorCode::GattDiscoverFailed,
            "write characteristic missing",
        )));
        assert!(!is_missing_characteristic_error(&GattError::new(
            GattErrorCode::GattDiscoverFailed,
            "service discovery timed out",
        )));
    }

    #[test]
    fn windows_discovery_recoverable_codes() {
        let discover = GattError::new(
            GattErrorCode::GattDiscoverFailed,
            "write characteristic missing",
        );
        let timeout = GattError::new(GattErrorCode::ConnectTimeout, "connect timed out");
        let pairing = GattError::new(GattErrorCode::PairingRequired, "pair");
        if cfg!(target_os = "windows") {
            assert!(is_windows_discovery_recoverable(&discover));
            assert!(is_windows_discovery_recoverable(&timeout));
            assert!(!is_windows_discovery_recoverable(&pairing));
        } else {
            assert!(!is_windows_discovery_recoverable(&discover));
            assert!(!is_windows_discovery_recoverable(&timeout));
        }
    }

    #[test]
    fn profile_pipe_uuids_cover_lora_profiles() {
        let (w, n, fr) = profile_pipe_uuids(GattProfile::Meshcore).unwrap();
        assert_eq!(w, profile::nus::rx());
        assert_eq!(n, profile::nus::tx());
        assert!(fr.is_none());
        let (_, _, fr) = profile_pipe_uuids(GattProfile::Meshtastic).unwrap();
        assert!(fr.is_some());
        assert!(profile_pipe_uuids(GattProfile::Peer).is_err());
    }

    #[test]
    fn clamp_timeout_respects_remaining_budget() {
        assert_eq!(
            clamp_timeout(Duration::from_secs(3), Duration::from_secs(30)),
            Duration::from_secs(3)
        );
        assert_eq!(
            clamp_timeout(Duration::from_secs(60), Duration::from_secs(10)),
            Duration::from_secs(10)
        );
    }

    #[test]
    fn first_discovery_timeout_is_short_on_windows() {
        let first = first_discovery_timeout();
        if cfg!(target_os = "windows") {
            // Keep in sync with WINDOWS_RECOVERY_DISCOVERY_TIMEOUT (10s).
            assert_eq!(first, Duration::from_secs(10));
        } else {
            assert_eq!(first, discovery_timeout());
        }
    }

    #[test]
    fn classifies_auth_setup_errors_as_pairing_required() {
        for msg in [
            "subscribe: Error { code: HRESULT(0x80070005), message: \"Access is denied.\" }",
            "subscribe: Not authorized: AccessDenied",
            "discover: Insufficient Authentication",
            "Insufficient Encryption",
            "Device needs pairing",
        ] {
            let err = classify_setup_error(msg.to_string(), GattErrorCode::GattDiscoverFailed);
            assert_eq!(err.code, GattErrorCode::PairingRequired, "{msg}");
            assert_eq!(err.message, msg);
        }
    }

    #[test]
    fn keeps_fallback_for_non_auth_setup_errors() {
        let err = classify_setup_error(
            "subscribe: unreachable while discovering services".into(),
            GattErrorCode::GattDiscoverFailed,
        );
        assert_eq!(err.code, GattErrorCode::GattDiscoverFailed);
        let err = classify_setup_error("device not found".into(), GattErrorCode::ConnectTimeout);
        assert_eq!(err.code, GattErrorCode::ConnectTimeout);
    }

    #[tokio::test(start_paused = true)]
    async fn scans_wait_for_cleanup_after_completion_and_cancellation() {
        for cancel in [false, true] {
            let lock = Arc::new(Mutex::new(()));
            let started = Arc::new(Notify::new());
            let finish_scan = Arc::new(Notify::new());
            let cleanup_started = Arc::new(Notify::new());
            let finish_cleanup = Arc::new(Notify::new());
            let first = tokio::spawn({
                let lock = Arc::clone(&lock);
                let started = Arc::clone(&started);
                let finish_scan = Arc::clone(&finish_scan);
                let cleanup_started = Arc::clone(&cleanup_started);
                let finish_cleanup = Arc::clone(&finish_cleanup);
                async move {
                    serialized_scan(
                        &lock,
                        async {
                            started.notify_one();
                            finish_scan.notified().await;
                            Ok(())
                        },
                        async move {
                            cleanup_started.notify_one();
                            finish_cleanup.notified().await;
                        },
                    )
                    .await
                }
            });
            started.notified().await;
            let second_started = Arc::new(Notify::new());
            let second = tokio::spawn({
                let second_started = Arc::clone(&second_started);
                async move {
                    serialized_scan(
                        &lock,
                        async {
                            second_started.notify_one();
                            Ok(())
                        },
                        async {},
                    )
                    .await
                }
            });
            assert!(
                tokio::time::timeout(Duration::from_millis(1), second_started.notified())
                    .await
                    .is_err()
            );
            if cancel {
                first.abort();
            } else {
                finish_scan.notify_one();
            }
            cleanup_started.notified().await;
            assert!(
                tokio::time::timeout(Duration::from_millis(1), second_started.notified())
                    .await
                    .is_err()
            );
            finish_cleanup.notify_one();
            second.await.unwrap().unwrap();
            let first_result = first.await;
            if cancel {
                assert!(first_result.unwrap_err().is_cancelled());
            } else {
                first_result.unwrap().unwrap();
            }
        }
    }

    #[test]
    fn write_requests_prefer_the_advertised_response_mode() {
        assert_eq!(
            characteristic_write_type(CharPropFlags::WRITE).unwrap(),
            WriteType::WithResponse
        );
        assert_eq!(
            characteristic_write_type(CharPropFlags::WRITE | CharPropFlags::WRITE_WITHOUT_RESPONSE)
                .unwrap(),
            WriteType::WithResponse
        );
        assert_eq!(
            characteristic_write_type(CharPropFlags::WRITE_WITHOUT_RESPONSE).unwrap(),
            WriteType::WithoutResponse
        );
        assert!(characteristic_write_type(CharPropFlags::READ).is_err());
    }

    #[tokio::test]
    async fn setup_failure_disconnects_and_preserves_the_original_error() {
        let disconnected = AtomicBool::new(false);
        let result: Result<(), GattError> = setup_with_cleanup(
            async {
                Err(GattError::new(
                    GattErrorCode::GattDiscoverFailed,
                    "subscribe failed",
                ))
            },
            async {
                disconnected.store(true, Ordering::SeqCst);
                Err(btleplug::Error::NotConnected)
            },
        )
        .await;
        assert!(disconnected.load(Ordering::SeqCst));
        assert_eq!(result.unwrap_err().message, "subscribe failed");
    }

    #[tokio::test]
    async fn successful_setup_keeps_the_peripheral_connected() {
        let disconnected = AtomicBool::new(false);
        setup_with_cleanup(async { Ok(()) }, async {
            disconnected.store(true, Ordering::SeqCst);
            Ok(())
        })
        .await
        .unwrap();
        assert!(!disconnected.load(Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn setup_error_cleanup_has_a_deadline() {
        let result: Result<(), GattError> = setup_with_cleanup(
            async {
                Err(GattError::new(
                    GattErrorCode::ConnectTimeout,
                    "connect failed",
                ))
            },
            std::future::pending(),
        )
        .await;
        assert_eq!(result.unwrap_err().code, GattErrorCode::ConnectTimeout);
    }

    type ReadResult = Result<Vec<u8>, String>;

    /// Scripted FromRadio reads; `None` hangs forever (a wedged WinRT read).
    fn scripted_reads(
        script: Vec<Option<ReadResult>>,
    ) -> (
        Arc<std::sync::atomic::AtomicUsize>,
        impl FnMut() -> Pin<Box<dyn Future<Output = ReadResult> + Send>>,
    ) {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let script = Arc::new(script);
        let counter = Arc::clone(&calls);
        let read = move || {
            let i = counter.fetch_add(1, Ordering::SeqCst);
            let step = script.get(i).cloned().unwrap_or(Some(Ok(Vec::new())));
            let fut: Pin<Box<dyn Future<Output = ReadResult> + Send>> = match step {
                Some(result) => Box::pin(async move { result }),
                None => Box::pin(std::future::pending()),
            };
            fut
        };
        (calls, read)
    }

    fn drained_bytes(rx: &mut mpsc::UnboundedReceiver<BackendEvent>) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if let BackendEvent::Bytes(b) = ev {
                out.push(b);
            }
        }
        out
    }

    #[tokio::test(start_paused = true)]
    async fn drain_forwards_packets_until_the_empty_streak() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (calls, read) = scripted_reads(vec![
            Some(Ok(vec![1])),
            Some(Ok(Vec::new())),
            Some(Ok(vec![2])),
        ]);
        let outcome =
            drain_meshtastic_from_radio(read, FROM_RADIO_REQUESTED_EMPTY_STREAK, &tx).await;
        assert_eq!(
            outcome,
            DrainOutcome {
                packets: 2,
                end: DrainEnd::Empty
            }
        );
        assert_eq!(drained_bytes(&mut rx), vec![vec![1], vec![2]]);
        // 3 scripted reads + a full fresh empty streak after the second packet.
        assert_eq!(
            calls.load(Ordering::SeqCst),
            3 + usize::from(FROM_RADIO_REQUESTED_EMPTY_STREAK)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn poll_drain_stops_after_one_empty_read() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let (calls, read) = scripted_reads(vec![]);
        let outcome = drain_meshtastic_from_radio(read, FROM_RADIO_POLL_EMPTY_STREAK, &tx).await;
        assert_eq!(outcome.end, DrainEnd::Empty);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn drain_times_out_a_wedged_read() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (_, read) = scripted_reads(vec![Some(Ok(vec![7])), None]);
        let outcome =
            drain_meshtastic_from_radio(read, FROM_RADIO_REQUESTED_EMPTY_STREAK, &tx).await;
        assert_eq!(
            outcome,
            DrainOutcome {
                packets: 1,
                end: DrainEnd::Timeout
            }
        );
        assert!(!outcome.failed(), "data arrived, so the read path is alive");
        assert_eq!(drained_bytes(&mut rx), vec![vec![7]]);
    }

    #[tokio::test(start_paused = true)]
    async fn drain_reports_read_errors() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, read) = scripted_reads(vec![Some(Err("UWP read error".into()))]);
        let outcome =
            drain_meshtastic_from_radio(read, FROM_RADIO_REQUESTED_EMPTY_STREAK, &tx).await;
        assert_eq!(outcome.end, DrainEnd::ReadError("UWP read error".into()));
        assert!(outcome.failed());
    }

    #[test]
    fn read_pump_health_trips_after_consecutive_failures_and_resets_on_success() {
        let failed = DrainOutcome {
            packets: 0,
            end: DrainEnd::Timeout,
        };
        let empty = DrainOutcome {
            packets: 0,
            end: DrainEnd::Empty,
        };
        let mut health = ReadPumpHealth::default();
        for _ in 1..FROM_RADIO_MAX_FAILED_DRAINS {
            assert!(!health.record(&failed));
        }
        assert!(!health.record(&empty), "an empty mailbox is healthy");
        for _ in 1..FROM_RADIO_MAX_FAILED_DRAINS {
            assert!(!health.record(&failed));
        }
        assert!(health.record(&failed));
    }

    #[tokio::test(start_paused = true)]
    async fn read_pump_polls_without_notifications() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (calls, read) = scripted_reads(vec![Some(Ok(Vec::new())), Some(Ok(vec![9]))]);
        let request = Notify::new();
        let pump = run_meshtastic_read_pump(read, &request, &tx);
        tokio::pin!(pump);
        assert!(
            tokio::time::timeout(FROM_RADIO_POLL_INTERVAL * 3, &mut pump)
                .await
                .is_err(),
            "a healthy pump keeps running"
        );
        assert!(calls.load(Ordering::SeqCst) >= 2);
        assert_eq!(drained_bytes(&mut rx), vec![vec![9]]);
    }

    #[tokio::test(start_paused = true)]
    async fn read_pump_ends_when_reads_stay_wedged() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let (_, read) = scripted_reads(vec![None; usize::from(FROM_RADIO_MAX_FAILED_DRAINS)]);
        let request = Notify::new();
        request.notify_one();
        let budget = (FROM_RADIO_POLL_INTERVAL + FROM_RADIO_READ_TIMEOUT)
            * u32::from(FROM_RADIO_MAX_FAILED_DRAINS + 1);
        tokio::time::timeout(budget, run_meshtastic_read_pump(read, &request, &tx))
            .await
            .expect("stalled read pump must return so the session reports a disconnect");
    }

    #[tokio::test(start_paused = true)]
    async fn read_pump_ends_when_the_receiver_closes() {
        let (tx, rx) = mpsc::unbounded_channel();
        drop(rx);
        let (_, read) = scripted_reads(vec![Some(Ok(vec![1]))]);
        let request = Notify::new();
        request.notify_one();
        tokio::time::timeout(
            Duration::from_secs(1),
            run_meshtastic_read_pump(read, &request, &tx),
        )
        .await
        .expect("closed receiver ends the pump");
    }

    #[tokio::test]
    async fn adapter_power_off_reports_disconnect_without_ending_notifications() {
        let mut events = futures_util::stream::iter([
            CentralEvent::StateUpdate(CentralState::PoweredOn),
            CentralEvent::StateUpdate(CentralState::PoweredOff),
        ])
        .chain(futures_util::stream::pending());
        assert_eq!(
            wait_for_disconnect(&mut events, "device", None).await,
            "adapter_powered_off"
        );
    }

    // CoreBluetooth exposes UUID construction; BlueZ's PeripheralId constructor is private.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn physical_disconnect_ignores_other_peripherals() {
        let target = Uuid::new_v4();
        let mut events = futures_util::stream::iter([
            CentralEvent::DeviceDisconnected(Uuid::new_v4().into()),
            CentralEvent::DeviceDisconnected(target.into()),
        ])
        .chain(futures_util::stream::pending());
        assert_eq!(
            wait_for_disconnect(&mut events, &target.to_string(), None).await,
            "link_lost"
        );
    }

    // CoreBluetooth exposes UUID construction; BlueZ's PeripheralId constructor is private.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn recovery_disconnect_flag_swallows_disconnect_but_not_power_off() {
        let target = Uuid::new_v4();
        let ignore = AtomicBool::new(true);
        let mut events = futures_util::stream::iter([
            CentralEvent::DeviceDisconnected(target.into()),
            CentralEvent::StateUpdate(CentralState::PoweredOff),
        ])
        .chain(futures_util::stream::pending());
        assert_eq!(
            wait_for_disconnect(&mut events, &target.to_string(), Some(&ignore)).await,
            "adapter_powered_off"
        );
    }

    // CoreBluetooth exposes UUID construction; BlueZ's PeripheralId constructor is private.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn recovery_disconnect_flag_off_reports_link_lost() {
        let target = Uuid::new_v4();
        let ignore = AtomicBool::new(false);
        let mut events =
            futures_util::stream::iter([CentralEvent::DeviceDisconnected(target.into())])
                .chain(futures_util::stream::pending());
        assert_eq!(
            wait_for_disconnect(&mut events, &target.to_string(), Some(&ignore)).await,
            "link_lost"
        );
    }
}
