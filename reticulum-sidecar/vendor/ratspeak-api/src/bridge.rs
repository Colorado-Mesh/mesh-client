//! Your devices: opening a computer's device page from a paired phone. The
//! computer shares its page and pairs phones; the phone pairs computers and
//! opens their pages. Ratspeak Core's only: none of these are the messenger's.

use serde::{Deserialize, Serialize};

use crate::Secret;

crate::commands! {
    GetBridge = "api_bridge" {} -> BridgeStatus;
    /// Shares this device's page with its paired phones, or stops.
    SetBridgeShare = "set_bridge_share" { enabled: bool } -> BridgeStatus;
    /// Opens a pairing window, sharing the page if it was not: 5 minutes and
    /// approval by hand unless asked otherwise (at most 43,200 minutes).
    OpenBridgePairing = "open_bridge_pairing" { minutes: Option<u32>, approve_automatically: Option<bool> } -> BridgePairingCode;
    CloseBridgePairing = "close_bridge_pairing" {} -> BridgeStatus;
    /// Approves or refuses the phone waiting in the pairing window.
    AnswerBridgePairing = "answer_bridge_pairing" { request_id: String, approve: bool } -> BridgeStatus;
    /// Unpairs a phone and ends its page sessions.
    RemoveBridgePhone = "remove_bridge_phone" { phone_id: String } -> BridgeStatus;
    /// Lets a paired phone change settings from the page ("Can change settings"), or stops it.
    SetBridgePhoneAccess = "set_bridge_phone_access" { phone_id: String, can_change: bool } -> BridgeStatus;
    /// Pairs with the computer a scanned QR code names. Replies once the
    /// computer is reached; `bridge_changed` follows the rest.
    PairBridgeDevice = "pair_bridge_device" { qr: Secret, phone_name: Option<String> } -> BridgeDevicePairingStarted;
    CancelBridgePairing = "cancel_bridge_pairing" { request_id: String } -> BridgeStatus;
    RenameBridgeDevice = "rename_bridge_device" { device_id: String, name: String } -> BridgeStatus;
    RemoveBridgeDevice = "remove_bridge_device" { device_id: String } -> BridgeStatus;
    /// The one-time address that opens a paired computer's page in Safari.
    BridgePageLogin = "bridge_page_login" { device_id: String } -> BridgePageAddress;
}

/// Everything Your devices and Share this device show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgeStatus {
    /// This host may share its page (a computer).
    pub serve_available: bool,
    /// This host may open other devices' pages (the iPhone and iPad tunnel).
    pub client_available: bool,
    /// The page is shared whenever the network runs.
    pub sharing: bool,
    /// The page is reachable now.
    pub serving: bool,
    /// The name phones see for this device.
    pub device_name: String,
    pub pairing: Option<BridgePairingWindow>,
    /// Phones paired with this device.
    pub phones: Vec<BridgePhone>,
    /// Devices this phone opens pages of.
    pub devices: Vec<BridgeDevice>,
    /// A pairing this phone started.
    pub device_pairing: Option<BridgeDevicePairing>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgePairingWindow {
    pub expires_in_seconds: u64,
    pub approve_automatically: bool,
    /// The phone waiting for approval.
    pub pending: Option<BridgePairRequest>,
}

/// A phone that wants to pair; also the `bridge_pair_request` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgePairRequest {
    pub request_id: String,
    pub name: String,
    /// `"482 913"`: the phone shows the same six digits.
    pub comparison_code: String,
    pub expires_in_seconds: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgePhone {
    pub phone_id: String,
    pub name: String,
    /// Unix seconds.
    pub paired_at: u64,
    /// Page sessions open in its Safari.
    pub sessions: usize,
    /// It may change settings from the page; off until turned on here.
    #[serde(default)]
    pub can_change: bool,
    /// What it last did or tried from the page.
    #[serde(default)]
    pub last_action: Option<BridgePhoneAction>,
}

/// A page action, as the computer's own Your phones shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgePhoneAction {
    /// `Paused Diamond`, or `Pause Diamond (refused)`.
    pub text: String,
    /// Unix seconds.
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgeDevice {
    pub device_id: String,
    pub name: String,
    /// Unix seconds.
    pub paired_at: u64,
    /// `ready`, `connected` (a Link is open), `radio_path` (reachable only
    /// over radio, which pages never use; tried again after a while), or
    /// `removed` (the computer no longer has this phone paired).
    pub state: String,
    /// How the last Link reached it, once one has in this run.
    #[serde(default)]
    pub route: Option<BridgeRoute>,
}

/// The path to a paired computer, as the phone last saw it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgeRoute {
    /// The first hop's interface, by its name in Network.
    pub interface: String,
    pub hops: u8,
    /// The first hop is the local network (AutoInterface).
    pub local_network: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgeDevicePairing {
    pub request_id: String,
    /// The computer's name, once it answers.
    pub name: Option<String>,
    pub comparison_code: String,
    /// `pending`, `approved`, `refused`, `expired` or `failed`.
    pub state: String,
    /// What went wrong, for `failed`.
    pub error: Option<String>,
}

/// The QR code a phone scans. It holds the window's secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgePairingCode {
    /// The QR code's text, `rsbridge1:…`.
    pub text: Secret,
    /// The QR code as SVG.
    pub svg: Secret,
    pub expires_in_seconds: u64,
    pub approve_automatically: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgeDevicePairingStarted {
    pub request_id: String,
    /// Six digits, `"482 913"`, to compare with the computer's.
    pub comparison_code: String,
}

/// `http://[address]/login?c=<code>`: works once, for 60 seconds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BridgePageAddress {
    pub url: Secret,
}
