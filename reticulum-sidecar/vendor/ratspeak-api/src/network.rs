//! The network: propagation nodes and stamps, announces, paths, the
//! blocklist, who runs the instance, and live stats.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::interfaces::{BlePeerState, InterfaceStatsList, RadioBattery};
use crate::{Ack, Secret};

crate::commands! {
    GetPropagation = "api_propagation" {} -> PropagationStatus;
    ListPropagationNodes = "api_propagation_nodes" {} -> Vec<PropagationNode>;
    RefreshPropagationNodes = "refresh_propagation_nodes" {} -> RefreshOutcome;
    RetryDeferredPropagation = "retry_deferred_propagation" {} -> Ack;
    SetPropagationMode = "set_propagation_mode" {
        mode: String,
        favor_static: Option<bool>,
    } -> PropagationStatus;
    SetPropagationNode = "set_propagation_node" { hash: String } -> PropagationStatus;
    SetStampSettings = "set_stamp_settings" { args: StampSettingsArgs } -> PropagationStatus;
    /// Fetch waiting messages from the propagation node now.
    SyncPropagation = "sync_propagation" {} -> SyncOutcome;
    TriggerAnnounce = "trigger_announce" {} -> AnnounceOutcome;
    /// Host an offline inbox for others.
    SetPropagationHosting = "set_propagation_hosting" {
        args: PropagationHostingArgs,
    } -> PropagationStatus;
    /// Migrate this identity's relay store offline, then restart messaging.
    RecoverPropagationHost = "recover_propagation_host" {
        args: PropagationRecoveryArgs,
    } -> PropagationRecovery;

    /// Announces heard this session, oldest first.
    GetAnnounces = "api_announces" {} -> Vec<AnnounceReceived>;

    /// The transport's blocklist, newest first.
    ListBlackholes = "api_network_blackhole" {} -> Blocklist;
    /// Lift every block the transport made itself; manual blocks stay.
    ClearSystemBlackholes = "clear_system_blackholes" {} -> BlackholesCleared;
    /// Lift manual blocks that no known announce backs.
    PurgeUnverifiedBlackholes = "purge_unverified_blackholes" {} -> BlackholesPurged;

    GetNetworkOwnership = "api_network_ownership" {} -> OwnershipSnapshot;
    SetNetworkOwnership = "set_network_ownership" { args: NetworkRequest } -> OwnershipSnapshot;
    /// Check an existing instance without switching to it. Developer mode.
    TestSharedInstance = "test_shared_instance" { args: NetworkRequest } -> InstanceTest;
    /// The shared instance's access file, its key included. Developer mode;
    /// takes the active identity's passcode when it has one, otherwise
    /// `confirmed`.
    ExportSharedAccess = "export_shared_access" {
        passcode: Option<Secret>,
        confirmed: Option<bool>,
    } -> Secret;
    /// Read an access file another app exported. Developer mode.
    ImportSharedAccess = "import_shared_access" { content: Secret } -> SharedAccess;
    /// Byte counters sampled while the host runs, oldest first, for traffic graphs.
    GetTrafficHistory = "api_traffic_history" {} -> TrafficHistory;
    /// Every known path, by destination, at the revision `path_index_delta` builds on.
    GetPathIndex = "get_path_index" {} -> PathIndex;
    /// The connections and their states in brief, as `network_status` sends
    /// them. The browser scope gets it once that scope lands.
    GetNetworkStatus = "api_network_status" {} -> NetworkStatus;

    /// Discovery, shared block lists, and reachability checks.
    GetNetworkIdentity = "api_network_identity" {} -> NetworkIdentity;
    CreateNetworkIdentity = "create_network_identity" {} -> NetworkIdentity;
    ImportNetworkIdentity = "import_network_identity" { args: ImportNetworkIdentityArgs } -> NetworkIdentity;
    ExportNetworkIdentity = "export_network_identity" {
        passcode: Option<Secret>, confirmed: Option<bool>,
    } -> NetworkIdentityExport;
    RemoveNetworkIdentity = "remove_network_identity" {} -> NetworkIdentity;
    GetNetworkSettings = "api_network_settings" {} -> NetworkSettings;
    /// Saves, then restarts the network once when a start-time key changed.
    SetNetworkSettings = "set_network_settings" { args: NetworkSettings } -> NetworkSettings;
    /// What a network restart would drop now, for the confirm.
    GetRestartImpact = "api_restart_impact" {} -> RestartImpact;
    /// Servers and radios others publish, newest first.
    ListDiscoveredInterfaces = "api_discovered_interfaces" {} -> DiscoveredInterfaces;
    /// Adds a client of the matching kind for a discovered server.
    ConnectDiscoveredInterface = "connect_discovered_interface" { id: String } -> crate::interfaces::InterfaceQueued;
    /// Saves a connection Join automatically made, under its own name.
    KeepJoinedInterface = "keep_joined_interface" { name: String } -> crate::interfaces::InterfaceQueued;
    /// Publishes a server or radio through discovery, then restarts the network.
    SetInterfacePublishing = "set_interface_publishing" { args: InterfacePublishingArgs } -> Ack;
    /// The hosted Offline Inbox's storage and peering.
    SetPropagationHostingOptions = "set_propagation_hosting_options" {
        args: PropagationHostingOptions,
    } -> PropagationStatus;
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkSettings {
    /// Listen for interfaces others publish (`discover_interfaces`).
    #[serde(default)]
    pub discover: bool,
    /// Discovered Backbone servers to keep joined; 0 is off.
    #[serde(default)]
    pub autojoin: u8,
    /// Join announcements from implementations outside the trusted list.
    #[serde(default)]
    pub autoconnect_unknown_implementations: bool,
    /// Retired: Reticulum 1.6.2 always requires valid announce, path request
    /// and link request stamps. Hosts report it on and ignore what is set.
    #[serde(default)]
    pub require_stamps: bool,
    /// Disable Reticulum's default link MTU discovery.
    #[serde(default)]
    pub link_mtu_discovery_off: bool,
    /// Accept discoveries from trusted publishers and this device's own network only.
    #[serde(default)]
    pub trusted_only: bool,
    /// Publisher identity hashes, 32 hex characters each.
    #[serde(default)]
    pub trusted_publishers: Vec<String>,
    /// Transport identities whose block lists are merged (`blackhole_sources`).
    #[serde(default)]
    pub block_list_sources: Vec<String>,
    /// `respond_to_probes`. Developer mode.
    #[serde(default)]
    pub answer_probes: bool,
    #[serde(flatten)]
    pub other: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RestartImpact {
    /// The peer of a call in progress.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<String>,
    /// Devices connected to this host's servers.
    pub clients: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiscoveredInterfaces {
    /// Discovery is running.
    pub enabled: bool,
    pub entries: Vec<DiscoveredEntry>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiscoveredEntry {
    /// The discovery hash, hex.
    pub id: String,
    pub name: String,
    /// `backbone`, `tcp`, `radio`, `i2p`, or the published type.
    pub kind: String,
    /// `available` (heard within 24 h), `unknown` (3 days), or `stale`.
    pub status: String,
    pub hops: u8,
    /// Unix seconds.
    pub last_heard: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latitude: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub longitude: Option<f64>,
    /// The publisher's identity hash, hex.
    pub publisher: String,
    /// Radios: Hz.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frequency: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bandwidth: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spreading_factor: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coding_rate: Option<u8>,
    /// It publishes a private network name and passphrase.
    pub private_network: bool,
    /// Announced under this device's private-network identity.
    #[serde(default)]
    pub own_network: bool,
    /// The publisher relays traffic.
    pub transport: bool,
    /// Join automatically is connected to it now.
    pub joined: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joined_interface: Option<String>,
    /// A saved connection already points at it.
    pub added: bool,
    /// Connect can add it: a server with an address this device can reach.
    pub connectable: bool,
    #[serde(default)]
    pub stamp_value: f64,
    #[serde(default)]
    pub heard_count: u64,
    #[serde(default)]
    pub trusted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfacePublishingArgs {
    /// A TCP server, Backbone server, or radio.
    pub name: String,
    pub enabled: bool,
    /// Servers: the public address or domain others connect to. Required for servers.
    #[serde(default)]
    pub reachable_on: Option<String>,
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
    /// Include the private network's name and passphrase.
    #[serde(default)]
    pub publish_ifac: bool,
    /// Encrypt discovery with the installed network identity; absent preserves it.
    #[serde(default)]
    pub discovery_encrypt: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationHostingOptions {
    /// Message storage limit, megabytes.
    pub storage_mb: u32,
    /// Peer with other inboxes automatically.
    pub autopeer: bool,
    /// Inbox destination hashes always synced with.
    #[serde(default)]
    pub chosen_peers: Vec<String>,
    /// Sync only with `chosen_peers`.
    #[serde(default)]
    pub chosen_only: bool,
}

impl Default for PropagationHostingOptions {
    fn default() -> Self {
        Self {
            storage_mb: 500,
            autopeer: true,
            chosen_peers: Vec::new(),
            chosen_only: false,
        }
    }
}

/// Up to the last 15 minutes of byte counters, one sample per poll at most every 5 s.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TrafficHistory {
    pub samples: Vec<TrafficSample>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TrafficSample {
    /// Unix seconds.
    pub timestamp: f64,
    /// Each interface's counters, as `interface_stats` names them.
    pub interfaces: Vec<TrafficCounters>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TrafficCounters {
    pub name: String,
    pub rxb: u64,
    pub txb: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationHostingArgs {
    #[serde(default)]
    pub enabled: bool,
    /// Keeps the current cost when absent.
    #[serde(default)]
    pub stamp_cost: Option<u8>,
    /// Exact cost on the 1/256 grid; wins over `stamp_cost`. The host clamps it to its range.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stamp_cost_exact: Option<f64>,
    /// Stamp tolerance in whole steps, 0 to 6; keeps the current one when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stamp_flex: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationRecoveryArgs {
    /// The active identity's hash.
    pub identity: String,
    /// The user stopped every other writer to the store.
    pub supervisor_writers_stopped: bool,
    /// A trusted recovery manifest and its approved SHA-256; both or neither.
    #[serde(default)]
    pub manifest_path: Option<String>,
    #[serde(default)]
    pub approved_manifest_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StampSettingsArgs {
    #[serde(default)]
    pub enforce: bool,
    pub required_cost: Option<u8>,
    /// Exact cost on the 1/256 grid, 0 to 100; wins over `required_cost`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_cost_exact: Option<f64>,
}

/// The Offline Inbox: the client's node and transfers, and this host's own
/// node. Also the `propagation_update` event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationStatus {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_node: Option<PropagationNode>,
    #[serde(default)]
    pub network_available: Option<bool>,
    pub enabled: bool,
    pub node_hash: Option<String>,
    /// Same as `node_hash`.
    pub propagation_node: Option<String>,
    pub connected: bool,
    pub message_count: usize,
    /// Absent while LXMF is down.
    #[serde(flatten)]
    pub client: Option<PropagationClientStatus>,
    pub mode: String,
    pub favor_static: bool,
    pub auto_active_node: Option<String>,
    pub awaiting_discovery: bool,
    pub static_nodes_known: usize,
    pub pn_parse_failures: u64,
    pub hosting_enabled: bool,
    pub hosting_requested: bool,
    pub hosting_status: Option<PropagationHostStatus>,
    pub local_node_hash: Option<String>,
    pub local_node_message_count: usize,
    /// The hosted inbox's cost, rounded up.
    pub local_node_stamp_cost: u8,
    /// The hosted inbox's exact cost. Absent from hosts before decimal costs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_node_stamp_cost_exact: Option<f64>,
    /// The hosted inbox's stamp tolerance. Absent from hosts before decimal costs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_node_stamp_flex: Option<f64>,
    pub enforce_stamps: bool,
    /// The inbound message cost, rounded up.
    pub required_stamp_cost: u8,
    /// The exact inbound message cost. Absent from hosts before decimal costs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_stamp_cost_exact: Option<f64>,
    #[serde(default)]
    pub hosting_options: PropagationHostingOptions,
    /// Bytes the hosted inbox stores now.
    #[serde(default)]
    pub local_node_storage_bytes: u64,
}

/// The LXMF client's sync, transfer and admission state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationClientStatus {
    pub sync_state: String,
    pub client_state: String,
    pub transfer_progress: Option<f64>,
    pub transfer_size: Option<usize>,
    pub transfer_result: Option<usize>,
    pub downloaded_count: usize,
    pub committed_count: usize,
    pub duplicate_count: usize,
    pub policy_discarded_count: usize,
    pub user_deleted_count: usize,
    pub rejected_count: usize,
    pub retryable_count: usize,
    pub suppressed_count: usize,
    pub deferred_count: usize,
    pub next_retry: Option<u64>,
    pub suppression_records: usize,
    pub suppression_capacity: usize,
    pub suppression_full: bool,
    pub admission_paused: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum PropagationHostReadiness {
    #[default]
    Disabled,
    Opening,
    MigrationRequired,
    Recovering,
    Ready,
    Unavailable,
}

/// A propagation node this host knows of, announced or from Ratspeak's static
/// bundle, and how reaching it has gone. The default is a node not yet heard.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationNode {
    pub hash: String,
    pub display_name: String,
    pub hops: Option<u8>,
    /// Whole work units required by the announce, rounded up. Auto skips a node without a cost.
    pub stamp_cost: Option<u8>,
    /// Whole kilobytes, for clients built before fractional limits.
    pub transfer_limit_kb: Option<u64>,
    /// Exact cost from the announce. The legacy cost rounds up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advertised_stamp_cost: Option<f64>,
    /// Exact transfer limit from the announce, in decimal kilobytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advertised_transfer_limit_kb: Option<f64>,
    /// When the last announce arrived; 0 until then.
    pub last_seen: f64,
    pub node_state: NodeState,
    /// In Ratspeak's static bundle.
    #[serde(rename = "static")]
    pub is_static: bool,
    pub region: Option<String>,
    pub role: Option<String>,
    pub priority: Option<u16>,
    pub static_status: ProbeStatus,
    pub path_status: RelayPathStatus,
    pub transaction_status: RelayTransaction,
    pub last_probe: Option<f64>,
    pub last_success: Option<f64>,
    pub last_path_success: Option<f64>,
    pub last_deposit_success: Option<f64>,
    pub last_sync_success: Option<f64>,
    /// Auto mode leaves the node alone until then.
    pub backoff_until: Option<f64>,
    pub failure_count: u64,
    pub last_failure_reason: Option<String>,
}

/// What the node's announce says about it; `Known` once a path proves it
/// without an announce.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum NodeState {
    #[default]
    Bootstrap,
    Enabled,
    Disabled,
    Known,
}

/// A static node's path probe.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ProbeStatus {
    #[default]
    Unknown,
    Probing,
    Failed,
    Reachable,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum RelayPathStatus {
    #[default]
    Unknown,
    Probing,
    Missing,
    Failed,
    Reachable,
}

/// The last deposit or sync through the node.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum RelayTransaction {
    #[default]
    Unknown,
    DepositOk,
    SyncOk,
    Failed,
}

/// This host's own propagation node.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationHostStatus {
    pub identity: String,
    pub generation: u64,
    pub readiness: PropagationHostReadiness,
    pub reason: Option<String>,
    pub quarantined_files: usize,
    pub quarantined_bytes: u64,
    pub quarantine_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RefreshOutcome {
    Sent { count: usize },
    Throttled,
    Offline,
}

/// A sync request's result; also the `propagation_sync_result` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SyncOutcome {
    pub ok: bool,
    pub success: bool,
    pub started: bool,
    pub downloaded: u64,
    pub message: String,
    /// Set on failure, with `message`'s text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AnnounceOutcome {
    pub success: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AnnounceRefusal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Set when the announce was accepted.
    #[serde(flatten)]
    pub accepted: Option<AnnounceAccepted>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AnnounceRefusal {
    NotReady,
    NoInterfaces,
    Busy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AnnounceAccepted {
    /// Always zero; kept for older apps.
    pub queued: u64,
    /// Always zero; kept for older apps.
    pub packets: u64,
    pub disposition: AnnounceDisposition,
    pub correlation_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AnnounceDisposition {
    Queued,
    AlreadyQueued,
    Deferred,
}

/// Propagation nodes are being asked for their status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RefreshStarted {
    pub count: usize,
}

/// A destination announced itself for the first time this session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AnnounceReceived {
    pub hash: String,
    pub display_name: String,
    pub status: String,
    pub timestamp: f64,
    /// Unknown for a destination restored without its last announce facts.
    pub hops: Option<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AnnouncesCleared {
    pub recent_cleared: i64,
    pub peers_cleared: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PathsCleared {
    pub cleared: i64,
}

/// What recovering a relay store set aside and imported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PropagationRecovery {
    pub quarantined_files: usize,
    pub quarantined_bytes: u64,
    pub quarantine_reason: String,
    pub imported: usize,
    pub already_present: usize,
}

/// The transport's blocklist, newest first.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Blocklist {
    pub entries: Vec<BlackholeEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlackholesCleared {
    pub cleared: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlackholesPurged {
    pub purged: i64,
}

/// An identity the transport drops traffic from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlackholeEntry {
    pub hash: String,
    pub reason: String,
    pub created: f64,
    /// Seconds left; none when it never expires.
    pub expires_in: Option<f64>,
    /// An announce backs this identity.
    pub verified: bool,
}

/// The blocklist changed: the full list, or the one entry that changed.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlackholeUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entries: Option<Vec<BlackholeEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_hash: Option<String>,
    /// A destination whose pending block took effect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub promoted: Option<String>,
}

/// A block waiting for a contact's announce took effect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlackholePromoted {
    pub dest_hash: String,
    pub identity_hash: String,
    pub identity_id: String,
}

/// Progress of a long node operation, such as flashing an RNode.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NodeOperationStatus {
    pub operation: String,
    pub node: String,
    pub step: String,
    pub done: bool,
    pub error: Option<String>,
    pub timestamp: f64,
}

/// Who runs the Reticulum instance this host uses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Ownership {
    /// This host runs its own instance.
    Managed,
    /// This host joins an instance another app runs.
    Existing,
}

/// Where a shared instance listens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "carrier", rename_all = "snake_case", deny_unknown_fields)]
pub enum LocalEndpoint {
    Tcp { packet_port: u16, control_port: u16 },
    Unix { instance_name: String },
}

/// The instance this host uses and how it is doing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct OwnershipSnapshot {
    pub mode: Ownership,
    /// A managed instance others may join.
    pub share: bool,
    pub endpoint: Option<LocalEndpoint>,
    /// A choice is saved; otherwise the host uses its default.
    pub configured: bool,
    pub credential_saved: bool,
    pub status: InstanceStatus,
    pub error: Option<String>,
    pub local_interfaces_allowed: bool,
    pub unix_supported: bool,
    pub startup_stage: String,
    /// Configured interfaces that could not start.
    pub warnings: Vec<InterfaceWarning>,
}

/// Who should run the instance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NetworkRequest {
    pub mode: Ownership,
    #[serde(default)]
    pub share: bool,
    #[serde(default)]
    pub endpoint: Option<LocalEndpoint>,
    /// The existing instance's RPC key, in hex.
    #[serde(default)]
    pub rpc_key: Option<Secret>,
}

/// An existing instance answered; nothing changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InstanceTest {
    pub status: InstanceStatus,
    pub message: String,
}

/// A shared instance's endpoint and key, from an exported access file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SharedAccess {
    pub endpoint: LocalEndpoint,
    /// Hex.
    pub rpc_key: Secret,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum InstanceStatus {
    Ready,
    Reconnecting,
    AuthenticationRejected,
    ControlUnavailable,
    Stopped,
    /// Joined through a shared instance configured outside Ratspeak.
    LegacyClient,
    /// No instance is running.
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceWarning {
    pub interface: String,
    pub message: String,
}

/// The network's live state, refreshed on every poll.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct StatsSnapshot {
    #[serde(default)]
    pub last_announce_at: Option<f64>,
    pub timestamp: f64,
    /// An interface is online and the instance is ready.
    pub connected: bool,
    /// Absent until the first full poll.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_ownership: Option<OwnershipSnapshot>,
    pub interface_stats: InterfaceStatsList,
    /// The newest paths, at most a bounded number.
    pub path_table: Vec<PathRow>,
    /// The path index's revision now; a client whose index differs reads
    /// `get_path_index` again.
    pub path_index_revision: u64,
    pub path_table_total: usize,
    pub path_table_truncated: bool,
    pub link_count: i64,
}

/// What the messenger needs of the network: whether it is up, and the path
/// index's revision. The full `StatsSnapshot` is the network app's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkReach {
    /// An interface is online and the instance is ready.
    pub connected: bool,
    /// As in `StatsSnapshot`.
    pub path_index_revision: u64,
}

/// Every known path, by destination. Revisions never repeat, even across
/// host restarts and identity sessions.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PathIndex {
    pub revision: u64,
    pub entries: BTreeMap<String, PathEntry>,
}

/// The path index's change from `base` to `revision`. A client applies it
/// only to an index at `base`; otherwise it reads `get_path_index`. Sent to a
/// kind of app only while one of its windows is visible.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PathIndexDelta {
    pub base: u64,
    pub revision: u64,
    /// New and changed paths.
    pub upsert: BTreeMap<String, PathEntry>,
    /// Destinations whose path is gone.
    pub remove: Vec<String>,
}

impl PathIndex {
    /// Apply `delta` when it builds on this revision; `false` means read the
    /// index again.
    pub fn apply(&mut self, delta: &PathIndexDelta) -> bool {
        if delta.base != self.revision {
            return false;
        }
        for hash in &delta.remove {
            self.entries.remove(hash);
        }
        self.entries.extend(
            delta
                .upsert
                .iter()
                .map(|(hash, path)| (hash.clone(), path.clone())),
        );
        self.revision = delta.revision;
        true
    }
}

/// The presence announce's stamp: `idle` before an identity's network
/// starts, `working` while a stamp is still being made, else `ready`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AnnounceStampStatus {
    pub state: AnnounceStampState,
    /// How long the current stamp has been in the making.
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AnnounceStampState {
    #[default]
    Idle,
    Working,
    Ready,
}

/// A presence announce left this device.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AnnounceSent {
    /// Unix seconds.
    pub at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PathRow {
    pub hash: String,
    #[serde(flatten)]
    pub path: PathEntry,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PathEntry {
    /// The next hop, when the destination is not a direct neighbour.
    pub via: Option<String>,
    pub hops: u8,
    pub expires: f64,
    pub timestamp: f64,
    pub interface: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_path_delta_applies_only_to_the_index_it_builds_on() {
        let path = |hops| PathEntry {
            via: None,
            hops,
            expires: 1.0,
            timestamp: 1.0,
            interface: "TCP".into(),
        };
        let mut index = PathIndex {
            revision: 7,
            entries: [("aa".into(), path(1)), ("bb".into(), path(2))].into(),
        };
        let delta = PathIndexDelta {
            base: 7,
            revision: 9,
            upsert: [("aa".into(), path(3)), ("cc".into(), path(1))].into(),
            remove: vec!["bb".into()],
        };
        assert!(!index.clone().apply(&PathIndexDelta {
            base: 6,
            ..delta.clone()
        }));
        assert!(index.apply(&delta));
        assert_eq!(index.revision, 9);
        assert_eq!(
            index.entries,
            [("aa".into(), path(3)), ("cc".into(), path(1))].into()
        );
        // The same delta again is stale.
        assert!(!index.apply(&delta));
        assert_eq!(
            serde_json::to_value(&delta).unwrap()["remove"],
            json!(["bb"])
        );
    }

    #[test]
    fn ownership_requests_hide_their_key_and_refuse_extra_fields() {
        let request: NetworkRequest = serde_json::from_value(json!({
            "mode": "existing",
            "endpoint": {"carrier": "tcp", "packet_port": 37428, "control_port": 37429},
            "rpc_key": "c0ffee",
        }))
        .unwrap();
        assert_eq!(request.rpc_key.as_ref().map(Secret::expose), Some("c0ffee"));
        assert!(!format!("{request:?}").contains("c0ffee"));
        assert!(
            serde_json::from_value::<NetworkRequest>(json!({"mode": "managed", "host": "x"}))
                .is_err()
        );
    }

    fn status(client: Option<PropagationClientStatus>) -> PropagationStatus {
        PropagationStatus {
            active_node: None,
            network_available: None,
            enabled: false,
            node_hash: None,
            propagation_node: None,
            connected: false,
            message_count: 0,
            client,
            mode: "auto".into(),
            favor_static: true,
            auto_active_node: None,
            awaiting_discovery: true,
            static_nodes_known: 0,
            pn_parse_failures: 0,
            hosting_enabled: false,
            hosting_requested: false,
            hosting_status: Some(PropagationHostStatus::default()),
            local_node_hash: None,
            local_node_message_count: 0,
            local_node_stamp_cost: 0,
            local_node_stamp_cost_exact: None,
            local_node_stamp_flex: None,
            enforce_stamps: false,
            required_stamp_cost: 0,
            required_stamp_cost_exact: None,
            hosting_options: PropagationHostingOptions::default(),
            local_node_storage_bytes: 0,
        }
    }

    #[test]
    fn client_state_is_absent_while_lxmf_is_down() {
        let down = serde_json::to_value(status(None)).unwrap();
        assert!(down.get("sync_state").is_none());
        assert!(down.get("downloaded_count").is_none());
        assert_eq!(down["hosting_status"]["readiness"], "disabled");

        let client = PropagationClientStatus {
            sync_state: "disabled".into(),
            client_state: "none".into(),
            transfer_progress: None,
            transfer_size: None,
            transfer_result: None,
            downloaded_count: 2,
            committed_count: 2,
            duplicate_count: 0,
            policy_discarded_count: 0,
            user_deleted_count: 0,
            rejected_count: 0,
            retryable_count: 0,
            suppressed_count: 0,
            deferred_count: 0,
            next_retry: None,
            suppression_records: 0,
            suppression_capacity: 0,
            suppression_full: false,
            admission_paused: false,
        };
        let up = status(Some(client));
        let wire = serde_json::to_value(&up).unwrap();
        assert_eq!(wire["sync_state"], "disabled");
        assert_eq!(wire["downloaded_count"], 2);
        assert_eq!(
            serde_json::from_value::<PropagationStatus>(wire).unwrap(),
            up
        );
    }

    #[test]
    fn a_node_not_yet_heard_names_every_field() {
        let node = PropagationNode {
            hash: "aa".into(),
            is_static: true,
            ..PropagationNode::default()
        };
        let wire = serde_json::to_value(&node).unwrap();
        assert_eq!(wire["static"], true);
        assert_eq!(wire["node_state"], "bootstrap");
        assert_eq!(wire["path_status"], "unknown");
        assert_eq!(wire["transaction_status"], "unknown");
        assert!(wire["hops"].is_null() && wire["backoff_until"].is_null());
        assert_eq!(wire.as_object().unwrap().len(), 22);
        assert_eq!(
            serde_json::from_value::<PropagationNode>(wire).unwrap(),
            node
        );
        assert_eq!(
            serde_json::to_value(RelayTransaction::DepositOk).unwrap(),
            json!("deposit_ok")
        );
    }

    #[test]
    fn announce_details_follow_the_outcome() {
        let refused = AnnounceOutcome {
            success: false,
            error: Some(AnnounceRefusal::NoInterfaces),
            message: None,
            accepted: None,
        };
        let wire = json!({"success": false, "error": "no_interfaces"});
        assert_eq!(serde_json::to_value(&refused).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<AnnounceOutcome>(wire).unwrap(),
            refused
        );

        let accepted = AnnounceOutcome {
            success: true,
            error: None,
            message: None,
            accepted: Some(AnnounceAccepted {
                queued: 0,
                packets: 0,
                disposition: AnnounceDisposition::AlreadyQueued,
                correlation_id: "7".into(),
            }),
        };
        let wire = json!({
            "success": true, "queued": 0, "packets": 0,
            "disposition": "already_queued", "correlation_id": "7",
        });
        assert_eq!(serde_json::to_value(&accepted).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<AnnounceOutcome>(wire).unwrap(),
            accepted
        );
        assert_eq!(
            serde_json::to_value(RefreshOutcome::Sent { count: 3 }).unwrap(),
            json!({"kind": "sent", "count": 3})
        );
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkIdentity {
    pub exists: bool,
    pub hash: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ImportNetworkIdentityArgs {
    pub data_base64: Option<Secret>,
    pub text: Option<Secret>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkIdentityExport {
    pub file_name: String,
    pub data_base64: Secret,
    pub qr_text: Secret,
    pub hash: String,
}

/// The network in brief, for an app that shows status and switches but no
/// configuration: each way of connecting with its connections, Bluetooth
/// Peer, pause, the last announce, and reach. Servers this device hosts are
/// left out of `ways`, and out of `paused_count` unless Ratspeak Core's Pause
/// all paused them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkStatus {
    /// Some connection is up, as `network_reach` says.
    pub connected: bool,
    /// Peers with a path now.
    pub reach_count: u64,
    /// Unix seconds of this identity's last announce.
    pub last_announce_at: Option<f64>,
    pub paused_all: bool,
    pub paused_count: usize,
    /// In the order `tcp`, `ble`, `local`, `lora`; a way with no connection
    /// is left out, but for Bluetooth Peer and Local Network while available.
    pub ways: Vec<NetworkWay>,
    pub ble: BluetoothPeerStatus,
    pub local: LocalNetworkStatus,
    /// Each running interface's type by name, a spawned one (a hosted
    /// server's client, a Local Network peer) under its listener's: what a
    /// path's `interface` names. Hosted servers show here as `tcp_server`
    /// or `backbone_server`.
    #[serde(default)]
    pub interface_types: BTreeMap<String, String>,
    /// `off` from the offline host, while Ratspeak Core is off (API 1.1);
    /// absent from a full host.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub core: Option<CoreState>,
}

/// Ratspeak Core's state, as the offline host reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CoreState {
    Off,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkWay {
    pub kind: WayKind,
    pub items: Vec<WayItem>,
}

/// Internet (TCP and Backbone clients), Bluetooth Peer, Local Network, Radio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WayKind {
    Tcp,
    Ble,
    Local,
    Lora,
}

/// One connection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WayItem {
    /// The connection's name; stable while it exists.
    pub id: String,
    /// What `pause_interface` and `resume_interface` take: `tcp_client`,
    /// `backbone_client`, `rnode`, `auto` or `ble_peer`.
    pub iface_type: String,
    pub name: String,
    /// An official or listed public server, such as `ratspeak-ruby`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_server_id: Option<String>,
    pub state: WayState,
    /// Why it is not up: `refused`, `timed_out`, `dns`, `unreachable`,
    /// `closed_by_peer`, `other`, `blocked`, `unverified`, `bluetooth_off`,
    /// `permission`, `multicast`, `usb`, `wifi` (Local Network waits for Wi-Fi
    /// or Ethernet) or `start`. None while it is starting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trouble_code: Option<String>,
    /// The host's own words for the trouble, when it has them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trouble: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery: Option<RadioBattery>,
    /// Devices Local Network hears.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peers: Option<u64>,
}

/// `pending` is on and trying; `off` is switched off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WayState {
    Up,
    Pending,
    Paused,
    Off,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BluetoothPeerStatus {
    /// This device can join the Bluetooth peer mesh.
    pub available: bool,
    pub on: bool,
    pub paused: bool,
    pub state: BlePeerState,
    /// `needed` until Bluetooth is allowed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<String>,
    /// Unix seconds it turns off; 0 while it stays on.
    pub expires_at: u64,
    /// The Stay on for choice in seconds; 0 is Always.
    pub duration: u64,
    pub peer_count: usize,
    /// Linked peers' names, where known.
    pub peers: Vec<String>,
    /// Links whose device has not sent its name yet.
    #[serde(default)]
    pub unnamed: usize,
}

impl Default for BluetoothPeerStatus {
    fn default() -> Self {
        Self {
            available: false,
            on: false,
            paused: false,
            state: BlePeerState::Off,
            permission: None,
            expires_at: 0,
            duration: 0,
            peer_count: 0,
            peers: Vec::new(),
            unnamed: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct LocalNetworkStatus {
    /// This platform runs Local Network.
    pub available: bool,
}
