//! RRC hub configuration, room registry, and atomic persistence.
//!
//! Behavior parity with `kc1awv/rrcd` (MIT), adapted to mesh-client's sidecar
//! store layout (`storage_dir/rrc_hub.json` + dedicated identity file).

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const RRC_HUB_STATE_FILE: &str = "rrc_hub.json";
pub const RRC_HUB_IDENTITY_FILE: &str = "rrc_hub_identity";
pub const RRC_HUB_STATE_VERSION: u32 = 2;
pub const RRC_HUB_AUDIT_FILE: &str = "rrc_hub_audit.json";
pub const RRC_HUB_AUDIT_MAX_ENTRIES: usize = 1000;
pub const RRC_HUB_AUDIT_MAX_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_RRC_HUB_BAN_REASON_CHARS: usize = 512;
pub const MAX_RRC_HUB_BAN_DURATION_SECONDS: u64 = 10 * 365 * 24 * 3600;
pub const MAX_RRC_HUB_ROOMS: usize = 512;
/// Per-founder quota so one identity cannot fill the persistent room registry.
pub const MAX_RRC_HUB_ROOMS_PER_IDENTITY: usize = 16;
pub const MAX_RRC_HUB_HASH_LIST: usize = 256;
pub const MAX_RRC_HUB_HUB_NAME_CHARS: usize = 128;
pub const MAX_RRC_HUB_GREETING_BYTES: usize = 16 * 1024;
pub const MAX_RRC_HUB_TOPIC_CHARS: usize = 512;
pub const MAX_RRC_HUB_KEY_CHARS: usize = 128;
pub const MAX_RRC_HUB_RESOURCE_BYTES: usize = 262_144;
pub const DEFAULT_RRC_HUB_VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn rrc_hub_state_path(storage_dir: &Path) -> PathBuf {
    storage_dir.join(RRC_HUB_STATE_FILE)
}

pub fn rrc_hub_audit_path(storage_dir: &Path) -> PathBuf {
    storage_dir.join(RRC_HUB_AUDIT_FILE)
}

pub fn rrc_hub_identity_path(storage_dir: &Path) -> PathBuf {
    storage_dir.join(RRC_HUB_IDENTITY_FILE)
}

/// Normalize a Reticulum identity hash string to 32 lowercase hex characters.
pub fn normalize_identity_hash(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let without_prefix = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    let cleaned: String = without_prefix
        .chars()
        .filter(|c| !c.is_whitespace() && *c != ':' && *c != '-')
        .collect::<String>()
        .to_ascii_lowercase();
    if cleaned.len() != 32 || !cleaned.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid_identity_hash".into());
    }
    Ok(cleaned)
}

pub fn normalize_room_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().to_lowercase();
    if trimmed.is_empty() {
        return Err("room_name_empty".into());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("room_name_invalid".into());
    }
    Ok(trimmed)
}

/// Normalize and validate a room topic using the persisted room limits.
pub fn normalize_room_topic(raw: &str) -> Result<Option<String>, String> {
    if raw.chars().count() > MAX_RRC_HUB_TOPIC_CHARS || raw.chars().any(|c| c == '\0') {
        return Err("topic_invalid".into());
    }
    let trimmed = raw.trim();
    Ok((!trimmed.is_empty()).then(|| trimmed.to_string()))
}

/// Normalize and validate a room key using the persisted room limits.
pub fn normalize_room_key(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_RRC_HUB_KEY_CHARS || trimmed.contains('\0') {
        return Err("room_key_invalid".into());
    }
    Ok((!trimmed.is_empty()).then(|| trimmed.to_string()))
}

fn normalize_hash_list(values: &[String], label: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for raw in values {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let hash = normalize_identity_hash(trimmed)
            .map_err(|_| format!("invalid_identity_hash: {label}"))?;
        if !out.contains(&hash) {
            out.push(hash);
        }
    }
    if out.len() > MAX_RRC_HUB_HASH_LIST {
        return Err(format!("too_many_entries: {label}"));
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
#[allow(clippy::struct_excessive_bools)]
pub struct RrcHubConfig {
    /// User preference: start the hub when the live RNS stack attaches.
    pub enabled: bool,
    pub hub_name: String,
    pub greeting: Option<String>,
    pub announce_on_start: bool,
    pub announce_period_s: f64,
    pub trusted_identities: Vec<String>,
    pub banned_identities: Vec<String>,
    pub room_registry_prune_after_s: f64,
    pub room_registry_prune_interval_s: f64,
    pub room_invite_timeout_s: f64,
    pub include_joined_member_list: bool,
    pub max_nick_bytes: u32,
    pub max_rooms_per_session: u32,
    pub max_room_name_bytes: u32,
    pub max_msg_body_bytes: u32,
    pub rate_limit_msgs_per_minute: u32,
    pub ping_interval_s: f64,
    pub ping_timeout_s: f64,
    pub enable_resource_transfer: bool,
    pub max_resource_bytes: usize,
    pub max_pending_resource_expectations: usize,
    pub resource_expectation_ttl_s: f64,
}

impl Default for RrcHubConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            hub_name: "rrc".into(),
            greeting: None,
            announce_on_start: true,
            announce_period_s: 0.0,
            trusted_identities: Vec::new(),
            banned_identities: Vec::new(),
            room_registry_prune_after_s: 30.0 * 24.0 * 3600.0,
            room_registry_prune_interval_s: 3600.0,
            room_invite_timeout_s: 900.0,
            include_joined_member_list: false,
            max_nick_bytes: 32,
            max_rooms_per_session: 32,
            max_room_name_bytes: 64,
            max_msg_body_bytes: 350,
            rate_limit_msgs_per_minute: 240,
            ping_interval_s: 0.0,
            ping_timeout_s: 0.0,
            enable_resource_transfer: true,
            max_resource_bytes: MAX_RRC_HUB_RESOURCE_BYTES,
            max_pending_resource_expectations: 8,
            resource_expectation_ttl_s: 30.0,
        }
    }
}

impl RrcHubConfig {
    pub fn validate_and_normalize(&mut self) -> Result<(), String> {
        self.hub_name = self.hub_name.trim().to_string();
        if self.hub_name.is_empty() {
            return Err("hub_name_required".into());
        }
        if self.hub_name.chars().count() > MAX_RRC_HUB_HUB_NAME_CHARS
            || self.hub_name.chars().any(char::is_control)
        {
            return Err("hub_name_invalid".into());
        }
        if let Some(greeting) = self.greeting.take() {
            if greeting.len() > MAX_RRC_HUB_GREETING_BYTES {
                return Err("greeting_too_large".into());
            }
            if greeting.contains('\0') {
                return Err("greeting_invalid".into());
            }
            if greeting.trim().is_empty() {
                self.greeting = None;
            } else {
                self.greeting = Some(greeting);
            }
        }
        self.trusted_identities = normalize_hash_list(&self.trusted_identities, "trusted")?;
        self.banned_identities = normalize_hash_list(&self.banned_identities, "banned")?;
        check_range_u32("max_nick_bytes", self.max_nick_bytes, 1, 256)?;
        check_range_u32("max_rooms_per_session", self.max_rooms_per_session, 1, 512)?;
        check_range_u32("max_room_name_bytes", self.max_room_name_bytes, 1, 256)?;
        check_range_u32("max_msg_body_bytes", self.max_msg_body_bytes, 1, 65_536)?;
        check_range_u32(
            "rate_limit_msgs_per_minute",
            self.rate_limit_msgs_per_minute,
            1,
            10_000,
        )?;
        check_seconds("announce_period_s", self.announce_period_s, 0.0, 86_400.0)?;
        check_seconds("ping_interval_s", self.ping_interval_s, 0.0, 86_400.0)?;
        check_seconds("ping_timeout_s", self.ping_timeout_s, 0.0, 86_400.0)?;
        check_seconds(
            "room_registry_prune_after_s",
            self.room_registry_prune_after_s,
            0.0,
            10.0 * 365.0 * 24.0 * 3600.0,
        )?;
        check_seconds(
            "room_registry_prune_interval_s",
            self.room_registry_prune_interval_s,
            0.0,
            86_400.0,
        )?;
        check_seconds(
            "room_invite_timeout_s",
            self.room_invite_timeout_s,
            1.0,
            10.0 * 365.0 * 24.0 * 3600.0,
        )?;
        if self.max_resource_bytes == 0 || self.max_resource_bytes > MAX_RRC_HUB_RESOURCE_BYTES {
            return Err("max_resource_bytes_out_of_range".into());
        }
        if self.max_pending_resource_expectations == 0
            || self.max_pending_resource_expectations > 64
        {
            return Err("max_pending_resource_expectations_out_of_range".into());
        }
        check_seconds(
            "resource_expectation_ttl_s",
            self.resource_expectation_ttl_s,
            1.0,
            3600.0,
        )?;
        Ok(())
    }

    pub fn trusted_set(&self) -> std::collections::HashSet<[u8; 16]> {
        parse_hash_set(&self.trusted_identities)
    }

    pub fn banned_set(&self) -> std::collections::HashSet<[u8; 16]> {
        parse_hash_set(&self.banned_identities)
    }

    pub fn destination_limits(&self) -> crate::stack::rrc_codec::RrcWelcomeLimits {
        crate::stack::rrc_codec::RrcWelcomeLimits {
            max_nick_bytes: Some(u64::from(self.max_nick_bytes)),
            max_room_name_bytes: Some(u64::from(self.max_room_name_bytes)),
            max_msg_body_bytes: Some(u64::from(self.max_msg_body_bytes)),
            max_rooms_per_session: Some(u64::from(self.max_rooms_per_session)),
            rate_limit_msgs_per_minute: Some(u64::from(self.rate_limit_msgs_per_minute)),
        }
    }

    pub fn destination_capabilities(&self) -> crate::stack::rrc_codec::RrcWelcomeCapabilities {
        crate::stack::rrc_codec::RrcWelcomeCapabilities {
            direct_notice: true,
            action: true,
            resource_envelope: self.enable_resource_transfer,
        }
    }
}

fn parse_hash_set(values: &[String]) -> std::collections::HashSet<[u8; 16]> {
    values
        .iter()
        .filter_map(|value| {
            let bytes = hex::decode(value).ok()?;
            <[u8; 16]>::try_from(bytes.as_slice()).ok()
        })
        .collect()
}

fn check_range_u32(label: &str, value: u32, min: u32, max: u32) -> Result<(), String> {
    if value < min || value > max {
        return Err(format!("{label}_out_of_range"));
    }
    Ok(())
}

fn check_seconds(label: &str, value: f64, min: f64, max: f64) -> Result<(), String> {
    if !value.is_finite() || value < min || value > max {
        return Err(format!("{label}_out_of_range"));
    }
    Ok(())
}

/// Registered room settings persisted in `rrc_hub.json` (rrcd `rooms.toml` shape).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
#[allow(clippy::struct_excessive_bools)]
pub struct RrcHubRoomConfig {
    pub founder: Option<String>,
    pub topic: Option<String>,
    pub moderated: bool,
    pub invite_only: bool,
    pub topic_ops_only: bool,
    pub no_outside_msgs: bool,
    pub private: bool,
    pub key: Option<String>,
    pub operators: Vec<String>,
    pub voiced: Vec<String>,
    pub bans: Vec<String>,
    /// Identity hash hex -> expiry unix seconds.
    pub invited: BTreeMap<String, f64>,
    pub last_used_ts: Option<f64>,
}

impl RrcHubRoomConfig {
    pub fn validate_and_normalize(&mut self) -> Result<(), String> {
        self.founder = normalize_optional_hash(self.founder.take(), "founder")?;
        if let Some(topic) = self.topic.take() {
            self.topic = normalize_room_topic(&topic)?;
        }
        if let Some(key) = self.key.take() {
            self.key = normalize_room_key(&key)?;
        }
        self.operators = normalize_hash_list(&self.operators, "operators")?;
        self.voiced = normalize_hash_list(&self.voiced, "voiced")?;
        self.bans = normalize_hash_list(&self.bans, "bans")?;
        let mut invited = BTreeMap::new();
        for (raw, expiry) in std::mem::take(&mut self.invited) {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let hash =
                normalize_identity_hash(trimmed).map_err(|_| "invalid_identity_hash: invited")?;
            if expiry.is_finite() && expiry > 0.0 {
                invited.insert(hash, expiry);
            }
            if invited.len() > MAX_RRC_HUB_HASH_LIST {
                return Err("too_many_entries: invited".into());
            }
        }
        self.invited = invited;
        if let Some(ts) = self.last_used_ts
            && (!ts.is_finite() || ts < 0.0)
        {
            self.last_used_ts = None;
        }
        Ok(())
    }
}

fn normalize_optional_hash(value: Option<String>, label: &str) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    normalize_identity_hash(trimmed)
        .map(Some)
        .map_err(|_| format!("invalid_identity_hash: {label}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RrcHubRoomRow {
    pub name: String,
    #[serde(flatten)]
    pub room: RrcHubRoomConfig,
}

impl RrcHubRoomRow {
    pub fn new(name: String, room: RrcHubRoomConfig) -> Self {
        Self { name, room }
    }
}

pub type RrcHubRoomRegistry = BTreeMap<String, RrcHubRoomConfig>;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct RrcHubStats {
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub pkts_in: u64,
    pub pkts_bad: u64,
    pub rate_limited: u64,
    pub errors_sent: u64,
    pub joins: u64,
    pub parts: u64,
    pub msgs_forwarded: u64,
    pub notices_forwarded: u64,
    pub actions_forwarded: u64,
    pub pings_in: u64,
    pub pongs_in: u64,
    pub pings_out: u64,
    pub pongs_out: u64,
    pub announces: u64,
    pub resources_sent: u64,
    pub resources_received: u64,
    pub resources_rejected: u64,
    pub resource_bytes_sent: u64,
    pub resource_bytes_received: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct RrcHubClientCounts {
    pub total: usize,
    pub identified: usize,
    pub welcomed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RrcHubActiveMember {
    pub identity_hash: Option<String>,
    pub nickname: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(clippy::struct_excessive_bools)]
pub struct RrcHubActiveRoom {
    pub name: String,
    pub topic: Option<String>,
    pub registered: bool,
    pub moderated: bool,
    pub invite_only: bool,
    pub topic_ops_only: bool,
    pub no_outside_msgs: bool,
    pub private: bool,
    pub member_count: usize,
    pub members: Vec<RrcHubActiveMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RrcHubRoomSummary {
    pub total: usize,
    pub memberships: usize,
    pub active: Vec<RrcHubActiveRoom>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(clippy::struct_excessive_bools)]
pub struct RrcHubStatus {
    pub enabled: bool,
    pub running: bool,
    pub destination_hash: Option<String>,
    pub identity_hash: Option<String>,
    pub hub_name: String,
    pub started_at_ms: Option<u64>,
    pub last_error: Option<String>,
    pub config: RrcHubConfig,
    pub stats: RrcHubStats,
    pub clients: RrcHubClientCounts,
    pub rooms: RrcHubRoomSummary,
}

impl Default for RrcHubStatus {
    fn default() -> Self {
        let config = RrcHubConfig::default();
        Self {
            enabled: config.enabled,
            running: false,
            destination_hash: None,
            identity_hash: None,
            hub_name: config.hub_name.clone(),
            started_at_ms: None,
            last_error: None,
            config,
            stats: RrcHubStats::default(),
            clients: RrcHubClientCounts::default(),
            rooms: RrcHubRoomSummary::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default)]
pub struct RrcHubBanRecord {
    pub identity_hash: String,
    /// None means a hub-wide ban; Some(name) is a room-scoped ban.
    pub room: Option<String>,
    pub reason: Option<String>,
    pub created_at_ms: u64,
    pub expires_at_ms: Option<u64>,
    pub created_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default)]
pub struct RrcHubModerationState {
    pub bans: Vec<RrcHubBanRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct RrcHubAuditEntry {
    pub id: u64,
    pub timestamp_ms: u64,
    pub actor: String,
    pub action: String,
    pub target_hash: Option<String>,
    pub room: Option<String>,
    pub reason: Option<String>,
    pub expires_at_ms: Option<u64>,
}

impl Default for RrcHubAuditEntry {
    fn default() -> Self {
        Self {
            id: 0,
            timestamp_ms: 0,
            actor: "local-admin".into(),
            action: String::new(),
            target_hash: None,
            room: None,
            reason: None,
            expires_at_ms: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RrcHubAuditFile {
    pub version: u32,
    #[serde(default)]
    pub entries: Vec<RrcHubAuditEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[allow(clippy::struct_excessive_bools)]
pub struct RrcHubPersonRoomRole {
    pub room: String,
    pub founder: bool,
    pub operator: bool,
    pub voiced: bool,
    pub member: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RrcHubPerson {
    pub identity_hash: String,
    pub nickname: Option<String>,
    pub nicknames: Vec<String>,
    pub rooms: Vec<String>,
    pub server_operator: bool,
    pub session_count: usize,
    pub roles: Vec<RrcHubPersonRoomRole>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RrcHubModerationRequest {
    pub action: String,
    pub identity_hash: String,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default)]
    pub duration_seconds: Option<u64>,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RrcHubPersisted {
    pub version: u32,
    pub config: RrcHubConfig,
    pub rooms: RrcHubRoomRegistry,
    pub moderation: RrcHubModerationState,
}

impl Default for RrcHubPersisted {
    fn default() -> Self {
        Self {
            version: RRC_HUB_STATE_VERSION,
            config: RrcHubConfig::default(),
            rooms: BTreeMap::new(),
            moderation: RrcHubModerationState::default(),
        }
    }
}

impl RrcHubPersisted {
    /// Reconcile ban metadata with the legacy hash lists after loads, edits, or command changes.
    pub fn normalize_moderation(&mut self, now_ms: u64) -> Result<(), String> {
        let mut records = self.moderation.bans.clone();
        let mut normalized = Vec::new();
        for mut record in records.drain(..) {
            let hash = normalize_identity_hash(&record.identity_hash)?;
            let room = match record.room.take() {
                Some(raw) if !raw.trim().is_empty() => Some(normalize_room_name(&raw)?),
                _ => None,
            };
            let reason = record.reason.take().and_then(|value| {
                let trimmed = value.trim();
                (!trimmed.is_empty())
                    .then(|| trimmed.chars().take(MAX_RRC_HUB_BAN_REASON_CHARS).collect())
            });
            if record.expires_at_ms.is_some_and(|expiry| expiry <= now_ms) {
                if let Some(room_name) = room.as_deref() {
                    if let Some(room_cfg) = self.rooms.get_mut(room_name) {
                        room_cfg.bans.retain(|item| item != &hash);
                    }
                } else {
                    self.config.banned_identities.retain(|item| item != &hash);
                }
                continue;
            }
            record.identity_hash = hash;
            record.room = room;
            record.reason = reason;
            if record.created_at_ms == 0 {
                record.created_at_ms = now_ms.max(1);
            }
            normalized.push(record);
        }
        let mut index: HashMap<(Option<String>, String), RrcHubBanRecord> = HashMap::new();
        for record in normalized {
            index
                .entry((record.room.clone(), record.identity_hash.clone()))
                .or_insert(record);
        }
        let mut result = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for hash in &self.config.banned_identities {
            let key = (None::<String>, hash.clone());
            if !seen.insert(key.clone()) {
                continue;
            }
            if let Some(record) = index.get(&key) {
                result.push(record.clone());
            } else {
                result.push(RrcHubBanRecord {
                    identity_hash: hash.clone(),
                    room: None,
                    reason: None,
                    created_at_ms: now_ms.max(1),
                    expires_at_ms: None,
                    created_by: Some("legacy".into()),
                });
            }
        }
        for (room_name, room_cfg) in &self.rooms {
            for hash in &room_cfg.bans {
                let key = (Some(room_name.clone()), hash.clone());
                if !seen.insert(key.clone()) {
                    continue;
                }
                if let Some(record) = index.get(&key) {
                    result.push(record.clone());
                } else {
                    result.push(RrcHubBanRecord {
                        identity_hash: hash.clone(),
                        room: Some(room_name.clone()),
                        reason: None,
                        created_at_ms: now_ms.max(1),
                        expires_at_ms: None,
                        created_by: Some("legacy".into()),
                    });
                }
            }
        }
        result.sort_by(|a, b| {
            a.room
                .cmp(&b.room)
                .then_with(|| a.identity_hash.cmp(&b.identity_hash))
        });
        self.moderation.bans = result;
        Ok(())
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Load/save accessors for the sidecar-owned hub store.
pub struct RrcHubStore;

impl RrcHubStore {
    /// Strict fallible load for atomic update/reload paths.
    ///
    /// Missing state is not an error for `load_for_update`; an existing file
    /// that cannot be read, parsed, or validated is an error so callers never
    /// replace an unreadable policy snapshot with defaults.
    pub fn load_strict(storage_dir: &Path) -> Result<RrcHubPersisted, String> {
        let path = rrc_hub_state_path(storage_dir);
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("read RRC hub state {}: {e}", path.display()))?;
        let mut persisted: RrcHubPersisted = serde_json::from_str(&raw)
            .map_err(|e| format!("parse RRC hub state {}: {e}", path.display()))?;
        persisted
            .config
            .validate_and_normalize()
            .map_err(|e| format!("validate RRC hub config: {e}"))?;
        let mut rooms = BTreeMap::new();
        for (raw_name, mut room) in std::mem::take(&mut persisted.rooms) {
            let name = normalize_room_name(&raw_name)
                .map_err(|e| format!("validate RRC hub room name: {e}"))?;
            room.validate_and_normalize()
                .map_err(|e| format!("validate RRC hub room {name}: {e}"))?;
            if rooms.len() >= MAX_RRC_HUB_ROOMS {
                return Err("validate RRC hub rooms: too_many_rooms".into());
            }
            if rooms.insert(name.clone(), room).is_some() {
                return Err(format!("validate RRC hub rooms: duplicate room {name}"));
            }
        }
        persisted.rooms = rooms;
        persisted.normalize_moderation(now_ms())?;
        Ok(persisted)
    }

    /// Fallible load for management updates: missing file means default state;
    /// an unreadable or invalid existing file is an error.
    pub fn load_for_update(storage_dir: &Path) -> Result<RrcHubPersisted, String> {
        let path = rrc_hub_state_path(storage_dir);
        match fs::read_to_string(&path) {
            Ok(_) => Self::load_strict(storage_dir),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(RrcHubPersisted::default())
            }
            Err(error) => Err(format!("read RRC hub state {}: {error}", path.display())),
        }
    }

    /// Startup fallback: unreadable/corrupt JSON logs and uses defaults.
    pub fn load(storage_dir: &Path) -> RrcHubPersisted {
        match Self::load_for_update(storage_dir) {
            Ok(persisted) => persisted,
            Err(error) => {
                tracing::warn!(
                    path = %rrc_hub_state_path(storage_dir).display(),
                    %error,
                    "RRC hub state is invalid; starting with defaults"
                );
                RrcHubPersisted::default()
            }
        }
    }

    /// Atomic replace: temp file (0600) -> fsync -> rename -> best-effort dir sync.
    pub fn save(storage_dir: &Path, persisted: &RrcHubPersisted) -> Result<(), String> {
        fs::create_dir_all(storage_dir).map_err(|e| format!("create storage dir: {e}"))?;
        let path = rrc_hub_state_path(storage_dir);
        let mut normalized = persisted.clone();
        normalized.normalize_moderation(now_ms())?;
        let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
        let mut file = tempfile::Builder::new()
            .make_in(storage_dir, |path| {
                let mut options = fs::OpenOptions::new();
                options.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                options.open(path)
            })
            .map_err(|e| e.to_string())?;
        file.write_all(raw.as_bytes()).map_err(|e| e.to_string())?;
        file.as_file().sync_all().map_err(|e| e.to_string())?;
        let temp_path = file.into_temp_path();
        fs::rename(&temp_path, &path).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        if let Err(error) = fs::File::open(storage_dir).and_then(|dir| dir.sync_all()) {
            tracing::warn!(%error, "RRC hub state replaced but directory sync failed");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_matches_rrcd_limits() {
        let cfg = RrcHubConfig::default();
        assert_eq!(cfg.hub_name, "rrc");
        assert_eq!(cfg.max_msg_body_bytes, 350);
        assert_eq!(cfg.rate_limit_msgs_per_minute, 240);
        assert!(!cfg.include_joined_member_list);
        assert!(!cfg.enabled);
        cfg.clone().validate_and_normalize().unwrap();
    }

    #[test]
    fn normalize_hash_and_room() {
        assert_eq!(
            normalize_identity_hash("0xAA:BB CC-DD EE FF 00 11 22 33 44 55 66 77 88 99").unwrap(),
            "aabbccddeeff00112233445566778899"
        );
        assert!(normalize_identity_hash("abcd").is_err());
        assert_eq!(normalize_room_name("  #Lobby ").unwrap(), "#lobby");
        assert!(normalize_room_name("   ").is_err());
    }

    #[test]
    fn config_rejects_out_of_range_and_dedupes_hashes() {
        let mut cfg = RrcHubConfig {
            hub_name: "  My Hub ".into(),
            trusted_identities: vec!["AA".repeat(16), "0x".to_string() + &"aa".repeat(16)],
            ..RrcHubConfig::default()
        };
        cfg.validate_and_normalize().unwrap();
        assert_eq!(cfg.hub_name, "My Hub");
        assert_eq!(cfg.trusted_identities, vec!["aa".repeat(16)]);

        let mut bad = RrcHubConfig {
            max_nick_bytes: 0,
            ..RrcHubConfig::default()
        };
        assert!(bad.validate_and_normalize().is_err());
    }

    #[test]
    fn store_round_trip_and_corrupt_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let mut persisted = RrcHubPersisted::default();
        persisted.config.enabled = true;
        persisted.config.hub_name = "Test Hub".into();
        let mut room = RrcHubRoomConfig {
            topic: Some("topic".into()),
            moderated: true,
            ..RrcHubRoomConfig::default()
        };
        room.operators.push("11".repeat(16));
        persisted.rooms.insert("lobby".into(), room);
        RrcHubStore::save(dir.path(), &persisted).unwrap();

        let loaded = RrcHubStore::load(dir.path());
        assert!(loaded.config.enabled);
        assert_eq!(loaded.config.hub_name, "Test Hub");
        assert!(loaded.rooms["lobby"].moderated);

        fs::write(rrc_hub_state_path(dir.path()), "{not json").unwrap();
        let fallback = RrcHubStore::load(dir.path());
        assert_eq!(fallback.config.hub_name, "rrc");
        assert!(fallback.rooms.is_empty());
        assert!(RrcHubStore::load_strict(dir.path()).is_err());
        assert!(RrcHubStore::load_for_update(dir.path()).is_err());
        fs::write(rrc_hub_state_path(dir.path()), "").unwrap();
        assert!(RrcHubStore::load_strict(dir.path()).is_err());
    }

    #[test]
    fn room_key_is_trimmed_on_validation() {
        let mut room = RrcHubRoomConfig {
            key: Some("  secret  ".into()),
            ..RrcHubRoomConfig::default()
        };
        room.validate_and_normalize().unwrap();
        assert_eq!(room.key.as_deref(), Some("secret"));
        let mut blank = RrcHubRoomConfig {
            key: Some("   ".into()),
            ..RrcHubRoomConfig::default()
        };
        blank.validate_and_normalize().unwrap();
        assert_eq!(blank.key, None);
    }
    #[test]
    fn moderation_records_migrate_legacy_lists_and_expire_timed_bans() {
        let mut persisted = RrcHubPersisted::default();
        persisted.config.banned_identities = vec!["aa".repeat(16)];
        persisted.config.banned_identities.sort();
        let room = RrcHubRoomConfig {
            bans: vec!["bb".repeat(16)],
            ..RrcHubRoomConfig::default()
        };
        persisted.rooms.insert("lobby".into(), room);
        persisted.moderation.bans = vec![
            RrcHubBanRecord {
                identity_hash: "aa".repeat(16),
                room: None,
                reason: Some("spam".into()),
                created_at_ms: 100,
                expires_at_ms: Some(500),
                created_by: Some("local-admin".into()),
            },
            RrcHubBanRecord {
                identity_hash: "cc".repeat(16),
                room: None,
                reason: None,
                created_at_ms: 100,
                expires_at_ms: Some(100),
                created_by: Some("local-admin".into()),
            },
        ];
        persisted.normalize_moderation(200).unwrap();
        assert_eq!(persisted.moderation.bans.len(), 2);
        assert!(
            persisted
                .moderation
                .bans
                .iter()
                .any(|r| r.reason.as_deref() == Some("spam"))
        );
        assert!(
            persisted
                .moderation
                .bans
                .iter()
                .any(|r| r.room.as_deref() == Some("lobby"))
        );
        assert!(
            !persisted
                .config
                .banned_identities
                .iter()
                .any(|h| h == &"cc".repeat(16))
        );

        persisted.normalize_moderation(600).unwrap();
        assert!(
            !persisted
                .config
                .banned_identities
                .iter()
                .any(|h| h == &"aa".repeat(16))
        );
        assert_eq!(persisted.moderation.bans.len(), 1);
        assert_eq!(persisted.moderation.bans[0].room.as_deref(), Some("lobby"));
    }
}
