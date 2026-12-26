//! Stable GATT error taxonomy for HTTP/WS and Electron log/UI bridging.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GattErrorCode {
    AdapterMissing,
    /// OS denied Bluetooth access (surfaced when platforms report it).
    #[allow(dead_code)]
    PermissionDenied,
    ScanBusy,
    MacConflict,
    ConnectTimeout,
    GattDiscoverFailed,
    PairingRequired,
    /// OS rejected the pairing PIN / ceremony (wrong PIN, timeout, or refused).
    #[cfg_attr(
        not(any(target_os = "windows", all(target_os = "linux", feature = "gatt-ble"))),
        allow(dead_code)
    )]
    AuthenticationFailed,
    /// Operation is not implemented on this platform (e.g. in-app pairing on macOS).
    Unsupported,
    /// Peer bond was removed mid-session (surfaced when platforms report it).
    #[allow(dead_code)]
    BondRemoved,
    WriteFailed,
    SessionNotFound,
    FeatureDisabled,
    InvalidProfile,
    InvalidAddress,
    Internal,
}

impl GattErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AdapterMissing => "adapter_missing",
            Self::PermissionDenied => "permission_denied",
            Self::ScanBusy => "scan_busy",
            Self::MacConflict => "mac_conflict",
            Self::ConnectTimeout => "connect_timeout",
            Self::GattDiscoverFailed => "gatt_discover_failed",
            Self::PairingRequired => "pairing_required",
            Self::AuthenticationFailed => "authentication_failed",
            Self::Unsupported => "unsupported",
            Self::BondRemoved => "bond_removed",
            Self::WriteFailed => "write_failed",
            Self::SessionNotFound => "session_not_found",
            Self::FeatureDisabled => "feature_disabled",
            Self::InvalidProfile => "invalid_profile",
            Self::InvalidAddress => "invalid_address",
            Self::Internal => "internal",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct GattError {
    pub code: GattErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
}

impl GattError {
    pub fn new(code: GattErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            owner: None,
        }
    }

    pub fn with_owner(mut self, owner: impl Into<String>) -> Self {
        self.owner = Some(owner.into());
        self
    }

    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "ok": false,
            "code": self.code.as_str(),
            "error": self.message,
            "owner": self.owner,
        })
    }
}

impl std::fmt::Display for GattError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for GattError {}

/// BlueZ replaces the adapter object after a controller reset (e.g. hci0 -> hci1). The cached
/// handle then fails with `... on interface "..." doesn't exist`.
pub(crate) fn is_stale_adapter_error(message: &str) -> bool {
    message.contains("doesn't exist")
        && (message.contains("org.bluez.Adapter1")
            || message.contains("org.freedesktop.DBus.Properties"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_snake_case_codes() {
        let err =
            GattError::new(GattErrorCode::MacConflict, "held by meshcore").with_owner("meshcore");
        let v = err.to_json();
        assert_eq!(v["code"], "mac_conflict");
        assert_eq!(v["owner"], "meshcore");
        assert_eq!(v["ok"], false);
    }

    #[test]
    fn all_codes_have_stable_strings() {
        let codes = [
            GattErrorCode::AdapterMissing,
            GattErrorCode::PermissionDenied,
            GattErrorCode::ScanBusy,
            GattErrorCode::MacConflict,
            GattErrorCode::ConnectTimeout,
            GattErrorCode::GattDiscoverFailed,
            GattErrorCode::PairingRequired,
            GattErrorCode::AuthenticationFailed,
            GattErrorCode::Unsupported,
            GattErrorCode::BondRemoved,
            GattErrorCode::WriteFailed,
            GattErrorCode::SessionNotFound,
            GattErrorCode::FeatureDisabled,
            GattErrorCode::InvalidProfile,
            GattErrorCode::InvalidAddress,
            GattErrorCode::Internal,
        ];
        for code in codes {
            assert!(!code.as_str().is_empty(), "{:?}", code.as_str());
            assert!(!code.as_str().contains(' '));
        }
    }
}
