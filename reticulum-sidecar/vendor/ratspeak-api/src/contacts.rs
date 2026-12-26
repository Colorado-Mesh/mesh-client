//! Contacts, blocks, contact cards and the peer list.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

crate::commands! {
    ListContacts = "api_contacts" {} -> Vec<Contact>;
    /// `hash` is a 32-character LXMF address; a heard identity hash is saved
    /// as that identity's LXMF address.
    AddContact = "add_contact" { args: AddContactArgs } -> ContactAdded;
    /// What a 32-character hash someone entered addresses: itself, or the LXMF
    /// address of the heard identity it names.
    ResolveLxmfAddress = "resolve_lxmf_address" { input: String } -> ResolvedLxmfAddress;
    ListBlockedContacts = "api_blocked_contacts" {} -> Vec<BlockedContact>;
    BlockContact = "block_contact" { args: BlockContactArgs } -> ContactBlocked;
    UnblockContact = "unblock_contact" { args: UnblockContactArgs } -> ContactUnblocked;
    RemoveContact = "remove_contact" { hash: String } -> ();
    /// Whether a path to each contact is known, by destination hash.
    CheckContactStatus = "check_contact_status" {} -> BTreeMap<String, PathStatus>;
    /// This identity's card, or a contact's when `hash_hex` names one.
    GetContactCard = "api_contact_card" { hash_hex: Option<String> } -> EncodedContactCard;
    ImportContactCard = "import_contact_card" { payload: String } -> EncodedContactCard;
    /// Decode a shared card without saving it.
    PreviewContactCard = "api_preview_contact_card" { payload: String } -> EncodedContactCard;
    /// Every peer heard recently, with what is known about each.
    GetPeersSnapshot = "api_get_peers_snapshot" {} -> Vec<Peer>;
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AddContactArgs {
    pub hash: String,
    #[serde(default)]
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlockContactArgs {
    pub hash: String,
    /// Also blackhole at the transport layer, for the whole node.
    #[serde(default)]
    pub escalate_to_blackhole: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UnblockContactArgs {
    pub hash: String,
    /// Also lift the transport-layer blackhole.
    #[serde(default)]
    pub also_remove_blackhole: bool,
}

/// A saved contact; also the `contacts_update` event's rows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Contact {
    pub hash: String,
    pub display_name: Option<String>,
    pub trust: String,
    pub notes: String,
    pub first_seen: Option<f64>,
    pub last_seen: Option<f64>,
    /// Service aspects heard from this destination.
    pub services: Vec<String>,
    /// `person` or `device`, as the contact's card states it.
    #[serde(default = "default_contact_kind")]
    pub kind: String,
    /// Capabilities the contact's card or replies declared (e.g. `rsnode`).
    #[serde(default)]
    pub caps: Vec<String>,
}

fn default_contact_kind() -> String {
    "person".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ContactAdded {
    pub hash: String,
    pub display_name: Option<String>,
    /// `hash` was entered as the contact's identity hash.
    #[serde(default)]
    pub from_identity: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ResolvedLxmfAddress {
    pub address: String,
    /// The input was a heard identity hash, not an address.
    pub from_identity: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlockedContactRecord {
    pub hash: String,
    pub display_name: String,
    pub blocked_at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlockedContact {
    #[serde(flatten)]
    pub record: BlockedContactRecord,
    /// The transport also drops this identity's traffic.
    pub is_network_blocked: bool,
    /// A network block waits for the contact's first announce.
    pub is_blackhole_pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ContactBlocked {
    pub hash: String,
    pub display_name: String,
    pub blackholed: bool,
    pub blackhole_pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ContactUnblocked {
    pub hash: String,
    pub unblackholed: bool,
    pub pending_cleared: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum PathStatus {
    Known,
    Unknown,
}

/// A contact card and the text that shares it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct EncodedContactCard {
    pub format: String,
    /// Empty when the card was not encoded.
    pub payload: String,
    pub display_name: String,
    pub lxmf_hash: String,
    pub identity_hash: String,
    /// Hex.
    pub public_key: String,
    pub public_key_base64: String,
    /// As the card states it; RSCP1 cards are `person`.
    #[serde(default = "default_contact_kind")]
    pub kind: String,
    #[serde(default)]
    pub caps: Vec<String>,
    /// Whether `kind` is `device`; any other kind reads as a person.
    #[serde(default)]
    pub is_device: bool,
    /// Read from an `lxma://` code: no name, no caps.
    #[serde(default)]
    pub legacy: bool,
    /// The `lxma://` form of the active identity's own card, for other apps' scanners.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_payload: Option<String>,
}

/// A peer heard on the network; also the `peers_updated` event's rows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Peer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signal: Option<PeerSignal>,
    pub hash: String,
    /// Empty until a validated announce names it.
    pub identity_hash: String,
    /// The peer's LXST call destination, when its identity is known.
    pub telephony_hash: Option<String>,
    pub last_seen: Option<f64>,
    pub first_seen: Option<f64>,
    pub display_name: String,
    pub profile_status: String,
    pub is_contact: bool,
    /// Empty for never-seen contacts.
    pub last_interface: String,
    pub services: Vec<String>,
}

/// Peers that changed since the last update.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PeersUpdate {
    pub peers: Vec<Peer>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PeerRemoved {
    pub hash: String,
}

/// Peers a prune batch removed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PeersRemoved {
    pub hashes: Vec<String>,
}

/// The last packet received directly from this peer by a local radio.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PeerSignal {
    pub rssi: f64,
    pub snr: Option<f64>,
    pub at: f64,
    pub interface: String,
}
