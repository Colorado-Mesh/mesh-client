//! High-level RRC session (HELLO → WELCOME → rooms) over a persistent Link.
//!
//! Multi-hub: each connected hub gets its own spawned task (own Link, own
//! connect job, own reconnect loop) so a Connect to hub B never touches hub
//! A's link. `RrcSessionManager` is a thin router keyed by lowercase
//! `hub_dest_hash` hex; per-hub state lives in that hub's task via
//! `RrcSessionInner` (read directly for snapshots — no round trip through the
//! command channel is needed for status/rooms reads).

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use rns_identity::identity::Identity;
use rns_transport::messages::TransportMessage;
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, broadcast, mpsc, oneshot};
use tracing::{debug, warn};

use super::RrcReactionRequest;
use super::path_failover::MAX_VIA_FAILOVERS;
use super::rrc_codec::{
    RRC_IDENTITY_HASH_LEN, RRC_MSG_ID_LEN, RrcEnvelope, RrcResourceEnvelopeMeta,
    RrcWelcomeCapabilities, RrcWelcomeLimits, apply_advisory_nick, body_as_text, decode_envelope,
    encode_envelope, hello_body, msg_type, parse_joined_members, parse_resource_envelope_body,
    parse_welcome_capabilities, parse_welcome_hub_name, parse_welcome_hub_version,
    parse_welcome_limits, text_body,
};
use super::rrc_link::{
    MAX_CONCURRENT_RRC_RESOURCES, MAX_RRC_RESOURCE_BYTES, RrcLinkError, RrcLinkEvent,
    RrcLinkHandle, RrcPathFailoverState, RrcPathRefresh, is_rrc_link_proof_timeout,
    open_local_rrc_link, open_rrc_link_with_path_refresh, rrc_disconnect_should_drop_path,
    rrc_link_proof_timeout_log_fields, rrc_reconnect_hops,
};

const CLIENT_NAME: &str = "mesh-client";
const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");

const WELCOME_TIMEOUT: Duration = Duration::from_secs(20);
/// Total budget for one user-initiated initial connect (including path
/// preflight and failover retries), leaving margin under the main-process
/// HTTP proxy timeout.
pub(crate) const INITIAL_CONNECT_DEADLINE: Duration = Duration::from_secs(120);

pub(crate) fn initial_connect_deadline_from(start: tokio::time::Instant) -> tokio::time::Instant {
    start + INITIAL_CONNECT_DEADLINE
}
const RECONNECT_BASE_MS: u64 = 2_000;
const RECONNECT_MAX_MS: u64 = 30_000;
/// Soft cap on simultaneous hub sessions. Reconnecting an already-tracked hub
/// never counts as a new session, so it is exempt from this cap.
const MAX_HUB_SESSIONS: usize = 8;
/// Re-JOIN attempts after retryable send backpressure (queue full) before the
/// room is treated as parted.
const REJOIN_RETRY_MAX_ATTEMPTS: u8 = 3;
const REJOIN_RETRY_BASE_MS: u64 = 750;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RrcSessionStatus {
    Disconnected,
    Connecting,
    AwaitingWelcome,
    Active,
    Reconnecting,
}

impl RrcSessionStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Disconnected => "disconnected",
            Self::Connecting => "connecting",
            Self::AwaitingWelcome => "awaiting_welcome",
            Self::Active => "active",
            Self::Reconnecting => "reconnecting",
        }
    }
}

#[derive(Debug, Clone)]
pub struct RrcRoomState {
    pub name: String,
    pub members: Vec<(String, Option<String>)>,
}

/// One deferred re-JOIN after retryable link send backpressure.
#[derive(Debug, Clone)]
struct RejoinRetry {
    room: String,
    key: Option<String>,
    attempts: u8,
    due: Instant,
}

/// Per-hub session state, mutated by that hub's task and read directly by the
/// manager for snapshots (`Arc<Mutex<_>>` shared between the two).
struct RrcSessionInner {
    status: RrcSessionStatus,
    hub_name: Option<String>,
    hub_version: Option<String>,
    nickname: Option<String>,
    rooms: HashMap<String, RrcRoomState>,
    /// Normalized room name → optional join key retained for reconnect.
    desired_rooms: HashMap<String, Option<String>>,
    /// Wire room + join key queued after involuntary hub PARTED while still desired.
    pending_rejoins: Vec<(String, Option<String>)>,
    /// Re-JOIN backoff for retryable send backpressure (normalized room → job).
    rejoin_retries: HashMap<String, RejoinRetry>,
    last_error: Option<String>,
    identity_hash: [u8; 16],
    capabilities: RrcWelcomeCapabilities,
    limits: RrcWelcomeLimits,
    /// FIFO expectations from `T_RESOURCE_ENVELOPE` until RNS Resource completes.
    pending_resources: VecDeque<(RrcResourceEnvelopeMeta, Option<String>, Instant)>,
    /// Iface/via blocks + last route across consecutive link-proof failures.
    path_failover: RrcPathFailoverState,
}

impl RrcSessionInner {
    fn new(identity_hash: [u8; 16]) -> Self {
        Self {
            status: RrcSessionStatus::Disconnected,
            hub_name: None,
            hub_version: None,
            nickname: None,
            rooms: HashMap::new(),
            desired_rooms: HashMap::new(),
            pending_rejoins: Vec::new(),
            rejoin_retries: HashMap::new(),
            last_error: None,
            identity_hash,
            capabilities: RrcWelcomeCapabilities::default(),
            limits: RrcWelcomeLimits::default(),
            pending_resources: VecDeque::new(),
            path_failover: RrcPathFailoverState::default(),
        }
    }

    fn remember_desired_room(&mut self, room: &str, key: Option<String>) {
        let norm = normalize_room(room);
        if norm.is_empty() {
            return;
        }
        let key = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
        match self.desired_rooms.get_mut(&norm) {
            Some(existing) => {
                if key.is_some() {
                    *existing = key;
                }
            }
            None => {
                self.desired_rooms.insert(norm, key);
            }
        }
    }

    /// Queue a silent re-JOIN; dedupe by normalized room name.
    fn queue_pending_rejoin(&mut self, room: String, join_key: Option<String>) {
        let key = normalize_room(&room);
        let already_pending = self
            .pending_rejoins
            .iter()
            .any(|(pending_room, _)| normalize_room(pending_room) == key);
        if !already_pending {
            self.pending_rejoins.push((room, join_key));
        }
    }

    /// Schedule a bounded re-JOIN after retryable queue backpressure.
    /// Returns the attempt number, or `None` when the attempts are exhausted.
    fn schedule_rejoin_retry(&mut self, room: &str, join_key: Option<String>) -> Option<u8> {
        let norm = normalize_room(room);
        if norm.is_empty() || !self.desired_rooms.contains_key(&norm) {
            return None;
        }
        let now = Instant::now();
        let entry = self
            .rejoin_retries
            .entry(norm)
            .or_insert_with(|| RejoinRetry {
                room: room.trim().to_string(),
                key: join_key.clone(),
                attempts: 0,
                due: now,
            });
        entry.attempts = entry.attempts.saturating_add(1);
        if entry.attempts > REJOIN_RETRY_MAX_ATTEMPTS {
            return None;
        }
        // Keep a newer join key if one was learned while the retry was queued.
        if join_key.is_some() {
            entry.key = join_key;
        }
        entry.due = now + Duration::from_millis(REJOIN_RETRY_BASE_MS * u64::from(entry.attempts));
        Some(entry.attempts)
    }
}

/// Local Link queue backpressure is transient; a hub or protocol rejection is not.
fn rejoin_error_is_retryable(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("queue full") || lower.contains("channel closed or full")
}

fn reset_hub_metadata(g: &mut RrcSessionInner) {
    g.hub_name = None;
    g.hub_version = None;
    g.capabilities = RrcWelcomeCapabilities::default();
    g.limits = RrcWelcomeLimits::default();
    g.pending_resources.clear();
    g.path_failover.clear();
}

/// Handle to one hub's session task: a command channel for actions that must
/// run on that hub's Link, plus direct shared-state access for cheap reads.
#[derive(Clone)]
struct HubHandle {
    cmd_tx: mpsc::Sender<SessionCommand>,
    inner: Arc<Mutex<RrcSessionInner>>,
}

struct ManagerShared {
    transport_tx: mpsc::Sender<TransportMessage>,
    identity: Identity,
    event_tx: broadcast::Sender<String>,
    identity_hash: [u8; 16],
    hubs: Mutex<HashMap<String, HubHandle>>,
}

pub struct RrcSessionManager {
    shared: Arc<ManagerShared>,
}

enum SessionCommand {
    Connect {
        dest_hash: [u8; 16],
        dest_hash_hex: String,
        hops: u8,
        nickname: String,
        local_pubkey: Option<[u8; 64]>,
        deadline: Option<tokio::time::Instant>,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Disconnect {
        reply: oneshot::Sender<()>,
    },
    Join {
        room: String,
        key: Option<String>,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Part {
        room: String,
        reply: oneshot::Sender<Result<(), String>>,
    },
    SetNickname {
        nickname: String,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Send {
        /// Empty / None omits K_ROOM (hub-global slash commands).
        room: Option<String>,
        body: String,
        msg_type: u8,
        /// When set, send NOTICE with K_DST and omit K_ROOM (rrcd direct NOTICE).
        dst_identity: Option<[u8; RRC_IDENTITY_HASH_LEN]>,
        /// Reaction target `K_ID` and whether this retracts it.
        reaction: Option<([u8; RRC_MSG_ID_LEN], bool)>,
        /// Ok carries the sent envelope's `K_ID` as hex.
        reply: oneshot::Sender<Result<String, String>>,
    },
}

/// One grapheme can still be many bytes (ZWJ families, flag tags); this only bounds abuse.
const MAX_RRC_REACTION_BODY_BYTES: usize = 64;

fn parse_reaction_target(hex_str: &str) -> Result<[u8; RRC_MSG_ID_LEN], String> {
    let clean = hex_str.trim().to_lowercase();
    if clean.len() != RRC_MSG_ID_LEN * 2 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("react_to must be 16 hex characters".into());
    }
    let bytes = hex::decode(&clean).map_err(|e| e.to_string())?;
    let mut arr = [0u8; RRC_MSG_ID_LEN];
    arr.copy_from_slice(&bytes);
    Ok(arr)
}

impl RrcSessionManager {
    pub fn spawn(
        transport_tx: mpsc::Sender<TransportMessage>,
        identity: Identity,
        event_tx: broadcast::Sender<String>,
    ) -> Self {
        let identity_hash = identity.hash;
        let shared = Arc::new(ManagerShared {
            transport_tx,
            identity,
            event_tx,
            identity_hash,
            hubs: Mutex::new(HashMap::new()),
        });
        Self { shared }
    }

    /// `{ "sessions": [ {status, hub_dest_hash, hub_name, identity_hash,
    /// nickname, rooms, error, capabilities}, ... ], "identity_hash": "..." }`
    pub async fn status_snapshot(&self) -> serde_json::Value {
        let hubs = self.shared.hubs.lock().await;
        let mut sessions = Vec::with_capacity(hubs.len());
        for (hex, handle) in hubs.iter() {
            let g = handle.inner.lock().await;
            sessions.push(session_json(hex, &g));
        }
        json!({
            "sessions": sessions,
            "identity_hash": hex::encode(self.shared.identity_hash),
        })
    }

    /// `hub_dest_hash = None` aggregates every hub's rooms with a `"hub"`
    /// field; `Some(hex)` returns that hub's rooms alone (unchanged shape).
    pub async fn rooms_snapshot(&self, hub_dest_hash: Option<&str>) -> serde_json::Value {
        if let Some(hex) = normalize_hex(hub_dest_hash) {
            let Some(handle) = self.get_handle(&hex).await else {
                return json!({ "rooms": [] });
            };
            let g = handle.inner.lock().await;
            json!({ "rooms": rooms_json(&g.rooms) })
        } else {
            let hubs = self.shared.hubs.lock().await;
            let mut rooms = Vec::new();
            for (hex, handle) in hubs.iter() {
                let g = handle.inner.lock().await;
                for r in g.rooms.values() {
                    rooms.push(json!({
                        "hub": hex,
                        "name": r.name,
                        "member_count": r.members.len(),
                        "members": members_json(&r.members),
                    }));
                }
            }
            json!({ "rooms": rooms })
        }
    }

    /// Connects to a hub. Reconnecting an already-tracked hub (connecting,
    /// active, or reconnecting) routes to that hub's existing task and never
    /// consumes a new slot; a brand-new hub is rejected once
    /// `MAX_HUB_SESSIONS` are tracked.
    pub async fn connect(
        &self,
        dest_hash: [u8; 16],
        dest_hash_hex: String,
        hops: u8,
        nickname: String,
        deadline: Option<tokio::time::Instant>,
    ) -> Result<(), String> {
        self.connect_with_pubkey(dest_hash, dest_hash_hex, hops, nickname, None, deadline)
            .await
    }

    /// Connect to a locally hosted hub using its known identity public key.
    pub async fn connect_local(
        &self,
        dest_hash: [u8; 16],
        dest_hash_hex: String,
        local_pubkey: [u8; 64],
        nickname: String,
    ) -> Result<(), String> {
        self.connect_with_pubkey(
            dest_hash,
            dest_hash_hex,
            0,
            nickname,
            Some(local_pubkey),
            None,
        )
        .await
    }

    async fn connect_with_pubkey(
        &self,
        dest_hash: [u8; 16],
        dest_hash_hex: String,
        hops: u8,
        nickname: String,
        local_pubkey: Option<[u8; 64]>,
        deadline: Option<tokio::time::Instant>,
    ) -> Result<(), String> {
        let hex_key = dest_hash_hex.trim().to_lowercase();
        let handle = {
            let mut hubs = self.shared.hubs.lock().await;
            if let Some(existing) = hubs.get(&hex_key) {
                existing.clone()
            } else {
                if hubs.len() >= MAX_HUB_SESSIONS {
                    return Err(format!(
                        "max_hubs: maximum of {MAX_HUB_SESSIONS} RRC hubs connected"
                    ));
                }
                let inner = Arc::new(Mutex::new(RrcSessionInner::new(self.shared.identity_hash)));
                let (cmd_tx, cmd_rx) = mpsc::channel(32);
                let handle = HubHandle {
                    cmd_tx,
                    inner: inner.clone(),
                };
                hubs.insert(hex_key.clone(), handle.clone());
                let shared = Arc::clone(&self.shared);
                let hex_for_task = hex_key.clone();
                tokio::spawn(async move {
                    session_loop(shared, hex_for_task, inner, cmd_rx).await;
                });
                handle
            }
        };
        let (reply, rx) = oneshot::channel();
        handle
            .cmd_tx
            .send(SessionCommand::Connect {
                dest_hash,
                dest_hash_hex: hex_key,
                hops,
                nickname,
                local_pubkey,
                deadline,
                reply,
            })
            .await
            .map_err(|_| "rrc session task stopped".to_string())?;
        rx.await
            .map_err(|_| "rrc session task stopped".to_string())?
    }

    /// `None` (or empty) tears down every tracked hub session; `Some(hex)`
    /// tears down only that hub. Either way the hub's task frees its slot.
    pub async fn disconnect(&self, dest_hash_hex: Option<&str>) {
        let targets: Vec<(String, HubHandle)> = if let Some(hex) = normalize_hex(dest_hash_hex) {
            let hubs = self.shared.hubs.lock().await;
            hubs.get(&hex)
                .cloned()
                .map(|h| (hex, h))
                .into_iter()
                .collect()
        } else {
            let hubs = self.shared.hubs.lock().await;
            hubs.iter()
                .map(|(hex, h)| (hex.clone(), h.clone()))
                .collect()
        };
        for (hex, handle) in targets {
            let (reply, rx) = oneshot::channel();
            if handle
                .cmd_tx
                .send(SessionCommand::Disconnect { reply })
                .await
                .is_ok()
            {
                let _ = rx.await;
            } else {
                // Dead command channel — free the slot so it cannot zombie-cap.
                self.shared.hubs.lock().await.remove(&hex);
            }
        }
    }

    pub async fn join(
        &self,
        hub_dest_hash: &str,
        room: String,
        key: Option<String>,
    ) -> Result<(), String> {
        let handle = self.require_handle(hub_dest_hash).await?;
        let (reply, rx) = oneshot::channel();
        handle
            .cmd_tx
            .send(SessionCommand::Join { room, key, reply })
            .await
            .map_err(|_| "rrc session task stopped".to_string())?;
        rx.await
            .map_err(|_| "rrc session task stopped".to_string())?
    }

    pub async fn part(&self, hub_dest_hash: &str, room: String) -> Result<(), String> {
        let handle = self.require_handle(hub_dest_hash).await?;
        let (reply, rx) = oneshot::channel();
        handle
            .cmd_tx
            .send(SessionCommand::Part { room, reply })
            .await
            .map_err(|_| "rrc session task stopped".to_string())?;
        rx.await
            .map_err(|_| "rrc session task stopped".to_string())?
    }

    /// `hub_dest_hash = None` sets the nickname on every tracked hub (used
    /// for the next HELLO / reconnect on each); `Some(hex)` targets one hub.
    pub async fn set_nickname(
        &self,
        hub_dest_hash: Option<&str>,
        nickname: String,
    ) -> Result<(), String> {
        let nick = nickname.trim().to_string();
        if nick.is_empty() {
            return Err("nickname must not be empty".into());
        }
        let targets: Vec<HubHandle> = match normalize_hex(hub_dest_hash) {
            Some(hex) => vec![self.require_handle(&hex).await?],
            None => self.shared.hubs.lock().await.values().cloned().collect(),
        };
        let mut last_err: Option<String> = None;
        for handle in targets {
            let (reply, rx) = oneshot::channel();
            if handle
                .cmd_tx
                .send(SessionCommand::SetNickname {
                    nickname: nick.clone(),
                    reply,
                })
                .await
                .is_err()
            {
                last_err = Some("rrc session task stopped".into());
                continue;
            }
            match rx.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => last_err = Some(e),
                Err(_) => last_err = Some("rrc session task stopped".into()),
            }
        }
        match last_err {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    /// Sends one chat line and returns its `K_ID` as hex.
    pub async fn send_chat(
        &self,
        hub_dest_hash: &str,
        room: Option<String>,
        body: String,
        kind: &str,
        dst_hash_hex: Option<&str>,
        reaction: Option<&RrcReactionRequest>,
    ) -> Result<String, String> {
        let handle = self.require_handle(hub_dest_hash).await?;
        let dst_identity = if let Some(hex_str) = dst_hash_hex {
            let clean = hex_str.trim().to_lowercase();
            if clean.len() != 32 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err("dst_hash must be 32 hex characters".into());
            }
            let bytes = hex::decode(&clean).map_err(|e| e.to_string())?;
            let mut arr = [0u8; RRC_IDENTITY_HASH_LEN];
            arr.copy_from_slice(&bytes);
            Some(arr)
        } else {
            None
        };
        let msg_type = if dst_identity.is_some() {
            msg_type::NOTICE
        } else {
            match kind {
                "notice" => msg_type::NOTICE,
                "action" => msg_type::ACTION,
                _ => msg_type::MSG,
            }
        };
        let reaction = match reaction {
            Some(req) => {
                // Room reactions ride MSG (spec §2); a direct NOTICE carries them in DMs.
                if msg_type != msg_type::MSG && dst_identity.is_none() {
                    return Err("reactions must be sent as msg".into());
                }
                if body.trim().is_empty() || body.len() > MAX_RRC_REACTION_BODY_BYTES {
                    return Err("reaction body must be one emoji".into());
                }
                Some((parse_reaction_target(&req.target_hex)?, req.retract))
            }
            None => None,
        };
        let (reply, rx) = oneshot::channel();
        handle
            .cmd_tx
            .send(SessionCommand::Send {
                room: if dst_identity.is_some() { None } else { room },
                body,
                msg_type,
                dst_identity,
                reaction,
                reply,
            })
            .await
            .map_err(|_| "rrc session task stopped".to_string())?;
        rx.await
            .map_err(|_| "rrc session task stopped".to_string())?
    }

    async fn get_handle(&self, hub_dest_hash: &str) -> Option<HubHandle> {
        let hex = hub_dest_hash.trim().to_lowercase();
        self.shared.hubs.lock().await.get(&hex).cloned()
    }

    async fn require_handle(&self, hub_dest_hash: &str) -> Result<HubHandle, String> {
        self.get_handle(hub_dest_hash).await.ok_or_else(|| {
            format!(
                "no active rrc session for hub {}",
                hub_dest_hash.trim().to_lowercase()
            )
        })
    }
}

fn normalize_hex(hub_dest_hash: Option<&str>) -> Option<String> {
    hub_dest_hash
        .map(|h| h.trim().to_lowercase())
        .filter(|h| !h.is_empty())
}

fn members_json(members: &[(String, Option<String>)]) -> Vec<serde_json::Value> {
    members
        .iter()
        .map(|(h, n)| {
            json!({
                "identity_hash": h,
                "nickname": n,
            })
        })
        .collect()
}

fn rooms_json(rooms: &HashMap<String, RrcRoomState>) -> Vec<serde_json::Value> {
    rooms
        .values()
        .map(|r| {
            json!({
                "name": r.name,
                "member_count": r.members.len(),
                "members": members_json(&r.members),
            })
        })
        .collect()
}

fn session_json(hex: &str, g: &RrcSessionInner) -> serde_json::Value {
    json!({
        "status": g.status.as_str(),
        "hub_dest_hash": hex,
        "hub_name": g.hub_name,
        "hub_version": g.hub_version,
        "identity_hash": hex::encode(g.identity_hash),
        "nickname": g.nickname,
        "rooms": rooms_json(&g.rooms),
        "error": g.last_error,
        "capabilities": {
            "direct_notice": g.capabilities.direct_notice,
            "action": g.capabilities.action,
            "resource_envelope": g.capabilities.resource_envelope,
        },
        "limits": {
            "max_nick_bytes": g.limits.max_nick_bytes,
            "max_room_name_bytes": g.limits.max_room_name_bytes,
            "max_msg_body_bytes": g.limits.max_msg_body_bytes,
            "max_rooms_per_session": g.limits.max_rooms_per_session,
            "rate_limit_msgs_per_minute": g.limits.rate_limit_msgs_per_minute,
        },
    })
}

type RrcEstablishResult = Result<(RrcLinkHandle, u8), RrcEstablishError>;

#[derive(Debug, Clone)]
struct RrcEstablishError {
    message: String,
    proof_timeout: bool,
}

impl From<String> for RrcEstablishError {
    fn from(message: String) -> Self {
        Self {
            message,
            proof_timeout: false,
        }
    }
}

impl From<&str> for RrcEstablishError {
    fn from(message: &str) -> Self {
        Self {
            message: message.to_string(),
            proof_timeout: false,
        }
    }
}

impl std::fmt::Display for RrcEstablishError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// (destination, hex, hops, nickname, local hub public key when connecting locally).
type RrcReconnectIntent = ([u8; 16], String, u8, String, Option<[u8; 64]>);

/// In-flight establish (user connect or auto-reconnect). Dropping cancels the
/// future so Disconnect / a new Connect can run without waiting for WELCOME.
struct ConnectJob {
    fut: Pin<Box<dyn Future<Output = RrcEstablishResult> + Send>>,
    reply: Option<oneshot::Sender<Result<(), String>>>,
    dest_hash: [u8; 16],
    dest_hash_hex: String,
    hops: u8,
    nickname: String,
    local_pubkey: Option<[u8; 64]>,
    deadline: Option<tokio::time::Instant>,
}

fn cancel_connect_job(job: &mut Option<ConnectJob>) {
    if let Some(prev) = job.take()
        && let Some(reply) = prev.reply
    {
        let _ = reply.send(Err("cancelled".into()));
    }
    // Dropping `fut` aborts establish_session. If a link was already open,
    // dropping RrcLinkHandle closes the LinkSession (cmd channel drop → close).
    // Mid-handshake cleanup is owned by LinkSession / link_endpoint guards.
}

#[allow(clippy::too_many_arguments)] // connect job bundles transport + session state for one spawn site
fn spawn_connect_job(
    transport_tx: mpsc::Sender<TransportMessage>,
    identity: Identity,
    inner: Arc<Mutex<RrcSessionInner>>,
    event_tx: broadcast::Sender<String>,
    dest_hash: [u8; 16],
    dest_hash_hex: String,
    hops: u8,
    nickname: String,
    delay_ms: u64,
    path_refresh: RrcPathRefresh,
    local_pubkey: Option<[u8; 64]>,
    reply: Option<oneshot::Sender<Result<(), String>>>,
    deadline: Option<tokio::time::Instant>,
) -> ConnectJob {
    let hex_for_fut = dest_hash_hex.clone();
    let nick_for_fut = nickname.clone();
    ConnectJob {
        fut: Box::pin(async move {
            if delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }
            {
                let mut g = inner.lock().await;
                g.status = RrcSessionStatus::Connecting;
            }
            let establish = establish_session(
                &transport_tx,
                identity,
                &inner,
                &event_tx,
                dest_hash,
                &hex_for_fut,
                hops,
                &nick_for_fut,
                path_refresh,
                local_pubkey,
            );
            match deadline {
                Some(deadline) => match tokio::time::timeout_at(deadline, establish).await {
                    Ok(result) => result,
                    Err(_) => Err(RrcEstablishError {
                        message: "timed out waiting for RRC connect".into(),
                        proof_timeout: false,
                    }),
                },
                None => establish.await,
            }
        }),
        reply,
        dest_hash,
        dest_hash_hex,
        hops,
        nickname,
        local_pubkey,
        deadline,
    }
}

/// Owns one hub's Link lifecycle end to end: connect, HELLO/WELCOME,
/// room (re)join, auto-reconnect with backoff, and teardown. Runs until this
/// hub receives an explicit Disconnect, at which point it removes itself
/// from `shared.hubs` (freeing its `MAX_HUB_SESSIONS` slot) and returns.
async fn session_loop(
    shared: Arc<ManagerShared>,
    hex: String,
    inner: Arc<Mutex<RrcSessionInner>>,
    mut cmd_rx: mpsc::Receiver<SessionCommand>,
) {
    let transport_tx = shared.transport_tx.clone();
    let identity = shared.identity.clone();
    let event_tx = shared.event_tx.clone();

    let mut link: Option<RrcLinkHandle> = None;
    let mut reconnect_intent: Option<RrcReconnectIntent> = None;
    let mut backoff_ms = RECONNECT_BASE_MS;
    let mut connect_job: Option<ConnectJob> = None;
    let mut terminate = false;

    loop {
        // Recompute the next deferred re-JOIN deadline each iteration; `None`
        // parks the branch until a retry is scheduled. While disconnected,
        // drop deferred jobs and rely on reconnect replaying `desired_rooms`.
        let next_rejoin_retry = if link.is_some() {
            let g = inner.lock().await;
            g.rejoin_retries.values().map(|retry| retry.due).min()
        } else {
            inner.lock().await.rejoin_retries.clear();
            None
        };
        tokio::select! {
            cmd = cmd_rx.recv() => {
                let Some(cmd) = cmd else {
                    // Sender side (HubHandle) dropped without an explicit
                    // Disconnect — should not happen while tracked, but clean
                    // up defensively so the slot isn't leaked.
                    shared.hubs.lock().await.remove(&hex);
                    break;
                };
                match cmd {
                    SessionCommand::Connect {
                        dest_hash,
                        dest_hash_hex,
                        hops,
                        nickname,
                        local_pubkey,
                        deadline,
                        reply,
                    } => {
                        cancel_connect_job(&mut connect_job);
                        if let Some(existing) = link.take() {
                            existing.close().await;
                        }
                        reconnect_intent = None;
                        backoff_ms = RECONNECT_BASE_MS;
                        {
                            let mut g = inner.lock().await;
                            g.status = RrcSessionStatus::Connecting;
                            g.nickname = Some(nickname.clone());
                            g.rooms.clear();
                            g.desired_rooms.clear();
                            g.pending_rejoins.clear();
                            g.rejoin_retries.clear();
                            g.last_error = None;
                            reset_hub_metadata(&mut g);
                        }
                        emit(
                            &event_tx,
                            "rrc.connected",
                            json!({
                                "hub_dest_hash": dest_hash_hex,
                                "status": "connecting",
                            }),
                        );
                        let deadline = deadline.or_else(|| {
                            local_pubkey
                                .is_none()
                                .then(|| initial_connect_deadline_from(tokio::time::Instant::now()))
                        });
                        connect_job = Some(spawn_connect_job(
                            transport_tx.clone(),
                            identity.clone(),
                            Arc::clone(&inner),
                            event_tx.clone(),
                            dest_hash,
                            dest_hash_hex,
                            hops,
                            nickname,
                            0,
                            RrcPathRefresh::Refresh,
                            local_pubkey,
                            Some(reply),
                            deadline,
                        ));
                    }
                    SessionCommand::Disconnect { reply } => {
                        cancel_connect_job(&mut connect_job);
                        reconnect_intent = None;
                        backoff_ms = RECONNECT_BASE_MS;
                        if let Some(existing) = link.take() {
                            existing.close().await;
                        }
                        {
                            let mut g = inner.lock().await;
                            g.status = RrcSessionStatus::Disconnected;
                            g.rooms.clear();
                            g.desired_rooms.clear();
                            g.pending_rejoins.clear();
                            g.rejoin_retries.clear();
                            reset_hub_metadata(&mut g);
                        }
                        emit(
                            &event_tx,
                            "rrc.disconnected",
                            json!({
                                "hub_dest_hash": hex,
                                "reason": "local_disconnect",
                                "will_reconnect": false,
                            }),
                        );
                        let _ = reply.send(());
                        terminate = true;
                    }
                    SessionCommand::Join { room, key, reply } => {
                        let join_key = key.clone();
                        let result = send_room_control(
                            &mut link,
                            &inner,
                            Some(room.clone()),
                            msg_type::JOIN,
                            key,
                        )
                        .await;
                        if result.is_ok() {
                            let mut g = inner.lock().await;
                            g.remember_desired_room(&room, join_key);
                            // A fresh join supersedes any deferred retry (and its key).
                            g.rejoin_retries.remove(&normalize_room(&room));
                        }
                        let _ = reply.send(result);
                    }
                    SessionCommand::Part { room, reply } => {
                        let result = send_room_control(
                            &mut link,
                            &inner,
                            Some(room.clone()),
                            msg_type::PART,
                            None,
                        )
                        .await;
                        if result.is_ok() {
                            let key = normalize_room(&room);
                            let mut g = inner.lock().await;
                            g.desired_rooms.remove(&key);
                            g.rooms.remove(&key);
                        }
                        let _ = reply.send(result);
                    }
                    SessionCommand::SetNickname { nickname, reply } => {
                        let result = {
                            let mut g = inner.lock().await;
                            let nick = nickname.trim().to_string();
                            if nick.is_empty() {
                                Err("nickname must not be empty".into())
                            } else if g
                                .limits
                                .max_nick_bytes
                                .is_some_and(|max| nick.len() as u64 > max)
                            {
                                Err(format!(
                                    "nickname exceeds hub limit ({} bytes)",
                                    g.limits.max_nick_bytes.unwrap_or(0)
                                ))
                            } else {
                                g.nickname = Some(nick.clone());
                                // Keep reconnect HELLO in sync with the live nickname.
                                if let Some((_, _, _, intent_nick, _)) = reconnect_intent.as_mut() {
                                    *intent_nick = nick;
                                }
                                Ok(())
                            }
                        };
                        let _ = reply.send(result);
                    }
                    SessionCommand::Send {
                        room,
                        body,
                        msg_type,
                        dst_identity,
                        reaction,
                        reply,
                    } => {
                        let result = send_envelope(
                            &mut link,
                            &inner,
                            room,
                            msg_type,
                            Some(body),
                            dst_identity,
                            reaction,
                        )
                        .await;
                        let _ = reply.send(result);
                    }
                }
            }
            result = async {
                match connect_job.as_mut() {
                    Some(job) => job.fut.as_mut().await,
                    None => std::future::pending().await,
                }
            } => {
                let Some(job) = connect_job.take() else { continue };
                let ConnectJob {
                    reply,
                    dest_hash,
                    dest_hash_hex,
                    hops: job_hops,
                    nickname,
                    local_pubkey,
                    deadline,
                    ..
                } = job;
                match result {
                    Ok((handle, resolved_hops)) => {
                        link = Some(handle);
                        let hub_hex = dest_hash_hex.clone();
                        {
                            let mut g = inner.lock().await;
                            g.path_failover.clear();
                        }
                        reconnect_intent = Some((
                            dest_hash,
                            dest_hash_hex,
                            resolved_hops,
                            nickname.clone(),
                            local_pubkey,
                        ));
                        backoff_ms = RECONNECT_BASE_MS;
                        // Re-join desired rooms after welcome (reconnect path).
                        let rooms: Vec<(String, Option<String>)> = {
                            let g = inner.lock().await;
                            g.desired_rooms
                                .iter()
                                .map(|(room, key)| (room.clone(), key.clone()))
                                .collect()
                        };
                        for (room, key) in rooms {
                            let rejoin = send_room_control(
                                &mut link,
                                &inner,
                                Some(room.clone()),
                                msg_type::JOIN,
                                key,
                            )
                            .await;
                            if let Err(e) = rejoin {
                                handle_rejoin_failure(
                                    &inner,
                                    &event_tx,
                                    &hub_hex,
                                    &room,
                                    &e,
                                )
                                .await;
                            }
                        }
                        if let Some(reply) = reply {
                            let _ = reply.send(Ok(()));
                        }
                    }
                    Err(e) => {
                        let message = e.message.clone();
                        let proof_timeout = e.proof_timeout;
                        let is_user_connect = reply.is_some();
                        let has_reconnect_intent = reconnect_intent.is_some();
                        let failover_rounds = {
                            let g = inner.lock().await;
                            g.path_failover.rounds
                        };
                        // Initial Connect starts on the cached Refresh path.
                        // A proof timeout there means that route is stale; keep
                        // the HTTP connect pending and retry with DropAndRefresh
                        // failover while the failover budget allows.
                        let retry_initial_failover = is_user_connect
                            && !has_reconnect_intent
                            && local_pubkey.is_none()
                            && proof_timeout
                            && failover_rounds < MAX_VIA_FAILOVERS;
                        if retry_initial_failover {
                            let retry_hops = {
                                let g = inner.lock().await;
                                rrc_reconnect_hops(
                                    job_hops,
                                    g.path_failover.last_route.as_ref(),
                                )
                            };
                            debug!(
                                target: "rrc",
                                hub = %dest_hash_hex,
                                hops = retry_hops,
                                "rrc initial connect proof timeout; retrying with path failover"
                            );
                            connect_job = Some(spawn_connect_job(
                                transport_tx.clone(),
                                identity.clone(),
                                Arc::clone(&inner),
                                event_tx.clone(),
                                dest_hash,
                                dest_hash_hex,
                                retry_hops,
                                nickname,
                                0,
                                RrcPathRefresh::InitialDropAndRefresh,
                                local_pubkey,
                                reply,
                                deadline,
                            ));
                            continue;
                        }
                        let should_retry =
                            !is_user_connect && has_reconnect_intent;
                        {
                            let mut g = inner.lock().await;
                            if should_retry {
                                g.status = RrcSessionStatus::Reconnecting;
                            } else {
                                g.status = RrcSessionStatus::Disconnected;
                            }
                            g.last_error = Some(message.clone());
                        }
                        emit(
                            &event_tx,
                            "rrc.error",
                            json!({ "message": message, "hub_dest_hash": dest_hash_hex }),
                        );
                        emit(
                            &event_tx,
                            "rrc.disconnected",
                            json!({
                                "hub_dest_hash": dest_hash_hex,
                                "reason": message,
                                "will_reconnect": should_retry,
                            }),
                        );
                        if let Some(reply) = reply {
                            let _ = reply.send(Err(message));
                        } else if should_retry {
                            warn!(
                                target: "rrc",
                                hub = %dest_hash_hex,
                                "rrc reconnect failed; scheduling retry"
                            );
                        }
                        if should_retry {
                            if let Some((
                                retry_dest,
                                retry_hex,
                                retry_hops,
                                intent_nick,
                                local_pubkey,
                            )) = reconnect_intent.clone()
                            {
                                let nickname = resolve_reconnect_nickname(
                                    &inner,
                                    &intent_nick,
                                )
                                .await;
                                let hops = {
                                    let g = inner.lock().await;
                                    rrc_reconnect_hops(
                                        retry_hops,
                                        g.path_failover.last_route.as_ref(),
                                    )
                                };
                                reconnect_intent = Some((
                                    retry_dest,
                                    retry_hex.clone(),
                                    hops,
                                    intent_nick.clone(),
                                    local_pubkey,
                                ));
                                let delay = backoff_ms;
                                debug!(
                                    target: "rrc",
                                    hops,
                                    "rrc reconnecting to {retry_hex} in {delay}ms after failure"
                                );
                                backoff_ms =
                                    (backoff_ms.saturating_mul(2)).min(RECONNECT_MAX_MS);
                                connect_job = Some(spawn_connect_job(
                                    transport_tx.clone(),
                                    identity.clone(),
                                    Arc::clone(&inner),
                                    event_tx.clone(),
                                    retry_dest,
                                    retry_hex,
                                    hops,
                                    nickname,
                                    delay,
                                    RrcPathRefresh::DropAndRefresh,
                                    local_pubkey,
                                    None,
                                    None,
                                ));
                            }
                        } else if is_user_connect {
                            // Initial connect failed — free the hub slot so
                            // failed hubs cannot exhaust MAX_HUB_SESSIONS.
                            terminate = true;
                        }
                    }
                }
            }
            ev = async {
                match link.as_mut() {
                    Some(l) => l.event_rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                match ev {
                    Some(RrcLinkEvent::Data(bytes)) => {
                        if let Some(reply) =
                            handle_inbound(&inner, &event_tx, &hex, &bytes).await
                            && let Some(handle) = link.as_ref() {
                                match encode_envelope(&reply) {
                                    Ok(out) => {
                                        if let Err(e) = handle.send(out).await {
                                            warn!("rrc PONG send failed: {e}");
                                        }
                                    }
                                    Err(e) => {
                                        warn!("rrc PONG encode failed: {e}");
                                    }
                                }
                            }
                        // True self-PARTED while room still desired (e.g. multi-link
                        // edge case) — re-JOIN without emitting rrc.room.parted.
                        let rejoins = {
                            let mut g = inner.lock().await;
                            std::mem::take(&mut g.pending_rejoins)
                        };
                        for (room, key) in rejoins {
                            let rejoin = send_room_control(
                                &mut link,
                                &inner,
                                Some(room.clone()),
                                msg_type::JOIN,
                                key,
                            )
                            .await;
                            if let Err(e) = rejoin {
                                handle_rejoin_failure(&inner, &event_tx, &hex, &room, &e).await;
                            }
                        }
                    }
                    Some(RrcLinkEvent::ResourcePayload { data }) => {
                        dispatch_resource_payload(&inner, &event_tx, &hex, data).await;
                    }
                    Some(RrcLinkEvent::Closed { reason }) => {
                        link = None;
                        let should_reconnect =
                            reconnect_intent.is_some() && connect_job.is_none();
                        {
                            let mut g = inner.lock().await;
                            if should_reconnect {
                                g.status = RrcSessionStatus::Reconnecting;
                            } else if connect_job.is_none() {
                                g.status = RrcSessionStatus::Disconnected;
                                g.rooms.clear();
                                g.rejoin_retries.clear();
                            }
                            g.last_error = Some(reason.clone());
                        }
                        emit(
                            &event_tx,
                            "rrc.disconnected",
                            json!({
                                "hub_dest_hash": hex,
                                "reason": reason,
                                "will_reconnect": should_reconnect,
                            }),
                        );
                        if should_reconnect
                            && let Some((
                                dest_hash,
                                dest_hash_hex,
                                hops,
                                intent_nick,
                                local_pubkey,
                            )) = reconnect_intent.clone()
                            {
                                let nickname =
                                    resolve_reconnect_nickname(&inner, &intent_nick).await;
                                let delay = backoff_ms;
                                let path_refresh = if rrc_disconnect_should_drop_path(&reason) {
                                    RrcPathRefresh::DropAndRefresh
                                } else {
                                    RrcPathRefresh::Refresh
                                };
                                debug!(
                                    reason = %reason,
                                    ?path_refresh,
                                    "rrc reconnecting to {dest_hash_hex} in {delay}ms"
                                );
                                backoff_ms =
                                    (backoff_ms.saturating_mul(2)).min(RECONNECT_MAX_MS);
                                connect_job = Some(spawn_connect_job(
                                    transport_tx.clone(),
                                    identity.clone(),
                                    Arc::clone(&inner),
                                    event_tx.clone(),
                                    dest_hash,
                                    dest_hash_hex,
                                    hops,
                                    nickname,
                                    delay,
                                    path_refresh,
                                    local_pubkey,
                                    None,
                                    None,
                                ));
                            }
                    }
                    None => {
                        // Event channel ended without Closed (task drop / channel close).
                        // Treat like an unintended link death so the UI is not left Active.
                        link = None;
                        let reason = "link_ended".to_string();
                        let should_reconnect =
                            reconnect_intent.is_some() && connect_job.is_none();
                        {
                            let mut g = inner.lock().await;
                            if should_reconnect {
                                g.status = RrcSessionStatus::Reconnecting;
                            } else if connect_job.is_none() {
                                g.status = RrcSessionStatus::Disconnected;
                                g.rooms.clear();
                                g.rejoin_retries.clear();
                            }
                            g.last_error = Some(reason.clone());
                        }
                        emit(
                            &event_tx,
                            "rrc.disconnected",
                            json!({
                                "hub_dest_hash": hex,
                                "reason": reason,
                                "will_reconnect": should_reconnect,
                            }),
                        );
                        if should_reconnect
                            && let Some((
                                dest_hash,
                                dest_hash_hex,
                                hops,
                                intent_nick,
                                local_pubkey,
                            )) = reconnect_intent.clone()
                            {
                                let nickname =
                                    resolve_reconnect_nickname(&inner, &intent_nick).await;
                                let delay = backoff_ms;
                                let path_refresh = if rrc_disconnect_should_drop_path(&reason) {
                                    RrcPathRefresh::DropAndRefresh
                                } else {
                                    RrcPathRefresh::Refresh
                                };
                                debug!(
                                    reason = %reason,
                                    ?path_refresh,
                                    "rrc reconnecting to {dest_hash_hex} in {delay}ms after link_ended"
                                );
                                backoff_ms =
                                    (backoff_ms.saturating_mul(2)).min(RECONNECT_MAX_MS);
                                connect_job = Some(spawn_connect_job(
                                    transport_tx.clone(),
                                    identity.clone(),
                                    Arc::clone(&inner),
                                    event_tx.clone(),
                                    dest_hash,
                                    dest_hash_hex,
                                    hops,
                                    nickname,
                                    delay,
                                    path_refresh,
                                    local_pubkey,
                                    None,
                                    None,
                                ));
                            }
                    }
                }
            }
            () = async {
                match next_rejoin_retry {
                    Some(due) => {
                        tokio::time::sleep_until(tokio::time::Instant::from_std(due)).await;
                    }
                    None => std::future::pending::<()>().await,
                }
            } => {
                retry_due_rejoins(&mut link, &inner, &event_tx, &hex).await;
            }
        }

        if terminate {
            shared.hubs.lock().await.remove(&hex);
            break;
        }
    }
}

#[allow(clippy::too_many_arguments)] // handshake needs transport, identity, and hub metadata together
async fn establish_session(
    transport_tx: &mpsc::Sender<TransportMessage>,
    identity: Identity,
    inner: &Arc<Mutex<RrcSessionInner>>,
    event_tx: &broadcast::Sender<String>,
    dest_hash: [u8; 16],
    dest_hash_hex: &str,
    hops: u8,
    nickname: &str,
    path_refresh: RrcPathRefresh,
    local_pubkey: Option<[u8; 64]>,
) -> Result<(RrcLinkHandle, u8), RrcEstablishError> {
    let mut failover = {
        let g = inner.lock().await;
        g.path_failover.clone()
    };
    let open = if let Some(pubkey) = local_pubkey {
        open_local_rrc_link(transport_tx.clone(), identity, dest_hash, pubkey).await
    } else {
        open_rrc_link_with_path_refresh(
            transport_tx.clone(),
            identity,
            dest_hash,
            hops,
            path_refresh,
            &mut failover,
        )
        .await
    };
    {
        let mut g = inner.lock().await;
        g.path_failover = failover.clone();
    }
    let (mut handle, route) = match open {
        Ok(pair) => pair,
        Err(e) => {
            let proof_timeout = is_rrc_link_proof_timeout(&e);
            if proof_timeout {
                // The first Refresh attempt starts a failover cycle; only a
                // retried DropAndRefresh proof failure consumes a failover round.
                if path_refresh.is_drop_and_refresh() {
                    let mut g = inner.lock().await;
                    if g.path_failover.rounds < MAX_VIA_FAILOVERS {
                        g.path_failover.rounds = g.path_failover.rounds.saturating_add(1);
                    }
                }
                warn!(
                    target: "rrc",
                    "{}",
                    rrc_link_proof_timeout_log_fields(
                        dest_hash_hex,
                        failover.last_route.as_ref(),
                        path_refresh,
                    )
                );
            }
            return Err(RrcEstablishError {
                message: e.to_string(),
                proof_timeout,
            });
        }
    };
    let hops = rrc_reconnect_hops(hops, Some(&route));

    {
        let mut g = inner.lock().await;
        g.status = RrcSessionStatus::AwaitingWelcome;
    }

    let hello = {
        let g = inner.lock().await;
        RrcEnvelope::new(
            msg_type::HELLO,
            g.identity_hash,
            None,
            Some(hello_body(CLIENT_NAME, CLIENT_VERSION)),
            Some(nickname.to_string()),
        )
    };
    let hello_bytes = encode_envelope(&hello).map_err(|e| e.to_string())?;
    handle
        .send(hello_bytes)
        .await
        .map_err(|e: RrcLinkError| e.to_string())?;

    let deadline = tokio::time::Instant::now() + WELCOME_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            handle.close().await;
            return Err("timed out waiting for WELCOME".into());
        }
        match tokio::time::timeout(remaining, handle.event_rx.recv()).await {
            Ok(Some(RrcLinkEvent::Data(bytes))) => {
                let Ok(env) = decode_envelope(&bytes) else {
                    continue;
                };
                if env.msg_type == msg_type::WELCOME {
                    let hub_name = parse_welcome_hub_name(env.body.as_ref());
                    let hub_version = parse_welcome_hub_version(env.body.as_ref());
                    let capabilities = parse_welcome_capabilities(env.body.as_ref());
                    let limits = parse_welcome_limits(env.body.as_ref());
                    {
                        let mut g = inner.lock().await;
                        g.status = RrcSessionStatus::Active;
                        g.hub_name = hub_name.clone();
                        g.hub_version = hub_version;
                        g.capabilities = capabilities.clone();
                        g.limits = limits.clone();
                        g.last_error = None;
                    }
                    emit(
                        event_tx,
                        "rrc.connected",
                        json!({
                            "hub_dest_hash": dest_hash_hex,
                            "hub_name": hub_name,
                            "status": "active",
                            "capabilities": {
                                "direct_notice": capabilities.direct_notice,
                                "action": capabilities.action,
                                "resource_envelope": capabilities.resource_envelope,
                            },
                            "limits": {
                                "max_nick_bytes": limits.max_nick_bytes,
                                "max_room_name_bytes": limits.max_room_name_bytes,
                                "max_msg_body_bytes": limits.max_msg_body_bytes,
                                "max_rooms_per_session": limits.max_rooms_per_session,
                                "rate_limit_msgs_per_minute": limits.rate_limit_msgs_per_minute,
                            },
                        }),
                    );
                    return Ok((handle, hops));
                }
                if env.msg_type == msg_type::ERROR {
                    let msg = body_as_text(env.body.as_ref()).unwrap_or_else(|| "hub ERROR".into());
                    handle.close().await;
                    return Err(msg.into());
                }
                // Ignore other frames until WELCOME.
            }
            Ok(Some(RrcLinkEvent::ResourcePayload { .. })) => {
                // Greeting resources may arrive around WELCOME; ignore until Active.
            }
            Ok(Some(RrcLinkEvent::Closed { reason })) => {
                return Err(format!("link closed before WELCOME: {reason}").into());
            }
            Ok(None) => return Err("link event channel closed".into()),
            Err(_) => {
                handle.close().await;
                return Err("timed out waiting for WELCOME".into());
            }
        }
    }
}

/// Shared JOIN-failure cleanup for reconnect rejoin and pending_rejoins.
/// Queue backpressure keeps the room desired and schedules a bounded retry;
/// other failures remove the room from desired + live maps and notify the renderer.
async fn handle_rejoin_failure(
    inner: &Arc<Mutex<RrcSessionInner>>,
    event_tx: &broadcast::Sender<String>,
    hub_hex: &str,
    room: &str,
    err: &str,
) {
    let key = normalize_room(room);
    if rejoin_error_is_retryable(err) {
        let mut g = inner.lock().await;
        let join_key = g.desired_rooms.get(&key).cloned().flatten();
        if let Some(attempt) = g.schedule_rejoin_retry(room, join_key) {
            drop(g);
            warn!(
                "rrc rejoin {room} deferred after link backpressure \
                 (attempt {attempt}/{REJOIN_RETRY_MAX_ATTEMPTS}): {err}"
            );
            emit(
                event_tx,
                "rrc.error",
                json!({
                    "hub_dest_hash": hub_hex,
                    "message": format!("rejoin {room} delayed: {err}"),
                }),
            );
            return;
        }
    }
    warn!("rrc rejoin {room} failed: {err}");
    {
        let mut g = inner.lock().await;
        g.desired_rooms.remove(&key);
        g.rooms.remove(&key);
        g.rejoin_retries.remove(&key);
    }
    emit(
        event_tx,
        "rrc.room.parted",
        json!({ "hub_dest_hash": hub_hex, "room": room }),
    );
    emit(
        event_tx,
        "rrc.error",
        json!({
            "hub_dest_hash": hub_hex,
            "message": format!("rejoin {room} failed: {err}"),
        }),
    );
}

/// Take due deferred re-JOINs out of the queue (attempt counts stay on the job).
fn take_due_rejoin_retries(g: &mut RrcSessionInner) -> Vec<RejoinRetry> {
    let now = Instant::now();
    let due: Vec<RejoinRetry> = g
        .rejoin_retries
        .values()
        .filter(|retry| retry.due <= now)
        .cloned()
        .collect();
    g.rejoin_retries.retain(|_, retry| retry.due > now);
    due
}

/// Re-insert a failed retry so `schedule_rejoin_retry` can increment its
/// attempt count instead of restarting at one.
fn requeue_failed_retry(g: &mut RrcSessionInner, retry: &RejoinRetry) {
    g.rejoin_retries
        .insert(normalize_room(&retry.room), retry.clone());
}

/// Re-send any due deferred re-JOINs; failures re-enter `handle_rejoin_failure`
/// (which either schedules the next attempt or parts the room).
async fn retry_due_rejoins(
    link: &mut Option<RrcLinkHandle>,
    inner: &Arc<Mutex<RrcSessionInner>>,
    event_tx: &broadcast::Sender<String>,
    hub_hex: &str,
) {
    if link.is_none() {
        // Never send with no Link; reconnect replays desired rooms instead.
        inner.lock().await.rejoin_retries.clear();
        return;
    }
    let due = {
        let mut g = inner.lock().await;
        take_due_rejoin_retries(&mut g)
    };
    for retry in due {
        // The room may have been parted/deselected while the retry waited.
        if !inner
            .lock()
            .await
            .desired_rooms
            .contains_key(&normalize_room(&retry.room))
        {
            continue;
        }
        let result = send_room_control(
            link,
            inner,
            Some(retry.room.clone()),
            msg_type::JOIN,
            retry.key.clone(),
        )
        .await;
        match result {
            Ok(()) => {
                inner
                    .lock()
                    .await
                    .rejoin_retries
                    .remove(&normalize_room(&retry.room));
            }
            Err(e) => {
                // Preserve the attempt count: schedule_rejoin_retry increments it.
                {
                    let mut g = inner.lock().await;
                    requeue_failed_retry(&mut g, &retry);
                }
                handle_rejoin_failure(inner, event_tx, hub_hex, &retry.room, &e).await;
            }
        }
    }
}

async fn send_room_control(
    link: &mut Option<RrcLinkHandle>,
    inner: &Arc<Mutex<RrcSessionInner>>,
    room: Option<String>,
    msg_type_val: u8,
    body: Option<String>,
) -> Result<(), String> {
    send_envelope(link, inner, room, msg_type_val, body, None, None)
        .await
        .map(|_| ())
}

/// Encodes and sends one envelope; Ok carries its `K_ID` as hex.
async fn send_envelope(
    link: &mut Option<RrcLinkHandle>,
    inner: &Arc<Mutex<RrcSessionInner>>,
    room: Option<String>,
    msg_type_val: u8,
    body: Option<String>,
    dst_identity: Option<[u8; RRC_IDENTITY_HASH_LEN]>,
    reaction: Option<([u8; RRC_MSG_ID_LEN], bool)>,
) -> Result<String, String> {
    let Some(handle) = link.as_ref() else {
        return Err("not connected to an RRC hub".into());
    };
    let status = inner.lock().await.status;
    if status != RrcSessionStatus::Active && status != RrcSessionStatus::AwaitingWelcome {
        return Err(format!("rrc session not active ({})", status.as_str()));
    }
    if dst_identity.is_some() {
        if msg_type_val != msg_type::NOTICE {
            return Err("direct destination requires NOTICE type".into());
        }
        if !inner.lock().await.capabilities.direct_notice {
            return Err("hub does not advertise CAP_DIRECT_NOTICE".into());
        }
        if room.as_ref().map(|r| !r.trim().is_empty()).unwrap_or(false) {
            return Err("direct NOTICE must omit K_ROOM".into());
        }
    }
    let room_name = if dst_identity.is_some() {
        None
    } else {
        room.map(|r| r.trim().to_string()).filter(|r| !r.is_empty())
    };
    if let Some(ref b) = body {
        let max = inner.lock().await.limits.max_msg_body_bytes;
        if let Some(max) = max
            && b.len() as u64 > max
        {
            return Err(format!("message exceeds hub limit ({max} bytes)"));
        }
    }
    let env = {
        let g = inner.lock().await;
        let mut envelope = RrcEnvelope::new(
            msg_type_val,
            g.identity_hash,
            room_name,
            body.map(|b| text_body(&b)),
            g.nickname.clone(),
        );
        if let Some(dst) = dst_identity {
            envelope = envelope.with_dst(dst);
        }
        if let Some((target, retract)) = reaction {
            envelope = envelope.with_reaction(target, retract);
        }
        envelope
    };
    let bytes = encode_envelope(&env).map_err(|e| e.to_string())?;
    handle.send(bytes).await.map_err(|e| e.to_string())?;
    Ok(hex::encode(env.msg_id))
}

/// Reaction target for chat lines that may carry one: room MSG (spec) and direct NOTICE (DMs).
/// ACTION and hub NOTICE lines stay plain text even when a key 65 arrives.
fn inbound_reaction_target(env: &RrcEnvelope) -> Option<[u8; RRC_MSG_ID_LEN]> {
    match env.msg_type {
        msg_type::MSG => env.react_to,
        msg_type::NOTICE if env.dst_identity.is_some() => env.react_to,
        _ => None,
    }
}

/// Handles an inbound RRC envelope. Returns a reply envelope when the peer
/// must be answered on the wire (PING → PONG).
async fn handle_inbound(
    inner: &Arc<Mutex<RrcSessionInner>>,
    event_tx: &broadcast::Sender<String>,
    hub_dest_hash: &str,
    bytes: &[u8],
) -> Option<RrcEnvelope> {
    let Ok(env) = decode_envelope(bytes) else {
        return None;
    };
    match env.msg_type {
        msg_type::JOINED => {
            let room = env.room_name.clone().unwrap_or_default();
            let key = normalize_room(&room);
            let incoming = apply_advisory_nick(
                parse_joined_members(env.body.as_ref()),
                env.nickname.as_deref(),
            );
            let members_for_emit = {
                let mut g = inner.lock().await;
                let members = apply_joined_to_room(&mut g, &key, &room, &incoming);
                g.remember_desired_room(&room, None);
                // JOINED confirms the room; drop any deferred retry for it.
                g.rejoin_retries.remove(&key);
                members
            };
            emit(
                event_tx,
                "rrc.room.joined",
                json!({
                    "hub_dest_hash": hub_dest_hash,
                    "room": room,
                    "members": members_json(&members_for_emit),
                }),
            );
            None
        }
        msg_type::PARTED => {
            let room = env.room_name.clone().unwrap_or_default();
            let key = normalize_room(&room);
            let parting_peers = apply_advisory_nick(
                parse_joined_members(env.body.as_ref()),
                env.nickname.as_deref(),
            );
            let (about_self, auto_rejoin, peer_removed) = {
                let mut g = inner.lock().await;
                let our_hash = hex::encode(g.identity_hash);
                let about_self = parted_concerns_self(
                    env.body.as_ref(),
                    env.nickname.as_deref(),
                    &our_hash,
                    g.nickname.as_deref(),
                );
                if about_self {
                    g.rooms.remove(&key);
                    let auto_rejoin = match g.desired_rooms.get(&key).cloned() {
                        Some(join_key) => {
                            g.queue_pending_rejoin(room.clone(), join_key);
                            true
                        }
                        None => false,
                    };
                    (true, auto_rejoin, Vec::new())
                } else {
                    // Fanout: another member left — update roster only.
                    let mut removed = parting_peers.clone();
                    if let Some(state) = g.rooms.get_mut(&key) {
                        if !parting_peers.is_empty() {
                            for (h, _) in &parting_peers {
                                state.members.retain(|(mh, _)| !mh.eq_ignore_ascii_case(h));
                            }
                        } else if let Some(n) = env.nickname.as_deref() {
                            let n = n.trim();
                            let before = state.members.len();
                            state.members.retain(|(_, mn)| {
                                mn.as_ref()
                                    .map(|m| !m.trim().eq_ignore_ascii_case(n))
                                    .unwrap_or(true)
                            });
                            if state.members.len() < before && removed.is_empty() {
                                removed.push((String::new(), Some(n.to_string())));
                            }
                        }
                    }
                    (false, false, removed)
                }
            };
            if about_self && !auto_rejoin {
                emit(
                    event_tx,
                    "rrc.room.parted",
                    json!({ "hub_dest_hash": hub_dest_hash, "room": room }),
                );
            } else if !about_self && !peer_removed.is_empty() {
                emit(
                    event_tx,
                    "rrc.room.peer_parted",
                    json!({
                        "hub_dest_hash": hub_dest_hash,
                        "room": room,
                        "members": members_json(&peer_removed),
                    }),
                );
            }
            None
        }
        msg_type::MSG | msg_type::NOTICE | msg_type::ACTION => {
            let kind = match env.msg_type {
                msg_type::NOTICE => "notice",
                msg_type::ACTION => "action",
                _ => "msg",
            };
            let room = env.room_name.clone().unwrap_or_default();
            let body = body_as_text(env.body.as_ref()).unwrap_or_default();
            let dst_hash = env.dst_identity.map(hex::encode);
            let react_to = inbound_reaction_target(&env);
            emit(
                event_tx,
                "rrc.message",
                json!({
                    "id": hex::encode(env.msg_id),
                    "room": room,
                    "kind": kind,
                    "body": body,
                    "sender_hash": hex::encode(env.sender_identity),
                    "nickname": env.nickname,
                    "timestamp": env.timestamp,
                    "hub_dest_hash": hub_dest_hash,
                    "dst_hash": dst_hash,
                    "react_to": react_to.map(hex::encode),
                    "react_op": react_to.and(env.react_op),
                }),
            );
            None
        }
        msg_type::PING => {
            // Spec (4-RRC): clients must reply to PING with PONG; hubs may close
            // the Link if the client stays silent.
            let g = inner.lock().await;
            Some(RrcEnvelope::new(
                msg_type::PONG,
                g.identity_hash,
                None,
                env.body.clone(),
                g.nickname.clone(),
            ))
        }
        msg_type::ERROR => {
            let message = body_as_text(env.body.as_ref()).unwrap_or_else(|| "hub error".into());
            {
                let mut g = inner.lock().await;
                g.last_error = Some(message.clone());
            }
            emit(
                event_tx,
                "rrc.error",
                json!({ "message": message, "hub_dest_hash": hub_dest_hash }),
            );
            None
        }
        msg_type::RESOURCE_ENVELOPE => {
            let meta = parse_resource_envelope_body(env.body.as_ref());
            if let Some(meta) = meta {
                let mut g = inner.lock().await;
                // Bound pending expectations (rrcd default max_pending=8).
                while g.pending_resources.len() >= MAX_CONCURRENT_RRC_RESOURCES {
                    g.pending_resources.pop_front();
                }
                g.pending_resources
                    .push_back((meta, env.room_name.clone(), Instant::now()));
            }
            // Offer acceptance runs on the link task; payload arrives as ResourcePayload.
            None
        }
        msg_type::WELCOME => {
            let hub_name = parse_welcome_hub_name(env.body.as_ref());
            let hub_version = parse_welcome_hub_version(env.body.as_ref());
            let capabilities = parse_welcome_capabilities(env.body.as_ref());
            let limits = parse_welcome_limits(env.body.as_ref());
            let mut g = inner.lock().await;
            if let Some(name) = hub_name {
                g.hub_name = Some(name);
            }
            if let Some(ver) = hub_version {
                g.hub_version = Some(ver);
            }
            g.capabilities = capabilities;
            g.limits = limits;
            g.status = RrcSessionStatus::Active;
            None
        }
        _ => None,
    }
}

/// EX1: actor JOINED with full list replaces; empty keeps; single-peer fanout merges.
fn apply_joined_to_room(
    g: &mut RrcSessionInner,
    key: &str,
    room: &str,
    incoming: &[(String, Option<String>)],
) -> Vec<(String, Option<String>)> {
    if let Some(state) = g.rooms.get_mut(key) {
        if incoming.is_empty() {
            // Empty JOINED (include_joined_member_list=false) must not wipe roster.
        } else if incoming.len() == 1 {
            let (h, n) = &incoming[0];
            if let Some(slot) = state
                .members
                .iter_mut()
                .find(|(mh, _)| mh.eq_ignore_ascii_case(h))
            {
                if n.as_ref().is_some_and(|s| !s.trim().is_empty()) {
                    slot.1 = n.clone();
                }
            } else {
                state.members.push((h.clone(), n.clone()));
            }
            if !room.is_empty() {
                state.name = room.to_string();
            }
        } else {
            state.members = incoming.to_vec();
            if !room.is_empty() {
                state.name = room.to_string();
            }
        }
        return state.members.clone();
    }
    let members = incoming.to_vec();
    g.rooms.insert(
        key.to_string(),
        RrcRoomState {
            name: if room.is_empty() {
                key.to_string()
            } else {
                room.to_string()
            },
            members: members.clone(),
        },
    );
    members
}

fn purge_stale_pending_resources(
    pending: &mut VecDeque<(RrcResourceEnvelopeMeta, Option<String>, Instant)>,
) {
    let now = Instant::now();
    while pending
        .front()
        .is_some_and(|(_, _, t)| now.duration_since(*t) > Duration::from_secs(30))
    {
        pending.pop_front();
    }
}

/// Match RESOURCE_ENVELOPE metadata to a completed payload by SHA256 (not FIFO).
fn take_pending_resource_for_digest(
    pending: &mut VecDeque<(RrcResourceEnvelopeMeta, Option<String>, Instant)>,
    digest: [u8; 32],
) -> Option<(RrcResourceEnvelopeMeta, Option<String>)> {
    purge_stale_pending_resources(pending);
    if let Some(idx) = pending
        .iter()
        .position(|(meta, _, _)| meta.sha256 == Some(digest))
    {
        let (meta, room, _) = pending.remove(idx)?;
        return Some((meta, room));
    }
    None
}

async fn dispatch_resource_payload(
    inner: &Arc<Mutex<RrcSessionInner>>,
    event_tx: &broadcast::Sender<String>,
    hub_dest_hash: &str,
    data: Vec<u8>,
) {
    if data.is_empty() || data.len() > MAX_RRC_RESOURCE_BYTES {
        warn!(
            "rrc resource payload size out of bounds hub={} bytes={} limit={}",
            hub_dest_hash,
            data.len(),
            MAX_RRC_RESOURCE_BYTES
        );
        return;
    }
    let digest: [u8; 32] = Sha256::digest(&data).into();
    let expectation = {
        let mut g = inner.lock().await;
        take_pending_resource_for_digest(&mut g.pending_resources, digest)
    };
    let Some((meta, room)) = expectation else {
        debug!(
            "rrc resource payload with no matching envelope hub={} bytes={}",
            hub_dest_hash,
            data.len()
        );
        return;
    };
    if meta.size > 0 && data.len() as u64 != meta.size {
        warn!(
            "rrc resource size mismatch hub={} kind={} expected={} actual={}",
            hub_dest_hash,
            meta.kind,
            meta.size,
            data.len()
        );
        return;
    }
    if let Some(expected) = meta.sha256
        && expected != digest
    {
        warn!(
            "rrc resource sha256 mismatch hub={} kind={} size={}",
            hub_dest_hash,
            meta.kind,
            data.len()
        );
        return;
    }
    if meta.kind == "blob" {
        debug!(
            "rrc resource blob ignored hub={} bytes={}",
            hub_dest_hash,
            data.len()
        );
        return;
    }
    if meta.kind != "notice" && meta.kind != "motd" {
        debug!(
            "rrc resource unknown kind={} hub={}",
            meta.kind, hub_dest_hash
        );
        return;
    }
    let room = room.unwrap_or_default();
    let Ok(text) = String::from_utf8(data) else {
        warn!("rrc resource payload is not utf-8 hub={hub_dest_hash}");
        return;
    };
    let text = text.trim();
    if text.is_empty() {
        return;
    }
    emit(
        event_tx,
        "rrc.message",
        json!({
            "id": format!("rrc-res-{}", uuid::Uuid::new_v4().simple()),
            "room": room,
            "kind": "notice",
            "body": text,
            "sender_hash": hub_dest_hash,
            "nickname": serde_json::Value::Null,
            "timestamp": std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            "hub_dest_hash": hub_dest_hash,
            "dst_hash": serde_json::Value::Null,
        }),
    );
}

fn normalize_room(room: &str) -> String {
    room.trim().to_lowercase()
}

/// Decide whether an inbound PARTED means *we* left the room.
///
/// Stock rrcd:
/// - Actor-facing PART ack: no `K_NICK`; optional body `[our_hash]`.
/// - Member fanout when someone else leaves: `K_NICK` = their nick; optional
///   body `[their_hash]`.
///
/// Treating fanout as self-leave made busy rooms look like constant hub kicks.
fn parted_concerns_self(
    body: Option<&ciborium::value::Value>,
    nick: Option<&str>,
    our_hash_hex: &str,
    our_nick: Option<&str>,
) -> bool {
    let peers = parse_joined_members(body);
    if !peers.is_empty() {
        return peers
            .iter()
            .any(|(h, _)| h.eq_ignore_ascii_case(our_hash_hex));
    }
    match nick.map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => our_nick
            .map(|o| o.trim().eq_ignore_ascii_case(n))
            .unwrap_or(false),
        // No body hashes and no nick → actor-facing self PARTED.
        None => true,
    }
}

async fn resolve_reconnect_nickname(
    inner: &Arc<Mutex<RrcSessionInner>>,
    intent_nick: &str,
) -> String {
    let g = inner.lock().await;
    g.nickname
        .as_ref()
        .map(|n| n.trim())
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let trimmed = intent_nick.trim();
            if trimmed.is_empty() {
                "mesh-client".into()
            } else {
                trimmed.to_string()
            }
        })
}

#[allow(clippy::needless_pass_by_value)] // payload is moved into the broadcast frame
fn emit(event_tx: &broadcast::Sender<String>, event_type: &str, payload: serde_json::Value) {
    let frame = json!({ "type": event_type, "payload": payload });
    let _ = event_tx.send(frame.to_string());
}

#[cfg(test)]
mod tests {
    use super::super::rrc_link::RrcResolvedRoute;
    use super::*;

    #[test]
    fn remember_desired_room_keeps_join_key() {
        let mut inner = RrcSessionInner::new([0u8; 16]);
        inner.remember_desired_room("#Lobby", Some("secret".into()));
        assert_eq!(
            inner
                .desired_rooms
                .get("#lobby")
                .cloned()
                .flatten()
                .as_deref(),
            Some("secret")
        );
        // JOINED without key must not wipe the stored key.
        inner.remember_desired_room("#lobby", None);
        assert_eq!(
            inner
                .desired_rooms
                .get("#lobby")
                .cloned()
                .flatten()
                .as_deref(),
            Some("secret")
        );
        // Explicit new key replaces.
        inner.remember_desired_room("#lobby", Some("newkey".into()));
        assert_eq!(
            inner
                .desired_rooms
                .get("#lobby")
                .cloned()
                .flatten()
                .as_deref(),
            Some("newkey")
        );
    }

    #[test]
    fn normalize_room_trims_and_lowercases() {
        assert_eq!(normalize_room("  #General "), "#general");
    }

    #[test]
    fn rejoin_retry_scheduler_only_retries_retryable_errors() {
        assert!(rejoin_error_is_retryable(
            "link send not accepted (queue full)"
        ));
        assert!(rejoin_error_is_retryable(
            "transport channel closed or full"
        ));
        assert!(!rejoin_error_is_retryable("hub denied the join"));

        let mut inner = RrcSessionInner::new([0u8; 16]);
        inner.remember_desired_room("#Lobby", Some("key".into()));
        assert_eq!(inner.schedule_rejoin_retry("#lobby", None), Some(1));
        assert!(inner.desired_rooms.contains_key("#lobby"));
        assert_eq!(inner.schedule_rejoin_retry("#lobby", None), Some(2));
        assert_eq!(inner.schedule_rejoin_retry("#lobby", None), Some(3));
        assert_eq!(inner.schedule_rejoin_retry("#lobby", None), None);
        // An undesired room never schedules.
        assert_eq!(inner.schedule_rejoin_retry("#other", None), None);
    }

    #[tokio::test]
    async fn rejoin_backpressure_defers_instead_of_parting_the_room() {
        let inner = Arc::new(Mutex::new(RrcSessionInner::new([0u8; 16])));
        inner.lock().await.remember_desired_room("lobby", None);
        let (event_tx, mut event_rx) = broadcast::channel(8);

        handle_rejoin_failure(
            &inner,
            &event_tx,
            "hubhash",
            "lobby",
            "link send not accepted (queue full)",
        )
        .await;
        assert!(inner.lock().await.desired_rooms.contains_key("lobby"));
        let frame = event_rx.try_recv().expect("visible send rejection");
        assert!(frame.contains("rrc.error"), "{frame}");
        assert!(!frame.contains("rrc.room.parted"), "{frame}");

        handle_rejoin_failure(&inner, &event_tx, "hubhash", "lobby", "hub denied").await;
        assert!(!inner.lock().await.desired_rooms.contains_key("lobby"));
        let mut frames = Vec::new();
        while let Ok(frame) = event_rx.try_recv() {
            frames.push(frame);
        }
        assert!(
            frames.iter().any(|f| f.contains("rrc.room.parted")),
            "{frames:?}"
        );
    }

    #[tokio::test]
    async fn retry_due_rejoins_never_sends_without_a_link() {
        let inner = Arc::new(Mutex::new(RrcSessionInner::new([0u8; 16])));
        inner.lock().await.remember_desired_room("lobby", None);
        inner.lock().await.rejoin_retries.insert(
            "lobby".into(),
            RejoinRetry {
                room: "lobby".into(),
                key: None,
                attempts: 1,
                due: Instant::now(),
            },
        );
        let (event_tx, _rx) = broadcast::channel(8);
        let mut link = None;
        retry_due_rejoins(&mut link, &inner, &event_tx, "hubhash").await;
        let g = inner.lock().await;
        assert!(g.rejoin_retries.is_empty());
        assert!(g.desired_rooms.contains_key("lobby"));
    }

    #[tokio::test]
    async fn retry_attempts_accumulate_through_due_retry_processing() {
        let inner = Arc::new(Mutex::new(RrcSessionInner::new([0u8; 16])));
        inner.lock().await.remember_desired_room("lobby", None);
        let (event_tx, _rx) = broadcast::channel(32);
        let backpressure = "link send not accepted (queue full)";
        handle_rejoin_failure(&inner, &event_tx, "hubhash", "lobby", backpressure).await;

        let mut seen: Vec<u8> = Vec::new();
        for _ in 0..3 {
            let due = {
                let mut g = inner.lock().await;
                if let Some(retry) = g.rejoin_retries.get_mut("lobby") {
                    retry.due = Instant::now()
                        .checked_sub(Duration::from_millis(1))
                        .expect("monotonic instant");
                }
                seen.push(
                    g.rejoin_retries
                        .get("lobby")
                        .expect("retry queued")
                        .attempts,
                );
                take_due_rejoin_retries(&mut g)
            };
            assert_eq!(due.len(), 1);
            for retry in due {
                {
                    let mut g = inner.lock().await;
                    requeue_failed_retry(&mut g, &retry);
                }
                handle_rejoin_failure(&inner, &event_tx, "hubhash", "lobby", backpressure).await;
            }
        }
        assert_eq!(seen, vec![1, 2, 3]);

        // The failure after the third attempt exhausts the retries and parts
        // the room (the loop's last handler already applied it).
        let g = inner.lock().await;
        assert!(!g.desired_rooms.contains_key("lobby"));
        assert!(g.rejoin_retries.is_empty());
    }

    /// Feed one envelope through `handle_inbound` and return the emitted `rrc.message` payload.
    async fn inbound_message_payload(env: RrcEnvelope) -> serde_json::Value {
        let inner = Arc::new(Mutex::new(RrcSessionInner::new([0u8; 16])));
        let (event_tx, mut event_rx) = broadcast::channel(4);
        let bytes = encode_envelope(&env).unwrap();
        handle_inbound(&inner, &event_tx, "hubhash", &bytes).await;
        let frame: serde_json::Value =
            serde_json::from_str(&event_rx.recv().await.unwrap()).unwrap();
        assert_eq!(frame["type"], "rrc.message");
        frame["payload"].clone()
    }

    fn reaction_envelope(msg_type_val: u8) -> RrcEnvelope {
        RrcEnvelope::new(
            msg_type_val,
            [0x22; 16],
            Some("lobby".into()),
            Some(text_body("👍")),
            Some("walden".into()),
        )
        .with_reaction([0xa4; 8], false)
    }

    #[tokio::test]
    async fn room_msg_reaction_reaches_the_renderer() {
        let payload = inbound_message_payload(reaction_envelope(msg_type::MSG)).await;
        assert_eq!(payload["react_to"], "a4a4a4a4a4a4a4a4");
        assert!(payload["react_op"].is_null());
        assert_eq!(payload["body"], "👍");
    }

    #[tokio::test]
    async fn retraction_carries_the_op() {
        let mut env = reaction_envelope(msg_type::MSG);
        env.react_op = Some(super::super::rrc_codec::REACT_OP_RETRACT);
        let payload = inbound_message_payload(env).await;
        assert_eq!(payload["react_op"], 1);
    }

    #[tokio::test]
    async fn direct_notice_reaction_reaches_the_renderer() {
        let mut env = reaction_envelope(msg_type::NOTICE).with_dst([0x33; 16]);
        env.room_name = None;
        let payload = inbound_message_payload(env).await;
        assert_eq!(payload["react_to"], "a4a4a4a4a4a4a4a4");
        assert_eq!(payload["dst_hash"], "33".repeat(16));
    }

    #[tokio::test]
    async fn action_and_room_notice_keep_reaction_keys_out() {
        for msg_type_val in [msg_type::ACTION, msg_type::NOTICE] {
            let payload = inbound_message_payload(reaction_envelope(msg_type_val)).await;
            assert!(payload["react_to"].is_null(), "type {msg_type_val}");
            assert!(payload["react_op"].is_null(), "type {msg_type_val}");
        }
    }

    #[test]
    fn reaction_target_must_be_sixteen_hex_chars() {
        assert_eq!(
            parse_reaction_target(" A4A4A4A4A4A4A4A4 ").unwrap(),
            [0xa4; 8]
        );
        assert!(parse_reaction_target("a4a4").is_err());
        assert!(parse_reaction_target("zzzzzzzzzzzzzzzz").is_err());
    }

    #[test]
    fn involuntary_parted_queues_rejoin_when_desired() {
        let mut inner = RrcSessionInner::new([0u8; 16]);
        inner.remember_desired_room("general", None);
        inner.rooms.insert(
            "general".into(),
            RrcRoomState {
                name: "general".into(),
                members: vec![],
            },
        );
        let key = normalize_room("general");
        inner.rooms.remove(&key);
        match inner.desired_rooms.get(&key) {
            Some(join_key) => {
                inner.queue_pending_rejoin("general".into(), join_key.clone());
            }
            None => panic!("expected desired room"),
        }
        assert_eq!(inner.pending_rejoins.len(), 1);
        assert!(inner.desired_rooms.contains_key("general"));
        // Duplicate involuntary PART (case / whitespace variants) must not queue twice.
        inner.queue_pending_rejoin("  General ".into(), None);
        assert_eq!(inner.pending_rejoins.len(), 1);
        // Voluntary PART removes desired first — no rejoin queue.
        inner.desired_rooms.remove("general");
        inner.pending_rejoins.clear();
        assert!(!inner.desired_rooms.contains_key("general"));
    }

    #[test]
    fn parted_fanout_other_nick_is_not_self() {
        assert!(!parted_concerns_self(
            None,
            Some("pmow"),
            "128eb883f0c94439bdb2069947319022",
            Some("valerius"),
        ));
    }

    #[test]
    fn parted_actor_ack_without_nick_is_self() {
        assert!(parted_concerns_self(
            None,
            None,
            "128eb883f0c94439bdb2069947319022",
            Some("me"),
        ));
    }

    #[test]
    fn parted_matching_nick_is_self() {
        assert!(parted_concerns_self(
            None,
            Some("Me"),
            "128eb883f0c94439bdb2069947319022",
            Some("me"),
        ));
    }

    #[test]
    fn parted_body_hash_distinguishes_self() {
        use ciborium::value::Value;
        let our = hex::decode("128eb883f0c94439bdb2069947319022").unwrap();
        let other = hex::decode("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
        let self_body = Value::Array(vec![Value::Bytes(our)]);
        let other_body = Value::Array(vec![Value::Bytes(other)]);
        assert!(parted_concerns_self(
            Some(&self_body),
            Some("ignored-when-body"),
            "128eb883f0c94439bdb2069947319022",
            Some("me"),
        ));
        assert!(!parted_concerns_self(
            Some(&other_body),
            Some("pmow"),
            "128eb883f0c94439bdb2069947319022",
            Some("me"),
        ));
    }

    #[test]
    fn connect_reset_clears_hub_metadata() {
        let mut inner = RrcSessionInner::new([0u8; 16]);
        inner.hub_version = Some("0.3.2".into());
        inner.limits.max_nick_bytes = Some(32);
        inner.pending_resources.push_back((
            RrcResourceEnvelopeMeta {
                id: None,
                kind: "notice".into(),
                size: 1,
                sha256: Some([1u8; 32]),
                encoding: "utf-8".into(),
            },
            Some("general".into()),
            Instant::now(),
        ));
        inner.path_failover.last_route = Some(RrcResolvedRoute {
            hops: 2,
            iface: Some("RNS DFW Central".into()),
            via: Some("7cbbe5ada62d88ee2d4dbe0c3cb1bceb".into()),
            interface_id: None,
        });
        inner.path_failover.rounds = 1;
        reset_hub_metadata(&mut inner);
        assert!(inner.hub_version.is_none());
        assert!(inner.limits.max_nick_bytes.is_none());
        assert!(inner.pending_resources.is_empty());
        assert!(inner.path_failover.last_route.is_none());
        assert_eq!(inner.path_failover.rounds, 0);
    }

    #[test]
    fn reconnect_hops_follow_last_route() {
        let mut inner = RrcSessionInner::new([0u8; 16]);
        inner.path_failover.last_route = Some(RrcResolvedRoute {
            hops: 5,
            iface: Some("Ratspeak".into()),
            via: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
            interface_id: None,
        });
        assert_eq!(
            rrc_reconnect_hops(2, inner.path_failover.last_route.as_ref()),
            5
        );
    }

    #[test]
    fn session_json_includes_welcome_limits() {
        let mut inner = RrcSessionInner::new([0u8; 16]);
        inner.limits.max_msg_body_bytes = Some(350);
        inner.limits.max_nick_bytes = Some(32);
        inner.limits.max_room_name_bytes = Some(64);
        let snap = session_json("aabbccddeeff00112233445566778899", &inner);
        let limits = snap.get("limits").expect("limits");
        assert_eq!(
            limits.get("max_msg_body_bytes"),
            Some(&serde_json::json!(350))
        );
        assert_eq!(limits.get("max_nick_bytes"), Some(&serde_json::json!(32)));
        assert_eq!(
            limits.get("max_room_name_bytes"),
            Some(&serde_json::json!(64))
        );
    }

    #[test]
    fn take_pending_resource_matches_by_sha256_not_fifo() {
        let mut pending = VecDeque::new();
        let hash_a = [0xAAu8; 32];
        let hash_b = [0xBBu8; 32];
        pending.push_back((
            RrcResourceEnvelopeMeta {
                id: None,
                kind: "notice".into(),
                size: 1,
                sha256: Some(hash_a),
                encoding: "utf-8".into(),
            },
            Some("room-a".into()),
            Instant::now(),
        ));
        pending.push_back((
            RrcResourceEnvelopeMeta {
                id: None,
                kind: "notice".into(),
                size: 2,
                sha256: Some(hash_b),
                encoding: "utf-8".into(),
            },
            Some("room-b".into()),
            Instant::now(),
        ));
        let second = take_pending_resource_for_digest(&mut pending, hash_b).expect("match b");
        assert_eq!(second.1.as_deref(), Some("room-b"));
        assert_eq!(pending.len(), 1);
        assert!(take_pending_resource_for_digest(&mut pending, [0xCCu8; 32]).is_none());
        assert_eq!(pending.len(), 1);
    }

    #[tokio::test]
    async fn dispatch_resource_payload_drops_oversized_and_size_mismatched_payloads() {
        let inner = Arc::new(Mutex::new(RrcSessionInner::new([0x11; 16])));
        let (event_tx, mut event_rx) = broadcast::channel::<String>(8);

        // 1. Oversized payload (> MAX_RRC_RESOURCE_BYTES) must be dropped even with a matching envelope.
        let oversized = vec![b'a'; MAX_RRC_RESOURCE_BYTES + 1];
        let oversized_digest: [u8; 32] = Sha256::digest(&oversized).into();
        {
            let mut g = inner.lock().await;
            g.pending_resources.push_back((
                RrcResourceEnvelopeMeta {
                    id: None,
                    kind: "notice".into(),
                    size: oversized.len() as u64,
                    sha256: Some(oversized_digest),
                    encoding: "utf-8".into(),
                },
                Some("#lobby".into()),
                Instant::now(),
            ));
        }
        dispatch_resource_payload(&inner, &event_tx, "hub1", oversized).await;
        assert!(
            event_rx.try_recv().is_err(),
            "oversized RRC resource must not emit rrc.message"
        );

        // 2. Payload whose length disagrees with non-zero meta.size must be dropped.
        let mismatch = b"hello world".to_vec();
        let mismatch_digest: [u8; 32] = Sha256::digest(&mismatch).into();
        {
            let mut g = inner.lock().await;
            g.pending_resources.clear();
            g.pending_resources.push_back((
                RrcResourceEnvelopeMeta {
                    id: None,
                    kind: "notice".into(),
                    size: 999,
                    sha256: Some(mismatch_digest),
                    encoding: "utf-8".into(),
                },
                Some("#lobby".into()),
                Instant::now(),
            ));
        }
        dispatch_resource_payload(&inner, &event_tx, "hub1", mismatch).await;
        assert!(
            event_rx.try_recv().is_err(),
            "size-mismatched RRC resource must not emit rrc.message"
        );

        // 3. Valid payload within MAX_RRC_RESOURCE_BYTES matching meta.size emits rrc.message.
        let valid = b"welcome notice".to_vec();
        let valid_digest: [u8; 32] = Sha256::digest(&valid).into();
        {
            let mut g = inner.lock().await;
            g.pending_resources.push_back((
                RrcResourceEnvelopeMeta {
                    id: None,
                    kind: "notice".into(),
                    size: valid.len() as u64,
                    sha256: Some(valid_digest),
                    encoding: "utf-8".into(),
                },
                Some("#lobby".into()),
                Instant::now(),
            ));
        }
        dispatch_resource_payload(&inner, &event_tx, "hub1", valid).await;
        let frame = event_rx
            .try_recv()
            .expect("valid RRC resource should emit rrc.message");
        assert!(frame.contains("welcome notice"));
    }

    /// Initial Connect must treat a link-proof timeout as a stale route: suppress
    /// the route that actually failed, DropPath/RequestPath with DropAndRefresh,
    /// and retry before giving the failure back to the caller.
    #[tokio::test(start_paused = true)]
    async fn initial_connect_proof_timeout_retries_after_suppressing_failed_route() {
        use rns_transport::constants::{PathMedium, PathMediumPreference};
        use rns_transport::messages::{
            AnnounceRpcEntry, PathSlotRpcEntry, PathSlotsRpcEntry, RecalledDestinationRpcEntry,
            TransportMessage, TransportQuery, TransportQueryResponse,
        };

        let dest = [0x66u8; 16];
        let dest_hex = hex::encode(dest);
        let bad_via = [0x68u8; 16];
        let good_via = [0x7cu8; 16];
        let remote_pubkey = Identity::new().get_public_key();
        let (transport_tx, mut transport_rx) = mpsc::channel::<TransportMessage>(64);
        let seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let seen_responder = Arc::clone(&seen);

        let responder = tokio::spawn(async move {
            let mut link_requests = 0usize;
            let mut keep_delivery = Vec::new();
            while let Some(msg) = transport_rx.recv().await {
                match msg {
                    TransportMessage::Rpc { query, response_tx } => match query {
                        TransportQuery::RecallDestination { dest: d } => {
                            assert_eq!(d, dest);
                            let mut entry = RecalledDestinationRpcEntry::default();
                            entry.dest_hash = d;
                            entry.public_key = remote_pubkey;
                            entry.hops = 2;
                            entry.timestamp = 1.0;
                            entry.hops_known = true;
                            let _ = response_tx
                                .send(TransportQueryResponse::RecalledDestination(Some(entry)));
                        }
                        TransportQuery::GetRecentAnnounces => {
                            let mut entry = AnnounceRpcEntry::default();
                            entry.dest_hash = dest;
                            entry.public_key = Some(remote_pubkey);
                            let _ =
                                response_tx.send(TransportQueryResponse::Announces(vec![entry]));
                        }
                        TransportQuery::RecallLinkCost { .. } => {
                            let _ = response_tx.send(TransportQueryResponse::FloatResult(None));
                        }
                        TransportQuery::GetNextHopHardwareMtu { .. } => {
                            let _ = response_tx.send(TransportQueryResponse::IntResult(-1));
                        }
                        TransportQuery::GetPathSlots { dest: d } => {
                            assert_eq!(d, dest);
                            let now = 1_000.0;
                            let slot =
                                |active: bool, hops: u8, iface: &str, via: [u8; 16], id: u64| {
                                    PathSlotRpcEntry {
                                        active,
                                        hops,
                                        via: Some(via),
                                        interface_id: id,
                                        interface: iface.into(),
                                        medium: PathMedium::Network,
                                        timestamp: now,
                                        expires: now + 3600.0,
                                        expired: false,
                                    }
                                };
                            // First attempt selects the active RMAP route. After its
                            // proof timeout the path table has re-ranked DFW first;
                            // failover must still suppress RMAP (the route that failed),
                            // not the newly active DFW snapshot.
                            let slots = if link_requests == 0 {
                                vec![
                                    slot(true, 4, "RMAP World", bad_via, 4),
                                    slot(false, 2, "RNS DFW Central", good_via, 5),
                                ]
                            } else {
                                vec![
                                    slot(true, 2, "RNS DFW Central", good_via, 5),
                                    slot(false, 4, "RMAP World", bad_via, 4),
                                ]
                            };
                            let _ = response_tx.send(TransportQueryResponse::PathSlots(
                                PathSlotsRpcEntry {
                                    dest: d,
                                    preference: PathMediumPreference::Lowest,
                                    pin: None,
                                    slots,
                                },
                            ));
                        }
                        TransportQuery::DropPath { dest: d } => {
                            assert_eq!(d, dest);
                            seen_responder.lock().unwrap().push("DropPath".into());
                            let _ = response_tx.send(TransportQueryResponse::Ok);
                        }
                        TransportQuery::SuppressPathInterface {
                            dest: d,
                            interface_id,
                            ..
                        } => {
                            assert_eq!(d, dest);
                            seen_responder
                                .lock()
                                .unwrap()
                                .push(format!("SuppressPathInterface:{interface_id}"));
                            let _ = response_tx.send(TransportQueryResponse::Ok);
                        }
                        TransportQuery::SuppressCurrentPathInterface { dest: d, .. } => {
                            assert_eq!(d, dest);
                            seen_responder
                                .lock()
                                .unwrap()
                                .push("SuppressCurrentPathInterface".into());
                            let _ = response_tx.send(TransportQueryResponse::Ok);
                        }
                        TransportQuery::DropAllVia { next_hop } => {
                            seen_responder
                                .lock()
                                .unwrap()
                                .push(format!("DropAllVia:{}", hex::encode(next_hop)));
                            let _ = response_tx.send(TransportQueryResponse::Ok);
                        }
                        other => {
                            let _ = response_tx.send(TransportQueryResponse::Ok);
                            let _ = other;
                        }
                    },
                    TransportMessage::RequestPath { destination_hash } => {
                        assert_eq!(destination_hash, dest);
                        seen_responder.lock().unwrap().push("RequestPath".into());
                    }
                    TransportMessage::RegisterDestination {
                        delivery_tx: Some(delivery_tx),
                        ..
                    } => {
                        keep_delivery.push(delivery_tx);
                    }
                    TransportMessage::SendLinkRequest { result_tx, .. } => {
                        link_requests += 1;
                        seen_responder
                            .lock()
                            .unwrap()
                            .push(format!("SendLinkRequest#{link_requests}"));
                        let _ = result_tx.send(Ok(()));
                    }
                    _ => {}
                }
            }
        });

        let (event_tx, _event_rx) = broadcast::channel::<String>(16);
        let manager = RrcSessionManager::spawn(transport_tx, Identity::new(), event_tx);
        let err = manager
            .connect(dest, dest_hex, 2, "tester".into(), None)
            .await
            .expect_err("mock transport never sends link proof");
        assert_eq!(err, "timed out waiting for link proof");

        let log = seen.lock().unwrap().clone();
        assert_eq!(
            log.iter()
                .filter(|s| s.starts_with("SendLinkRequest#"))
                .count(),
            3,
            "initial proof timeout failover must use one initial attempt plus two retries: {log:?}"
        );
        let first_suppress = log
            .iter()
            .find_map(|s| s.strip_prefix("SuppressPathInterface:"))
            .expect("failover must suppress the route-specific interface");
        assert_eq!(
            first_suppress, "4",
            "failover must suppress the failed route's interface, not the re-ranked snapshot: {log:?}"
        );
        assert!(
            !log.iter().any(|s| s.starts_with("DropAllVia:")),
            "initial connect failover must stay hub-scoped without DropAllVia: {log:?}"
        );
        assert!(
            log.iter().any(|s| s == "DropPath") && log.iter().any(|s| s == "RequestPath"),
            "failover must suppress, DropPath, then RequestPath: {log:?}"
        );
        responder.abort();
    }
}
