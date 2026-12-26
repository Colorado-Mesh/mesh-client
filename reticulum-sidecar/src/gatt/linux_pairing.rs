//! In-app BLE pairing for LoRa radios on Linux (BlueZ over D-Bus via `bluer`).
//!
//! Replaces the Electron-side `dbus-next` client: pairing, pair-state and unpair now share the
//! sidecar's `/api/v1/gatt/pair*` HTTP surface with Windows (`windows_pairing.rs`). The
//! sidecar talks to the system bus directly, so it works in Flatpak with
//! `--system-talk-name=org.bluez` and needs no `bluetoothctl`.
//!
//! Pairing registers a temporary `org.bluez.Agent1` whose capability is `KeyboardOnly` (only
//! `request_pin_code` and `request_passkey` are set; `bluer` derives the capability from which
//! callbacks exist). Numeric comparison / authorization / service callbacks are left unset, so
//! BlueZ rejects them instead of auto-accepting. Agent callbacks only answer for the device
//! being paired. The agent stays a per-connection agent (not BlueZ's default agent): `Device1.Pair`
//! sends its requests to the agent registered by the calling D-Bus connection. The PIN is never
//! logged.
//!
//! Only compiled with `gatt-ble` on Linux: the stub sidecar build has no `libdbus-1-dev`.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use bluer::agent::{
    Agent, ReqError, ReqResult, RequestPasskey, RequestPasskeyFn, RequestPinCode, RequestPinCodeFn,
};
use bluer::{
    Adapter, AdapterEvent, Address, Device, DiscoveryFilter, DiscoveryTransport, ErrorKind,
    InternalErrorKind, Session,
};
use futures_util::StreamExt;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, watch};

use super::error::{GattError, GattErrorCode};
use super::windows_pairing::{PairState, ble_address_u64, require_address, validate_pin};

/// Budget for `Device1.Pair` once the radio is known to BlueZ.
const PAIR_TIMEOUT: Duration = Duration::from_secs(45);
/// Interactive pairing waits for the user to type the PIN the radio is showing.
const INTERACTIVE_PAIR_TIMEOUT: Duration = Duration::from_secs(90);
/// How long one cold-pair discovery attempt waits for the radio to show up.
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(15);
/// A radio can resume advertising slowly after a disconnect; give it a second discovery window.
const DISCOVERY_ATTEMPTS: u32 = 2;
/// Settle time before reopening discovery.
const DISCOVERY_RETRY_DELAY: Duration = Duration::from_millis(500);
/// Quiet retry when BlueZ reports the peer unreachable (HCI Page Timeout) before the bond starts.
const PAIR_RETRY_DELAY: Duration = Duration::from_millis(1_500);
/// Minimum flow budget left after `PAIR_RETRY_DELAY` for a pair retry to be worthwhile.
const PAIR_RETRY_MIN_BUDGET: Duration = Duration::from_secs(5);
/// Whole pair flow (permit wait + adapter open + discovery + pair attempts). Kept below the
/// Electron proxy's pair HTTP budget (`GATT_HTTP_PAIR_TIMEOUT_MS` in `gatt-sidecar-proxy.ts`) so
/// the sidecar always answers before the proxy gives up.
const PAIR_FLOW_TIMEOUT: Duration = Duration::from_secs(60);
/// Interactive pairing includes PIN typing after discovery. Stays under
/// `GATT_HTTP_INTERACTIVE_PAIR_TIMEOUT_MS`.
const INTERACTIVE_PAIR_FLOW_TIMEOUT: Duration = Duration::from_secs(120);
/// Budget for quick calls (pair-state, unpair).
const STATE_TIMEOUT: Duration = Duration::from_secs(10);
const DISCOVERY_POLL: Duration = Duration::from_millis(250);

/// Largest MeshCore / Meshtastic PIN accepted as a numeric passkey (6 digits).
const MAX_PASSKEY: u32 = 999_999;

fn bluer_address(addr: u64) -> Address {
    let b = addr.to_be_bytes();
    Address::new([b[2], b[3], b[4], b[5], b[6], b[7]])
}

fn address_lock(addr: u64) -> Arc<Semaphore> {
    static LOCKS: LazyLock<std::sync::Mutex<HashMap<u64, Arc<Semaphore>>>> =
        LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));
    let mut locks = LOCKS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    Arc::clone(
        locks
            .entry(addr)
            .or_insert_with(|| Arc::new(Semaphore::new(1))),
    )
}

/// One pair / pair-state / unpair per address at a time.
async fn acquire(
    addr: u64,
    op: &'static str,
    budget: Duration,
) -> Result<OwnedSemaphorePermit, GattError> {
    tokio::time::timeout(budget, address_lock(addr).acquire_owned())
        .await
        .map_err(|_| {
            GattError::new(
                GattErrorCode::ConnectTimeout,
                format!("linux {op} timed out waiting for an earlier pairing call"),
            )
        })?
        .map_err(|e| GattError::new(GattErrorCode::Internal, format!("linux {op}: {e}")))
}

/// Run `fut` within `budget`. Dropping the future cancels in-flight BlueZ calls (`bluer`
/// issues `CancelPairing` when a pair future is dropped).
async fn within<T>(
    op: &'static str,
    budget: Duration,
    fut: impl Future<Output = Result<T, GattError>>,
) -> Result<T, GattError> {
    tokio::time::timeout(budget, fut).await.unwrap_or_else(|_| {
        Err(GattError::new(
            GattErrorCode::ConnectTimeout,
            format!("linux {op} timed out"),
        ))
    })
}

/// A step's own cap, clipped to what is left of the whole pair flow.
fn remaining(deadline: tokio::time::Instant, cap: Duration) -> Duration {
    cap.min(deadline.saturating_duration_since(tokio::time::Instant::now()))
}

fn is_dbus_unavailable(e: &bluer::Error) -> bool {
    let text = e.to_string();
    matches!(
        e.kind,
        ErrorKind::Internal(InternalErrorKind::DBusConnectionLost)
    ) || text.contains("ServiceUnknown")
        || text.contains("NameHasNoOwner")
        || text.contains("Failed to connect")
        || text.contains("No such file")
}

/// Missing device / adapter object (idempotent unpair, pair-state `false`).
fn is_missing(e: &bluer::Error) -> bool {
    matches!(e.kind, ErrorKind::NotFound | ErrorKind::DoesNotExist)
}

/// True when BlueZ could not reach the peer (HCI Page Timeout / host down) rather than rejecting
/// the PIN or finding no bond. BlueZ 5.72 reports this as `ConnectionAttemptFailed` with the
/// message "Page Timeout"; older paths surface `Failed` with a strerror-style message.
fn is_unreachable_error(e: &bluer::Error) -> bool {
    if matches!(e.kind, ErrorKind::ConnectionAttemptFailed) {
        return true;
    }
    if !matches!(e.kind, ErrorKind::Failed) {
        return false;
    }
    let message = e.message.to_ascii_lowercase();
    ["page timeout", "host is down", "connection attempt failed"]
        .iter()
        .any(|needle| message.contains(needle))
}

/// Map a BlueZ failure to the GATT error taxonomy. Auth kinds become `AuthenticationFailed`
/// so the UI can say the PIN was rejected; D-Bus outages keep the `BlueZ D-Bus unavailable`
/// phrase the renderer's error humanizer keys on.
fn map_error(op: &'static str, e: &bluer::Error) -> GattError {
    if is_dbus_unavailable(e) {
        return GattError::new(
            GattErrorCode::Internal,
            format!("BlueZ D-Bus unavailable: {e} (is bluetoothd running?)"),
        );
    }
    // An unreachable radio is a timeout, not a missing bond: `pairing_required` would tell the
    // user to re-pair when the radio simply was not advertising yet.
    if is_unreachable_error(e) {
        return GattError::new(
            GattErrorCode::ConnectTimeout,
            format!("BlueZ could not reach the radio ({op}: {e})"),
        );
    }
    match e.kind {
        ErrorKind::AuthenticationFailed | ErrorKind::AuthenticationRejected => GattError::new(
            GattErrorCode::AuthenticationFailed,
            format!("BlueZ rejected the pairing PIN ({op}: {})", e.kind),
        ),
        // A cancelled or timed-out ceremony is not a rejected PIN (the panel must not call a
        // dismiss a bad PIN). It stays `ConnectTimeout` for that copy, but is not retried —
        // a second Pair would reopen the dialog the operator just closed. Page Timeout stays
        // retryable via `is_retryable_pair_error`.
        ErrorKind::AuthenticationCanceled | ErrorKind::AuthenticationTimeout => GattError::new(
            GattErrorCode::ConnectTimeout,
            format!("{CANCELLED_AUTH_MESSAGE} ({op}: {})", e.kind),
        ),
        ErrorKind::NotFound | ErrorKind::DoesNotExist => GattError::new(
            GattErrorCode::AdapterMissing,
            format!("BlueZ could not find the radio or adapter ({op}: {e})"),
        ),
        _ => GattError::new(
            GattErrorCode::PairingRequired,
            format!("BlueZ {op} failed: {e}"),
        ),
    }
}

async fn open_session() -> Result<Session, GattError> {
    Session::new().await.map_err(|e| {
        GattError::new(
            GattErrorCode::Internal,
            format!("BlueZ D-Bus unavailable: {e}"),
        )
    })
}

struct AdapterHoldingScan {
    adapters: Vec<Adapter>,
    /// False when an adapter's device list could not be read. Callers must not treat that as "absent".
    complete: bool,
}

/// Every adapter whose device list contains `addr` (paired bonds and the discovery cache).
async fn adapters_holding(
    session: &Session,
    addr: Address,
) -> Result<AdapterHoldingScan, GattError> {
    let names = session
        .adapter_names()
        .await
        .map_err(|e| map_error("adapter list", &e))?;
    let mut found = Vec::new();
    let mut complete = true;
    for name in &names {
        let Ok(adapter) = session.adapter(name) else {
            continue;
        };
        match adapter.device_addresses().await {
            Ok(known) if known.contains(&addr) => found.push(adapter),
            Ok(_) => {}
            Err(_) => complete = false,
        }
    }
    Ok(AdapterHoldingScan {
        adapters: found,
        complete,
    })
}

fn incomplete_scan() -> GattError {
    GattError::new(
        GattErrorCode::Internal,
        "BlueZ adapter device list could not be read",
    )
}

/// Open a system-bus session and the adapter that already owns `addr` (if any).
///
/// `default_adapter()` prefers `hci0`. The GATT btleplug backend takes the first adapter from an
/// unsorted list, so with multiple controllers the radio's bond may live on a non-default
/// adapter. Search every adapter's device list first; only fall back to the default when none
/// already know the radio (cold pair / first discovery).
async fn open_adapter_for(addr: Address) -> Result<(Session, Adapter), GattError> {
    let session = open_session().await?;
    // Pairing still uses the first adapter that lists the MAC, then the default adapter.
    let scan = adapters_holding(&session, addr).await?;
    if !scan.complete && scan.adapters.is_empty() {
        return Err(incomplete_scan());
    }
    if let Some(adapter) = scan.adapters.into_iter().next() {
        return Ok((session, adapter));
    }
    let adapter = session.default_adapter().await.map_err(|e| {
        if matches!(e.kind, ErrorKind::NotFound) {
            GattError::new(
                GattErrorCode::AdapterMissing,
                "no Bluetooth adapter found (is bluetoothd running and a controller present?)",
            )
        } else {
            map_error("default adapter", &e)
        }
    })?;
    Ok((session, adapter))
}

/// Agent callbacks answer only for the radio being paired.
fn agent_target(requested: Address, target: Address) -> ReqResult<()> {
    if requested == target {
        Ok(())
    } else {
        Err(ReqError::Rejected)
    }
}

fn passkey_from_pin(pin: &str) -> ReqResult<u32> {
    pin.parse::<u32>()
        .ok()
        .filter(|v| *v <= MAX_PASSKEY)
        .ok_or(ReqError::Rejected)
}

/// What the agent answers with. A radio using a random PIN only displays it once pairing has
/// started, so an interactive pair begins as `Waiting` and is filled in by [`submit_pin`].
#[derive(Clone, Debug, PartialEq, Eq)]
enum PinReply {
    Waiting,
    Pin(String),
    Cancelled,
}

/// One interactive pairing that can still take a PIN.
struct PinEntry {
    attempt: String,
    reply: watch::Sender<PinReply>,
    /// Closes once the pairing has released everything it held.
    done: watch::Receiver<()>,
}

/// Cancels that arrived before their pairing opened a slot.
const MAX_EARLY_CANCELS: usize = 32;
/// Recently finished interactive attempts. A delayed PIN must not answer a later pairing
/// that reused the same id.
const MAX_USED_ATTEMPTS: usize = 64;

#[derive(Default)]
struct PinRegistry {
    /// Keyed by address.
    slots: HashMap<u64, PinEntry>,
    early_cancels: VecDeque<(u64, String)>,
    used_attempts: VecDeque<(u64, String)>,
}

fn require_interactive_attempt(attempt: &str) -> Result<(), GattError> {
    if attempt.is_empty() {
        return Err(GattError::new(
            GattErrorCode::InvalidAddress,
            "interactive pairing needs an attempt id",
        ));
    }
    Ok(())
}

fn attempt_was_used(registry: &PinRegistry, addr: u64, attempt: &str) -> bool {
    registry
        .used_attempts
        .iter()
        .any(|(used_addr, used)| *used_addr == addr && used == attempt)
}

fn remember_used_attempt(registry: &mut PinRegistry, addr: u64, attempt: &str) {
    if attempt.is_empty() || attempt_was_used(registry, addr, attempt) {
        return;
    }
    registry
        .used_attempts
        .push_back((addr, attempt.to_string()));
    if registry.used_attempts.len() > MAX_USED_ATTEMPTS {
        registry.used_attempts.pop_front();
    }
}

static PIN_REGISTRY: LazyLock<std::sync::Mutex<PinRegistry>> = LazyLock::new(Default::default);

fn pin_registry() -> std::sync::MutexGuard<'static, PinRegistry> {
    PIN_REGISTRY
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Removes its own slot on drop, leaving a newer pairing's slot alone.
struct PinSlot {
    addr: u64,
    attempt: String,
    rx: watch::Receiver<PinReply>,
    /// Dropped after `drop` has run, which wakes [`cancel_finished`].
    _done: watch::Sender<()>,
}

impl PinSlot {
    /// Stop accepting a PIN or cancel: the outcome of this attempt is settled.
    fn close(&self) {
        let mut registry = pin_registry();
        if registry
            .slots
            .get(&self.addr)
            .is_some_and(|entry| entry.reply.subscribe().same_channel(&self.rx))
        {
            registry.slots.remove(&self.addr);
        }
    }
}

impl Drop for PinSlot {
    fn drop(&mut self) {
        self.close();
        remember_used_attempt(&mut pin_registry(), self.addr, &self.attempt);
    }
}

fn open_pin_slot(addr: u64, attempt: &str) -> Result<PinSlot, GattError> {
    require_interactive_attempt(attempt)?;
    let mut registry = pin_registry();
    if registry.slots.contains_key(&addr) || attempt_was_used(&registry, addr, attempt) {
        return Err(GattError::new(
            GattErrorCode::InvalidAddress,
            "interactive pairing attempt id was already used",
        ));
    }
    let early = registry
        .early_cancels
        .iter()
        .position(|(a, owner)| *a == addr && owner == attempt);
    let initial = match early {
        Some(index) => {
            registry.early_cancels.remove(index);
            PinReply::Cancelled
        }
        None => PinReply::Waiting,
    };
    let (reply, rx) = watch::channel(initial);
    let (done_tx, done) = watch::channel(());
    registry.slots.insert(
        addr,
        PinEntry {
            attempt: attempt.to_string(),
            reply,
            done,
        },
    );
    Ok(PinSlot {
        addr,
        attempt: attempt.to_string(),
        rx,
        _done: done_tx,
    })
}

/// Hand a PIN to the interactive pairing `attempt` for `address`; an empty PIN cancels it.
/// Cancel is final. One that arrives before the pairing has a slot still applies to it.
pub fn submit_pin(address: &str, pin: &str, attempt: &str) -> Result<(), GattError> {
    let addr = require_address(address)?;
    require_interactive_attempt(attempt)?;
    let reply = if pin.trim().is_empty() {
        PinReply::Cancelled
    } else {
        PinReply::Pin(validate_pin(pin)?)
    };
    let mut registry = pin_registry();
    let delivered = registry
        .slots
        .get(&addr)
        .filter(|entry| entry.attempt == attempt)
        .is_some_and(|entry| {
            entry.reply.send_if_modified(|current| {
                if *current == PinReply::Cancelled && reply != PinReply::Cancelled {
                    return false;
                }
                current.clone_from(&reply);
                true
            })
        });
    if delivered {
        return Ok(());
    }
    if reply == PinReply::Cancelled && !attempt.is_empty() {
        registry
            .early_cancels
            .push_back((addr, attempt.to_string()));
        if registry.early_cancels.len() > MAX_EARLY_CANCELS {
            registry.early_cancels.pop_front();
        }
    }
    Err(GattError::new(
        GattErrorCode::SessionNotFound,
        "no pairing is waiting for a PIN",
    ))
}

/// After a cancel, wait until that pairing has released the radio so a replacement can start.
pub async fn cancel_finished(address: &str, attempt: &str) {
    let Ok(addr) = require_address(address) else {
        return;
    };
    let done = pin_registry()
        .slots
        .get(&addr)
        .filter(|entry| entry.attempt == attempt)
        .map(|entry| entry.done.clone());
    if let Some(mut done) = done {
        // Nothing is ever sent: this returns when the slot is dropped.
        if tokio::time::timeout(CANCEL_CLEANUP_TIMEOUT, done.changed())
            .await
            .is_err()
        {
            tracing::warn!(target: "gatt", "gatt: linux pairing cancel still cleaning up");
        }
    }
}

/// Resolves when the pairing is cancelled, at whatever stage it has reached. Otherwise pends.
async fn cancelled(mut rx: watch::Receiver<PinReply>) {
    if rx
        .wait_for(|reply| *reply == PinReply::Cancelled)
        .await
        .is_err()
    {
        std::future::pending::<()>().await;
    }
}

/// Resolves once a PIN is available. A cancelled or replaced pairing is rejected.
async fn wait_for_pin(mut rx: watch::Receiver<PinReply>) -> ReqResult<String> {
    let reply = rx
        .wait_for(|reply| *reply != PinReply::Waiting)
        .await
        .map_err(|_| ReqError::Canceled)?
        .clone();
    match reply {
        PinReply::Pin(pin) => Ok(pin),
        PinReply::Waiting | PinReply::Cancelled => Err(ReqError::Rejected),
    }
}

fn pin_code_handler(target: Address, pin: watch::Receiver<PinReply>) -> RequestPinCodeFn {
    Box::new(move |req: RequestPinCode| {
        let pin = pin.clone();
        Box::pin(async move {
            agent_target(req.device, target)?;
            wait_for_pin(pin).await
        }) as Pin<Box<dyn Future<Output = ReqResult<String>> + Send>>
    })
}

fn passkey_handler(target: Address, pin: watch::Receiver<PinReply>) -> RequestPasskeyFn {
    Box::new(move |req: RequestPasskey| {
        let pin = pin.clone();
        Box::pin(async move {
            agent_target(req.device, target)?;
            passkey_from_pin(&wait_for_pin(pin).await?)
        }) as Pin<Box<dyn Future<Output = ReqResult<u32>> + Send>>
    })
}

/// Ask BlueZ for an LE-only scan. On combo adapters the default `auto` transport runs a BR/EDR
/// inquiry alongside the LE scan, which delays the first advertising report and contributes to
/// the cold-pair Page Timeout.
async fn use_le_only_discovery(adapter: &Adapter) {
    let filter = DiscoveryFilter {
        transport: DiscoveryTransport::Le,
        ..Default::default()
    };
    if let Err(e) = adapter.set_discovery_filter(filter).await {
        tracing::debug!(
            target: "gatt",
            error = %e,
            "gatt: linux LE-only discovery filter unavailable"
        );
    }
}

/// Resolves once BlueZ reports `addr`; the caller bounds it with `DISCOVERY_TIMEOUT`.
async fn wait_for_device(adapter: &Adapter, addr: Address) -> Result<(), GattError> {
    use_le_only_discovery(adapter).await;
    match adapter.discover_devices().await {
        Ok(stream) => {
            futures_util::pin_mut!(stream);
            while let Some(event) = stream.next().await {
                if matches!(event, AdapterEvent::DeviceAdded(a) if a == addr) {
                    return Ok(());
                }
            }
            Err(GattError::new(
                GattErrorCode::ConnectTimeout,
                "Bluetooth discovery stopped before the radio appeared",
            ))
        }
        // Another discovery owner is active: poll the device list instead.
        Err(e) if matches!(e.kind, ErrorKind::InProgress) => loop {
            tokio::time::sleep(DISCOVERY_POLL).await;
            let known = adapter
                .device_addresses()
                .await
                .map_err(|e| map_error("device list", &e))?;
            if known.contains(&addr) {
                return Ok(());
            }
        },
        Err(e) => Err(map_error("discovery", &e)),
    }
}

/// Wait for BlueZ to know `addr` (a cold pair after `remove_device` needs discovery first).
async fn ensure_device_known(
    adapter: &Adapter,
    addr: Address,
    deadline: tokio::time::Instant,
) -> Result<(), GattError> {
    for attempt in 1..=DISCOVERY_ATTEMPTS {
        let budget = remaining(deadline, DISCOVERY_TIMEOUT);
        if budget.is_zero() {
            break;
        }
        match ensure_device_known_once(adapter, addr, budget).await {
            Ok(()) => return Ok(()),
            Err(e) if attempt < DISCOVERY_ATTEMPTS && e.code == GattErrorCode::ConnectTimeout => {
                tracing::info!(
                    target: "gatt",
                    attempt,
                    "gatt: linux radio not seen yet; rescanning once"
                );
                let delay = remaining(deadline, DISCOVERY_RETRY_DELAY);
                if delay.is_zero() {
                    return Err(e);
                }
                tokio::time::sleep(delay).await;
            }
            Err(e) => {
                tracing::warn!(
                    target: "gatt",
                    code = e.code.as_str(),
                    "gatt: linux radio not seen"
                );
                return Err(e);
            }
        }
    }
    let err = GattError::new(GattErrorCode::ConnectTimeout, "linux pair timed out");
    tracing::warn!(
        target: "gatt",
        code = err.code.as_str(),
        "gatt: linux radio not seen"
    );
    Err(err)
}

async fn ensure_device_known_once(
    adapter: &Adapter,
    addr: Address,
    budget: Duration,
) -> Result<(), GattError> {
    // Bound the cache lookup and discovery together: either BlueZ call can hang.
    let result = tokio::time::timeout(budget, async {
        let known = adapter
            .device_addresses()
            .await
            .map_err(|e| map_error("device list", &e))?;
        if known.contains(&addr) {
            return Ok(());
        }
        // Dropping the discovery stream stops this app's discovery session.
        wait_for_device(adapter, addr).await
    })
    .await;
    match result {
        Ok(result) => result,
        Err(_) => Err(GattError::new(
            GattErrorCode::ConnectTimeout,
            "BlueZ did not see the radio; make sure it is powered on, advertising, and not \
             connected to a phone",
        )),
    }
}

pub async fn pair_state(address: &str) -> Result<PairState, GattError> {
    let addr = require_address(address)?;
    // One budget for the permit wait plus the BlueZ calls; the proxy allows 12 s.
    let deadline = tokio::time::Instant::now() + STATE_TIMEOUT;
    let _permit = acquire(addr, "pair-state", STATE_TIMEOUT).await?;
    let target = bluer_address(addr);
    within(
        "pair-state",
        remaining(deadline, STATE_TIMEOUT),
        async move {
            let session = open_session().await?;
            let scan = adapters_holding(&session, target).await?;
            if !scan.complete {
                return Err(incomplete_scan());
            }
            // Not cached on any adapter means never paired on this host.
            if scan.adapters.is_empty() {
                return Ok(PairState { paired: false });
            }
            let mut paired = false;
            for adapter in scan.adapters {
                let device = adapter
                    .device(target)
                    .map_err(|e| map_error("device", &e))?;
                match device.is_paired().await {
                    Ok(true) => paired = true,
                    Ok(false) => {}
                    Err(e) if is_missing(&e) => {}
                    Err(e) => return Err(map_error("is-paired", &e)),
                }
            }
            tracing::info!(target: "gatt", paired, "gatt: linux pair state");
            Ok(PairState { paired })
        },
    )
    .await
}

/// A single `Device1.Pair` attempt. Dropping the future (timeout) makes `bluer` send
/// `CancelPairing` to BlueZ.
async fn pair_once(device: &Device, budget: Duration) -> Result<(), GattError> {
    if budget.is_zero() {
        return Err(GattError::new(
            GattErrorCode::ConnectTimeout,
            "linux pair timed out",
        ));
    }
    match tokio::time::timeout(budget, device.pair()).await {
        Ok(Ok(())) => Ok(()),
        // BlueZ reports an existing bond as AlreadyExists; the radio is paired, which is the goal.
        Ok(Err(e)) if matches!(e.kind, ErrorKind::AlreadyExists) => Ok(()),
        Ok(Err(e)) => Err(map_error("pair", &e)),
        Err(_) => Err(GattError::new(
            GattErrorCode::ConnectTimeout,
            "linux pair timed out",
        )),
    }
}

/// Best-effort trust so BlueZ can reconnect the bonded radio later. A slow or failed
/// `set_trusted` must never turn an established pairing into a failure or outlive the flow.
async fn trust_best_effort(device: &Device, deadline: tokio::time::Instant) {
    let budget = remaining(deadline, STATE_TIMEOUT);
    if budget.is_zero() {
        return;
    }
    let _ = tokio::time::timeout(budget, device.set_trusted(true)).await;
}

/// Below the proxy's budget for the cancel request.
const CANCEL_CLEANUP_TIMEOUT: Duration = Duration::from_secs(5);

/// Prefix of the cancel/timeout mapping. Not a rejected PIN, and not a Page Timeout retry.
const CANCELLED_AUTH_MESSAGE: &str = "BlueZ pairing was cancelled or timed out";

/// Page Timeout / `ConnectionAttemptFailed` are retried once. A dismissed or timed-out PIN
/// ceremony is also `ConnectTimeout` (so the panel does not call it a bad PIN) but must not
/// start a second Pair. A rejected PIN is `AuthenticationFailed` and is not retried.
fn is_retryable_pair_error(e: &GattError) -> bool {
    e.code == GattErrorCode::ConnectTimeout && !e.message.starts_with(CANCELLED_AUTH_MESSAGE)
}

/// `hold` is dropped when pairing finishes or is cancelled (timeout / caller drop).
pub async fn pair_with_pin<H: Send + 'static>(
    address: &str,
    pin: &str,
    attempt: &str,
    hold: H,
) -> Result<(), GattError> {
    let addr = require_address(address)?;
    // An empty PIN starts an interactive pairing. The slot opens before any await so a PIN
    // submitted during discovery is not lost.
    let (slot, pin_rx) = if pin.is_empty() {
        let slot = open_pin_slot(addr, attempt)?;
        let rx = slot.rx.clone();
        (Some(slot), rx)
    } else {
        (None, watch::channel(PinReply::Pin(validate_pin(pin)?)).1)
    };
    // Declared after `slot`, so it is released first.
    let _hold = hold;
    // Dropping the flow releases the permit and agent, and makes `bluer` send `CancelPairing`
    // for a `Pair` in progress.
    let outcome = tokio::select! {
        biased;
        () = cancelled(pin_rx.clone()) => {
            tracing::info!(target: "gatt", "gatt: linux pairing cancelled");
            Err(GattError::new(GattErrorCode::ConnectTimeout, CANCELLED_AUTH_MESSAGE))
        }
        result = run_pair(addr, pin_rx, slot.as_ref()) => result,
    };
    outcome
}

async fn run_pair(
    addr: u64,
    pin_rx: watch::Receiver<PinReply>,
    slot: Option<&PinSlot>,
) -> Result<(), GattError> {
    // Includes waiting for an earlier pairing call, so the proxy's HTTP budget always outlives us.
    let interactive = slot.is_some();
    let flow_timeout = if interactive {
        INTERACTIVE_PAIR_FLOW_TIMEOUT
    } else {
        PAIR_FLOW_TIMEOUT
    };
    let pair_timeout = if interactive {
        INTERACTIVE_PAIR_TIMEOUT
    } else {
        PAIR_TIMEOUT
    };
    let deadline = tokio::time::Instant::now() + flow_timeout;
    let _permit = acquire(addr, "pair", flow_timeout).await?;
    let target = bluer_address(addr);

    let (session, adapter) = within(
        "pair",
        remaining(deadline, STATE_TIMEOUT),
        open_adapter_for(target),
    )
    .await?;
    ensure_device_known(&adapter, target, deadline).await?;
    let device = adapter
        .device(target)
        .map_err(|e| map_error("device", &e))?;

    let already_paired = within("is-paired", remaining(deadline, STATE_TIMEOUT), async {
        device
            .is_paired()
            .await
            .map_err(|e| map_error("is-paired", &e))
    })
    .await
    .unwrap_or(false);
    if already_paired {
        tracing::info!(target: "gatt", "gatt: linux pair skipped (already paired)");
        if let Some(slot) = slot {
            slot.close();
        }
        trust_best_effort(&device, deadline).await;
        return Ok(());
    }

    // KeyboardOnly: only the PIN / passkey callbacks are set; everything else is rejected.
    // `Device1.Pair` routes its requests to the agent registered by the calling D-Bus connection,
    // so requesting BlueZ's default agent would only displace the desktop's agent (and its adapter
    // IO capability) for the duration of the pairing.
    let agent = Agent {
        request_default: false,
        request_pin_code: Some(pin_code_handler(target, pin_rx.clone())),
        request_passkey: Some(passkey_handler(target, pin_rx)),
        ..Default::default()
    };
    let agent_handle = within(
        "register agent",
        remaining(deadline, STATE_TIMEOUT),
        async {
            session
                .register_agent(agent)
                .await
                .map_err(|e| map_error("register agent", &e))
        },
    )
    .await?;

    let result = match pair_once(&device, remaining(deadline, pair_timeout)).await {
        // A radio that just disconnected can miss the first page (BlueZ reports "Page Timeout").
        // One quiet retry usually succeeds once it resumes advertising.
        Err(e) if is_retryable_pair_error(&e) => {
            let delay = remaining(deadline, PAIR_RETRY_DELAY);
            let retry_budget = remaining(deadline, pair_timeout);
            if delay.is_zero() || retry_budget <= delay + PAIR_RETRY_MIN_BUDGET {
                Err(e)
            } else {
                tracing::info!(
                    target: "gatt",
                    code = e.code.as_str(),
                    "gatt: linux pair unreachable; retrying once"
                );
                tokio::time::sleep(delay).await;
                pair_once(&device, remaining(deadline, pair_timeout)).await
            }
        }
        other => other,
    };
    drop(agent_handle);

    match &result {
        Ok(()) => {
            tracing::info!(target: "gatt", "gatt: linux pairing ok");
            // Bonded: a later cancel must not be acknowledged.
            if let Some(slot) = slot {
                slot.close();
            }
            trust_best_effort(&device, deadline).await;
        }
        Err(e) => {
            tracing::warn!(target: "gatt", code = e.code.as_str(), "gatt: linux pairing failed");
        }
    }
    result
}

/// Remove the BlueZ device object (and its bond). Missing device is success.
pub async fn unpair<H: Send + 'static>(address: &str, hold: H) -> Result<(), GattError> {
    let addr = require_address(address)?;
    let _hold = hold;
    // One budget for the permit wait plus the BlueZ calls; the proxy allows 12 s.
    let deadline = tokio::time::Instant::now() + STATE_TIMEOUT;
    let _permit = acquire(addr, "unpair", STATE_TIMEOUT).await?;
    let target = bluer_address(addr);
    within("unpair", remaining(deadline, STATE_TIMEOUT), async move {
        let session = open_session().await?;
        let scan = adapters_holding(&session, target).await?;
        // A discovery-cache adapter can list the MAC without holding the bond.
        // Remove the device on every adapter that knows it. An unread device list
        // is not "the radio is already gone".
        if scan.adapters.is_empty() && scan.complete {
            return Ok(());
        }
        let mut removed = false;
        let mut failed: Option<GattError> = None;
        for adapter in scan.adapters {
            match adapter.remove_device(target).await {
                Ok(()) => removed = true,
                Err(e) if is_missing(&e) => {}
                Err(e) => failed = Some(map_error("remove device", &e)),
            }
        }
        if let Some(e) = failed {
            return Err(e);
        }
        if !scan.complete {
            return Err(incomplete_scan());
        }
        if removed {
            tracing::info!(target: "gatt", "gatt: linux unpair ok");
        }
        Ok(())
    })
    .await
}

/// Drop the bond for `id` (MAC) after an LTK desync, without `bluetoothctl`.
pub(crate) async fn unbond_address(id: &str) -> Result<(), GattError> {
    if ble_address_u64(id).is_none() {
        return Err(GattError::new(
            GattErrorCode::InvalidAddress,
            "BLE unbond needs a 12-digit Bluetooth MAC address on Linux",
        ));
    }
    unpair(id, ()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_u64_mac_to_bluer_address() {
        let addr = bluer_address(0xef4f_4f1c_2373);
        assert_eq!(addr, Address::new([0xef, 0x4f, 0x4f, 0x1c, 0x23, 0x73]));
    }

    fn open_test_slot(addr: u64, attempt: &str) -> PinSlot {
        open_pin_slot(addr, attempt).expect("slot")
    }

    #[test]
    fn interactive_flow_fits_inside_the_proxy_budget() {
        assert!(INTERACTIVE_PAIR_TIMEOUT <= INTERACTIVE_PAIR_FLOW_TIMEOUT);
        assert!(
            INTERACTIVE_PAIR_FLOW_TIMEOUT < Duration::from_secs(130),
            "interactive sidecar budget must stay under the Electron proxy"
        );
        assert!(PAIR_FLOW_TIMEOUT < Duration::from_secs(70));
    }

    #[tokio::test]
    async fn interactive_pairing_waits_for_the_submitted_pin() {
        let slot = open_test_slot(0xaabb_ccdd_ee01, "a");
        let waiter = tokio::spawn(wait_for_pin(slot.rx.clone()));
        tokio::task::yield_now().await;
        assert!(!waiter.is_finished());
        submit_pin("aa:bb:cc:dd:ee:01", "042917", "a").expect("accepted");
        assert_eq!(waiter.await.expect("join"), Ok("042917".to_string()));
    }

    #[tokio::test]
    async fn empty_pin_cancels_and_a_closed_slot_takes_nothing() {
        let slot = open_test_slot(0xaabb_ccdd_ee02, "a");
        submit_pin("aa:bb:cc:dd:ee:02", "", "a").expect("accepted");
        assert_eq!(wait_for_pin(slot.rx.clone()).await, Err(ReqError::Rejected));
        drop(slot);
        let err = submit_pin("aa:bb:cc:dd:ee:02", "123456", "a").expect_err("closed");
        assert_eq!(err.code, GattErrorCode::SessionNotFound);
    }

    #[test]
    fn a_stale_attempt_cannot_answer_its_replacement() {
        let slot = open_test_slot(0xaabb_ccdd_ee03, "new");
        let err = submit_pin("aa:bb:cc:dd:ee:03", "", "old").expect_err("stale");
        assert_eq!(err.code, GattErrorCode::SessionNotFound);
        assert_eq!(*slot.rx.borrow(), PinReply::Waiting);
    }

    #[tokio::test]
    async fn cancel_is_observed_before_any_pin_request() {
        let slot = open_test_slot(0xaabb_ccdd_ee04, "a");
        let waiter = tokio::spawn(cancelled(slot.rx.clone()));
        tokio::task::yield_now().await;
        assert!(!waiter.is_finished());
        submit_pin("aa:bb:cc:dd:ee:04", "", "a").expect("accepted");
        waiter.await.expect("join");
    }

    #[test]
    fn a_closed_slot_takes_no_cancel() {
        let slot = open_test_slot(0xaabb_ccdd_ee05, "a");
        slot.close();
        let err = submit_pin("aa:bb:cc:dd:ee:05", "", "a").expect_err("closed");
        assert_eq!(err.code, GattErrorCode::SessionNotFound);
    }

    #[tokio::test]
    async fn a_pin_after_cancel_is_refused() {
        let slot = open_test_slot(0xaabb_ccdd_ee06, "a");
        submit_pin("aa:bb:cc:dd:ee:06", "", "a").expect("accepted");
        let err = submit_pin("aa:bb:cc:dd:ee:06", "123456", "a").expect_err("cancelled");
        assert_eq!(err.code, GattErrorCode::SessionNotFound);
        assert_eq!(*slot.rx.borrow(), PinReply::Cancelled);
    }

    #[test]
    fn a_cancel_that_beats_the_slot_still_applies() {
        let err = submit_pin("aa:bb:cc:dd:ee:07", "", "early").expect_err("no slot yet");
        assert_eq!(err.code, GattErrorCode::SessionNotFound);
        let other = open_test_slot(0xaabb_ccdd_ee07, "later");
        assert_eq!(*other.rx.borrow(), PinReply::Waiting);
        drop(other);
        let slot = open_test_slot(0xaabb_ccdd_ee07, "early");
        assert_eq!(*slot.rx.borrow(), PinReply::Cancelled);
    }

    #[test]
    fn interactive_pairing_rejects_empty_and_reused_attempts() {
        let err = open_pin_slot(0xaabb_ccdd_ee09, "").err().expect("empty");
        assert_eq!(err.code, GattErrorCode::InvalidAddress);
        let slot = open_test_slot(0xaabb_ccdd_ee09, "once");
        drop(slot);
        let reused = open_pin_slot(0xaabb_ccdd_ee09, "once")
            .err()
            .expect("reused");
        assert_eq!(reused.code, GattErrorCode::InvalidAddress);
        let empty_submit = submit_pin("aa:bb:cc:dd:ee:09", "123456", "").expect_err("empty submit");
        assert_eq!(empty_submit.code, GattErrorCode::InvalidAddress);
        let _fresh = open_test_slot(0xaabb_ccdd_ee09, "twice");
    }

    #[tokio::test]
    async fn empty_interactive_attempt_is_rejected_before_dbus() {
        assert_eq!(
            pair_with_pin("ef:4f:4f:1c:23:73", "", "", ())
                .await
                .expect_err("empty attempt")
                .code,
            GattErrorCode::InvalidAddress
        );
    }

    #[tokio::test]
    async fn cancel_finishes_only_after_the_pairing_lets_go() {
        let slot = open_test_slot(0xaabb_ccdd_ee08, "a");
        submit_pin("aa:bb:cc:dd:ee:08", "", "a").expect("accepted");
        let waiter = tokio::spawn(cancel_finished("aa:bb:cc:dd:ee:08", "a"));
        tokio::task::yield_now().await;
        assert!(!waiter.is_finished());
        drop(slot);
        waiter.await.expect("join");
    }

    #[test]
    fn agent_only_answers_for_the_target_device() {
        let target = Address::new([1, 2, 3, 4, 5, 6]);
        assert!(agent_target(target, target).is_ok());
        assert_eq!(
            agent_target(Address::new([9, 9, 9, 9, 9, 9]), target),
            Err(ReqError::Rejected)
        );
    }

    #[test]
    fn passkey_accepts_only_six_digit_range() {
        assert_eq!(passkey_from_pin("123456"), Ok(123_456));
        assert_eq!(passkey_from_pin("0042"), Ok(42));
        assert_eq!(passkey_from_pin("1234567"), Err(ReqError::Rejected));
        assert_eq!(passkey_from_pin("12a4"), Err(ReqError::Rejected));
    }

    #[test]
    fn maps_rejected_auth_kinds_to_authentication_failed() {
        for kind in [
            ErrorKind::AuthenticationFailed,
            ErrorKind::AuthenticationRejected,
        ] {
            let err = map_error(
                "pair",
                &bluer::Error {
                    kind,
                    message: String::new(),
                },
            );
            assert_eq!(err.code, GattErrorCode::AuthenticationFailed);
        }
    }

    #[test]
    fn maps_cancelled_or_timed_out_auth_to_connect_timeout() {
        for kind in [
            ErrorKind::AuthenticationCanceled,
            ErrorKind::AuthenticationTimeout,
        ] {
            let err = map_error(
                "pair",
                &bluer::Error {
                    kind: kind.clone(),
                    message: String::new(),
                },
            );
            assert_eq!(err.code, GattErrorCode::ConnectTimeout, "{kind:?}");
            assert!(err.message.contains("cancelled or timed out"));
            assert!(!is_retryable_pair_error(&err), "{kind:?}");
        }
    }

    #[test]
    fn maps_unreachable_radio_to_connect_timeout() {
        let connection_failed = map_error(
            "pair",
            &bluer::Error {
                kind: ErrorKind::ConnectionAttemptFailed,
                message: "Page Timeout".into(),
            },
        );
        assert_eq!(connection_failed.code, GattErrorCode::ConnectTimeout);
        assert!(
            connection_failed
                .message
                .contains("could not reach the radio")
        );

        for message in ["Page Timeout", "Host is down", "connection attempt failed"] {
            let failed = map_error(
                "pair",
                &bluer::Error {
                    kind: ErrorKind::Failed,
                    message: message.into(),
                },
            );
            assert_eq!(failed.code, GattErrorCode::ConnectTimeout, "{message}");
        }
    }

    #[test]
    fn retries_only_unreachable_pair_failures() {
        assert!(is_retryable_pair_error(&GattError::new(
            GattErrorCode::ConnectTimeout,
            "Page Timeout",
        )));
        assert!(is_retryable_pair_error(&GattError::new(
            GattErrorCode::ConnectTimeout,
            "BlueZ could not reach the radio (pair: ConnectionAttemptFailed)",
        )));
        assert!(!is_retryable_pair_error(&GattError::new(
            GattErrorCode::ConnectTimeout,
            "BlueZ pairing was cancelled or timed out (pair: AuthenticationCanceled)",
        )));
        for code in [
            GattErrorCode::AuthenticationFailed,
            GattErrorCode::PairingRequired,
            GattErrorCode::AdapterMissing,
        ] {
            assert!(
                !is_retryable_pair_error(&GattError::new(code, "no")),
                "{code:?}"
            );
        }
    }

    #[test]
    fn maps_other_failures_and_dbus_outage() {
        let failed = map_error(
            "pair",
            &bluer::Error {
                kind: ErrorKind::Failed,
                message: "boom".into(),
            },
        );
        assert_eq!(failed.code, GattErrorCode::PairingRequired);

        let outage = map_error(
            "pair",
            &bluer::Error {
                kind: ErrorKind::Internal(InternalErrorKind::DBus(
                    "org.freedesktop.DBus.Error.ServiceUnknown".into(),
                )),
                message: String::new(),
            },
        );
        assert_eq!(outage.code, GattErrorCode::Internal);
        assert!(outage.message.contains("BlueZ D-Bus unavailable"));
    }

    #[test]
    fn missing_objects_are_idempotent_kinds() {
        for kind in [ErrorKind::NotFound, ErrorKind::DoesNotExist] {
            assert!(is_missing(&bluer::Error {
                kind,
                message: String::new()
            }));
        }
        assert!(!is_missing(&bluer::Error {
            kind: ErrorKind::Failed,
            message: String::new()
        }));
    }

    #[tokio::test]
    async fn rejects_bad_address_and_pin_before_touching_dbus() {
        assert_eq!(
            pair_state("not-a-mac").await.expect_err("bad address").code,
            GattErrorCode::InvalidAddress
        );
        assert_eq!(
            pair_with_pin("ef:4f:4f:1c:23:73", "12", "", ())
                .await
                .expect_err("bad pin")
                .code,
            GattErrorCode::InvalidAddress
        );
        assert_eq!(
            unbond_address("6e400001-b5a3-f393-e0a9-e50e24dcca9e")
                .await
                .expect_err("uuid is not a mac")
                .code,
            GattErrorCode::InvalidAddress
        );
    }
}
