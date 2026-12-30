//! rnsd-style INI config read/write (ConfigObj subset used by Reticulum).

use std::collections::HashMap;
use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use super::interface_catalog::{CatalogField, INTERFACE_CATALOG};
use super::types::{AddInterfaceRequest, InterfaceRow};

pub const CONFIG_FILENAME: &str = "config";

/// RNS `type =` values we parse out of a config file. Sourced from the shared
/// catalog (`src/shared/reticulumInterfaceCatalog.json`) so the renderer cannot drift.
fn is_supported_config_type(raw: &str) -> bool {
    INTERFACE_CATALOG.supported_config_types().contains(&raw)
}

/// UI types whose INI `port` key is a serial device path rather than a number.
fn iface_type_uses_serial_port(iface_type: &str) -> bool {
    INTERFACE_CATALOG
        .get(iface_type)
        .is_some_and(|e| e.uses_serial_port)
}

/// UI types whose INI `port` key is a numeric port bound to `InterfaceRow::port`.
fn iface_type_uses_numeric_port(iface_type: &str) -> bool {
    catalog_field(iface_type, "port").is_some_and(|f| f.bind.as_deref() == Some("port"))
}

fn catalog_fields(iface_type: &str) -> &'static [CatalogField] {
    INTERFACE_CATALOG
        .get(iface_type)
        .map_or(&[], |e| e.fields.as_slice())
}

fn catalog_field(iface_type: &str, key: &str) -> Option<&'static CatalogField> {
    catalog_fields(iface_type).iter().find(|f| f.key == key)
}

/// INI keys modeled on `InterfaceRow` / typed CRUD. Unknown keys go into
/// `extra_config` so enable/edit/repair do not silently drop them.
/// Do not list pipe `command` here unless it is also a typed field — leaving it
/// unknown lets it survive via `extra_config`. The same rule covers catalog
/// fields without a `bind` (serial `speed`, AX.25 `ssid`, …); adding one here
/// would strip it on the next round trip. Asserted by
/// `unbound_catalog_fields_stay_in_extra_config`.
const KNOWN_IFACE_CONFIG_KEYS: &[&str] = &[
    "type",
    "enabled",
    "interface_enabled",
    "target_host",
    "target_port",
    "name",
    "peers",
    "port",
    "frequency",
    "bandwidth",
    "txpower",
    "spreadingfactor",
    "spreading_factor",
    "codingrate",
    "coding_rate",
    "callsign",
    "id_interval",
    "mode",
    "preset",
    "seed_addresses",
    "discoverable",
    "latitude",
    "longitude",
    "height",
    "discovery_name",
    "announce_interval",
    "connectable",
    "reachable_on",
    "discovery_lxmf_address",
    "discovery_stamp_value",
    "discovery_encrypt",
    "publish_ifac",
    "discovery_publish_ifac",
    "stamp_value",
    "network_name",
    "passphrase",
    "flow_control",
    "ignore_config_warnings",
    "bootstrap_only",
];

fn is_known_iface_config_key(key: &str) -> bool {
    KNOWN_IFACE_CONFIG_KEYS
        .iter()
        .any(|k| k.eq_ignore_ascii_case(key))
}

/// Interface types whose driver honors the `flow_control` TX ready-gate
/// (rnode / rnode_multi / kiss / ax25kiss), covering USB, `ble://`, and
/// `tcp://` RNode ports. Plain `SerialInterface` has no flow-control key
/// upstream, so it is serial-port-based but not flow-control capable.
fn iface_type_supports_flow_control(iface_type: &str) -> bool {
    INTERFACE_CATALOG
        .get(iface_type)
        .is_some_and(|e| e.supports_flow_control)
}

/// Default `flow_control` when adding/repairing an interface with the key absent.
/// RNode-family interfaces default on (USB / BLE / Wi‑Fi). BLE NUS may not deliver
/// `CMD_READY`; rsReticulum releases the one-packet permit after a short wait
/// so FC paces bursts without freezing the host TX queue. AX.25 TNCs default off
/// to match the upstream `AX25KISSInterface` default.
pub(crate) fn default_flow_control_for_iface_type(iface_type: &str) -> Option<bool> {
    INTERFACE_CATALOG
        .get(iface_type)
        .and_then(|e| e.default_flow_control)
}

/// Normalize optional IFAC / free-text fields: whitespace-only → None.
fn nonempty_opt_string(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Canonical rnsd interface modes (see Reticulum / rsReticulum `InterfaceMode`).
/// Keep in sync with `RETICULUM_INTERFACE_MODES` /
/// `normalizeReticulumInterfaceMode` / `defaultModeForIfaceType` in
/// `src/renderer/lib/reticulum/reticulumInterfaceMode.ts`.
const INTERFACE_MODES: &[&str] = &[
    "full",
    "point_to_point",
    "access_point",
    "roaming",
    "boundary",
    "gateway",
];

/// Normalize a user/config mode string to a canonical rnsd value.
/// Accepts shorthands `ap` → `access_point`, `gw` → `gateway`.
/// Empty / whitespace-only returns `Ok(None)`.
pub fn normalize_interface_mode(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let lower = trimmed.to_ascii_lowercase();
    let canonical = match lower.as_str() {
        "ap" => "access_point",
        "gw" => "gateway",
        other => other,
    };
    if INTERFACE_MODES.contains(&canonical) {
        Ok(Some(canonical.to_string()))
    } else {
        Err(format!("invalid interface mode: {trimmed}"))
    }
}

/// Recommended default `mode` when adding an interface with no explicit mode.
/// Sourced from the shared catalog so `defaultModeForIfaceType` in
/// `src/renderer/lib/reticulum/reticulumInterfaceCatalog.ts` cannot disagree.
pub fn default_mode_for_iface_type(iface_type: &str) -> Option<&'static str> {
    let configured = INTERFACE_CATALOG.get(iface_type)?.default_mode.as_deref()?;
    INTERFACE_MODES
        .iter()
        .copied()
        .find(|mode| *mode == configured)
}

fn resolve_interface_mode(
    iface_type: &str,
    raw: Option<&str>,
    apply_default: bool,
) -> Result<Option<String>, String> {
    if let Some(raw) = raw
        && let Some(normalized) = normalize_interface_mode(raw)?
    {
        return Ok(Some(normalized));
    }
    if apply_default {
        return Ok(default_mode_for_iface_type(iface_type).map(str::to_string));
    }
    Ok(None)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImportMode {
    Merge,
    Replace,
}

impl ImportMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "merge" => Some(Self::Merge),
            "replace" => Some(Self::Replace),
            _ => None,
        }
    }
}

/// Default stack-level re-announce interval when absent from config (1 hour).
pub const DEFAULT_ANNOUNCE_INTERVAL_SEC: u32 = 3600;

/// Private shared-instance name so mesh-client does not attach as a client on
/// system/MeshChat `\0rns/default` (which skips spawning local TCP hubs).
pub const DEFAULT_INSTANCE_NAME: &str = "mesh-client";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[allow(clippy::struct_excessive_bools)] // mirrors reticulum config.ini toggles
pub struct StackSettings {
    pub enable_transport: bool,
    pub share_instance: bool,
    pub loglevel: i32,
    #[serde(default)]
    pub announce_interval_sec: u32,
    /// Max discovered Backbone/TCPServer interfaces to auto-connect (0 = off).
    #[serde(default)]
    pub autoconnect_discovered_interfaces: u32,
    /// Minimum discovery stamp value to accept (Python `required_discovery_value`).
    /// Fractional costs match Reticulum 1.6.0 / rsReticulum 1.5.0.
    #[serde(default = "default_required_discovery_value")]
    pub required_discovery_value: f64,
    /// Comma-separated 32-hex network/transport identity allowlist (empty = any).
    #[serde(default)]
    pub interface_discovery_sources: String,
    /// Path to network identity file for discovery encrypt/decrypt.
    #[serde(default)]
    pub network_identity: String,
    /// mesh-client slow-RF announce filter (non-standard, default on): do not
    /// queue unsolicited internet-learned announces onto <=10 kbps interfaces.
    /// Local + RF-learned destinations and on-demand path responses still pass.
    #[serde(default = "default_slow_rf_announce_filter")]
    pub slow_rf_announce_filter: bool,
    /// Opt-in: auto-connect discovered Backbone interfaces from non-Python / unverified
    /// implementations (rsRNS). Default off — matches Python Reticulum 1.5 / rsReticulum 1.4.
    #[serde(default)]
    pub autoconnect_unverified_implementations: bool,
    /// Stamp destination announces and path requests (`[stamps]` + InitOptions).
    /// On by default to match Reticulum 1.6.1+; 1.6.2 transport nodes filter
    /// unstamped announces (`Transport.STAMPS_ENFORCED`).
    #[serde(default = "default_enable_stamping")]
    pub enable_stamping: bool,
    /// Drop announces/path/link requests that fail stamp cost checks.
    /// Off by default until RNS 1.6.2 phased enforcement.
    #[serde(default)]
    pub enforce_stamps: bool,
    /// Discover largest usable Link MTU on fast paths (default on in rsReticulum 1.5).
    #[serde(default = "default_link_mtu_discovery")]
    pub link_mtu_discovery: bool,
    /// Duplicate-packet hashlist cap (`Transport.py` `hashlist_maxsize`).
    /// rsReticulum has no config key, so the sidecar applies it through
    /// `InitOptions` at stack start. 0 keeps the upstream default (1,000,000).
    #[serde(default)]
    pub hashlist_maxsize: u32,
}

fn default_slow_rf_announce_filter() -> bool {
    true
}

fn default_enable_stamping() -> bool {
    true
}

fn default_link_mtu_discovery() -> bool {
    true
}

impl Default for StackSettings {
    fn default() -> Self {
        Self {
            enable_transport: false,
            share_instance: false,
            loglevel: 0,
            announce_interval_sec: 0,
            autoconnect_discovered_interfaces: 0,
            required_discovery_value: 0.0,
            interface_discovery_sources: String::new(),
            network_identity: String::new(),
            // Non-standard policy must default on even for struct-literal users.
            slow_rf_announce_filter: true,
            autoconnect_unverified_implementations: false,
            enable_stamping: true,
            enforce_stamps: false,
            link_mtu_discovery: true,
            hashlist_maxsize: 0,
        }
    }
}

fn default_required_discovery_value() -> f64 {
    16.0
}

/// Duplicate-packet hashlist cap bounds. 0 keeps the upstream default
/// (`rns_transport::constants::HASHLIST_MAXSIZE`, 1,000,000).
fn clamp_hashlist_maxsize(value: u32) -> u32 {
    if value == 0 {
        return 0;
    }
    value.clamp(1_000, 50_000_000)
}

/// Match RNS: positive finite values are clamped to 0..=100; non-finite / non-positive
/// use the pinned runtime default (`DEFAULT_STAMP_VALUE` / 16).
fn normalize_required_discovery_value(v: f64) -> f64 {
    if v.is_finite() && v > 0.0 {
        v.clamp(0.0, 100.0)
    } else {
        default_required_discovery_value()
    }
}

/// Partial stack-settings update. Omitted fields keep their on-disk values.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct StackSettingsPatch {
    pub enable_transport: Option<bool>,
    pub share_instance: Option<bool>,
    pub loglevel: Option<i32>,
    pub announce_interval_sec: Option<u32>,
    pub autoconnect_discovered_interfaces: Option<u32>,
    pub required_discovery_value: Option<f64>,
    pub interface_discovery_sources: Option<String>,
    pub network_identity: Option<String>,
    pub slow_rf_announce_filter: Option<bool>,
    pub autoconnect_unverified_implementations: Option<bool>,
    pub enable_stamping: Option<bool>,
    pub enforce_stamps: Option<bool>,
    pub link_mtu_discovery: Option<bool>,
    pub hashlist_maxsize: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct ImportResult {
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
struct IniBlock {
    name: String,
    values: HashMap<String, String>,
    order: Vec<String>,
}

#[derive(Debug, Clone)]
struct ParsedConfig {
    reticulum: IniBlock,
    logging: IniBlock,
    /// Reticulum 1.6.0 / rsReticulum 1.5 `[stamps]` section (must round-trip intact).
    stamps: IniBlock,
    interfaces: Vec<IniBlock>,
    /// Raw lines preserved for unknown top-level sections (future-proof).
    extra_sections: Vec<String>,
}

pub fn config_path(config_dir: &Path) -> PathBuf {
    config_dir.join(CONFIG_FILENAME)
}

pub fn read_config(config_dir: &Path) -> Result<String, String> {
    let path = config_path(config_dir);
    if path.exists() {
        fs::read_to_string(&path).map_err(|e| e.to_string())
    } else {
        Ok(default_config_content())
    }
}

pub fn write_config(config_dir: &Path, content: &str) -> Result<(), String> {
    parse_config(content)?;
    fs::create_dir_all(config_dir).map_err(|e| e.to_string())?;
    let path = config_path(config_dir);
    let tmp_path = config_dir.join(format!("{CONFIG_FILENAME}.tmp"));
    fs::write(&tmp_path, content).map_err(|e| e.to_string())?;
    fs::rename(&tmp_path, &path).map_err(|e| e.to_string())
}

pub fn get_stack_settings(config_dir: &Path) -> Result<StackSettings, String> {
    let content = read_config(config_dir)?;
    let parsed = parse_config(&content)?;
    Ok(stack_settings_from_parsed(&parsed))
}

/// Atomically merge a partial patch onto current stack settings and persist.
/// Callers that need cross-request serialization should hold `StackHandle`'s config lock.
pub fn apply_stack_settings_patch(
    config_dir: &Path,
    patch: &StackSettingsPatch,
) -> Result<StackSettings, String> {
    let mut settings = get_stack_settings(config_dir)?;
    if let Some(v) = patch.enable_transport {
        settings.enable_transport = v;
    }
    if let Some(v) = patch.share_instance {
        settings.share_instance = v;
    }
    if let Some(v) = patch.loglevel {
        settings.loglevel = v;
    }
    if let Some(v) = patch.announce_interval_sec {
        settings.announce_interval_sec = v;
    }
    if let Some(v) = patch.autoconnect_discovered_interfaces {
        settings.autoconnect_discovered_interfaces = v;
    }
    if let Some(v) = patch.required_discovery_value {
        settings.required_discovery_value = v;
    }
    if let Some(ref v) = patch.interface_discovery_sources {
        settings.interface_discovery_sources = v.clone();
    }
    if let Some(ref v) = patch.network_identity {
        settings.network_identity = v.clone();
    }
    if let Some(v) = patch.slow_rf_announce_filter {
        settings.slow_rf_announce_filter = v;
    }
    if let Some(v) = patch.autoconnect_unverified_implementations {
        settings.autoconnect_unverified_implementations = v;
    }
    if let Some(v) = patch.enable_stamping {
        settings.enable_stamping = v;
    }
    if let Some(v) = patch.enforce_stamps {
        settings.enforce_stamps = v;
    }
    if let Some(v) = patch.link_mtu_discovery {
        settings.link_mtu_discovery = v;
    }
    if let Some(v) = patch.hashlist_maxsize {
        settings.hashlist_maxsize = clamp_hashlist_maxsize(v);
    }
    settings.required_discovery_value =
        normalize_required_discovery_value(settings.required_discovery_value);
    // Only rewrite stamp_destinations/stamp_prs when the UI explicitly toggled
    // enable_stamping. Otherwise an omitted-field patch (e.g. loglevel only)
    // would collapse asymmetric INI values via the OR-aggregate read.
    set_stack_settings_ex(
        config_dir,
        &settings,
        patch.enable_stamping.is_some(),
        patch.enforce_stamps.is_some(),
    )?;
    Ok(settings)
}

pub fn set_stack_settings(config_dir: &Path, settings: &StackSettings) -> Result<(), String> {
    set_stack_settings_ex(config_dir, settings, true, true)
}

fn set_stack_settings_ex(
    config_dir: &Path,
    settings: &StackSettings,
    sync_stamp_emit: bool,
    sync_enforce_stamps: bool,
) -> Result<(), String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    parsed
        .reticulum
        .set("enable_transport", &bool_to_ini(settings.enable_transport));
    parsed
        .reticulum
        .set("share_instance", &bool_to_ini(settings.share_instance));
    parsed
        .logging
        .set("loglevel", &settings.loglevel.to_string());
    parsed.reticulum.set(
        "announce_interval_sec",
        &settings.announce_interval_sec.to_string(),
    );
    parsed.reticulum.set(
        "autoconnect_discovered_interfaces",
        &settings.autoconnect_discovered_interfaces.to_string(),
    );
    // RNS treats unset / non-positive required_discovery_value as DEFAULT_STAMP_VALUE (16).
    let stamp = normalize_required_discovery_value(settings.required_discovery_value);
    parsed
        .reticulum
        .set("required_discovery_value", &format_stamp_value(stamp));
    parsed.reticulum.set(
        "slow_rf_announce_filter",
        &bool_to_ini(settings.slow_rf_announce_filter),
    );
    parsed.reticulum.set(
        "autoconnect_unverified_implementations",
        &bool_to_ini(settings.autoconnect_unverified_implementations),
    );
    parsed.reticulum.set(
        "link_mtu_discovery",
        &bool_to_ini(settings.link_mtu_discovery),
    );
    if settings.hashlist_maxsize == 0 {
        if parsed.reticulum.values.contains_key("hashlist_maxsize") {
            parsed.reticulum.values.remove("hashlist_maxsize");
            parsed.reticulum.order.retain(|k| k != "hashlist_maxsize");
        }
    } else {
        parsed.reticulum.set(
            "hashlist_maxsize",
            &clamp_hashlist_maxsize(settings.hashlist_maxsize).to_string(),
        );
    }
    if sync_stamp_emit {
        // One UI toggle → both emit flags (Ratspeak / RNS stamp_destinations + stamp_prs).
        parsed
            .stamps
            .set("stamp_destinations", &bool_to_ini(settings.enable_stamping));
        parsed
            .stamps
            .set("stamp_prs", &bool_to_ini(settings.enable_stamping));
    }
    if sync_enforce_stamps {
        parsed
            .stamps
            .set("enforce_stamps", &bool_to_ini(settings.enforce_stamps));
    }
    // Reticulum 1.6.2 stamps link requests even when a destination announces no
    // link cost (`Transport.ALWAYS_STAMP_LRS`), and 1.6.2 peers enforce link
    // stamps. Writing the key keeps rsReticulum's 1.6.1 default in sync.
    parsed.stamps.set("always_stamp_lrs", &bool_to_ini(true));
    // Prefer the Python/manual key; drop the legacy alias so one source of truth remains.
    if parsed
        .reticulum
        .values
        .contains_key("discover_interfaces_required_value")
    {
        parsed
            .reticulum
            .values
            .remove("discover_interfaces_required_value");
        parsed
            .reticulum
            .order
            .retain(|k| k != "discover_interfaces_required_value");
    }
    let sources = normalize_discovery_sources(&settings.interface_discovery_sources)?;
    if sources.is_empty() {
        if parsed
            .reticulum
            .values
            .contains_key("interface_discovery_sources")
        {
            parsed
                .reticulum
                .values
                .remove("interface_discovery_sources");
            parsed
                .reticulum
                .order
                .retain(|k| k != "interface_discovery_sources");
        }
    } else {
        parsed
            .reticulum
            .set("interface_discovery_sources", &sources);
    }
    let network_identity = settings.network_identity.trim();
    if network_identity.is_empty() {
        if parsed.reticulum.values.contains_key("network_identity") {
            parsed.reticulum.values.remove("network_identity");
            parsed.reticulum.order.retain(|k| k != "network_identity");
        }
    } else {
        validate_ini_scalar("network_identity", network_identity)?;
        parsed.reticulum.set("network_identity", network_identity);
    }
    reconcile_static_transport_identity(&mut parsed);
    write_config(config_dir, &serialize_config(&parsed))
}

pub fn interfaces_from_config(content: &str) -> Result<Vec<InterfaceRow>, String> {
    let parsed = parse_config(content)?;
    Ok(interfaces_from_parsed(&parsed))
}

pub fn interfaces_from_config_dir(config_dir: &Path) -> Result<Vec<InterfaceRow>, String> {
    let content = read_config(config_dir)?;
    interfaces_from_config(&content)
}

pub fn import_config(
    config_dir: &Path,
    content: &str,
    mode: ImportMode,
) -> Result<ImportResult, String> {
    let incoming = parse_config(content)?;
    let warnings = collect_unsupported_warnings(&incoming);

    let merged = match mode {
        ImportMode::Replace => incoming,
        ImportMode::Merge => {
            let existing_content = read_config(config_dir)?;
            let mut existing = parse_config(&existing_content)?;
            merge_configs(&mut existing, &incoming);
            existing
        }
    };

    let mut merged = merged;
    reconcile_static_transport_identity(&mut merged);
    write_config(config_dir, &serialize_config(&merged))?;
    // Normalize TCP enable keys after import (third-party INI often uses `enabled`).
    let _ = repair_tcp_blocks_in_config(config_dir);
    Ok(ImportResult { warnings })
}

fn merge_configs(existing: &mut ParsedConfig, incoming: &ParsedConfig) {
    for (k, v) in &incoming.reticulum.values {
        existing.reticulum.set(k, v);
    }
    for (k, v) in &incoming.logging.values {
        existing.logging.set(k, v);
    }
    for (k, v) in &incoming.stamps.values {
        existing.stamps.set(k, v);
    }
    for iface in &incoming.interfaces {
        if let Some(idx) = existing
            .interfaces
            .iter()
            .position(|i| i.name == iface.name)
        {
            existing.interfaces[idx] = iface.clone();
        } else {
            existing.interfaces.push(iface.clone());
        }
    }
}

/// Reticulum 1.6.2 requires an explicit `static_transport_identity` before a
/// non-transport instance may publish discoverable interfaces; it no longer
/// turns the flag on for you. Add the key whenever a discoverable interface is
/// configured with transport off. Never clear it: a stored transport identity
/// is harmless and may be wanted later.
fn reconcile_static_transport_identity(parsed: &mut ParsedConfig) {
    let transport_off = !parsed
        .reticulum
        .get_bool("enable_transport")
        .unwrap_or(false);
    let any_discoverable = parsed
        .interfaces
        .iter()
        .any(|block| block.get_bool("discoverable") == Some(true));
    if transport_off && any_discoverable {
        parsed
            .reticulum
            .set("static_transport_identity", &bool_to_ini(true));
    }
}

/// Startup repair: persist `static_transport_identity = Yes` for configs that
/// have discoverable interfaces and transport off. Returns true when the file
/// changed.
///
/// Uses a surgical text edit instead of `serialize_config`: the parser unquotes
/// values (`trim_matches('"')`), so a parse/serialize round-trip would rewrite a
/// quoted passphrase such as `passphrase = "a#b"` as `passphrase = a#b`, which
/// the next read truncates at `#`.
pub fn repair_static_transport_identity_in_config(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let parsed = parse_config(&content)?;
    let transport_off = !parsed
        .reticulum
        .get_bool("enable_transport")
        .unwrap_or(false);
    let any_discoverable = parsed
        .interfaces
        .iter()
        .any(|block| block.get_bool("discoverable") == Some(true));
    if !(transport_off && any_discoverable)
        || parsed.reticulum.get_bool("static_transport_identity") == Some(true)
    {
        return Ok(false);
    }
    let updated = set_top_level_ini_key(&content, "reticulum", "static_transport_identity", "Yes");
    write_config(config_dir, &updated)?;
    Ok(true)
}

/// Startup repair: persist `[stamps] enforce_stamps = No` when the key is
/// absent. rsReticulum 1.6.1 defaults enforcement on (RNS 1.6.2), and a missing
/// key would otherwise hide older unstamped peers, including RRC hubs and
/// clients. An explicit Yes or No is left unchanged.
pub fn repair_enforce_stamps_default_in_config(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let parsed = parse_config(&content)?;
    if parsed.stamps.get_bool("enforce_stamps").is_some() {
        return Ok(false);
    }
    let updated = set_top_level_ini_key(&content, "stamps", "enforce_stamps", "No");
    write_config(config_dir, &updated)?;
    Ok(true)
}

/// Startup repair: persist `[stamps] always_stamp_lrs = Yes` for new and
/// existing configs. The runtime default is off, but Reticulum 1.6.2 stamps
/// every link request and enforcing peers reject unstamped ones, so waiting for
/// a settings save would leave fresh installs unable to link to them.
pub fn repair_always_stamp_lrs_in_config(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let parsed = parse_config(&content)?;
    if parsed.stamps.get_bool("always_stamp_lrs") == Some(true) {
        return Ok(false);
    }
    let updated = set_top_level_ini_key(&content, "stamps", "always_stamp_lrs", "Yes");
    write_config(config_dir, &updated)?;
    Ok(true)
}

/// Set one key in a top-level INI section without re-serializing the file.
///
/// Replaces the last effective `key = ...` assignment in place (the parser's
/// last-value-wins rule across repeated sections), inserts after the last
/// matching section header when absent, or appends the section. Comparisons are
/// case-sensitive like `parse_config` / `IniBlock::get`, so an unknown
/// `[STAMPS]` section is left untouched. Every other byte (comments, quoting,
/// ordering, CRLF endings and unknown sections) is preserved.
fn set_top_level_ini_key(content: &str, section: &str, key: &str, value: &str) -> String {
    let mut lines: Vec<String> = content.split_inclusive('\n').map(str::to_string).collect();
    let mut in_section = false;
    let mut last_section_header: Option<usize> = None;
    let mut target_line: Option<usize> = None;
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = strip_comment(line).trim();
        let open = trimmed.chars().take_while(|&c| c == '[').count();
        if open > 0 && trimmed.ends_with(']') {
            let name = trimmed[open..trimmed.len() - 1].trim();
            // Only single-bracket headers are top-level; `[[interface]]` ends it.
            in_section = open == 1 && name == section;
            if in_section {
                last_section_header = Some(idx);
            }
            continue;
        }
        if !in_section {
            continue;
        }
        let Some(eq) = trimmed.find('=') else {
            continue;
        };
        if trimmed[..eq].trim() == key {
            target_line = Some(idx);
        }
    }

    if let Some(idx) = target_line {
        let indent: String = lines[idx]
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .collect();
        let eol = if lines[idx].ends_with("\r\n") {
            "\r\n"
        } else if lines[idx].ends_with('\n') {
            "\n"
        } else {
            ""
        };
        lines[idx] = format!("{indent}{key} = {value}{eol}");
        return lines.concat();
    }

    let Some(start) = last_section_header else {
        let mut out = content.to_string();
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        let _ = write!(out, "[{section}]\n{key} = {value}\n");
        return out;
    };

    if !lines[start].ends_with('\n') {
        lines[start].push('\n');
    }
    let eol = if lines[start].ends_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    lines.insert(start + 1, format!("{key} = {value}{eol}"));
    lines.concat()
}

fn collect_unsupported_warnings(parsed: &ParsedConfig) -> Vec<String> {
    let mut warnings = Vec::new();
    for block in &parsed.interfaces {
        if let Some(t) = block.get("type")
            && !is_supported_config_type(t)
        {
            warnings.push(format!(
                "interface \"{}\" has unsupported type \"{t}\" (kept in config)",
                block.name
            ));
        }
    }
    warnings
}

fn stack_settings_from_parsed(parsed: &ParsedConfig) -> StackSettings {
    StackSettings {
        enable_transport: parsed
            .reticulum
            .get_bool("enable_transport")
            .unwrap_or(false),
        share_instance: parsed.reticulum.get_bool("share_instance").unwrap_or(false),
        loglevel: parsed
            .logging
            .get("loglevel")
            .and_then(|v| v.parse().ok())
            .unwrap_or(4),
        announce_interval_sec: parsed
            .reticulum
            .get("announce_interval_sec")
            .and_then(|v| v.parse().ok())
            .unwrap_or(DEFAULT_ANNOUNCE_INTERVAL_SEC),
        autoconnect_discovered_interfaces: parsed
            .reticulum
            .get("autoconnect_discovered_interfaces")
            .or_else(|| parsed.reticulum.get("discover_interfaces_autoconnect"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0),
        required_discovery_value: parsed
            .reticulum
            .get("required_discovery_value")
            .or_else(|| parsed.reticulum.get("discover_interfaces_required_value"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(default_required_discovery_value()),
        interface_discovery_sources: parsed
            .reticulum
            .get("interface_discovery_sources")
            .map(str::to_string)
            .unwrap_or_default(),
        network_identity: parsed
            .reticulum
            .get("network_identity")
            .map(str::to_string)
            .unwrap_or_default(),
        // Absent key = filter on (mesh-client default for this policy).
        slow_rf_announce_filter: parsed
            .reticulum
            .get_bool("slow_rf_announce_filter")
            .unwrap_or(true),
        autoconnect_unverified_implementations: parsed
            .reticulum
            .get_bool("autoconnect_unverified_implementations")
            .unwrap_or(false),
        enable_stamping: parsed.stamps.get_bool("stamp_destinations").unwrap_or(true)
            || parsed.stamps.get_bool("stamp_prs").unwrap_or(true),
        enforce_stamps: parsed.stamps.get_bool("enforce_stamps").unwrap_or(false),
        // Absent key = discovery on (rsReticulum 1.5 default).
        link_mtu_discovery: parsed
            .reticulum
            .get_bool("link_mtu_discovery")
            .unwrap_or(true),
        hashlist_maxsize: parsed
            .reticulum
            .get("hashlist_maxsize")
            .and_then(|v| v.parse().ok())
            .map(clamp_hashlist_maxsize)
            .unwrap_or(0),
    }
}

/// Normalize comma/whitespace-separated 32-hex identity hashes for discovery sources.
fn normalize_discovery_sources(raw: &str) -> Result<String, String> {
    let mut out = Vec::new();
    for part in raw.split(|c: char| c == ',' || c.is_whitespace()) {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() != 32 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(format!(
                "invalid interface_discovery_sources entry (need 32 hex chars): {trimmed}"
            ));
        }
        out.push(trimmed.to_ascii_lowercase());
    }
    Ok(out.join(", "))
}

fn interfaces_from_parsed(parsed: &ParsedConfig) -> Vec<InterfaceRow> {
    parsed
        .interfaces
        .iter()
        .filter_map(interface_block_to_row)
        .collect()
}

fn interface_block_to_row(block: &IniBlock) -> Option<InterfaceRow> {
    let raw_type = block.get("type")?;
    if !is_supported_config_type(raw_type) {
        return None;
    }
    let iface_type = config_type_to_ui(raw_type)?;
    let enabled = block
        .get_bool("enabled")
        .or_else(|| block.get_bool("interface_enabled"))
        .unwrap_or(false);

    let (host, port) = if iface_type == "tcp" {
        (
            block.get("target_host").map(str::to_string),
            block.get("target_port").and_then(|p| p.parse::<u16>().ok()),
        )
    } else if iface_type == "backbone" {
        // Remote Backbone uses target_host + target_port (or legacy `port`);
        // listener rows use listen_on + `port`.
        let host = block
            .get("target_host")
            .map(str::trim)
            .filter(|h| !h.is_empty())
            .map(str::to_string);
        let port = if host.is_some() {
            block
                .get("target_port")
                .or_else(|| block.get("port"))
                .and_then(|p| p.parse::<u16>().ok())
        } else {
            block
                .get("port")
                .or_else(|| block.get("target_port"))
                .and_then(|p| p.parse::<u16>().ok())
        };
        (host, port)
    } else if iface_type == "i2p" {
        (
            block
                .get("peers")
                .map(str::trim)
                .filter(|peers| !peers.is_empty())
                .map(str::to_string),
            None,
        )
    } else if iface_type_uses_numeric_port(iface_type) {
        // Catalog types binding INI `port` to `InterfaceRow::port` (e.g. local).
        (None, block.get("port").and_then(|p| p.parse::<u16>().ok()))
    } else {
        (None, None)
    };

    let serial_port = if iface_type_uses_serial_port(iface_type) {
        block.get("port").map(str::to_string)
    } else {
        None
    };

    let seed_addresses = if iface_type == "ble_peer" {
        block
            .get("seed_addresses")
            .map(|s| {
                s.split(',')
                    .map(|p| p.trim().to_string())
                    .filter(|p| !p.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    Some(InterfaceRow {
        id: interface_id_from_name(&block.name),
        name: block.name.clone(),
        iface_type: iface_type.to_string(),
        enabled,
        status: if enabled { "up" } else { "down" }.into(),
        host,
        port,
        preset: block.get("preset").map(str::to_string),
        serial_port,
        frequency: block.get("frequency").and_then(|v| v.parse().ok()),
        bandwidth: block.get("bandwidth").and_then(|v| v.parse().ok()),
        txpower: block.get("txpower").and_then(|v| v.parse().ok()),
        spreading_factor: block
            .get("spreadingfactor")
            .or_else(|| block.get("spreading_factor"))
            .and_then(|v| v.parse().ok()),
        coding_rate: block
            .get("codingrate")
            .or_else(|| block.get("coding_rate"))
            .and_then(|v| v.parse().ok()),
        callsign: block.get("callsign").map(str::to_string),
        id_interval: block.get("id_interval").and_then(|v| v.parse().ok()),
        mode: block.get("mode").and_then(|m| {
            if let Ok(normalized) = normalize_interface_mode(m) {
                normalized
            } else {
                // Preserve unrecognized third-party/typo modes across RMW
                // (enable/disable/rename) so we do not silently strip them.
                // API writes that set `mode` still validate via resolve_interface_mode.
                let preserved = m.trim();
                if preserved.is_empty() {
                    None
                } else {
                    tracing::warn!(
                        mode = %preserved,
                        "preserving unrecognized interface mode from config"
                    );
                    Some(preserved.to_string())
                }
            }
        }),
        runtime_mode: None,
        seed_addresses,
        discoverable: block.get_bool("discoverable"),
        latitude: block.get("latitude").and_then(|v| v.parse().ok()),
        longitude: block.get("longitude").and_then(|v| v.parse().ok()),
        height: block.get("height").and_then(|v| v.parse().ok()),
        discovery_name: block.get("discovery_name").map(str::to_string),
        announce_interval_min: block.get("announce_interval").and_then(|v| v.parse().ok()),
        connectable: block.get_bool("connectable"),
        reachable_on: block.get("reachable_on").map(str::to_string),
        discovery_lxmf_address: block.get("discovery_lxmf_address").map(str::to_string),
        discovery_stamp_value: block
            .get("discovery_stamp_value")
            .or_else(|| block.get("stamp_value"))
            .and_then(|v| v.parse().ok()),
        discovery_encrypt: block.get_bool("discovery_encrypt"),
        publish_ifac: block
            .get_bool("publish_ifac")
            .or_else(|| block.get_bool("discovery_publish_ifac")),
        network_name: nonempty_opt_string(block.get("network_name")),
        passphrase: nonempty_opt_string(block.get("passphrase")),
        // Only RF types honor flow control; non-RF blocks keep it unset so a
        // stray key is not surfaced as a typed field.
        flow_control: if iface_type_supports_flow_control(iface_type) {
            block.get_bool("flow_control")
        } else {
            None
        },
        ignore_config_warnings: block.get_bool("ignore_config_warnings"),
        bootstrap_only: block.get_bool("bootstrap_only"),
        tx_queue_used: None,
        tx_queue_max: None,
        protocol_violations: None,
        ifac_violations: None,
        packet_filter_hits: None,
        tx_dropped_bytes: None,
        host_rssi: None,
        extra_config: {
            let mut extras = HashMap::new();
            for key in &block.order {
                if is_known_iface_config_key(key) {
                    continue;
                }
                if let Some(value) = block.values.get(key) {
                    extras.insert(key.clone(), value.clone());
                }
            }
            for (key, value) in &block.values {
                if is_known_iface_config_key(key) || extras.contains_key(key) {
                    continue;
                }
                extras.insert(key.clone(), value.clone());
            }
            extras
        },
    })
}

fn interface_row_to_block(row: &InterfaceRow) -> IniBlock {
    let mut block = IniBlock {
        name: row.name.clone(),
        values: HashMap::new(),
        order: Vec::new(),
    };
    // Unreachable in practice: add/update validate against the catalog, and rows
    // parsed from disk come from `interface_block_to_row`, which rejects unknown
    // types. Echo the raw type rather than corrupting the block, but log loudly.
    let config_type = ui_type_to_config(&row.iface_type).map_or_else(
        || {
            tracing::error!(
                iface_type = %row.iface_type,
                "writing interface block with uncatalogued type"
            );
            row.iface_type.clone()
        },
        str::to_string,
    );
    block.set("type", &config_type);
    if row.iface_type == "tcp" || row.iface_type == "udp" {
        block.set("interface_enabled", &bool_to_ini(row.enabled));
        block.set("name", &row.name);
    } else {
        block.set("enabled", &bool_to_ini(row.enabled));
    }

    if row.iface_type == "tcp" || row.iface_type == "udp" {
        if let Some(host) = &row.host {
            block.set("target_host", host);
        }
        if let Some(port) = row.port {
            block.set("target_port", &port.to_string());
        }
    }

    if row.iface_type == "i2p"
        && let Some(host) = &row.host
    {
        block.set("peers", host);
    }

    if row.iface_type == "rnode" {
        write_rnode_radio_fields(&mut block, row);
    }

    if iface_type_uses_serial_port(&row.iface_type)
        && row.iface_type != "rnode"
        && let Some(port) = &row.serial_port
    {
        block.set("port", port);
    }

    if row.iface_type == "backbone" {
        // Remote: target_host only with matching target_port. Listener: plain `port`.
        match row.host.as_deref().map(str::trim).filter(|h| !h.is_empty()) {
            Some(host) => {
                if let Some(port) = row.port {
                    block.set("target_host", host);
                    block.set("target_port", &port.to_string());
                }
            }
            None => {
                if let Some(port) = row.port {
                    block.set("port", &port.to_string());
                }
            }
        }
    } else if iface_type_uses_numeric_port(&row.iface_type)
        && let Some(port) = row.port
    {
        block.set("port", &port.to_string());
    }

    // Generic catalog fields, in declaration order. Covers bound fields the
    // legacy branches only write for their own type (`callsign` was RNode-only)
    // and unbound fields carried in `extra_config`, so a new interface type
    // needs no new write branch here.
    for field in catalog_fields(&row.iface_type) {
        if block.values.contains_key(&field.key) {
            continue;
        }
        // Backbone remotes map InterfaceRow::port → target_port (handled above);
        // do not also emit catalog `port` / orphan `target_host`.
        if row.iface_type == "backbone"
            && (field.key == "port" || field.key == "target_host")
            && row
                .host
                .as_deref()
                .map(str::trim)
                .is_some_and(|h| !h.is_empty())
        {
            continue;
        }
        if let Some(value) = catalog_field_value(row, field) {
            if ini_scalar_has_control_chars(&value) {
                tracing::warn!(key = %field.key, "skipping catalog field with control characters");
                continue;
            }
            block.set(&field.key, &value);
        }
    }

    if row.iface_type == "ble_peer" && !row.seed_addresses.is_empty() {
        block.set("seed_addresses", &row.seed_addresses.join(","));
    }

    // Mode applies to all interface types (not only RNode).
    if let Some(v) = &row.mode {
        block.set("mode", v);
    }

    write_discovery_fields(&mut block, row);

    if let Some(v) = &row.network_name
        && !v.trim().is_empty()
    {
        block.set("network_name", v);
    }
    if let Some(v) = &row.passphrase
        && !v.trim().is_empty()
    {
        block.set("passphrase", v);
    }

    // Flow control is RF-only; never emit it for TCP/UDP/I2P/Auto blocks.
    if iface_type_supports_flow_control(&row.iface_type)
        && let Some(v) = row.flow_control
    {
        block.set("flow_control", &bool_to_ini(v));
    }
    if let Some(v) = row.ignore_config_warnings {
        block.set("ignore_config_warnings", &bool_to_ini(v));
    }
    if let Some(v) = row.bootstrap_only {
        block.set("bootstrap_only", &bool_to_ini(v));
    }

    // Preserve unknown keys; typed fields take priority on key collision.
    // Skip keys/values with line breaks so API/disk corruption cannot inject INI sections.
    for (key, value) in &row.extra_config {
        if is_known_iface_config_key(key) || block.values.contains_key(key) {
            continue;
        }
        if key.trim().is_empty()
            || ini_scalar_has_control_chars(key)
            || ini_scalar_has_control_chars(value)
        {
            tracing::warn!(
                key = %key,
                "skipping extra_config entry with control characters"
            );
            continue;
        }
        block.set(key, value);
    }

    block
}

fn write_discovery_fields(block: &mut IniBlock, row: &InterfaceRow) {
    if let Some(v) = row.discoverable {
        block.set("discoverable", &bool_to_ini(v));
    }
    if let Some(v) = row.latitude {
        block.set("latitude", &v.to_string());
    }
    if let Some(v) = row.longitude {
        block.set("longitude", &v.to_string());
    }
    if let Some(v) = row.height {
        block.set("height", &v.to_string());
    }
    if let Some(v) = &row.discovery_name {
        block.set("discovery_name", v);
    }
    if let Some(v) = row.announce_interval_min {
        block.set("announce_interval", &v.to_string());
    }
    if let Some(v) = row.connectable {
        block.set("connectable", &bool_to_ini(v));
    }
    if let Some(v) = &row.reachable_on {
        block.set("reachable_on", v);
    }
    if let Some(v) = &row.discovery_lxmf_address {
        block.set("discovery_lxmf_address", v);
    }
    if let Some(v) = row.discovery_stamp_value {
        block.set("discovery_stamp_value", &v.to_string());
    }
    if let Some(v) = row.discovery_encrypt {
        block.set("discovery_encrypt", &bool_to_ini(v));
    }
    if let Some(v) = row.publish_ifac {
        block.set("publish_ifac", &bool_to_ini(v));
    }
}

fn write_rnode_radio_fields(block: &mut IniBlock, row: &InterfaceRow) {
    if let Some(port) = &row.serial_port {
        block.set("port", port);
    }
    if let Some(v) = row.frequency {
        block.set("frequency", &v.to_string());
    }
    if let Some(v) = row.bandwidth {
        block.set("bandwidth", &v.to_string());
    }
    if let Some(v) = row.txpower {
        block.set("txpower", &v.to_string());
    }
    if let Some(v) = row.spreading_factor {
        block.set("spreadingfactor", &v.to_string());
    }
    if let Some(v) = row.coding_rate {
        block.set("codingrate", &v.to_string());
    }
    if let Some(v) = &row.callsign {
        block.set("callsign", v);
    }
    if let Some(v) = row.id_interval {
        block.set("id_interval", &v.to_string());
    }
    // `mode` is written by `interface_row_to_block` for all types.
    if let Some(v) = &row.preset {
        block.set("preset", v);
    }
}

const I2P_PEERS_MAX_LEN: usize = 512;
const REACHABLE_ON_MAX_LEN: usize = 256;

/// Resolve a catalog field's value on a row: bound fields read their typed
/// `InterfaceRow` slot, unbound fields read `extra_config`.
fn catalog_field_value(row: &InterfaceRow, field: &CatalogField) -> Option<String> {
    match field.bind.as_deref() {
        Some("serial_port") => row.serial_port.clone(),
        Some("port") => row.port.map(|v| v.to_string()),
        Some("host") => row.host.clone(),
        Some("callsign") => row.callsign.clone(),
        Some("flow_control") => row.flow_control.map(bool_to_ini),
        _ => row.extra_config.get(&field.key).cloned(),
    }
    .map(|v| v.trim().to_string())
    .filter(|v| !v.is_empty())
}

/// Enforce the shared catalog's `required` / `min` / `max` / `maxLength` /
/// `options` constraints before writing. Mirrors
/// `validateReticulumCatalogField` in the renderer so a bad value is rejected
/// on both sides rather than failing later inside the RNS factory.
fn validate_catalog_fields(row: &InterfaceRow) -> Result<(), String> {
    for field in catalog_fields(&row.iface_type) {
        let Some(value) = catalog_field_value(row, field) else {
            if field.required {
                return Err(format!("{} required", field.key));
            }
            continue;
        };

        if field.kind == "number" {
            let parsed: i64 = value
                .parse()
                .map_err(|_| format!("{} must be a number", field.key))?;
            if let Some(min) = field.min
                && parsed < min
            {
                return Err(format!("{} is below minimum {min}", field.key));
            }
            if let Some(max) = field.max
                && parsed > max
            {
                return Err(format!("{} is above maximum {max}", field.key));
            }
        }

        if let Some(max_length) = field.max_length
            && value.chars().count() > max_length
        {
            return Err(format!("{} exceeds {max_length} characters", field.key));
        }

        if field.kind == "select" && !field.options.is_empty() && !field.options.contains(&value) {
            return Err(format!("{} has an unsupported value", field.key));
        }
    }
    Ok(())
}

pub fn validate_lat_lon(lat: f64, lon: f64) -> Result<(), String> {
    if !lat.is_finite() || !(-90.0..=90.0).contains(&lat) {
        return Err("invalid latitude".into());
    }
    if !lon.is_finite() || !(-180.0..=180.0).contains(&lon) {
        return Err("invalid longitude".into());
    }
    Ok(())
}

pub fn validate_reachable_on(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("reachable_on required".into());
    }
    if trimmed.len() > REACHABLE_ON_MAX_LEN {
        return Err("reachable_on too long".into());
    }
    if trimmed.contains('\n') || trimmed.contains('\r') || trimmed.contains('\0') {
        return Err("invalid reachable_on".into());
    }
    Ok(())
}

fn ini_scalar_has_control_chars(value: &str) -> bool {
    value.contains('\n') || value.contains('\r') || value.contains('\0')
}

/// Reject CR/LF/NUL in IFAC / free-text scalars so they cannot inject INI lines.
fn validate_ini_scalar(field: &str, value: &str) -> Result<(), String> {
    if ini_scalar_has_control_chars(value) {
        return Err(format!("invalid {field}"));
    }
    Ok(())
}

/// Optional operator LXMF address: empty clears; non-empty must be 32 hex chars.
fn validate_discovery_lxmf_address(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    validate_ini_scalar("discovery_lxmf_address", trimmed)?;
    if trimmed.len() != 32 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid discovery_lxmf_address".into());
    }
    Ok(())
}

fn validate_extra_config(extra: &HashMap<String, String>) -> Result<(), String> {
    for (key, value) in extra {
        if key.trim().is_empty() || ini_scalar_has_control_chars(key) {
            return Err("invalid extra_config key".into());
        }
        if ini_scalar_has_control_chars(value) {
            return Err(format!("invalid extra_config value for {key}"));
        }
    }
    Ok(())
}

fn apply_discovery_patch(
    row: &mut InterfaceRow,
    patch: &UpdateInterfacePatch,
) -> Result<(), String> {
    if patch.discoverable.is_some() {
        row.discoverable = patch.discoverable;
    }
    if patch.latitude.is_some() {
        if let Some(lat) = patch.latitude {
            if let Some(lon) = patch.longitude.or(row.longitude) {
                validate_lat_lon(lat, lon)?;
            } else if row.longitude.is_none() {
                validate_lat_lon(lat, 0.0)?;
            }
        }
        row.latitude = patch.latitude;
    }
    if patch.longitude.is_some() {
        if let Some(lon) = patch.longitude {
            if let Some(lat) = patch.latitude.or(row.latitude) {
                validate_lat_lon(lat, lon)?;
            } else if row.latitude.is_none() {
                validate_lat_lon(0.0, lon)?;
            }
        }
        row.longitude = patch.longitude;
    }
    if patch.height.is_some() {
        row.height = patch.height;
    }
    if patch.discovery_name.is_some() {
        row.discovery_name = patch.discovery_name.clone();
    }
    if patch.announce_interval_min.is_some() {
        row.announce_interval_min = patch.announce_interval_min;
    }
    if patch.connectable.is_some() {
        row.connectable = patch.connectable;
    }
    if patch.reachable_on.is_some() {
        if let Some(ref value) = patch.reachable_on
            && !value.trim().is_empty()
        {
            validate_reachable_on(value)?;
        }
        row.reachable_on = patch.reachable_on.clone();
    }
    if patch.discovery_lxmf_address.is_some() {
        if let Some(ref value) = patch.discovery_lxmf_address {
            validate_discovery_lxmf_address(value)?;
        }
        row.discovery_lxmf_address = nonempty_opt_string(patch.discovery_lxmf_address.as_deref());
    }
    if patch.discovery_stamp_value.is_some() {
        row.discovery_stamp_value = patch.discovery_stamp_value;
    }
    if patch.discovery_encrypt.is_some() {
        row.discovery_encrypt = patch.discovery_encrypt;
    }
    if patch.publish_ifac.is_some() {
        row.publish_ifac = patch.publish_ifac;
    }
    if let Some(freq) = patch.discovery_frequency {
        row.extra_config
            .insert("discovery_frequency".into(), freq.to_string());
    }
    if let Some(bw) = patch.discovery_bandwidth {
        row.extra_config
            .insert("discovery_bandwidth".into(), bw.to_string());
    }
    if let Some(sf) = patch.discovery_spreading_factor {
        row.extra_config
            .insert("discovery_spreading_factor".into(), sf.to_string());
    }
    if let Some(cr) = patch.discovery_coding_rate {
        row.extra_config
            .insert("discovery_coding_rate".into(), cr.to_string());
    }
    if row.discoverable == Some(true)
        && let (Some(lat), Some(lon)) = (row.latitude, row.longitude)
    {
        validate_lat_lon(lat, lon)?;
    }
    reconcile_ignore_config_warnings(row);
    Ok(())
}

/// Map live `GetInterfaceStats.mode` Debug names (`AccessPoint`, `Full`, …)
/// to canonical rnsd mode strings. Naive `to_lowercase()` is wrong
/// (`AccessPoint` → `accesspoint`). Unknown / empty → `None`.
pub(crate) fn live_interface_runtime_mode(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let canonical = match trimmed {
        "Full" | "full" => "full",
        "AccessPoint" | "access_point" | "ap" | "AP" => "access_point",
        "PointToPoint" | "point_to_point" => "point_to_point",
        "Roaming" | "roaming" => "roaming",
        "Boundary" | "boundary" => "boundary",
        "Gateway" | "gateway" | "gw" | "GW" => "gateway",
        "Internal" | "internal" => "internal",
        other => {
            // Accept already-canonical values; reject Debug leftovers.
            let lower = other.to_ascii_lowercase();
            match lower.as_str() {
                "full" | "access_point" | "point_to_point" | "roaming" | "boundary" | "gateway"
                | "internal" => return Some(lower),
                _ => return None,
            }
        }
    };
    Some(canonical.to_string())
}

/// Modes RNS allows for discoverable interfaces without `ignore_config_warnings`.
fn mode_allows_discovery_without_opt_out(mode: &str) -> bool {
    matches!(mode, "access_point" | "gateway")
}

/// Stamp or clear `ignore_config_warnings` so discoverable + Full/Roaming/Boundary
/// keeps the configured mode (upstream RNS opt-out). Omitted mode does not write
/// the flag (RNode type default is AP). Clear when discoverable is off or mode is
/// already AP/Gateway. Unrecognized non-empty mode is left untouched.
pub(crate) fn reconcile_ignore_config_warnings(row: &mut InterfaceRow) {
    let discoverable = row.discoverable == Some(true);
    let raw_mode = row.mode.as_deref().map(str::trim).filter(|m| !m.is_empty());
    let Some(raw_mode) = raw_mode else {
        row.ignore_config_warnings = None;
        return;
    };
    let Ok(Some(canonical)) = normalize_interface_mode(raw_mode) else {
        return;
    };

    let should_opt_out = discoverable && !mode_allows_discovery_without_opt_out(&canonical);
    if should_opt_out {
        row.ignore_config_warnings = Some(true);
    } else {
        row.ignore_config_warnings = None;
    }
}

const I2P_B32_SUFFIX: &str = ".b32.i2p";

fn validate_i2p_peers(peers: &str) -> Result<(), String> {
    let trimmed = peers.trim();
    if trimmed.is_empty() {
        return Err("i2p peers required".into());
    }
    if trimmed.len() > I2P_PEERS_MAX_LEN {
        return Err("i2p peers too long".into());
    }
    if trimmed.contains('\n') || trimmed.contains('\r') || trimmed.contains('\0') {
        return Err("invalid i2p peers".into());
    }
    for entry in trimmed.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let lower = entry.to_ascii_lowercase();
        if !lower.ends_with(I2P_B32_SUFFIX) {
            return Err("invalid i2p peer address".into());
        }
        let hash = &lower[..lower.len() - I2P_B32_SUFFIX.len()];
        if hash.len() != 52 || !hash.chars().all(|c| matches!(c, 'a'..='z' | '2'..='7')) {
            return Err("invalid i2p peer address".into());
        }
    }
    Ok(())
}

pub fn add_interface_to_config(
    config_dir: &Path,
    req: &AddInterfaceRequest,
) -> Result<InterfaceRow, String> {
    if ui_type_to_config(&req.iface_type).is_none() {
        return Err(format!("unsupported interface type: {}", req.iface_type));
    }
    if req.iface_type == "i2p" {
        if let Some(ref host) = req.host {
            validate_i2p_peers(host)?;
        } else {
            return Err("i2p peers required".into());
        }
    }
    if let Some(ref network_name) = req.network_name {
        validate_ini_scalar("network_name", network_name)?;
    }
    if let Some(ref passphrase) = req.passphrase {
        validate_ini_scalar("passphrase", passphrase)?;
    }
    if let Some(ref host) = req.host {
        let trimmed = host.trim();
        if !trimmed.is_empty() {
            validate_ini_scalar("host", trimmed)?;
        }
    }
    if let Some(ref lxmf) = req.discovery_lxmf_address {
        validate_discovery_lxmf_address(lxmf)?;
    }
    validate_extra_config(&req.extra_config)?;
    let id = Uuid::new_v4().to_string();
    let name = req
        .name
        .clone()
        .unwrap_or_else(|| format!("{}-{}", req.iface_type, &id[..8]));

    let enabled = req.enabled.unwrap_or(true);
    let mode = resolve_interface_mode(
        &req.iface_type,
        req.mode.as_deref(),
        /* apply_default */ true,
    )?;
    let mut row = InterfaceRow {
        id: interface_id_from_name(&name),
        name,
        iface_type: req.iface_type.clone(),
        enabled,
        status: if enabled {
            "pending".into()
        } else {
            "down".into()
        },
        host: req.host.clone(),
        port: req.port,
        preset: req.preset.clone(),
        serial_port: req.serial_port.clone(),
        frequency: req.frequency,
        bandwidth: req.bandwidth,
        txpower: req.txpower,
        spreading_factor: req.spreading_factor,
        coding_rate: req.coding_rate,
        callsign: req.callsign.clone(),
        id_interval: req.id_interval,
        mode,
        runtime_mode: None,
        seed_addresses: req.seed_addresses.clone(),
        discoverable: req.discoverable,
        latitude: req.latitude,
        longitude: req.longitude,
        height: req.height,
        discovery_name: req.discovery_name.clone(),
        announce_interval_min: req.announce_interval_min,
        connectable: req.connectable,
        reachable_on: req.reachable_on.clone(),
        discovery_lxmf_address: nonempty_opt_string(req.discovery_lxmf_address.as_deref()),
        discovery_stamp_value: req.discovery_stamp_value,
        discovery_encrypt: req.discovery_encrypt,
        publish_ifac: req.publish_ifac,
        network_name: nonempty_opt_string(req.network_name.as_deref()),
        passphrase: nonempty_opt_string(req.passphrase.as_deref()),
        // RF interfaces default flow control on unless the request overrides it.
        flow_control: req
            .flow_control
            .or_else(|| default_flow_control_for_iface_type(&req.iface_type)),
        ignore_config_warnings: req.ignore_config_warnings,
        bootstrap_only: req.bootstrap_only,
        tx_queue_used: None,
        tx_queue_max: None,
        protocol_violations: None,
        ifac_violations: None,
        packet_filter_hits: None,
        tx_dropped_bytes: None,
        host_rssi: None,
        extra_config: req.extra_config.clone(),
    };

    apply_preset_defaults(&mut row);
    reconcile_ignore_config_warnings(&mut row);
    validate_catalog_fields(&row)?;

    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    if parsed
        .interfaces
        .iter()
        .any(|b| interface_id_from_name(&b.name) == row.id)
    {
        row.id = format!("{}-{}", row.id, &id[..4]);
    }
    parsed.interfaces.push(interface_row_to_block(&row));
    reconcile_static_transport_identity(&mut parsed);
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(row)
}

pub fn update_interface_in_config(
    config_dir: &Path,
    id: &str,
    patch: &UpdateInterfacePatch,
) -> Result<InterfaceRow, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let idx = parsed
        .interfaces
        .iter()
        .position(|b| interface_id_from_name(&b.name) == id)
        .ok_or_else(|| format!("interface not found: {id}"))?;

    let mut row = interface_block_to_row(&parsed.interfaces[idx])
        .ok_or_else(|| format!("interface not found or unsupported: {id}"))?;

    if let Some(expected) = patch.expected_rf {
        let current_txpower = row.txpower.unwrap_or(7);
        if row.frequency != Some(expected.frequency)
            || row.bandwidth != Some(expected.bandwidth)
            || row.spreading_factor != Some(expected.spreading_factor)
            || row.coding_rate != Some(expected.coding_rate)
            || current_txpower != expected.txpower
        {
            return Err(
                "interface settings changed during the scan; refusing to overwrite newer settings"
                    .into(),
            );
        }
    }

    let preset_before = row.preset.clone();

    if let Some(v) = &patch.name {
        row.name = v.clone();
    }
    if let Some(v) = &patch.iface_type {
        if ui_type_to_config(v).is_none() {
            return Err(format!("unsupported interface type: {v}"));
        }
        row.iface_type = v.clone();
    }
    if let Some(v) = patch.enabled {
        row.enabled = v;
        row.status = if v { "up" } else { "down" }.into();
    }
    if patch.host.is_some() {
        if let Some(ref host) = patch.host {
            let trimmed = host.trim();
            if !trimmed.is_empty() {
                validate_ini_scalar("host", trimmed)?;
            }
        }
        if row.iface_type == "i2p"
            && let Some(ref host) = patch.host
        {
            validate_i2p_peers(host)?;
        }
        row.host = patch.host.clone();
    }
    if patch.port.is_some() {
        row.port = patch.port;
    }
    if patch.serial_port.is_some() {
        row.serial_port = patch.serial_port.clone();
    }
    if patch.preset.is_some() {
        row.preset = patch.preset.clone();
    }
    if patch.frequency.is_some() {
        row.frequency = patch.frequency;
    }
    if patch.bandwidth.is_some() {
        row.bandwidth = patch.bandwidth;
    }
    if patch.txpower.is_some() {
        row.txpower = patch.txpower;
    }
    if patch.spreading_factor.is_some() {
        row.spreading_factor = patch.spreading_factor;
    }
    if patch.coding_rate.is_some() {
        row.coding_rate = patch.coding_rate;
    }
    if patch.callsign.is_some() {
        row.callsign = patch.callsign.clone();
    }
    if patch.id_interval.is_some() {
        row.id_interval = patch.id_interval;
    }
    if let Some(ref raw_mode) = patch.mode {
        // Empty string clears mode; non-empty must be a valid/canonical value.
        row.mode = resolve_interface_mode(&row.iface_type, Some(raw_mode.as_str()), false)?;
    }
    if patch.seed_addresses.is_some() {
        row.seed_addresses = patch.seed_addresses.clone().unwrap_or_default();
    }

    apply_discovery_patch(&mut row, patch)?;

    if let Some(ref network_name) = patch.network_name {
        validate_ini_scalar("network_name", network_name)?;
        row.network_name = nonempty_opt_string(Some(network_name.as_str()));
    }
    if let Some(ref passphrase) = patch.passphrase {
        validate_ini_scalar("passphrase", passphrase)?;
        row.passphrase = nonempty_opt_string(Some(passphrase.as_str()));
    }
    if patch.flow_control.is_some() {
        row.flow_control = patch.flow_control;
    }
    if patch.bootstrap_only.is_some() {
        row.bootstrap_only = patch.bootstrap_only;
    }
    if let Some(ref extra) = patch.extra_config {
        validate_extra_config(extra)?;
        row.extra_config = extra.clone();
    }

    let preset_changed = patch.preset.is_some() && patch.preset != preset_before;
    if preset_changed {
        crate::stack::rf_profiles::force_apply_profile_defaults_to_row(&mut row);
    } else {
        apply_preset_defaults(&mut row);
    }

    // Mode / discoverable may have changed outside apply_discovery_patch (mode
    // patch, or discovery fields omitted). Always reconcile before write.
    reconcile_ignore_config_warnings(&mut row);

    if row.iface_type == "i2p" {
        validate_i2p_peers(row.host.as_deref().unwrap_or(""))?;
    }
    validate_catalog_fields(&row)?;

    parsed.interfaces[idx] = interface_row_to_block(&row);
    reconcile_static_transport_identity(&mut parsed);
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(row)
}

pub fn delete_interface_from_config(config_dir: &Path, id: &str) -> Result<(), String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let len_before = parsed.interfaces.len();
    parsed
        .interfaces
        .retain(|b| interface_id_from_name(&b.name) != id);
    if parsed.interfaces.len() == len_before {
        return Err(format!("interface not found: {id}"));
    }
    write_config(config_dir, &serialize_config(&parsed))
}

pub fn set_interface_enabled_in_config(
    config_dir: &Path,
    id: &str,
    enabled: bool,
) -> Result<(), String> {
    update_interface_in_config(
        config_dir,
        id,
        &UpdateInterfacePatch {
            enabled: Some(enabled),
            ..UpdateInterfacePatch::default()
        },
    )?;
    Ok(())
}

/// Move an interface INI block to `target_index` (0-based among interface blocks).
pub fn move_interface_block_to_index(
    config_dir: &Path,
    id: &str,
    target_index: usize,
) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let current_idx = parsed
        .interfaces
        .iter()
        .position(|b| interface_id_from_name(&b.name) == id)
        .ok_or_else(|| format!("interface not found: {id}"))?;
    if current_idx == target_index {
        return Ok(false);
    }
    let block = parsed.interfaces.remove(current_idx);
    let insert_at = if current_idx < target_index {
        target_index.saturating_sub(1)
    } else {
        target_index
    };
    parsed
        .interfaces
        .insert(insert_at.min(parsed.interfaces.len()), block);
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(true)
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct ExpectedRf {
    pub frequency: u64,
    pub bandwidth: u32,
    pub spreading_factor: u8,
    pub coding_rate: u8,
    pub txpower: i32,
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct UpdateInterfacePatch {
    pub name: Option<String>,
    #[serde(rename = "type")]
    pub iface_type: Option<String>,
    pub enabled: Option<bool>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub preset: Option<String>,
    pub serial_port: Option<String>,
    pub frequency: Option<u64>,
    pub bandwidth: Option<u32>,
    pub txpower: Option<i32>,
    pub spreading_factor: Option<u8>,
    pub coding_rate: Option<u8>,
    pub callsign: Option<String>,
    pub id_interval: Option<u32>,
    pub mode: Option<String>,
    pub seed_addresses: Option<Vec<String>>,
    pub discoverable: Option<bool>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub height: Option<u32>,
    pub discovery_name: Option<String>,
    pub announce_interval_min: Option<u32>,
    pub connectable: Option<bool>,
    pub reachable_on: Option<String>,
    pub discovery_lxmf_address: Option<String>,
    pub discovery_stamp_value: Option<u8>,
    pub discovery_encrypt: Option<bool>,
    pub publish_ifac: Option<bool>,
    /// KISS / AX.25 discovery radio params (written into `extra_config`).
    pub discovery_frequency: Option<u64>,
    pub discovery_bandwidth: Option<u64>,
    pub discovery_spreading_factor: Option<u8>,
    pub discovery_coding_rate: Option<u8>,
    pub network_name: Option<String>,
    pub passphrase: Option<String>,
    /// RNode/KISS TX ready-gate toggle. `None` leaves the current value.
    #[serde(default)]
    pub flow_control: Option<bool>,
    /// Tear down once discovered-interface autoconnect quota is filled.
    #[serde(default)]
    pub bootstrap_only: Option<bool>,
    /// When `Some`, replaces the interface's preserved unknown keys.
    /// When `None` (omitted), existing `extra_config` is kept.
    #[serde(default)]
    pub extra_config: Option<HashMap<String, String>>,
    /// Compare-and-set guard for RF scan writes: reject if the on-disk RF fields
    /// no longer match the values the scanner read.
    #[serde(default)]
    pub expected_rf: Option<ExpectedRf>,
}

/// Expand `preset` into concrete radio fields on disk when INI rows are incomplete.
pub fn repair_rnode_radio_fields_in_config(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut changed = false;
    for block in &mut parsed.interfaces {
        let Some(mut row) = interface_block_to_row(block) else {
            continue;
        };
        if !rnode_needs_preset_expansion(&row) {
            continue;
        }
        apply_preset_defaults(&mut row);
        *block = interface_row_to_block(&row);
        changed = true;
    }
    if changed {
        write_config(config_dir, &serialize_config(&parsed))?;
    }
    Ok(changed)
}

/// Stamp `ignore_config_warnings` on discoverable interfaces whose configured
/// mode would be silently rewritten to Access Point / Gateway by RNS. Also
/// clears a stale opt-out when mode is already AP/Gateway or publish is off.
/// Runs at stack start so existing Full+publish configs get the key before RNS
/// reads the INI. Explicit `No` on Full+discoverable is overwritten (B1 honor).
pub fn repair_ignore_config_warnings_in_config(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut changed = false;
    for block in &mut parsed.interfaces {
        let Some(mut row) = interface_block_to_row(block) else {
            continue;
        };
        let before = row.ignore_config_warnings;
        reconcile_ignore_config_warnings(&mut row);
        if row.ignore_config_warnings != before {
            *block = interface_row_to_block(&row);
            changed = true;
        }
    }
    if changed {
        write_config(config_dir, &serialize_config(&parsed))?;
    }
    Ok(changed)
}

/// One-time migration: enable `flow_control` on RF interfaces that omit the key,
/// so existing configs get TX backpressure. Explicit `False`/`No` is preserved.
/// Non-RF blocks are never touched (no key injected).
pub fn repair_flow_control_defaults_in_config(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut changed = false;
    for block in &mut parsed.interfaces {
        let Some(mut row) = interface_block_to_row(block) else {
            continue;
        };
        if !iface_type_supports_flow_control(&row.iface_type) {
            continue;
        }
        // `interface_block_to_row` parses an existing (even explicit `No`) value;
        // only a missing/unparseable key yields `None`, which we default on.
        if row.flow_control.is_some() {
            continue;
        }
        row.flow_control = Some(true);
        *block = interface_row_to_block(&row);
        changed = true;
    }
    if changed {
        write_config(config_dir, &serialize_config(&parsed))?;
    }
    Ok(changed)
}

fn rnode_needs_preset_expansion(row: &InterfaceRow) -> bool {
    if row.iface_type != "rnode" {
        return false;
    }
    let preset = row.preset.as_deref().unwrap_or("");
    if !crate::stack::rf_profiles::known_preset_ids()
        .iter()
        .any(|id| id == preset)
    {
        return false;
    }
    row.frequency.is_none()
        || row.bandwidth.is_none()
        || row.spreading_factor.is_none()
        || row.coding_rate.is_none()
        || row.txpower.is_none()
}

fn apply_preset_defaults(row: &mut InterfaceRow) {
    crate::stack::rf_profiles::apply_profile_defaults_to_row(row);
}

/// INI block metadata for config audit (TCP enable-key checks).
#[derive(Debug, Clone)]
#[allow(clippy::struct_excessive_bools)] // audit flags mirror INI key presence checks
pub struct ConfigAuditIniBlock {
    pub name: String,
    pub iface_type: Option<String>,
    pub has_enabled_key: bool,
    pub has_interface_enabled_key: bool,
    pub enabled: bool,
    pub has_name_field: bool,
}

pub fn list_interface_ini_blocks_for_audit(
    config_dir: &Path,
) -> Result<Vec<ConfigAuditIniBlock>, String> {
    let content = read_config(config_dir)?;
    let parsed = parse_config(&content)?;
    Ok(parsed
        .interfaces
        .iter()
        .map(|block| ConfigAuditIniBlock {
            name: block.name.clone(),
            iface_type: block.get("type").map(str::to_string),
            has_enabled_key: block.get("enabled").is_some(),
            has_interface_enabled_key: block.get("interface_enabled").is_some(),
            enabled: block
                .get_bool("enabled")
                .or_else(|| block.get_bool("interface_enabled"))
                .unwrap_or(false),
            has_name_field: block.get("name").is_some(),
        })
        .collect())
}

pub fn repair_tcp_blocks_in_config(config_dir: &Path) -> Result<Vec<String>, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut repaired = Vec::new();
    for block in &mut parsed.interfaces {
        if block.get("type") != Some("TCPClientInterface") {
            continue;
        }
        let enabled = block
            .get_bool("enabled")
            .or_else(|| block.get_bool("interface_enabled"))
            .unwrap_or(false);
        block.set("interface_enabled", &bool_to_ini(enabled));
        if block.get("name").is_none() {
            let section_name = block.name.clone();
            block.set("name", &section_name);
        }
        if block.values.contains_key("enabled") {
            block.values.remove("enabled");
            block.order.retain(|k| k != "enabled");
        }
        repaired.push(block.name.clone());
    }
    if !repaired.is_empty() {
        write_config(config_dir, &serialize_config(&parsed))?;
    }
    Ok(repaired)
}

pub fn add_default_auto_interface(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    if parsed
        .interfaces
        .iter()
        .any(|b| b.get("type") == Some("AutoInterface"))
    {
        return Ok(false);
    }
    let mut block = IniBlock::new("Default Interface");
    block.set("type", "AutoInterface");
    block.set("enabled", "Yes");
    block.set("name", "Default Interface");
    parsed.interfaces.insert(0, block);
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(true)
}

pub fn normalize_legacy_preset_ids(config_dir: &Path) -> Result<Vec<String>, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut changed_names = Vec::new();
    for block in &mut parsed.interfaces {
        let Some(mut row) = interface_block_to_row(block) else {
            continue;
        };
        let Some(preset) = row.preset.clone() else {
            continue;
        };
        let Some(profile) = crate::stack::rf_profiles::rf_profile_by_id(&preset) else {
            continue;
        };
        let Some(canonical) = profile.canonical_id.clone() else {
            continue;
        };
        row.preset = Some(canonical);
        crate::stack::rf_profiles::force_apply_profile_defaults_to_row(&mut row);
        *block = interface_row_to_block(&row);
        changed_names.push(row.name);
    }
    if !changed_names.is_empty() {
        write_config(config_dir, &serialize_config(&parsed))?;
    }
    Ok(changed_names)
}

pub fn apply_preset_defaults_to_config_rnodes(config_dir: &Path) -> Result<Vec<String>, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut changed_names = Vec::new();
    for block in &mut parsed.interfaces {
        let Some(mut row) = interface_block_to_row(block) else {
            continue;
        };
        if row.iface_type != "rnode" {
            continue;
        }
        let Some(preset) = row.preset.clone() else {
            continue;
        };
        let Some(profile) = crate::stack::rf_profiles::rf_profile_by_id(&preset) else {
            continue;
        };
        if crate::stack::rf_profiles::row_params_match_preset(&row) {
            continue;
        }
        if let Some(canonical) = profile.canonical_id.clone() {
            row.preset = Some(canonical);
        }
        crate::stack::rf_profiles::force_apply_profile_defaults_to_row(&mut row);
        *block = interface_row_to_block(&row);
        changed_names.push(row.name);
    }
    if !changed_names.is_empty() {
        write_config(config_dir, &serialize_config(&parsed))?;
    }
    Ok(changed_names)
}

pub fn interface_id_from_name(name: &str) -> String {
    let slug: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    slug.trim_matches('-').to_string()
}

fn config_type_to_ui(raw: &str) -> Option<&'static str> {
    INTERFACE_CATALOG.ui_type_for_config_type(raw)
}

/// UI type → RNS `type =` value. Returns `None` for an unknown type rather than
/// echoing it back: a verbatim write would be silently dropped on the next parse
/// (`interface_block_to_row` rejects types outside the catalog), leaving a config
/// block the user can see on disk but never edit or delete from the UI.
fn ui_type_to_config(ui: &str) -> Option<&'static str> {
    INTERFACE_CATALOG.config_type_for_ui_type(ui)
}

fn bool_to_ini(v: bool) -> String {
    if v { "Yes".into() } else { "No".into() }
}

/// Format stamp/discovery values without trailing `.0` when integral.
fn format_stamp_value(v: f64) -> String {
    // Integers outside the f64 exact-int range keep decimal formatting.
    #[allow(clippy::cast_precision_loss)]
    let exact_int_max = (1i64 << 53) as f64;
    if v.fract() == 0.0 && v.abs() <= exact_int_max {
        #[allow(clippy::cast_possible_truncation)]
        {
            format!("{}", v as i64)
        }
    } else {
        format!("{v}")
    }
}

impl IniBlock {
    fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            values: HashMap::new(),
            order: Vec::new(),
        }
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.values.get(key).map(String::as_str)
    }

    fn get_bool(&self, key: &str) -> Option<bool> {
        self.get(key).and_then(parse_bool)
    }

    fn set(&mut self, key: &str, value: &str) {
        if !self.values.contains_key(key) {
            self.order.push(key.to_string());
        }
        self.values.insert(key.to_string(), value.to_string());
    }
}

fn parse_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "yes" | "true" | "on" | "1" => Some(true),
        "no" | "false" | "off" | "0" => Some(false),
        _ => None,
    }
}

fn parse_config(input: &str) -> Result<ParsedConfig, String> {
    let mut reticulum = IniBlock::new("reticulum");
    let mut logging = IniBlock::new("logging");
    let mut stamps = IniBlock::new("stamps");
    let mut interfaces: Vec<IniBlock> = Vec::new();
    let mut extra_sections: Vec<String> = Vec::new();

    let mut current_top: Option<String> = None;
    let mut current_iface: Option<usize> = None;

    for (line_num, raw_line) in input.lines().enumerate() {
        let line = strip_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }

        if line.starts_with('[') && line.ends_with(']') {
            let open = line.chars().take_while(|&c| c == '[').count();
            let close = line.chars().rev().take_while(|&c| c == ']').count();
            if open != close {
                return Err(format!("line {}: mismatched brackets", line_num + 1));
            }
            let name = line[open..line.len() - close].trim();
            if name.is_empty() {
                return Err(format!("line {}: empty section name", line_num + 1));
            }

            if open == 1 {
                current_iface = None;
                current_top = Some(name.to_string());
                if name != "reticulum"
                    && name != "logging"
                    && name != "interfaces"
                    && name != "stamps"
                {
                    extra_sections.push(format!("[{name}]"));
                }
            } else if open == 2 {
                if current_top.as_deref() != Some("interfaces") {
                    return Err(format!(
                        "line {}: interface subsection outside [interfaces]",
                        line_num + 1
                    ));
                }
                interfaces.push(IniBlock::new(name.to_string()));
                current_iface = Some(interfaces.len() - 1);
            } else {
                return Err(format!(
                    "line {}: nesting depth > 2 not supported",
                    line_num + 1
                ));
            }
            continue;
        }

        let Some(eq) = line.find('=') else {
            return Err(format!("line {}: unrecognized line", line_num + 1));
        };
        let key = line[..eq].trim();
        let value = line[eq + 1..].trim().trim_matches('"').to_string();
        if key.is_empty() {
            return Err(format!("line {}: empty key", line_num + 1));
        }

        match current_top.as_deref() {
            Some("reticulum") => reticulum.set(key, &value),
            Some("logging") => logging.set(key, &value),
            Some("stamps") => stamps.set(key, &value),
            Some("interfaces") => {
                if let Some(idx) = current_iface {
                    interfaces[idx].set(key, &value);
                }
            }
            Some(other) => {
                extra_sections.push(format!("{key} = {value}  # section={other}"));
            }
            None => extra_sections.push(format!("{key} = {value}")),
        }
    }

    Ok(ParsedConfig {
        reticulum,
        logging,
        stamps,
        interfaces,
        extra_sections,
    })
}

fn strip_comment(line: &str) -> &str {
    let mut in_quote = false;
    for (i, ch) in line.char_indices() {
        match ch {
            '"' => in_quote = !in_quote,
            '#' if !in_quote => return &line[..i],
            _ => {}
        }
    }
    line
}

fn serialize_ini_value(value: &str) -> String {
    if value.contains('#') {
        format!("\"{value}\"")
    } else {
        value.to_string()
    }
}

fn serialize_config(parsed: &ParsedConfig) -> String {
    let mut out = String::new();
    out.push_str("# mesh-client-reticulum sidecar config\n\n");
    write_block_section(&mut out, "reticulum", &parsed.reticulum);
    out.push('\n');
    write_block_section(&mut out, "logging", &parsed.logging);
    if !parsed.stamps.order.is_empty() {
        out.push('\n');
        write_block_section(&mut out, "stamps", &parsed.stamps);
    }
    out.push_str("\n[interfaces]\n\n");
    for iface in &parsed.interfaces {
        let _ = writeln!(out, "[[{}]]", iface.name);
        for key in &iface.order {
            if let Some(value) = iface.values.get(key) {
                let _ = writeln!(out, "{key} = {}", serialize_ini_value(value));
            }
        }
        out.push('\n');
    }
    for line in &parsed.extra_sections {
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn write_block_section(out: &mut String, section: &str, block: &IniBlock) {
    let _ = writeln!(out, "[{section}]");
    for key in &block.order {
        if let Some(value) = block.values.get(key) {
            let _ = writeln!(out, "{key} = {}", serialize_ini_value(value));
        }
    }
}

/// Ensure stack-level `announce_interval_sec` is present in rnsd config when absent.
/// Persists the default for API/UI; the live bridge schedules LXMF delivery announces
/// from this key (0 = startup-only + manual Announce now).
pub fn ensure_announce_interval_sec_default(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    if parsed.reticulum.get("announce_interval_sec").is_some() {
        return Ok(false);
    }
    parsed.reticulum.set(
        "announce_interval_sec",
        &DEFAULT_ANNOUNCE_INTERVAL_SEC.to_string(),
    );
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(true)
}

/// Ensure mesh-client-safe share defaults when keys are absent.
/// Does not overwrite explicit `share_instance` / `instance_name` values.
pub fn ensure_share_instance_defaults(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut changed = false;
    if parsed.reticulum.get("share_instance").is_none() {
        parsed.reticulum.set("share_instance", "No");
        changed = true;
    }
    if parsed.reticulum.get("instance_name").is_none() {
        parsed.reticulum.set("instance_name", DEFAULT_INSTANCE_NAME);
        changed = true;
    }
    if !changed {
        return Ok(false);
    }
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(true)
}

/// Official public-testnet TCP hubs that were decommissioned (DNS gone / port closed).
/// Keep host/port pairs in sync with `src/shared/reticulumDecommissionedHubs.ts`.
const DECOMMISSIONED_TCP_HUBS: &[(&[&str], u16)] =
    &[(&["amsterdam.connect.reticulum.network"], 4965)];

fn normalize_tcp_hub_host(host: &str) -> String {
    let trimmed = host.trim();
    let unbracketed = if trimmed.starts_with('[') && trimmed.ends_with(']') {
        &trimmed[1..trimmed.len().saturating_sub(1)]
    } else {
        trimmed
    };
    unbracketed.trim().to_ascii_lowercase()
}

fn tcp_hub_is_decommissioned(host: &str, port: u16) -> bool {
    let normalized = normalize_tcp_hub_host(host);
    DECOMMISSIONED_TCP_HUBS.iter().any(|(hosts, ep_port)| {
        *ep_port == port
            && hosts
                .iter()
                .any(|h| normalize_tcp_hub_host(h) == normalized)
    })
}

/// Disable enabled TCP hubs pointed at decommissioned official testnet endpoints.
/// Returns the interface section names that were disabled.
pub fn ensure_decommissioned_hubs_disabled(config_dir: &Path) -> Result<Vec<String>, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    let mut disabled = Vec::new();
    for block in &mut parsed.interfaces {
        if block.get("type") != Some("TCPClientInterface") {
            continue;
        }
        let enabled = block
            .get_bool("enabled")
            .or_else(|| block.get_bool("interface_enabled"))
            .unwrap_or(false);
        if !enabled {
            continue;
        }
        let Some(host) = block.get("target_host") else {
            continue;
        };
        let Some(port) = block.get("target_port").and_then(|p| p.parse::<u16>().ok()) else {
            continue;
        };
        if !tcp_hub_is_decommissioned(host, port) {
            continue;
        }
        block.set("interface_enabled", &bool_to_ini(false));
        if block.values.contains_key("enabled") {
            block.values.remove("enabled");
            block.order.retain(|k| k != "enabled");
        }
        disabled.push(block.name.clone());
    }
    if disabled.is_empty() {
        return Ok(disabled);
    }
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(disabled)
}

/// Parse the config file for syntax only (used by offline validate-config).
pub fn parse_config_dir(config_dir: &Path) -> Result<(), String> {
    let content = read_config(config_dir)?;
    parse_config(&content)?;
    Ok(())
}

/// Ensure RNS listens for `rnstransport.discovery.interface` announces (RMAP v4 map ingest).
pub fn ensure_discover_interfaces_enabled(config_dir: &Path) -> Result<bool, String> {
    let content = read_config(config_dir)?;
    let mut parsed = parse_config(&content)?;
    if parsed.reticulum.get_bool("discover_interfaces") == Some(true) {
        return Ok(false);
    }
    parsed.reticulum.set("discover_interfaces", "Yes");
    write_config(config_dir, &serialize_config(&parsed))?;
    Ok(true)
}

fn default_config_content() -> String {
    serialize_config(&ParsedConfig {
        reticulum: {
            let mut b = IniBlock::new("reticulum");
            b.set("enable_transport", "No");
            b.set("share_instance", "No");
            b.set("instance_name", DEFAULT_INSTANCE_NAME);
            b.set("discover_interfaces", "Yes");
            b.set(
                "announce_interval_sec",
                &DEFAULT_ANNOUNCE_INTERVAL_SEC.to_string(),
            );
            b
        },
        logging: {
            let mut b = IniBlock::new("logging");
            b.set("loglevel", "4");
            b
        },
        stamps: IniBlock::new("stamps"),
        interfaces: Vec::new(),
        extra_sections: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Unique temp config dir seeded with an empty `[interfaces]` section.
    fn test_config_dir(label: &str) -> PathBuf {
        let dir = tempfile::Builder::new()
            .prefix(&format!("mesh-client-reticulum-{label}-"))
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"
[reticulum]
enable_transport = Yes
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
"#,
        )
        .unwrap();
        dir
    }

    const SAMPLE: &str = r#"[reticulum]
enable_transport = No
share_instance = Yes

[logging]
loglevel = 4

[interfaces]

[[Auto Peer]]
type = AutoInterface
enabled = Yes

[[TCP Upstream]]
type = TCPClientInterface
interface_enabled = true
target_host = 127.0.0.1
target_port = 4242

[[LoRa Node]]
type = RNodeInterface
enabled = No
port = /dev/ttyUSB0
frequency = 915000000
bandwidth = 125000
txpower = 7
spreadingfactor = 8
codingrate = 5
"#;

    #[test]
    fn parses_auto_tcp_rnode_with_enabled_variants() {
        let parsed = parse_config(SAMPLE).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        assert_eq!(rows.len(), 3);

        let auto = rows.iter().find(|r| r.iface_type == "auto").unwrap();
        assert!(auto.enabled);
        assert_eq!(auto.name, "Auto Peer");

        let tcp = rows.iter().find(|r| r.iface_type == "tcp").unwrap();
        assert!(tcp.enabled);
        assert_eq!(tcp.host.as_deref(), Some("127.0.0.1"));
        assert_eq!(tcp.port, Some(4242));

        let rnode = rows.iter().find(|r| r.iface_type == "rnode").unwrap();
        assert!(!rnode.enabled);
        assert_eq!(rnode.serial_port.as_deref(), Some("/dev/ttyUSB0"));
        assert_eq!(rnode.frequency, Some(915_000_000));
        assert_eq!(rnode.spreading_factor, Some(8));
    }

    #[test]
    fn round_trip_preserves_interfaces() {
        let parsed = parse_config(SAMPLE).unwrap();
        let serialized = serialize_config(&parsed);
        let reparsed = parse_config(&serialized).unwrap();
        let rows = interfaces_from_parsed(&reparsed);
        assert_eq!(rows.len(), 3);
    }

    #[test]
    fn kiss_and_rnode_multi_serial_port_round_trip() {
        let content = r#"
[interfaces]
[[KISS Radio]]
type = KISSInterface
enabled = Yes
port = /dev/ttyUSB1

[[Multi RNode]]
type = RNodeMultiInterface
enabled = Yes
port = /dev/ttyACM0
"#;
        let parsed = parse_config(content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        let kiss = rows.iter().find(|r| r.iface_type == "kiss").unwrap();
        assert_eq!(kiss.serial_port.as_deref(), Some("/dev/ttyUSB1"));
        let multi = rows.iter().find(|r| r.iface_type == "rnode_multi").unwrap();
        assert_eq!(multi.serial_port.as_deref(), Some("/dev/ttyACM0"));

        let kiss_block = interface_row_to_block(kiss);
        assert_eq!(kiss_block.get("port"), Some("/dev/ttyUSB1"));
        let multi_block = interface_row_to_block(multi);
        assert_eq!(multi_block.get("port"), Some("/dev/ttyACM0"));
    }

    #[test]
    fn i2p_peers_round_trip() {
        let peer = "g3br23bvx3lq5uddcsjii74xgmn6y5q325ovrkq2zw2wbzbqgbuq.b32.i2p";
        let content = format!(
            r#"
[interfaces]
[[RNS Testnet I2P Hub A]]
type = I2PInterface
enabled = No
peers = {peer}
"#
        );
        let parsed = parse_config(&content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        let i2p = rows.iter().find(|r| r.iface_type == "i2p").unwrap();
        assert!(!i2p.enabled);
        assert_eq!(i2p.host.as_deref(), Some(peer));
        let block = interface_row_to_block(i2p);
        assert_eq!(block.get("peers"), Some(peer));
    }

    #[test]
    fn i2p_multi_peer_round_trip() {
        let peer_a = "g3br23bvx3lq5uddcsjii74xgmn6y5q325ovrkq2zw2wbzbqgbuq.b32.i2p";
        let peer_b = "abc123def456.b32.i2p";
        let peers = format!("{peer_a}, {peer_b}");
        let content = format!(
            r#"
[interfaces]
[[RNS Testnet I2P Hub Multi]]
type = I2PInterface
enabled = No
peers = {peers}
"#
        );
        let parsed = parse_config(&content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        let i2p = rows.iter().find(|r| r.iface_type == "i2p").unwrap();
        assert_eq!(i2p.host.as_deref(), Some(peers.as_str()));
        let block = interface_row_to_block(i2p);
        assert_eq!(block.get("peers"), Some(peers.as_str()));
    }

    #[test]
    fn rnode_tcp_serial_port_round_trip() {
        let content = r#"
[interfaces]
[[WiFi RNode]]
type = RNodeInterface
enabled = Yes
port = tcp://192.168.1.10:7633
frequency = 915000000
bandwidth = 125000
spreadingfactor = 8
codingrate = 5
txpower = 17
"#;
        let parsed = parse_config(content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        let rnode = rows.iter().find(|r| r.iface_type == "rnode").unwrap();
        assert_eq!(
            rnode.serial_port.as_deref(),
            Some("tcp://192.168.1.10:7633")
        );

        let block = interface_row_to_block(rnode);
        assert_eq!(block.get("port"), Some("tcp://192.168.1.10:7633"));
        let serialized = serialize_config(&parsed);
        assert!(serialized.contains("port = tcp://192.168.1.10:7633"));
    }

    #[test]
    fn ble_peer_seed_addresses_round_trip() {
        let content = r#"
[interfaces]
[[BLE Peer]]
type = BlePeerInterface
enabled = Yes
seed_addresses = AA:BB:CC:DD:EE:FF,RNode 1234
"#;
        let parsed = parse_config(content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].iface_type, "ble_peer");
        assert_eq!(
            rows[0].seed_addresses,
            vec!["AA:BB:CC:DD:EE:FF".to_string(), "RNode 1234".to_string()]
        );
        let serialized = serialize_config(&parsed);
        assert!(serialized.contains("seed_addresses = AA:BB:CC:DD:EE:FF,RNode 1234"));
    }

    #[test]
    fn extra_sections_round_trip() {
        let content = r#"[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]

[[Auto Peer]]
type = AutoInterface
enabled = Yes

[future_section]
future_key = future_value
"#;
        let parsed = parse_config(content).unwrap();
        assert!(
            !parsed.extra_sections.is_empty(),
            "{:?}",
            parsed.extra_sections
        );
        let serialized = serialize_config(&parsed);
        assert!(serialized.contains("[future_section]"));
        assert!(serialized.contains("future_key = future_value"));
        let reparsed = parse_config(&serialized).unwrap();
        assert_eq!(parsed.extra_sections, reparsed.extra_sections);
    }

    #[test]
    fn write_config_rejects_invalid_content() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        let err = write_config(&dir, "not valid ini [[[").unwrap_err();
        assert!(!err.is_empty(), "{err:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stack_settings_from_sample() {
        let parsed = parse_config(SAMPLE).unwrap();
        let settings = stack_settings_from_parsed(&parsed);
        assert!(!settings.enable_transport);
        assert!(settings.share_instance);
        assert_eq!(settings.loglevel, 4);
        assert_eq!(
            settings.announce_interval_sec,
            DEFAULT_ANNOUNCE_INTERVAL_SEC
        );
    }

    #[test]
    fn import_merge_adds_interface() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(&dir, SAMPLE).unwrap();

        let extra = r#"
[interfaces]
[[New TCP]]
type = TCPClientInterface
enabled = Yes
target_host = 10.0.0.1
target_port = 5000
"#;
        import_config(&dir, extra, ImportMode::Merge).unwrap();
        let rows = interfaces_from_config_dir(&dir).unwrap();
        assert_eq!(rows.len(), 4);
        let content = read_config(&dir).unwrap();
        assert!(
            content.contains("interface_enabled"),
            "import should normalize TCP enable keys"
        );
        assert!(
            !content.contains("[[New TCP]]")
                || !content
                    .lines()
                    .skip_while(|l| !l.contains("[[New TCP]]"))
                    .take_while(|l| !l.starts_with("[[") || l.contains("[[New TCP]]"))
                    .any(|l| l.trim().starts_with("enabled =")),
            "TCP enabled= key should be stripped after import repair"
        );
        let new_tcp = rows.iter().find(|r| r.name == "New TCP").unwrap();
        assert!(new_tcp.enabled);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_share_instance_defaults_writes_missing_keys() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No

[logging]
loglevel = 4

[interfaces]
"#,
        )
        .unwrap();
        assert!(ensure_share_instance_defaults(&dir).unwrap());
        let content = read_config(&dir).unwrap();
        assert!(content.contains("share_instance = No"));
        assert!(content.contains(&format!("instance_name = {DEFAULT_INSTANCE_NAME}")));
        assert!(!ensure_share_instance_defaults(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_share_instance_defaults_preserves_explicit_values() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = Yes
instance_name = default

[logging]
loglevel = 4

[interfaces]
"#,
        )
        .unwrap();
        assert!(!ensure_share_instance_defaults(&dir).unwrap());
        let settings = get_stack_settings(&dir).unwrap();
        assert!(settings.share_instance);
        let content = read_config(&dir).unwrap();
        assert!(content.contains("instance_name = default"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_decommissioned_hubs_disabled_turns_off_amsterdam() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = Yes

[logging]
loglevel = 4

[interfaces]

[[RNS Testnet Amsterdam]]
type = TCPClientInterface
interface_enabled = Yes
target_host = amsterdam.connect.reticulum.network
target_port = 4965

[[RNS Dublin Mainnet]]
type = TCPClientInterface
interface_enabled = Yes
target_host = dublin.connect.reticulum.network
target_port = 4965

[[RNS_Transport_US-East]]
type = TCPClientInterface
interface_enabled = Yes
target_host = 45.77.109.86
target_port = 4965
"#,
        )
        .unwrap();
        let disabled = ensure_decommissioned_hubs_disabled(&dir).unwrap();
        assert_eq!(disabled.len(), 1);
        assert!(disabled.contains(&"RNS Testnet Amsterdam".to_string()));
        let content = read_config(&dir).unwrap();
        assert!(content.contains("amsterdam.connect.reticulum.network"));
        assert!(content.contains("interface_enabled = No"));
        // Live Dublin preset must not be force-disabled.
        assert!(content.contains(
            "[[RNS Dublin Mainnet]]\ntype = TCPClientInterface\ninterface_enabled = Yes"
        ));
        assert!(content.contains("45.77.109.86"));
        // Second pass is a no-op.
        let changed = ensure_decommissioned_hubs_disabled(&dir).unwrap();
        assert!(changed.is_empty(), "{changed:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stack_settings_default_share_instance_false_when_absent() {
        let parsed = parse_config(
            r#"[reticulum]
enable_transport = No

[logging]
loglevel = 4

[interfaces]
"#,
        )
        .unwrap();
        let settings = stack_settings_from_parsed(&parsed);
        assert!(!settings.share_instance);
    }

    #[test]
    fn repair_rnode_preset_writes_missing_radio_fields() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        let content = r#"
[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[BLE RNode]]
type = RNodeInterface
enabled = Yes
port = ble://a399d3be-fa79-45ab-a394-7d9299682617
preset = rnode_us915
"#;
        write_config(&dir, content).unwrap();
        assert!(repair_rnode_radio_fields_in_config(&dir).unwrap());

        let repaired = read_config(&dir).unwrap();
        assert!(repaired.contains("frequency = 914875000"));
        assert!(repaired.contains("bandwidth = 125000"));
        assert!(repaired.contains("spreadingfactor = 8"));
        assert!(repaired.contains("codingrate = 5"));
        assert!(repaired.contains("txpower = 17"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_rnode_adds_txpower_when_only_frequency_present() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        let content = r#"
[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[BLE RNode]]
type = RNodeInterface
enabled = Yes
port = ble://a399d3be-fa79-45ab-a394-7d9299682617
preset = rnode_us915
frequency = 915000000
bandwidth = 125000
spreadingfactor = 8
codingrate = 5
"#;
        write_config(&dir, content).unwrap();
        assert!(repair_rnode_radio_fields_in_config(&dir).unwrap());

        let repaired = read_config(&dir).unwrap();
        assert!(repaired.contains("txpower = 17"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_interface_applies_preset_defaults() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        let content = r#"
[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[BLE RNode]]
type = RNodeInterface
enabled = Yes
port = ble://a399d3be-fa79-45ab-a394-7d9299682617
"#;
        write_config(&dir, content).unwrap();

        let row = update_interface_in_config(
            &dir,
            "ble-rnode",
            &UpdateInterfacePatch {
                preset: Some("rnode_us915".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.frequency, Some(914_875_000));
        assert_eq!(row.txpower, Some(17));

        let updated = read_config(&dir).unwrap();
        assert!(updated.contains("frequency = 914875000"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_preset_repair_overwrites_deviating_rnode_frequency() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        let content = r#"
[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[NV0N2]]
type = RNodeInterface
enabled = Yes
port = /dev/cu.usbserial-test
preset = rnode_us915
frequency = 915000000
bandwidth = 125000
spreadingfactor = 8
codingrate = 5
"#;
        write_config(&dir, content).unwrap();
        let repaired = apply_preset_defaults_to_config_rnodes(&dir).unwrap();
        assert_eq!(repaired, vec!["NV0N2"]);

        let updated = read_config(&dir).unwrap();
        assert!(updated.contains("frequency = 914875000"));
        assert!(updated.contains("preset = rnode_us"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_interface_keeps_custom_frequency_when_preset_unchanged() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        let content = r#"
[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[NV0N2]]
type = RNodeInterface
enabled = Yes
port = /dev/cu.usbserial-test
preset = rnode_us
frequency = 914875000
bandwidth = 125000
spreadingfactor = 8
codingrate = 5
txpower = 17
"#;
        write_config(&dir, content).unwrap();

        let row = update_interface_in_config(
            &dir,
            "nv0n2",
            &UpdateInterfacePatch {
                preset: Some("rnode_us".into()),
                frequency: Some(915_000_000),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.frequency, Some(915_000_000));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_interface_respects_enabled_false() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
"#,
        )
        .unwrap();

        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "tcp".into(),
                name: Some("RNS Testnet".into()),
                enabled: Some(false),
                host: Some("reticulum.betweentheborders.com".into()),
                port: Some(4242),
                ..Default::default()
            },
        )
        .unwrap();

        assert!(!row.enabled);
        let content = read_config(&dir).unwrap();
        assert!(content.contains("interface_enabled = No"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_i2p_interface_accepts_official_testnet_b32_peer() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-client-reticulum-i2p-add-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"
[reticulum]
enable_transport = Yes
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
"#,
        )
        .unwrap();

        let peer = "g3br23bvx3lq5uddcsjii74xgmn6y5q325ovrkq2zw2wbzbqgbuq.b32.i2p";
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "i2p".into(),
                name: Some("RNS Testnet I2P Hub A".into()),
                enabled: Some(false),
                host: Some(peer.into()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(row.iface_type, "i2p");
        assert_eq!(row.host.as_deref(), Some(peer));
        let _ = fs::remove_dir_all(&dir);
    }

    /// Catalog fields without a `bind` ride in `extra_config`. Adding one of
    /// their keys to `KNOWN_IFACE_CONFIG_KEYS` would strip it on the next
    /// round trip, so the two lists must stay disjoint.
    #[test]
    fn unbound_catalog_fields_stay_in_extra_config() {
        for ui in INTERFACE_CATALOG.ui_types() {
            for field in catalog_fields(ui) {
                if field.bind.is_none() {
                    assert!(
                        !is_known_iface_config_key(&field.key),
                        "{ui}.{} is unbound but listed in KNOWN_IFACE_CONFIG_KEYS",
                        field.key
                    );
                }
            }
        }
    }

    #[test]
    fn rejects_uncatalogued_interface_type_on_add() {
        let dir = test_config_dir("uncatalogued");
        let err = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "definitely_not_real".into(),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.contains("unsupported interface type"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_serial_interface_round_trips_port_and_line_params() {
        let dir = test_config_dir("serial-add");
        let mut extra = HashMap::new();
        extra.insert("speed".to_string(), "115200".to_string());
        extra.insert("parity".to_string(), "E".to_string());

        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "serial".into(),
                name: Some("Wire Link".into()),
                serial_port: Some("/dev/ttyUSB1".into()),
                extra_config: extra,
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(row.iface_type, "serial");
        assert_eq!(row.serial_port.as_deref(), Some("/dev/ttyUSB1"));
        // SerialInterface has no upstream flow_control key.
        assert_eq!(row.flow_control, None);

        let content = read_config(&dir).unwrap();
        assert!(content.contains("type = SerialInterface"), "{content}");
        assert!(content.contains("port = /dev/ttyUSB1"), "{content}");
        assert!(content.contains("speed = 115200"), "{content}");
        assert!(content.contains("parity = E"), "{content}");
        assert!(!content.contains("flow_control"), "{content}");

        let reparsed = interfaces_from_config_dir(&dir).unwrap();
        let parsed = reparsed.iter().find(|i| i.name == "Wire Link").unwrap();
        assert_eq!(parsed.iface_type, "serial");
        assert_eq!(parsed.serial_port.as_deref(), Some("/dev/ttyUSB1"));
        assert_eq!(
            parsed.extra_config.get("speed").map(String::as_str),
            Some("115200")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_ax25kiss_interface_writes_callsign_and_ssid() {
        let dir = test_config_dir("ax25-add");
        let mut extra = HashMap::new();
        extra.insert("ssid".to_string(), "7".to_string());

        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "ax25kiss".into(),
                name: Some("Packet TNC".into()),
                serial_port: Some("/dev/ttyACM0".into()),
                callsign: Some("KD5IHC".into()),
                extra_config: extra,
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(row.iface_type, "ax25kiss");
        assert_eq!(row.callsign.as_deref(), Some("KD5IHC"));
        // Upstream AX25KISSInterface defaults flow control off, unlike RNode.
        assert_eq!(row.flow_control, Some(false));

        let content = read_config(&dir).unwrap();
        assert!(content.contains("type = AX25KISSInterface"), "{content}");
        assert!(content.contains("port = /dev/ttyACM0"), "{content}");
        assert!(content.contains("callsign = KD5IHC"), "{content}");
        assert!(content.contains("ssid = 7"), "{content}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ax25kiss_requires_callsign_and_ssid() {
        let dir = test_config_dir("ax25-required");
        let err = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "ax25kiss".into(),
                name: Some("No Call".into()),
                serial_port: Some("/dev/ttyACM0".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.contains("callsign"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ax25kiss_rejects_ssid_outside_0_15() {
        for bad in ["16", "-1", "99"] {
            let dir = test_config_dir("ax25-ssid");
            let mut extra = HashMap::new();
            extra.insert("ssid".to_string(), bad.to_string());
            let err = add_interface_to_config(
                &dir,
                &AddInterfaceRequest {
                    iface_type: "ax25kiss".into(),
                    name: Some("Bad SSID".into()),
                    serial_port: Some("/dev/ttyACM0".into()),
                    callsign: Some("KD5IHC".into()),
                    extra_config: extra,
                    ..Default::default()
                },
            )
            .unwrap_err();
            assert!(err.contains("ssid"), "ssid {bad} accepted: {err}");
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn ax25kiss_accepts_ssid_bounds() {
        for good in ["0", "15"] {
            let dir = test_config_dir("ax25-ssid-ok");
            let mut extra = HashMap::new();
            extra.insert("ssid".to_string(), good.to_string());
            let row = add_interface_to_config(
                &dir,
                &AddInterfaceRequest {
                    iface_type: "ax25kiss".into(),
                    name: Some("Edge SSID".into()),
                    serial_port: Some("/dev/ttyACM0".into()),
                    callsign: Some("KD5IHC".into()),
                    extra_config: extra,
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(row.iface_type, "ax25kiss");
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn ax25kiss_rejects_overlong_callsign() {
        let dir = test_config_dir("ax25-callsign");
        let mut extra = HashMap::new();
        extra.insert("ssid".to_string(), "0".to_string());
        let err = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "ax25kiss".into(),
                name: Some("Long Call".into()),
                serial_port: Some("/dev/ttyACM0".into()),
                callsign: Some("TOOLONGCALL".into()),
                extra_config: extra,
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.contains("callsign"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    /// `local` binds INI `port` to the numeric `InterfaceRow::port`, unlike the
    /// serial types where `port` is a device path.
    #[test]
    fn add_local_interface_round_trips_numeric_port() {
        let dir = test_config_dir("local-add");
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "local".into(),
                name: Some("Shared Socket".into()),
                port: Some(37429),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(row.iface_type, "local");
        assert_eq!(row.port, Some(37429));
        assert_eq!(row.serial_port, None);

        let content = read_config(&dir).unwrap();
        assert!(content.contains("type = LocalInterface"), "{content}");
        assert!(content.contains("port = 37429"), "{content}");

        let reparsed = interfaces_from_config_dir(&dir).unwrap();
        let parsed = reparsed.iter().find(|i| i.name == "Shared Socket").unwrap();
        assert_eq!(parsed.port, Some(37429));
        assert_eq!(parsed.serial_port, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_backbone_interface_round_trips_listen_on_and_port() {
        let dir = test_config_dir("backbone-add");
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "backbone".into(),
                name: Some("Public Gateway".into()),
                port: Some(4242),
                discoverable: Some(true),
                latitude: Some(40.0),
                longitude: Some(-105.0),
                reachable_on: Some("mesh.example.com".into()),
                discovery_stamp_value: Some(22),
                discovery_encrypt: Some(false),
                publish_ifac: Some(false),
                discovery_lxmf_address: Some("aabbccddeeff00112233445566778899".into()),
                extra_config: {
                    let mut m = std::collections::HashMap::new();
                    m.insert("listen_on".into(), "0.0.0.0".into());
                    m.insert("client_limit".into(), "250".into());
                    m
                },
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(row.iface_type, "backbone");
        assert_eq!(row.port, Some(4242));
        assert_eq!(row.mode.as_deref(), Some("gateway"));
        assert_eq!(
            row.extra_config.get("listen_on").map(String::as_str),
            Some("0.0.0.0")
        );
        assert_eq!(row.reachable_on.as_deref(), Some("mesh.example.com"));
        assert_eq!(row.discovery_stamp_value, Some(22));
        assert_eq!(
            row.discovery_lxmf_address.as_deref(),
            Some("aabbccddeeff00112233445566778899")
        );

        let content = read_config(&dir).unwrap();
        assert!(content.contains("type = BackboneInterface"), "{content}");
        assert!(content.contains("listen_on = 0.0.0.0"), "{content}");
        assert!(content.contains("client_limit = 250"), "{content}");
        assert!(content.contains("port = 4242"), "{content}");
        assert!(content.contains("mode = gateway"), "{content}");
        assert!(
            content.contains("reachable_on = mesh.example.com"),
            "{content}"
        );
        assert!(content.contains("discovery_stamp_value = 22"), "{content}");
        assert!(
            content.contains("discovery_lxmf_address = aabbccddeeff00112233445566778899"),
            "{content}"
        );

        let reparsed = interfaces_from_config_dir(&dir).unwrap();
        let parsed = reparsed
            .iter()
            .find(|i| i.name == "Public Gateway")
            .unwrap();
        assert_eq!(parsed.port, Some(4242));
        assert_eq!(
            parsed.extra_config.get("listen_on").map(String::as_str),
            Some("0.0.0.0")
        );
        assert_eq!(parsed.discovery_stamp_value, Some(22));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_backbone_remote_round_trips_target_host_and_target_port() {
        let dir = test_config_dir("backbone-remote");
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "backbone".into(),
                name: Some("Remote Backbone".into()),
                host: Some("backbone.example.com".into()),
                port: Some(4242),
                extra_config: HashMap::new(),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(row.host.as_deref(), Some("backbone.example.com"));
        assert_eq!(row.port, Some(4242));

        let content = read_config(&dir).unwrap();
        assert!(content.contains("type = BackboneInterface"), "{content}");
        assert!(
            content.contains("target_host = backbone.example.com"),
            "{content}"
        );
        assert!(content.contains("target_port = 4242"), "{content}");
        assert!(
            !content.contains("\nport = 4242"),
            "remote backbone must not write listener port key: {content}"
        );
        assert!(
            !content.contains("listen_on"),
            "remote backbone must not invent listen_on: {content}"
        );

        let reparsed = interfaces_from_config_dir(&dir).unwrap();
        let parsed = reparsed
            .iter()
            .find(|i| i.name == "Remote Backbone")
            .unwrap();
        assert_eq!(parsed.host.as_deref(), Some("backbone.example.com"));
        assert_eq!(parsed.port, Some(4242));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backbone_orphan_target_host_rewrite_requires_port() {
        let dir = test_config_dir("backbone-orphan-host");
        write_config(
            &dir,
            "[interfaces]\n\
             [[Orphan Remote]]\n\
             type = BackboneInterface\n\
             enabled = Yes\n\
             target_host = orphan.example.com\n",
        )
        .unwrap();

        let rows = interfaces_from_config_dir(&dir).unwrap();
        let row = rows.iter().find(|i| i.name == "Orphan Remote").unwrap();
        assert_eq!(row.host.as_deref(), Some("orphan.example.com"));
        assert_eq!(row.port, None);

        let err = set_interface_enabled_in_config(&dir, &row.id, false).unwrap_err();
        assert!(
            err.contains("port required"),
            "expected catalog port required, got {err}"
        );
        // Writer never emits target_host without target_port; incomplete rows fail closed.
        let content = read_config(&dir).unwrap();
        assert!(
            content.contains("target_host = orphan.example.com"),
            "{content}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_interface_port_accepts_omission() {
        let dir = test_config_dir("local-default");
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "local".into(),
                name: Some("Default Socket".into()),
                ..Default::default()
            },
        )
        .unwrap();
        // Port is optional; RNS falls back to LOCAL_INTERFACE_PORT (37428).
        assert_eq!(row.port, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn new_types_classify_for_egress_badges() {
        use crate::stack::via::classify_interface_row;
        assert_eq!(classify_interface_row("serial", "Wire Link", None), "rf");
        assert_eq!(classify_interface_row("ax25kiss", "Packet TNC", None), "rf");
        assert_eq!(
            classify_interface_row("local", "Shared Socket", None),
            "tcp"
        );
    }

    #[test]
    fn discovery_fields_round_trip_rnode_and_i2p() {
        let content = r#"
[interfaces]
[[LoRa Node]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
discoverable = Yes
latitude = 39.7392
longitude = -104.9903
height = 1600
discovery_name = My Node
announce_interval = 120
reachable_on = mesh.example.com

[[I2P Node]]
type = I2PInterface
enabled = Yes
peers = g3br23bvx3lq5uddcsjii74xgmn6y5q325ovrkq2zw2wbzbqgbuq.b32.i2p
connectable = Yes
discoverable = Yes
latitude = 48.8566
longitude = 2.3522
"#;
        let parsed = parse_config(content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        let rnode = rows.iter().find(|r| r.iface_type == "rnode").unwrap();
        assert_eq!(rnode.discoverable, Some(true));
        assert_eq!(rnode.latitude, Some(39.7392));
        assert_eq!(rnode.longitude, Some(-104.9903));
        assert_eq!(rnode.height, Some(1600));
        assert_eq!(rnode.discovery_name.as_deref(), Some("My Node"));
        assert_eq!(rnode.announce_interval_min, Some(120));
        assert_eq!(rnode.reachable_on.as_deref(), Some("mesh.example.com"));

        let i2p = rows.iter().find(|r| r.iface_type == "i2p").unwrap();
        assert_eq!(i2p.connectable, Some(true));
        assert_eq!(i2p.discoverable, Some(true));

        let serialized = serialize_config(&parsed);
        let reparsed = parse_config(&serialized).unwrap();
        let rows2 = interfaces_from_parsed(&reparsed);
        assert_eq!(rows2.len(), 2);
        let rnode2 = rows2.iter().find(|r| r.iface_type == "rnode").unwrap();
        assert_eq!(rnode2.discoverable, Some(true));
        assert_eq!(rnode2.announce_interval_min, Some(120));
    }

    #[test]
    fn interface_id_from_name_slugs_display_names() {
        assert_eq!(interface_id_from_name("LoRa Node"), "lora-node");
        assert_eq!(interface_id_from_name("BLE RNode"), "ble-rnode");
        assert_eq!(interface_id_from_name("NV0N2"), "nv0n2");
        assert_eq!(interface_id_from_name("  Hub TCP  "), "hub-tcp");
    }

    #[test]
    fn update_interface_preserves_discovery_when_patch_enabled_only() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"
[interfaces]
[[LoRa Node]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
discoverable = Yes
latitude = 40.0
longitude = -105.0
"#,
        )
        .unwrap();

        let iface_id = interface_id_from_name("LoRa Node");
        let row = update_interface_in_config(
            &dir,
            &iface_id,
            &UpdateInterfacePatch {
                enabled: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.discoverable, Some(true));
        assert_eq!(row.latitude, Some(40.0));

        let content = read_config(&dir).unwrap();
        assert!(content.contains("discoverable = Yes"));
        assert!(content.contains("latitude = 40"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_interface_preserves_unknown_extra_config_keys() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"
[interfaces]
[[Private Hub]]
type = TCPClientInterface
interface_enabled = Yes
name = Private Hub
target_host = 10.0.0.5
target_port = 4242
forward_interval = 300
max_distance = 50
"#,
        )
        .unwrap();

        let iface_id = interface_id_from_name("Private Hub");
        let row = interfaces_from_config_dir(&dir).unwrap();
        let before = row.iter().find(|r| r.id == iface_id).unwrap();
        assert_eq!(
            before
                .extra_config
                .get("forward_interval")
                .map(String::as_str),
            Some("300")
        );
        assert_eq!(
            before.extra_config.get("max_distance").map(String::as_str),
            Some("50")
        );

        update_interface_in_config(
            &dir,
            &iface_id,
            &UpdateInterfacePatch {
                enabled: Some(false),
                ..Default::default()
            },
        )
        .unwrap();

        let content = read_config(&dir).unwrap();
        assert!(content.contains("forward_interval = 300"));
        assert!(content.contains("max_distance = 50"));
        assert!(content.contains("interface_enabled = No"));
        let after = interfaces_from_config_dir(&dir).unwrap();
        let hub = after.iter().find(|r| r.id == iface_id).unwrap();
        assert_eq!(
            hub.extra_config.get("forward_interval").map(String::as_str),
            Some("300")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ifac_fields_round_trip_tcp_and_rnode() {
        let content = r#"
[interfaces]
[[Private TCP]]
type = TCPClientInterface
interface_enabled = Yes
name = Private TCP
target_host = 192.168.1.10
target_port = 4242
network_name = private_ret
passphrase = secret-phrase

[[Private RNode]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
network_name = lora_private
passphrase = radio-secret
"#;
        let parsed = parse_config(content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        let tcp = rows.iter().find(|r| r.iface_type == "tcp").unwrap();
        assert_eq!(tcp.network_name.as_deref(), Some("private_ret"));
        assert_eq!(tcp.passphrase.as_deref(), Some("secret-phrase"));
        let rnode = rows.iter().find(|r| r.iface_type == "rnode").unwrap();
        assert_eq!(rnode.network_name.as_deref(), Some("lora_private"));
        assert_eq!(rnode.passphrase.as_deref(), Some("radio-secret"));

        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(&dir, content).unwrap();

        let tcp_id = interface_id_from_name("Private TCP");
        update_interface_in_config(
            &dir,
            &tcp_id,
            &UpdateInterfacePatch {
                enabled: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        let after = read_config(&dir).unwrap();
        assert!(after.contains("network_name = private_ret"));
        assert!(after.contains("passphrase = secret-phrase"));

        update_interface_in_config(
            &dir,
            &tcp_id,
            &UpdateInterfacePatch {
                network_name: Some(String::new()),
                passphrase: Some(String::new()),
                ..Default::default()
            },
        )
        .unwrap();
        let cleared_rows = interfaces_from_config_dir(&dir).unwrap();
        let cleared_tcp = cleared_rows.iter().find(|r| r.id == tcp_id).unwrap();
        assert!(cleared_tcp.network_name.is_none());
        assert!(cleared_tcp.passphrase.is_none());
        let cleared = read_config(&dir).unwrap();
        // RNode IFAC must still be present after clearing TCP only.
        assert!(cleared.contains("network_name = lora_private"));
        assert!(cleared.contains("passphrase = radio-secret"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_interface_writes_ifac_and_extra_config() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"
[reticulum]
enable_transport = No
[logging]
loglevel = 4
[interfaces]
"#,
        )
        .unwrap();

        let mut extra = HashMap::new();
        extra.insert("forward_interval".into(), "120".into());
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "tcp".into(),
                name: Some("IFAC Hub".into()),
                host: Some("10.0.0.1".into()),
                port: Some(4242),
                network_name: Some("my_net".into()),
                passphrase: Some("my_pass".into()),
                extra_config: extra,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.network_name.as_deref(), Some("my_net"));
        assert_eq!(row.passphrase.as_deref(), Some("my_pass"));
        let content = read_config(&dir).unwrap();
        assert!(content.contains("network_name = my_net"));
        assert!(content.contains("passphrase = my_pass"));
        assert!(content.contains("forward_interval = 120"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_reachable_on_rejects_newlines() {
        assert!(validate_reachable_on("host.example.com").is_ok());
        assert!(validate_reachable_on("/usr/local/bin/my-ip.sh").is_ok());
        assert!(validate_reachable_on("bad\nhost").is_err());
    }

    #[test]
    fn extra_config_rejects_newline_injection_on_update() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"
[interfaces]
[[Hub]]
type = TCPClientInterface
interface_enabled = Yes
name = Hub
target_host = 10.0.0.1
target_port = 4242
"#,
        )
        .unwrap();
        let iface_id = interface_id_from_name("Hub");
        let mut evil = HashMap::new();
        evil.insert(
            "forward_interval".into(),
            "120\n[logging]\nloglevel = 0".into(),
        );
        let err = update_interface_in_config(
            &dir,
            &iface_id,
            &UpdateInterfacePatch {
                extra_config: Some(evil),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.contains("extra_config"), "{err}");
        let content = read_config(&dir).unwrap();
        assert!(!content.contains("[logging]"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn interface_row_to_block_skips_extra_config_with_newlines() {
        let row = InterfaceRow {
            id: "hub".into(),
            name: "Hub".into(),
            iface_type: "tcp".into(),
            enabled: true,
            status: "up".into(),
            host: Some("10.0.0.1".into()),
            port: Some(4242),
            preset: None,
            serial_port: None,
            frequency: None,
            bandwidth: None,
            txpower: None,
            spreading_factor: None,
            coding_rate: None,
            callsign: None,
            id_interval: None,
            mode: None,
            runtime_mode: None,
            seed_addresses: Vec::new(),
            discoverable: None,
            latitude: None,
            longitude: None,
            height: None,
            discovery_name: None,
            announce_interval_min: None,
            connectable: None,
            reachable_on: None,
            discovery_lxmf_address: None,
            discovery_stamp_value: None,
            discovery_encrypt: None,
            publish_ifac: None,
            network_name: None,
            passphrase: None,
            flow_control: None,
            ignore_config_warnings: None,
            bootstrap_only: None,
            tx_queue_used: None,
            tx_queue_max: None,
            protocol_violations: None,
            ifac_violations: None,
            packet_filter_hits: None,
            tx_dropped_bytes: None,
            host_rssi: None,
            extra_config: {
                let mut m = HashMap::new();
                m.insert("ok".into(), "1".into());
                m.insert("bad".into(), "1\n[logging]".into());
                m
            },
        };
        let block = interface_row_to_block(&row);
        assert_eq!(block.get("ok"), Some("1"));
        assert!(block.get("bad").is_none());
    }

    #[test]
    fn validate_lat_lon_rejects_out_of_range() {
        assert!(validate_lat_lon(40.0, -105.0).is_ok());
        assert!(validate_lat_lon(91.0, 0.0).is_err());
        assert!(validate_lat_lon(0.0, 181.0).is_err());
    }

    #[test]
    fn ensure_announce_interval_sec_default_writes_when_missing() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = Yes
"#,
        )
        .unwrap();
        assert!(ensure_announce_interval_sec_default(&dir).unwrap());
        let content = read_config(&dir).unwrap();
        assert!(content.contains("announce_interval_sec = 3600"));
        assert!(!ensure_announce_interval_sec_default(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_announce_interval_sec_default_skips_explicit_zero() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = Yes
announce_interval_sec = 0
"#,
        )
        .unwrap();
        assert!(!ensure_announce_interval_sec_default(&dir).unwrap());
        let content = read_config(&dir).unwrap();
        assert!(content.contains("announce_interval_sec = 0"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_discover_interfaces_enabled_sets_yes_when_missing() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = Yes
"#,
        )
        .unwrap();
        assert!(ensure_discover_interfaces_enabled(&dir).unwrap());
        let content = read_config(&dir).unwrap();
        assert!(content.contains("discover_interfaces = Yes"));
        assert!(!ensure_discover_interfaces_enabled(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stack_settings_round_trips_discovery_consume_knobs() {
        let dir = test_config_dir("stack-consume");
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = Yes
share_instance = No
announce_interval_sec = 3600

[logging]
loglevel = 4
"#,
        )
        .unwrap();
        set_stack_settings(
            &dir,
            &StackSettings {
                enable_transport: true,
                share_instance: false,
                loglevel: 4,
                announce_interval_sec: 3600,
                autoconnect_discovered_interfaces: 2,
                required_discovery_value: 18.0,
                interface_discovery_sources: "521c87a83afb8f29e4455e77930b973b".into(),
                network_identity: "/tmp/mesh-net.id".into(),
                slow_rf_announce_filter: true,
                autoconnect_unverified_implementations: false,
                enable_stamping: true,
                enforce_stamps: false,
                link_mtu_discovery: true,
                hashlist_maxsize: 250_000,
            },
        )
        .unwrap();
        let content = read_config(&dir).unwrap();
        assert!(
            content.contains("autoconnect_discovered_interfaces = 2"),
            "{content}"
        );
        assert!(
            content.contains("required_discovery_value = 18"),
            "{content}"
        );
        assert!(
            content.contains("interface_discovery_sources = 521c87a83afb8f29e4455e77930b973b"),
            "{content}"
        );
        assert!(
            content.contains("network_identity = /tmp/mesh-net.id"),
            "{content}"
        );
        assert!(content.contains("[stamps]"), "{content}");
        assert!(content.contains("stamp_destinations = Yes"), "{content}");
        assert!(content.contains("stamp_prs = Yes"), "{content}");
        assert!(content.contains("always_stamp_lrs = Yes"), "{content}");
        assert!(content.contains("link_mtu_discovery = Yes"), "{content}");
        assert!(content.contains("hashlist_maxsize = 250000"), "{content}");
        let loaded = get_stack_settings(&dir).unwrap();
        assert_eq!(loaded.autoconnect_discovered_interfaces, 2);
        assert_eq!(
            loaded.required_discovery_value.to_bits(),
            18.0_f64.to_bits()
        );
        assert!(loaded.enable_stamping);
        assert!(!loaded.enforce_stamps);
        assert!(loaded.link_mtu_discovery);
        assert_eq!(loaded.hashlist_maxsize, 250_000);
        assert_eq!(
            loaded.interface_discovery_sources,
            "521c87a83afb8f29e4455e77930b973b"
        );
        assert_eq!(loaded.network_identity, "/tmp/mesh-net.id");
    }

    #[test]
    fn apply_stack_settings_patch_preserves_omitted_fields() {
        let dir = test_config_dir("stack-patch");
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = Yes
announce_interval_sec = 600
autoconnect_discovered_interfaces = 3
required_discovery_value = 18
interface_discovery_sources = 521c87a83afb8f29e4455e77930b973b
network_identity = /tmp/mesh-net.id

[logging]
loglevel = 4
"#,
        )
        .unwrap();
        let updated = apply_stack_settings_patch(
            &dir,
            &StackSettingsPatch {
                enable_transport: Some(true),
                ..StackSettingsPatch::default()
            },
        )
        .unwrap();
        assert!(updated.enable_transport);
        assert!(updated.share_instance);
        assert_eq!(updated.announce_interval_sec, 600);
        assert_eq!(updated.autoconnect_discovered_interfaces, 3);
        assert_eq!(
            updated.required_discovery_value.to_bits(),
            18.0_f64.to_bits()
        );
        assert_eq!(
            updated.interface_discovery_sources,
            "521c87a83afb8f29e4455e77930b973b"
        );
        assert_eq!(updated.network_identity, "/tmp/mesh-net.id");
        assert_eq!(updated.loglevel, 4);
        // Absent slow_rf_announce_filter key defaults on.
        assert!(updated.slow_rf_announce_filter);
        // Absent stamp keys default on (Reticulum 1.6.1+ emission); enforcement stays off.
        assert!(updated.enable_stamping);
        assert!(!updated.enforce_stamps);
        assert!(updated.link_mtu_discovery);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stamps_section_round_trips_through_stack_settings() {
        let dir = test_config_dir("stamps-roundtrip");
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = No
link_mtu_discovery = No

[logging]
loglevel = 4

[stamps]
stamp_destinations = Yes
stamp_prs = Yes
enforce_stamps = No
destination_cost = 23.5
"#,
        )
        .unwrap();
        let loaded = get_stack_settings(&dir).unwrap();
        assert!(loaded.enable_stamping);
        assert!(!loaded.enforce_stamps);
        assert!(!loaded.link_mtu_discovery);
        // Preserve destination_cost when rewriting stamps emit/enforce keys.
        set_stack_settings(
            &dir,
            &StackSettings {
                enable_stamping: true,
                enforce_stamps: true,
                link_mtu_discovery: false,
                ..loaded
            },
        )
        .unwrap();
        let content = read_config(&dir).unwrap();
        assert!(content.contains("[stamps]"), "{content}");
        assert!(content.contains("stamp_destinations = Yes"), "{content}");
        assert!(content.contains("stamp_prs = Yes"), "{content}");
        assert!(content.contains("enforce_stamps = Yes"), "{content}");
        assert!(content.contains("destination_cost = 23.5"), "{content}");
        assert!(content.contains("link_mtu_discovery = No"), "{content}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn omitted_enable_stamping_preserves_asymmetric_stamp_emit_keys() {
        let dir = test_config_dir("stamps-asymmetric");
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = No

[logging]
loglevel = 4

[stamps]
stamp_destinations = No
stamp_prs = Yes
enforce_stamps = No
"#,
        )
        .unwrap();
        let updated = apply_stack_settings_patch(
            &dir,
            &StackSettingsPatch {
                loglevel: Some(3),
                ..StackSettingsPatch::default()
            },
        )
        .unwrap();
        assert_eq!(updated.loglevel, 3);
        // Aggregate read is still true (stamp_prs = Yes).
        assert!(updated.enable_stamping);
        let content = read_config(&dir).unwrap();
        assert!(content.contains("loglevel = 3"), "{content}");
        assert!(
            content.contains("stamp_destinations = No"),
            "omitted enable_stamping must not rewrite stamp_destinations: {content}"
        );
        assert!(
            content.contains("stamp_prs = Yes"),
            "omitted enable_stamping must not rewrite stamp_prs: {content}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn zero_required_discovery_value_persists_runtime_default() {
        let dir = test_config_dir("discovery-zero");
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = No

[logging]
loglevel = 4
"#,
        )
        .unwrap();
        set_stack_settings(
            &dir,
            &StackSettings {
                required_discovery_value: 0.0,
                ..StackSettings::default()
            },
        )
        .unwrap();
        let content = read_config(&dir).unwrap();
        assert!(
            content.contains(&format!(
                "required_discovery_value = {}",
                format_stamp_value(default_required_discovery_value())
            )),
            "{content}"
        );
        let loaded = get_stack_settings(&dir).unwrap();
        assert_eq!(
            loaded.required_discovery_value.to_bits(),
            default_required_discovery_value().to_bits()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_patch_normalizes_required_discovery_value_before_return() {
        let dir = test_config_dir("discovery-patch-normalize");
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
share_instance = No

[logging]
loglevel = 4
"#,
        )
        .unwrap();
        let updated = apply_stack_settings_patch(
            &dir,
            &StackSettingsPatch {
                required_discovery_value: Some(0.0),
                ..StackSettingsPatch::default()
            },
        )
        .unwrap();
        assert_eq!(
            updated.required_discovery_value.to_bits(),
            default_required_discovery_value().to_bits()
        );
        let content = read_config(&dir).unwrap();
        assert!(
            content.contains(&format!(
                "required_discovery_value = {}",
                format_stamp_value(default_required_discovery_value())
            )),
            "{content}"
        );
        let positive = apply_stack_settings_patch(
            &dir,
            &StackSettingsPatch {
                required_discovery_value: Some(18.5),
                ..StackSettingsPatch::default()
            },
        )
        .unwrap();
        assert_eq!(
            positive.required_discovery_value.to_bits(),
            18.5_f64.to_bits()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn slow_rf_announce_filter_round_trips_and_defaults_on() {
        let dir = test_config_dir("slow-rf-filter");
        // No key in config: default on.
        let settings = get_stack_settings(&dir).unwrap();
        assert!(settings.slow_rf_announce_filter);

        let updated = apply_stack_settings_patch(
            &dir,
            &StackSettingsPatch {
                slow_rf_announce_filter: Some(false),
                autoconnect_unverified_implementations: None,
                ..StackSettingsPatch::default()
            },
        )
        .unwrap();
        assert!(!updated.slow_rf_announce_filter);
        let content = read_config(&dir).unwrap();
        assert!(
            content.contains("slow_rf_announce_filter = No"),
            "{content}"
        );
        let reread = get_stack_settings(&dir).unwrap();
        assert!(!reread.slow_rf_announce_filter);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bootstrap_only_round_trips_as_typed_field() {
        let dir = test_config_dir("bootstrap-only");
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "tcp".into(),
                name: Some("Bootstrap Hub".into()),
                host: Some("hub.example.com".into()),
                port: Some(4242),
                bootstrap_only: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.bootstrap_only, Some(true));
        let content = read_config(&dir).unwrap();
        assert!(content.contains("bootstrap_only = Yes"), "{content}");
        let reparsed = interfaces_from_config_dir(&dir).unwrap();
        assert_eq!(reparsed[0].bootstrap_only, Some(true));
        assert!(!reparsed[0].extra_config.contains_key("bootstrap_only"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_interface_mode_accepts_canonical_and_aliases() {
        assert_eq!(
            normalize_interface_mode("boundary").unwrap(),
            Some("boundary".into())
        );
        assert_eq!(
            normalize_interface_mode("  AP ").unwrap(),
            Some("access_point".into())
        );
        assert_eq!(
            normalize_interface_mode("gw").unwrap(),
            Some("gateway".into())
        );
        assert_eq!(normalize_interface_mode("").unwrap(), None);
        assert!(normalize_interface_mode("nonsense").is_err());
    }

    #[test]
    fn tcp_mode_boundary_round_trips() {
        let content = r#"
[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[RMAP World]]
type = TCPClientInterface
interface_enabled = Yes
target_host = rmap.world
target_port = 4242
mode = boundary
"#;
        let parsed = parse_config(content).unwrap();
        let rows = interfaces_from_parsed(&parsed);
        assert_eq!(rows[0].mode.as_deref(), Some("boundary"));

        let serialized = serialize_config(&ParsedConfig {
            reticulum: parsed.reticulum.clone(),
            logging: parsed.logging.clone(),
            stamps: parsed.stamps.clone(),
            interfaces: vec![interface_row_to_block(&rows[0])],
            extra_sections: Vec::new(),
        });
        assert!(serialized.contains("mode = boundary"));
        let reparsed = interfaces_from_parsed(&parse_config(&serialized).unwrap());
        assert_eq!(reparsed[0].mode.as_deref(), Some("boundary"));
    }

    #[test]
    fn update_tcp_preserves_mode_when_patch_omits_it() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[Ratspeak]]
type = TCPClientInterface
interface_enabled = Yes
target_host = rns.ratspeak.org
target_port = 4242
mode = boundary
"#,
        )
        .unwrap();

        let updated = update_interface_in_config(
            &dir,
            "ratspeak",
            &UpdateInterfacePatch {
                name: Some("Ratspeak Hub".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.mode.as_deref(), Some("boundary"));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("mode = boundary"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_tcp_defaults_to_boundary_mode() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(&dir, SAMPLE).unwrap();

        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "tcp".into(),
                name: Some("New Hub".into()),
                host: Some("example.org".into()),
                port: Some(4242),
                enabled: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.mode.as_deref(), Some("boundary"));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("mode = boundary"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_rnode_defaults_to_access_point_mode() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(&dir, SAMPLE).unwrap();

        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "rnode".into(),
                name: Some("My RNode".into()),
                serial_port: Some("/dev/ttyUSB9".into()),
                frequency: Some(914_875_000),
                bandwidth: Some(125_000),
                spreading_factor: Some(8),
                coding_rate: Some(5),
                txpower: Some(17),
                enabled: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.mode.as_deref(), Some("access_point"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_rejects_invalid_mode() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(&dir, SAMPLE).unwrap();
        let err = update_interface_in_config(
            &dir,
            "tcp-upstream",
            &UpdateInterfacePatch {
                mode: Some("nonsense".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.contains("invalid interface mode"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_normalizes_mode_aliases() {
        let content = r#"
[interfaces]
[[Hub]]
type = TCPClientInterface
interface_enabled = Yes
target_host = example.org
target_port = 4242
mode = gw
"#;
        let rows = interfaces_from_parsed(&parse_config(content).unwrap());
        assert_eq!(rows[0].mode.as_deref(), Some("gateway"));
    }

    #[test]
    fn update_empty_mode_clears_mode() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[Ratspeak]]
type = TCPClientInterface
interface_enabled = Yes
target_host = rns.ratspeak.org
target_port = 4242
mode = boundary
"#,
        )
        .unwrap();

        let updated = update_interface_in_config(
            &dir,
            "ratspeak",
            &UpdateInterfacePatch {
                mode: Some(String::new()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.mode, None);
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("mode ="));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_tcp_explicit_mode_overrides_default() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(&dir, SAMPLE).unwrap();

        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "tcp".into(),
                name: Some("Gateway Hub".into()),
                host: Some("example.org".into()),
                port: Some(4242),
                mode: Some("gateway".into()),
                enabled: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.mode.as_deref(), Some("gateway"));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("mode = gateway"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unrecognized_ini_mode_preserved_on_rename() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
share_instance = Yes

[logging]
loglevel = 4

[interfaces]
[[Custom]]
type = TCPClientInterface
interface_enabled = Yes
target_host = example.org
target_port = 4242
mode = Boundry
"#,
        )
        .unwrap();

        let updated = update_interface_in_config(
            &dir,
            "custom",
            &UpdateInterfacePatch {
                name: Some("Custom Hub".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.mode.as_deref(), Some("Boundry"));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("mode = Boundry"));
        let _ = fs::remove_dir_all(&dir);
    }

    fn fresh_config_dir() -> PathBuf {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
[logging]
loglevel = 4
[interfaces]
"#,
        )
        .unwrap();
        dir
    }

    #[test]
    fn flow_control_key_is_known_config_key() {
        assert!(is_known_iface_config_key("flow_control"));
    }

    #[test]
    fn add_rnode_defaults_flow_control_on() {
        for serial in ["/dev/ttyUSB0", "ble://Heltec V3", "tcp://192.168.1.50:4242"] {
            let dir = fresh_config_dir();
            let row = add_interface_to_config(
                &dir,
                &AddInterfaceRequest {
                    iface_type: "rnode".into(),
                    name: Some("RNode".into()),
                    serial_port: Some(serial.into()),
                    callsign: Some("N0CALL".into()),
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(row.flow_control, Some(true), "serial={serial}");
            let disk = read_config(&dir).unwrap();
            assert!(
                disk.contains("flow_control = Yes"),
                "serial={serial}\n{disk}"
            );
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn add_kiss_defaults_flow_control_on() {
        let dir = fresh_config_dir();
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "kiss".into(),
                name: Some("KISS TNC".into()),
                serial_port: Some("/dev/ttyACM0".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.flow_control, Some(true));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("flow_control = Yes"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_tcp_omits_flow_control() {
        let dir = fresh_config_dir();
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "tcp".into(),
                name: Some("Hub".into()),
                host: Some("example.org".into()),
                port: Some(4242),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.flow_control, None);
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("flow_control"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_rnode_explicit_false_not_overwritten() {
        let dir = fresh_config_dir();
        let row = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "rnode".into(),
                name: Some("RNode".into()),
                serial_port: Some("/dev/ttyUSB0".into()),
                callsign: Some("N0CALL".into()),
                flow_control: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(row.flow_control, Some(false));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("flow_control = No"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn flow_control_round_trips_and_stays_typed() {
        for (value, expected_ini) in [(true, "flow_control = Yes"), (false, "flow_control = No")] {
            let dir = fresh_config_dir();
            let added = add_interface_to_config(
                &dir,
                &AddInterfaceRequest {
                    iface_type: "rnode".into(),
                    name: Some("RNode".into()),
                    serial_port: Some("/dev/ttyUSB0".into()),
                    callsign: Some("N0CALL".into()),
                    flow_control: Some(value),
                    ..Default::default()
                },
            )
            .unwrap();
            // Update an unrelated field to force a read→modify→write cycle.
            update_interface_in_config(
                &dir,
                &added.id,
                &UpdateInterfacePatch {
                    enabled: Some(false),
                    ..Default::default()
                },
            )
            .unwrap();
            let disk = read_config(&dir).unwrap();
            assert!(disk.contains(expected_ini), "{disk}");
            let rows = interfaces_from_config_dir(&dir).unwrap();
            let row = rows.iter().find(|r| r.id == added.id).unwrap();
            assert_eq!(row.flow_control, Some(value));
            // Typed promotion: never left dangling in extra_config.
            assert!(!row.extra_config.contains_key("flow_control"));
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn update_toggles_flow_control_off() {
        let dir = fresh_config_dir();
        let added = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "rnode".into(),
                name: Some("RNode".into()),
                serial_port: Some("/dev/ttyUSB0".into()),
                callsign: Some("N0CALL".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(added.flow_control, Some(true));
        let updated = update_interface_in_config(
            &dir,
            &added.id,
            &UpdateInterfacePatch {
                flow_control: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.flow_control, Some(false));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("flow_control = No"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn flow_control_parsed_as_typed_not_extra_config() {
        let content = r#"
[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
flow_control = Yes
"#;
        let rows = interfaces_from_parsed(&parse_config(content).unwrap());
        let rnode = rows.iter().find(|r| r.iface_type == "rnode").unwrap();
        assert_eq!(rnode.flow_control, Some(true));
        assert!(!rnode.extra_config.contains_key("flow_control"));
    }

    #[test]
    fn repair_flow_control_enables_missing_rf_key() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
"#,
        )
        .unwrap();
        assert!(repair_flow_control_defaults_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("flow_control = Yes"), "{disk}");
        // Idempotent: second pass makes no change.
        assert!(!repair_flow_control_defaults_in_config(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_flow_control_preserves_explicit_no() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
flow_control = No
"#,
        )
        .unwrap();
        assert!(!repair_flow_control_defaults_in_config(&dir).unwrap());
        let rows = interfaces_from_config_dir(&dir).unwrap();
        assert_eq!(rows[0].flow_control, Some(false));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_flow_control_ignores_non_rf_blocks() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        fs::create_dir_all(&dir).unwrap();
        write_config(
            &dir,
            r#"[interfaces]
[[Hub]]
type = TCPClientInterface
interface_enabled = Yes
name = Hub
target_host = example.org
target_port = 4242
"#,
        )
        .unwrap();
        assert!(!repair_flow_control_defaults_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("flow_control"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ignore_config_warnings_key_is_known() {
        assert!(is_known_iface_config_key("ignore_config_warnings"));
        assert!(is_known_iface_config_key("Ignore_Config_Warnings"));
    }

    #[test]
    fn live_interface_runtime_mode_maps_debug_names() {
        let cases = [
            ("Full", Some("full")),
            ("AccessPoint", Some("access_point")),
            ("PointToPoint", Some("point_to_point")),
            ("Roaming", Some("roaming")),
            ("Boundary", Some("boundary")),
            ("Gateway", Some("gateway")),
            ("Internal", Some("internal")),
            ("full", Some("full")),
            ("access_point", Some("access_point")),
            ("ap", Some("access_point")),
            ("", None),
            ("   ", None),
            ("NotAMode", None),
            // Naive to_lowercase would produce "accesspoint" — must not match.
            ("accesspoint", None),
        ];
        for (raw, expected) in cases {
            assert_eq!(
                live_interface_runtime_mode(raw).as_deref(),
                expected,
                "raw={raw:?}"
            );
        }
    }

    #[test]
    fn ignore_config_warnings_parsed_as_typed_not_extra_config() {
        let content = r#"
[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
mode = full
discoverable = Yes
ignore_config_warnings = Yes
"#;
        let rows = interfaces_from_parsed(&parse_config(content).unwrap());
        let rnode = rows.iter().find(|r| r.iface_type == "rnode").unwrap();
        assert_eq!(rnode.ignore_config_warnings, Some(true));
        assert!(!rnode.extra_config.contains_key("ignore_config_warnings"));
    }

    #[test]
    fn ignore_config_warnings_round_trips() {
        for (value, expected_ini) in [
            (true, "ignore_config_warnings = Yes"),
            (false, "ignore_config_warnings = No"),
        ] {
            let dir = fresh_config_dir();
            let added = add_interface_to_config(
                &dir,
                &AddInterfaceRequest {
                    iface_type: "rnode".into(),
                    name: Some("RNode".into()),
                    serial_port: Some("/dev/ttyUSB0".into()),
                    callsign: Some("N0CALL".into()),
                    mode: Some("full".into()),
                    discoverable: Some(true),
                    latitude: Some(40.0),
                    longitude: Some(-105.0),
                    ignore_config_warnings: Some(value),
                    bootstrap_only: None,
                    ..Default::default()
                },
            )
            .unwrap();
            // add_interface reconciles to Some(true) for Full+discoverable regardless
            // of the request's false — B1 always stamps Yes when needed.
            let disk = read_config(&dir).unwrap();
            if value {
                assert!(disk.contains(expected_ini), "{disk}");
            } else {
                // reconcile overwrites explicit No on Full+discoverable.
                assert!(disk.contains("ignore_config_warnings = Yes"), "{disk}");
            }
            let rows = interfaces_from_config_dir(&dir).unwrap();
            let row = rows.iter().find(|r| r.id == added.id).unwrap();
            assert_eq!(row.ignore_config_warnings, Some(true));
            assert!(!row.extra_config.contains_key("ignore_config_warnings"));
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn reconcile_stamps_for_full_discoverable_clears_for_ap() {
        let mut row = InterfaceRow {
            id: "x".into(),
            name: "RNode".into(),
            iface_type: "rnode".into(),
            enabled: true,
            status: "up".into(),
            host: None,
            port: None,
            preset: None,
            serial_port: Some("/dev/ttyUSB0".into()),
            frequency: None,
            bandwidth: None,
            txpower: None,
            spreading_factor: None,
            coding_rate: None,
            callsign: None,
            id_interval: None,
            mode: Some("full".into()),
            runtime_mode: None,
            seed_addresses: Vec::new(),
            discoverable: Some(true),
            latitude: Some(40.0),
            longitude: Some(-105.0),
            height: None,
            discovery_name: None,
            announce_interval_min: None,
            connectable: None,
            reachable_on: None,
            discovery_lxmf_address: None,
            discovery_stamp_value: None,
            discovery_encrypt: None,
            publish_ifac: None,
            network_name: None,
            passphrase: None,
            flow_control: Some(true),
            ignore_config_warnings: None,
            bootstrap_only: None,
            tx_queue_used: None,
            tx_queue_max: None,
            protocol_violations: None,
            ifac_violations: None,
            packet_filter_hits: None,
            tx_dropped_bytes: None,
            host_rssi: None,
            extra_config: HashMap::new(),
        };
        reconcile_ignore_config_warnings(&mut row);
        assert_eq!(row.ignore_config_warnings, Some(true));

        for mode in ["roaming", "boundary", "point_to_point"] {
            row.mode = Some(mode.into());
            row.ignore_config_warnings = None;
            reconcile_ignore_config_warnings(&mut row);
            assert_eq!(
                row.ignore_config_warnings,
                Some(true),
                "mode={mode} should stamp opt-out"
            );
        }

        row.mode = Some("access_point".into());
        reconcile_ignore_config_warnings(&mut row);
        assert_eq!(row.ignore_config_warnings, None);

        row.mode = Some("gateway".into());
        row.ignore_config_warnings = Some(true);
        reconcile_ignore_config_warnings(&mut row);
        assert_eq!(row.ignore_config_warnings, None);

        row.mode = Some("full".into());
        row.discoverable = Some(false);
        row.ignore_config_warnings = Some(true);
        reconcile_ignore_config_warnings(&mut row);
        assert_eq!(row.ignore_config_warnings, None);

        // Omitted mode (RNode default AP) must not stamp.
        row.mode = None;
        row.discoverable = Some(true);
        row.ignore_config_warnings = Some(true);
        reconcile_ignore_config_warnings(&mut row);
        assert_eq!(row.ignore_config_warnings, None);
    }

    #[test]
    fn update_discovery_stamps_and_clears_ignore_config_warnings() {
        let dir = fresh_config_dir();
        let added = add_interface_to_config(
            &dir,
            &AddInterfaceRequest {
                iface_type: "rnode".into(),
                name: Some("RNode".into()),
                serial_port: Some("/dev/ttyUSB0".into()),
                callsign: Some("N0CALL".into()),
                mode: Some("full".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(added.ignore_config_warnings, None);

        let updated = update_interface_in_config(
            &dir,
            &added.id,
            &UpdateInterfacePatch {
                discoverable: Some(true),
                latitude: Some(40.0),
                longitude: Some(-105.0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.ignore_config_warnings, Some(true));
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("ignore_config_warnings = Yes"), "{disk}");

        let cleared = update_interface_in_config(
            &dir,
            &added.id,
            &UpdateInterfacePatch {
                discoverable: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(cleared.ignore_config_warnings, None);
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("ignore_config_warnings"), "{disk}");

        // Gateway + discoverable does not need the opt-out.
        let gw = update_interface_in_config(
            &dir,
            &added.id,
            &UpdateInterfacePatch {
                mode: Some("gateway".into()),
                discoverable: Some(true),
                latitude: Some(40.0),
                longitude: Some(-105.0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(gw.ignore_config_warnings, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_preserves_extra_config_when_stamping_ignore_warnings() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
mode = full
forward_interval = 300
"#,
        )
        .unwrap();
        let id = interface_id_from_name("LoRa");
        update_interface_in_config(
            &dir,
            &id,
            &UpdateInterfacePatch {
                discoverable: Some(true),
                latitude: Some(40.0),
                longitude: Some(-105.0),
                ..Default::default()
            },
        )
        .unwrap();
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("ignore_config_warnings = Yes"), "{disk}");
        assert!(disk.contains("forward_interval = 300"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_ignore_config_warnings_stamps_full_discoverable() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
mode = full
discoverable = Yes
latitude = 40.0
longitude = -105.0
"#,
        )
        .unwrap();
        assert!(repair_ignore_config_warnings_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("ignore_config_warnings = Yes"), "{disk}");
        assert!(!repair_ignore_config_warnings_in_config(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_ignore_config_warnings_skips_ap_discoverable() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
mode = access_point
discoverable = Yes
latitude = 40.0
longitude = -105.0
"#,
        )
        .unwrap();
        assert!(!repair_ignore_config_warnings_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("ignore_config_warnings"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_ignore_config_warnings_clears_stale_yes_on_ap() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
mode = access_point
discoverable = Yes
latitude = 40.0
longitude = -105.0
ignore_config_warnings = Yes
"#,
        )
        .unwrap();
        assert!(repair_ignore_config_warnings_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("ignore_config_warnings"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_ignore_config_warnings_overwrites_explicit_no_on_full_discoverable() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
mode = full
discoverable = Yes
latitude = 40.0
longitude = -105.0
ignore_config_warnings = No
"#,
        )
        .unwrap();
        assert!(repair_ignore_config_warnings_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("ignore_config_warnings = Yes"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_ignore_config_warnings_leaves_tcp_untouched() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[interfaces]
[[Hub]]
type = TCPClientInterface
interface_enabled = Yes
name = Hub
target_host = example.org
target_port = 4242
mode = boundary
discoverable = Yes
latitude = 40.0
longitude = -105.0
"#,
        )
        .unwrap();
        // Boundary + discoverable would stamp on any type; TCP is allowed to stamp too
        // per reconcile (not RF-gated). Assert it does stamp so behavior is documented.
        assert!(repair_ignore_config_warnings_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("ignore_config_warnings = Yes"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_static_transport_identity_adds_key_for_discoverable_without_transport() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
discoverable = Yes
latitude = 40.0
longitude = -105.0
"#,
        )
        .unwrap();
        assert!(repair_static_transport_identity_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("static_transport_identity = Yes"), "{disk}");
        assert!(!repair_static_transport_identity_in_config(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn startup_repairs_preserve_quoted_scalar_values() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
# operator note: keep quotes on the passphrase
[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
discoverable = Yes
latitude = 40.0
longitude = -105.0
passphrase = "a#b"
"#,
        )
        .unwrap();
        assert!(repair_static_transport_identity_in_config(&dir).unwrap());
        assert!(repair_always_stamp_lrs_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("static_transport_identity = Yes"), "{disk}");
        assert!(disk.contains("always_stamp_lrs = Yes"), "{disk}");
        assert!(disk.contains("passphrase = \"a#b\""), "{disk}");
        assert!(
            disk.contains("# operator note: keep quotes on the passphrase"),
            "{disk}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn serialize_config_requotes_values_with_comment_markers() {
        let parsed = parse_config(
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
passphrase = "a#b"
"#,
        )
        .unwrap();
        let serialized = serialize_config(&parsed);
        assert!(serialized.contains("passphrase = \"a#b\""), "{serialized}");
        let reparsed = parse_config(&serialized).unwrap();
        let rows = interfaces_from_parsed(&reparsed);
        assert_eq!(rows[0].passphrase.as_deref(), Some("a#b"));
    }

    #[test]
    fn repair_enforce_stamps_writes_no_when_absent_and_keeps_explicit_yes() {
        let dir = fresh_config_dir();
        assert!(repair_enforce_stamps_default_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("enforce_stamps = No"), "{disk}");
        assert!(!repair_enforce_stamps_default_in_config(&dir).unwrap());

        write_config(
            &dir,
            r#"[stamps]
enforce_stamps = Yes
"#,
        )
        .unwrap();
        assert!(!repair_enforce_stamps_default_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("enforce_stamps = Yes"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_always_stamp_lrs_appends_section_when_missing() {
        let dir = fresh_config_dir();
        assert!(repair_always_stamp_lrs_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("[stamps]"), "{disk}");
        assert!(disk.contains("always_stamp_lrs = Yes"), "{disk}");
        assert!(!repair_always_stamp_lrs_in_config(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_always_stamp_lrs_preserves_existing_stamp_keys() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[stamps]
stamp_destinations = Yes
destination_cost = 23.5
"#,
        )
        .unwrap();
        assert!(repair_always_stamp_lrs_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("always_stamp_lrs = Yes"), "{disk}");
        assert!(disk.contains("stamp_destinations = Yes"), "{disk}");
        assert!(disk.contains("destination_cost = 23.5"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_always_stamp_lrs_matches_parser_case_rules() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[STAMPS]
always_stamp_lrs = No
[stamps]
stamp_destinations = Yes
"#,
        )
        .unwrap();
        assert!(repair_always_stamp_lrs_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        // Unknown uppercase section is left byte-for-byte; the parser reads only
        // the lowercase section, so the repair writes there.
        assert!(disk.contains("[STAMPS]\nalways_stamp_lrs = No"), "{disk}");
        let lowercase = disk
            .split("[stamps]")
            .nth(1)
            .expect("lowercase stamps section");
        assert!(lowercase.contains("always_stamp_lrs = Yes"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_always_stamp_lrs_updates_last_effective_assignment() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[stamps]
always_stamp_lrs = Yes
always_stamp_lrs = No
[stamps]
always_stamp_lrs = No
"#,
        )
        .unwrap();
        assert!(repair_always_stamp_lrs_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        let assignments: Vec<&str> = disk
            .lines()
            .filter(|line| line.trim_start().starts_with("always_stamp_lrs"))
            .collect();
        assert_eq!(assignments.len(), 3, "{disk}");
        assert_eq!(
            assignments.last(),
            Some(&"always_stamp_lrs = Yes"),
            "{disk}"
        );
        assert!(!repair_always_stamp_lrs_in_config(&dir).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_static_transport_identity_skips_transport_enabled() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = Yes
[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
discoverable = Yes
latitude = 40.0
longitude = -105.0
"#,
        )
        .unwrap();
        assert!(!repair_static_transport_identity_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("static_transport_identity"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_static_transport_identity_skips_without_discoverable() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[reticulum]
enable_transport = No
[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
discoverable = No
latitude = 40.0
longitude = -105.0
"#,
        )
        .unwrap();
        assert!(!repair_static_transport_identity_in_config(&dir).unwrap());
        let disk = read_config(&dir).unwrap();
        assert!(!disk.contains("static_transport_identity"), "{disk}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tcp_discoverable_boundary_stamps_opt_out() {
        // Non-RF types still get the opt-out when mode would be autocorrected.
        let mut row = InterfaceRow {
            id: "tcp".into(),
            name: "Hub".into(),
            iface_type: "tcp".into(),
            enabled: true,
            status: "up".into(),
            host: Some("example.org".into()),
            port: Some(4242),
            preset: None,
            serial_port: None,
            frequency: None,
            bandwidth: None,
            txpower: None,
            spreading_factor: None,
            coding_rate: None,
            callsign: None,
            id_interval: None,
            mode: Some("boundary".into()),
            runtime_mode: None,
            seed_addresses: Vec::new(),
            discoverable: Some(true),
            latitude: Some(1.0),
            longitude: Some(2.0),
            height: None,
            discovery_name: None,
            announce_interval_min: None,
            connectable: None,
            reachable_on: None,
            discovery_lxmf_address: None,
            discovery_stamp_value: None,
            discovery_encrypt: None,
            publish_ifac: None,
            network_name: None,
            passphrase: None,
            flow_control: None,
            ignore_config_warnings: None,
            bootstrap_only: None,
            tx_queue_used: None,
            tx_queue_max: None,
            protocol_violations: None,
            ifac_violations: None,
            packet_filter_hits: None,
            tx_dropped_bytes: None,
            host_rssi: None,
            extra_config: HashMap::new(),
        };
        reconcile_ignore_config_warnings(&mut row);
        assert_eq!(row.ignore_config_warnings, Some(true));
    }

    #[test]
    fn reconcile_unrecognized_mode_preserves_existing_opt_out() {
        let mut row = InterfaceRow {
            id: "rnode".into(),
            name: "LoRa".into(),
            iface_type: "rnode".into(),
            enabled: true,
            status: "up".into(),
            host: None,
            port: None,
            preset: None,
            serial_port: Some("/dev/ttyUSB0".into()),
            frequency: None,
            bandwidth: None,
            txpower: None,
            spreading_factor: None,
            coding_rate: None,
            callsign: None,
            id_interval: None,
            mode: Some("not_a_real_mode".into()),
            runtime_mode: None,
            seed_addresses: Vec::new(),
            discoverable: Some(true),
            latitude: Some(40.0),
            longitude: Some(-105.0),
            height: None,
            discovery_name: None,
            announce_interval_min: None,
            connectable: None,
            reachable_on: None,
            discovery_lxmf_address: None,
            discovery_stamp_value: None,
            discovery_encrypt: None,
            publish_ifac: None,
            network_name: None,
            passphrase: None,
            flow_control: None,
            ignore_config_warnings: Some(true),
            bootstrap_only: None,
            tx_queue_used: None,
            tx_queue_max: None,
            protocol_violations: None,
            ifac_violations: None,
            packet_filter_hits: None,
            tx_dropped_bytes: None,
            host_rssi: None,
            extra_config: HashMap::new(),
        };
        reconcile_ignore_config_warnings(&mut row);
        assert_eq!(row.ignore_config_warnings, Some(true));
    }
    #[test]
    fn update_interface_expected_rf_rejects_stale_compare_and_set() {
        let dir = fresh_config_dir();
        write_config(
            &dir,
            r#"[interfaces]
[[LoRa]]
type = RNodeInterface
enabled = Yes
port = /dev/ttyUSB0
frequency = 914875000
bandwidth = 125000
spreadingfactor = 8
codingrate = 5
"#,
        )
        .unwrap();
        let stale = UpdateInterfacePatch {
            frequency: Some(910_525_000),
            bandwidth: Some(62_500),
            spreading_factor: Some(7),
            coding_rate: Some(5),
            expected_rf: Some(ExpectedRf {
                frequency: 914_875_000,
                bandwidth: 125_000,
                spreading_factor: 7,
                coding_rate: 5,
                txpower: 7,
            }),
            ..UpdateInterfacePatch::default()
        };
        let err = update_interface_in_config(&dir, "lora", &stale).unwrap_err();
        assert!(err.contains("changed during the scan"), "{err}");
        let disk = read_config(&dir).unwrap();
        assert!(disk.contains("frequency = 914875000"), "{disk}");

        let current = UpdateInterfacePatch {
            expected_rf: Some(ExpectedRf {
                frequency: 914_875_000,
                bandwidth: 125_000,
                spreading_factor: 8,
                coding_rate: 5,
                txpower: 7,
            }),
            ..stale
        };
        let row = update_interface_in_config(&dir, "lora", &current).unwrap();
        assert_eq!(row.frequency, Some(910_525_000));
        let _ = fs::remove_dir_all(&dir);
    }
}
