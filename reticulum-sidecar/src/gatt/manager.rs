//! Multi-profile GATT session manager (Meshtastic / MeshCore / registry for RNode).

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use tokio::sync::{Mutex, RwLock, broadcast, mpsc};
use uuid::Uuid;

use super::att::validate_write_payload;
use super::backend::{BackendConnId, BackendEvent, BleBackend, ScannedDevice};
use super::error::{GattError, GattErrorCode, is_stale_adapter_error};
use super::events::GattSessionEvent;
use super::fake::FakeBleBackend;
use super::pairing::{self, PairState};
use super::profile::{GattProfile, normalize_address};
use super::registry::GattRegistry;

#[cfg(feature = "gatt-ble")]
use super::LazyBtleplugBackend;

struct LiveSession {
    profile: GattProfile,
    address: String,
    conn: BackendConnId,
    mtu: Option<u16>,
    closing: Arc<Mutex<()>>,
}

#[derive(Default)]
struct PendingEvents {
    events: Vec<GattSessionEvent>,
    overflowed: bool,
}

const MAX_PENDING_EVENTS: usize = 256;

/// Production or test backend selection.
pub enum GattBackend {
    /// In-memory (unit tests / stub builds without btleplug).
    #[cfg_attr(not(test), allow(dead_code))]
    Fake(FakeBleBackend),
    #[cfg(feature = "gatt-ble")]
    Btleplug(Arc<LazyBtleplugBackend>),
    /// Bluetooth support was not compiled into this build.
    #[cfg(not(feature = "gatt-ble"))]
    Disabled,
}

impl GattBackend {
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn fake() -> Self {
        Self::Fake(FakeBleBackend::new())
    }

    #[cfg(not(feature = "gatt-ble"))]
    pub fn disabled() -> Self {
        Self::Disabled
    }
}

type AddressMap = HashMap<String, Option<String>>;

/// Pair/unpair hold on an address. Dropped wherever the operation actually ends —
/// on the blocking WinRT thread after a timeout, or in async code if the handler
/// future is dropped first — so the address is never leaked or freed early.
#[derive(Debug)]
struct AddressReservation {
    map: Arc<Mutex<AddressMap>>,
    key: String,
}

impl AddressReservation {
    fn release(map: &mut AddressMap, key: &str) {
        if matches!(map.get(key), Some(None)) {
            map.remove(key);
        }
    }
}

impl Drop for AddressReservation {
    fn drop(&mut self) {
        let key = std::mem::take(&mut self.key);
        if let Ok(mut map) = self.map.try_lock() {
            Self::release(&mut map, &key);
            return;
        }
        let map = Arc::clone(&self.map);
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => {
                handle.spawn(async move { Self::release(&mut *map.lock().await, &key) });
            }
            Err(_) => Self::release(&mut map.blocking_lock(), &key),
        }
    }
}

/// Releases a scan lease when `scan` returns or its future is dropped.
/// Created only after `acquire_scan` succeeds. A finished scan awaits
/// [`ScanLeaseGuard::release_and_disarm`] before returning. Drop is only the
/// fallback for a cancelled future: `try_lock` releases immediately, and a
/// contended lock is scheduled like [`AddressReservation`].
struct ScanLeaseGuard {
    registry: Arc<Mutex<GattRegistry>>,
    profile: GattProfile,
    armed: bool,
}

impl ScanLeaseGuard {
    fn release(reg: &mut GattRegistry, profile: GattProfile) {
        let _ = reg.release_scan(profile);
    }

    async fn release_and_disarm(&mut self) {
        if !self.armed {
            return;
        }
        let mut reg = self.registry.lock().await;
        Self::release(&mut reg, self.profile);
        self.armed = false;
    }
}

impl Drop for ScanLeaseGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        self.armed = false;
        let profile = self.profile;
        if let Ok(mut reg) = self.registry.try_lock() {
            Self::release(&mut reg, profile);
            return;
        }
        let registry = Arc::clone(&self.registry);
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => {
                handle.spawn(async move { Self::release(&mut *registry.lock().await, profile) });
            }
            Err(_) => Self::release(&mut registry.blocking_lock(), profile),
        }
    }
}

pub struct GattManager {
    backend: GattBackend,
    registry: Arc<Mutex<GattRegistry>>,
    sessions: RwLock<HashMap<String, LiveSession>>,
    /// address → session_id; None reserves an in-progress connect or pair/unpair.
    by_address: Arc<Mutex<AddressMap>>,
    event_tx: broadcast::Sender<GattSessionEvent>,
    pending_events: std::sync::Mutex<HashMap<String, PendingEvents>>,
    /// Set by [`Self::cancel_scan`]; cleared at the start of each `scan` so idle cancels are no-ops.
    scan_cancel: AtomicBool,
    /// Prevents a stale-adapter teardown from re-entering itself through disconnect.
    retiring_stale_adapter: AtomicBool,
}

impl GattManager {
    pub fn new(backend: GattBackend) -> Arc<Self> {
        let (event_tx, _) = broadcast::channel(256);
        Arc::new(Self {
            backend,
            registry: Arc::new(Mutex::new(GattRegistry::new())),
            sessions: RwLock::new(HashMap::new()),
            by_address: Arc::new(Mutex::new(HashMap::new())),
            event_tx,
            pending_events: std::sync::Mutex::new(HashMap::new()),
            scan_cancel: AtomicBool::new(false),
            retiring_stale_adapter: AtomicBool::new(false),
        })
    }

    pub async fn subscribe_session(
        &self,
        session_id: &str,
    ) -> Result<(broadcast::Receiver<GattSessionEvent>, Vec<GattSessionEvent>), GattError> {
        let sessions = self.sessions.read().await;
        if !sessions.contains_key(session_id) {
            return Err(GattError::new(
                GattErrorCode::SessionNotFound,
                "session not connected",
            ));
        }
        let mut pending = self
            .pending_events
            .lock()
            .expect("GATT pending events lock");
        let queued = pending.remove(session_id).unwrap_or_default();
        if queued.overflowed {
            return Err(GattError::new(
                GattErrorCode::Internal,
                "GATT events overflowed before subscription",
            ));
        }
        // emit() uses the same lock, leaving no gap between replay and live delivery.
        Ok((self.event_tx.subscribe(), queued.events))
    }

    pub fn emit(&self, event: GattSessionEvent) {
        let session_id = match &event {
            GattSessionEvent::Bytes { session_id, .. }
            | GattSessionEvent::Disconnected { session_id, .. }
            | GattSessionEvent::Mtu { session_id, .. }
            | GattSessionEvent::Rssi { session_id, .. } => Some(session_id),
            GattSessionEvent::Error { session_id, .. } => session_id.as_ref(),
        };
        let mut pending = self
            .pending_events
            .lock()
            .expect("GATT pending events lock");
        if let Some(queued) = session_id.and_then(|id| pending.get_mut(id)) {
            if queued.events.len() == MAX_PENDING_EVENTS {
                queued.overflowed = true;
            } else {
                queued.events.push(event);
            }
            return;
        }
        let _ = self.event_tx.send(event);
    }

    async fn be_adapter_available(&self) -> Result<(), GattError> {
        match &self.backend {
            GattBackend::Fake(b) => b.adapter_available().await,
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.adapter_available().await,
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => Err(GattError::new(
                GattErrorCode::FeatureDisabled,
                "gatt ble backend not enabled in this build",
            )),
        }
    }

    async fn be_scan(
        &self,
        profile: GattProfile,
        timeout_secs: u64,
    ) -> Result<Vec<ScannedDevice>, GattError> {
        match &self.backend {
            GattBackend::Fake(b) => b.scan(profile, timeout_secs).await,
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.scan(profile, timeout_secs).await,
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => Err(GattError::new(
                GattErrorCode::FeatureDisabled,
                "gatt ble backend not enabled in this build",
            )),
        }
    }

    async fn be_connect(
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
        match &self.backend {
            GattBackend::Fake(b) => b.connect(profile, address).await,
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.connect(profile, address).await,
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => Err(GattError::new(
                GattErrorCode::FeatureDisabled,
                "gatt ble backend not enabled in this build",
            )),
        }
    }

    async fn be_write(&self, conn: &BackendConnId, payload: &[u8]) -> Result<(), GattError> {
        match &self.backend {
            GattBackend::Fake(b) => b.write(conn, payload).await,
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.write(conn, payload).await,
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => Err(GattError::new(
                GattErrorCode::FeatureDisabled,
                "gatt ble backend not enabled in this build",
            )),
        }
    }

    async fn be_disconnect(&self, conn: &BackendConnId) -> Result<(), GattError> {
        match &self.backend {
            GattBackend::Fake(b) => b.disconnect(conn).await,
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.disconnect(conn).await,
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => Ok(()),
        }
    }

    /// A replaced BlueZ adapter kills every open LoRa link. Drop those sessions and tell the
    /// renderer, without taking the RNode bond-recovery hold used by [`Self::release_ble_central`].
    async fn retire_sessions_after_stale_adapter(&self, error: &GattError) {
        if self.retiring_stale_adapter.load(Ordering::SeqCst) {
            return;
        }
        if !is_stale_adapter_error(&error.message) && !is_stale_adapter_error(&error.to_string()) {
            return;
        }
        if self
            .retiring_stale_adapter
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        let live: Vec<(String, GattProfile)> = self
            .sessions
            .read()
            .await
            .iter()
            .map(|(id, session)| (id.clone(), session.profile))
            .collect();
        for (session_id, profile) in live {
            self.emit(GattSessionEvent::Disconnected {
                session_id: session_id.clone(),
                profile,
                reason: "Bluetooth adapter was replaced".to_string(),
            });
            let _ = self.drop_session_internal(&session_id, true).await;
        }
        self.retiring_stale_adapter.store(false, Ordering::SeqCst);
    }

    async fn be_rssi(&self, conn: &BackendConnId) -> Result<i16, GattError> {
        match &self.backend {
            GattBackend::Fake(b) => b.rssi(conn).await,
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.rssi(conn).await,
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => Err(GattError::new(
                GattErrorCode::FeatureDisabled,
                "gatt ble backend not enabled in this build",
            )),
        }
    }

    pub async fn availability(&self) -> serde_json::Value {
        match self.be_adapter_available().await {
            Err(e) => {
                self.retire_sessions_after_stale_adapter(&e).await;
                serde_json::json!({
                    "available": false,
                    "missing": [e.message],
                    "permissions_granted": e.code != GattErrorCode::AdapterMissing
                        && e.code != GattErrorCode::FeatureDisabled,
                    "probe_failed": e.code != GattErrorCode::FeatureDisabled,
                    "code": e.code.as_str(),
                })
            }
            Ok(()) => serde_json::json!({
                "available": true,
                "missing": [],
                "permissions_granted": true,
                "probe_failed": false,
            }),
        }
    }

    pub async fn scan(
        &self,
        mode: &str,
        timeout_secs: u64,
    ) -> Result<Vec<ScannedDevice>, GattError> {
        let timeout_secs = timeout_secs.clamp(1, 30);
        let profiles: Vec<GattProfile> = match mode {
            "meshtastic" => vec![GattProfile::Meshtastic],
            "meshcore" => vec![GattProfile::Meshcore],
            "rnode" => vec![GattProfile::Rnode],
            "peer" => vec![GattProfile::Peer],
            "all" => vec![
                GattProfile::Meshtastic,
                GattProfile::Meshcore,
                GattProfile::Rnode,
                GattProfile::Peer,
            ],
            other => {
                return Err(GattError::new(
                    GattErrorCode::InvalidProfile,
                    format!("invalid scan mode: {other}"),
                ));
            }
        };

        let scan_profile = profiles[0];
        {
            let mut reg = self.registry.lock().await;
            reg.acquire_scan(scan_profile)?;
        }
        // Clear only after the lease is ours — a ScanBusy reject must not drop another scan's Cancel.
        self.clear_scan_cancel();
        let mut lease = ScanLeaseGuard {
            registry: Arc::clone(&self.registry),
            profile: scan_profile,
            armed: true,
        };
        let result = async {
            let mut out = Vec::new();
            for profile in profiles {
                if self.scan_cancel.load(Ordering::SeqCst) {
                    break;
                }
                let found = match self.be_scan(profile, timeout_secs).await {
                    Ok(found) => found,
                    Err(e) => {
                        self.retire_sessions_after_stale_adapter(&e).await;
                        return Err(e);
                    }
                };
                out.extend(found);
                // Abort woke this profile — do not start the next one in an "all" scan.
                if self.scan_cancel.load(Ordering::SeqCst) {
                    break;
                }
            }
            // Dedupe by address.
            let mut seen = std::collections::HashSet::new();
            out.retain(|d| seen.insert(d.address.to_ascii_lowercase()));
            Ok(out)
        }
        .await;
        // Wait out a contended registry so the next profile does not observe a stale lease.
        lease.release_and_disarm().await;
        result
    }

    /// Drop retained Cancel state for the scan that just acquired the registry lease.
    fn clear_scan_cancel(&self) {
        self.scan_cancel.store(false, Ordering::SeqCst);
        match &self.backend {
            GattBackend::Fake(b) => b.clear_scan_abort_pending(),
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.clear_scan_abort_pending(),
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => {}
        }
    }

    /// Abort an in-flight `scan` sleep so Cancel can release the adapter promptly.
    /// Also stops the manager from starting any remaining profiles in a multi-profile scan.
    pub fn cancel_scan(&self) {
        self.scan_cancel.store(true, Ordering::SeqCst);
        match &self.backend {
            GattBackend::Fake(b) => b.request_scan_abort(),
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(b) => b.request_scan_abort(),
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => {}
        }
    }

    pub async fn connect(
        self: &Arc<Self>,
        profile: GattProfile,
        address: &str,
    ) -> Result<(String, Option<u16>), GattError> {
        if !profile.is_lora_pipe() {
            return Err(GattError::new(
                GattErrorCode::InvalidProfile,
                format!("profile {profile} does not use gatt session pipe"),
            ));
        }
        let key = normalize_address(address)?;
        // Power loss / abandoned DELETE can leave the MAC reserved for this same
        // profile. Reclaim so reconnect is not stuck on mac_conflict forever.
        self.reclaim_stale_same_profile(&key, profile).await?;
        {
            let mut addresses = self.by_address.lock().await;
            if addresses.contains_key(&key) {
                return Err(GattError::new(
                    GattErrorCode::MacConflict,
                    "peripheral already connected or connecting",
                ));
            }
            addresses.insert(key.clone(), None);
        }
        {
            let mut reg = self.registry.lock().await;
            if let Err(e) = reg.register(&key, profile) {
                self.by_address.lock().await.remove(&key);
                return Err(e);
            }
        }

        let connect_result = self.be_connect(profile, &key).await;
        let (conn, mut events, mtu) = match connect_result {
            Ok(v) => v,
            Err(e) => {
                let mut reg = self.registry.lock().await;
                let _ = reg.unregister(&key, profile);
                self.by_address.lock().await.remove(&key);
                drop(reg);
                self.retire_sessions_after_stale_adapter(&e).await;
                self.emit(GattSessionEvent::from_error(None, &e));
                return Err(e);
            }
        };

        let session_id = Uuid::new_v4().to_string();
        self.pending_events
            .lock()
            .expect("GATT pending events lock")
            .insert(session_id.clone(), PendingEvents::default());
        {
            let mut sessions = self.sessions.write().await;
            sessions.insert(
                session_id.clone(),
                LiveSession {
                    profile,
                    address: key.clone(),
                    conn: conn.clone(),
                    mtu,
                    closing: Arc::new(Mutex::new(())),
                },
            );
        }
        {
            self.by_address
                .lock()
                .await
                .insert(key.clone(), Some(session_id.clone()));
        }

        let mgr = Arc::clone(self);
        let sid = session_id.clone();
        let prof = profile;
        tokio::spawn(async move {
            while let Some(ev) = events.recv().await {
                match ev {
                    BackendEvent::Bytes(data) => {
                        mgr.emit(GattSessionEvent::Bytes {
                            session_id: sid.clone(),
                            profile: prof,
                            data_b64: B64.encode(data),
                        });
                    }
                    BackendEvent::Disconnected { reason } => {
                        mgr.emit(GattSessionEvent::Disconnected {
                            session_id: sid.clone(),
                            profile: prof,
                            reason,
                        });
                        // Peripheral is already gone — force-forget even if OS
                        // disconnect fails/times out so reconnect can reclaim.
                        let _ = mgr.drop_session_internal(&sid, true).await;
                        break;
                    }
                    BackendEvent::Mtu(mtu) => {
                        if let Some(session) = mgr.sessions.write().await.get_mut(&sid) {
                            session.mtu = Some(mtu);
                        }
                        mgr.emit(GattSessionEvent::Mtu {
                            session_id: sid.clone(),
                            mtu,
                        });
                    }
                    BackendEvent::Rssi(rssi) => {
                        mgr.emit(GattSessionEvent::Rssi {
                            session_id: sid.clone(),
                            rssi,
                        });
                    }
                }
            }
        });

        Ok((session_id, mtu))
    }

    /// Register an external owner (e.g. RNode via rsReticulum) in the MAC registry without opening a pipe.
    pub async fn register_external(
        &self,
        profile: GattProfile,
        address: &str,
    ) -> Result<(), GattError> {
        let mut reg = self.registry.lock().await;
        reg.register(address, profile)
    }

    pub async fn unregister_external(
        &self,
        profile: GattProfile,
        address: &str,
    ) -> Result<(), GattError> {
        let mut reg = self.registry.lock().await;
        reg.unregister(address, profile)
    }

    /// Drop a same-profile orphan left by power loss or failed DELETE cleanup.
    async fn reclaim_stale_same_profile(
        &self,
        key: &str,
        profile: GattProfile,
    ) -> Result<(), GattError> {
        let existing = {
            let addresses = self.by_address.lock().await;
            addresses.get(key).cloned()
        };
        let Some(maybe_sid) = existing else {
            return Ok(());
        };
        let Some(sid) = maybe_sid else {
            // Another connect is in flight for this MAC.
            return Ok(());
        };
        let existing_profile = {
            let sessions = self.sessions.read().await;
            sessions.get(&sid).map(|s| s.profile)
        };
        match existing_profile {
            Some(owner) if owner == profile => {
                tracing::warn!(
                    target: "gatt",
                    profile = %profile,
                    address = %key,
                    session_id = %sid,
                    "reclaiming stale same-profile GATT session before reconnect"
                );
                self.drop_session_internal(&sid, true).await
            }
            Some(_) => Ok(()),
            None => {
                // by_address points at a session that is already gone — free the MAC
                // only if this exact sid is still reserved (a newer connect may have
                // replaced it between our unlocked reads).
                tracing::warn!(
                    target: "gatt",
                    profile = %profile,
                    address = %key,
                    session_id = %sid,
                    "clearing dangling GATT address reservation before reconnect"
                );
                let mut addresses = self.by_address.lock().await;
                let still_stale =
                    matches!(addresses.get(key), Some(Some(current)) if current == &sid);
                if still_stale {
                    addresses.remove(key);
                    drop(addresses);
                    let mut reg = self.registry.lock().await;
                    let _ = reg.unregister(key, profile);
                }
                Ok(())
            }
        }
    }

    async fn drop_session_internal(&self, session_id: &str, force: bool) -> Result<(), GattError> {
        let closing = {
            let sessions = self.sessions.read().await;
            let Some(session) = sessions.get(session_id) else {
                return Ok(());
            };
            Arc::clone(&session.closing)
        };
        let _closing = closing.lock().await;
        let conn = {
            let sessions = self.sessions.read().await;
            let Some(session) = sessions.get(session_id) else {
                return Ok(());
            };
            session.conn.clone()
        };
        // Keep ownership until OS teardown completes. Explicit DELETE retries on
        // error; force=true (physical disconnect / same-profile reclaim) frees
        // the MAC even when disconnect fails so power-loss reconnect works.
        let disconnect_result = self.be_disconnect(&conn).await;
        if let Err(ref e) = disconnect_result {
            if !force {
                return Err(e.clone());
            }
            tracing::warn!(
                target: "gatt",
                session_id,
                error = %e.message,
                "force-forgetting GATT session after disconnect failure"
            );
        }
        if let Some(session) = self.sessions.write().await.remove(session_id) {
            self.pending_events
                .lock()
                .expect("GATT pending events lock")
                .remove(session_id);
            {
                self.by_address.lock().await.remove(&session.address);
            }
            {
                let mut reg = self.registry.lock().await;
                let _ = reg.unregister(&session.address, session.profile);
            }
        }
        if force { Ok(()) } else { disconnect_result }
    }

    pub async fn disconnect(&self, session_id: &str) -> Result<(), GattError> {
        let exists = self.sessions.read().await.contains_key(session_id);
        if !exists {
            return Err(GattError::new(
                GattErrorCode::SessionNotFound,
                format!("session {session_id} not found"),
            ));
        }
        let result = self.drop_session_internal(session_id, false).await;
        if let Err(ref e) = result {
            self.retire_sessions_after_stale_adapter(e).await;
        }
        result
    }

    /// Disconnect every LoRa GATT session and drop the btleplug CBCentralManager
    /// so an RNode bond-recovery connect is the only CoreBluetooth central.
    pub async fn release_ble_central(&self) -> Result<usize, GattError> {
        let ids: Vec<String> = self.sessions.read().await.keys().cloned().collect();
        let count = ids.len();
        for id in &ids {
            let _ = self.drop_session_internal(id, true).await;
        }
        #[cfg(feature = "gatt-ble")]
        if let GattBackend::Btleplug(lazy) = &self.backend {
            lazy.dispose_adapter().await;
        }
        Ok(count)
    }

    /// Allow LoRa GATT to create a CBCentralManager again after RNode bond recovery.
    pub fn clear_bond_recovery_hold(&self) {
        #[cfg(feature = "gatt-ble")]
        if let GattBackend::Btleplug(lazy) = &self.backend {
            lazy.set_bond_recovery_hold(false);
        }
    }

    /// Pairing / unpairing a radio we hold a GATT session for would yank the link mid-session.
    /// Reserves the address (`None`) so a connect cannot claim it while the bond changes.
    async fn reserve_idle_address(&self, address: &str) -> Result<AddressReservation, GattError> {
        let key = normalize_address(address)?;
        let mut addresses = self.by_address.lock().await;
        if addresses.contains_key(&key) {
            return Err(GattError::new(
                GattErrorCode::MacConflict,
                "disconnect the radio before pairing or unpairing it",
            ));
        }
        addresses.insert(key.clone(), None);
        Ok(AddressReservation {
            map: Arc::clone(&self.by_address),
            key,
        })
    }

    pub async fn pair_state(&self, address: &str) -> Result<PairState, GattError> {
        pairing::pair_state(address).await
    }

    pub async fn pair_with_pin(
        &self,
        address: &str,
        pin: &str,
        attempt: &str,
    ) -> Result<(), GattError> {
        let hold = self.reserve_idle_address(address).await?;
        pairing::pair_with_pin(address, pin, attempt, hold).await
    }

    pub async fn unpair(&self, address: &str) -> Result<(), GattError> {
        let hold = self.reserve_idle_address(address).await?;
        pairing::unpair(address, hold).await
    }

    pub async fn write(&self, session_id: &str, payload: &[u8]) -> Result<(), GattError> {
        validate_write_payload(payload)?;
        let conn = {
            let sessions = self.sessions.read().await;
            let session = sessions.get(session_id).ok_or_else(|| {
                GattError::new(
                    GattErrorCode::SessionNotFound,
                    format!("session {session_id} not found"),
                )
            })?;
            session.conn.clone()
        };
        if payload.is_empty() {
            return Ok(());
        }
        // Both firmware APIs decode one whole command per GATT write. ATT long writes
        // belong to the OS; splitting here sends independent, truncated commands.
        let written = self.be_write(&conn, payload).await;
        if let Err(ref e) = written {
            self.retire_sessions_after_stale_adapter(e).await;
            self.emit(GattSessionEvent::from_error(
                Some(session_id.to_string()),
                e,
            ));
        }
        written?;
        Ok(())
    }

    pub async fn rssi(&self, session_id: &str) -> Result<i16, GattError> {
        let conn = {
            let sessions = self.sessions.read().await;
            sessions
                .get(session_id)
                .ok_or_else(|| {
                    GattError::new(
                        GattErrorCode::SessionNotFound,
                        format!("session {session_id} not found"),
                    )
                })?
                .conn
                .clone()
        };
        let result = self.be_rssi(&conn).await;
        if let Err(ref e) = result {
            self.retire_sessions_after_stale_adapter(e).await;
        }
        result
    }

    pub async fn is_connected(&self, session_id: &str) -> bool {
        self.sessions.read().await.contains_key(session_id)
    }

    #[cfg(test)]
    pub async fn session_count(&self) -> usize {
        self.sessions.read().await.len()
    }

    /// Test helper: access fake backend.
    #[cfg(test)]
    pub fn fake_backend(&self) -> Option<&FakeBleBackend> {
        match &self.backend {
            GattBackend::Fake(b) => Some(b),
            #[cfg(feature = "gatt-ble")]
            GattBackend::Btleplug(_) => None,
            #[cfg(not(feature = "gatt-ble"))]
            GattBackend::Disabled => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gatt::backend::ScannedDevice;
    use crate::gatt::error::GattErrorCode;

    fn meshtastic_dev(addr: &str) -> ScannedDevice {
        ScannedDevice {
            address: addr.into(),
            name: Some("Meshtastic".into()),
            rssi: Some(-60),
            service_uuids: vec!["6ba1b21815a8461f9fa85dcae273eafd".into()],
        }
    }

    fn meshcore_dev(addr: &str) -> ScannedDevice {
        ScannedDevice {
            address: addr.into(),
            name: Some("MeshCore".into()),
            rssi: Some(-70),
            service_uuids: vec!["6e400001b5a3f393e0a9e50e24dcca9e".into()],
        }
    }

    #[tokio::test]
    async fn cancel_scan_releases_mutex_for_follow_up_scan() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let first = tokio::spawn(async move { scan_mgr.scan("meshtastic", 1).await });
        fake.wait_for_scan_hold().await;

        let busy = mgr.scan("meshcore", 1).await.unwrap_err();
        assert_eq!(busy.code, GattErrorCode::ScanBusy);

        mgr.cancel_scan();
        first.await.unwrap().unwrap();

        fake.set_block_scan_until_abort(false);
        assert!(mgr.scan("meshcore", 1).await.is_ok());
    }

    #[tokio::test]
    async fn cancel_scan_stops_remaining_profiles_in_all_mode() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let first = tokio::spawn(async move { scan_mgr.scan("all", 1).await });
        fake.wait_for_scan_hold().await;
        mgr.cancel_scan();
        first.await.unwrap().unwrap();

        // Without the cancel latch, "all" would enter a second blocking profile after abort.
        fake.set_block_scan_until_abort(false);
        assert!(mgr.scan("meshcore", 1).await.is_ok());
    }

    #[tokio::test]
    async fn scan_busy_reject_does_not_clear_active_cancel_latch() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let first = tokio::spawn(async move { scan_mgr.scan("all", 1).await });
        fake.wait_for_scan_hold().await;
        mgr.cancel_scan();
        // A concurrent start must fail busy without wiping the in-flight Cancel latch.
        let busy = mgr.scan("meshcore", 1).await.unwrap_err();
        assert_eq!(busy.code, GattErrorCode::ScanBusy);
        let finished = tokio::time::timeout(std::time::Duration::from_secs(2), first)
            .await
            .expect("cancelled all-mode scan must not hang on a later profile");
        finished.unwrap().unwrap();

        fake.set_block_scan_until_abort(false);
        assert!(mgr.scan("meshcore", 1).await.is_ok());
    }

    #[tokio::test]
    async fn dropped_scan_future_releases_registry_lease() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let first = tokio::spawn(async move { scan_mgr.scan("meshtastic", 1).await });
        fake.wait_for_scan_hold().await;

        let busy = mgr.scan("meshcore", 1).await.unwrap_err();
        assert_eq!(busy.code, GattErrorCode::ScanBusy);

        // Client abort drops the handler future without running a success-path release.
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());

        fake.set_block_scan_until_abort(false);
        assert!(mgr.scan("meshcore", 1).await.is_ok());
    }

    #[tokio::test]
    async fn dropped_scan_releases_lease_after_contended_registry_lock() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let first = tokio::spawn(async move { scan_mgr.scan("meshtastic", 1).await });
        fake.wait_for_scan_hold().await;

        // Hold the registry across Drop so try_lock fails and release is scheduled.
        let held = Arc::clone(&mgr.registry).lock_owned().await;
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());
        assert_eq!(
            held.scan_owner(),
            Some(GattProfile::Meshtastic),
            "lease must survive while the registry lock is still held"
        );
        drop(held);

        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            if mgr.registry.lock().await.scan_owner().is_none() {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "scheduled release did not free the scan lease"
            );
            tokio::task::yield_now().await;
        }

        fake.set_block_scan_until_abort(false);
        assert!(mgr.scan("meshcore", 1).await.is_ok());
    }

    #[tokio::test]
    async fn completed_scan_waits_for_lease_release_before_returning() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let mut first = tokio::spawn(async move { scan_mgr.scan("meshtastic", 1).await });
        fake.wait_for_scan_hold().await;

        let held = Arc::clone(&mgr.registry).lock_owned().await;
        mgr.cancel_scan();
        let pending = tokio::time::timeout(std::time::Duration::from_millis(200), &mut first).await;
        assert!(
            pending.is_err(),
            "scan returned while the registry lock was still held"
        );
        drop(held);
        first.await.unwrap().unwrap();

        fake.set_block_scan_until_abort(false);
        assert!(mgr.scan("meshcore", 1).await.is_ok());
    }

    #[tokio::test]
    async fn same_profile_overlapping_scan_is_busy_and_cancel_affects_only_active() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.add_device(meshcore_dev("aa:bb:cc:dd:ee:20")).await;
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let first = tokio::spawn(async move { scan_mgr.scan("meshcore", 1).await });
        fake.wait_for_scan_hold().await;

        let busy = mgr.scan("meshcore", 1).await.unwrap_err();
        assert_eq!(busy.code, GattErrorCode::ScanBusy);

        mgr.cancel_scan();
        let devices = first.await.unwrap().unwrap();
        assert!(devices.is_empty(), "{devices:?}");

        fake.set_block_scan_until_abort(false);
        assert_eq!(mgr.scan("meshcore", 1).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn cancelled_scan_returns_empty_instead_of_cached_devices() {
        let mgr = Arc::new(GattManager::new(GattBackend::fake()));
        let fake = mgr.fake_backend().unwrap();
        fake.add_device(meshtastic_dev("aa:bb:cc:dd:ee:10")).await;
        fake.set_block_scan_until_abort(true);

        let scan_mgr = Arc::clone(&mgr);
        let first = tokio::spawn(async move { scan_mgr.scan("meshtastic", 1).await });
        fake.wait_for_scan_hold().await;
        mgr.cancel_scan();
        let devices = first.await.unwrap().unwrap();
        assert!(devices.is_empty(), "{devices:?}");

        fake.set_block_scan_until_abort(false);
        assert_eq!(mgr.scan("meshtastic", 1).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn concurrent_three_sessions_and_mac_conflict() {
        let mgr = GattManager::new(GattBackend::fake());
        let fake = mgr.fake_backend().unwrap();
        fake.add_device(meshtastic_dev("aa:bb:cc:dd:ee:01")).await;
        fake.add_device(meshcore_dev("aa:bb:cc:dd:ee:02")).await;
        fake.add_device(meshcore_dev("aa:bb:cc:dd:ee:03")).await;

        let (s1, _) = mgr
            .connect(GattProfile::Meshtastic, "aa:bb:cc:dd:ee:01")
            .await
            .unwrap();
        let (s2, _) = mgr
            .connect(GattProfile::Meshcore, "aa:bb:cc:dd:ee:02")
            .await
            .unwrap();
        mgr.register_external(GattProfile::Rnode, "aa:bb:cc:dd:ee:03")
            .await
            .unwrap();
        assert_eq!(mgr.session_count().await, 2);

        let err = mgr
            .connect(GattProfile::Meshcore, "aa:bb:cc:dd:ee:01")
            .await
            .unwrap_err();
        assert_eq!(err.code, GattErrorCode::MacConflict);

        mgr.disconnect(&s1).await.unwrap();
        assert!(mgr.is_connected(&s2).await);
        assert!(!mgr.is_connected(&s1).await);
    }

    #[tokio::test]
    async fn meshtastic_write_preserves_the_complete_protobuf() {
        let mgr = GattManager::new(GattBackend::fake());
        let fake = mgr.fake_backend().unwrap();
        fake.add_device(meshtastic_dev("11:22:33:44:55:66")).await;
        let (sid, _) = mgr
            .connect(GattProfile::Meshtastic, "11:22:33:44:55:66")
            .await
            .unwrap();
        // A ToRadio text-message packet, encoded with the application's protobuf schema.
        let payload = hex::decode("0a3915ffffffff222d0801122954686973206d657373616765206973206c6f6e676572207468616e207477656e74792062797465732e357b000000").unwrap();
        mgr.write(&sid, &payload).await.unwrap();
        let writes = fake.writes_for("11:22:33:44:55:66").await;
        assert_eq!(writes, vec![payload]);
    }

    #[tokio::test]
    async fn meshcore_write_preserves_the_complete_command() {
        let mgr = GattManager::new(GattBackend::fake());
        let fake = mgr.fake_backend().unwrap();
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "11:22:33:44:55:66")
            .await
            .unwrap();
        let mut payload = vec![2, 0, 0, 0, 0, 0];
        payload.extend_from_slice(b"A MeshCore message longer than twenty bytes");
        mgr.write(&sid, &payload).await.unwrap();
        assert_eq!(fake.writes_for("11:22:33:44:55:66").await, vec![payload]);
    }

    #[tokio::test]
    async fn oversized_write_is_rejected_without_sending_a_partial_frame() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "11:22:33:44:55:66")
            .await
            .unwrap();
        let err = mgr.write(&sid, &[1; 513]).await.unwrap_err();
        assert_eq!(err.code, GattErrorCode::WriteFailed);
        let writes = mgr
            .fake_backend()
            .unwrap()
            .writes_for("11:22:33:44:55:66")
            .await;
        assert!(writes.is_empty(), "{writes:?}");
    }

    #[tokio::test]
    async fn pair_and_unpair_refused_while_session_holds_address() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "EF:4F:4F:1C:23:73")
            .await
            .unwrap();
        let err = mgr
            .pair_with_pin("ef-4f-4f-1c-23-73", "123456", "")
            .await
            .unwrap_err();
        assert_eq!(err.code, GattErrorCode::MacConflict);
        assert_eq!(
            mgr.unpair("ef:4f:4f:1c:23:73").await.unwrap_err().code,
            GattErrorCode::MacConflict
        );
        mgr.disconnect(&sid).await.unwrap();
        // The idle path reaches the platform pairing backend. macOS has none (`Unsupported`); a
        // stub Linux build reports `FeatureDisabled`. Windows (WinRT) and Linux with `gatt-ble`
        // (BlueZ D-Bus) would touch real hardware, so they are not exercised here.
        #[cfg(target_os = "macos")]
        assert_eq!(
            mgr.pair_with_pin("ef:4f:4f:1c:23:73", "123456", "")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::Unsupported
        );
        #[cfg(all(target_os = "linux", not(feature = "gatt-ble")))]
        assert_eq!(
            mgr.pair_with_pin("ef:4f:4f:1c:23:73", "123456", "")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::FeatureDisabled
        );
        // The pairing reservation is released on failure, so connect works again.
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "EF:4F:4F:1C:23:73")
            .await
            .unwrap();
        mgr.disconnect(&sid).await.unwrap();
    }

    #[tokio::test]
    async fn connect_refused_while_pairing_reserves_address() {
        let mgr = GattManager::new(GattBackend::fake());
        let hold = mgr.reserve_idle_address("ef:4f:4f:1c:23:73").await.unwrap();
        assert_eq!(
            mgr.connect(GattProfile::Meshcore, "EF:4F:4F:1C:23:73")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::MacConflict
        );
        assert_eq!(
            mgr.reserve_idle_address("EF-4F-4F-1C-23-73")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::MacConflict
        );
        drop(hold);
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "EF:4F:4F:1C:23:73")
            .await
            .unwrap();
        mgr.disconnect(&sid).await.unwrap();
    }

    #[tokio::test]
    async fn reservation_dropped_on_blocking_thread_frees_address() {
        let mgr = GattManager::new(GattBackend::fake());
        let hold = mgr.reserve_idle_address("ef:4f:4f:1c:23:73").await.unwrap();
        tokio::task::spawn_blocking(move || drop(hold))
            .await
            .unwrap();
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "EF:4F:4F:1C:23:73")
            .await
            .unwrap();
        mgr.disconnect(&sid).await.unwrap();
    }

    #[tokio::test]
    async fn adapter_missing_surfaces_code() {
        let mgr = GattManager::new(GattBackend::fake());
        mgr.fake_backend().unwrap().set_adapter_ok(false).await;
        let v = mgr.availability().await;
        assert_eq!(v["available"], false);
        assert_eq!(v["code"], "adapter_missing");
    }

    #[tokio::test]
    async fn scan_filters_by_mode() {
        let mgr = GattManager::new(GattBackend::fake());
        let fake = mgr.fake_backend().unwrap();
        fake.add_device(meshtastic_dev("aa:00:00:00:00:01")).await;
        fake.add_device(meshcore_dev("aa:00:00:00:00:02")).await;
        let mt = mgr.scan("meshtastic", 1).await.unwrap();
        assert_eq!(mt.len(), 1);
        let mut without_service = meshcore_dev("aa:00:00:00:00:03");
        without_service.service_uuids.clear();
        fake.add_device(without_service).await;
        let mc = mgr.scan("meshcore", 1).await.unwrap();
        assert_eq!(mc.len(), 3);
        assert_eq!(mgr.scan("meshtastic", 1).await.unwrap().len(), 1);
        assert!(
            mc.iter()
                .any(|device| device.address == "aa:00:00:00:00:03")
        );
        let (session, _) = mgr
            .connect(GattProfile::Meshcore, "aa:00:00:00:00:03")
            .await
            .unwrap();
        mgr.disconnect(&session).await.unwrap();
        let err = mgr.scan("nope", 1).await.unwrap_err();
        assert_eq!(err.code, GattErrorCode::InvalidProfile);
    }

    #[tokio::test]
    async fn disconnect_one_leaves_others() {
        let mgr = GattManager::new(GattBackend::fake());
        let fake = mgr.fake_backend().unwrap();
        fake.add_device(meshtastic_dev("01:01:01:01:01:01")).await;
        fake.add_device(meshcore_dev("02:02:02:02:02:02")).await;
        let (a, _) = mgr
            .connect(GattProfile::Meshtastic, "01:01:01:01:01:01")
            .await
            .unwrap();
        let (b, _) = mgr
            .connect(GattProfile::Meshcore, "02:02:02:02:02:02")
            .await
            .unwrap();
        mgr.disconnect(&a).await.unwrap();
        assert!(mgr.is_connected(&b).await);
        assert_eq!(mgr.session_count().await, 1);
    }

    #[tokio::test]
    async fn connection_aliases_cannot_claim_the_same_peripheral_twice() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshtastic, "AA:BB:CC:DD:EE:FF")
            .await
            .unwrap();
        assert_eq!(
            mgr.connect(GattProfile::Meshcore, "aabbccddeeff")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::MacConflict
        );
        assert!(mgr.is_connected(&sid).await);
        assert_eq!(mgr.session_count().await, 1);

        // Same-profile reconnect reclaims (power-loss / abandoned cleanup path).
        let (sid2, _) = mgr
            .connect(GattProfile::Meshtastic, "aabbccddeeff")
            .await
            .unwrap();
        assert_ne!(sid, sid2);
        assert!(!mgr.is_connected(&sid).await);
        assert!(mgr.is_connected(&sid2).await);
        assert_eq!(mgr.session_count().await, 1);
    }

    #[tokio::test]
    async fn events_wait_for_the_first_websocket_subscription() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshtastic, "AA:BB:CC:DD:EE:FF")
            .await
            .unwrap();
        let packet = |data: &[u8]| GattSessionEvent::Bytes {
            session_id: sid.clone(),
            profile: GattProfile::Meshtastic,
            data_b64: B64.encode(data),
        };
        mgr.emit(packet(&[1, 2, 3]));
        let (mut receiver, pending) = mgr.subscribe_session(&sid).await.unwrap();
        assert_eq!(pending.len(), 1);
        assert!(
            matches!(&pending[0], GattSessionEvent::Bytes { data_b64, .. } if data_b64 == "AQID")
        );
        mgr.emit(packet(&[4, 5, 6]));
        assert!(
            matches!(receiver.recv().await.unwrap(), GattSessionEvent::Bytes { data_b64, .. } if data_b64 == "BAUG")
        );
        assert!(receiver.try_recv().is_err());
        let (_, replay) = mgr.subscribe_session(&sid).await.unwrap();
        assert!(replay.is_empty());
    }

    #[tokio::test]
    async fn pending_event_overflow_fails_the_subscription() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "AA:BB:CC:DD:EE:FF")
            .await
            .unwrap();
        for _ in 0..=MAX_PENDING_EVENTS {
            mgr.emit(GattSessionEvent::Bytes {
                session_id: sid.clone(),
                profile: GattProfile::Meshcore,
                data_b64: "AQID".into(),
            });
        }
        let error = mgr.subscribe_session(&sid).await.unwrap_err();
        assert_eq!(error.code, GattErrorCode::Internal);
        assert!(error.message.contains("overflowed"));
    }

    #[tokio::test]
    async fn disconnect_keeps_ownership_until_backend_teardown_finishes() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshtastic, "AA:BB:CC:DD:EE:FF")
            .await
            .unwrap();
        let gate = mgr.fake_backend().unwrap().pause_disconnect().await;
        let disconnect = tokio::spawn({
            let mgr = Arc::clone(&mgr);
            let sid = sid.clone();
            async move { mgr.disconnect(&sid).await }
        });
        mgr.fake_backend()
            .unwrap()
            .wait_for_disconnect_start()
            .await;
        assert!(mgr.is_connected(&sid).await);
        assert_eq!(
            mgr.register_external(GattProfile::Rnode, "aabbccddeeff")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::MacConflict
        );
        // Other LoRa profile must not steal the MAC mid-teardown.
        assert_eq!(
            mgr.connect(GattProfile::Meshcore, "aabbccddeeff")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::MacConflict
        );
        gate.notify_one();
        disconnect.await.unwrap().unwrap();
        assert!(!mgr.is_connected(&sid).await);
        mgr.register_external(GattProfile::Rnode, "aabbccddeeff")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn failed_disconnect_retains_the_session_for_retry() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshtastic, "AA:BB:CC:DD:EE:FF")
            .await
            .unwrap();
        mgr.fake_backend()
            .unwrap()
            .set_disconnect_failure(true)
            .await;
        assert!(mgr.disconnect(&sid).await.is_err());
        assert!(mgr.is_connected(&sid).await);
        assert_eq!(
            mgr.register_external(GattProfile::Rnode, "aabbccddeeff")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::MacConflict
        );
        mgr.fake_backend()
            .unwrap()
            .set_disconnect_failure(false)
            .await;
        mgr.disconnect(&sid).await.unwrap();
        assert!(!mgr.is_connected(&sid).await);
    }

    #[tokio::test]
    async fn same_profile_reconnect_reclaims_after_failed_disconnect() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "AA:BB:CC:DD:EE:01")
            .await
            .unwrap();
        mgr.fake_backend()
            .unwrap()
            .set_disconnect_failure(true)
            .await;
        assert!(mgr.disconnect(&sid).await.is_err());
        assert!(mgr.is_connected(&sid).await);

        // Simulate Electron abandoning DELETE cleanup while the sidecar still
        // holds the MAC — same-profile reconnect must reclaim, not mac_conflict.
        mgr.fake_backend()
            .unwrap()
            .set_disconnect_failure(false)
            .await;
        let (sid2, _) = mgr
            .connect(GattProfile::Meshcore, "AA:BB:CC:DD:EE:01")
            .await
            .unwrap();
        assert_ne!(sid, sid2);
        assert!(!mgr.is_connected(&sid).await);
        assert!(mgr.is_connected(&sid2).await);
    }

    #[tokio::test]
    async fn other_profile_still_conflicts_while_session_held() {
        let mgr = GattManager::new(GattBackend::fake());
        let (_sid, _) = mgr
            .connect(GattProfile::Meshcore, "AA:BB:CC:DD:EE:02")
            .await
            .unwrap();
        assert_eq!(
            mgr.connect(GattProfile::Meshtastic, "AA:BB:CC:DD:EE:02")
                .await
                .unwrap_err()
                .code,
            GattErrorCode::MacConflict
        );
    }

    #[tokio::test(start_paused = true)]
    async fn meshtastic_write_does_not_wait_for_the_receive_queue() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshtastic, "AA:BB:CC:DD:EE:FF")
            .await
            .unwrap();
        tokio::time::timeout(
            std::time::Duration::from_millis(100),
            mgr.write(&sid, &[1, 2, 3]),
        )
        .await
        .unwrap()
        .unwrap();
    }

    #[tokio::test]
    async fn stale_adapter_error_drops_sessions_and_keeps_the_original_error() {
        let mgr = GattManager::new(GattBackend::fake());
        let (sid, _) = mgr
            .connect(GattProfile::Meshcore, "AA:BB:CC:DD:EE:FF")
            .await
            .unwrap();
        let (mut receiver, _) = mgr.subscribe_session(&sid).await.unwrap();
        let stale = "Method \"WriteValue\" with signature \"aya{sv}\" on interface \"org.bluez.Adapter1\" doesn't exist";
        mgr.fake_backend()
            .unwrap()
            .fail_with(GattErrorCode::WriteFailed, stale)
            .await;

        let err = mgr.write(&sid, &[1, 2, 3]).await.unwrap_err();
        assert_eq!(err.code, GattErrorCode::WriteFailed);
        assert_eq!(err.message, stale);
        assert_eq!(mgr.session_count().await, 0);
        assert!(matches!(
            receiver.recv().await.unwrap(),
            GattSessionEvent::Disconnected { reason, .. }
                if reason == "Bluetooth adapter was replaced"
        ));
    }
}
