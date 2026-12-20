//! Pure RRC hub state machine (no transport or async runtime types).
//!
//! Behavior follows `kc1awv/rrcd` (MIT): HELLO/WELCOME gating, rooms and
//! moderation modes, slash commands, direct NOTICE, resources, rate limits,
//! statistics, and extension-key-preserving fan-out.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ciborium::value::Value;
use sha2::{Digest, Sha256};

use super::rrc_codec::{
    RRC_IDENTITY_HASH_LEN, RrcWelcomeCapabilities, RrcWireEnvelope, body_as_text,
    joined_members_body, make_server_envelope, msg_type, parse_welcome_capabilities, text_body,
    welcome_body,
};
use super::rrc_hub_state::{
    RrcHubActiveMember, RrcHubActiveRoom, RrcHubBanRecord, RrcHubClientCounts, RrcHubConfig,
    RrcHubModerationState, RrcHubPersisted, RrcHubPerson, RrcHubPersonRoomRole, RrcHubRoomConfig,
    RrcHubRoomRegistry, RrcHubRoomSummary, RrcHubStats, RrcHubStatus, normalize_room_name,
};

pub const MAX_RRC_HUB_REALTIME_RESOURCE_BYTES: usize = 262_144;
/// Hard cap on unregistered (ephemeral) rooms kept in memory at once.
pub const MAX_RRC_HUB_EPHEMERAL_ROOMS: usize = 512;
const NOTICE_CHUNK_MAX_BYTES: usize = 300;
const SMART_TEXT_THRESHOLD_BYTES: usize = 512;
/// Bounded work for the local Connected-people snapshot.
const MAX_RRC_HUB_PEOPLE_SESSIONS: usize = 2048;
/// Live inbound hub links kept at once. Cost 0 admits unstamped clients, so
/// this cap is the admission bound that stamp work would otherwise provide.
pub const MAX_RRC_HUB_LIVE_SESSIONS: usize = MAX_RRC_HUB_PEOPLE_SESSIONS;
/// Concurrent links from one identified peer.
pub const MAX_RRC_HUB_SESSIONS_PER_IDENTITY: usize = 16;
const MAX_RRC_HUB_PEOPLE_NICKNAMES: usize = 8;
const MAX_RRC_HUB_PEOPLE_ROOMS: usize = 128;

struct PersonAggregate {
    nicknames: HashSet<String>,
    rooms: HashSet<String>,
    session_count: usize,
}

#[derive(Debug, Clone)]
pub enum HubAction {
    SendPacket {
        link_id: [u8; RRC_IDENTITY_HASH_LEN],
        payload: Vec<u8>,
    },
    SendResource {
        link_id: [u8; RRC_IDENTITY_HASH_LEN],
        kind: &'static str,
        room: Option<String>,
        payload: Vec<u8>,
        encoding: String,
    },
    CloseLink {
        link_id: [u8; RRC_IDENTITY_HASH_LEN],
    },
    ReloadStore {
        link_id: [u8; RRC_IDENTITY_HASH_LEN],
    },
}

#[derive(Debug, Clone)]
pub struct HubSession {
    pub peer_identity: Option<[u8; RRC_IDENTITY_HASH_LEN]>,
    pub nickname: Option<String>,
    pub welcomed: bool,
    pub rooms: HashSet<String>,
    pub peer_caps: RrcWelcomeCapabilities,
    pub awaiting_pong: Option<Instant>,
    tokens: f64,
    last_refill: Instant,
}

impl HubSession {
    fn new(rate_limit: u32, now: Instant) -> Self {
        Self {
            peer_identity: None,
            nickname: None,
            welcomed: false,
            rooms: HashSet::new(),
            peer_caps: RrcWelcomeCapabilities::default(),
            awaiting_pong: None,
            tokens: f64::from(rate_limit.max(1)),
            last_refill: now,
        }
    }

    fn refill_and_take(&mut self, rate_limit: u32, now: Instant, cost: f64) -> bool {
        let per_min = f64::from(rate_limit.max(1));
        let elapsed = now
            .saturating_duration_since(self.last_refill)
            .as_secs_f64();
        self.tokens = (self.tokens + elapsed * (per_min / 60.0)).min(per_min);
        self.last_refill = now;
        if self.tokens < cost {
            return false;
        }
        self.tokens -= cost;
        true
    }
}

#[derive(Debug, Clone)]
#[allow(clippy::struct_excessive_bools)]
pub struct HubRoomState {
    pub founder: Option<[u8; RRC_IDENTITY_HASH_LEN]>,
    pub registered: bool,
    pub topic: Option<String>,
    pub moderated: bool,
    pub invite_only: bool,
    pub topic_ops_only: bool,
    pub no_outside_msgs: bool,
    pub private: bool,
    pub key: Option<String>,
    pub ops: HashSet<[u8; RRC_IDENTITY_HASH_LEN]>,
    pub voiced: HashSet<[u8; RRC_IDENTITY_HASH_LEN]>,
    pub bans: HashSet<[u8; RRC_IDENTITY_HASH_LEN]>,
    pub invited: HashMap<[u8; RRC_IDENTITY_HASH_LEN], f64>,
    pub last_used_ts: Option<f64>,
    pub members: HashSet<[u8; RRC_IDENTITY_HASH_LEN]>,
}

impl HubRoomState {
    fn fresh(founder: Option<[u8; RRC_IDENTITY_HASH_LEN]>) -> Self {
        // Founder authority is represented by `founder` separately from explicit
        // operators so persisted operator lists cannot exceed MAX_RRC_HUB_HASH_LIST.
        Self {
            founder,
            registered: false,
            topic: None,
            moderated: false,
            invite_only: false,
            topic_ops_only: false,
            no_outside_msgs: false,
            private: false,
            key: None,
            ops: HashSet::new(),
            voiced: HashSet::new(),
            bans: HashSet::new(),
            invited: HashMap::new(),
            last_used_ts: None,
            members: HashSet::new(),
        }
    }

    fn from_registry(cfg: &RrcHubRoomConfig) -> Self {
        let mut out = Self::fresh(cfg.founder.as_deref().and_then(parse_hash16_opt));
        out.registered = true;
        out.topic = cfg.topic.clone();
        out.moderated = cfg.moderated;
        out.invite_only = cfg.invite_only;
        out.topic_ops_only = cfg.topic_ops_only;
        out.no_outside_msgs = cfg.no_outside_msgs;
        out.private = cfg.private;
        out.key = cfg.key.clone();
        out.ops = hash_vec_to_set(&cfg.operators);
        out.voiced = hash_vec_to_set(&cfg.voiced);
        out.bans = hash_vec_to_set(&cfg.bans);
        out.invited = cfg
            .invited
            .iter()
            .filter_map(|(hash, expiry)| Some((parse_hash16_opt(hash)?, *expiry)))
            .collect();
        out.last_used_ts = cfg.last_used_ts;
        out
    }

    pub fn to_registry(&self) -> RrcHubRoomConfig {
        let mut invited = BTreeMap::new();
        for (hash, expiry) in &self.invited {
            invited.insert(hex::encode(hash), *expiry);
        }
        RrcHubRoomConfig {
            founder: self.founder.map(hex::encode),
            topic: self.topic.clone(),
            moderated: self.moderated,
            invite_only: self.invite_only,
            topic_ops_only: self.topic_ops_only,
            no_outside_msgs: self.no_outside_msgs,
            private: self.private,
            key: self.key.clone(),
            operators: sorted_hex(&self.ops),
            voiced: sorted_hex(&self.voiced),
            bans: sorted_hex(&self.bans),
            invited,
            last_used_ts: self.last_used_ts,
        }
    }

    pub fn mode_string(&self) -> String {
        let mut flags = String::new();
        if self.invite_only {
            flags.push('i');
        }
        if self.key.is_some() {
            flags.push('k');
        }
        if self.moderated {
            flags.push('m');
        }
        if self.no_outside_msgs {
            flags.push('n');
        }
        if self.private {
            flags.push('p');
        }
        if self.registered {
            flags.push('r');
        }
        if self.topic_ops_only {
            flags.push('t');
        }
        if flags.is_empty() {
            "(none)".into()
        } else {
            format!("+{flags}")
        }
    }
}

fn sorted_hex(set: &HashSet<[u8; 16]>) -> Vec<String> {
    let mut out: Vec<String> = set.iter().map(hex::encode).collect();
    out.sort_unstable();
    out
}

fn hash_vec_to_set(values: &[String]) -> HashSet<[u8; 16]> {
    values.iter().filter_map(|v| parse_hash16_opt(v)).collect()
}

fn parse_hash16_opt(value: &str) -> Option<[u8; 16]> {
    let bytes = hex::decode(value).ok()?;
    <[u8; 16]>::try_from(bytes.as_slice()).ok()
}

#[derive(Debug, Clone)]
struct ResourceExpectation {
    id: Vec<u8>,
    kind: String,
    size: usize,
    sha256: Option<[u8; 32]>,
    encoding: String,
    room: Option<String>,
    expires_at: Instant,
}

pub struct RrcHubCore {
    pub config: RrcHubConfig,
    pub hub_identity_hash: [u8; RRC_IDENTITY_HASH_LEN],
    pub started_monotonic: Instant,
    pub started_wall_unix: f64,
    trusted: HashSet<[u8; 16]>,
    banned: HashSet<[u8; 16]>,
    pub registry: RrcHubRoomRegistry,
    pub sessions: HashMap<[u8; 16], HubSession>,
    index_by_hash: HashMap<[u8; 16], [u8; 16]>,
    index_by_nick: HashMap<String, HashSet<[u8; 16]>>,
    pub rooms: BTreeMap<String, HubRoomState>,
    resource_expectations: HashMap<[u8; 16], Vec<ResourceExpectation>>,
    pub stats: RrcHubStats,
    pub moderation: RrcHubModerationState,
    persist_dirty: bool,
}

impl RrcHubCore {
    pub fn new(
        config: RrcHubConfig,
        registry: RrcHubRoomRegistry,
        hub_identity_hash: [u8; 16],
        started_monotonic: Instant,
        started_wall_unix: f64,
    ) -> Self {
        let trusted = config.trusted_set();
        let banned = config.banned_set();
        Self {
            config,
            hub_identity_hash,
            started_monotonic,
            started_wall_unix,
            trusted,
            banned,
            registry,
            sessions: HashMap::new(),
            index_by_hash: HashMap::new(),
            index_by_nick: HashMap::new(),
            rooms: BTreeMap::new(),
            resource_expectations: HashMap::new(),
            stats: RrcHubStats::default(),
            moderation: RrcHubModerationState::default(),
            persist_dirty: false,
        }
    }

    pub fn now_unix() -> f64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.0)
    }

    pub fn set_config(&mut self, config: RrcHubConfig) {
        self.trusted = config.trusted_set();
        self.banned = config.banned_set();
        self.config = config;
        self.sync_moderation_records(now_ms());
    }

    pub fn reconcile_moderation_records_now(&mut self) {
        self.sync_moderation_records(now_ms());
    }

    /// Reconcile timed/permanent ban metadata with the current membership lists.
    ///
    /// Wire commands and legacy settings edits only touch the legacy hash lists.
    /// Keeping this association current prevents an old expiry deadline from
    /// removing a later permanent replacement of the same identity/room ban.
    pub fn sync_moderation_records(&mut self, now_ms: u64) -> bool {
        let old = self.moderation.bans.clone();
        let config_banned: HashSet<String> =
            self.config.banned_identities.iter().cloned().collect();
        let mut records = std::mem::take(&mut self.moderation.bans);
        records.retain(|record| match record.room.as_deref() {
            Some(room) => self
                .registry
                .get(room)
                .is_some_and(|cfg| cfg.bans.contains(&record.identity_hash)),
            None => config_banned.contains(&record.identity_hash),
        });
        let mut keys: HashSet<(Option<String>, String)> = records
            .iter()
            .map(|record| (record.room.clone(), record.identity_hash.clone()))
            .collect();
        for hash in &self.config.banned_identities {
            let key = (None, hash.clone());
            if keys.insert(key) {
                records.push(RrcHubBanRecord {
                    identity_hash: hash.clone(),
                    room: None,
                    reason: None,
                    created_at_ms: now_ms.max(1),
                    expires_at_ms: None,
                    created_by: Some("legacy".into()),
                });
            }
        }
        for (room, cfg) in &self.registry {
            for hash in &cfg.bans {
                let key = (Some(room.clone()), hash.clone());
                if keys.insert(key) {
                    records.push(RrcHubBanRecord {
                        identity_hash: hash.clone(),
                        room: Some(room.clone()),
                        reason: None,
                        created_at_ms: now_ms.max(1),
                        expires_at_ms: None,
                        created_by: Some("legacy".into()),
                    });
                }
            }
        }
        records.sort_by(|a, b| {
            a.room
                .cmp(&b.room)
                .then_with(|| a.identity_hash.cmp(&b.identity_hash))
        });
        let changed = records != old;
        self.moderation.bans = records;
        if changed {
            self.persist_dirty = true;
        }
        changed
    }

    pub fn is_server_op(&self, peer: [u8; 16]) -> bool {
        self.trusted.contains(&peer)
    }

    pub fn is_banned(&self, peer: [u8; 16]) -> bool {
        self.banned.contains(&peer)
    }

    pub fn add_ban(&mut self, peer: [u8; 16]) {
        self.banned.insert(peer);
        self.config.banned_identities = sorted_hex(&self.banned);
        self.persist_dirty = true;
    }

    pub fn remove_ban(&mut self, peer: [u8; 16]) -> bool {
        let removed = self.banned.remove(&peer);
        if removed {
            self.config.banned_identities = sorted_hex(&self.banned);
            self.persist_dirty = true;
        }
        removed
    }

    pub fn banned_hex(&self) -> Vec<String> {
        sorted_hex(&self.banned)
    }

    pub fn take_persist_dirty(&mut self) -> bool {
        std::mem::take(&mut self.persist_dirty)
    }

    pub fn mark_persist_dirty(&mut self) {
        self.persist_dirty = true;
    }

    pub fn has_persist_dirty(&self) -> bool {
        self.persist_dirty
    }

    pub fn persisted_snapshot(&self) -> RrcHubPersisted {
        RrcHubPersisted {
            version: super::rrc_hub_state::RRC_HUB_STATE_VERSION,
            config: self.config.clone(),
            rooms: self.registry.clone(),
            moderation: self.moderation.clone(),
        }
    }

    pub fn set_moderation_state(&mut self, moderation: RrcHubModerationState) {
        self.moderation = moderation;
    }

    /// Snapshot connected people for the local Hub tab, optionally filtered by nickname or hash.
    pub fn people_snapshot(&self, query: &str) -> Vec<RrcHubPerson> {
        let needle = query.trim().to_lowercase();
        let mut by_hash: HashMap<[u8; 16], PersonAggregate> = HashMap::new();
        for session in self.sessions.values().take(MAX_RRC_HUB_PEOPLE_SESSIONS) {
            let Some(peer) = session.peer_identity else {
                continue;
            };
            let entry = by_hash.entry(peer).or_insert_with(|| PersonAggregate {
                nicknames: HashSet::new(),
                rooms: HashSet::new(),
                session_count: 0,
            });
            entry.session_count = entry.session_count.saturating_add(1);
            if entry.nicknames.len() < MAX_RRC_HUB_PEOPLE_NICKNAMES
                && let Some(nick) = session
                    .nickname
                    .as_deref()
                    .map(str::trim)
                    .filter(|nick| !nick.is_empty())
            {
                entry.nicknames.insert(nick.to_string());
            }
            for room in &session.rooms {
                if entry.rooms.len() >= MAX_RRC_HUB_PEOPLE_ROOMS {
                    break;
                }
                entry.rooms.insert(room.clone());
            }
        }
        let mut people = Vec::new();
        for (hash, aggregate) in by_hash {
            let hash_hex = hex::encode(hash);
            let nicknames_lower: Vec<String> = aggregate
                .nicknames
                .iter()
                .map(|nickname| nickname.to_lowercase())
                .collect();
            if !needle.is_empty()
                && !hash_hex.contains(&needle)
                && !nicknames_lower.iter().any(|nick| nick.contains(&needle))
            {
                continue;
            }
            let mut nicknames: Vec<String> = aggregate.nicknames.into_iter().collect();
            nicknames.sort_by_key(|nickname| nickname.to_lowercase());
            let mut room_names: Vec<String> = aggregate.rooms.into_iter().collect();
            room_names.sort();
            let roles = room_names
                .iter()
                .filter_map(|room| {
                    let state = self.room_state_snapshot(room)?;
                    Some(RrcHubPersonRoomRole {
                        room: room.clone(),
                        founder: state.founder == Some(hash),
                        operator: state.founder == Some(hash) || state.ops.contains(&hash),
                        voiced: state.voiced.contains(&hash),
                        member: true,
                    })
                })
                .collect();
            people.push(RrcHubPerson {
                identity_hash: hash_hex,
                nickname: nicknames.first().cloned(),
                nicknames,
                rooms: room_names,
                server_operator: self.trusted.contains(&hash),
                session_count: aggregate.session_count,
                roles,
            });
        }
        people.sort_by(|a, b| {
            a.nickname
                .as_deref()
                .unwrap_or(&a.identity_hash)
                .to_lowercase()
                .cmp(
                    &b.nickname
                        .as_deref()
                        .unwrap_or(&b.identity_hash)
                        .to_lowercase(),
                )
                .then_with(|| a.identity_hash.cmp(&b.identity_hash))
        });
        people.truncate(200);
        people
    }

    /// Remove and persist bans whose expiry has passed. Returns true when state changed.
    pub fn tick_expired_bans(&mut self, now_ms: u64) -> bool {
        let mut changed = false;
        let mut remaining = Vec::with_capacity(self.moderation.bans.len());
        for record in std::mem::take(&mut self.moderation.bans) {
            if record.expires_at_ms.is_some_and(|expiry| expiry <= now_ms) {
                changed = true;
                if let Some(room) = record.room.as_deref() {
                    if let Some(cfg) = self.registry.get_mut(room) {
                        cfg.bans.retain(|item| item != &record.identity_hash);
                    }
                    if let Some(state) = self.rooms.get_mut(room)
                        && let Ok(bytes) = hex::decode(&record.identity_hash)
                        && let Ok(hash) = <[u8; 16]>::try_from(bytes.as_slice())
                    {
                        state.bans.remove(&hash);
                    }
                } else {
                    self.config
                        .banned_identities
                        .retain(|item| item != &record.identity_hash);
                    if let Ok(bytes) = hex::decode(&record.identity_hash)
                        && let Ok(hash) = <[u8; 16]>::try_from(bytes.as_slice())
                    {
                        self.banned.remove(&hash);
                    }
                }
            } else {
                remaining.push(record);
            }
        }
        self.moderation.bans = remaining;
        if changed {
            self.sync_banned_from_config();
            self.persist_dirty = true;
        }
        changed
    }

    fn sync_banned_from_config(&mut self) {
        self.banned = self.config.banned_set();
    }

    pub fn apply_reloaded_store(&mut self, persisted: RrcHubPersisted) {
        self.set_config(persisted.config);
        self.registry = persisted.rooms;
        self.moderation = persisted.moderation;
        self.sync_moderation_records(now_ms());
        let names: Vec<String> = self
            .rooms
            .keys()
            .cloned()
            .chain(self.registry.keys().cloned())
            .collect();
        let mut seen = HashSet::new();
        for name in names {
            if !seen.insert(name.clone()) {
                continue;
            }
            if let Some(cfg) = self.registry.get(&name).cloned() {
                let members = self
                    .rooms
                    .remove(&name)
                    .map(|state| state.members)
                    .unwrap_or_default();
                let banned = hash_vec_to_set(&cfg.bans);
                let mut state = HubRoomState::from_registry(&cfg);
                for link_id in members {
                    let banned_peer = self
                        .sessions
                        .get(&link_id)
                        .and_then(|session| session.peer_identity)
                        .is_some_and(|peer| banned.contains(&peer));
                    if banned_peer {
                        if let Some(session) = self.sessions.get_mut(&link_id) {
                            session.rooms.remove(&name);
                        }
                    } else {
                        state.members.insert(link_id);
                    }
                }
                self.rooms.insert(name, state);
            } else if let Some(state) = self.rooms.get_mut(&name) {
                state.registered = false;
                if state.members.is_empty() {
                    self.rooms.remove(&name);
                }
            }
        }
    }

    pub fn upsert_registered_room(
        &mut self,
        raw_name: &str,
        mut cfg: RrcHubRoomConfig,
    ) -> Result<(), String> {
        let name = normalize_room_name(raw_name)?;
        if name.len() > self.config.max_room_name_bytes as usize {
            return Err("room_name_too_long".into());
        }
        cfg.validate_and_normalize()?;
        if !self.registry.contains_key(&name)
            && self.registry.len() >= super::rrc_hub_state::MAX_RRC_HUB_ROOMS
        {
            return Err("too_many_rooms".into());
        }
        self.registry.insert(name.clone(), cfg.clone());
        let existing_members = self
            .rooms
            .get(&name)
            .map(|state| state.members.clone())
            .unwrap_or_default();
        let banned = hash_vec_to_set(&cfg.bans);
        let mut state = HubRoomState::from_registry(&cfg);
        let mut removed = Vec::new();
        for link_id in existing_members {
            let banned_peer = self
                .sessions
                .get(&link_id)
                .and_then(|session| session.peer_identity)
                .is_some_and(|peer| banned.contains(&peer));
            if banned_peer {
                removed.push(link_id);
            } else {
                state.members.insert(link_id);
            }
        }
        for link_id in removed {
            if let Some(session) = self.sessions.get_mut(&link_id) {
                session.rooms.remove(&name);
            }
        }
        self.rooms.insert(name, state);
        self.persist_dirty = true;
        self.sync_moderation_records(now_ms());
        Ok(())
    }

    pub fn delete_registered_room(&mut self, raw_name: &str) -> Result<(), String> {
        let name = normalize_room_name(raw_name)?;
        if self.registry.remove(&name).is_none() {
            return Err("room_not_found".into());
        }
        if let Some(state) = self.rooms.get_mut(&name) {
            state.registered = false;
            if state.members.is_empty() {
                self.rooms.remove(&name);
            }
        }
        self.persist_dirty = true;
        self.sync_moderation_records(now_ms());
        Ok(())
    }

    /// Persist current room state into the registry when the room is registered.
    pub fn persist_room_state(&mut self, room: &str) {
        if let Some(state) = self.rooms.get(room)
            && state.registered
        {
            let cfg = state.to_registry();
            self.registry.insert(room.to_string(), cfg);
            self.persist_dirty = true;
        }
    }

    fn touch_room(&mut self, room: &str) {
        let ts = Self::now_unix();
        if let Some(state) = self.rooms.get_mut(room) {
            state.last_used_ts = Some(ts);
            if state.registered {
                if let Some(reg) = self.registry.get_mut(room) {
                    reg.last_used_ts = Some(ts);
                }
                self.persist_dirty = true;
            }
        }
    }

    fn ensure_room(&mut self, room: &str) -> &mut HubRoomState {
        if !self.rooms.contains_key(room) {
            let state = if let Some(cfg) = self.registry.get(room) {
                HubRoomState::from_registry(cfg)
            } else {
                HubRoomState::fresh(None)
            };
            self.rooms.insert(room.to_string(), state);
        }
        self.rooms.get_mut(room).expect("room just ensured")
    }

    pub fn room_exists(&self, room: &str) -> bool {
        self.rooms.contains_key(room) || self.registry.contains_key(room)
    }

    pub fn room_state_snapshot(&self, room: &str) -> Option<HubRoomState> {
        self.rooms
            .get(room)
            .cloned()
            .or_else(|| self.registry.get(room).map(HubRoomState::from_registry))
    }

    pub fn room_topic(&self, room: &str) -> Option<String> {
        match self.rooms.get(room) {
            Some(state) => state.topic.clone(),
            None => self.registry.get(room).and_then(|cfg| cfg.topic.clone()),
        }
    }

    pub fn room_bans(&self, room: &str) -> Vec<[u8; 16]> {
        let mut bans: Vec<[u8; 16]> = match self.rooms.get(room) {
            Some(state) => state.bans.iter().copied().collect(),
            None => self
                .registry
                .get(room)
                .map(|cfg| hash_vec_to_set(&cfg.bans).into_iter().collect())
                .unwrap_or_default(),
        };
        bans.sort_unstable();
        bans
    }

    pub fn room_read_allowed(&self, room: &str, link_id: [u8; 16], peer: [u8; 16]) -> bool {
        let Some(snapshot) = self.room_state_snapshot(room) else {
            return true;
        };
        if !snapshot.private {
            return true;
        }
        if self
            .sessions
            .get(&link_id)
            .is_some_and(|session| session.rooms.contains(room))
        {
            return true;
        }
        self.trusted.contains(&peer)
            || snapshot.founder == Some(peer)
            || snapshot.ops.contains(&peer)
    }

    pub fn can_add_ban(&self, peer: [u8; 16]) -> bool {
        self.banned.contains(&peer)
            || self.banned.len() < super::rrc_hub_state::MAX_RRC_HUB_HASH_LIST
    }

    /// Remove one link from a room, update persistent timestamps, notify remaining
    /// members with the departing identity, and optionally send the target a
    /// moderation outcome (kick/ban) that clears its room membership.
    pub fn remove_link_from_room(
        &mut self,
        room: &str,
        link_id: [u8; 16],
        moderation_error: Option<&str>,
        actions: &mut Vec<HubAction>,
    ) {
        let Some(session) = self.sessions.get_mut(&link_id) else {
            return;
        };
        let removed = session.rooms.remove(room);
        let peer = session.peer_identity;
        let nick = session.nickname.clone();
        if removed {
            let mut remaining: Vec<[u8; 16]> = Vec::new();
            let mut was_registered = false;
            let mut became_empty = false;
            if let Some(state) = self.rooms.get_mut(room) {
                was_registered = state.registered;
                state.members.remove(&link_id);
                remaining = state.members.iter().copied().collect();
                remaining.sort_unstable();
                became_empty = state.members.is_empty();
            }
            if became_empty {
                self.touch_room(room);
                if was_registered {
                    self.persist_room_state(room);
                }
            }
            self.remove_ephemeral_room_if_empty(room);
            let peer_still_in_room = peer.is_some_and(|peer| {
                remaining.iter().any(|other_link| {
                    self.sessions.get(other_link).and_then(|s| s.peer_identity) == Some(peer)
                })
            });
            if !remaining.is_empty() && !peer_still_in_room {
                let body = peer.map(|peer| joined_members_body(&[peer]));
                for other_link in remaining {
                    let env = make_server_envelope(
                        msg_type::PARTED,
                        self.hub_identity_hash,
                        Some(room),
                        body.clone(),
                        nick.as_deref(),
                        None,
                    );
                    self.queue_server_envelope(actions, other_link, &env);
                }
            }
        }
        if let Some(error) = moderation_error {
            self.emit_error(actions, link_id, Some(room), error);
        }
    }

    fn prune_empty_ephemeral_rooms(&mut self) -> bool {
        let before = self.rooms.len();
        self.rooms
            .retain(|_, state| !state.members.is_empty() || state.registered);
        let removed = self.rooms.len() != before;
        if removed {
            tracing::debug!("RRC hub pruned empty ephemeral rooms");
        }
        removed
    }

    pub fn remove_ephemeral_room_if_empty(&mut self, room: &str) {
        if self
            .rooms
            .get(room)
            .is_some_and(|state| state.members.is_empty() && !state.registered)
        {
            self.rooms.remove(room);
        }
    }

    fn room_message_denial(
        &self,
        link_id: [u8; 16],
        peer: [u8; 16],
        room: &str,
    ) -> Option<&'static str> {
        let member = self
            .sessions
            .get(&link_id)
            .is_some_and(|session| session.rooms.contains(room));
        let state = self.rooms.get(room);
        let cfg = self.registry.get(room);
        if !member {
            let exists = cfg.is_some() || state.is_some_and(|s| !s.members.is_empty());
            if !exists {
                return Some("no such room");
            }
            let no_outside_msgs = state.map_or_else(
                || cfg.is_some_and(|config| config.no_outside_msgs),
                |s| s.no_outside_msgs,
            );
            if no_outside_msgs {
                return Some("no outside messages (+n)");
            }
        }
        let trusted = self.trusted.contains(&peer);
        let (is_banned, is_moderated, is_voiced) = match (state, cfg) {
            (Some(s), _) => (
                s.bans.contains(&peer),
                s.moderated,
                s.founder == Some(peer)
                    || s.ops.contains(&peer)
                    || trusted
                    || s.voiced.contains(&peer),
            ),
            (None, Some(config)) => {
                let is_banned = config
                    .bans
                    .iter()
                    .any(|hash| parse_hash16_opt(hash) == Some(peer));
                let is_op = config.founder.as_deref().and_then(parse_hash16_opt) == Some(peer)
                    || config
                        .operators
                        .iter()
                        .any(|hash| parse_hash16_opt(hash) == Some(peer));
                let is_voiced = config
                    .voiced
                    .iter()
                    .any(|hash| parse_hash16_opt(hash) == Some(peer));
                (is_banned, config.moderated, is_op || trusted || is_voiced)
            }
            (None, None) => (false, false, trusted),
        };
        if is_banned {
            return Some("banned from room");
        }
        if is_moderated && !is_voiced {
            return Some("room is moderated (+m)");
        }
        None
    }

    pub fn normalize_room(&self, raw: &str) -> Result<String, String> {
        let name = normalize_room_name(raw)?;
        let bytes = name.len();
        if bytes > self.config.max_room_name_bytes as usize {
            return Err(format!(
                "room name too long: {bytes} bytes > {} bytes",
                self.config.max_room_name_bytes
            ));
        }
        Ok(name)
    }

    fn normalize_nick(&self, value: Option<&str>) -> Option<String> {
        let s = value?.trim();
        if s.is_empty() || s.contains(['\n', '\r', '\0']) {
            return None;
        }
        if s.len() > self.config.max_nick_bytes as usize {
            return None;
        }
        Some(s.to_string())
    }

    fn update_nick_index(
        &mut self,
        link_id: [u8; 16],
        old_nick: Option<&str>,
        new_nick: Option<&str>,
    ) {
        if let Some(old) = old_nick
            .map(|n| n.trim().to_lowercase())
            .filter(|n| !n.is_empty())
            && let Some(set) = self.index_by_nick.get_mut(&old)
        {
            set.remove(&link_id);
            if set.is_empty() {
                self.index_by_nick.remove(&old);
            }
        }
        if let Some(new) = new_nick
            .map(|n| n.trim().to_lowercase())
            .filter(|n| !n.is_empty())
        {
            self.index_by_nick.entry(new).or_default().insert(link_id);
        }
    }

    fn update_session_nick(&mut self, link_id: [u8; 16], raw: Option<&str>, strip_invalid: bool) {
        let old = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
        let normalized = self.normalize_nick(raw);
        if let Some(session) = self.sessions.get_mut(&link_id) {
            match normalized {
                Some(n) => {
                    if old.as_deref() != Some(n.as_str()) {
                        session.nickname = Some(n);
                    }
                }
                None if strip_invalid => {
                    session.nickname = None;
                }
                None => {}
            }
        }
        let new = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
        if old != new {
            self.update_nick_index(link_id, old.as_deref(), new.as_deref());
        }
    }

    pub fn emit_error(
        &mut self,
        actions: &mut Vec<HubAction>,
        link_id: [u8; 16],
        room: Option<&str>,
        text: &str,
    ) {
        self.stats.errors_sent = self.stats.errors_sent.saturating_add(1);
        let env = make_server_envelope(
            msg_type::ERROR,
            self.hub_identity_hash,
            room,
            Some(text_body(text)),
            None,
            None,
        );
        self.queue_server_envelope(actions, link_id, &env);
    }

    fn queue_server_envelope(
        &mut self,
        actions: &mut Vec<HubAction>,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
    ) {
        let Ok(payload) = env.encode() else {
            tracing::warn!(link = %hex::encode(link_id), "RRC hub envelope encode failed");
            return;
        };
        self.stats.bytes_out = self.stats.bytes_out.saturating_add(payload.len() as u64);
        actions.push(HubAction::SendPacket { link_id, payload });
    }

    pub fn emit_notice(
        &mut self,
        actions: &mut Vec<HubAction>,
        link_id: [u8; 16],
        room: Option<&str>,
        text: &str,
    ) {
        let env = make_server_envelope(
            msg_type::NOTICE,
            self.hub_identity_hash,
            room,
            Some(text_body(text)),
            None,
            None,
        );
        self.queue_server_envelope(actions, link_id, &env);
    }

    /// Send a possibly large hub notice: resource when the peer advertised
    /// `CAP_RESOURCE_ENVELOPE` and config allows it, else MTU-safe NOTICE chunks.
    pub fn emit_notice_smart(
        &mut self,
        actions: &mut Vec<HubAction>,
        link_id: [u8; 16],
        room: Option<&str>,
        text: &str,
        kind: &'static str,
    ) {
        if text.is_empty() {
            return;
        }
        let resource_capable = self
            .sessions
            .get(&link_id)
            .is_some_and(|session| session.peer_caps.resource_envelope);
        let bytes = text.as_bytes();
        if self.config.enable_resource_transfer
            && resource_capable
            && bytes.len() > SMART_TEXT_THRESHOLD_BYTES
            && bytes.len() <= self.config.max_resource_bytes
        {
            {
                self.stats.resources_sent = self.stats.resources_sent.saturating_add(1);
                self.stats.resource_bytes_sent = self
                    .stats
                    .resource_bytes_sent
                    .saturating_add(bytes.len() as u64);
                actions.push(HubAction::SendResource {
                    link_id,
                    kind,
                    room: room.map(str::to_string),
                    payload: bytes.to_vec(),
                    encoding: "utf-8".into(),
                });
                return;
            }
        }
        for chunk in chunk_notice_text(text, NOTICE_CHUNK_MAX_BYTES) {
            self.emit_notice(actions, link_id, room, &chunk);
        }
    }

    pub fn on_link_established(&mut self, link_id: [u8; 16], now: Instant) -> Vec<HubAction> {
        if self.sessions.len() >= MAX_RRC_HUB_LIVE_SESSIONS {
            tracing::warn!(
                link = %hex::encode(link_id),
                cap = MAX_RRC_HUB_LIVE_SESSIONS,
                "RRC hub refusing link: session cap reached"
            );
            return vec![HubAction::CloseLink { link_id }];
        }
        let rate = self.config.rate_limit_msgs_per_minute;
        self.sessions.insert(link_id, HubSession::new(rate, now));
        Vec::new()
    }

    pub fn on_link_identified(&mut self, link_id: [u8; 16], identity: [u8; 16]) -> Vec<HubAction> {
        let mut actions = Vec::new();
        let Some(session) = self.sessions.get_mut(&link_id) else {
            return actions;
        };
        session.peer_identity = Some(identity);
        if self.banned.contains(&identity) {
            tracing::warn!(
                peer = %hex::encode(identity),
                link = %hex::encode(link_id),
                "RRC hub disconnecting banned identity"
            );
            self.emit_error(&mut actions, link_id, None, "banned");
            actions.push(HubAction::CloseLink { link_id });
            return actions;
        }
        let identified = self
            .sessions
            .values()
            .filter(|session| session.peer_identity == Some(identity))
            .count();
        if identified > MAX_RRC_HUB_SESSIONS_PER_IDENTITY {
            tracing::warn!(
                peer = %hex::encode(identity),
                link = %hex::encode(link_id),
                cap = MAX_RRC_HUB_SESSIONS_PER_IDENTITY,
                "RRC hub refusing link: identity session cap reached"
            );
            self.emit_error(&mut actions, link_id, None, "too many sessions");
            actions.push(HubAction::CloseLink { link_id });
            return actions;
        }
        self.index_by_hash.insert(identity, link_id);
        actions
    }

    pub fn on_link_closed(&mut self, link_id: [u8; 16]) -> Vec<HubAction> {
        let mut actions = Vec::new();
        let Some(session) = self.sessions.remove(&link_id) else {
            return actions;
        };
        self.resource_expectations.remove(&link_id);
        let Some(peer) = session.peer_identity else {
            if let Some(nick) = session.nickname.as_deref() {
                self.update_nick_index(link_id, Some(nick), None);
            }
            return actions;
        };
        if self.index_by_hash.get(&peer) == Some(&link_id) {
            self.index_by_hash.remove(&peer);
        }
        self.update_nick_index(link_id, session.nickname.as_deref(), None);

        let mut rooms: Vec<String> = session.rooms.iter().cloned().collect();
        rooms.sort_unstable();
        for room in rooms {
            let mut remaining: Vec<[u8; 16]> = self
                .rooms
                .get(&room)
                .map(|state| {
                    state
                        .members
                        .iter()
                        .copied()
                        .filter(|id| *id != link_id)
                        .collect()
                })
                .unwrap_or_default();
            remaining.sort_unstable();
            let mut was_registered = false;
            let mut became_empty = false;
            if let Some(state) = self.rooms.get_mut(&room) {
                was_registered = state.registered;
                state.members.remove(&link_id);
                became_empty = state.members.is_empty();
            }
            if became_empty {
                self.touch_room(&room);
                if was_registered {
                    self.persist_room_state(&room);
                }
            }
            self.remove_ephemeral_room_if_empty(&room);
            let peer_still_in_room = remaining.iter().any(|other_link| {
                self.sessions.get(other_link).and_then(|s| s.peer_identity) == Some(peer)
            });
            if !remaining.is_empty() && !peer_still_in_room {
                let body = Some(joined_members_body(&[peer]));
                for other_link in remaining {
                    let env = make_server_envelope(
                        msg_type::PARTED,
                        self.hub_identity_hash,
                        Some(&room),
                        body.clone(),
                        session.nickname.as_deref(),
                        None,
                    );
                    self.queue_server_envelope(&mut actions, other_link, &env);
                }
            }
        }
        actions
    }

    pub fn on_packet(&mut self, link_id: [u8; 16], data: &[u8], now: Instant) -> Vec<HubAction> {
        let mut actions = Vec::new();
        let Some(session) = self.sessions.get(&link_id) else {
            return actions;
        };
        if session.peer_identity.is_none() {
            return actions;
        }
        self.stats.pkts_in = self.stats.pkts_in.saturating_add(1);
        self.stats.bytes_in = self.stats.bytes_in.saturating_add(data.len() as u64);
        let rate_limit = self.config.rate_limit_msgs_per_minute;
        let allowed = self
            .sessions
            .get_mut(&link_id)
            .is_some_and(|s| s.refill_and_take(rate_limit, now, 1.0));
        if !allowed {
            self.stats.rate_limited = self.stats.rate_limited.saturating_add(1);
            self.emit_error(&mut actions, link_id, None, "rate limited");
            return actions;
        }
        let env = match RrcWireEnvelope::decode(data) {
            Ok(env) => env,
            Err(error) => {
                self.stats.pkts_bad = self.stats.pkts_bad.saturating_add(1);
                tracing::debug!(
                    link = %hex::encode(link_id),
                    error = %error,
                    "RRC hub rejected malformed packet"
                );
                self.emit_error(
                    &mut actions,
                    link_id,
                    None,
                    &format!("bad message: {error}"),
                );
                return actions;
            }
        };
        let Some(msg_type) = env.msg_type() else {
            self.stats.pkts_bad = self.stats.pkts_bad.saturating_add(1);
            self.emit_error(&mut actions, link_id, None, "bad message: invalid msg_type");
            return actions;
        };
        if msg_type == msg_type::PONG {
            self.stats.pongs_in = self.stats.pongs_in.saturating_add(1);
            if let Some(session) = self.sessions.get_mut(&link_id) {
                session.awaiting_pong = None;
            }
            return actions;
        }
        if msg_type == msg_type::RESOURCE_ENVELOPE {
            self.handle_resource_envelope(link_id, &env, now, &mut actions);
            return actions;
        }
        let welcomed = self
            .sessions
            .get(&link_id)
            .is_some_and(|session| session.welcomed);
        if !welcomed {
            self.handle_pre_welcome(link_id, &env, &mut actions);
            return actions;
        }
        match msg_type {
            msg_type::HELLO => self.handle_re_hello(link_id, &env, &mut actions),
            msg_type::JOIN => self.handle_join(link_id, &env, &mut actions),
            msg_type::PART => self.handle_part(link_id, &env, &mut actions),
            msg_type::MSG | msg_type::NOTICE | msg_type::ACTION => {
                self.handle_message(link_id, &env, &mut actions);
            }
            msg_type::PING => self.handle_ping(link_id, &env, &mut actions),
            _ => {}
        }
        actions
    }

    fn handle_pre_welcome(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        actions: &mut Vec<HubAction>,
    ) {
        if env.msg_type() != Some(msg_type::HELLO) {
            self.emit_error(actions, link_id, None, "send HELLO first");
            return;
        }
        let old_nick = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
        let mut new_nick = self.normalize_nick(env.nickname());
        if new_nick.is_none()
            && let Some(body) = env.body()
            && let Value::Map(entries) = body
        {
            let legacy = entries.iter().find_map(|(k, v)| {
                if matches!(k, Value::Integer(i) if u64::try_from(*i).ok() == Some(64)) {
                    match v {
                        Value::Text(t) => Some(t.as_str()),
                        _ => None,
                    }
                } else {
                    None
                }
            });
            new_nick = self.normalize_nick(legacy);
        }
        let caps = parse_welcome_capabilities(env.body());
        if let Some(session) = self.sessions.get_mut(&link_id) {
            if let Some(nick) = new_nick {
                session.nickname = Some(nick);
            }
            session.peer_caps = caps;
        }
        let current_nick = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
        if old_nick != current_nick {
            self.update_nick_index(link_id, old_nick.as_deref(), current_nick.as_deref());
        }
        self.send_welcome(link_id, actions);
    }

    fn handle_re_hello(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        actions: &mut Vec<HubAction>,
    ) {
        let old_nick = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
        let mut old_rooms: Vec<String> = self
            .sessions
            .get(&link_id)
            .map(|s| s.rooms.iter().cloned().collect())
            .unwrap_or_default();
        old_rooms.sort_unstable();
        for room in old_rooms {
            self.remove_link_from_room(&room, link_id, None, actions);
        }
        self.update_nick_index(link_id, old_nick.as_deref(), None);
        if let Some(session) = self.sessions.get_mut(&link_id) {
            session.welcomed = false;
            session.rooms.clear();
            session.nickname = None;
            session.peer_caps = RrcWelcomeCapabilities::default();
        }
        self.handle_pre_welcome(link_id, env, actions);
        let new_nick = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
        if old_nick != new_nick {
            tracing::debug!(
                link = %hex::encode(link_id),
                "RRC hub session re-HELLO"
            );
        }
    }

    fn send_welcome(&mut self, link_id: [u8; 16], actions: &mut Vec<HubAction>) {
        let caps = self.config.destination_capabilities();
        let limits = self.config.destination_limits();
        let body = welcome_body(
            &self.config.hub_name,
            super::rrc_hub_state::DEFAULT_RRC_HUB_VERSION,
            &caps,
            &limits,
        );
        if let Some(session) = self.sessions.get_mut(&link_id) {
            session.welcomed = true;
        }
        let env = make_server_envelope(
            msg_type::WELCOME,
            self.hub_identity_hash,
            None,
            Some(body),
            None,
            None,
        );
        self.queue_server_envelope(actions, link_id, &env);
        if let Some(greeting) = self.config.greeting.clone()
            && !greeting.trim().is_empty()
        {
            self.emit_notice_smart(actions, link_id, None, &greeting, "motd");
        }
    }

    fn handle_join(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        actions: &mut Vec<HubAction>,
    ) {
        self.stats.joins = self.stats.joins.saturating_add(1);
        let Some(room_raw) = env.room_name() else {
            self.emit_error(actions, link_id, None, "JOIN requires room name");
            return;
        };
        if room_raw.is_empty() {
            self.emit_error(actions, link_id, None, "JOIN requires room name");
            return;
        }
        let current_rooms = self.sessions.get(&link_id).map_or(0, |s| s.rooms.len());
        if current_rooms >= self.config.max_rooms_per_session as usize {
            self.emit_error(actions, link_id, None, "too many rooms");
            return;
        }
        let room = match self.normalize_room(room_raw) {
            Ok(r) => r,
            Err(error) => {
                self.emit_error(actions, link_id, None, &error);
                return;
            }
        };
        let Some(peer) = self.sessions.get(&link_id).and_then(|s| s.peer_identity) else {
            return;
        };
        let now_unix = Self::now_unix();
        // Prune expired invites and enforce invite-only/key restrictions.
        if self.prune_expired_invites(&room, now_unix) {
            self.persist_room_state(&room);
        }
        let trusted = self.trusted.contains(&peer);
        let snapshot = self.room_state_snapshot(&room);
        let (invite_only, key_opt, invited, is_op, banned, had_members, has_founder) =
            match snapshot.as_ref() {
                Some(state) => (
                    state.invite_only,
                    state.key.clone(),
                    state.invited.get(&peer).is_some_and(|exp| *exp > now_unix),
                    state.founder == Some(peer) || state.ops.contains(&peer) || trusted,
                    state.bans.contains(&peer),
                    !state.members.is_empty(),
                    state.founder.is_some(),
                ),
                None => (false, None, false, trusted, false, false, false),
            };
        if invite_only && !is_op && !invited {
            self.emit_error(actions, link_id, Some(&room), "invite-only (+i)");
            return;
        }
        if let Some(key) = key_opt.filter(|k| !k.is_empty())
            && !is_op
            && !invited
        {
            let provided = match env.body() {
                Some(Value::Text(t)) => Some(t.trim()),
                _ => None,
            };
            if provided != Some(key.as_str()) {
                self.emit_error(actions, link_id, Some(&room), "bad key (+k)");
                return;
            }
        }
        if banned {
            self.emit_error(actions, link_id, Some(&room), "banned from room");
            return;
        }
        if !self.room_exists(&room) {
            self.prune_empty_ephemeral_rooms();
            let ephemeral = self
                .rooms
                .values()
                .filter(|state| !state.registered)
                .count();
            if ephemeral >= MAX_RRC_HUB_EPHEMERAL_ROOMS {
                self.emit_error(actions, link_id, Some(&room), "hub room limit reached");
                return;
            }
        }
        {
            let state = self.ensure_room(&room);
            if !had_members && !has_founder {
                state.founder = Some(peer);
            }
            state.members.insert(link_id);
        }
        if let Some(session) = self.sessions.get_mut(&link_id) {
            session.rooms.insert(room.clone());
        }
        self.touch_room(&room);
        let session_nick = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
        let existing_members: Vec<[u8; 16]> = self
            .rooms
            .get(&room)
            .map(|state| {
                state
                    .members
                    .iter()
                    .copied()
                    .filter(|id| *id != link_id)
                    .collect()
            })
            .unwrap_or_default();
        if !existing_members.is_empty() {
            let body = self
                .config
                .include_joined_member_list
                .then(|| joined_members_body(&[peer]));
            for member in existing_members {
                let notification = make_server_envelope(
                    msg_type::JOINED,
                    self.hub_identity_hash,
                    Some(&room),
                    body.clone(),
                    session_nick.as_deref(),
                    None,
                );
                self.queue_server_envelope(actions, member, &notification);
            }
        }
        let joined_body = if self.config.include_joined_member_list {
            let mut members: Vec<[u8; 16]> = self
                .rooms
                .get(&room)
                .map(|state| {
                    state
                        .members
                        .iter()
                        .filter_map(|member| {
                            self.sessions.get(member).and_then(|s| s.peer_identity)
                        })
                        .collect()
                })
                .unwrap_or_default();
            members.sort_unstable();
            Some(joined_members_body(&members))
        } else {
            None
        };
        let joined = make_server_envelope(
            msg_type::JOINED,
            self.hub_identity_hash,
            Some(&room),
            joined_body,
            None,
            None,
        );
        self.queue_server_envelope(actions, link_id, &joined);
        let consume_invite = self
            .rooms
            .get_mut(&room)
            .and_then(|state| state.invited.remove(&peer).map(|_| state.registered))
            .unwrap_or(false);
        if consume_invite {
            self.persist_room_state(&room);
        }
        let info = {
            let state = self.rooms.get(&room).expect("room joined");
            format!(
                "room {room}: {}; mode={}; topic={}",
                if state.registered {
                    "registered"
                } else {
                    "unregistered"
                },
                state.mode_string(),
                state.topic.as_deref().unwrap_or("(none)")
            )
        };
        self.emit_notice(actions, link_id, Some(&room), &info);
    }

    fn handle_part(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        actions: &mut Vec<HubAction>,
    ) {
        self.stats.parts = self.stats.parts.saturating_add(1);
        let Some(room_raw) = env.room_name() else {
            self.emit_error(actions, link_id, None, "PART requires room name");
            return;
        };
        if room_raw.is_empty() {
            self.emit_error(actions, link_id, None, "PART requires room name");
            return;
        }
        let room = match normalize_room_name(room_raw) {
            Ok(r) => r,
            Err(error) => {
                self.emit_error(actions, link_id, None, &error);
                return;
            }
        };
        let Some(peer) = self.sessions.get(&link_id).and_then(|s| s.peer_identity) else {
            return;
        };
        self.remove_link_from_room(&room, link_id, None, actions);
        let parted_body = self
            .config
            .include_joined_member_list
            .then(|| joined_members_body(&[peer]));
        let parted = make_server_envelope(
            msg_type::PARTED,
            self.hub_identity_hash,
            Some(&room),
            parted_body,
            None,
            None,
        );
        self.queue_server_envelope(actions, link_id, &parted);
    }

    fn handle_message(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        actions: &mut Vec<HubAction>,
    ) {
        let Some(t) = env.msg_type() else {
            return;
        };
        let room_opt = env.room_name().map(str::to_string);
        let dst = env.dst_identity();
        let body = env.body().cloned();
        if matches!(t, msg_type::MSG | msg_type::NOTICE)
            && let Some(cmdline) = body
                .as_ref()
                .and_then(|b| body_as_text(Some(b)))
                .map(|s| s.trim().to_string())
            && cmdline.starts_with('/')
        {
            let handled = super::rrc_hub_commands::handle_operator_command(
                self,
                link_id,
                room_opt.as_deref(),
                &cmdline,
                actions,
            );
            if handled {
                return;
            }
            self.emit_error(
                actions,
                link_id,
                room_opt.as_deref(),
                "unrecognized command",
            );
            return;
        }
        if matches!(t, msg_type::MSG | msg_type::ACTION) {
            let Some(room) = room_opt.as_deref().filter(|r| !r.is_empty()) else {
                self.emit_error(actions, link_id, None, "message requires room name");
                return;
            };
            if let Some(Value::Text(body_text)) = body.as_ref() {
                let body_bytes = body_text.len();
                if body_bytes > self.config.max_msg_body_bytes as usize {
                    self.emit_error(
                        actions,
                        link_id,
                        None,
                        &format!(
                            "message too large: {body_bytes} bytes > {} bytes",
                            self.config.max_msg_body_bytes
                        ),
                    );
                    return;
                }
            }
            let _ = room;
        } else if t == msg_type::NOTICE {
            if dst.is_some() {
                self.handle_direct_notice(link_id, env, actions);
                return;
            }
            if room_opt.as_deref().unwrap_or("").is_empty() {
                return;
            }
        }
        let room = match room_opt
            .as_deref()
            .map(|r| self.normalize_room(r))
            .transpose()
        {
            Ok(Some(r)) => r,
            Ok(None) => String::new(),
            Err(error) => {
                self.emit_error(actions, link_id, None, &error);
                return;
            }
        };
        let Some(peer) = self.sessions.get(&link_id).and_then(|s| s.peer_identity) else {
            return;
        };
        if let Some(denial) = self.room_message_denial(link_id, peer, &room) {
            self.emit_error(actions, link_id, Some(&room), denial);
            return;
        }
        let mut forwarded = env.clone();
        forwarded.set_sender(peer);
        forwarded.set_room(Some(&room));
        let incoming_nick = forwarded.nickname().map(str::to_string);
        if incoming_nick.is_some() {
            self.update_session_nick(link_id, incoming_nick.as_deref(), true);
            let normalized = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
            forwarded.set_nickname(normalized.as_deref());
        } else {
            let normalized = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
            forwarded.set_nickname(normalized.as_deref());
        }
        let Ok(payload) = forwarded.encode() else {
            tracing::warn!("RRC hub forward encode failed");
            return;
        };
        let members: Vec<[u8; 16]> = self
            .rooms
            .get(&room)
            .map(|state| state.members.iter().copied().collect())
            .unwrap_or_default();
        let payload_len = payload.len() as u64;
        self.stats.bytes_out = self
            .stats
            .bytes_out
            .saturating_add(payload_len.saturating_mul(members.len() as u64));
        for member in members {
            actions.push(HubAction::SendPacket {
                link_id: member,
                payload: payload.clone(),
            });
        }
        match t {
            msg_type::MSG => {
                self.stats.msgs_forwarded = self.stats.msgs_forwarded.saturating_add(1);
            }
            msg_type::ACTION => {
                self.stats.actions_forwarded = self.stats.actions_forwarded.saturating_add(1);
            }
            msg_type::NOTICE => {
                self.stats.notices_forwarded = self.stats.notices_forwarded.saturating_add(1);
            }
            _ => {}
        }
    }

    fn handle_direct_notice(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        actions: &mut Vec<HubAction>,
    ) {
        let Some(dst) = env.dst_identity() else {
            self.emit_error(
                actions,
                link_id,
                None,
                "direct notice requires destination identity",
            );
            return;
        };
        if env.room_name().is_some() {
            self.emit_error(
                actions,
                link_id,
                None,
                "direct notice must not include room",
            );
            return;
        }
        let Some(peer) = self.sessions.get(&link_id).and_then(|s| s.peer_identity) else {
            return;
        };
        let Some(target_link) = self.index_by_hash.get(&dst).copied() else {
            self.emit_error(actions, link_id, None, "destination not connected");
            return;
        };
        let mut forwarded = env.clone();
        forwarded.set_sender(peer);
        forwarded.set_dst(dst);
        let incoming_nick = forwarded.nickname().map(str::to_string);
        if incoming_nick.is_some() {
            self.update_session_nick(link_id, incoming_nick.as_deref(), true);
            let normalized = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
            forwarded.set_nickname(normalized.as_deref());
        } else {
            let normalized = self.sessions.get(&link_id).and_then(|s| s.nickname.clone());
            forwarded.set_nickname(normalized.as_deref());
        }
        self.queue_server_envelope(actions, target_link, &forwarded);
        self.stats.notices_forwarded = self.stats.notices_forwarded.saturating_add(1);
    }

    fn handle_ping(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        actions: &mut Vec<HubAction>,
    ) {
        self.stats.pings_in = self.stats.pings_in.saturating_add(1);
        let pong = make_server_envelope(
            msg_type::PONG,
            self.hub_identity_hash,
            None,
            env.body().cloned(),
            None,
            None,
        );
        self.queue_server_envelope(actions, link_id, &pong);
    }

    fn handle_resource_envelope(
        &mut self,
        link_id: [u8; 16],
        env: &RrcWireEnvelope,
        now: Instant,
        actions: &mut Vec<HubAction>,
    ) {
        if !self.config.enable_resource_transfer {
            self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
            self.emit_error(actions, link_id, None, "resource transfer disabled");
            return;
        }
        let Some(meta) = super::rrc_codec::parse_resource_envelope_body(env.body()) else {
            self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
            self.emit_error(actions, link_id, None, "invalid resource envelope");
            return;
        };
        let size = usize::try_from(meta.size).unwrap_or(usize::MAX);
        if size == 0 || size > self.config.max_resource_bytes {
            self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
            self.emit_error(actions, link_id, None, "resource size out of range");
            return;
        }
        let Some(session) = self.sessions.get_mut(&link_id) else {
            return;
        };
        if !session.welcomed {
            self.emit_error(actions, link_id, None, "send HELLO first");
            return;
        }
        let Some(peer) = self.sessions.get(&link_id).and_then(|s| s.peer_identity) else {
            return;
        };
        let room = if meta.kind == crate::stack::rrc_codec::RES_KIND_NOTICE {
            let Some(room_raw) = env.room_name().filter(|room| !room.is_empty()) else {
                self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
                self.emit_error(actions, link_id, None, "resource notice requires room name");
                return;
            };
            let room = match self.normalize_room(room_raw) {
                Ok(room) => room,
                Err(error) => {
                    self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
                    self.emit_error(actions, link_id, None, &error);
                    return;
                }
            };
            if let Some(denial) = self.room_message_denial(link_id, peer, &room) {
                self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
                self.emit_error(actions, link_id, Some(&room), denial);
                return;
            }
            Some(room)
        } else {
            None
        };
        let expectations = self.resource_expectations.entry(link_id).or_default();
        expectations.retain(|exp| exp.expires_at > now);
        if expectations.len() >= self.config.max_pending_resource_expectations {
            self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
            self.emit_error(actions, link_id, None, "too many pending resources");
            return;
        }
        let id = meta.id.clone().unwrap_or_else(|| {
            format!(
                "{}:{}",
                meta.size,
                hex::encode(meta.sha256.unwrap_or([0; 32]))
            )
            .into_bytes()
        });
        let ttl = Duration::from_secs_f64(self.config.resource_expectation_ttl_s.max(1.0));
        expectations.push(ResourceExpectation {
            id,
            kind: meta.kind.clone(),
            size,
            sha256: meta.sha256,
            encoding: meta.encoding.clone(),
            room,
            expires_at: now + ttl,
        });
    }

    /// Synchronous resource acceptance hook for `DestinationRuntimeOptions::resource_accept`.
    pub fn resource_accept_allowed(
        &mut self,
        link_id: [u8; 16],
        size: usize,
        now: Instant,
    ) -> bool {
        if !self.config.enable_resource_transfer
            || size == 0
            || size > self.config.max_resource_bytes
            || !self
                .sessions
                .get(&link_id)
                .is_some_and(|session| session.welcomed)
        {
            return false;
        }
        let candidates: Vec<(String, Option<String>)> = {
            let Some(expectations) = self.resource_expectations.get_mut(&link_id) else {
                return false;
            };
            expectations.retain(|exp| exp.expires_at > now);
            expectations
                .iter()
                .filter(|exp| exp.size == size)
                .map(|exp| (exp.kind.clone(), exp.room.clone()))
                .collect()
        };
        let Some(peer) = self.sessions.get(&link_id).and_then(|s| s.peer_identity) else {
            return false;
        };
        candidates.into_iter().any(|(kind, room)| {
            if kind == crate::stack::rrc_codec::RES_KIND_NOTICE {
                room.as_deref()
                    .is_some_and(|room| self.room_message_denial(link_id, peer, room).is_none())
            } else {
                true
            }
        })
    }

    pub fn on_resource_completed(
        &mut self,
        link_id: [u8; 16],
        data: Vec<u8>,
        now: Instant,
    ) -> Vec<HubAction> {
        let mut actions = Vec::new();
        let digest: [u8; 32] = Sha256::digest(&data).into();
        let expectation = {
            let expectations = self.resource_expectations.get_mut(&link_id);
            let Some(expectations) = expectations else {
                return actions;
            };
            expectations.retain(|exp| exp.expires_at > now);
            let idx = expectations
                .iter()
                .position(|exp| {
                    exp.size == data.len() && exp.sha256.is_none_or(|expected| expected == digest)
                })
                .or_else(|| expectations.iter().position(|exp| exp.size == data.len()));
            idx.map(|i| expectations.remove(i))
        };
        let Some(exp) = expectation else {
            tracing::debug!(
                link = %hex::encode(link_id),
                bytes = data.len(),
                "RRC hub resource completed without matching expectation"
            );
            return actions;
        };
        if let Some(expected) = exp.sha256
            && expected != digest
        {
            tracing::warn!(
                link = %hex::encode(link_id),
                "RRC hub resource SHA256 mismatch"
            );
            return actions;
        }
        self.stats.resources_received = self.stats.resources_received.saturating_add(1);
        self.stats.resource_bytes_received = self
            .stats
            .resource_bytes_received
            .saturating_add(data.len() as u64);
        match exp.kind.as_str() {
            crate::stack::rrc_codec::RES_KIND_NOTICE => {
                let encoding = if exp.encoding.eq_ignore_ascii_case("utf-8")
                    || exp.encoding.eq_ignore_ascii_case("utf8")
                {
                    exp.encoding.as_str()
                } else {
                    tracing::warn!(kind = %exp.kind, encoding = %exp.encoding, "RRC hub unsupported notice encoding");
                    return actions;
                };
                let _ = encoding;
                let Ok(text) = String::from_utf8(data) else {
                    tracing::warn!("RRC hub notice resource is not valid UTF-8");
                    return actions;
                };
                let Some(room) = exp.room else {
                    return actions;
                };
                let Some(peer) = self.sessions.get(&link_id).and_then(|s| s.peer_identity) else {
                    return actions;
                };
                if let Some(denial) = self.room_message_denial(link_id, peer, &room) {
                    self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
                    self.emit_error(&mut actions, link_id, Some(&room), denial);
                    return actions;
                }
                if text.len() > self.config.max_msg_body_bytes as usize {
                    self.stats.resources_rejected = self.stats.resources_rejected.saturating_add(1);
                    self.emit_error(
                        &mut actions,
                        link_id,
                        Some(&room),
                        &format!(
                            "message too large: {} bytes > {} bytes",
                            text.len(),
                            self.config.max_msg_body_bytes
                        ),
                    );
                    return actions;
                }
                let env = make_server_envelope(
                    msg_type::NOTICE,
                    peer,
                    Some(&room),
                    Some(text_body(&text)),
                    None,
                    None,
                );
                let Ok(payload) = env.encode() else {
                    return actions;
                };
                let members: Vec<[u8; 16]> = self
                    .rooms
                    .get(&room)
                    .map(|state| {
                        state
                            .members
                            .iter()
                            .copied()
                            .filter(|member| *member != link_id)
                            .collect()
                    })
                    .unwrap_or_default();
                if !members.is_empty() {
                    self.stats.notices_forwarded = self.stats.notices_forwarded.saturating_add(1);
                    let payload_len = payload.len() as u64;
                    self.stats.bytes_out = self
                        .stats
                        .bytes_out
                        .saturating_add(payload_len.saturating_mul(members.len() as u64));
                    for member in members {
                        actions.push(HubAction::SendPacket {
                            link_id: member,
                            payload: payload.clone(),
                        });
                    }
                }
            }
            crate::stack::rrc_codec::RES_KIND_MOTD | crate::stack::rrc_codec::RES_KIND_BLOB => {
                tracing::debug!(
                    link = %hex::encode(link_id),
                    kind = %exp.kind,
                    bytes = data.len(),
                    "RRC hub received resource"
                );
            }
            other => {
                tracing::warn!(kind = %other, "RRC hub unknown resource kind");
            }
        }
        let _ = (exp.id, exp.kind, exp.size);
        actions
    }

    pub fn tick_ping(&mut self, now: Instant) -> Vec<HubAction> {
        let mut actions = Vec::new();
        if self.config.ping_interval_s <= 0.0 {
            return actions;
        }
        let timeout = if self.config.ping_timeout_s > 0.0 {
            Some(Duration::from_secs_f64(self.config.ping_timeout_s))
        } else {
            None
        };
        let link_ids: Vec<[u8; 16]> = self.sessions.keys().copied().collect();
        for link_id in link_ids {
            let Some(session) = self.sessions.get_mut(&link_id) else {
                continue;
            };
            if !session.welcomed {
                continue;
            }
            if let Some(awaiting) = session.awaiting_pong {
                if timeout.is_some_and(|t| now.saturating_duration_since(awaiting) > t) {
                    actions.push(HubAction::CloseLink { link_id });
                }
                continue;
            }
            session.awaiting_pong = Some(now);
            let ping = make_server_envelope(
                msg_type::PING,
                self.hub_identity_hash,
                None,
                Some(Value::Integer(now_ms().into())),
                None,
                None,
            );
            self.stats.pings_out = self.stats.pings_out.saturating_add(1);
            self.queue_server_envelope(&mut actions, link_id, &ping);
        }
        actions
    }

    pub fn tick_prune(&mut self, now_unix: f64) -> bool {
        let mut removed = self.prune_empty_ephemeral_rooms();
        let prune_after = self.config.room_registry_prune_after_s;
        let interval = self.config.room_registry_prune_interval_s;
        if prune_after <= 0.0 || interval <= 0.0 {
            return removed;
        }
        let cutoff = now_unix - prune_after;
        let names: Vec<String> = self.registry.keys().cloned().collect();
        let mut registry_removed = false;
        for name in names {
            let has_members = self
                .rooms
                .get(&name)
                .is_some_and(|state| !state.members.is_empty());
            if has_members {
                continue;
            }
            let last_used = self
                .rooms
                .get(&name)
                .and_then(|state| state.last_used_ts)
                .or_else(|| self.registry.get(&name).and_then(|cfg| cfg.last_used_ts))
                .unwrap_or(self.started_wall_unix);
            if last_used < cutoff {
                self.registry.remove(&name);
                self.rooms.remove(&name);
                registry_removed = true;
                tracing::info!(room = %name, "RRC hub pruned unused registered room");
            }
        }
        if registry_removed {
            self.persist_dirty = true;
            removed = true;
        }
        removed
    }

    fn prune_expired_invites(&mut self, room: &str, now_unix: f64) -> bool {
        let Some(state) = self.rooms.get_mut(room) else {
            return false;
        };
        let before = state.invited.len();
        state.invited.retain(|_, expiry| *expiry > now_unix);
        state.invited.len() != before
    }

    pub fn is_room_op(&self, room: &str, peer: [u8; 16]) -> bool {
        if self.trusted.contains(&peer) {
            return true;
        }
        self.rooms
            .get(room)
            .is_some_and(|state| state.founder == Some(peer) || state.ops.contains(&peer))
    }

    pub fn room_state_ensure(&mut self, room: &str) -> &mut HubRoomState {
        self.ensure_room(room)
    }

    pub fn room_state_get(&self, room: &str) -> Option<&HubRoomState> {
        self.rooms.get(room)
    }

    pub fn room_members(&self, room: &str) -> Vec<[u8; 16]> {
        let mut members: Vec<[u8; 16]> = self
            .rooms
            .get(room)
            .map(|state| state.members.iter().copied().collect())
            .unwrap_or_default();
        members.sort_unstable();
        members
    }

    pub fn room_mode_string(&self, room: &str) -> String {
        self.rooms
            .get(room)
            .map_or_else(|| "(none)".into(), HubRoomState::mode_string)
    }

    pub fn room_persist_state(&mut self, room: &str) {
        self.persist_room_state(room);
    }

    pub fn room_touch(&mut self, room: &str) {
        self.touch_room(room);
    }

    pub fn broadcast_room_mode(
        &mut self,
        room: &str,
        issuer: [u8; 16],
        actions: &mut Vec<HubAction>,
    ) {
        let mode_txt = self.room_mode_string(room);
        let recipients = self.room_members(room);
        let issuer_is_member = recipients.contains(&issuer);
        let text = format!("mode for {room} is now: {mode_txt}");
        for other in recipients {
            self.emit_notice(actions, other, Some(room), &text);
        }
        if !issuer_is_member {
            self.emit_notice(actions, issuer, Some(room), &text);
        }
    }

    pub fn resolve_target_links(&self, token: &str, room: Option<&str>) -> Vec<[u8; 16]> {
        let t = token.trim().to_lowercase();
        if t.is_empty() {
            return Vec::new();
        }
        let hex_candidate = t.strip_prefix("0x").unwrap_or(&t);
        if hex_candidate.len() >= 6
            && hex_candidate.chars().all(|c| c.is_ascii_hexdigit())
            && hex_candidate.len().is_multiple_of(2)
        {
            let mut matches = Vec::new();
            for (peer, link_id) in &self.index_by_hash {
                if hex::encode(peer).starts_with(hex_candidate) {
                    if let Some(room) = room
                        && !self
                            .sessions
                            .get(link_id)
                            .is_some_and(|s| s.rooms.contains(room))
                    {
                        continue;
                    }
                    matches.push(*link_id);
                }
            }
            matches.sort_unstable();
            return matches;
        }
        let mut matches: Vec<[u8; 16]> = self
            .index_by_nick
            .get(&t)
            .map(|links| links.iter().copied().collect())
            .unwrap_or_default();
        if let Some(room) = room {
            matches.retain(|link_id| {
                self.sessions
                    .get(link_id)
                    .is_some_and(|s| s.rooms.contains(room))
            });
        }
        matches.sort_unstable();
        matches
    }

    pub fn find_target_link(&self, token: &str, room: Option<&str>) -> Option<[u8; 16]> {
        let matches = self.resolve_target_links(token, room);
        if matches.len() == 1 {
            Some(matches[0])
        } else {
            None
        }
    }

    pub fn format_ambiguous_targets(&self, token: &str, matches: &[[u8; 16]]) -> String {
        if matches.is_empty() {
            return format!("target '{token}' not found");
        }
        let items: Vec<String> = matches
            .iter()
            .filter_map(|link_id| {
                let session = self.sessions.get(link_id)?;
                let hash = session
                    .peer_identity
                    .map_or_else(|| "?".into(), |peer| hex::encode(&peer[..6]));
                let nick = session
                    .nickname
                    .as_ref()
                    .map_or_else(|| "(no nick)".into(), |nick| format!("nick='{nick}'"));
                Some(format!("{hash} {nick}"))
            })
            .collect();
        if items.is_empty() {
            return format!("target '{token}' not found");
        }
        format!(
            "ambiguous: '{token}' matches {} identities:\n{}\nUse full or longer identity hash to disambiguate.",
            items.len(),
            items
                .iter()
                .map(|item| format!("  - {item}"))
                .collect::<Vec<_>>()
                .join("\n")
        )
    }

    pub fn resolve_identity_hash_with_matches(
        &self,
        token: &str,
        room: Option<&str>,
    ) -> (Option<[u8; 16]>, Vec<[u8; 16]>) {
        let matches = self.resolve_target_links(token, room);
        if matches.len() == 1 {
            let peer = self.sessions.get(&matches[0]).and_then(|s| s.peer_identity);
            return (peer, matches);
        }
        if matches.len() > 1 {
            return (None, matches);
        }
        let parsed = super::rrc_hub_state::normalize_identity_hash(token)
            .ok()
            .and_then(|h| parse_hash16_opt(&h));
        (parsed, Vec::new())
    }

    pub fn client_counts(&self) -> RrcHubClientCounts {
        let total = self.sessions.len();
        let identified = self
            .sessions
            .values()
            .filter(|s| s.peer_identity.is_some())
            .count();
        let welcomed = self.sessions.values().filter(|s| s.welcomed).count();
        RrcHubClientCounts {
            total,
            identified,
            welcomed,
        }
    }

    pub fn room_summary(&self) -> RrcHubRoomSummary {
        let mut active = Vec::new();
        for (name, state) in &self.rooms {
            if state.members.is_empty() {
                continue;
            }
            let mut members: Vec<RrcHubActiveMember> = state
                .members
                .iter()
                .filter_map(|link_id| {
                    let session = self.sessions.get(link_id)?;
                    Some(RrcHubActiveMember {
                        identity_hash: session.peer_identity.map(hex::encode),
                        nickname: session.nickname.clone(),
                    })
                })
                .collect();
            members.sort_by(|a, b| {
                a.identity_hash
                    .cmp(&b.identity_hash)
                    .then_with(|| a.nickname.cmp(&b.nickname))
            });
            if members.len() > 200 {
                members.truncate(200);
            }
            active.push(RrcHubActiveRoom {
                name: name.clone(),
                topic: state.topic.clone(),
                registered: state.registered,
                moderated: state.moderated,
                invite_only: state.invite_only,
                topic_ops_only: state.topic_ops_only,
                no_outside_msgs: state.no_outside_msgs,
                private: state.private,
                member_count: state.members.len(),
                members,
            });
            if active.len() >= 100 {
                break;
            }
        }
        let memberships = self.sessions.values().map(|s| s.rooms.len()).sum();
        RrcHubRoomSummary {
            total: self.rooms.len(),
            memberships,
            active,
        }
    }

    pub fn status(
        &self,
        running: bool,
        destination_hash: Option<String>,
        started_at_ms: Option<u64>,
        last_error: Option<String>,
    ) -> RrcHubStatus {
        RrcHubStatus {
            enabled: self.config.enabled,
            running,
            destination_hash,
            identity_hash: Some(hex::encode(self.hub_identity_hash)),
            hub_name: self.config.hub_name.clone(),
            started_at_ms,
            last_error,
            config: self.config.clone(),
            stats: self.stats.clone(),
            clients: self.client_counts(),
            rooms: self.room_summary(),
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn chunk_notice_text(text: &str, max_bytes: usize) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        if line.is_empty() {
            continue;
        }
        let mut remaining = line;
        while !remaining.is_empty() {
            let mut take = 0usize;
            let mut chars = 0usize;
            for ch in remaining.chars() {
                let next = take + ch.len_utf8();
                if next > max_bytes && take > 0 {
                    break;
                }
                take = next;
                chars += 1;
            }
            if chars == 0 {
                break;
            }
            let split_at = remaining
                .char_indices()
                .nth(chars)
                .map_or(remaining.len(), |(idx, _)| idx);
            out.push(remaining[..split_at].to_string());
            remaining = &remaining[split_at..];
        }
    }
    if out.is_empty() && !text.is_empty() {
        out.push(text.chars().take(1).collect());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stack::rrc_codec::{
        RRC_MSG_ID_LEN, ext_key, hello_body, parse_joined_members, parse_welcome_hub_name,
        parse_welcome_limits, resource_envelope_body,
    };
    use crate::stack::rrc_hub_state::{RrcHubConfig, RrcHubRoomRegistry};

    fn test_core() -> RrcHubCore {
        RrcHubCore::new(
            RrcHubConfig::default(),
            RrcHubRoomRegistry::new(),
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        )
    }

    fn add_link(core: &mut RrcHubCore, id: u8) -> ([u8; 16], [u8; 16]) {
        let link = [id.wrapping_add(0x80); 16];
        let peer = [id; 16];
        assert!(core.on_link_established(link, Instant::now()).is_empty());
        let actions = core.on_link_identified(link, peer);
        assert!(actions.is_empty());
        (link, peer)
    }

    fn hello(core: &mut RrcHubCore, link: [u8; 16], peer: [u8; 16], nick: &str) -> Vec<HubAction> {
        let env = make_server_envelope(
            msg_type::HELLO,
            peer,
            None,
            Some(hello_body("test-client", "1.0")),
            Some(nick),
            None,
        );
        core.on_packet(link, &env.encode().unwrap(), Instant::now())
    }

    fn packets(actions: &[HubAction]) -> Vec<([u8; 16], RrcWireEnvelope)> {
        actions
            .iter()
            .filter_map(|action| match action {
                HubAction::SendPacket { link_id, payload } => {
                    Some((*link_id, RrcWireEnvelope::decode(payload).unwrap()))
                }
                _ => None,
            })
            .collect()
    }

    fn join(
        core: &mut RrcHubCore,
        link: [u8; 16],
        peer: [u8; 16],
        room: &str,
        key: Option<&str>,
    ) -> Vec<HubAction> {
        let body = key.map(text_body);
        let env = make_server_envelope(msg_type::JOIN, peer, Some(room), body, None, None);
        core.on_packet(link, &env.encode().unwrap(), Instant::now())
    }

    fn room_msg(
        core: &mut RrcHubCore,
        link: [u8; 16],
        peer: [u8; 16],
        room: &str,
        kind: u8,
        body: &str,
    ) -> Vec<HubAction> {
        let env = make_server_envelope(kind, peer, Some(room), Some(text_body(body)), None, None);
        core.on_packet(link, &env.encode().unwrap(), Instant::now())
    }

    #[test]
    fn hello_sends_minimal_welcome_and_greeting_notice() {
        let config = RrcHubConfig {
            greeting: Some("Welcome to the hub".into()),
            ..RrcHubConfig::default()
        };
        let mut core = RrcHubCore::new(
            config,
            RrcHubRoomRegistry::new(),
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        );
        let (link, peer) = add_link(&mut core, 1);
        let actions = hello(&mut core, link, peer, "alice");
        let sent = packets(&actions);
        let (welcome_link, welcome) = sent
            .iter()
            .find(|(_, env)| env.msg_type() == Some(msg_type::WELCOME))
            .unwrap();
        assert_eq!(*welcome_link, link);
        assert_eq!(
            parse_welcome_hub_name(welcome.body()).as_deref(),
            Some("rrc")
        );
        let limits = parse_welcome_limits(welcome.body());
        assert_eq!(limits.max_msg_body_bytes, Some(350));
        assert_eq!(limits.rate_limit_msgs_per_minute, Some(240));
        assert_eq!(core.sessions[&link].nickname.as_deref(), Some("alice"));
        let greeting = sent
            .iter()
            .find(|(_, env)| env.msg_type() == Some(msg_type::NOTICE))
            .expect("greeting notice");
        assert_eq!(
            body_as_text(greeting.1.body()).as_deref(),
            Some("Welcome to the hub")
        );
    }

    #[test]
    fn rejects_non_hello_before_welcome_and_bad_cbor() {
        let mut core = test_core();
        let link = [0x91; 16];
        assert!(core.on_link_established(link, Instant::now()).is_empty());
        core.on_link_identified(link, [1; 16]);
        let join_env =
            make_server_envelope(msg_type::JOIN, [1; 16], Some("lobby"), None, None, None);
        let actions = core.on_packet(link, &join_env.encode().unwrap(), Instant::now());
        let sent = packets(&actions);
        assert_eq!(sent[0].1.msg_type(), Some(msg_type::ERROR));
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("send HELLO first")
        );
        let bad = core.on_packet(link, b"not cbor", Instant::now());
        let sent_bad = packets(&bad);
        assert_eq!(sent_bad[0].1.msg_type(), Some(msg_type::ERROR));
        assert!(
            body_as_text(sent_bad[0].1.body())
                .unwrap()
                .starts_with("bad message:")
        );
    }

    #[test]
    fn join_fanout_and_forward_preserve_extension_keys() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let actions = join(&mut core, link_a, peer_a, "#Lobby", None);
        let sent = packets(&actions);
        assert!(
            sent.iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::JOINED))
        );
        let actions = join(&mut core, link_b, peer_b, "#lobby", None);
        let sent = packets(&actions);
        let b_joined = sent
            .iter()
            .filter(|(link, env)| *link == link_b && env.msg_type() == Some(msg_type::JOINED))
            .count();
        assert_eq!(b_joined, 1);
        let a_notified = sent
            .iter()
            .any(|(link, env)| *link == link_a && env.msg_type() == Some(msg_type::JOINED));
        assert!(a_notified);

        let mut env = make_server_envelope(
            msg_type::MSG,
            peer_a,
            Some("#LOBBY"),
            Some(text_body("hello room")),
            Some("alice2"),
            None,
        );
        env.fields
            .insert(ext_key::REPLY_TO, Value::Bytes(vec![9u8; RRC_MSG_ID_LEN]));
        env.fields.insert(99, Value::Text("future-ext".into()));
        let actions = core.on_packet(link_a, &env.encode().unwrap(), Instant::now());
        let sent = packets(&actions);
        assert_eq!(sent.len(), 2);
        for (_, forwarded) in &sent {
            assert_eq!(forwarded.msg_type(), Some(msg_type::MSG));
            assert_eq!(
                forwarded.fields.get(&super::super::rrc_codec::key::SRC),
                Some(&Value::Bytes(peer_a.to_vec()))
            );
            assert_eq!(forwarded.room_name(), Some("#lobby"));
            assert_eq!(forwarded.nickname(), Some("alice2"));
            assert!(forwarded.fields.contains_key(&ext_key::REPLY_TO));
            assert_eq!(
                forwarded.fields.get(&99),
                Some(&Value::Text("future-ext".into()))
            );
        }
        assert_eq!(core.stats.msgs_forwarded, 1);
        assert_eq!(core.rooms["#lobby"].members.len(), 2);
    }

    #[test]
    fn direct_notice_and_room_key_and_moderation() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 3);
        let (link_b, peer_b) = add_link(&mut core, 4);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let direct = make_server_envelope(
            msg_type::NOTICE,
            peer_a,
            None,
            Some(text_body("psst")),
            None,
            Some(peer_b),
        );
        let actions = core.on_packet(link_a, &direct.encode().unwrap(), Instant::now());
        let sent = packets(&actions);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, link_b);
        assert_eq!(sent[0].1.dst_identity(), Some(peer_b));
        assert_eq!(
            sent[0].1.fields.get(&super::super::rrc_codec::key::SRC),
            Some(&Value::Bytes(peer_a.to_vec()))
        );

        let mixed = make_server_envelope(
            msg_type::NOTICE,
            peer_a,
            Some("lobby"),
            Some(text_body("x")),
            None,
            Some(peer_b),
        );
        let actions = core.on_packet(link_a, &mixed.encode().unwrap(), Instant::now());
        assert_eq!(packets(&actions)[0].1.msg_type(), Some(msg_type::ERROR));

        let _ = join(&mut core, link_a, peer_a, "lobby", None);
        let _ = core.on_packet(
            link_a,
            &make_server_envelope(
                msg_type::MSG,
                peer_a,
                Some("lobby"),
                Some(text_body("/mode lobby +k secret")),
                None,
                None,
            )
            .encode()
            .unwrap(),
            Instant::now(),
        );
        let (link_c, peer_c) = add_link(&mut core, 5);
        let _ = hello(&mut core, link_c, peer_c, "carol");
        let actions = join(&mut core, link_c, peer_c, "lobby", Some("wrong"));
        let sent = packets(&actions);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("bad key (+k)")
        );
        let actions = join(&mut core, link_c, peer_c, "lobby", Some("secret"));
        assert!(
            packets(&actions)
                .iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::JOINED))
        );
        let _ = core.on_packet(
            link_a,
            &make_server_envelope(
                msg_type::MSG,
                peer_a,
                Some("lobby"),
                Some(text_body("/mode lobby +m")),
                None,
                None,
            )
            .encode()
            .unwrap(),
            Instant::now(),
        );
        let actions = room_msg(&mut core, link_c, peer_c, "lobby", msg_type::MSG, "blocked");
        let sent = packets(&actions);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("room is moderated (+m)")
        );
    }

    #[test]
    fn commands_register_topic_kline_and_invite() {
        let config = RrcHubConfig {
            trusted_identities: vec![hex::encode([1u8; 16])],
            ..RrcHubConfig::default()
        };
        let mut core = RrcHubCore::new(
            config,
            RrcHubRoomRegistry::new(),
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        );
        let (link, peer) = add_link(&mut core, 1);
        let _ = hello(&mut core, link, peer, "alice");
        let _ = join(&mut core, link, peer, "lobby", None);
        for command in [
            "/register lobby",
            "/topic lobby Hello there",
            "/mode lobby +m",
            "/op lobby alice",
        ] {
            let actions = room_msg(&mut core, link, peer, "lobby", msg_type::MSG, command);
            let sent = packets(&actions);
            assert!(
                sent.iter()
                    .any(|(_, env)| env.msg_type() == Some(msg_type::NOTICE)),
                "command {command} produced no notice"
            );
        }
        assert!(core.registry.contains_key("lobby"));
        assert!(core.registry["lobby"].moderated);
        assert_eq!(core.registry["lobby"].topic.as_deref(), Some("Hello there"));
        assert!(core.take_persist_dirty());

        let kline = make_server_envelope(
            msg_type::MSG,
            peer,
            None,
            Some(text_body(&format!("/kline add {}", "ab".repeat(16)))),
            None,
            None,
        );
        let actions = core.on_packet(link, &kline.encode().unwrap(), Instant::now());
        let sent = packets(&actions);
        assert!(
            body_as_text(sent[0].1.body())
                .unwrap()
                .starts_with("kline added for")
        );
        assert!(core.is_banned([0xab; 16]));

        let invite = room_msg(
            &mut core,
            link,
            peer,
            "lobby",
            msg_type::MSG,
            "/invite lobby add alice",
        );
        assert!(
            packets(&invite)
                .iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::NOTICE))
        );
        let list = room_msg(&mut core, link, peer, "lobby", msg_type::MSG, "/list");
        let list_packets = packets(&list);
        assert!(
            list_packets
                .iter()
                .any(|(_, env)| { body_as_text(env.body()).is_some_and(|t| t.contains("lobby")) })
        );
    }

    #[test]
    fn rate_limit_and_resource_round_trip() {
        let mut rate_core = RrcHubCore::new(
            RrcHubConfig {
                rate_limit_msgs_per_minute: 3,
                ..RrcHubConfig::default()
            },
            RrcHubRoomRegistry::new(),
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        );
        let (rate_link, rate_peer) = add_link(&mut rate_core, 1);
        let _ = hello(&mut rate_core, rate_link, rate_peer, "alice");
        let _ = join(&mut rate_core, rate_link, rate_peer, "lobby", None);
        let first = room_msg(
            &mut rate_core,
            rate_link,
            rate_peer,
            "lobby",
            msg_type::MSG,
            "one",
        );
        assert!(
            packets(&first)
                .iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::MSG))
        );
        let second = room_msg(
            &mut rate_core,
            rate_link,
            rate_peer,
            "lobby",
            msg_type::MSG,
            "two",
        );
        let sent = packets(&second);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("rate limited")
        );

        let mut core = RrcHubCore::new(
            RrcHubConfig {
                include_joined_member_list: true,
                max_msg_body_bytes: 1024,
                ..RrcHubConfig::default()
            },
            RrcHubRoomRegistry::new(),
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        );
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "lobby", None);
        let _ = join(&mut core, link_b, peer_b, "lobby", None);
        let now = Instant::now();
        let payload = vec![5u8; 600];
        let digest: [u8; 32] = Sha256::digest(&payload).into();
        let env = make_server_envelope(
            msg_type::RESOURCE_ENVELOPE,
            peer_a,
            Some("lobby"),
            Some(resource_envelope_body(
                &[3u8; 8],
                "notice",
                payload.len() as u64,
                digest,
                Some("utf-8"),
            )),
            None,
            None,
        );
        let _ = core.on_packet(link_a, &env.encode().unwrap(), now);
        assert!(core.resource_accept_allowed(link_a, payload.len(), now));
        let forwarded = core.on_resource_completed(link_a, payload, now);
        let sent = packets(&forwarded);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, link_b);
        assert_eq!(sent[0].1.msg_type(), Some(msg_type::NOTICE));
        assert_eq!(core.stats.notices_forwarded, 1);
    }

    #[test]
    fn disconnect_parts_members_and_prunes_rooms() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "ephemeral", None);
        let _ = join(&mut core, link_b, peer_b, "ephemeral", None);
        let actions = core.on_link_closed(link_a);
        let sent = packets(&actions);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, link_b);
        assert_eq!(sent[0].1.msg_type(), Some(msg_type::PARTED));
        let _ = core.on_link_closed(link_b);
        assert!(!core.rooms.contains_key("ephemeral"));
    }

    #[test]
    fn read_only_commands_do_not_allocate_ephemeral_rooms() {
        let mut core = test_core();
        let (link, peer) = add_link(&mut core, 1);
        let _ = hello(&mut core, link, peer, "alice");
        let ban_hash = "ab".repeat(16);
        let commands = [
            "/topic ghost".to_string(),
            "/ban ghost list".to_string(),
            "/topic ghost set-topic".to_string(),
            format!("/ban ghost add {ban_hash}"),
        ];
        for command in commands {
            let actions = room_msg(&mut core, link, peer, "lobby", msg_type::MSG, &command);
            assert_ne!(packets(&actions).len(), 0, "{command} produced no response");
            assert!(
                !core.rooms.contains_key("ghost"),
                "{command} allocated ghost"
            );
        }
        assert!(core.rooms.is_empty());
    }

    #[test]
    fn ephemeral_rooms_are_capped_and_pruned_on_rehello_and_tick() {
        let mut core = RrcHubCore::new(
            RrcHubConfig {
                max_rooms_per_session: (MAX_RRC_HUB_EPHEMERAL_ROOMS as u32) + 8,
                rate_limit_msgs_per_minute: 10_000,
                ..RrcHubConfig::default()
            },
            RrcHubRoomRegistry::new(),
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        );
        let (link, peer) = add_link(&mut core, 1);
        let _ = hello(&mut core, link, peer, "alice");
        for i in 0..MAX_RRC_HUB_EPHEMERAL_ROOMS {
            let room = format!("room-{i}");
            let _ = join(&mut core, link, peer, &room, None);
        }
        assert_eq!(core.rooms.len(), MAX_RRC_HUB_EPHEMERAL_ROOMS);
        let actions = join(&mut core, link, peer, "overflow", None);
        let sent = packets(&actions);
        assert!(sent.iter().any(|(_, env)| {
            body_as_text(env.body()).as_deref() == Some("hub room limit reached")
        }));
        assert!(!core.rooms.contains_key("overflow"));

        let rehello = make_server_envelope(
            msg_type::HELLO,
            peer,
            None,
            Some(hello_body("test-client", "1.0")),
            Some("alice"),
            None,
        );
        let _ = core.on_packet(link, &rehello.encode().unwrap(), Instant::now());
        assert!(core.rooms.is_empty());

        core.config.room_registry_prune_interval_s = 0.0;
        core.rooms.insert("stale".into(), HubRoomState::fresh(None));
        assert!(core.tick_prune(0.0));
        assert!(!core.rooms.contains_key("stale"));
    }

    #[test]
    fn resource_notice_checks_room_authorization_before_accept_and_fanout() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "lobby", None);
        let _ = room_msg(
            &mut core,
            link_a,
            peer_a,
            "lobby",
            msg_type::MSG,
            "/mode lobby +n",
        );

        let now = Instant::now();
        let payload = vec![7u8; 600];
        let payload_len = payload.len();
        let digest: [u8; 32] = Sha256::digest(&payload).into();
        let resource_env = make_server_envelope(
            msg_type::RESOURCE_ENVELOPE,
            peer_b,
            Some("lobby"),
            Some(resource_envelope_body(
                &[4u8; 8],
                "notice",
                payload_len as u64,
                digest,
                Some("utf-8"),
            )),
            None,
            None,
        );
        let encoded = resource_env.encode().unwrap();
        let actions = core.on_packet(link_b, &encoded, now);
        let sent = packets(&actions);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("no outside messages (+n)")
        );
        assert!(!core.resource_accept_allowed(link_b, payload.len(), now));

        let _ = join(&mut core, link_b, peer_b, "lobby", None);
        let _ = room_msg(
            &mut core,
            link_a,
            peer_a,
            "lobby",
            msg_type::MSG,
            "/mode lobby +m",
        );
        let actions = core.on_packet(link_b, &encoded, now);
        let sent = packets(&actions);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("room is moderated (+m)")
        );
        assert!(!core.resource_accept_allowed(link_b, payload.len(), now));

        // Authorize Bob with voice, accept the resource, then revoke before fanout.
        let _ = room_msg(
            &mut core,
            link_a,
            peer_a,
            "lobby",
            msg_type::MSG,
            "/mode lobby +v bob",
        );
        let _ = core.on_packet(link_b, &encoded, now);
        assert!(core.resource_accept_allowed(link_b, payload.len(), now));
        let _ = room_msg(
            &mut core,
            link_a,
            peer_a,
            "lobby",
            msg_type::MSG,
            "/mode lobby -v bob",
        );
        assert!(!core.resource_accept_allowed(link_b, payload.len(), now));
        let forwarded = core.on_resource_completed(link_b, payload, now);
        let sent = packets(&forwarded);
        assert!(sent.iter().all(|(link, _)| *link != link_a));
        assert_eq!(core.stats.notices_forwarded, 0);

        let (link_c, peer_c) = add_link(&mut core, 3);
        let _ = hello(&mut core, link_c, peer_c, "carol");
        let _ = join(&mut core, link_a, peer_a, "bannedroom", None);
        let _ = join(&mut core, link_c, peer_c, "bannedroom", None);
        let _ = room_msg(
            &mut core,
            link_a,
            peer_a,
            "bannedroom",
            msg_type::MSG,
            "/ban bannedroom add carol",
        );
        let banned_env = make_server_envelope(
            msg_type::RESOURCE_ENVELOPE,
            peer_c,
            Some("bannedroom"),
            Some(resource_envelope_body(
                &[5u8; 8],
                "notice",
                payload_len as u64,
                digest,
                Some("utf-8"),
            )),
            None,
            None,
        );
        let actions = core.on_packet(link_c, &banned_env.encode().unwrap(), now);
        let sent = packets(&actions);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("banned from room")
        );
        assert!(!core.resource_accept_allowed(link_c, payload_len, now));
    }

    #[test]
    fn oversized_resource_notice_is_rejected_before_fanout() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "lobby", None);
        let _ = join(&mut core, link_b, peer_b, "lobby", None);
        let now = Instant::now();
        let payload = vec![b'x'; core.config.max_msg_body_bytes as usize + 1];
        let digest: [u8; 32] = Sha256::digest(&payload).into();
        let env = make_server_envelope(
            msg_type::RESOURCE_ENVELOPE,
            peer_a,
            Some("lobby"),
            Some(resource_envelope_body(
                &[6u8; 8],
                "notice",
                payload.len() as u64,
                digest,
                Some("utf-8"),
            )),
            None,
            None,
        );
        let _ = core.on_packet(link_a, &env.encode().unwrap(), now);
        assert!(core.resource_accept_allowed(link_a, payload.len(), now));
        let forwarded = core.on_resource_completed(link_a, payload, now);
        let sent = packets(&forwarded);
        assert!(sent.iter().all(|(link, _)| *link != link_b));
        assert_eq!(sent[0].1.msg_type(), Some(msg_type::ERROR));
        assert_eq!(core.stats.notices_forwarded, 0);
    }

    #[test]
    fn rehello_parts_old_rooms_and_refreshes_nickname_index() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "lobby", None);
        let _ = join(&mut core, link_b, peer_b, "lobby", None);
        let rehello = make_server_envelope(
            msg_type::HELLO,
            peer_a,
            None,
            Some(hello_body("test-client", "1.0")),
            Some("alice2"),
            None,
        );
        let actions = core.on_packet(link_a, &rehello.encode().unwrap(), Instant::now());
        let sent = packets(&actions);
        let parted = sent
            .iter()
            .find(|(link, env)| *link == link_b && env.msg_type() == Some(msg_type::PARTED))
            .expect("peer PARTED on re-HELLO");
        assert_eq!(
            parse_joined_members(parted.1.body()),
            vec![(hex::encode(peer_a), None)]
        );
        assert!(
            !core.index_by_nick.contains_key("alice"),
            "old nick index must be cleared"
        );
        assert!(
            core.index_by_nick
                .get("alice2")
                .is_some_and(|links| links.contains(&link_a))
        );
    }

    #[test]
    fn kick_and_ban_notify_remaining_members_and_clear_membership() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let (link_c, peer_c) = add_link(&mut core, 3);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = hello(&mut core, link_c, peer_c, "carol");
        for (link, peer) in [(link_a, peer_a), (link_b, peer_b), (link_c, peer_c)] {
            let _ = join(&mut core, link, peer, "lobby", None);
        }
        let actions = room_msg(
            &mut core,
            link_a,
            peer_a,
            "lobby",
            msg_type::MSG,
            "/kick lobby bob",
        );
        let sent = packets(&actions);
        assert!(sent.iter().any(|(link, env)| {
            *link == link_b
                && env.msg_type() == Some(msg_type::ERROR)
                && body_as_text(env.body()).as_deref() == Some("kicked from lobby")
        }));
        assert!(sent.iter().any(|(link, env)| {
            *link == link_c
                && env.msg_type() == Some(msg_type::PARTED)
                && parse_joined_members(env.body()).contains(&(hex::encode(peer_b), None))
        }));
        assert!(!core.sessions[&link_b].rooms.contains("lobby"));
        assert!(!core.rooms["lobby"].members.contains(&link_b));

        let actions = room_msg(
            &mut core,
            link_a,
            peer_a,
            "lobby",
            msg_type::MSG,
            "/ban lobby add carol",
        );
        let sent = packets(&actions);
        assert!(sent.iter().any(|(link, env)| {
            *link == link_c
                && env.msg_type() == Some(msg_type::ERROR)
                && body_as_text(env.body()).as_deref() == Some("banned from lobby")
        }));
        assert!(!core.sessions[&link_c].rooms.contains("lobby"));
        assert!(!core.rooms["lobby"].members.contains(&link_c));
    }

    #[test]
    fn private_room_topic_and_ban_queries_require_access() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "secret", None);
        for command in [
            "/topic secret Hidden",
            "/mode secret +p",
            "/ban secret add abababababababababababababababab",
        ] {
            let _ = room_msg(&mut core, link_a, peer_a, "secret", msg_type::MSG, command);
        }
        let topic = room_msg(
            &mut core,
            link_b,
            peer_b,
            "secret",
            msg_type::MSG,
            "/topic secret",
        );
        let sent = packets(&topic);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("room secret is private")
        );
        assert!(
            body_as_text(sent[0].1.body())
                .unwrap()
                .find("Hidden")
                .is_none()
        );
        let bans = room_msg(
            &mut core,
            link_b,
            peer_b,
            "secret",
            msg_type::MSG,
            "/ban secret list",
        );
        let sent = packets(&bans);
        assert_eq!(
            body_as_text(sent[0].1.body()).as_deref(),
            Some("room secret is private")
        );
    }

    #[test]
    fn part_removes_membership_after_room_name_limit_shrinks() {
        let mut core = test_core();
        let (link, peer) = add_link(&mut core, 1);
        let _ = hello(&mut core, link, peer, "alice");
        let long_room = "a".repeat(core.config.max_room_name_bytes as usize);
        let _ = join(&mut core, link, peer, &long_room, None);
        core.config.max_room_name_bytes = 1;
        let part = make_server_envelope(msg_type::PART, peer, Some(&long_room), None, None, None);
        let _ = core.on_packet(link, &part.encode().unwrap(), Instant::now());
        assert!(!core.sessions[&link].rooms.contains(&long_room));
        assert!(!core.rooms.contains_key(&long_room));
    }

    #[test]
    fn command_limits_reject_without_mutating_live_or_registry_state() {
        let mut core = test_core();
        let (link, peer) = add_link(&mut core, 1);
        let _ = hello(&mut core, link, peer, "alice");
        let _ = join(&mut core, link, peer, "lobby", None);
        let too_long_topic = "x".repeat(600);
        let actions = room_msg(
            &mut core,
            link,
            peer,
            "lobby",
            msg_type::MSG,
            &format!("/topic lobby {too_long_topic}"),
        );
        assert!(
            packets(&actions)
                .iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::ERROR))
        );
        assert!(core.rooms["lobby"].topic.is_none());

        let too_long_key = "k".repeat(200);
        let actions = room_msg(
            &mut core,
            link,
            peer,
            "lobby",
            msg_type::MSG,
            &format!("/mode lobby +k {too_long_key}"),
        );
        assert!(
            packets(&actions)
                .iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::ERROR))
        );
        assert!(core.rooms["lobby"].key.is_none());

        let mut full_registry = RrcHubRoomRegistry::new();
        for i in 0..super::super::rrc_hub_state::MAX_RRC_HUB_ROOMS {
            full_registry.insert(format!("filled-{i}"), RrcHubRoomConfig::default());
        }
        core.registry = full_registry;
        let actions = room_msg(
            &mut core,
            link,
            peer,
            "lobby",
            msg_type::MSG,
            "/register lobby",
        );
        assert!(
            packets(&actions)
                .iter()
                .any(|(_, env)| { body_as_text(env.body()).as_deref() == Some("too_many_rooms") })
        );
        assert!(!core.rooms["lobby"].registered);
    }

    #[test]
    fn founder_authority_does_not_consume_operator_list_capacity() {
        let mut registry = RrcHubRoomRegistry::new();
        let founder = [1u8; 16];
        let operators: Vec<String> = (1..=super::super::rrc_hub_state::MAX_RRC_HUB_HASH_LIST)
            .map(|i| format!("{i:032x}"))
            .collect();
        registry.insert(
            "full".into(),
            super::super::rrc_hub_state::RrcHubRoomConfig {
                founder: Some(hex::encode(founder)),
                operators,
                ..Default::default()
            },
        );
        let mut core = RrcHubCore::new(
            RrcHubConfig::default(),
            registry,
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        );
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "full", None);
        let _ = join(&mut core, link_b, peer_b, "full", None);
        assert_eq!(
            core.rooms["full"].ops.len(),
            super::super::rrc_hub_state::MAX_RRC_HUB_HASH_LIST
        );
        assert!(core.is_room_op("full", peer_a));
        let actions = room_msg(
            &mut core,
            link_a,
            peer_a,
            "full",
            msg_type::MSG,
            "/mode full +m",
        );
        assert!(
            packets(&actions)
                .iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::NOTICE))
        );
        let actions = room_msg(
            &mut core,
            link_a,
            peer_a,
            "full",
            msg_type::MSG,
            "/op full bob",
        );
        assert!(
            packets(&actions).iter().any(|(_, env)| {
                body_as_text(env.body()).as_deref() == Some("too_many_entries")
            })
        );
        assert!(!core.rooms["full"].ops.contains(&peer_b));
    }

    #[test]
    fn room_upsert_ban_revokes_existing_membership() {
        let mut core = test_core();
        let (link_a, peer_a) = add_link(&mut core, 1);
        let (link_b, peer_b) = add_link(&mut core, 2);
        let _ = hello(&mut core, link_a, peer_a, "alice");
        let _ = hello(&mut core, link_b, peer_b, "bob");
        let _ = join(&mut core, link_a, peer_a, "lobby", None);
        let _ = join(&mut core, link_b, peer_b, "lobby", None);
        core.upsert_registered_room(
            "lobby",
            super::super::rrc_hub_state::RrcHubRoomConfig {
                founder: Some(hex::encode(peer_a)),
                bans: vec![hex::encode(peer_b)],
                ..Default::default()
            },
        )
        .unwrap();
        assert!(!core.sessions[&link_b].rooms.contains("lobby"));
        assert!(!core.rooms["lobby"].members.contains(&link_b));
        assert!(core.rooms["lobby"].members.contains(&link_a));
    }

    #[test]
    fn nonmember_issuer_gets_topic_and_mode_confirmations() {
        let mut core = RrcHubCore::new(
            RrcHubConfig {
                trusted_identities: vec![hex::encode([1u8; 16])],
                ..RrcHubConfig::default()
            },
            RrcHubRoomRegistry::new(),
            [0x77; 16],
            Instant::now(),
            1_000_000.0,
        );
        let (issuer_link, issuer_peer) = add_link(&mut core, 1);
        let (member_link, member_peer) = add_link(&mut core, 2);
        let _ = hello(&mut core, issuer_link, issuer_peer, "op");
        let _ = hello(&mut core, member_link, member_peer, "bob");
        let _ = join(&mut core, member_link, member_peer, "lobby", None);
        for command in ["/topic lobby hello", "/mode lobby +m", "/mode lobby +o bob"] {
            let actions = room_msg(
                &mut core,
                issuer_link,
                issuer_peer,
                "lobby",
                msg_type::MSG,
                command,
            );
            let sent = packets(&actions);
            assert!(
                sent.iter().any(|(link, env)| {
                    *link == issuer_link && env.msg_type() == Some(msg_type::NOTICE)
                }),
                "{command} did not confirm to non-member issuer"
            );
            let issuer_notices = sent
                .iter()
                .filter(|(link, env)| {
                    *link == issuer_link && env.msg_type() == Some(msg_type::NOTICE)
                })
                .count();
            assert_eq!(
                issuer_notices, 1,
                "{command} duplicated issuer confirmation"
            );
        }
    }

    #[test]
    fn register_enforces_reclaimable_per_identity_room_quota() {
        let mut core = test_core();
        let (link, peer) = add_link(&mut core, 1);
        let _ = hello(&mut core, link, peer, "alice");
        let quota = super::super::rrc_hub_state::MAX_RRC_HUB_ROOMS_PER_IDENTITY;
        for i in 0..quota {
            let room = format!("room-{i}");
            let _ = join(&mut core, link, peer, &room, None);
            let actions = room_msg(
                &mut core,
                link,
                peer,
                &room,
                msg_type::MSG,
                &format!("/register {room}"),
            );
            assert!(
                packets(&actions)
                    .iter()
                    .any(|(_, env)| env.msg_type() == Some(msg_type::NOTICE))
            );
            let part = make_server_envelope(msg_type::PART, peer, Some(&room), None, None, None);
            let _ = core.on_packet(link, &part.encode().unwrap(), Instant::now());
        }
        assert_eq!(core.registry.len(), quota);

        let overflow = format!("room-{quota}");
        let _ = join(&mut core, link, peer, &overflow, None);
        let actions = room_msg(
            &mut core,
            link,
            peer,
            &overflow,
            msg_type::MSG,
            &format!("/register {overflow}"),
        );
        assert!(packets(&actions).iter().any(|(_, env)| {
            env.msg_type() == Some(msg_type::ERROR)
                && body_as_text(env.body()).as_deref() == Some("too_many_rooms")
        }));
        assert!(!core.registry.contains_key(&overflow));
        let part = make_server_envelope(msg_type::PART, peer, Some(&overflow), None, None, None);
        let _ = core.on_packet(link, &part.encode().unwrap(), Instant::now());

        let first = "room-0";
        let _ = join(&mut core, link, peer, first, None);
        let _ = room_msg(
            &mut core,
            link,
            peer,
            first,
            msg_type::MSG,
            &format!("/unregister {first}"),
        );
        assert!(!core.registry.contains_key(first));
        let _ = join(&mut core, link, peer, &overflow, None);
        let actions = room_msg(
            &mut core,
            link,
            peer,
            &overflow,
            msg_type::MSG,
            &format!("/register {overflow}"),
        );
        assert!(
            packets(&actions)
                .iter()
                .any(|(_, env)| env.msg_type() == Some(msg_type::NOTICE))
        );
        assert!(core.registry.contains_key(&overflow));
    }

    #[test]
    fn refuses_links_once_the_live_session_cap_is_reached() {
        let mut core = test_core();
        let now = Instant::now();
        for i in 0..MAX_RRC_HUB_LIVE_SESSIONS {
            let mut link = [0u8; 16];
            link[..8].copy_from_slice(&(i as u64).to_le_bytes());
            assert!(core.on_link_established(link, now).is_empty());
        }
        assert_eq!(core.sessions.len(), MAX_RRC_HUB_LIVE_SESSIONS);
        let overflow = [0xFF; 16];
        let actions = core.on_link_established(overflow, now);
        assert!(matches!(
            actions.as_slice(),
            [HubAction::CloseLink { link_id }] if *link_id == overflow
        ));
        assert!(!core.sessions.contains_key(&overflow));
        assert_eq!(core.sessions.len(), MAX_RRC_HUB_LIVE_SESSIONS);
    }

    #[test]
    fn refuses_extra_links_from_the_same_identified_peer() {
        let mut core = test_core();
        let now = Instant::now();
        let identity = [0x42; 16];
        for i in 0..MAX_RRC_HUB_SESSIONS_PER_IDENTITY {
            let mut link = [0u8; 16];
            link[0] = i as u8;
            assert!(core.on_link_established(link, now).is_empty());
            assert!(core.on_link_identified(link, identity).is_empty());
        }
        let overflow = [0xEE; 16];
        assert!(core.on_link_established(overflow, now).is_empty());
        let actions = core.on_link_identified(overflow, identity);
        assert!(actions.iter().any(|action| matches!(
            action,
            HubAction::CloseLink { link_id } if *link_id == overflow
        )));
        assert!(packets(&actions).iter().any(|(_, env)| {
            env.msg_type() == Some(msg_type::ERROR)
                && body_as_text(env.body()).as_deref() == Some("too many sessions")
        }));
    }
}
