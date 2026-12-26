//! Retry adapter discovery after a missing-adapter failure without replacing live sessions.
//!
//! The cached backend can be disposed (bond-recovery) so CoreBluetooth's central is dropped
//! while an RNode reconnect owns the adapter exclusively. A hold bit blocks recreation via
//! `/api/v1/ble/availability` (and any other probe) until recovery clears.
//!
//! Every btleplug call runs on the dedicated BLE runtime (`isolated.rs`) with a caller-side
//! budget, so a wedged OS Bluetooth call cannot stall the sidecar HTTP server.

use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tokio::sync::{Mutex, Notify, mpsc};

use super::backend::{BackendConnId, BackendEvent, BleBackend, ScannedDevice};
use super::btleplug_backend::BtleplugBackend;
use super::error::{GattError, GattErrorCode, is_stale_adapter_error};
use super::isolated::{IsolatedExecutor, ble_runtime_handle};
use super::profile::GattProfile;

const ADAPTER_INIT_BUDGET: Duration = Duration::from_secs(3);
const ADAPTER_STATE_BUDGET: Duration = Duration::from_secs(5);
/// Scan sleep plus bounded pre/post `stop_scan` and peripheral enumeration.
const SCAN_OVERHEAD_BUDGET: Duration = Duration::from_secs(15);
/// Backend connect deadline plus its bounded cleanup, with slack; stays under the proxy's 45s.
const CONNECT_BUDGET: Duration = Duration::from_secs(41);
const WRITE_BUDGET: Duration = Duration::from_secs(10);
/// Backend disconnect is bounded at 5s internally.
const DISCONNECT_BUDGET: Duration = Duration::from_secs(8);
const RSSI_BUDGET: Duration = Duration::from_secs(5);

/// A backend that can say which connections it opened.
trait ConnectionOwner {
    fn owns(&self, conn: &BackendConnId) -> impl Future<Output = bool> + Send;
    fn has_connections(&self) -> impl Future<Output = bool> + Send;
}

impl ConnectionOwner for BtleplugBackend {
    async fn owns(&self, conn: &BackendConnId) -> bool {
        BtleplugBackend::owns(self, conn).await
    }

    async fn has_connections(&self) -> bool {
        BtleplugBackend::has_connections(self).await
    }
}

/// Replaced backends that still track connections, or may yet open one. Their sessions are torn
/// down through the instance that opened them; a new one would report success without closing
/// anything.
struct Retired<T>(Mutex<Vec<Arc<T>>>);

impl<T: ConnectionOwner> Retired<T> {
    fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }

    /// Move `stale` out of the locked `current` slot, unless it was already replaced.
    async fn retire(&self, current: &mut Option<Arc<T>>, stale: &Arc<T>) -> bool {
        if !current.as_ref().is_some_and(|c| Arc::ptr_eq(c, stale)) {
            return false;
        }
        let mut retired = self.0.lock().await;
        retired.extend(current.take());
        true
    }

    async fn owner(&self, conn: &BackendConnId) -> Option<Arc<T>> {
        for backend in self.0.lock().await.iter() {
            if backend.owns(conn).await {
                return Some(Arc::clone(backend));
            }
        }
        None
    }

    /// The retired instance that opened `conn`, else the current one. Holding `current` for both
    /// lookups stops [`Self::retire`] from moving the owner between them.
    async fn select(
        &self,
        current: &Mutex<Option<Arc<T>>>,
        conn: &BackendConnId,
    ) -> Option<Arc<T>> {
        let current = current.lock().await;
        match self.owner(conn).await {
            Some(owner) => Some(owner),
            None => current.clone(),
        }
    }

    /// Release the instances that nothing else holds and that have no connection left.
    async fn prune(&self) {
        let mut retired = self.0.lock().await;
        let mut live = Vec::with_capacity(retired.len());
        for backend in retired.drain(..) {
            // A pending connect holds a clone and has not recorded its connection yet. Check for
            // holders first: once there are none, the connection map can no longer grow.
            if Arc::strong_count(&backend) > 1 || backend.has_connections().await {
                live.push(backend);
            }
        }
        *retired = live;
    }

    async fn clear(&self) {
        self.0.lock().await.clear();
    }
}

pub struct LazyBtleplugBackend {
    retired: Retired<BtleplugBackend>,
    backend: Mutex<Option<Arc<BtleplugBackend>>>,
    /// Shared with the live btleplug backend so Cancel wakes an in-flight scan sleep.
    scan_abort: Arc<Notify>,
    /// Retained Cancel bit (Notify alone drops if no waiter yet — e.g. during adapter init).
    scan_abort_pending: Arc<AtomicBool>,
    /// When true, refuse to construct a new CBCentralManager (RNode bond recovery).
    bond_recovery_hold: AtomicBool,
    executor: IsolatedExecutor,
}

impl Default for LazyBtleplugBackend {
    fn default() -> Self {
        Self {
            backend: Mutex::new(None),
            retired: Retired::new(),
            scan_abort: Arc::new(Notify::new()),
            scan_abort_pending: Arc::new(AtomicBool::new(false)),
            bond_recovery_hold: AtomicBool::new(false),
            executor: IsolatedExecutor::default(),
        }
    }
}

impl LazyBtleplugBackend {
    pub fn new() -> Self {
        Self::default()
    }

    /// Interrupt an in-flight GATT scan sleep (no-op when idle / adapter not constructed).
    pub fn request_scan_abort(&self) {
        self.scan_abort_pending.store(true, Ordering::SeqCst);
        self.scan_abort.notify_waiters();
    }

    /// Drop a retained Cancel so the scan that just took the registry lease starts clean.
    pub fn clear_scan_abort_pending(&self) {
        self.scan_abort_pending.store(false, Ordering::SeqCst);
    }

    pub fn set_bond_recovery_hold(&self, hold: bool) {
        self.bond_recovery_hold.store(hold, Ordering::SeqCst);
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn bond_recovery_hold(&self) -> bool {
        self.bond_recovery_hold.load(Ordering::SeqCst)
    }

    /// Drop the cached btleplug central (if any). Call only after all GATT sessions are gone.
    pub async fn dispose_adapter(&self) {
        self.bond_recovery_hold.store(true, Ordering::SeqCst);
        let mut guard = self.backend.lock().await;
        let had = guard.take().is_some();
        self.retired.clear().await;
        if had {
            tracing::warn!("gatt: disposed btleplug central (RNode bond recovery)");
        }
    }

    /// Forget `stale` so the next call enumerates adapters again.
    async fn discard_stale_backend(&self, stale: Arc<BtleplugBackend>) {
        let mut guard = self.backend.lock().await;
        if self.retired.retire(&mut guard, &stale).await {
            tracing::warn!("gatt: Bluetooth adapter handle is stale; rebuilding on next use");
        }
        drop(guard);
        drop(stale);
        self.retired.prune().await;
    }

    /// The instance that opened `conn`, else the current one.
    async fn backend_for(&self, conn: &BackendConnId) -> Result<Arc<BtleplugBackend>, GattError> {
        match self.retired.select(&self.backend, conn).await {
            Some(backend) => Ok(backend),
            None => self.backend().await,
        }
    }

    async fn backend(&self) -> Result<Arc<BtleplugBackend>, GattError> {
        let discovery_timed_out = || {
            GattError::new(
                GattErrorCode::AdapterMissing,
                "Bluetooth adapter discovery timed out",
            )
        };
        // Time spent waiting behind another initial probe counts against this caller's budget;
        // only the remainder goes to the executor so its own timeout can latch a stuck init.
        let started = tokio::time::Instant::now();
        let mut guard = tokio::time::timeout(ADAPTER_INIT_BUDGET, self.backend.lock())
            .await
            .map_err(|_| discovery_timed_out())?;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.clone());
        }
        if self.bond_recovery_hold.load(Ordering::SeqCst) {
            return Err(GattError::new(
                GattErrorCode::ScanBusy,
                "RNode bond recovery holds the LoRa GATT adapter",
            ));
        }
        self.executor
            .ensure_responsive("adapter_init", GattErrorCode::AdapterMissing)?;
        let remaining = ADAPTER_INIT_BUDGET.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(discovery_timed_out());
        }
        let handle = ble_runtime_handle()?;
        let scan_abort = Arc::clone(&self.scan_abort);
        let scan_abort_pending = Arc::clone(&self.scan_abort_pending);
        let created = Arc::new(
            self.executor
                .run(
                    &handle,
                    "adapter_init",
                    remaining,
                    GattErrorCode::AdapterMissing,
                    BtleplugBackend::try_new_with_abort(scan_abort, scan_abort_pending),
                    |_| async {},
                )
                .await?,
        );
        tracing::info!("gatt: using btleplug backend");
        *guard = Some(created.clone());
        Ok(created)
    }

    /// Keep the original error. The next call rebuilds the adapter.
    async fn discard_if_stale<T>(&self, used: Arc<BtleplugBackend>, result: &Result<T, GattError>) {
        if let Err(error) = result
            && (is_stale_adapter_error(&error.message)
                || is_stale_adapter_error(&error.to_string()))
        {
            self.discard_stale_backend(used).await;
        }
    }
}

impl BleBackend for LazyBtleplugBackend {
    async fn adapter_available(&self) -> Result<(), GattError> {
        let backend = self.backend().await?;
        let used = Arc::clone(&backend);
        let handle = ble_runtime_handle()?;
        let result = self
            .executor
            .run(
                &handle,
                "adapter_state",
                ADAPTER_STATE_BUDGET,
                GattErrorCode::AdapterMissing,
                async move { backend.adapter_available().await },
                |()| async {},
            )
            .await;
        self.discard_if_stale(used, &result).await;
        result
    }

    async fn scan(
        &self,
        profile: GattProfile,
        timeout_secs: u64,
    ) -> Result<Vec<ScannedDevice>, GattError> {
        self.executor
            .ensure_responsive("scan", GattErrorCode::AdapterMissing)?;
        // Cancel during adapter init / before sleep must not wait out the full timeout.
        if self.scan_abort_pending.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        let backend = self.backend().await?;
        if self.scan_abort_pending.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        let handle = ble_runtime_handle()?;
        let used = Arc::clone(&backend);
        let result = self
            .executor
            .run(
                &handle,
                "scan",
                Duration::from_secs(timeout_secs.max(1)) + SCAN_OVERHEAD_BUDGET,
                GattErrorCode::AdapterMissing,
                async move { backend.scan(profile, timeout_secs).await },
                |_| async {},
            )
            .await;
        self.discard_if_stale(used, &result).await;
        result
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
        self.executor
            .ensure_responsive("connect", GattErrorCode::ConnectTimeout)?;
        let backend = self.backend().await?;
        let handle = ble_runtime_handle()?;
        let address = address.to_string();
        let connect_backend = Arc::clone(&backend);
        let used = Arc::clone(&backend);
        let late_handle = handle.clone();
        let result = self
            .executor
            .run(
                &handle,
                "connect",
                CONNECT_BUDGET,
                GattErrorCode::ConnectTimeout,
                async move { connect_backend.connect(profile, &address).await },
                move |(conn, _events, _mtu)| async move {
                    // Nobody owns this session anymore; close it so the peripheral is free.
                    let cleanup = late_handle.spawn(async move { backend.disconnect(&conn).await });
                    match cleanup.await {
                        Ok(Ok(())) => {}
                        Ok(Err(e)) => {
                            tracing::warn!(target: "gatt", "gatt: late connect cleanup failed: {e}");
                        }
                        Err(e) => {
                            tracing::warn!(target: "gatt", "gatt: late connect cleanup task failed: {e}");
                        }
                    }
                },
            )
            .await;
        self.discard_if_stale(used, &result).await;
        result
    }

    async fn write(&self, conn: &BackendConnId, payload: &[u8]) -> Result<(), GattError> {
        let backend = self.backend_for(conn).await?;
        let used = Arc::clone(&backend);
        let handle = ble_runtime_handle()?;
        let conn = conn.clone();
        let payload = payload.to_vec();
        let result = self
            .executor
            .run(
                &handle,
                "write",
                WRITE_BUDGET,
                GattErrorCode::WriteFailed,
                async move { backend.write(&conn, &payload).await },
                |()| async {},
            )
            .await;
        self.discard_if_stale(used, &result).await;
        result
    }

    async fn disconnect(&self, conn: &BackendConnId) -> Result<(), GattError> {
        let backend = self.backend_for(conn).await?;
        let handle = ble_runtime_handle()?;
        let conn = conn.clone();
        let used = Arc::clone(&backend);
        let result = self
            .executor
            .run(
                &handle,
                "disconnect",
                DISCONNECT_BUDGET,
                GattErrorCode::Internal,
                async move { backend.disconnect(&conn).await },
                |()| async {},
            )
            .await;
        self.discard_if_stale(used, &result).await;
        self.retired.prune().await;
        result
    }

    async fn rssi(&self, conn: &BackendConnId) -> Result<i16, GattError> {
        let backend = self.backend_for(conn).await?;
        let used = Arc::clone(&backend);
        let handle = ble_runtime_handle()?;
        let conn = conn.clone();
        let result = self
            .executor
            .run(
                &handle,
                "rssi",
                RSSI_BUDGET,
                GattErrorCode::Internal,
                async move { backend.rssi(&conn).await },
                |_| async {},
            )
            .await;
        self.discard_if_stale(used, &result).await;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dispose_sets_hold_and_clear_releases() {
        let lazy = LazyBtleplugBackend::new();
        assert!(!lazy.bond_recovery_hold());
        lazy.dispose_adapter().await;
        assert!(lazy.bond_recovery_hold());
        lazy.set_bond_recovery_hold(false);
        assert!(!lazy.bond_recovery_hold());
    }

    #[tokio::test]
    async fn backend_refuses_create_while_hold() {
        let lazy = LazyBtleplugBackend::new();
        lazy.set_bond_recovery_hold(true);
        let Err(err) = lazy.backend().await else {
            panic!("must refuse create while bond recovery hold is set");
        };
        assert_eq!(err.code, GattErrorCode::ScanBusy);
    }

    /// A normal no-response connect must finish (deadline + cleanup) with slack left in
    /// the isolated budget, so it reports a plain timeout instead of latching "stuck".
    #[test]
    fn connect_deadline_and_cleanup_fit_inside_budget() {
        use super::super::btleplug_backend::{CONNECT_DEADLINE, SETUP_CLEANUP_TIMEOUT};
        let worst_case = CONNECT_DEADLINE + SETUP_CLEANUP_TIMEOUT;
        assert!(
            worst_case + Duration::from_secs(3) <= CONNECT_BUDGET,
            "deadline {CONNECT_DEADLINE:?} + cleanup {SETUP_CLEANUP_TIMEOUT:?} leaves under 3s before {CONNECT_BUDGET:?}"
        );
        assert!(
            CONNECT_BUDGET < Duration::from_secs(45),
            "proxy HTTP budget"
        );
    }
}

#[cfg(test)]
mod stale_adapter_tests {
    use super::super::error::is_stale_adapter_error;

    #[test]
    fn matches_errors_from_a_replaced_bluez_adapter() {
        assert!(is_stale_adapter_error(
            "previous scan cleanup failed: Method \"StopDiscovery\" with signature \"\" on interface \"org.bluez.Adapter1\" doesn't exist"
        ));
        assert!(is_stale_adapter_error(
            "start_scan: Method \"Set\" with signature \"ssv\" on interface \"org.freedesktop.DBus.Properties\" doesn't exist"
        ));
        assert!(!is_stale_adapter_error("previous scan cleanup timed out"));
        assert!(!is_stale_adapter_error(
            "peripheral aabbccddeeff not found — scan first"
        ));
    }
}

#[cfg(test)]
mod retired_backend_tests {
    use super::*;

    struct Fake(Mutex<Vec<String>>);

    impl ConnectionOwner for Fake {
        async fn owns(&self, conn: &BackendConnId) -> bool {
            self.0.lock().await.contains(&conn.0)
        }

        async fn has_connections(&self) -> bool {
            !self.0.lock().await.is_empty()
        }
    }

    fn fake(conns: &[&str]) -> Arc<Fake> {
        Arc::new(Fake(Mutex::new(
            conns.iter().map(|c| (*c).to_string()).collect(),
        )))
    }

    fn conn(id: &str) -> BackendConnId {
        BackendConnId(id.to_string())
    }

    async fn retire(retired: &Retired<Fake>, backend: &Arc<Fake>) {
        let mut current = Some(Arc::clone(backend));
        assert!(retired.retire(&mut current, backend).await);
        assert!(current.is_none());
    }

    #[tokio::test]
    async fn keeps_a_replaced_backend_until_its_connections_close() {
        let retired = Retired::new();
        let old = fake(&["a"]);
        retire(&retired, &old).await;
        retired.prune().await;
        assert!(retired.owner(&conn("a")).await.is_some());
        assert!(retired.owner(&conn("b")).await.is_none());

        old.0.lock().await.clear();
        let tracked = Arc::downgrade(&old);
        drop(old);
        retired.prune().await;
        assert!(tracked.upgrade().is_none());
    }

    #[tokio::test]
    async fn keeps_a_replaced_backend_while_a_connect_is_pending() {
        let retired = Retired::new();
        let old = fake(&[]);
        // The pending connect's clone; its connection is not recorded yet.
        let pending = Arc::clone(&old);
        retire(&retired, &old).await;
        let tracked = Arc::downgrade(&old);
        drop(old);
        retired.prune().await;

        pending.0.lock().await.push("late".to_string());
        drop(pending);
        retired.prune().await;
        assert!(retired.owner(&conn("late")).await.is_some());

        let backend = tracked.upgrade().expect("still tracked");
        backend.0.lock().await.clear();
        drop(backend);
        retired.prune().await;
        assert!(tracked.upgrade().is_none());
    }

    #[tokio::test]
    async fn selection_waits_for_a_retirement_in_progress() {
        let retired = Arc::new(Retired::new());
        let old = fake(&["a"]);
        let current = Arc::new(Mutex::new(Some(Arc::clone(&old))));
        let mut guard = current.lock().await;
        let selecting = tokio::spawn({
            let (retired, current) = (Arc::clone(&retired), Arc::clone(&current));
            async move { retired.select(&current, &conn("a")).await }
        });
        tokio::task::yield_now().await;
        assert!(!selecting.is_finished());
        assert!(retired.retire(&mut guard, &old).await);
        *guard = Some(fake(&[]));
        drop(guard);
        let selected = selecting.await.expect("join").expect("owner");
        assert!(Arc::ptr_eq(&selected, &old));
    }
}
