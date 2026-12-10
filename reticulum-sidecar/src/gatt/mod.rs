//! App-wide BLE GATT session host (Meshtastic / MeshCore pipes + MAC registry).
//!
//! Owns the LoRa btleplug central within the shared sidecar process.
//! RNode/Peer stacks use separate rsReticulum centrals; Electron coordinates configured addresses.

mod att;
mod backend;
mod error;
mod events;
mod fake;
mod manager;
pub mod pairing;
mod profile;
mod registry;
pub mod windows_pairing;

#[cfg(feature = "gatt-ble")]
mod btleplug_backend;
#[cfg(feature = "gatt-ble")]
mod isolated;
#[cfg(feature = "gatt-ble")]
mod lazy_backend;
#[cfg(all(target_os = "linux", any(feature = "gatt-ble", feature = "gatt-bluez")))]
#[cfg_attr(not(feature = "gatt-ble"), allow(dead_code))]
pub(crate) mod linux_pairing;
#[cfg(all(feature = "gatt-ble", target_os = "windows"))]
mod windows_gatt_session;
#[cfg(all(feature = "gatt-ble", target_os = "windows"))]
mod windows_gatt_uuid_probe;

pub use events::GattSessionEvent;
pub use manager::{GattBackend, GattManager};
pub use profile::GattProfile;

#[cfg(feature = "gatt-ble")]
pub use lazy_backend::LazyBtleplugBackend;

/// Construct the process-wide GATT manager.
#[allow(clippy::unused_async)] // matches the async stack bootstrap API
pub async fn create_gatt_manager() -> std::sync::Arc<GattManager> {
    #[cfg(feature = "gatt-ble")]
    {
        GattManager::new(GattBackend::Btleplug(std::sync::Arc::new(
            LazyBtleplugBackend::new(),
        )))
    }
    #[cfg(not(feature = "gatt-ble"))]
    {
        tracing::info!("gatt: feature gatt-ble disabled");
        GattManager::new(GattBackend::disabled())
    }
}
