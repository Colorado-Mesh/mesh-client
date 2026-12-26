//! Platform dispatch for in-app BLE pairing (`/api/v1/gatt/pair*`).
//!
//! - Windows: WinRT custom pairing (`windows_pairing.rs`).
//! - Linux + `gatt-ble`: BlueZ over D-Bus via `bluer` (`linux_pairing.rs`).
//! - Linux without `gatt-ble` (stub build, no `libdbus-1-dev`): `FeatureDisabled`.
//! - macOS / other: `Unsupported` (CoreBluetooth shows its own pairing dialog).

pub use super::windows_pairing::PairState;

#[cfg(all(target_os = "linux", feature = "gatt-ble"))]
pub use super::linux_pairing::{cancel_finished, pair_state, pair_with_pin, submit_pin, unpair};

#[cfg(not(target_os = "linux"))]
pub use super::windows_pairing::{pair_state, unpair};

/// `attempt` only matters to the Linux agent; WinRT takes the PIN with the request.
#[cfg(not(target_os = "linux"))]
pub async fn pair_with_pin<H: Send + 'static>(
    address: &str,
    pin: &str,
    _attempt: &str,
    hold: H,
) -> Result<(), super::error::GattError> {
    super::windows_pairing::pair_with_pin(address, pin, hold).await
}

#[cfg(not(target_os = "linux"))]
#[allow(clippy::unused_async)]
pub async fn cancel_finished(_address: &str, _attempt: &str) {}

/// Only the Linux agent can wait for a PIN; elsewhere it is sent with the pair request.
#[cfg(not(target_os = "linux"))]
pub fn submit_pin(
    _address: &str,
    _pin: &str,
    _attempt: &str,
) -> Result<(), super::error::GattError> {
    Err(super::error::GattError::new(
        super::error::GattErrorCode::Unsupported,
        "interactive PIN entry is only used on Linux",
    ))
}

#[cfg(all(target_os = "linux", not(feature = "gatt-ble")))]
mod disabled {
    use super::PairState;
    use crate::gatt::error::{GattError, GattErrorCode};

    fn feature_disabled() -> GattError {
        GattError::new(
            GattErrorCode::FeatureDisabled,
            "in-app Bluetooth pairing needs a sidecar built with the gatt-ble feature",
        )
    }

    #[allow(clippy::unused_async)] // mirrors the async pairing API
    pub async fn pair_state(_address: &str) -> Result<PairState, GattError> {
        Err(feature_disabled())
    }

    #[allow(clippy::unused_async)]
    pub async fn pair_with_pin<H: Send + 'static>(
        _address: &str,
        _pin: &str,
        _attempt: &str,
        _hold: H,
    ) -> Result<(), GattError> {
        Err(feature_disabled())
    }

    pub fn submit_pin(_address: &str, _pin: &str, _attempt: &str) -> Result<(), GattError> {
        Err(feature_disabled())
    }

    #[allow(clippy::unused_async)]
    pub async fn cancel_finished(_address: &str, _attempt: &str) {}

    #[allow(clippy::unused_async)]
    pub async fn unpair<H: Send + 'static>(_address: &str, _hold: H) -> Result<(), GattError> {
        Err(feature_disabled())
    }
}

#[cfg(all(target_os = "linux", not(feature = "gatt-ble")))]
pub use disabled::{cancel_finished, pair_state, pair_with_pin, submit_pin, unpair};

#[cfg(all(test, target_os = "linux", not(feature = "gatt-ble")))]
mod tests {
    use super::*;
    use crate::gatt::error::GattErrorCode;

    #[tokio::test]
    async fn stub_linux_build_reports_feature_disabled() {
        let addr = "ef:4f:4f:1c:23:73";
        assert_eq!(
            pair_state(addr).await.expect_err("disabled").code,
            GattErrorCode::FeatureDisabled
        );
        assert_eq!(
            pair_with_pin(addr, "123456", "", ())
                .await
                .expect_err("disabled")
                .code,
            GattErrorCode::FeatureDisabled
        );
        assert_eq!(
            unpair(addr, ()).await.expect_err("disabled").code,
            GattErrorCode::FeatureDisabled
        );
    }
}
