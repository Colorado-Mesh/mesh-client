//! In-memory BLE backend for unit tests (no hardware).

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use tokio::sync::{Mutex, Notify, mpsc};

use super::backend::{BackendConnId, BackendEvent, BleBackend, ScannedDevice};
use super::error::{GattError, GattErrorCode};
use super::profile::{GattProfile, normalize_address};

#[derive(Default)]
struct FakeState {
    devices: Vec<ScannedDevice>,
    /// address → open event sender
    open: HashMap<String, mpsc::UnboundedSender<BackendEvent>>,
    /// Force next connect/scan to fail with this code.
    fail_code: Option<GattErrorCode>,
    fail_message: Option<String>,
    adapter_ok: bool,
    /// Captured writes per address.
    writes: HashMap<String, Vec<Vec<u8>>>,
    mtu: u16,
    disconnect_gate: Option<Arc<Notify>>,
    disconnect_fails: bool,
}

/// Test double implementing [`BleBackend`].
pub struct FakeBleBackend {
    inner: Arc<Mutex<FakeState>>,
    disconnect_started: Notify,
    scan_abort: Notify,
    scan_abort_pending: AtomicBool,
    /// When true, `scan` blocks until [`Self::request_scan_abort`] (tests).
    block_scan_until_abort: AtomicBool,
    /// True while a blocking fake scan is held (tests).
    scan_holding: AtomicBool,
}

impl FakeBleBackend {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(FakeState {
                adapter_ok: true,
                mtu: 23,
                ..FakeState::default()
            })),
            disconnect_started: Notify::new(),
            scan_abort: Notify::new(),
            scan_abort_pending: AtomicBool::new(false),
            block_scan_until_abort: AtomicBool::new(false),
            scan_holding: AtomicBool::new(false),
        }
    }

    /// Interrupt a held fake scan (tests). Idle notifies are no-ops.
    pub fn request_scan_abort(&self) {
        self.scan_abort_pending.store(true, Ordering::SeqCst);
        self.scan_abort.notify_waiters();
    }

    pub fn clear_scan_abort_pending(&self) {
        self.scan_abort_pending.store(false, Ordering::SeqCst);
    }

    #[cfg(test)]
    pub fn set_block_scan_until_abort(&self, block: bool) {
        self.block_scan_until_abort.store(block, Ordering::SeqCst);
    }

    #[cfg(test)]
    pub async fn wait_for_scan_hold(&self) {
        for _ in 0..200 {
            if self.scan_holding.load(Ordering::SeqCst) {
                return;
            }
            tokio::task::yield_now().await;
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        panic!("fake scan did not enter hold");
    }

    #[cfg(test)]
    pub async fn set_adapter_ok(&self, ok: bool) {
        self.inner.lock().await.adapter_ok = ok;
    }

    #[cfg(test)]
    pub async fn add_device(&self, device: ScannedDevice) {
        self.inner.lock().await.devices.push(device);
    }

    #[cfg(test)]
    pub async fn writes_for(&self, address: &str) -> Vec<Vec<u8>> {
        let key = normalize_address(address).unwrap_or_else(|_| address.to_string());
        self.inner
            .lock()
            .await
            .writes
            .get(&key)
            .cloned()
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub async fn pause_disconnect(&self) -> Arc<Notify> {
        let gate = Arc::new(Notify::new());
        self.inner.lock().await.disconnect_gate = Some(Arc::clone(&gate));
        gate
    }

    #[cfg(test)]
    pub async fn wait_for_disconnect_start(&self) {
        self.disconnect_started.notified().await;
    }

    #[cfg(test)]
    pub async fn set_disconnect_failure(&self, fail: bool) {
        self.inner.lock().await.disconnect_fails = fail;
    }

    #[cfg(test)]
    pub async fn fail_with(&self, code: GattErrorCode, message: &str) {
        let mut guard = self.inner.lock().await;
        guard.fail_code = Some(code);
        guard.fail_message = Some(message.to_string());
    }
}

impl Default for FakeBleBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl BleBackend for FakeBleBackend {
    async fn adapter_available(&self) -> Result<(), GattError> {
        let guard = self.inner.lock().await;
        if let Some(code) = guard.fail_code {
            return Err(GattError::new(
                code,
                guard
                    .fail_message
                    .clone()
                    .unwrap_or_else(|| "forced failure".to_string()),
            ));
        }
        if guard.adapter_ok {
            Ok(())
        } else {
            Err(GattError::new(
                GattErrorCode::AdapterMissing,
                "no bluetooth adapter",
            ))
        }
    }

    async fn scan(
        &self,
        profile: GattProfile,
        _timeout_secs: u64,
    ) -> Result<Vec<ScannedDevice>, GattError> {
        {
            let guard = self.inner.lock().await;
            if let Some(code) = guard.fail_code {
                return Err(GattError::new(
                    code,
                    guard
                        .fail_message
                        .clone()
                        .unwrap_or_else(|| "forced scan failure".to_string()),
                ));
            }
        }
        if self.scan_abort_pending.load(Ordering::SeqCst) {
            self.scan_abort_pending.store(false, Ordering::SeqCst);
            return Ok(Vec::new());
        }
        if self.block_scan_until_abort.load(Ordering::SeqCst) {
            let abort = self.scan_abort.notified();
            tokio::pin!(abort);
            // Register before re-check so Cancel before the hold is retained.
            if self.scan_abort_pending.swap(false, Ordering::SeqCst) {
                return Ok(Vec::new());
            }
            self.scan_holding.store(true, Ordering::SeqCst);
            abort.await;
            self.scan_holding.store(false, Ordering::SeqCst);
            self.scan_abort_pending.store(false, Ordering::SeqCst);
            // Cancel woke this scan — a cached device list is not a completed scan.
            return Ok(Vec::new());
        }
        let guard = self.inner.lock().await;
        let needle = match profile {
            GattProfile::Meshtastic => "6ba1b218",
            GattProfile::Rnode => "6e400001",
            GattProfile::Meshcore | GattProfile::Peer => "",
        };
        Ok(guard
            .devices
            .iter()
            .filter(|d| {
                if needle.is_empty() {
                    true
                } else {
                    d.service_uuids
                        .iter()
                        .any(|u| u.to_ascii_lowercase().contains(needle))
                }
            })
            .cloned()
            .collect())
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
        let mut guard = self.inner.lock().await;
        if let Some(code) = guard.fail_code {
            return Err(GattError::new(
                code,
                guard
                    .fail_message
                    .clone()
                    .unwrap_or_else(|| "forced connect failure".to_string()),
            ));
        }
        if !guard.adapter_ok {
            return Err(GattError::new(
                GattErrorCode::AdapterMissing,
                "no bluetooth adapter",
            ));
        }
        let _ = profile;
        let (tx, rx) = mpsc::unbounded_channel();
        guard.open.insert(key.clone(), tx);
        let mtu = guard.mtu;
        Ok((BackendConnId(key), rx, Some(mtu)))
    }

    async fn write(&self, conn: &BackendConnId, payload: &[u8]) -> Result<(), GattError> {
        let mut guard = self.inner.lock().await;
        if let Some(code) = guard.fail_code {
            return Err(GattError::new(
                code,
                guard
                    .fail_message
                    .clone()
                    .unwrap_or_else(|| "forced write failure".to_string()),
            ));
        }
        if !guard.open.contains_key(&conn.0) {
            return Err(GattError::new(
                GattErrorCode::SessionNotFound,
                "not connected",
            ));
        }
        guard
            .writes
            .entry(conn.0.clone())
            .or_default()
            .push(payload.to_vec());
        Ok(())
    }

    async fn disconnect(&self, conn: &BackendConnId) -> Result<(), GattError> {
        let gate = self.inner.lock().await.disconnect_gate.take();
        self.disconnect_started.notify_one();
        if let Some(gate) = gate {
            gate.notified().await;
        }
        let mut guard = self.inner.lock().await;
        let result = if guard.disconnect_fails {
            Err(GattError::new(
                GattErrorCode::Internal,
                "forced disconnect failure",
            ))
        } else {
            if let Some(tx) = guard.open.remove(&conn.0) {
                let _ = tx.send(BackendEvent::Disconnected {
                    reason: "local_disconnect".into(),
                });
            }
            Ok(())
        };
        if result.is_err() {
            // Match production: free the backend slot even when disconnect fails
            // so same-profile reclaim can open a new connection.
            let _ = guard.open.remove(&conn.0);
        }
        result
    }

    async fn rssi(&self, conn: &BackendConnId) -> Result<i16, GattError> {
        let guard = self.inner.lock().await;
        if guard.open.contains_key(&conn.0) {
            Ok(-55)
        } else {
            Err(GattError::new(
                GattErrorCode::SessionNotFound,
                "not connected",
            ))
        }
    }
}
