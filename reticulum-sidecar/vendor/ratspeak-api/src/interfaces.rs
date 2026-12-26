//! The network app's interfaces: what is configured, how it is doing, and
//! the radios and peers it finds.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{Ack, Secret};

crate::commands! {
    GetHubInterfaces = "api_hub_interfaces" {} -> HubInterfaces;
    /// The options the interface list leaves out, for editing one interface.
    GetInterfacePrivateOptions = "api_interface_private_options" {
        name: String,
    } -> InterfacePrivateOptions;
    SetTransportMode = "set_transport_mode" { args: TransportModeArgs } -> TransportState;
    /// Settle whether a section's IFAC size was written in bytes or bits.
    MigrateIfacUnits = "migrate_interface_ifac_units" {
        args: IfacUnitMigrationArgs,
    } -> IfacUnitsMigrated;
    /// `keep_hosted` leaves the servers this device hosts running, as
    /// Ratspeak's Pause all must.
    PauseAllInterfaces = "pause_all_interfaces" { keep_hosted: Option<bool> } -> InterfaceQueued;
    ResumeAllInterfaces = "resume_all_interfaces" {} -> InterfaceQueued;
    GetInterfaceLifecycle = "api_interface_lifecycle" {} -> InterfaceLifecycleSnapshot;
    SetBlePeerDuration = "set_ble_peer_duration" { duration_secs: u64 } -> BlePeerSwitch;
    PauseInterface = "pause_interface" { args: InterfaceLifecycleArgs } -> InterfaceQueued;
    ResumeInterface = "resume_interface" { args: InterfaceLifecycleArgs } -> InterfaceQueued;

    AddLoraInterface = "add_lora_interface" { args: AddLoraArgs } -> LoraAdded;
    UpdateLoraInterface = "update_lora_interface" { args: UpdateLoraArgs } -> InterfaceQueued;
    RemoveLoraInterface = "remove_lora_interface" { name: String } -> InterfaceQueued;
    /// Android asks the user to allow a radio's USB device.
    RequestAndroidUsbPermission = "request_android_usb_permission" {
        name: String,
    } -> InterfaceQueued;
    /// USB devices attached to an Android phone, for the add-radio sheet.
    ListAndroidUsbDevices = "android_usb_devices" {} -> AndroidUsbDevices;
    /// Asks for one attached device by name; the answer comes as
    /// `android_usb_permission`.
    RequestAndroidUsbDevicePermission = "request_android_usb_device_permission" {
        device_name: String,
    } -> InterfaceQueued;
    EnableAutoInterface = "enable_auto_interface" {
        name: Option<String>,
        options: Option<AutoInterfaceOptions>,
    } -> AutoInterfaceEnabled;
    /// Save new options for `old_name` and restart it. A network name,
    /// passphrase, or any other key set by hand stays.
    UpdateAutoInterface = "update_auto_interface" {
        old_name: String,
        name: String,
        options: AutoInterfaceOptions,
    } -> InterfaceQueued;
    DisableAutoInterface = "disable_auto_interface" { name: Option<String> } -> InterfaceQueued;
    /// Join or resume one of Ratspeak's own servers (`ratspeak-ruby`,
    /// `ratspeak-emerald`, `ratspeak-diamond`). Diamond's first join needs
    /// `accept_limits`, once its limits were shown.
    JoinOfficialServer = "join_official_server" {
        id: String,
        #[serde(default)]
        accept_limits: bool,
    } -> InterfaceQueued;
    AddTcpConnection = "add_tcp_connection" { args: TcpConnectionArgs } -> InterfaceQueued;
    UpdateTcpConnection = "update_tcp_connection" { args: UpdateTcpConnectionArgs } -> InterfaceQueued;
    RemoveTcpConnection = "remove_tcp_connection" { name: String } -> InterfaceQueued;
    AddTcpServer = "add_tcp_server" { args: TcpServerArgs } -> InterfaceQueued;
    UpdateTcpServer = "update_tcp_server" { args: UpdateTcpServerArgs } -> InterfaceQueued;
    RemoveTcpServer = "remove_tcp_server" { name: String } -> InterfaceQueued;
    AddBackboneConnection = "add_backbone_connection" { args: BackboneConnectionArgs } -> InterfaceQueued;
    UpdateBackboneConnection = "update_backbone_connection" {
        args: UpdateBackboneConnectionArgs,
    } -> InterfaceQueued;
    RemoveBackboneConnection = "remove_backbone_connection" { name: String } -> InterfaceQueued;
    AddBackboneServer = "add_backbone_server" { args: BackboneServerArgs } -> InterfaceQueued;
    UpdateBackboneServer = "update_backbone_server" { args: UpdateBackboneServerArgs } -> InterfaceQueued;
    RemoveBackboneServer = "remove_backbone_server" { name: String } -> InterfaceQueued;

    /// The host's network cards, down and loopback ones included.
    ListNetworkInterfaces = "api_list_network_interfaces" {} -> NetworkInterfaceList;
    /// Radio regions and presets, with the settings' bounds.
    GetRadioCatalog = "api_rnode_presets" {} -> RadioCatalog;
    ListSerialPorts = "api_serial_ports" {} -> Vec<SerialPortInfo>;
    /// Recently used TCP hosts, newest first.
    ListConnectionHistory = "api_connection_history" {} -> Vec<ConnectionHistoryEntry>;
    DeleteConnectionHistory = "api_delete_connection_history" { id: i64 } -> ();

    GetBleAvailability = "api_ble_available" {} -> BleAvailability;
    ScanBleDevices = "scan_ble_devices" {} -> BleDeviceScan;
    /// Linux pairing: the passkey the radio shows.
    SubmitBleRNodePasskey = "submit_ble_rnode_passkey" { passkey: u32 } -> PasskeySubmitted;
    /// Android pairing: the PIN the radio shows, for the operation that asked.
    SubmitBleRNodePin = "submit_ble_rnode_pin" { activity_operation: String, native_generation: String, pin: Secret } -> PasskeySubmitted;
    CancelBleRNodePairing = "cancel_ble_rnode_pairing" {} -> Ack;
    CancelBleConnect = "cancel_ble_connect" { name: String } -> InterfaceQueued;
    DisconnectBleRNode = "disconnect_ble_rnode" { name: String } -> InterfaceQueued;

    GetBlePeerAvailability = "api_ble_peer_available" {} -> BlePeerAvailability;
    GetBlePeerOverview = "api_ble_peer_status" {} -> BlePeerOverview;
    EnableBlePeer = "enable_ble_peer_interface" { args: EnableBlePeerArgs } -> InterfaceQueued;
    DisableBlePeer = "disable_ble_peer_interface" {} -> InterfaceQueued;
    DisconnectBlePeer = "disconnect_ble_peer" { address: String } -> InterfaceQueued;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TransportModeArgs {
    /// `on`, `off` or `auto`.
    #[serde(default = "default_transport_mode")]
    pub mode: String,
    #[serde(default = "default_network_type")]
    pub network_type: String,
}

fn default_transport_mode() -> String {
    "off".to_string()
}

fn default_network_type() -> String {
    "unknown".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IfacUnitMigrationArgs {
    pub name: String,
    /// `bytes` (Ratspeak) or `bits` (Python Reticulum).
    pub source_units: String,
    /// The section's hash as last read, so a stale edit is refused.
    pub expected_source_hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IfacUnitsMigrated {
    pub changed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceLifecycleArgs {
    pub name: String,
    #[serde(default)]
    pub iface_type: Option<String>,
    #[serde(default)]
    pub off: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AndroidUsbDevices {
    pub devices: Vec<AndroidUsbDevice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AndroidUsbDevice {
    pub device_name: String,
    pub vid: u16,
    pub pid: u16,
    pub manufacturer: String,
    pub product: String,
    pub has_permission: bool,
}

/// The answer to `request_android_usb_device_permission`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AndroidUsbPermission {
    pub device_name: String,
    pub granted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// The answer to `request_android_usb_permission` for a saved radio.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AndroidUsbSelectorPermission {
    pub granted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

/// A BLE RNode connect moved on, for the operation that started it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleConnectProgress {
    pub activity_operation: String,
    /// Decimal, as the native generation does not fit a JS number.
    pub native_generation: String,
    pub phase: String,
}

/// The change was saved and applies in the background.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceQueued {
    pub queued: bool,
    /// The section's name as saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iface_name: Option<String>,
}

/// A radio was saved and opens in the background.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(untagged)]
pub enum LoraAdded {
    /// `transport`: `serial`, `tcp`, `ble`, `ble-android` or `androidusb`.
    Deferred { deferred: bool, transport: String },
    /// This build cannot open radios.
    Unsupported { ok: bool },
}

/// Radio settings left out take the default region and preset's values.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AddLoraArgs {
    #[serde(default = "default_lora_name")]
    pub name: String,
    pub port: String,
    #[serde(default)]
    pub region_key: Option<String>,
    #[serde(default)]
    pub preset_key: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub custom_params: bool,
    #[serde(default)]
    pub frequency: Option<u64>,
    #[serde(default)]
    pub bandwidth: Option<u64>,
    #[serde(default)]
    pub spreading_factor: Option<u8>,
    #[serde(default)]
    pub coding_rate: Option<u8>,
    #[serde(default)]
    pub tx_power: Option<i8>,
    #[serde(default)]
    pub airtime_limit_short: Option<f64>,
    #[serde(default)]
    pub airtime_limit_long: Option<f64>,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UpdateLoraArgs {
    pub old_name: String,
    #[serde(default = "default_lora_name")]
    pub name: String,
    pub port: String,
    #[serde(default)]
    pub region_key: Option<String>,
    #[serde(default)]
    pub preset_key: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub custom_params: bool,
    #[serde(default)]
    pub frequency: Option<u64>,
    #[serde(default)]
    pub bandwidth: Option<u64>,
    #[serde(default)]
    pub spreading_factor: Option<u8>,
    #[serde(default)]
    pub coding_rate: Option<u8>,
    #[serde(default)]
    pub tx_power: Option<i8>,
    #[serde(default)]
    pub airtime_limit_short: Option<f64>,
    #[serde(default)]
    pub airtime_limit_long: Option<f64>,
    #[serde(default)]
    pub public_map: Option<UpdateLoraPublicMapArgs>,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
}

/// Where the radio appears on the public map, if anywhere.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UpdateLoraPublicMapArgs {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
}

fn default_lora_name() -> String {
    "LoRa".to_string()
}

/// Optional `AutoInterface` settings; `None` keeps the on-disk config minimal.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AutoInterfaceOptions {
    pub group_id: Option<String>,
    pub discovery_scope: Option<String>,
    pub discovery_port: Option<u16>,
    pub data_port: Option<u16>,
    pub multicast_address_type: Option<String>,
    pub devices: Option<Vec<String>>,
    pub ignored_devices: Option<Vec<String>>,
    pub configured_bitrate: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AutoInterfaceEnabled {
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub queued: bool,
    /// It was on already; nothing changed.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub already_enabled: bool,
}

/// An interface's IFAC settings, sent beside its other fields.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceIfacFields {
    /// Absent keeps the current settings; `false` turns IFAC off.
    #[serde(default)]
    pub ifac_enabled: Option<bool>,
    #[serde(default)]
    pub ifac_network_name: Option<String>,
    #[serde(default)]
    pub ifac_passphrase: Option<Secret>,
    /// Bytes.
    #[serde(default)]
    pub ifac_size: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TcpConnectionArgs {
    pub host: String,
    pub port: i64,
    #[serde(default = "default_tcp_name")]
    pub name: String,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UpdateTcpConnectionArgs {
    pub old_name: String,
    pub host: String,
    pub port: i64,
    #[serde(default = "default_tcp_name")]
    pub name: String,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TcpServerArgs {
    #[serde(default = "default_tcp_server_name")]
    pub name: String,
    #[serde(default = "default_listen_port")]
    pub listen_port: u16,
    #[serde(default = "default_listen_ip")]
    pub listen_ip: String,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
    #[serde(flatten)]
    pub discovery: HostDiscoveryFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UpdateTcpServerArgs {
    pub old_name: String,
    #[serde(default = "default_tcp_server_name")]
    pub name: String,
    #[serde(default = "default_listen_port")]
    pub listen_port: u16,
    #[serde(default = "default_listen_ip")]
    pub listen_ip: String,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
    #[serde(flatten)]
    pub discovery: HostDiscoveryFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BackboneConnectionArgs {
    pub host: String,
    pub port: i64,
    #[serde(default = "default_backbone_name")]
    pub name: String,
    #[serde(default)]
    pub prefer_ipv6: bool,
    #[serde(default)]
    pub connect_timeout: Option<u64>,
    #[serde(default)]
    pub max_reconnect_tries: Option<usize>,
    #[serde(default)]
    pub i2p_tunneled: bool,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UpdateBackboneConnectionArgs {
    pub old_name: String,
    pub host: String,
    pub port: i64,
    #[serde(default = "default_backbone_name")]
    pub name: String,
    #[serde(default)]
    pub prefer_ipv6: bool,
    #[serde(default)]
    pub connect_timeout: Option<u64>,
    #[serde(default)]
    pub max_reconnect_tries: Option<usize>,
    #[serde(default)]
    pub i2p_tunneled: bool,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BackboneServerArgs {
    #[serde(default = "default_backbone_server_name")]
    pub name: String,
    #[serde(default = "default_listen_port")]
    pub listen_port: u16,
    #[serde(default = "default_listen_ip")]
    pub listen_ip: String,
    #[serde(default)]
    pub prefer_ipv6: bool,
    /// The network card to listen on.
    #[serde(default)]
    pub device: Option<String>,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
    #[serde(flatten)]
    pub discovery: HostDiscoveryFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UpdateBackboneServerArgs {
    pub old_name: String,
    #[serde(default = "default_backbone_server_name")]
    pub name: String,
    #[serde(default = "default_listen_port")]
    pub listen_port: u16,
    #[serde(default = "default_listen_ip")]
    pub listen_ip: String,
    #[serde(default)]
    pub prefer_ipv6: bool,
    pub device: Option<String>,
    #[serde(flatten)]
    pub ifac: InterfaceIfacFields,
    #[serde(flatten)]
    pub discovery: HostDiscoveryFields,
}

fn default_tcp_name() -> String {
    "TCP".to_string()
}

fn default_tcp_server_name() -> String {
    "TCP Server".to_string()
}

fn default_backbone_name() -> String {
    "Backbone".to_string()
}

fn default_backbone_server_name() -> String {
    "Backbone Server".to_string()
}

fn default_listen_port() -> u16 {
    4242
}

fn default_listen_ip() -> String {
    "0.0.0.0".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NetworkInterfaceList {
    pub interfaces: Vec<HostNetworkInterface>,
}

/// One of the host's network cards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HostNetworkInterface {
    pub name: String,
    pub addr_v4: Option<String>,
    pub addr_v6_link_local: Option<String>,
    pub is_up: bool,
    pub is_loopback: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RadioCatalog {
    pub default_region: String,
    pub default_preset: String,
    pub frequency_min: u64,
    pub frequency_max: u64,
    pub bandwidth_min: u64,
    pub bandwidth_max: u64,
    pub spreading_factor_min: u8,
    pub spreading_factor_max: u8,
    pub coding_rate_min: u8,
    pub coding_rate_max: u8,
    pub tx_power_min: i8,
    pub tx_power_max: i8,
    pub regions: Vec<RadioRegion>,
    pub presets: Vec<RadioPreset>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RadioRegion {
    pub key: String,
    pub label: String,
    pub min: u64,
    pub max: u64,
    pub frequency: u64,
    /// Hourly duty cycle, percent, where regulation sets one.
    pub airtime_limit_long: Option<f32>,
    /// Short-term (15 s) airtime cap, percent.
    pub airtime_limit_short: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RadioPreset {
    pub key: String,
    pub label: String,
    pub description: String,
    pub spreading_factor: u8,
    pub bandwidth: u64,
    pub coding_rate: u8,
    pub tx_power: i8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SerialPortInfo {
    pub device: String,
    pub description: String,
    /// USB details; absent when the system's port list failed.
    #[serde(flatten)]
    pub usb: Option<SerialPortUsb>,
    /// Linux: the user may not open this port.
    pub permission_denied: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SerialPortUsb {
    /// `USB VID:PID=XXXX:XXXX`, or `n/a`.
    pub hwid: String,
    pub manufacturer: Option<String>,
    pub product: Option<String>,
    pub vid: Option<u16>,
    pub pid: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConnectionHistoryEntry {
    pub id: i64,
    pub host: String,
    pub port: i64,
    pub name: String,
    pub last_used: f64,
    pub times_used: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleAvailability {
    pub available: bool,
    pub missing: Vec<String>,
    /// Always empty.
    pub install_cmd: String,
    /// iOS Bluetooth authorization.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_state: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleDeviceScan {
    pub devices: Vec<BleDeviceInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleDeviceInfo {
    pub name: String,
    pub address: String,
    pub rssi: Option<i16>,
    pub device_type: BleDeviceKind,
    /// The system has bonded with it; only Android and Linux can tell.
    pub bonded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum BleDeviceKind {
    /// Advertises the Nordic UART Service.
    RNode,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PasskeySubmitted {
    pub ok: bool,
    /// Nothing to submit to: the system shows its own pairing dialog.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub noop: bool,
}

/// Whether this device can join the Bluetooth peer mesh.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerAvailability {
    pub available: bool,
    pub missing: Vec<String>,
    /// iOS Bluetooth authorization.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_state: Option<String>,
    #[serde(flatten)]
    pub android: Option<AndroidBleAvailability>,
}

/// Android's permission and radio detail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AndroidBleAvailability {
    pub missing_permissions: Vec<String>,
    pub permissions_granted: bool,
    pub permission_required: bool,
    #[serde(default)]
    pub ble_supported: Option<bool>,
    #[serde(default)]
    pub bluetooth_enabled: Option<bool>,
    #[serde(default)]
    pub scanner_available: Option<bool>,
    #[serde(default)]
    pub advertiser_available: Option<bool>,
    /// The probe itself failed; `error` says why.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub probe_failed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// The peer mesh, what the platform reports, and the links up now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerOverview {
    pub enabled: bool,
    pub available: bool,
    pub missing: Vec<String>,
    #[serde(flatten)]
    pub status: BlePeerStatus,
    pub peers: Vec<BlePeerLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_state: Option<String>,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub expires_at: u64,
    #[serde(default)]
    pub duration: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerLink {
    pub address: String,
    pub identity_hash: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct EnableBlePeerArgs {
    /// Seconds; 0 keeps it on.
    #[serde(default)]
    pub duration: u64,
}

/// Config keys every client sees only through `api_interface_private_options`:
/// IFAC credentials and a radio's published coordinates.
pub const PRIVATE_INTERFACE_OPTIONS: &[&str] = &[
    "network_name",
    "networkname",
    "passphrase",
    "pass_phrase",
    "latitude",
    "longitude",
];

/// One interface's private options, by config key.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfacePrivateOptions {
    pub options: BTreeMap<String, Secret>,
}

/// Configured interfaces by kind, with transport and hardware state. Options
/// in [`PRIVATE_INTERFACE_OPTIONS`] are never included.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HubInterfaces {
    pub rnode: Vec<ConfiguredInterface>,
    pub auto: Vec<ConfiguredInterface>,
    pub tcp_client: Vec<ConfiguredInterface>,
    pub tcp_server: Vec<ConfiguredInterface>,
    pub backbone_client: Vec<ConfiguredInterface>,
    pub backbone_server: Vec<ConfiguredInterface>,
    /// `BLEPeerInterface` sections; the Bluetooth Peer switch starts the first.
    #[serde(default)]
    pub ble_peer: Vec<ConfiguredInterface>,
    /// Set when the configuration file cannot be parsed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
    pub transport: TransportState,
    /// Mobile radio state by kind.
    pub mobile_hardware: BTreeMap<String, HardwareState>,
    #[serde(default)]
    pub lifecycle: InterfaceLifecycleSnapshot,
    /// Discoverable interfaces Reticulum won't list: the device neither relays
    /// nor keeps a static transport identity (a config Core doesn't manage).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub discovery_held: Vec<String>,
}

/// One interface section of the configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ConfiguredInterface {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub enabled: bool,
    /// Bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ifac_size: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ifac_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ifac_migration: Option<IfacMigration>,
    /// The section's other options, as written.
    #[serde(flatten)]
    pub options: BTreeMap<String, String>,
}

/// An `ifac_size` written without units, which Python reads as bits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IfacMigration {
    pub source_hash: String,
    /// The size read as bytes.
    pub bytes: u64,
    /// The size read as Python's bits, when that is whole bytes.
    pub python_bytes: Option<u64>,
}

/// Whether this node relays for others.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TransportState {
    /// `on`, `off` or `auto`.
    pub mode: String,
    pub enabled: bool,
    pub configured_enabled: bool,
    /// Configured on, but another Reticulum instance owns transport.
    pub suppressed: bool,
}

/// A mobile radio's state, such as the Android BLE RNode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HardwareState {
    pub kind: String,
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Live counters for every running interface.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceStatsList {
    pub interfaces: Vec<InterfaceStats>,
    /// Saved connections Reticulum detached, by name.
    #[serde(default)]
    pub detached: BTreeMap<String, InterfaceDetach>,
}

/// Why Reticulum detached a saved connection, and when it is tried again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceDetach {
    /// `unverified` (its server's reply failed verification) or `blocked`.
    pub cause: String,
    /// Unix seconds of the next attempt; none for a blocked server.
    pub retry_at: Option<u64>,
}

/// A radio's last battery report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RadioBattery {
    /// As the radio reports it, such as `charging` or `discharging`.
    pub state: String,
    pub percent: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceStats {
    pub name: String,
    /// Everything received, accepted and filtered.
    pub rxb: u64,
    pub txb: u64,
    pub online: bool,
    pub bitrate: u64,
    pub mtu: u32,
    pub mode: String,
    pub role: String,
    pub announce_queue: Option<u64>,
    pub held_announces: u64,
    pub incoming_announce_frequency: f64,
    pub outgoing_announce_frequency: f64,
    pub incoming_pr_frequency: f64,
    pub outgoing_pr_frequency: f64,
    pub burst_active: bool,
    pub burst_activated: f64,
    pub pr_burst_active: bool,
    pub pr_burst_activated: f64,
    pub announce_rate_target: Option<f64>,
    pub announce_rate_grace: Option<u32>,
    pub announce_rate_penalty: Option<f64>,
    pub announce_cap: f64,
    pub ifac_size: Option<usize>,
    pub tx_drops: u64,
    /// Why an RNode is not ready yet.
    pub rnode_state: Option<RNodeRowState>,
    /// Reticulum's interface class, such as `TCPClientInterface`; none for
    /// a listener's spawned client.
    #[serde(default, rename = "type")]
    pub kind: Option<String>,
    /// The listener a spawned client belongs to.
    #[serde(default)]
    pub parent: Option<String>,
    /// Why a reconnecting client's latest attempt failed: `refused`,
    /// `timed_out`, `dns`, `unreachable`, `closed_by_peer`, or `other`.
    #[serde(default)]
    pub last_connect_error: Option<String>,
    /// Failed attempts since the last connection that stayed up.
    #[serde(default)]
    pub connect_failures: u32,
    /// None until the radio reports it.
    #[serde(default)]
    pub battery: Option<RadioBattery>,
    /// Devices a Local Network or Bluetooth Peer interface hears.
    #[serde(default)]
    pub peers: Option<u64>,
    /// A listener's connected clients.
    #[serde(default)]
    pub clients: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RNodeRowState {
    pub state: String,
    pub reason: Option<String>,
}

/// An AutoInterface could not join its multicast group on a network card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AutoUnavailable {
    pub interface: String,
    pub nic: String,
    pub reason: String,
    pub platform: String,
}

/// Multicast echoes started or stopped arriving on a network card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AutoCarrier {
    pub interface: String,
    pub nic: String,
    pub ok: bool,
    pub reason: String,
    pub platform: String,
}

/// The Bluetooth peer mesh as a whole.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerStatus {
    pub state: BlePeerState,
    pub peer_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum BlePeerState {
    Off,
    Starting,
    On,
    PermissionNeeded,
    BluetoothOff,
    Unavailable,
}

/// The peer's app; sent capitalized.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum BlePeerProtocol {
    Ratspeak,
    // No longer sent: Bluetooth Peer speaks only the Ratspeak service.
    Columba,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerDiscovered {
    pub address: String,
    pub rssi: i16,
    pub protocol: BlePeerProtocol,
}

/// A peer connected; it is `routable` once its identity is known.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerConnected {
    pub address: String,
    /// Empty until resolved.
    pub identity_hash: String,
    pub provisional_identity_hash: String,
    /// `routable` or `connected`.
    pub readiness: String,
    pub routable: bool,
    pub protocol: BlePeerProtocol,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerDisconnected {
    pub address: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerIdentityResolved {
    pub address: String,
    pub identity_hash: String,
    pub readiness: String,
    pub routable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerRssi {
    pub address: String,
    pub rssi: i16,
}

/// This device cannot advertise as a Bluetooth peer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeripheralUnavailable {
    pub reason: String,
}

/// Linux asks for a BLE RNode's pairing passkey.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleRNodePasskeyPrompt {
    pub device: String,
    pub attempt_id: u64,
}

/// Android asks the visible network app for a BLE RNode's PIN.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleRNodePinRequest {
    pub activity_operation: String,
    pub native_generation: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BleRNodePairingFinished {
    pub attempt_id: u64,
    /// `ok`, `cancelled`, `timed_out` or the system's error.
    pub status: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn round_trip<T>(value: &T, wire: serde_json::Value)
    where
        T: Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
    {
        assert_eq!(serde_json::to_value(value).unwrap(), wire);
        assert_eq!(&serde_json::from_value::<T>(wire).unwrap(), value);
    }

    #[test]
    fn interface_replies_name_only_what_happened() {
        round_trip(
            &InterfaceQueued {
                queued: true,
                iface_name: None,
            },
            json!({"queued": true}),
        );
        round_trip(
            &InterfaceQueued {
                queued: true,
                iface_name: Some("T1".into()),
            },
            json!({"queued": true, "iface_name": "T1"}),
        );
        round_trip(
            &LoraAdded::Deferred {
                deferred: true,
                transport: "serial".into(),
            },
            json!({"deferred": true, "transport": "serial"}),
        );
        round_trip(&LoraAdded::Unsupported { ok: false }, json!({"ok": false}));
        round_trip(
            &AutoInterfaceEnabled {
                queued: true,
                already_enabled: false,
            },
            json!({"queued": true}),
        );
        round_trip(
            &AutoInterfaceEnabled {
                queued: false,
                already_enabled: true,
            },
            json!({"already_enabled": true}),
        );
    }

    #[test]
    fn a_port_found_by_name_has_no_usb_details() {
        round_trip(
            &SerialPortInfo {
                device: "/dev/ttyACM0".into(),
                description: "/dev/ttyACM0".into(),
                usb: None,
                permission_denied: false,
            },
            json!({"device": "/dev/ttyACM0", "description": "/dev/ttyACM0", "permission_denied": false}),
        );
        round_trip(
            &SerialPortInfo {
                device: "/dev/cu.usbmodem1".into(),
                description: "RNode".into(),
                usb: Some(SerialPortUsb {
                    hwid: "USB VID:PID=239A:8029".into(),
                    manufacturer: None,
                    product: Some("RNode".into()),
                    vid: Some(0x239A),
                    pid: Some(0x8029),
                }),
                permission_denied: true,
            },
            json!({
                "device": "/dev/cu.usbmodem1", "description": "RNode",
                "hwid": "USB VID:PID=239A:8029", "manufacturer": null, "product": "RNode",
                "vid": 0x239A, "pid": 0x8029, "permission_denied": true,
            }),
        );
    }

    #[test]
    fn omitted_arguments_take_the_defaults_the_host_always_used() {
        let server: TcpServerArgs = serde_json::from_value(json!({})).unwrap();
        assert_eq!(
            (
                server.name.as_str(),
                server.listen_port,
                server.listen_ip.as_str()
            ),
            ("TCP Server", 4242, "0.0.0.0")
        );
        assert_eq!(server.ifac, InterfaceIfacFields::default());
        let backbone: BackboneServerArgs = serde_json::from_value(json!({})).unwrap();
        assert_eq!(backbone.name, "Backbone Server");
        let transport: TransportModeArgs = serde_json::from_value(json!({})).unwrap();
        assert_eq!(
            (transport.mode.as_str(), transport.network_type.as_str()),
            ("off", "unknown")
        );

        let lora: AddLoraArgs = serde_json::from_value(json!({"port": "/dev/ttyACM0"})).unwrap();
        assert_eq!(lora.name, "LoRa");
        assert_eq!(lora.frequency, None, "the host fills in its default preset");
    }

    #[test]
    fn ifac_fields_sit_beside_the_interface_and_hide_the_passphrase() {
        let args: TcpConnectionArgs = serde_json::from_value(json!({
            "host": "rns.example", "port": 4242,
            "ifac_enabled": true, "ifac_passphrase": "hunter2", "ifac_size": 16,
        }))
        .unwrap();
        assert_eq!(args.name, "TCP");
        assert_eq!(args.ifac.ifac_enabled, Some(true));
        assert_eq!(
            args.ifac.ifac_passphrase.as_ref().map(Secret::expose),
            Some("hunter2")
        );
        assert!(!format!("{args:?}").contains("hunter2"));
    }

    #[test]
    fn android_ble_detail_is_absent_elsewhere() {
        round_trip(
            &BlePeerAvailability {
                available: true,
                missing: Vec::new(),
                auth_state: None,
                android: None,
            },
            json!({"available": true, "missing": []}),
        );
        let android = json!({
            "available": false, "missing": ["Bluetooth is turned off"],
            "missing_permissions": [], "permissions_granted": true, "permission_required": false,
            "ble_supported": true, "bluetooth_enabled": false,
            "scanner_available": null, "advertiser_available": null,
        });
        let decoded: BlePeerAvailability = serde_json::from_value(android.clone()).unwrap();
        assert!(
            decoded
                .android
                .as_ref()
                .is_some_and(|detail| detail.bluetooth_enabled == Some(false))
        );
        assert_eq!(serde_json::to_value(&decoded).unwrap(), android);
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HostDiscoveryFields {
    pub discoverable: Option<bool>,
    pub reachable_on: Option<String>,
    pub publish_ifac: Option<bool>,
    pub discovery_encrypt: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct InterfaceLifecycleSnapshot {
    pub paused_all: bool,
    pub paused_names: Vec<String>,
    pub ble_peer_paused: bool,
    pub paused_count: usize,
    pub off: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct BlePeerSwitch {
    pub enabled: bool,
    pub paused: bool,
    pub expires_at: u64,
    pub duration: u64,
}
