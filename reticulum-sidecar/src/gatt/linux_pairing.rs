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
//! being paired. The PIN is never logged.
//!
//! Only compiled with `gatt-ble` on Linux: the stub sidecar build has no `libdbus-1-dev`.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use bluer::agent::{
    Agent, ReqError, ReqResult, RequestPasskey, RequestPasskeyFn, RequestPinCode, RequestPinCodeFn,
};
use bluer::{Adapter, AdapterEvent, Address, ErrorKind, InternalErrorKind, Session};
use futures_util::StreamExt;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::error::{GattError, GattErrorCode};
use super::windows_pairing::{PairState, ble_address_u64, require_address, validate_pin};

/// Budget for `Device1.Pair` once the radio is known to BlueZ.
const PAIR_TIMEOUT: Duration = Duration::from_secs(45);
/// How long a cold pair waits for the radio to show up in discovery.
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(15);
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
    match e.kind {
        ErrorKind::AuthenticationFailed
        | ErrorKind::AuthenticationRejected
        | ErrorKind::AuthenticationCanceled
        | ErrorKind::AuthenticationTimeout => GattError::new(
            GattErrorCode::AuthenticationFailed,
            format!("BlueZ rejected the pairing PIN ({op}: {})", e.kind),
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

fn pin_code_handler(target: Address, pin: String) -> RequestPinCodeFn {
    Box::new(move |req: RequestPinCode| {
        let pin = pin.clone();
        Box::pin(async move { agent_target(req.device, target).map(|()| pin) })
            as Pin<Box<dyn Future<Output = ReqResult<String>> + Send>>
    })
}

fn passkey_handler(target: Address, pin: String) -> RequestPasskeyFn {
    Box::new(move |req: RequestPasskey| {
        let pin = pin.clone();
        Box::pin(async move {
            agent_target(req.device, target)?;
            passkey_from_pin(&pin)
        }) as Pin<Box<dyn Future<Output = ReqResult<u32>> + Send>>
    })
}

/// Resolves once BlueZ reports `addr`; the caller bounds it with `DISCOVERY_TIMEOUT`.
async fn wait_for_device(adapter: &Adapter, addr: Address) -> Result<(), GattError> {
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
async fn ensure_device_known(adapter: &Adapter, addr: Address) -> Result<(), GattError> {
    let known = adapter
        .device_addresses()
        .await
        .map_err(|e| map_error("device list", &e))?;
    if known.contains(&addr) {
        return Ok(());
    }

    let wait = wait_for_device(adapter, addr);
    // Dropping the discovery stream (on match or timeout) stops this app's discovery session.
    tokio::time::timeout(DISCOVERY_TIMEOUT, wait)
        .await
        .unwrap_or_else(|_| {
            Err(GattError::new(
                GattErrorCode::ConnectTimeout,
                "BlueZ did not see the radio; make sure it is powered on, advertising, and not \
                 connected to a phone",
            ))
        })
}

pub async fn pair_state(address: &str) -> Result<PairState, GattError> {
    let addr = require_address(address)?;
    let _permit = acquire(addr, "pair-state", STATE_TIMEOUT).await?;
    let target = bluer_address(addr);
    within("pair-state", STATE_TIMEOUT, async move {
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
    })
    .await
}

/// `hold` is dropped when pairing finishes or is cancelled (timeout / caller drop).
pub async fn pair_with_pin<H: Send + 'static>(
    address: &str,
    pin: &str,
    hold: H,
) -> Result<(), GattError> {
    let addr = require_address(address)?;
    let pin = validate_pin(pin)?;
    let _hold = hold;
    let _permit = acquire(addr, "pair", PAIR_TIMEOUT + DISCOVERY_TIMEOUT).await?;
    let target = bluer_address(addr);

    let (session, adapter) = within("pair", STATE_TIMEOUT, open_adapter_for(target)).await?;
    ensure_device_known(&adapter, target).await?;
    let device = adapter
        .device(target)
        .map_err(|e| map_error("device", &e))?;

    if device.is_paired().await.unwrap_or(false) {
        tracing::info!(target: "gatt", "gatt: linux pair skipped (already paired)");
        // Best effort: trust lets BlueZ reconnect the bonded radio later.
        let _ = device.set_trusted(true).await;
        return Ok(());
    }

    // KeyboardOnly: only the PIN / passkey callbacks are set; everything else is rejected.
    let agent = Agent {
        request_default: true,
        request_pin_code: Some(pin_code_handler(target, pin.clone())),
        request_passkey: Some(passkey_handler(target, pin)),
        ..Default::default()
    };
    let agent_handle = session
        .register_agent(agent)
        .await
        .map_err(|e| map_error("register agent", &e))?;

    // Dropping the pair future (timeout) makes `bluer` send `CancelPairing` to BlueZ.
    let result = match tokio::time::timeout(PAIR_TIMEOUT, device.pair()).await {
        Ok(Ok(())) => Ok(()),
        // BlueZ reports an existing bond as AlreadyExists; the radio is paired, which is the goal.
        Ok(Err(e)) if matches!(e.kind, ErrorKind::AlreadyExists) => Ok(()),
        Ok(Err(e)) => Err(map_error("pair", &e)),
        Err(_) => Err(GattError::new(
            GattErrorCode::ConnectTimeout,
            "linux pair timed out",
        )),
    };
    drop(agent_handle);

    match &result {
        Ok(()) => {
            tracing::info!(target: "gatt", "gatt: linux pairing ok");
            let _ = device.set_trusted(true).await;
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
    let _permit = acquire(addr, "unpair", STATE_TIMEOUT).await?;
    let target = bluer_address(addr);
    within("unpair", STATE_TIMEOUT, async move {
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
    fn maps_auth_kinds_to_authentication_failed() {
        for kind in [
            ErrorKind::AuthenticationFailed,
            ErrorKind::AuthenticationRejected,
            ErrorKind::AuthenticationCanceled,
            ErrorKind::AuthenticationTimeout,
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
            pair_with_pin("ef:4f:4f:1c:23:73", "12", ())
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
