//! Opt-in LAN browser access. Administration stays on local Network/CLI clients.

use serde::{Deserialize, Serialize};

crate::commands! {
    GetBrowserAccess = "api_browser_access" {} -> BrowserAccessStatus;
    SetBrowserAccess = "set_browser_access" { settings: BrowserAccessSettings } -> BrowserAccessStatus;
    OpenBrowserPairing = "open_browser_pairing" {} -> BrowserAccessStatus;
    CloseBrowserPairing = "close_browser_pairing" {} -> BrowserAccessStatus;
    ApproveBrowser = "approve_browser" { request_id: String } -> BrowserAccessStatus;
    DenyBrowser = "deny_browser" { request_id: String } -> BrowserAccessStatus;
    RenameBrowser = "rename_browser" { session_id: String, label: String } -> BrowserAccessStatus;
    RevokeBrowser = "revoke_browser" { session_id: String } -> BrowserAccessStatus;
    RevokeAllBrowsers = "revoke_all_browsers" {} -> BrowserAccessStatus;
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum BrowserTransport {
    #[default]
    Https,
    /// Explicitly unencrypted, with separate temporary sessions.
    Http,
    /// A configured HTTPS reverse proxy reaches a loopback-only backend.
    HttpsProxy,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BrowserCertificate {
    #[default]
    Local,
    Provided {
        certificate_path: String,
        private_key_path: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(default, deny_unknown_fields)]
pub struct BrowserAccessSettings {
    pub enabled: bool,
    pub listen_ip: String,
    pub port: u16,
    pub transport: BrowserTransport,
    /// The HTTPS certificate's name, or the exact external proxy origin.
    pub public_address: String,
    pub certificate: BrowserCertificate,
    /// Increment to replace local trust without overwriting earlier keys.
    pub local_certificate_generation: u32,
    /// Development/headless override; installed suites supply their own bundle.
    pub assets_directory: Option<String>,
    /// Explicit acknowledgement that HTTP exposes messages, files and credentials.
    pub insecure_http_acknowledged: bool,
}

impl Default for BrowserAccessSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            listen_ip: "127.0.0.1".into(),
            port: 5050,
            transport: BrowserTransport::Https,
            public_address: String::new(),
            certificate: BrowserCertificate::Local,
            local_certificate_generation: 0,
            assets_directory: None,
            insecure_http_acknowledged: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PendingBrowser {
    pub request_id: String,
    pub comparison_code: String,
    pub label: String,
    pub transport: BrowserTransport,
    pub expires_in_seconds: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PairedBrowser {
    pub session_id: String,
    pub label: String,
    pub transport: BrowserTransport,
    pub idle_seconds: u64,
    pub expires_in_seconds: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BrowserAccessStatus {
    pub available: bool,
    pub settings: BrowserAccessSettings,
    /// Disabled, starting, ready or failed; never reports ready before binding.
    pub listener: String,
    pub address: Option<String>,
    /// Encodes only the public address, never a pairing credential.
    pub address_qr_svg: Option<String>,
    pub error: Option<String>,
    pub certificate_sha256: Option<String>,
    /// Public local trust certificate; private keys never leave the host.
    pub certificate_pem: Option<String>,
    pub pairing_remaining_seconds: u64,
    pub pending: Vec<PendingBrowser>,
    pub browsers: Vec<PairedBrowser>,
}
