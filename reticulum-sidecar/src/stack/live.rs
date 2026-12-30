//! Live rsReticulum bridge (optional runtime queries + LXMF send/receive).

#[path = "lxmf_outbound.rs"]
mod lxmf_outbound;
#[path = "pn_cascade.rs"]
mod pn_cascade;

use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lxmf_core::constants::{
    AM_OPUS_OGG, DeliveryMethod, FIELD_ICON_APPEARANCE, FIELD_REACTION, REACTION_CONTENT,
    REACTION_TO,
};
use lxmf_core::message::{LxMessage, LxMessageDraft};

/// Upstream LXMF 1.0.0 reply-to (`LXMF.py`); not yet named in rsLXMF constants.
const FIELD_REPLY_TO: u8 = 0x30;
/// Optional UTF-8 quoted parent text for clients that lack the parent message.
const FIELD_REPLY_QUOTE: u8 = 0x31;
/// Cap wire quote length (matches renderer `REPLY_PREVIEW_MAX_LEN` without ellipsis).
const REPLY_QUOTE_MAX_CHARS: usize = 50;
/// lxmf-core per-field unpack limit — audio above this cannot be received by peers.
const MAX_LXMF_AUDIO_FIELD_BYTES: usize = 256 * 1024;
use lxmf_core::peer::LxmPeer;
use lxmf_core::peer::OutboundOfferPolicy;
use lxmf_core::router::LxmRouter;
use nomad_core::{DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_PAGE_BYTES, NOMAD_NODE_ASPECT};
use rns_identity::destination::Destination;
use rns_identity::identity::Identity;
use rns_runtime::lifecycle::ShutdownSignal;
use rns_runtime::link_session::{
    LinkSession, LinkSessionConfig, LinkSessionError, LinkSessionEvent, LinkSessionHandle,
    RequestOptions, discover_destination,
};
use rns_runtime::reticulum;
use rns_transport::messages::{
    AnnounceHandlerEvent, PathTableRpcEntry, TransportMessage, TransportQuery,
    TransportQueryResponse,
};
use tokio::sync::{RwLock, broadcast};

use super::RrcReactionRequest;
use super::StackHandle;
use super::announce_ws_coalesce::{
    AnnounceWsCoalescer, AnnounceWsRow, build_announce_received_frame, resolve_announce_aspect,
};
use super::config;
use super::games_session::GamesSessionManager;
use super::live_tasks::LiveTasks;
use super::local_rnode_primary;
use super::lxmf_attachments::{
    OutboundMedia, decode_outbound_attachments, sanitize_attachment_file_name,
};
use super::lxmf_compose;
use super::lxmf_delivery::{
    LXMF_APP, PROPAGATION_SYNC_ANNOUNCE_SETTLE, send_lxmf_delivery_announce,
    spawn_lxmf_announce_loop, spawn_lxmf_inbound_receiver, spawn_lxmf_outbound_backchannel,
};
use super::lxmf_inbound_log::InboundPushOutcome;
use super::lxmf_reception::{LxmfReception, refresh_ble_peer_reception_interfaces};
use super::lxmf_resumable_store::LxmfResumableStore;
use super::nomad_file::{nomad_file_name_from_metadata_or_path, nomad_file_name_from_path};
use super::nomad_link_errors::{
    NomadLinkSessionKind, map_nomad_link_session_kind, nomad_link_session_kind_from_timeout_what,
};
use super::nomad_link_reuse::{
    NomadFreshRequestOutcome, nomad_fresh_request_must_drop_cache, nomad_link_cache_should_reuse,
};
use super::nomad_link_schedule::{
    NomadLinkSchedule, nomad_link_lock_wait, nomad_link_schedule_bumps_generation,
    nomad_link_schedule_cancels_prior, nomad_link_schedule_holds_request_queue,
    nomad_media_queue_lock_wait,
};
use super::nomad_request_payload::{
    nomad_link_request_data_value, nomad_media_request_payload, nomad_page_request_payload,
};
use super::nomad_server::NomadServerHandle;
use super::nomad_timeouts;
use super::packet_log::{
    PacketLogBuffer, collect_tx_interface_names_for_egress, wire_packet_from_tap,
};
use super::path_failover::{
    self, PathSlotCandidate, active_via_hash_from_slots, live_interface_names,
    record_path_failover_attempt, remaining_live_ifaces, select_unblocked_slot,
    should_attempt_nomad_via_failover, should_attempt_propagation_via_failover, via_prefix,
};
use super::path_medium::{self, PathMediumPreferenceSetting, PathMediumSetting};
use super::path_speed;
use super::persistence::PersistedState;
use super::pn_hosting_apply::{apply_pn_hosting_policy_to_node, apply_pn_hosting_policy_to_router};
use super::pn_hosting_policy::PnHostingPolicy;
use super::propagation_announce::PropagationAnnounceLoop;
use super::propagation_bridge::{FailoverRestart, LocalInboxSync, PropagationBridge};
use super::propagation_download::ClientDownloadPoll;
use super::propagation_serve::PropagationServeHandle;
use super::rncp_staging::RncpStaging;
use super::rncp_transfer::RncpTransferManager;
use super::rnsh_session::RnshSessionManager;
use super::rrc_defaults::RRC_HUB_ASPECT;
use super::rrc_hub::RrcHubHandle;
use super::rrc_session::{RrcSessionManager, initial_connect_deadline_from};
use super::stamp_activity;
use super::types::NomadServingStatus;
use super::types::{ContactRow, InterfaceRow, LxmfReactionRequest, LxmfSendRequest, PeerRow};
use super::via::{
    classify_interface, classify_path_interface_name, merge_live_interfaces_with_config,
    merge_observed_egress_vias, resolve_lxmf_sent_via,
};
use super::voice_session::VoiceSessionManager;
use crate::api::path_capability::ConsumedPathCapability;
use lxmf_outbound::{LxmfOutboundDriver, PathTableRoute};

/// Settle window for PacketTap Tx correlation after LXMF enqueue.
const LXMF_EGRESS_TAP_SETTLE_MS: u64 = 1500;

/// Cap blocking transport control queries so HTTP handlers return cached state
/// before the Electron IPC proxy GET timeout (10s default).
const TRANSPORT_QUERY_TIMEOUT: Duration = Duration::from_secs(20);

/// lxmd `last_propagation_check` parity: Host-serving silent client `/get` when
/// the local store is quiet (inbox catch-up from peered remotes).
const HOST_PERIODIC_GET_INTERVAL: Duration = Duration::from_secs(90);

#[cfg(feature = "rns-ble")]
struct BlePeerRuntimeState {
    spawned: HashMap<String, u64>,
    foreground_wake: Arc<tokio::sync::Notify>,
}

/// Map GetInterfaceStats TX fill into API Option fields.
/// Offline interfaces and zero-capacity queues stay unset (unavailable).
pub(crate) fn live_interface_tx_queue_fields(
    online: bool,
    tx_queue_used: u64,
    tx_queue_max: u64,
) -> (Option<u64>, Option<u64>) {
    if !online || tx_queue_max == 0 {
        (None, None)
    } else {
        (Some(tx_queue_used), Some(tx_queue_max))
    }
}

/// Forward LXMF 1.4 destination retains so identity outlives the path (lxmd parity).
async fn apply_destination_retains(handle: &reticulum::ReticulumHandle, retains: Vec<[u8; 16]>) {
    for dest in retains {
        let retained = match tokio::time::timeout(
            TRANSPORT_QUERY_TIMEOUT,
            handle.query_control(TransportQuery::RetainDestination { dest }),
        )
        .await
        {
            Ok(Some(_)) => true,
            Ok(None) | Err(_) => false,
        };
        if !retained {
            tracing::debug!(
                dest = %hex::encode(dest),
                "Reticulum did not retain a delivered destination"
            );
        }
    }
}

/// Announce-rebroadcast backlog at which a slow RF interface's queued
/// announces are considered stale. At ANNOUNCE_CAP spacing (2%), an SF8
/// RNode drains ~3 announces/min, so 1,000 queued entries already represent
/// hours of airtime while new destinations keep arriving far faster.
pub(crate) const ANNOUNCE_QUEUE_WATCHDOG_MAX: u64 = 1_000;
/// Bitrate ceiling (bps) for "slow RF" interfaces covered by the watchdog.
pub(crate) const ANNOUNCE_QUEUE_WATCHDOG_MAX_BITRATE_BPS: u64 = 10_000;
/// Minimum spacing between watchdog drops so a refilling queue is not churned.
pub(crate) const ANNOUNCE_QUEUE_WATCHDOG_COOLDOWN: Duration = Duration::from_secs(600);

pub(crate) fn announce_queue_watchdog_needed(announce_queue: u64, bitrate_bps: u64) -> bool {
    // bitrate 0 is unknown, not slow RF (same predicate as the slow-RF announce filter).
    announce_queue >= ANNOUNCE_QUEUE_WATCHDOG_MAX
        && bitrate_bps > 0
        && bitrate_bps <= ANNOUNCE_QUEUE_WATCHDOG_MAX_BITRATE_BPS
}

/// Per-interface watchdog cooldown: an interface is due when it has never
/// been pruned or its own last prune was at least the cooldown ago. Keying
/// this by interface lets each qualifying queue be pruned independently.
pub(crate) fn announce_queue_watchdog_due(last_pruned_at: Option<Instant>, now: Instant) -> bool {
    match last_pruned_at {
        None => true,
        Some(t) => now.duration_since(t) >= ANNOUNCE_QUEUE_WATCHDOG_COOLDOWN,
    }
}

/// Live `GetInterfaceStats.mode` is only meaningful while the interface is online.
pub(crate) fn live_interface_runtime_mode_if_online(online: bool, mode: &str) -> Option<String> {
    if online {
        config::live_interface_runtime_mode(mode)
    } else {
        None
    }
}

/// Outcome of a `local-prop` Sync request ([`LiveBridge::sync_local_propagation_inbox`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalPropagationSync {
    /// Our mail was drained from the local store; the count delivered to Chat.
    Drained(usize),
    /// The messagestore is still loading; the drain runs once the load finishes.
    Loading,
    /// No drain ran: a stop had already closed the drain set (or the drain panicked). Any
    /// mail the drain did not take stays in the store.
    Unavailable,
}

pub struct LiveBridge {
    reception_interfaces: Arc<Mutex<Vec<InterfaceRow>>>,
    config_dir: PathBuf,
    /// Scan-mode restarts stay passive: startup and periodic outbound announces are
    /// suppressed until a normal restart restores the original radio profile.
    suppress_announces: bool,
    storage_dir: PathBuf,
    handle: reticulum::ReticulumHandle,
    _shutdown: LiveRuntimeShutdown,
    background_tasks: LiveTasks,
    /// `local-prop` drains: each takes our mail out of the store before it reaches Chat. A stop
    /// waits for a started drain to release the store (up to [`LOCAL_DRAIN_STOP_BUDGET`]), then
    /// closes the set; the drain still delivers its mail on its blocking thread while the
    /// process runs.
    local_drain_tasks: Arc<LiveTasks>,
    router: Arc<tokio::sync::Mutex<LxmRouter>>,
    identity: Identity,
    lxmf_hash_hex: String,
    display_name: String,
    peer_via_cache: Arc<Mutex<HashMap<String, String>>>,
    /// Maintained path-table snapshot from the 2s maintenance tick (or forced fetch).
    path_peer_cache: Arc<Mutex<Vec<PeerRow>>>,
    path_peer_cache_fetched_at: Arc<Mutex<Option<Instant>>>,
    display_name_cache: Arc<Mutex<HashMap<String, String>>>,
    outbound: Arc<Mutex<LxmfOutboundDriver>>,
    propagation: Arc<PropagationBridge>,
    prop_serve: Arc<PropagationServeHandle>,
    prop_announce: Arc<PropagationAnnounceLoop>,
    pn_hosting_policy: Arc<Mutex<PnHostingPolicy>>,
    /// Per-run cancel token; replaced on each new sync so stale emitters cannot reset it.
    sync_cancel: Mutex<Arc<AtomicBool>>,
    /// Generation for the active sync emitter; stale emitters must not cancel/clear pins.
    sync_run_id: Arc<AtomicU64>,
    /// In-memory heard `lxmf.propagation` announces (not auto-configured).
    discovered_propagation: Arc<Mutex<HashMap<String, super::DiscoveredPropagationRow>>>,
    /// Last successful LXMF delivery announce (startup / periodic / manual / sync debounce).
    last_lxmf_announce_at: Arc<Mutex<Option<Instant>>>,
    event_tx: broadcast::Sender<String>,
    packet_log: Arc<PacketLogBuffer>,
    /// Recent inbound LXMF for WS catch-up (shared with StackHandle). Held so the
    /// delivery callback Arc stays alive for the lifetime of the bridge.
    #[allow(dead_code)]
    inbound_lxmf: Arc<super::lxmf_inbound_log::LxmfInboundBuffer>,
    /// Serialize Nomad Link *attempts* — transport actor is single-threaded and
    /// overlapping page/file/media Link queries contend with path/pubkey discovery.
    /// Held only for one LinkSession request (released between via-failover rounds).
    nomad_link_lock: Arc<tokio::sync::Mutex<()>>,
    /// Request-scoped serialization for [`NomadLinkSchedule::Queue`] (`/media`):
    /// held across the initial Link attempt and all via-failover work so a sibling
    /// image cannot start while the first is in `suppress_via_and_rediscover`.
    nomad_media_queue_lock: Arc<tokio::sync::Mutex<()>>,
    /// Cancel in-flight Nomad Link when a newer page/file selection arrives
    /// (renderer debounce coalesces clicks; leaving the Nomad tab does not cancel).
    /// `/media` installs this slot only while holding `nomad_link_lock`.
    nomad_link_cancel: Arc<tokio::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>,
    nomad_link_generation: Arc<AtomicU64>,
    /// Reused initiator session for sequential Nomad page/media to one dest.
    nomad_link_session: Arc<tokio::sync::Mutex<Option<NomadCachedLink>>>,
    rrc_hub: Arc<RrcHubHandle>,
    rrc_session: Arc<RrcSessionManager>,
    rnsh_session: Arc<RnshSessionManager>,
    rncp_transfer: Arc<RncpTransferManager>,
    voice_session: Arc<VoiceSessionManager>,
    games_session: Arc<GamesSessionManager>,
    /// Signed-but-not-yet-terminal LXMF outbound (`ResumableLxMessage` bytes).
    resumable_store: Option<Arc<LxmfResumableStore>>,
    /// Local Nomad page/file host (rsNomad / nomad-core).
    nomad_server: Arc<NomadServerHandle>,
    /// Shared persisted stack state (Nomad node list, prefs).
    persisted: Arc<RwLock<PersistedState>>,
    #[cfg(feature = "rns-ble")]
    ble_peer_state: Arc<tokio::sync::Mutex<BlePeerRuntimeState>>,
    /// `shared` | `standalone` (never `client`; see `instance_policy`).
    instance_mode: &'static str,
    /// Shared endpoint owned by another Reticulum app when Share was requested.
    shared_instance_conflict: Option<String>,
    /// Interfaces that failed to start while the rest of the stack continued
    /// (`keep_starting_after_interface_failure`).
    startup_interface_failures: Vec<(String, String)>,
}

/// Cached Nomad initiator Link for one remote `nomadnetwork.node` dest.
struct NomadCachedLink {
    dest: [u8; 16],
    /// Whether this Link sent LINKIDENTIFY; a Link cannot change it later.
    identify: bool,
    handle: LinkSessionHandle,
}

struct LiveRuntimeShutdown(ShutdownSignal);

impl Drop for LiveRuntimeShutdown {
    fn drop(&mut self) {
        self.0.trigger();
    }
}

impl LiveBridge {
    pub fn instance_mode(&self) -> &'static str {
        self.instance_mode
    }

    pub fn shared_instance_conflict(&self) -> Option<&str> {
        self.shared_instance_conflict.as_deref()
    }

    /// `(interface_name, error)` pairs recorded when init continued past a failed iface.
    pub fn startup_interface_failures(&self) -> &[(String, String)] {
        &self.startup_interface_failures
    }

    /// Settings other Reticulum apps need to attach to this process as clients.
    pub fn shared_instance_client_settings(&self) -> serde_json::Value {
        super::instance_policy::client_settings_json(self.instance_mode, &self.handle.config)
    }

    /// Stop this generation's services before reusing the process for a new live stack.
    pub async fn prepare_stop(&self) -> Result<(), String> {
        tracing::info!("prepare_stop: shutting down live services and RNS runtime");
        // Background work first, so no waiter can hand a new drain over; then wait for any
        // started drain to release the store (the next generation opens it). Its delivery goes
        // on afterwards on its own blocking thread (see `spawn_local_inbox_drain`).
        self.background_tasks.stop().await;
        self.local_drain_tasks.finish(LOCAL_DRAIN_STOP_BUDGET).await;
        self.prop_announce.stop();
        self.prop_serve.stop();
        self.cancel_propagation_sync().await;
        let cleanup = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(
                self.rrc_session.disconnect(None),
                self.rnsh_session.shutdown_all(),
                self.voice_session.shutdown(),
                self.rncp_transfer.stop_listener(),
                self.nomad_server.stop(),
                self.rrc_hub.stop(),
                self.close_nomad_link_session(),
            )
        })
        .await;
        if let Ok(((), (), (), (), Err(error), _, ())) = &cleanup {
            tracing::warn!(error = %error, "Nomad shutdown failed");
        }
        // Always start the runtime-owned drain, even when an application service stalls.
        tokio::time::timeout(Duration::from_secs(10), self.handle.shutdown_and_wait())
            .await
            .map_err(|_| "RNS shutdown timed out; restart was not applied".to_string())?;
        let ((), (), (), (), nomad_stopped, rrc_hub_stopped, ()) = cleanup
            .map_err(|_| "live service shutdown timed out; restart was not applied".to_string())?;
        nomad_stopped?;
        rrc_hub_stopped?;
        Ok(())
    }

    pub(super) fn spawn_background(
        &self,
        future: impl std::future::Future<Output = ()> + Send + 'static,
    ) {
        self.background_tasks.spawn(future);
    }

    fn primary_local_serial_id(&self) -> Option<String> {
        let state = PersistedState::load(&self.config_dir, &self.storage_dir);
        let config_ifaces =
            config::interfaces_from_config_dir(&self.config_dir).unwrap_or_default();
        local_rnode_primary::resolve_effective_primary_local_serial_interface_id(
            &config_ifaces,
            state.primary_local_serial_interface_id.as_deref(),
        )
    }

    fn path_interface_for_hash(&self, destination_hash: &str) -> Option<String> {
        self.peer_via_cache
            .lock()
            .ok()
            .and_then(|cache| cache.get(destination_hash).cloned())
            .filter(|name| !name.is_empty())
    }

    fn resolve_lxmf_egress_via(
        &self,
        ifaces: &[InterfaceRow],
        path_hash: &str,
        delivery_method: DeliveryMethod,
        preferred_pn_hash: Option<&str>,
    ) -> String {
        let path_iface = match delivery_method {
            DeliveryMethod::Propagated => preferred_pn_hash
                .and_then(|pn| self.path_interface_for_hash(pn))
                .or_else(|| self.path_interface_for_hash(path_hash)),
            _ => self.path_interface_for_hash(path_hash),
        };
        resolve_lxmf_sent_via(
            path_iface.as_deref(),
            ifaces,
            self.primary_local_serial_id().as_deref(),
        )
    }

    fn schedule_egress_tap_upgrade(
        &self,
        message_hash: String,
        to_hash: String,
        preferred_pn_hash: Option<String>,
        initial_via: String,
        interfaces: Vec<InterfaceRow>,
        since_ts_ms: u64,
    ) {
        let packet_log = self.packet_log.clone();
        let event_tx = self.event_tx.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(LXMF_EGRESS_TAP_SETTLE_MS)).await;
            let rows = packet_log.snapshot(256);
            let mut dests: Vec<&str> = vec![to_hash.as_str()];
            if let Some(ref pn) = preferred_pn_hash {
                dests.push(pn.as_str());
            }
            let iface_names = collect_tx_interface_names_for_egress(&rows, since_ts_ms, &dests);
            if iface_names.is_empty() {
                return;
            }
            let observed: Vec<&str> = iface_names
                .iter()
                .map(|name| classify_path_interface_name(name, &interfaces))
                .collect();
            let mut atoms: Vec<&str> = initial_via.split('+').filter(|p| !p.is_empty()).collect();
            atoms.extend(observed.iter().copied());
            let merged = merge_observed_egress_vias(atoms);
            if merged == initial_via {
                return;
            }
            lxmf_outbound::emit_outbound_egress_via(
                &event_tx,
                &message_hash,
                Some(&to_hash),
                &merged,
            );
        });
    }
}

/// Select persisted host peers for router restore: a peer saved as static is
/// dropped when it is no longer configured static, while dynamic peers always
/// restore. Every restored peer gets its current static flag.
fn merge_restored_host_peers(static_peers: &[[u8; 16]], persisted: Vec<LxmPeer>) -> Vec<LxmPeer> {
    persisted
        .into_iter()
        .filter_map(|mut peer| {
            let now_static = static_peers.contains(&peer.destination_hash);
            if peer.is_static && !now_static {
                return None;
            }
            peer.is_static = now_static;
            Some(peer)
        })
        .collect()
}

impl LiveBridge {
    #[allow(clippy::too_many_arguments)] // live bridge wiring keeps explicit ownership boundaries
    pub async fn spawn(
        config_dir: PathBuf,
        storage_dir: PathBuf,
        event_tx: broadcast::Sender<String>,
        packet_log: Arc<PacketLogBuffer>,
        inbound_lxmf: Arc<super::lxmf_inbound_log::LxmfInboundBuffer>,
        inner: Arc<RwLock<PersistedState>>,
        rrc_hub_store_lock: Arc<tokio::sync::Mutex<()>>,
        suppress_announces: bool,
    ) -> Result<Self, String> {
        let config_str = config_dir
            .to_str()
            .ok_or("invalid config dir path")?
            .to_string();
        let identity_path = crate::stack::identity_apply::identity_file_path(&config_dir);
        let identity_configured = inner.read().await.identity.configured;
        let identity = if identity_path.exists() {
            crate::stack::identity_apply::load_identity_from_path(&identity_path)?
        } else if identity_configured {
            return Err("identity file missing; re-import or generate identity".into());
        } else {
            return Err("identity not configured for live stack".into());
        };

        let background_tasks = LiveTasks::default();
        let is_foreground = Arc::new(AtomicBool::new(true));
        let share_instance = config::get_stack_settings(&config_dir)
            .map(|s| s.share_instance)
            .unwrap_or(false);
        let startup = Box::pin(super::instance_policy::init_owned_or_standalone(
            &config_str,
            share_instance,
            is_foreground,
        ))
        .await?;
        let shutdown = startup.shutdown;
        let shutdown_guard = LiveRuntimeShutdown(shutdown.clone());
        let handle = startup.handle;
        let enforce_stamps = config::get_stack_settings(&config_dir)
            .map(|settings| settings.enforce_stamps)
            .unwrap_or(false);
        super::instance_policy::apply_stamp_enforcement(&handle, &config_dir, enforce_stamps).await;
        let shared_instance_conflict = startup.shared_instance_conflict;
        let instance_mode = super::instance_policy::instance_mode_label(handle.instance_mode);
        let startup_interface_failures: Vec<(String, String)> = handle
            .startup_interface_failures()
            .iter()
            .map(|(name, error)| (name.clone(), error.clone()))
            .collect();
        for (name, error) in &startup_interface_failures {
            tracing::warn!(
                interface = %name,
                error = %error,
                "RNS interface failed at startup; continuing (keep_starting_after_interface_failure)"
            );
        }
        if !startup_interface_failures.is_empty() {
            let _ = event_tx.send(
                serde_json::json!({
                    "type": "startup_interface_failures",
                    "payload": {
                        "failures": startup_interface_failures
                            .iter()
                            .map(|(name, error)| serde_json::json!({ "name": name, "error": error }))
                            .collect::<Vec<_>>(),
                    },
                })
                .to_string(),
            );
        }

        handle
            .enable_on_network_discovery(Arc::new(
                lxmf_core::discovery_stamper::LxmfDiscoveryStamper::default(),
            ))
            .await;

        let (tap_tx, mut tap_rx) = broadcast::channel(256);
        handle.register_packet_tap(tap_tx).await;
        let lxmf_dest_hash =
            Destination::hash_from_name_and_identity(LXMF_APP, Some(&identity.hash));
        let reception = Arc::new(LxmfReception::default());
        let reception_tap = reception.clone();
        let reception_interfaces = Arc::new(Mutex::new(
            config::interfaces_from_config_dir(&config_dir).unwrap_or_default(),
        ));
        let reception_interfaces_tap = reception_interfaces.clone();
        let packet_log_tap = packet_log.clone();
        // Keep PacketLogBuffer for GET /api/v1/packets + egress evidence, but do NOT emit
        // wire_packet on the shared event bus — that starves lxmf_message under large meshes.
        background_tasks.spawn(async move {
            loop {
                match tap_rx.recv().await {
                    Ok(evt) => {
                        if let Ok(interfaces) = reception_interfaces_tap.lock() {
                            reception_tap.observe(&evt, lxmf_dest_hash, &interfaces);
                        }
                        let row = wire_packet_from_tap(&evt);
                        packet_log_tap.push(row);
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });

        // Offline inbox / PN identity is lxmf.propagation — not the delivery destination.
        let lxmf_propagation_dest_hash =
            Destination::hash_from_name_and_identity("lxmf.propagation", Some(&identity.hash));
        let lxmf_hash_hex = hex::encode(lxmf_dest_hash);
        let display_name = inner
            .read()
            .await
            .identity
            .display_name
            .clone()
            .unwrap_or_else(|| "Self".into());

        let peer_via_cache: Arc<Mutex<HashMap<String, String>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let path_peer_cache: Arc<Mutex<Vec<PeerRow>>> = Arc::new(Mutex::new(Vec::new()));
        let path_peer_cache_fetched_at: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
        let display_name_cache: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new({
            let state = inner.read().await;
            contacts_to_name_map(&state.contacts)
        }));

        let pn_hosting_policy = {
            let state = inner.read().await;
            state.pn_hosting_policy.clone()
        };
        let mut router = LxmRouter::new(lxmf_core::router::RouterConfig::default());
        apply_pn_hosting_policy_to_router(&mut router, &pn_hosting_policy);
        router.set_transport(handle.transport_tx.clone());

        let games_session = Arc::new(GamesSessionManager::spawn(
            &storage_dir,
            lxmf_hash_hex.clone(),
            event_tx.clone(),
        ));
        spawn_games_lxmf_outbound_bridge(
            &background_tasks,
            games_session.clone(),
            event_tx.subscribe(),
        );

        let cache_for_cb = peer_via_cache.clone();
        let name_cache_for_cb = display_name_cache.clone();
        let event_tx_cb = event_tx.clone();
        let inbound_lxmf_cb = inbound_lxmf.clone();
        let self_hash_cb = lxmf_hash_hex.clone();
        let self_name_cb = display_name.clone();
        let config_dir_for_cb = config_dir.clone();
        let games_session_cb = games_session.clone();
        let reception_cb = reception.clone();
        router.register_delivery_callback(move |msg| {
            let radio_reception = reception_cb.take(Some(msg.message_id()));
            if !msg.incoming {
                return;
            }
            let sender_hex = hex::encode(msg.source_hash());
            if games_session_cb.handle_inbound_lxmf(
                &lxmf_compose::standard_fields_map(msg),
                &sender_hex,
                &msg.content_text(),
            ) {
                return;
            }
            // Match path-table iface name to local config (same as outbound) so
            // TCP hubs named e.g. "RNS Testnet" classify as tcp, not network.
            let received_via = if msg.method == DeliveryMethod::Paper {
                "paper".to_string()
            } else {
                cache_for_cb
                    .lock()
                    .ok()
                    .and_then(|cache| cache.get(&sender_hex).cloned())
                    .map(|iface_name| {
                        let config_rows = config::interfaces_from_config_dir(&config_dir_for_cb)
                            .unwrap_or_default();
                        classify_path_interface_name(&iface_name, &config_rows).to_string()
                    })
                    .unwrap_or_else(|| "network".into())
            };
            let inbound_sender_name = name_cache_for_cb
                .lock()
                .ok()
                .map(|cache| resolve_inbound_sender_name_map(&cache, &sender_hex))
                .unwrap_or_else(|| sender_hex.get(..12).unwrap_or(&sender_hex).to_string());
            let mut payload = lxmf_payload_from_message(
                msg,
                &self_hash_cb,
                &self_name_cb,
                Some(&received_via),
                None,
                "inbound",
                Some(&inbound_sender_name),
            );
            if let Some(reception) = radio_reception {
                payload["rx_radio_transport"] = reception.transport.into();
                payload["rx_hops"] = reception.hops.into();
                payload["rx_snr"] = serde_json::json!(reception.snr);
                payload["rx_rssi"] = serde_json::json!(reception.rssi);
            }
            // Buffer before WS emit so lag/reconnect can catch up via GET /api/v1/lxmf/recent.
            // Stamp `ring_seq` on accepted rows so live watermark and catch-up share a cursor.
            // Duplicate (redelivery already buffered/emitted): suppress emit + receipt warn.
            // Unavailable (poisoned lock): still emit the original payload.
            let payload = match inbound_lxmf_cb.push(payload.clone()) {
                InboundPushOutcome::Accepted(stamped) => stamped,
                InboundPushOutcome::Duplicate => {
                    tracing::debug!(
                        message_hash = %payload
                            .get("message_hash")
                            .and_then(|v| v.as_str())
                            .unwrap_or(""),
                        "duplicate inbound LXMF suppressed"
                    );
                    return;
                }
                InboundPushOutcome::Unavailable => payload,
            };
            let message_hash = payload
                .get("message_hash")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if msg.method == DeliveryMethod::Propagated {
                let from_prefix = sender_hex.get(..12).unwrap_or(&sender_hex);
                tracing::debug!(
                    target: "propagation-retrieve",
                    message_hash = %message_hash,
                    from_prefix = %from_prefix,
                    "inbound LXMF delivered via propagation"
                );
            }
            // Rate-limited warn so developer bundles can prove sidecar receipt without spam.
            rate_limited_inbound_lxmf_warn(&sender_hex, message_hash);
            // Contacts are manual-only in mesh-client; do not upsert on inbound LXMF.
            emit_lxmf_event(&event_tx_cb, payload);
        });

        let router = Arc::new(tokio::sync::Mutex::new(router));
        spawn_lxmf_inbound_receiver(
            &background_tasks,
            handle.transport_tx.clone(),
            &identity,
            lxmf_dest_hash,
            router.clone(),
            reception,
        );
        let last_lxmf_announce_at = Arc::new(Mutex::new(None));
        if suppress_announces {
            tracing::info!("scan-mode restart: LXMF delivery announce loop suppressed");
        } else {
            spawn_lxmf_announce_loop(
                &background_tasks,
                handle.transport_tx.clone(),
                identity.clone(),
                lxmf_dest_hash,
                config_dir.clone(),
                inner.clone(),
                Arc::clone(&last_lxmf_announce_at),
            );
        }

        #[cfg(feature = "rns-ble")]
        let foreground_wake = Arc::new(tokio::sync::Notify::new());
        #[cfg(feature = "rns-ble")]
        {
            let event_tx_ble = event_tx.clone();
            let (ble_evt_tx, mut ble_evt_rx) = tokio::sync::mpsc::channel(64);
            rns_interface::ble_peer::install_event_dispatcher(ble_evt_tx);
            background_tasks.spawn(async move {
                while let Some(evt) = ble_evt_rx.recv().await {
                    let payload = serde_json::to_value(&evt).unwrap_or(serde_json::json!({}));
                    let msg = serde_json::json!({ "type": "ble_peer", "payload": payload });
                    let _ = event_tx_ble.send(msg.to_string());
                }
            });
        }

        // Outbound Direct reusable links ACK peer replies via LinkProof even when the
        // plaintext is not forwarded — wire set_inbound_packet_sender so backchannel
        // DATA reaches the same unpack path as peer-initiated lxmf.delivery links.
        let resumable_store = match LxmfResumableStore::open(storage_dir.join("lxmf_resumable.db"))
        {
            Ok(store) => Some(Arc::new(store)),
            Err(e) => {
                tracing::error!(error = %e, "failed to open lxmf_resumable.db; crash resume disabled");
                None
            }
        };
        let mut outbound_driver =
            LxmfOutboundDriver::new(handle.transport_tx.clone(), &identity, &lxmf_hash_hex);
        outbound_driver.set_inbound_packet_sender(spawn_lxmf_outbound_backchannel(
            &background_tasks,
            lxmf_dest_hash,
            router.clone(),
        ));
        outbound_driver.set_propagation_max_message_size(
            pn_hosting_policy.propagation_limit_kb.saturating_mul(1024),
        );
        if let Some(ref store) = resumable_store {
            outbound_driver.set_resumable_store(Arc::clone(store));
        }
        let outbound = Arc::new(Mutex::new(outbound_driver));

        let nomad_server = Arc::new(NomadServerHandle::new());
        nomad_server.set_suppress_announces(suppress_announces);
        let rncp_transfer = RncpTransferManager::spawn(
            handle.transport_tx.clone(),
            identity.clone(),
            event_tx.clone(),
            config_dir.clone(),
        );
        rncp_transfer.set_suppress_announces(suppress_announces);
        let bridge = Self {
            reception_interfaces,
            config_dir: config_dir.clone(),
            suppress_announces,
            storage_dir: storage_dir.clone(),
            handle: handle.clone(),
            _shutdown: shutdown_guard,
            background_tasks,
            local_drain_tasks: Arc::new(LiveTasks::default()),
            router,
            identity: identity.clone(),
            lxmf_hash_hex: lxmf_hash_hex.clone(),
            display_name: display_name.clone(),
            peer_via_cache,
            path_peer_cache,
            path_peer_cache_fetched_at,
            display_name_cache,
            outbound,
            propagation: {
                let prop = Arc::new(PropagationBridge::new(
                    handle.transport_tx.clone(),
                    lxmf_propagation_dest_hash,
                    storage_dir.join("propagation"),
                    &identity,
                    &pn_hosting_policy,
                )?);
                prop.spawn_messagestore_load();
                prop
            },
            prop_serve: Arc::new(PropagationServeHandle::new()),
            prop_announce: Arc::new(PropagationAnnounceLoop::new()),
            pn_hosting_policy: Arc::new(Mutex::new(pn_hosting_policy)),
            sync_cancel: Mutex::new(Arc::new(AtomicBool::new(false))),
            sync_run_id: Arc::new(AtomicU64::new(0)),
            discovered_propagation: Arc::new(Mutex::new(HashMap::new())),
            last_lxmf_announce_at,
            event_tx: event_tx.clone(),
            packet_log,
            inbound_lxmf,
            nomad_link_lock: Arc::new(tokio::sync::Mutex::new(())),
            nomad_media_queue_lock: Arc::new(tokio::sync::Mutex::new(())),
            nomad_link_cancel: Arc::new(tokio::sync::Mutex::new(None)),
            nomad_link_generation: Arc::new(AtomicU64::new(0)),
            nomad_link_session: Arc::new(tokio::sync::Mutex::new(None)),
            rrc_hub: Arc::new(RrcHubHandle::new(
                config_dir.clone(),
                storage_dir.clone(),
                handle.transport_tx.clone(),
                event_tx.clone(),
                inner.clone(),
                rrc_hub_store_lock,
            )),
            rrc_session: Arc::new(RrcSessionManager::spawn(
                handle.transport_tx.clone(),
                identity.clone(),
                event_tx.clone(),
            )),
            rnsh_session: Arc::new(RnshSessionManager::spawn(
                handle.transport_tx.clone(),
                identity.clone(),
                event_tx.clone(),
            )),
            rncp_transfer: Arc::new(rncp_transfer),
            voice_session: Arc::new(VoiceSessionManager::spawn_with_announcements(
                &handle.transport_tx,
                &identity,
                event_tx.clone(),
                !suppress_announces,
            )),
            games_session,
            resumable_store,
            nomad_server,
            persisted: inner.clone(),
            #[cfg(feature = "rns-ble")]
            ble_peer_state: Arc::new(tokio::sync::Mutex::new(BlePeerRuntimeState {
                spawned: HashMap::new(),
                foreground_wake: foreground_wake.clone(),
            })),
            instance_mode,
            shared_instance_conflict,
            startup_interface_failures,
        };

        if let Some(slot) = bridge.propagation.client_link_slot()
            && let Ok(mut driver) = bridge.outbound.lock()
        {
            driver.set_propagation_link_slot(slot);
        }

        // Mode Off keeps Preferred on disk but must not arm an outbound PN at stack start.
        let propagation_mode_off = inner.read().await.propagation_mode.is_off();
        let preferred_prop_hash = {
            let state = inner.read().await;
            if propagation_mode_off {
                None
            } else {
                state.preferred_propagation_id.as_ref().and_then(|id| {
                    state
                        .propagation
                        .iter()
                        .find(|p| p.id == *id)
                        .and_then(|p| p.destination_hash.clone())
                })
            }
        };

        if suppress_announces {
            tracing::info!("scan-mode restart: resumable outbound restore deferred");
        } else {
            bridge.restore_resumable_outbound().await;
        }
        stamp_activity::clear();
        stamp_activity::spawn_forwarders(
            &bridge.background_tasks,
            &bridge.handle,
            &bridge.event_tx,
        );
        bridge.spawn_maintenance(event_tx);
        bridge.spawn_background(super::discovery_persistence::run(
            inner.clone(),
            config_dir.clone(),
            storage_dir.clone(),
        ));

        // Local-prop serve/announce is deferred until messagestore load finishes
        // (see StackHandle::attach_live) so we do not advertise an empty PN.
        bridge.rehydrate_propagation_identities_from_persisted();
        // Keep persisted local-prop hash on lxmf.propagation (legacy rows stored delivery).
        {
            let mut state = inner.write().await;
            if let Some(node) = state.propagation.iter_mut().find(|p| p.id == "local-prop") {
                node.destination_hash = Some(bridge.propagation_local_hash());
            }
            let _ = state.save(&config_dir, &storage_dir);
        }

        if let Some(hash_hex) = preferred_prop_hash {
            bridge.set_outbound_propagation_node(Some(&hash_hex)).await;
        } else if propagation_mode_off {
            tracing::info!(
                target: "lxmf-outbound",
                "propagation mode off — no outbound propagation node armed at stack start"
            );
        } else {
            // Normal on a fresh install / before a PN is chosen; not actionable as a warning.
            tracing::info!(
                target: "lxmf-outbound",
                "no preferred propagation destination_hash at stack start — Direct→PN cascade remotes may be empty"
            );
        }
        bridge.refresh_pn_cascade_candidates().await;

        // BLE Peer sync is started from StackHandle::attach_live after HTTP is up.

        {
            let mut state = inner.write().await;
            state.rns_ready = true;
            state.lxmf_ready = true;
        }

        let (nomad_enabled, nomad_name, nomad_content_source, nomad_allow_executable) = {
            let state = inner.read().await;
            let name = state
                .nomad_serving_display_name
                .clone()
                .filter(|n| !n.trim().is_empty())
                .or_else(|| {
                    state
                        .identity
                        .display_name
                        .clone()
                        .filter(|n| !n.trim().is_empty() && n != "Self")
                })
                .unwrap_or_else(|| "Nomad node".into());
            (
                state.nomad_serving_enabled,
                name,
                state.nomad_serving_content_source.clone(),
                super::restored_nomad_allow_executable_pages(
                    state.nomad_serving_allow_executable_pages,
                ),
            )
        };
        // Accepted local-state trust: resume the folders selected in an earlier
        // session. Requiring a picker on every restart breaks unattended hosting.
        // Fresh renderer path changes retain their picker/capability checks.
        bridge
            .nomad_server
            .set_allow_executable_pages(nomad_allow_executable)
            .await;
        match &nomad_content_source {
            Some(path) => {
                bridge
                    .nomad_server
                    .load_content_source_path(Some(std::path::PathBuf::from(path)))
                    .await;
            }
            None if nomad_enabled => {
                tracing::warn!(
                    "[nomad-serving] failed to restore Nomad serving: content_source_required"
                );
                bridge
                    .nomad_server
                    .set_last_error(Some("content_source_required".into()))
                    .await;
            }
            None => {}
        }

        if nomad_enabled
            && nomad_content_source.is_some()
            && let Err(error) = bridge.start_nomad_serving(nomad_name).await
        {
            tracing::warn!("[nomad-serving] failed to restore Nomad serving: {error}");
            bridge.nomad_server.set_last_error(Some(error)).await;
        }

        // Restore the inbound rncp listener the user enabled in a previous
        // session (Remote → Settings → Inbound file offers). Failure point:
        // save dir missing or listener spawn error — log and stay disabled;
        // the UI shows Off and the user can re-enable manually.
        let rncp_restore = {
            let state = inner.read().await;
            (
                state.rncp_listener_enabled,
                state.rncp_listener_save_dir.clone(),
                state.rncp_listener_allow_fetch,
                state.rncp_listener_fetch_jail.clone(),
                state.rncp_listener_overwrite,
                state.rncp_listener_allowed.clone(),
                state.rncp_listener_blocked.clone(),
            )
        };
        let (enabled, save_dir, allow_fetch, fetch_jail, overwrite, allowed, blocked) =
            rncp_restore;
        let persisted_save_dir = save_dir.clone().map(PathBuf::from);
        let reconcile_ok = if let Some(save_dir) = persisted_save_dir.as_ref() {
            match RncpStaging::reconcile(save_dir.clone()).await {
                Ok(()) => true,
                Err(error) => {
                    tracing::warn!(
                        "[rncp] failed to reconcile persisted staging directory {}: {error}",
                        save_dir.display()
                    );
                    false
                }
            }
        } else {
            true
        };
        if enabled && reconcile_ok {
            let mode = if allowed.is_empty() {
                "ask"
            } else {
                "allow_all_listed"
            };
            if let Err(e) = bridge.rncp_configure_policy(mode, allowed, blocked).await {
                tracing::warn!("[rncp] failed to restore inbound policy: {e}");
            } else {
                // As with Nomad hosting, persisted native configuration is
                // trusted for restart. This intentionally permits local profile
                // tampering to change the remembered directory; interactive
                // renderer changes still require native picker authorization.
                let save_dir = save_dir
                    .map(PathBuf::from)
                    .unwrap_or_else(|| storage_dir.join("rncp_inbox"));
                let result = bridge
                    .rncp_start_listener(
                        save_dir.clone(),
                        save_dir,
                        allow_fetch,
                        fetch_jail.map(PathBuf::from),
                        overwrite,
                        None,
                    )
                    .await;
                if result.get("ok").and_then(serde_json::Value::as_bool) != Some(true) {
                    tracing::warn!("[rncp] failed to restore inbound listener: {result}");
                }
            }
        }

        // Re-apply the persisted routing preference and per-destination pins to
        // the fresh transport. Failure point: control query timeout — log and
        // continue on the transport default (`lowest`); the user can re-apply
        // from Settings, and the stored values survive for the next start.
        let (path_preference, peer_pins) = {
            let state = inner.read().await;
            (state.path_medium_preference, state.peer_medium_pins.clone())
        };
        if path_preference != PathMediumPreferenceSetting::default()
            && let Err(e) = bridge.apply_path_medium_preference(path_preference).await
        {
            tracing::warn!(
                "[path-medium] failed to restore preference {}: {e}",
                path_preference.as_str()
            );
        }
        if !peer_pins.is_empty() {
            for (hash, pin) in peer_pins.iter() {
                if let Err(e) = bridge.apply_peer_medium_pin(hash, Some(pin)).await {
                    tracing::warn!("[path-medium] failed to restore pin for {hash}: {e}");
                }
            }
        }

        Ok(bridge)
    }

    pub async fn nomad_serving_status(&self) -> NomadServingStatus {
        let state = PersistedState::load(&self.config_dir, &self.storage_dir);
        let name = state
            .nomad_serving_display_name
            .as_deref()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or("Nomad node");
        self.nomad_server
            .status(state.nomad_serving_enabled, name)
            .await
    }

    pub async fn start_nomad_serving(
        &self,
        display_name: String,
    ) -> Result<NomadServingStatus, String> {
        let status = self
            .nomad_server
            .start(
                self.handle.transport_tx.clone(),
                self.identity.clone(),
                display_name,
            )
            .await?;
        self.record_nomad_serving_started(&status).await;
        Ok(status)
    }

    async fn record_nomad_serving_started(&self, status: &NomadServingStatus) {
        // Register ourselves in the Nomad node list so page fetch has identity_hash
        // and the UI can open self-preview without waiting for announce echo.
        if let (Some(dest), Some(id_hash)) = (&status.destination_hash, &status.identity_hash) {
            let mut state = self.persisted.write().await;
            state.upsert_nomad_node(
                dest,
                Some(id_hash.clone()),
                Some(status.display_name.clone()),
                Some(0),
            );
            if let Err(e) = state.save(&self.config_dir, &self.storage_dir) {
                tracing::warn!("nomad local host persist failed: {e}");
            }
        }
        let msg = serde_json::json!({
            "type": "nomad.serving_start",
            "payload": {
                "destination_hash": status.destination_hash,
                "display_name": status.display_name,
            }
        });
        let _ = self.event_tx.send(msg.to_string());
    }

    pub async fn stop_nomad_serving(&self) -> Result<(), String> {
        self.nomad_server.stop().await?;
        self.emit_nomad_serving_stopped();
        Ok(())
    }

    fn emit_nomad_serving_stopped(&self) {
        let msg = serde_json::json!({
            "type": "nomad.serving_stop",
            "payload": {}
        });
        let _ = self.event_tx.send(msg.to_string());
    }

    pub async fn reconfigure_nomad_content_source(
        &self,
        path: PathBuf,
        capability: Option<ConsumedPathCapability>,
        display_name: String,
    ) -> Result<Option<NomadServingStatus>, String> {
        let (was_running, status) = self
            .nomad_server
            .reconfigure_content_source(
                path,
                capability,
                self.handle.transport_tx.clone(),
                self.identity.clone(),
                display_name,
            )
            .await?;
        if was_running {
            self.emit_nomad_serving_stopped();
        }
        if let Some(status) = status.as_ref() {
            self.record_nomad_serving_started(status).await;
        }
        Ok(status)
    }

    pub fn nomad_server(&self) -> Arc<NomadServerHandle> {
        self.nomad_server.clone()
    }

    pub fn rrc_hub_handle(&self) -> Arc<RrcHubHandle> {
        self.rrc_hub.clone()
    }

    /// Emit an LXMF delivery announce now (Network → Announce now / POST /api/v1/announces).
    pub async fn announce_lxmf_now(&self) -> Result<(), String> {
        let display_name = {
            let state = PersistedState::load(&self.config_dir, &self.storage_dir);
            state
                .identity
                .display_name
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty() && n != "Self")
        };
        let dest = parse_hash16(&self.lxmf_hash_hex)?;
        send_lxmf_delivery_announce(
            &self.handle.transport_tx,
            &self.identity,
            dest,
            display_name.as_deref(),
        )
        .await?;
        if let Ok(mut slot) = self.last_lxmf_announce_at.lock() {
            *slot = Some(Instant::now());
        }
        // Best-effort: LXMF announce must not fail closed if telephony is unavailable.
        if let Err(e) = self.voice_announce_now().await {
            tracing::debug!(target: "voice", "telephony announce after LXMF announce: {e}");
        }
        Ok(())
    }

    /// Emit an lxst.telephony destination announce on the live transport.
    pub async fn voice_announce_now(&self) -> Result<(), String> {
        let resp = self.voice_session.announce_now().await;
        if resp.get("ok") == Some(&serde_json::Value::Bool(true)) {
            Ok(())
        } else {
            Err(resp
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("voice announce failed")
                .to_string())
        }
    }

    /// Signed `lxst.telephony` announce bytes for this identity (inter-stack handoff / tests).
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn voice_telephony_announce_wire_bytes(&self) -> Result<Vec<u8>, String> {
        self.voice_session.telephony_announce_wire_bytes()
    }

    /// Learn a wire Reticulum packet as inbound on a temporary owned interface.
    ///
    /// Ratspeak 1.5+ refuses bare `TransportMessage::Inbound` ("unowned interface
    /// event"). Register a producer, admit via `InterfaceEvent`, and keep the
    /// interface up with a TX forwarder onto a live peer interface — otherwise
    /// deregister drops paths learned from the announce and calls cannot egress.
    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn ingest_inbound_wire_packet(&self, raw: &[u8]) -> Result<(), String> {
        use std::sync::atomic::Ordering;

        use bytes::Bytes;
        use rns_transport::InterfaceTransportSender;
        use rns_transport::constants::{InterfaceDirection, InterfaceMode};
        use rns_transport::messages::{
            InboundPacket, InterfaceEntry, OutboundRequest, TransportMessage,
        };
        use rns_wire::header::PacketHeader;

        let forward_ids = self.online_interface_ids_for_ingest().await?;
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Bytes>(32);
        let entry = InterfaceEntry::new(
            "voice-ingest".into(),
            InterfaceMode::Full,
            InterfaceDirection::bidirectional(),
            1_000_000,
            500,
            tx,
        );
        let owner = entry.owner.clone();
        let interface_id = self.handle.id_gen.fetch_add(1, Ordering::Relaxed);
        let producer =
            InterfaceTransportSender::bind(interface_id, owner, self.handle.transport_tx.clone());
        // Queue RegisterInterface before any owned event so FIFO installs the
        // entry; producer.ready() waits for the actor's mark_registered.
        self.handle
            .transport_tx
            .send(TransportMessage::RegisterInterface {
                id: interface_id,
                entry,
            })
            .await
            .map_err(|e| format!("transport closed: {e}"))?;
        if !producer.ready().await {
            return Err("voice-ingest interface registration failed".into());
        }

        // Keep the ingest iface registered: path stays valid, and egress that
        // targets it is relayed onto a real TCP (or other) interface.
        let transport_tx = self.handle.transport_tx.clone();
        let relay_targets = forward_ids;
        tokio::spawn(async move {
            while let Some(frame) = rx.recv().await {
                let Ok((header, _)) = PacketHeader::unpack(&frame) else {
                    continue;
                };
                let request = OutboundRequest {
                    raw: frame,
                    destination_hash: header.destination_hash,
                };
                for &target in &relay_targets {
                    let _ = transport_tx
                        .send(TransportMessage::OutboundAttached {
                            request: OutboundRequest {
                                raw: request.raw.clone(),
                                destination_hash: request.destination_hash,
                            },
                            interface_id: target,
                        })
                        .await;
                }
            }
        });

        producer
            .send(TransportMessage::Inbound(InboundPacket {
                raw: Bytes::copy_from_slice(raw),
                interface_id,
                rssi: None,
                snr: None,
                q: None,
            }))
            .await
            .map_err(|_| "owned inbound send failed".to_string())?;
        // Allow the transport actor to cache the announce before RecallDestination.
        tokio::task::yield_now().await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        Ok(())
    }

    async fn online_interface_ids_for_ingest(
        &self,
    ) -> Result<Vec<rns_transport::messages::InterfaceId>, String> {
        let resp = self
            .query_control_timed(TransportQuery::GetInterfaceStats)
            .await;
        let Some(TransportQueryResponse::InterfaceStats(stats)) = resp else {
            return Err("interface stats unavailable".into());
        };
        let mut ids: Vec<_> = stats.iter().filter(|s| s.online).map(|s| s.id).collect();
        if ids.is_empty() {
            ids = stats.iter().map(|s| s.id).collect();
        }
        if ids.is_empty() {
            return Err("no interfaces for inbound ingest relay".into());
        }
        Ok(ids)
    }

    /// Poll until `lxst.telephony` for `remote_identity_hex` is in the transport recall cache.
    pub async fn voice_peer_discoverable(
        &self,
        remote_identity_hex: &str,
        timeout: Duration,
    ) -> Result<(), String> {
        use lxst_telephony::telephony_destination_hash;

        let identity_hash = parse_hash16(remote_identity_hex)?;
        let telephony_dest = telephony_destination_hash(&identity_hash);
        let telephony_hex = hex::encode(telephony_dest);
        // Prefer a normal path request — DropPath (force) races other dual-TCP fixtures.
        if let Err(e) = self.request_path(&telephony_hex).await {
            tracing::debug!(target: "voice", dest = %telephony_hex, "telephony path request: {e}");
        }
        discover_destination(&self.handle.transport_tx, telephony_dest, timeout)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Always send an LXMF delivery announce so remote PNs have a reverse path for LRPROOF.
    /// Returns true when the announce was sent successfully (caller may settle before Linking).
    async fn ensure_lxmf_announce_for_propagation_sync(&self, dest_hex: &str) -> bool {
        match self.announce_lxmf_now().await {
            Ok(()) => {
                tracing::info!(
                    target: "propagation-sync",
                    dest = %dest_hex,
                    "LXMF delivery announce sent before propagation sync"
                );
                true
            }
            Err(e) => {
                tracing::warn!(
                    target: "propagation-sync",
                    dest = %dest_hex,
                    error = %e,
                    "LXMF announce before propagation sync failed"
                );
                false
            }
        }
    }

    /// Rehydrate persisted PN public keys into known_identities (survives announce-flood eviction).
    pub fn rehydrate_propagation_identities_from_persisted(&self) {
        let state = PersistedState::load(&self.config_dir, &self.storage_dir);
        let Ok(mut driver) = self.outbound.lock() else {
            return;
        };
        for row in &state.propagation {
            let Some(dest) = row.destination_hash.as_deref() else {
                continue;
            };
            let Some(pk_hex) = row.public_key.as_deref() else {
                continue;
            };
            let Ok(bytes) = hex::decode(pk_hex) else {
                continue;
            };
            if bytes.len() != 64 {
                continue;
            }
            let mut key = [0u8; 64];
            key.copy_from_slice(&bytes);
            driver.register_identity_key(dest, key);
            tracing::debug!(
                target: "propagation-sync",
                dest = %dest.to_lowercase(),
                "rehydrated persisted PN public key"
            );
        }
    }

    /// Register (and optionally pin) a PN pubkey from outbound / recent announces / discovery.
    pub fn register_propagation_node_identity(
        &self,
        destination_hash: &str,
        public_key_hex: Option<&str>,
        identity_hash: Option<&str>,
        pin: bool,
    ) -> Option<[u8; 64]> {
        let dest = destination_hash.to_lowercase();
        let mut key = public_key_hex.and_then(|hex_str| {
            let bytes = hex::decode(hex_str).ok()?;
            if bytes.len() != 64 {
                return None;
            }
            let mut arr = [0u8; 64];
            arr.copy_from_slice(&bytes);
            Some(arr)
        });
        if key.is_none() {
            key = self
                .outbound
                .lock()
                .ok()
                .and_then(|d| d.public_key_for(&dest));
        }
        if key.is_none() {
            key = self.discovered_propagation.lock().ok().and_then(|cache| {
                let hex_str = cache.get(&dest)?.public_key.as_deref()?;
                let bytes = hex::decode(hex_str).ok()?;
                if bytes.len() != 64 {
                    return None;
                }
                let mut arr = [0u8; 64];
                arr.copy_from_slice(&bytes);
                Some(arr)
            });
        }
        let Some(pub_key) = key else {
            let _ = identity_hash;
            return None;
        };
        if let Ok(mut driver) = self.outbound.lock() {
            if pin {
                driver.pin_identity_for_propagation(&dest, pub_key);
            } else {
                driver.register_identity_key(&dest, pub_key);
            }
        }
        Some(pub_key)
    }

    /// `hash_hex` is the announced Nomad node destination hash (used for the
    /// path-table hops lookup); `identity_hash_hex` is the node's identity
    /// hash recovered from its announce (`AnnounceHandlerEvent::identity_hash`),
    /// required by `LinkSession` to rebuild the `nomadnetwork.node`
    /// destination on our side.
    /// Returns page/file bytes plus the egress atom and overall timeout used for the Link.
    /// Remote errors after egress is known include that atom so the UI countdown can update.
    #[allow(clippy::too_many_arguments, clippy::result_large_err)] // path ensure + Nomad Link Err diagnostics
    async fn query_nomad_node(
        &self,
        hash_hex: &str,
        identity_hash_hex: &str,
        path: &str,
        payload: Vec<u8>,
        interfaces: &[InterfaceRow],
        force_path_refresh: bool,
        progress_request_id: Option<&str>,
        schedule: NomadLinkSchedule,
        identify: bool,
    ) -> Result<(Vec<u8>, NomadRemoteQueryOk), NomadRemoteQueryError> {
        let query_started = tokio::time::Instant::now();
        let remote_hash = parse_hash16(identity_hash_hex).map_err(|e| NomadRemoteQueryError {
            code: e,
            egress: None,
            path_hops: None,
            link_hops: None,
            timeout_secs: None,
            force_path_ok: None,
            path_ensure_kind: None,
            raw_error: None,
            elapsed_ms: None,
            tried_interfaces: None,
            failover_rounds: None,
            last_iface: None,
        })?;
        // Prefer path-peer cache (maintenance refreshes every ~2s). Avoid a synchronous
        // GetPathTable here — that control query alone can stall TCP page loads for seconds.
        let key = hash_hex.to_lowercase();
        let read_path_cache = || -> (Option<u8>, Option<String>) {
            let mut hops = None;
            let mut iface = None;
            if let Ok(cache) = self.path_peer_cache.lock()
                && let Some(peer) = cache.iter().find(|p| p.destination_hash == key)
            {
                hops = peer.hops;
                iface = peer.interface.clone().filter(|n| !n.is_empty());
            }
            if iface.is_none() {
                iface = self.path_interface_for_hash(&key);
            }
            (hops, iface)
        };
        let (mut cached_hops, mut path_iface) = read_path_cache();
        // Release-like: do not DropPath on every first TCP load (causes storms and
        // did not predict LRPROOF). Force refresh only on retry; on first attempt
        // only RequestPath when the path table has no row yet.
        let mut force_path_ok: Option<bool>;
        let mut path_ensure_kind: Option<&'static str>;
        if force_path_refresh {
            let report = self
                .ensure_path_for_direct_with_opts(
                    hash_hex,
                    true,
                    NOMAD_FORCE_PATH_REFRESH_WAIT,
                    true,
                )
                .await;
            let kind = report.kind.as_str();
            // Honest signal: true only for rediscovered-after-absence.
            let path_ok = matches!(report.kind, PathEnsureKind::Rediscovered);
            force_path_ok = Some(path_ok);
            path_ensure_kind = Some(kind);
            tracing::debug!(
                target: "nomad",
                dest = %hash_hex,
                kind,
                ok = report.ok,
                force_path_ok = path_ok,
                had_cached = report.had_cached,
                saw_path_absent = report.saw_path_absent,
                "Nomad path ensure (retry)"
            );
            let refreshed = read_path_cache();
            cached_hops = refreshed.0;
            path_iface = refreshed.1;
        } else {
            let had_cached = self
                .outbound
                .lock()
                .map(|d| d.has_path_to(hash_hex))
                .unwrap_or(false);
            if had_cached {
                force_path_ok = Some(false);
                path_ensure_kind = Some(PathEnsureKind::CachedHit.as_str());
            } else {
                let report = self
                    .ensure_path_for_direct_with_opts(
                        hash_hex,
                        false,
                        NOMAD_TCP_PATH_PROBE_WAIT,
                        false,
                    )
                    .await;
                let kind = report.kind.as_str();
                let path_ok = matches!(report.kind, PathEnsureKind::Rediscovered);
                force_path_ok = Some(path_ok);
                path_ensure_kind = Some(kind);
                tracing::debug!(
                    target: "nomad",
                    dest = %hash_hex,
                    kind,
                    ok = report.ok,
                    "Nomad path ensure (first, missing)"
                );
                let refreshed = read_path_cache();
                cached_hops = refreshed.0;
                path_iface = refreshed.1;
                if !report.ok {
                    let hops = cached_hops.unwrap_or(8);
                    let (timeout_secs, egress) = nomad_timeouts::resolve_nomad_page_timeout_secs(
                        interfaces,
                        hops,
                        path_iface.as_deref(),
                        self.primary_local_serial_id().as_deref(),
                    );
                    return Err(NomadRemoteQueryError {
                        code: "path_timeout".into(),
                        egress: Some(egress),
                        path_hops: Some(hops),
                        link_hops: None,
                        timeout_secs: Some(timeout_secs),
                        force_path_ok,
                        path_ensure_kind,
                        raw_error: Some(format!("path ensure kind={kind} (no cached path)")),
                        elapsed_ms: Some(elapsed_ms_since(query_started)),
                        tried_interfaces: None,
                        failover_rounds: None,
                        last_iface: None,
                    });
                }
            }
        }
        let mut hops = match cached_hops {
            Some(h) => h,
            None => self.hops_to_destination(hash_hex).await.unwrap_or(8),
        };
        let (mut timeout_secs, mut egress) = nomad_timeouts::resolve_nomad_page_timeout_secs(
            interfaces,
            hops,
            path_iface.as_deref(),
            self.primary_local_serial_id().as_deref(),
        );
        if !nomad_timeouts::nomad_remote_network_ready(interfaces, path_iface.as_deref()) {
            return Err(NomadRemoteQueryError {
                code: "network_not_ready".into(),
                egress: Some(egress),
                path_hops: Some(hops),
                link_hops: None,
                timeout_secs: Some(timeout_secs),
                force_path_ok,
                path_ensure_kind,
                raw_error: None,
                elapsed_ms: Some(elapsed_ms_since(query_started)),
                tried_interfaces: None,
                failover_rounds: None,
                last_iface: None,
            });
        }
        let mut link_hops = nomad_timeouts::nomad_link_initiator_hops(egress, hops);
        let mut proof_budget_secs = nomad_timeouts::nomad_link_proof_budget_secs(timeout_secs);
        // Announce destination (URL/path-table) vs LinkClient dest from identity+aspect.
        let link_dest_hex = hex::encode(Destination::hash_from_name_and_identity(
            NOMAD_NODE_ASPECT,
            Some(&remote_hash),
        ));
        let announce_dest_matches_link_dest = link_dest_hex.eq_ignore_ascii_case(&key);
        tracing::debug!(
            target: "nomad",
            dest = %hash_hex,
            identity = %identity_hash_hex,
            link_dest = %link_dest_hex,
            announce_dest_matches_link_dest,
            path = %path,
            path_hops = hops,
            link_hops,
            proof_budget_secs,
            timeout_secs,
            egress,
            path_iface = ?path_iface,
            force_path_refresh,
            force_path_ok = ?force_path_ok,
            path_ensure_kind = ?path_ensure_kind,
            "Nomad Link query start"
        );
        let path_slots_snapshot = self
            .path_slots(hash_hex)
            .await
            .map(|(slots, _)| slots)
            .unwrap_or_default();

        let mut current_iface = path_iface.clone();
        let mut current_via = active_via_hash_from_slots(&path_slots_snapshot);
        // Private LAN hubs before public when selecting failover prefer targets.
        let live_ifaces = super::auto_path_policy::order_live_ifaces_private_first(
            &live_interface_names(interfaces),
            interfaces,
        );
        // Preempt (page/file): one generation for this request + all via failovers.
        // Queue (media): snapshot only — do not bump or cancel sibling image fetches.
        // Bumping per Link attempt would cancel a newer request when the older one retries.
        let link_gen = if nomad_link_schedule_bumps_generation(schedule) {
            self.nomad_link_generation
                .fetch_add(1, Ordering::SeqCst)
                .wrapping_add(1)
        } else {
            self.nomad_link_generation.load(Ordering::SeqCst)
        };
        // Queue: hold request mutex across Link attempts + suppress_via_and_rediscover
        // so a sibling /media fetch cannot start in the failover gap. Preempt skips
        // this lock (last-wins via generation/cancel). Attempt lock stays separate.
        // Wait budget covers full lifecycle (attempts + rediscovery), not one Link.
        let _media_queue_guard = if nomad_link_schedule_holds_request_queue(schedule) {
            let rediscover_secs = path_failover::VIA_FAILOVER_PROBE_WAIT
                .saturating_add(path_failover::VIA_FAILOVER_EXTRA_PROBE_WAIT)
                .as_secs();
            let wait = nomad_media_queue_lock_wait(
                timeout_secs,
                NOMAD_LINK_LOCK_WAIT,
                path_failover::MAX_VIA_FAILOVERS,
                rediscover_secs,
            );
            match tokio::time::timeout(wait, self.nomad_media_queue_lock.lock()).await {
                Ok(g) => Some(g),
                Err(_) => {
                    return Err(NomadRemoteQueryError {
                        code: "nomad_busy".into(),
                        egress: Some(egress),
                        path_hops: Some(hops),
                        link_hops: Some(link_hops),
                        timeout_secs: Some(timeout_secs),
                        force_path_ok,
                        path_ensure_kind,
                        raw_error: None,
                        elapsed_ms: Some(elapsed_ms_since(query_started)),
                        tried_interfaces: None,
                        failover_rounds: None,
                        last_iface: current_iface.clone(),
                    });
                }
            }
        } else {
            None
        };
        self.emit_nomad_page_progress(
            hash_hex,
            path,
            "link_attempt",
            progress_request_id,
            serde_json::json!({
                "round": 0,
                "iface": current_iface,
                "via_prefix": via_prefix(current_via.as_deref()),
                "hops": hops,
                "timeout_secs": timeout_secs,
            }),
        );

        let mut result = self
            .nomad_link_client_query(
                remote_hash,
                path,
                payload.clone(),
                hops,
                link_hops,
                timeout_secs,
                egress,
                force_path_ok,
                path_ensure_kind,
                link_gen,
                schedule,
                identify,
            )
            .await;

        // Dead next-hops often reappear on another local iface (same via_hash).
        // Suppress the failed iface, DropAllVia that hop, promote ranked backups
        // / other live hubs, and retry — up to MAX_VIA_FAILOVERS inside one fetch.
        let mut failover_round: u8 = 0;
        let mut tried_interfaces: Vec<String> = Vec::new();
        let mut blocked_ifaces: Vec<String> = Vec::new();
        let mut blocked_vias: Vec<String> = Vec::new();
        record_path_failover_attempt(
            &mut tried_interfaces,
            &mut blocked_ifaces,
            &mut blocked_vias,
            current_iface.as_deref(),
            current_via.as_deref(),
        );
        while result
            .as_ref()
            .err()
            .is_some_and(|e| should_attempt_nomad_via_failover(&e.code, failover_round))
        {
            if self.nomad_link_generation.load(Ordering::SeqCst) != link_gen {
                break;
            }
            failover_round = failover_round.saturating_add(1);
            self.emit_nomad_page_progress(
                hash_hex,
                path,
                "link_timeout",
                progress_request_id,
                serde_json::json!({
                    "round": failover_round,
                    "iface": current_iface,
                    "via_prefix": via_prefix(current_via.as_deref()),
                    "hops": hops,
                }),
            );
            self.emit_nomad_page_progress(
                hash_hex,
                path,
                "searching_route",
                progress_request_id,
                serde_json::json!({
                    "round": failover_round,
                    "iface": current_iface,
                    "via_prefix": via_prefix(current_via.as_deref()),
                }),
            );
            let Some(PathSlotCandidate {
                hops: failover_hops,
                iface: failover_iface,
                via: failover_via,
                ..
            }) = self
                .suppress_via_and_rediscover(hash_hex, &blocked_ifaces, &blocked_vias, &live_ifaces)
                .await
            else {
                self.emit_nomad_page_progress(
                    hash_hex,
                    path,
                    "no_alternate_route",
                    progress_request_id,
                    serde_json::json!({
                        "round": failover_round,
                        "iface": current_iface,
                        "via_prefix": via_prefix(current_via.as_deref()),
                    }),
                );
                break;
            };
            if self.nomad_link_generation.load(Ordering::SeqCst) != link_gen {
                break;
            }
            record_path_failover_attempt(
                &mut tried_interfaces,
                &mut blocked_ifaces,
                &mut blocked_vias,
                failover_iface.as_deref(),
                failover_via.as_deref(),
            );
            let (failover_timeout, failover_egress) =
                nomad_timeouts::resolve_nomad_page_timeout_secs(
                    interfaces,
                    failover_hops,
                    failover_iface.as_deref(),
                    self.primary_local_serial_id().as_deref(),
                );
            let failover_link_hops =
                nomad_timeouts::nomad_link_initiator_hops(failover_egress, failover_hops);
            let failover_proof = nomad_timeouts::nomad_link_proof_budget_secs(failover_timeout);
            current_iface = failover_iface.clone();
            current_via = failover_via.clone();
            self.emit_nomad_page_progress(
                hash_hex,
                path,
                "failover",
                progress_request_id,
                serde_json::json!({
                    "round": failover_round,
                    "iface": current_iface,
                    "via_prefix": via_prefix(current_via.as_deref()),
                    "hops": failover_hops,
                    "timeout_secs": failover_timeout,
                }),
            );
            let rediscovered = PathEnsureKind::Rediscovered.as_str();
            result = self
                .nomad_link_client_query(
                    remote_hash,
                    path,
                    payload.clone(),
                    failover_hops,
                    failover_link_hops,
                    failover_timeout,
                    failover_egress,
                    Some(true),
                    Some(rediscovered),
                    link_gen,
                    schedule,
                    identify,
                )
                .await;
            hops = failover_hops;
            link_hops = failover_link_hops;
            timeout_secs = failover_timeout;
            egress = failover_egress;
            force_path_ok = Some(true);
            path_ensure_kind = Some(rediscovered);
            proof_budget_secs = failover_proof;
        }

        if let Err(ref mut err) = result {
            if !tried_interfaces.is_empty() {
                err.tried_interfaces = Some(tried_interfaces);
            }
            if failover_round > 0 {
                err.failover_rounds = Some(failover_round);
            }
            err.last_iface = current_iface.clone();
        }

        let elapsed_ms = elapsed_ms_since(query_started);
        finish_nomad_link_result(
            result,
            hash_hex,
            identity_hash_hex,
            hops,
            link_hops,
            proof_budget_secs,
            timeout_secs,
            egress,
            force_path_ok,
            path_ensure_kind,
            elapsed_ms,
        )
    }

    /// One LinkSession Nomad query under the shared Nomad link lock / cancel slot.
    ///
    /// `my_gen` is owned by the outer request (see [`Self::query_nomad_node`]) so
    /// via-failover retries do not bump generation or cancel a newer page load.
    /// [`NomadLinkSchedule::Queue`] snapshots generation without bumping so sibling
    /// `/media` fetches do not preempt each other. Request-level serialization is
    /// `nomad_media_queue_lock` in [`Self::query_nomad_node`]; this method only holds
    /// `nomad_link_lock` for one Link attempt.
    #[allow(clippy::too_many_arguments, clippy::result_large_err)] // hops / budgets / Nomad Link Err diagnostics
    async fn nomad_link_client_query(
        &self,
        remote_hash: [u8; 16],
        path: &str,
        payload: Vec<u8>,
        hops: u8,
        link_hops: u8,
        timeout_secs: u64,
        egress: &'static str,
        force_path_ok: Option<bool>,
        path_ensure_kind: Option<&'static str>,
        my_gen: u64,
        schedule: NomadLinkSchedule,
        identify: bool,
    ) -> Result<(Vec<u8>, Option<Vec<u8>>), NomadRemoteQueryError> {
        let busy = || NomadRemoteQueryError {
            code: "nomad_busy".into(),
            egress: Some(egress),
            path_hops: Some(hops),
            link_hops: Some(link_hops),
            timeout_secs: Some(timeout_secs),
            force_path_ok,
            path_ensure_kind,
            raw_error: None,
            elapsed_ms: None,
            tried_interfaces: None,
            failover_rounds: None,
            last_iface: None,
        };
        // Abort before touching the cancel slot so a superseded failover cannot
        // cancel the newer request that already owns last-request-wins.
        if self.nomad_link_generation.load(Ordering::SeqCst) != my_gen {
            return Err(busy());
        }
        let lock_wait = nomad_link_lock_wait(schedule, NOMAD_LINK_LOCK_WAIT, timeout_secs);
        let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
        let guard = if nomad_link_schedule_cancels_prior(schedule) {
            // Preempt: claim cancel (abort prior Link) then wait for the lock.
            {
                let mut slot = self.nomad_link_cancel.lock().await;
                if self.nomad_link_generation.load(Ordering::SeqCst) != my_gen {
                    return Err(busy());
                }
                if let Some(prev) = slot.take() {
                    let _ = prev.send(());
                }
                *slot = Some(cancel_tx);
            }
            let Ok(guard) = tokio::time::timeout(lock_wait, self.nomad_link_lock.lock()).await
            else {
                if self.nomad_link_generation.load(Ordering::SeqCst) == my_gen {
                    *self.nomad_link_cancel.lock().await = None;
                }
                return Err(busy());
            };
            guard
        } else {
            // Queue: wait for the lock without canceling siblings; install cancel
            // only while holding the lock so a later Preempt can still abort us.
            let Ok(guard) = tokio::time::timeout(lock_wait, self.nomad_link_lock.lock()).await
            else {
                return Err(busy());
            };
            if self.nomad_link_generation.load(Ordering::SeqCst) != my_gen {
                return Err(busy());
            }
            {
                let mut slot = self.nomad_link_cancel.lock().await;
                if self.nomad_link_generation.load(Ordering::SeqCst) != my_gen {
                    return Err(busy());
                }
                if let Some(prev) = slot.take() {
                    let _ = prev.send(());
                }
                *slot = Some(cancel_tx);
            }
            guard
        };
        if self.nomad_link_generation.load(Ordering::SeqCst) != my_gen {
            return Err(busy());
        }
        let dest_hash =
            Destination::hash_from_name_and_identity(NOMAD_NODE_ASPECT, Some(&remote_hash));
        let query_deadline = Instant::now() + Duration::from_secs(timeout_secs);
        let query_fut = self.nomad_session_query(
            dest_hash,
            path,
            payload,
            link_hops,
            query_deadline,
            identify,
        );
        let result = tokio::select! {
            biased;
            _ = cancel_rx => {
                self.close_nomad_link_session().await;
                Err(busy())
            }
            query_result = query_fut => {
                query_result.map_err(|e| {
                    let raw = format!("{e}");
                    let code = Self::nomad_remote_code_from_link_session_error(&e);
                    NomadRemoteQueryError {
                        code,
                        egress: Some(egress),
                        path_hops: Some(hops),
                        link_hops: Some(link_hops),
                        timeout_secs: Some(timeout_secs),
                        force_path_ok,
                        path_ensure_kind,
                        raw_error: Some(raw),
                        elapsed_ms: None,
                        tried_interfaces: None,
                        failover_rounds: None,
                        last_iface: None,
                    }
                })
            }
        };
        if self.nomad_link_generation.load(Ordering::SeqCst) == my_gen {
            *self.nomad_link_cancel.lock().await = None;
        }
        drop(guard);
        result
    }

    fn nomad_remote_code_from_link_session_error(e: &LinkSessionError) -> String {
        let kind = match e {
            LinkSessionError::PublicKeyUnavailable => NomadLinkSessionKind::PublicKeyUnavailable,
            LinkSessionError::ProofInvalid(_) => NomadLinkSessionKind::ProofInvalid,
            LinkSessionError::HandshakeFailed(_) => NomadLinkSessionKind::HandshakeFailed,
            LinkSessionError::SessionClosed | LinkSessionError::LinkNotActive => {
                NomadLinkSessionKind::LinkTimeout
            }
            LinkSessionError::TransportUnavailable => NomadLinkSessionKind::TransportUnavailable,
            LinkSessionError::PayloadTooLarge { .. } => NomadLinkSessionKind::ResponseTooLarge,
            LinkSessionError::Timeout(what) => nomad_link_session_kind_from_timeout_what(what),
            _ => NomadLinkSessionKind::Legacy,
        };
        map_nomad_link_session_kind(kind, &format!("{e}"))
    }

    async fn close_nomad_link_session(&self) {
        let handle = {
            let mut slot = self.nomad_link_session.lock().await;
            slot.take().map(|cached| cached.handle)
        };
        if let Some(handle) = handle {
            handle.close().await;
        }
    }

    /// Close the cached Nomad Link when it identified to `dest_hex`, or to any
    /// node when `dest_hex` is `None`. Used when the user stops identifying.
    pub async fn close_identified_nomad_link(&self, dest_hex: Option<&str>) {
        let handle = {
            let mut slot = self.nomad_link_session.lock().await;
            let matches = slot.as_ref().is_some_and(|cached| {
                cached.identify
                    && dest_hex.is_none_or(|hex| {
                        hex.trim().eq_ignore_ascii_case(&hex::encode(cached.dest))
                    })
            });
            if matches {
                slot.take().map(|cached| cached.handle)
            } else {
                None
            }
        };
        if let Some(handle) = handle {
            handle.close().await;
        }
    }

    fn spawn_nomad_session_pump(session: LinkSession) {
        tokio::spawn(async move {
            let mut events = session.events;
            let mut resource_offers = session.resource_offers;
            loop {
                tokio::select! {
                    ev = events.recv() => {
                        match ev {
                            Some(LinkSessionEvent::Closed { .. }) | None => break,
                            _ => {}
                        }
                    }
                    offer = resource_offers.recv() => {
                        if offer.is_none() {
                            break;
                        }
                    }
                }
            }
        });
    }

    async fn ensure_nomad_link_session(
        &self,
        dest_hash: [u8; 16],
        link_hops: u8,
        deadline: Instant,
        identify: bool,
    ) -> Result<(LinkSessionHandle, bool), LinkSessionError> {
        {
            let slot = self.nomad_link_session.lock().await;
            if let Some(cached) = slot.as_ref()
                && nomad_link_cache_should_reuse(
                    &cached.dest,
                    cached.identify,
                    &dest_hash,
                    identify,
                )
            {
                return Ok((cached.handle.clone(), true));
            }
        }
        self.close_nomad_link_session().await;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(LinkSessionError::Timeout("overall query"));
        }
        let entry = discover_destination(&self.handle.transport_tx, dest_hash, remaining).await?;
        let pubkey = entry
            .public_key
            .ok_or(LinkSessionError::PublicKeyUnavailable)?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(LinkSessionError::Timeout("overall query"));
        }
        let config = LinkSessionConfig {
            destination_hash: dest_hash,
            remote_public_key: pubkey,
            hops: link_hops,
            establishment_timeout: remaining,
            client_label: "nomad.link".into(),
            identify,
            track_phy_stats: false,
            proof_strategy: rns_identity::destination::ProofStrategy::ProveNone,
            resource_dir: None,
            // None = no inbound reassembly cap (same as leaving Default's Some(limit)
            // when rns-protocol is not a direct crate dep).
            inbound_reassembly_limit: None,
        };
        let session = LinkSession::connect(
            self.handle.transport_tx.clone(),
            self.identity.clone(),
            config,
        )
        .await?;
        let handle = session.handle.clone();
        Self::spawn_nomad_session_pump(session);
        *self.nomad_link_session.lock().await = Some(NomadCachedLink {
            dest: dest_hash,
            identify,
            handle: handle.clone(),
        });
        Ok((handle, false))
    }

    async fn nomad_session_query(
        &self,
        dest_hash: [u8; 16],
        path: &str,
        payload: Vec<u8>,
        link_hops: u8,
        deadline: Instant,
        identify: bool,
    ) -> Result<(Vec<u8>, Option<Vec<u8>>), LinkSessionError> {
        let (handle, reused) = self
            .ensure_nomad_link_session(dest_hash, link_hops, deadline, identify)
            .await?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            self.close_nomad_link_session().await;
            return Err(LinkSessionError::Timeout("overall query"));
        }
        let request_data = nomad_link_request_data_value(&payload);
        let request_options = RequestOptions {
            timeout: Some(remaining),
            ..RequestOptions::default()
        };
        let result = handle
            .request_with_options(path, request_data, request_options)
            .await;
        match result {
            Ok(resp) => {
                debug_assert!(!nomad_fresh_request_must_drop_cache(
                    NomadFreshRequestOutcome::Success
                ));
                Ok((resp.data, resp.metadata))
            }
            Err(LinkSessionError::SessionClosed) if reused => {
                self.close_nomad_link_session().await;
                let (handle, _) = self
                    .ensure_nomad_link_session(dest_hash, link_hops, deadline, identify)
                    .await?;
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    if nomad_fresh_request_must_drop_cache(NomadFreshRequestOutcome::Timeout) {
                        self.close_nomad_link_session().await;
                    }
                    return Err(LinkSessionError::Timeout("overall query"));
                }
                let request_data = nomad_link_request_data_value(&payload);
                let request_options = RequestOptions {
                    timeout: Some(remaining),
                    ..RequestOptions::default()
                };
                match handle
                    .request_with_options(path, request_data, request_options)
                    .await
                {
                    Ok(resp) => Ok((resp.data, resp.metadata)),
                    Err(e) => {
                        if nomad_fresh_request_must_drop_cache(
                            NomadFreshRequestOutcome::RequestError,
                        ) {
                            self.close_nomad_link_session().await;
                        }
                        Err(e)
                    }
                }
            }
            Err(e) => {
                self.close_nomad_link_session().await;
                Err(e)
            }
        }
    }

    /// After a link failure, suppress the dead iface, drop failed vias, promote
    /// ranked backups / other live hubs, and RequestPath until an unblocked slot
    /// appears (or the probe budget expires).
    async fn suppress_via_and_rediscover(
        &self,
        hash_hex: &str,
        blocked_ifaces: &[String],
        blocked_vias: &[String],
        live_ifaces: &[String],
    ) -> Option<PathSlotCandidate> {
        let dest = parse_hash16(hash_hex).ok()?;
        let slots_before = self
            .path_slots(hash_hex)
            .await
            .map(|(slots, _)| slots)
            .unwrap_or_default();
        let failed_via = active_via_hash_from_slots(&slots_before);
        let prefer = remaining_live_ifaces(live_ifaces, blocked_ifaces);
        let failover_ops = path_failover::build_path_failover_control_ops(
            dest,
            blocked_vias,
            failed_via.as_deref(),
            &prefer,
        );

        // Promote an already-known unblocked backup before waiting on rediscovery.
        let known_backup = select_unblocked_slot(
            &slots_before,
            blocked_ifaces,
            blocked_vias,
            failed_via.as_deref(),
            &prefer,
        );

        if self
            .query_control_timed(TransportQuery::SuppressCurrentPathInterface {
                dest: failover_ops.dest,
                duration: failover_ops.suppress_secs,
            })
            .await
            .is_none()
        {
            tracing::debug!(
                target: "nomad",
                dest = %hash_hex,
                "path failover: SuppressCurrentPathInterface timed out or failed"
            );
        }
        // Drop every known-bad next hop (not only the currently active slot —
        // after a timeout the table may flip to another iface sharing an older via).
        for via_hex in &failover_ops.vias_to_drop {
            if let Ok(next_hop) = parse_hash16(via_hex)
                && self
                    .query_control_timed(TransportQuery::DropAllVia { next_hop })
                    .await
                    .is_none()
            {
                tracing::debug!(
                    target: "nomad",
                    dest = %hash_hex,
                    via = %via_hex,
                    "path failover: DropAllVia timed out or failed"
                );
            }
        }
        if let Ok(mut driver) = self.outbound.lock() {
            driver.clear_path_to(hash_hex);
        }
        if let Ok(mut cache) = self.peer_via_cache.lock() {
            cache.remove(&hash_hex.to_lowercase());
        }

        if let Some(backup) = known_backup {
            // Brief settle so transport can activate the promoted backup slot.
            let _ = self
                .handle
                .transport_tx
                .send(TransportMessage::RequestPath {
                    destination_hash: dest,
                })
                .await;
            let settle_deadline =
                tokio::time::Instant::now() + path_failover::VIA_FAILOVER_POLL_INTERVAL * 10;
            while tokio::time::Instant::now() < settle_deadline {
                let slots = self
                    .path_slots(hash_hex)
                    .await
                    .map(|(slots, _)| slots)
                    .unwrap_or_default();
                if let Some(found) = select_unblocked_slot(
                    &slots,
                    blocked_ifaces,
                    blocked_vias,
                    failed_via.as_deref(),
                    &prefer,
                ) {
                    let _ = self.refresh_outbound_path_table().await;
                    return Some(found);
                }
                tokio::time::sleep(path_failover::VIA_FAILOVER_POLL_INTERVAL).await;
            }
            // Backup was known before suppress; return it even if the table is slow.
            let _ = self.refresh_outbound_path_table().await;
            return Some(backup);
        }

        let _ = self
            .handle
            .transport_tx
            .send(TransportMessage::RequestPath {
                destination_hash: dest,
            })
            .await;

        let mut found = self
            .poll_unblocked_path_slot(
                hash_hex,
                blocked_ifaces,
                blocked_vias,
                failed_via.as_deref(),
                &prefer,
                path_failover::VIA_FAILOVER_PROBE_WAIT,
            )
            .await;

        // When other live hubs remain, issue a second RequestPath + wait instead of
        // giving up after a single short probe (TTP-only cache vs Local Pi up).
        if found.is_none() && !prefer.is_empty() {
            tracing::debug!(
                target: "nomad",
                dest = %hash_hex,
                remaining = ?prefer,
                "Nomad path failover: extra RequestPath toward remaining live interfaces"
            );
            let _ = self
                .handle
                .transport_tx
                .send(TransportMessage::RequestPath {
                    destination_hash: dest,
                })
                .await;
            found = self
                .poll_unblocked_path_slot(
                    hash_hex,
                    blocked_ifaces,
                    blocked_vias,
                    failed_via.as_deref(),
                    &prefer,
                    path_failover::VIA_FAILOVER_EXTRA_PROBE_WAIT,
                )
                .await;
        }
        found
    }

    async fn poll_unblocked_path_slot(
        &self,
        hash_hex: &str,
        blocked_ifaces: &[String],
        blocked_vias: &[String],
        failed_via: Option<&str>,
        prefer_ifaces: &[String],
        wait: Duration,
    ) -> Option<PathSlotCandidate> {
        let deadline = tokio::time::Instant::now() + wait;
        while tokio::time::Instant::now() < deadline {
            let slots = self
                .path_slots(hash_hex)
                .await
                .map(|(slots, _)| slots)
                .unwrap_or_default();
            if let Some(found) = select_unblocked_slot(
                &slots,
                blocked_ifaces,
                blocked_vias,
                failed_via,
                prefer_ifaces,
            ) {
                // Keep LXMF outbound / peer-via caches aligned after path_slots finds a route.
                let _ = self.refresh_outbound_path_table().await;
                return Some(found);
            }
            tokio::time::sleep(path_failover::VIA_FAILOVER_POLL_INTERVAL).await;
        }
        None
    }

    pub async fn fetch_nomad_file(
        &self,
        hash_hex: &str,
        identity_hash_hex: Option<&str>,
        path: &str,
        interfaces: &[InterfaceRow],
        force_path_refresh: bool,
        identify: bool,
    ) -> serde_json::Value {
        if let Some(local) = self.nomad_server.try_read_local_route(hash_hex, path).await {
            return match local {
                Ok(bytes) => {
                    if bytes.len() > DEFAULT_MAX_FILE_BYTES {
                        return serde_json::json!({ "ok": false, "error": "response_too_large" });
                    }
                    let file_name = nomad_file_name_from_path(path);
                    let content_base64 =
                        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
                    serde_json::json!({
                        "ok": true,
                        "file_name": file_name,
                        "content_base64": content_base64,
                    })
                }
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            };
        }
        let Some(identity_hash_hex) = identity_hash_hex.filter(|s| !s.is_empty()) else {
            return serde_json::json!({ "ok": false, "error": "missing_identity_hash" });
        };
        if self.is_own_identity_hash(identity_hash_hex) {
            return serde_json::json!({ "ok": false, "error": "nomad_not_serving" });
        }
        match self
            .query_nomad_node(
                hash_hex,
                identity_hash_hex,
                path,
                Vec::new(),
                interfaces,
                force_path_refresh,
                None,
                NomadLinkSchedule::Preempt,
                identify,
            )
            .await
        {
            Ok((bytes, meta)) => {
                if bytes.len() > DEFAULT_MAX_FILE_BYTES {
                    return nomad_response_too_large_json(&meta);
                }
                let file_name =
                    nomad_file_name_from_metadata_or_path(meta.resource_metadata.as_deref(), path);
                let content_base64 =
                    base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
                let mut out = serde_json::json!({
                    "ok": true,
                    "file_name": file_name,
                    "content_base64": content_base64,
                });
                merge_nomad_remote_ok_fields(&mut out, &meta);
                out
            }
            Err(e) => nomad_remote_error_json(&e),
        }
    }

    /// Fetch NomadNet 1.4.1 in-page WebP via Link query path `/media` with
    /// `{path, key: nil}` payload (not the `/file/...` route).
    /// Uses [`NomadLinkSchedule::Queue`] so multiple images on one page serialize
    /// under `nomad_media_queue_lock` across Link + via-failover (not last-wins
    /// cancel / `nomad_busy` between siblings).
    /// See `fetch_nomad_file` for `hash_hex` / `identity_hash_hex` semantics.
    pub async fn fetch_nomad_media(
        &self,
        hash_hex: &str,
        identity_hash_hex: Option<&str>,
        media_path: &str,
        interfaces: &[InterfaceRow],
        force_path_refresh: bool,
        identify: bool,
    ) -> serde_json::Value {
        if let Some(local) = self
            .nomad_server
            .try_read_local_media(hash_hex, media_path)
            .await
        {
            return match local {
                Ok(bytes) => {
                    if bytes.len() > DEFAULT_MAX_FILE_BYTES {
                        return serde_json::json!({ "ok": false, "error": "response_too_large" });
                    }
                    let file_name = nomad_file_name_from_path(media_path);
                    let content_base64 =
                        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
                    serde_json::json!({
                        "ok": true,
                        "file_name": file_name,
                        "content_base64": content_base64,
                    })
                }
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            };
        }
        let Some(identity_hash_hex) = identity_hash_hex.filter(|s| !s.is_empty()) else {
            return serde_json::json!({ "ok": false, "error": "missing_identity_hash" });
        };
        if self.is_own_identity_hash(identity_hash_hex) {
            return serde_json::json!({ "ok": false, "error": "nomad_not_serving" });
        }
        let payload = nomad_media_request_payload(media_path);
        match self
            .query_nomad_node(
                hash_hex,
                identity_hash_hex,
                "/media",
                payload,
                interfaces,
                force_path_refresh,
                None,
                NomadLinkSchedule::Queue,
                identify,
            )
            .await
        {
            Ok((bytes, meta)) => {
                if bytes.len() > DEFAULT_MAX_FILE_BYTES {
                    return nomad_response_too_large_json(&meta);
                }
                let file_name = nomad_file_name_from_metadata_or_path(
                    meta.resource_metadata.as_deref(),
                    media_path,
                );
                let content_base64 =
                    base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
                let mut out = serde_json::json!({
                    "ok": true,
                    "file_name": file_name,
                    "content_base64": content_base64,
                });
                merge_nomad_remote_ok_fields(&mut out, &meta);
                out
            }
            Err(e) => nomad_remote_error_json(&e),
        }
    }

    /// See `fetch_nomad_file` for `hash_hex` / `identity_hash_hex` semantics.
    #[allow(clippy::too_many_arguments)] // page fetch + progress correlation id
    pub async fn fetch_nomad_page(
        &self,
        hash_hex: &str,
        identity_hash_hex: Option<&str>,
        path: &str,
        data_b64: Option<&str>,
        interfaces: &[InterfaceRow],
        force_path_refresh: bool,
        progress_request_id: Option<&str>,
        identify: bool,
    ) -> serde_json::Value {
        // Self-preview: read hosted content without a Link query to ourselves.
        if let Some(local) = self.nomad_server.try_read_local_route(hash_hex, path).await {
            return match local {
                Ok(bytes) => {
                    if bytes.len() > DEFAULT_MAX_PAGE_BYTES {
                        return serde_json::json!({ "ok": false, "error": "response_too_large" });
                    }
                    let content = String::from_utf8_lossy(&bytes).into_owned();
                    let content_type = if path.split('`').next().is_some_and(|p| p.ends_with(".mu"))
                    {
                        "micron"
                    } else {
                        "text"
                    };
                    serde_json::json!({
                        "ok": true,
                        "content": content,
                        "content_type": content_type,
                        "egress": "local",
                        "timeout_secs": 0,
                    })
                }
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            };
        }
        let Some(identity_hash_hex) = identity_hash_hex.filter(|s| !s.is_empty()) else {
            return serde_json::json!({ "ok": false, "error": "missing_identity_hash" });
        };
        // Own Nomad announce can echo back via the mesh (multi-hop). Never open a
        // Link to ourselves — require My Pages hosting for local preview.
        if self.is_own_identity_hash(identity_hash_hex) {
            return serde_json::json!({ "ok": false, "error": "nomad_not_serving" });
        }
        let payload = nomad_page_request_payload(data_b64);
        match self
            .query_nomad_node(
                hash_hex,
                identity_hash_hex,
                path,
                payload,
                interfaces,
                force_path_refresh,
                progress_request_id,
                NomadLinkSchedule::Preempt,
                identify,
            )
            .await
        {
            Ok((bytes, meta)) => {
                if bytes.len() > DEFAULT_MAX_PAGE_BYTES {
                    return nomad_response_too_large_json(&meta);
                }
                let content = String::from_utf8_lossy(&bytes).into_owned();
                let content_type = if path.split('`').next().is_some_and(|p| p.ends_with(".mu")) {
                    "micron"
                } else {
                    "text"
                };
                let mut out = serde_json::json!({
                    "ok": true,
                    "content": content,
                    "content_type": content_type,
                });
                merge_nomad_remote_ok_fields(&mut out, &meta);
                out
            }
            Err(e) => nomad_remote_error_json(&e),
        }
    }

    fn is_own_identity_hash(&self, identity_hash_hex: &str) -> bool {
        identity_hash_hex.eq_ignore_ascii_case(&self.identity_hash_hex())
    }

    async fn query_control_timed(&self, query: TransportQuery) -> Option<TransportQueryResponse> {
        self.query_control_timed_for(query, TRANSPORT_QUERY_TIMEOUT)
            .await
    }

    async fn query_control_timed_for(
        &self,
        query: TransportQuery,
        timeout: Duration,
    ) -> Option<TransportQueryResponse> {
        if timeout.is_zero() {
            return None;
        }
        if let Ok(resp) = tokio::time::timeout(timeout, self.handle.query_control(query)).await {
            resp
        } else {
            tracing::debug!("transport control query timed out after {:?}", timeout);
            None
        }
    }

    async fn hops_to_destination(&self, hash_hex: &str) -> Option<u8> {
        let resp = self
            .query_control_timed(TransportQuery::GetPathTable)
            .await?;
        let TransportQueryResponse::PathTable(entries) = resp else {
            return None;
        };
        let key = hash_hex.to_lowercase();
        entries
            .iter()
            .filter(|e| hex::encode(e.hash).to_lowercase() == key)
            .map(|e| e.hops)
            .min()
    }

    /// Lowest-hop live path slot within RRC link limits (default 8).
    async fn best_rrc_path_route(&self, hash_hex: &str) -> Option<(u8, Option<String>)> {
        self.best_rrc_path_route_within(hash_hex, TRANSPORT_QUERY_TIMEOUT)
            .await
    }

    async fn best_rrc_path_route_within(
        &self,
        hash_hex: &str,
        query_timeout: Duration,
    ) -> Option<(u8, Option<String>)> {
        const RRC_MAX_CONNECT_HOPS: u8 = 8;

        let Ok(dest) = parse_hash16(hash_hex) else {
            return None;
        };
        let deadline = tokio::time::Instant::now() + query_timeout;
        let slots_budget = rrc_rediscovery_remaining(deadline)?;
        let slots_resp = self
            .query_control_timed_for(TransportQuery::GetPathSlots { dest }, slots_budget)
            .await;
        if let Some(TransportQueryResponse::PathSlots(entry)) = slots_resp {
            let best = entry
                .slots
                .iter()
                .filter(|s| !s.expired && s.hops <= RRC_MAX_CONNECT_HOPS)
                .min_by_key(|s| s.hops);
            if let Some(slot) = best {
                let iface = (!slot.interface.is_empty()).then(|| slot.interface.clone());
                return Some((slot.hops, iface));
            }
        }
        // Path-table hops fallback shares the same overall budget.
        let rem = rrc_rediscovery_remaining(deadline)?;
        let resp = self
            .query_control_timed_for(TransportQuery::GetPathTable, rem)
            .await?;
        let TransportQueryResponse::PathTable(entries) = resp else {
            return None;
        };
        let key = hash_hex.to_lowercase();
        entries
            .iter()
            .filter(|e| hex::encode(e.hash).to_lowercase() == key)
            .map(|e| e.hops)
            .min()
            .filter(|&h| h <= RRC_MAX_CONNECT_HOPS)
            .map(|h| (h, None))
    }

    /// Register handler for Nomad Network node announces (`nomadnetwork.node`).
    pub fn register_nomad_announce_handler(&self, inner: Arc<RwLock<PersistedState>>) {
        let transport_tx = self.handle.transport_tx.clone();
        let event_tx = self.event_tx.clone();
        let our_identity_hash = self.identity_hash_hex();
        self.background_tasks.spawn(async move {
            let (callback_tx, mut callback_rx) =
                tokio::sync::mpsc::channel::<AnnounceHandlerEvent>(64);
            if transport_tx
                .send(TransportMessage::RegisterAnnounceHandler {
                    aspect_filter: Some(NOMAD_NODE_ASPECT.to_string()),
                    receive_path_responses: false,
                    callback_tx,
                })
                .await
                .is_err()
            {
                tracing::warn!("nomad announce handler registration failed: transport closed");
                return;
            }

            while let Some(evt) = callback_rx.recv().await {
                let hash_hex = hex::encode(evt.destination_hash);
                let identity_hash_hex = evt.identity_hash.map(hex::encode);
                let display_name = parse_announce_display_name(evt.app_data.as_deref());
                // Own Nomad announces often reappear via multi-hop path-table echoes.
                let hops = if identity_hash_hex
                    .as_ref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&our_identity_hash))
                {
                    Some(0)
                } else {
                    Some(evt.hops)
                };
                let payload = {
                    let mut state = inner.write().await;
                    state.upsert_nomad_node(
                        &hash_hex,
                        identity_hash_hex.clone(),
                        display_name.clone(),
                        hops,
                    );
                    serde_json::json!({
                        "destination_hash": hash_hex,
                        "identity_hash": identity_hash_hex,
                        "display_name": display_name,
                        "hops": hops.unwrap_or(0),
                    })
                };
                let frame = serde_json::json!({ "type": "nomadnetwork.node", "payload": payload });
                let _ = event_tx.send(frame.to_string());
            }
        });
    }

    pub fn register_rrc_announce_handler(&self, inner: Arc<RwLock<PersistedState>>) {
        let transport_tx = self.handle.transport_tx.clone();
        let handle = self.handle.clone();
        let event_tx = self.event_tx.clone();
        self.background_tasks.spawn(async move {
            let (callback_tx, mut callback_rx) =
                tokio::sync::mpsc::channel::<AnnounceHandlerEvent>(64);
            if transport_tx
                .send(TransportMessage::RegisterAnnounceHandler {
                    aspect_filter: Some(RRC_HUB_ASPECT.to_string()),
                    receive_path_responses: false,
                    callback_tx,
                })
                .await
                .is_err()
            {
                tracing::warn!("rrc announce handler registration failed: transport closed");
                return;
            }

            while let Some(evt) = callback_rx.recv().await {
                let hash_hex = hex::encode(evt.destination_hash);
                let identity_hash_hex = evt.identity_hash.map(hex::encode);
                let display_name = parse_rrc_hub_announce_name(evt.app_data.as_deref());
                let (stamp_query_ok, recalled_stamp) = match handle
                    .query_control(TransportQuery::RecallStampValue {
                        dest: evt.destination_hash,
                    })
                    .await
                {
                    Some(TransportQueryResponse::FloatResult(value)) => (true, value),
                    _ => (false, None),
                };
                let announce_stamped = rrc_hub_callback_announce_stamped(
                    evt.app_data.as_deref(),
                    stamp_query_ok,
                    recalled_stamp,
                );
                let hops = Some(evt.hops);
                let payload = {
                    let mut state = inner.write().await;
                    state.upsert_rrc_hub(
                        &hash_hex,
                        identity_hash_hex.clone(),
                        display_name.clone(),
                        hops,
                        "discovered",
                    );
                    if let Some(stamped) = announce_stamped {
                        state.set_rrc_hub_announce_stamped(&hash_hex, stamped);
                    }
                    serde_json::json!({
                        "destination_hash": hash_hex,
                        "identity_hash": identity_hash_hex,
                        "display_name": display_name,
                        "hops": evt.hops,
                        "source": "discovered",
                        "announce_stamped": announce_stamped,
                    })
                };
                let frame = serde_json::json!({ "type": "rrc.hub", "payload": payload });
                let _ = event_tx.send(frame.to_string());
            }
        });
    }

    /// Register handler for LXMF propagation-node announces (`lxmf.propagation`).
    ///
    /// Upserts an in-memory discovered list (not auto-added to configured PNs).
    /// When local hosting + autopeer are on, also feeds `LxmRouter::autopeer`.
    pub fn register_propagation_announce_handler(&self) {
        const LXMF_PROPAGATION_ASPECT: &str = "lxmf.propagation";
        const MAX_DISCOVERED_PROPAGATION: usize = 200;
        let transport_tx = self.handle.transport_tx.clone();
        let event_tx = self.event_tx.clone();
        let discovered = Arc::clone(&self.discovered_propagation);
        let outbound = Arc::clone(&self.outbound);
        let router = Arc::clone(&self.router);
        let propagation = Arc::clone(&self.propagation);
        let pn_hosting_policy = Arc::clone(&self.pn_hosting_policy);
        let persisted = Arc::clone(&self.persisted);
        let peer_via_cache = Arc::clone(&self.peer_via_cache);
        let config_dir = self.config_dir.clone();
        self.background_tasks.spawn(async move {
            let (callback_tx, mut callback_rx) =
                tokio::sync::mpsc::channel::<AnnounceHandlerEvent>(64);
            if transport_tx
                .send(TransportMessage::RegisterAnnounceHandler {
                    aspect_filter: Some(LXMF_PROPAGATION_ASPECT.to_string()),
                    receive_path_responses: false,
                    callback_tx,
                })
                .await
                .is_err()
            {
                tracing::warn!(
                    "propagation announce handler registration failed: transport closed"
                );
                return;
            }

            while let Some(evt) = callback_rx.recv().await {
                let Some(app_data) = evt.app_data.as_deref() else {
                    continue;
                };
                let Some(parsed) = lxmf_core::handlers::parse_pn_announce_data(app_data) else {
                    continue;
                };
                // lxmd parity: cache PN stamp cost for outbound Propagated packing.
                {
                    let mut router = router.lock().await;
                    router.set_stamp_cost(evt.destination_hash, parsed.stamp_cost);
                    tracing::debug!(
                        target: "propagation-discovered",
                        dest = %hex::encode(evt.destination_hash),
                        stamp_cost = parsed.stamp_cost,
                        "learned propagation-node stamp cost from announce"
                    );
                }
                let hash_hex = hex::encode(evt.destination_hash);
                let identity_hash_hex = evt.identity_hash.map(hex::encode);
                let display_name = lxmf_core::handlers::pn_name_from_app_data(app_data);
                let last_seen = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                let public_key_hex = evt.public_key.map(|pub_key| {
                    if let Ok(mut driver) = outbound.lock() {
                        driver.register_identity_key(&hash_hex, pub_key);
                    }
                    hex::encode(pub_key)
                });
                // Medium of the path this PN is reachable on, so Auto ranking can
                // demote a node that is only reachable over multi-hop LoRa.
                let medium = peer_via_cache
                    .lock()
                    .ok()
                    .and_then(|cache| cache.get(&hash_hex).cloned())
                    .filter(|iface_name| !iface_name.is_empty())
                    .map(|iface_name| {
                        let config_rows =
                            config::interfaces_from_config_dir(&config_dir).unwrap_or_default();
                        medium_for_path_interface(&iface_name, &config_rows)
                    });
                let mut row = super::DiscoveredPropagationRow {
                    destination_hash: hash_hex.clone(),
                    identity_hash: identity_hash_hex.clone(),
                    public_key: public_key_hex.clone(),
                    display_name: display_name.clone(),
                    hops: Some(evt.hops),
                    last_seen: Some(last_seen),
                    node_state: parsed.node_state,
                    peering_cost: parsed.peering_cost,
                    medium,
                };
                let (payload, cascade_fields_changed) = {
                    let Ok(mut cache) = discovered.lock() else {
                        continue;
                    };
                    row.medium = announced_medium(cache.get(&hash_hex), row.medium);
                    let previous = cache.insert(hash_hex.clone(), row.clone());
                    // Only rebuild when this announce can change the Auto cascade shortlist.
                    let changed = previous.is_none_or(|prev| {
                        prev.node_state != row.node_state
                            || prev.hops != row.hops
                            // Exact wire value (not epsilon): cascade rebuilds on announce bit flips.
                            || prev.peering_cost.to_bits() != row.peering_cost.to_bits()
                            || prev.medium != row.medium
                    });
                    while cache.len() > MAX_DISCOVERED_PROPAGATION {
                        // Evict oldest last_seen.
                        let oldest = cache
                            .iter()
                            .min_by_key(|(_, r)| r.last_seen.unwrap_or(0))
                            .map(|(k, _)| k.clone());
                        if let Some(k) = oldest {
                            cache.remove(&k);
                        } else {
                            break;
                        }
                    }
                    (discovered_propagation_payload(&row), changed)
                };
                let frame =
                    serde_json::json!({ "type": "propagation.discovered", "payload": payload });
                let _ = event_tx.send(frame.to_string());

                if cascade_fields_changed {
                    rebuild_pn_cascade_candidates(
                        &persisted,
                        &discovered,
                        &outbound,
                        &pn_hosting_policy,
                    )
                    .await;
                }

                // Autopeer only while hosting a local PN (lxmd parity).
                if propagation.is_local_serving() {
                    let autopeer_on = pn_hosting_policy
                        .lock()
                        .ok()
                        .map(|p| p.autopeer)
                        .unwrap_or(true);
                    if autopeer_on && parsed.node_state {
                        let mut router = router.lock().await;
                        // AutopeerCandidate uses f64; announce wire fields are i64/u64.
                        // Precision loss is fine for timebase/limits (KB-scale / unix seconds).
                        #[allow(clippy::cast_precision_loss)]
                        let peered = router.autopeer(lxmf_core::router::AutopeerCandidate {
                            destination_hash: evt.destination_hash,
                            timebase: parsed.timebase as f64,
                            transfer_limit: Some(parsed.transfer_limit.as_f64()),
                            sync_limit: Some(parsed.sync_limit.as_f64()),
                            stamp_cost: Some(parsed.stamp_cost),
                            stamp_flexibility: Some(parsed.stamp_flex),
                            peering_cost: Some(parsed.peering_cost),
                            metadata: Some(parsed.metadata.clone()),
                            hops: Some(evt.hops),
                        });
                        if !peered {
                            tracing::debug!(
                                target: "propagation-discovered",
                                dest = %hash_hex,
                                hops = evt.hops,
                                peering_cost = parsed.peering_cost,
                                "autopeer declined candidate"
                            );
                        }
                    }
                }
            }
        });
    }

    pub fn list_discovered_propagation(&self) -> Vec<super::DiscoveredPropagationRow> {
        self.discovered_propagation
            .lock()
            .map(|cache| {
                let mut rows: Vec<_> = cache.values().cloned().collect();
                rows.sort_by(|a, b| {
                    let hops_a = a.hops.unwrap_or(u8::MAX);
                    let hops_b = b.hops.unwrap_or(u8::MAX);
                    hops_a
                        .cmp(&hops_b)
                        .then_with(|| b.last_seen.unwrap_or(0).cmp(&a.last_seen.unwrap_or(0)))
                });
                rows
            })
            .unwrap_or_default()
    }

    pub async fn rrc_connect(
        &self,
        dest_hash: [u8; 16],
        dest_hash_hex: String,
        hops: u8,
        nickname: String,
    ) -> serde_json::Value {
        if let Some(hub_pubkey) = self.rrc_hub_handle().local_hub_public_key(dest_hash).await {
            return match self
                .rrc_session
                .connect_local(dest_hash, dest_hash_hex, hub_pubkey, nickname)
                .await
            {
                Ok(()) => serde_json::json!({
                    "ok": true,
                    "hops": 0,
                    "link_hops": 1,
                    "path_iface": null,
                    "egress": "local",
                }),
                Err(error) => serde_json::json!({ "ok": false, "error": error }),
            };
        }
        let deadline = initial_connect_deadline_from(tokio::time::Instant::now());
        let preflight = async {
            let _ = self.refresh_outbound_path_table().await;
            let mut route = self.best_rrc_path_route(&dest_hash_hex).await;
            if route.is_none() {
                // Hubs often show announce hops in the peer list while live path
                // slots are empty until RequestPath completes (especially after
                // overnight idle). Discover before rejecting — the full eight-second
                // budget covers ensure + path-table refresh + second route select so
                // a stalled transport cannot delay "path not ready" beyond that.
                route = self
                    .rediscover_rrc_path_route(&dest_hash_hex, RRC_CONNECT_PATH_REDISCOVERY_BUDGET)
                    .await;
            }
            let Some((path_hops, path_iface)) = route else {
                tracing::debug!(
                    target: "rrc",
                    hub = %dest_hash_hex,
                    stored_hops = hops,
                    "rrc connect rejected — no viable network path (≤8 hops)"
                );
                return Err(rrc_path_not_ready_response());
            };
            let ifaces = self.fetch_interfaces().await.unwrap_or_default();
            Ok((path_hops, path_iface, ifaces))
        };
        let (path_hops, path_iface, ifaces) =
            match tokio::time::timeout_at(deadline, preflight).await {
                Ok(Ok(ready)) => ready,
                Ok(Err(response)) => return response,
                Err(_) => {
                    return serde_json::json!({
                        "ok": false,
                        "error": "timed out waiting for RRC connect",
                    });
                }
            };
        let egress = resolve_lxmf_sent_via(path_iface.as_deref(), &ifaces, None);
        let egress_atom = match egress.as_str() {
            "ble" => "ble",
            "rf" => "rf",
            "tcp" => "tcp",
            _ => "network",
        };
        let link_hops = nomad_timeouts::nomad_link_initiator_hops(egress_atom, path_hops);
        if path_hops != hops || link_hops != path_hops {
            tracing::debug!(
                target: "rrc",
                hub = %dest_hash_hex,
                stored_hops = hops,
                path_hops,
                link_hops,
                egress = %egress,
                path_iface = ?path_iface,
                "rrc connect using scaled link hops"
            );
        }
        match self
            .rrc_session
            .connect(
                dest_hash,
                dest_hash_hex,
                link_hops,
                nickname,
                Some(deadline),
            )
            .await
        {
            Ok(()) => serde_json::json!({
                "ok": true,
                "hops": path_hops,
                "link_hops": link_hops,
                "path_iface": path_iface,
                "egress": egress,
            }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rrc_disconnect(&self, dest_hash_hex: Option<&str>) -> serde_json::Value {
        self.rrc_session.disconnect(dest_hash_hex).await;
        serde_json::json!({ "ok": true })
    }

    pub async fn rrc_status(&self) -> serde_json::Value {
        self.rrc_session.status_snapshot().await
    }

    pub async fn rrc_join(
        &self,
        hub_dest_hash: &str,
        room: &str,
        key: Option<&str>,
    ) -> serde_json::Value {
        let key = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
        match self
            .rrc_session
            .join(hub_dest_hash, room.to_string(), key)
            .await
        {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rrc_part(&self, hub_dest_hash: &str, room: &str) -> serde_json::Value {
        match self.rrc_session.part(hub_dest_hash, room.to_string()).await {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rrc_send(
        &self,
        hub_dest_hash: &str,
        room: Option<&str>,
        body: &str,
        kind: &str,
        dst_hash: Option<&str>,
        reaction: Option<&RrcReactionRequest>,
    ) -> serde_json::Value {
        let room = room.map(|r| r.trim().to_string()).filter(|r| !r.is_empty());
        match self
            .rrc_session
            .send_chat(
                hub_dest_hash,
                room,
                body.to_string(),
                kind,
                dst_hash,
                reaction,
            )
            .await
        {
            Ok(id) => serde_json::json!({ "ok": true, "id": id }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rrc_set_nick(
        &self,
        hub_dest_hash: Option<&str>,
        nickname: &str,
    ) -> serde_json::Value {
        match self
            .rrc_session
            .set_nickname(hub_dest_hash, nickname.to_string())
            .await
        {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rrc_rooms(&self, hub_dest_hash: Option<&str>) -> serde_json::Value {
        self.rrc_session.rooms_snapshot(hub_dest_hash).await
    }

    pub async fn rnsh_connect(&self, destination_hash_hex: &str) -> serde_json::Value {
        match self.rnsh_session.connect(destination_hash_hex).await {
            Ok(mut payload) => {
                if let Some(map) = payload.as_object_mut() {
                    map.insert("ok".into(), serde_json::Value::Bool(true));
                }
                payload
            }
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rnsh_input(&self, session_id: &str, data: Vec<u8>) -> serde_json::Value {
        match self.rnsh_session.input(session_id, data).await {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rnsh_resize(
        &self,
        session_id: &str,
        rows: Option<u32>,
        cols: Option<u32>,
    ) -> serde_json::Value {
        match self.rnsh_session.resize(session_id, rows, cols).await {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rnsh_disconnect(&self, session_id: &str) -> serde_json::Value {
        match self.rnsh_session.disconnect(session_id).await {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rnsh_status(&self) -> serde_json::Value {
        self.rnsh_session.status_snapshot().await
    }

    pub async fn voice_status(&self) -> serde_json::Value {
        self.voice_session.status().await
    }

    pub fn subscribe_voice_audio(&self) -> broadcast::Receiver<String> {
        self.voice_session.subscribe_voice_audio()
    }

    pub async fn voice_call(&self, identity_hash: &str) -> serde_json::Value {
        self.voice_session.call(identity_hash).await
    }

    pub async fn voice_answer(&self) -> serde_json::Value {
        self.voice_session.answer().await
    }

    pub async fn voice_reject(&self) -> serde_json::Value {
        self.voice_session.reject().await
    }

    pub async fn voice_hangup(&self) -> serde_json::Value {
        self.voice_session.hangup().await
    }

    pub async fn voice_mute(&self, muted: bool) -> serde_json::Value {
        self.voice_session.set_mute(muted).await
    }

    pub async fn voice_audio(
        &self,
        profile: Option<u32>,
        channels: u8,
        samples_b64: &str,
    ) -> serde_json::Value {
        self.voice_session
            .send_audio(profile, channels, samples_b64)
            .await
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // sync GamesSessionManager call awaited by StackHandle API
    pub async fn games_status(&self) -> serde_json::Value {
        self.games_session.status()
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // sync GamesSessionManager call awaited by StackHandle API
    pub async fn games_apps(&self) -> serde_json::Value {
        self.games_session.list_apps()
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // sync GamesSessionManager call awaited by StackHandle API
    pub async fn games_sessions(&self, peer: Option<&str>) -> serde_json::Value {
        self.games_session.list_sessions(peer)
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // sync GamesSessionManager call awaited by StackHandle API
    pub async fn games_session_detail(&self, session_id: &str) -> serde_json::Value {
        self.games_session.session_detail(session_id)
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // sync GamesSessionManager call awaited by StackHandle API
    pub async fn games_mark_read(&self, session_id: &str) -> Result<(), String> {
        self.games_session.mark_read(session_id)
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // sync GamesSessionManager call awaited by StackHandle API
    pub async fn games_delete_session(&self, session_id: &str) -> Result<(), String> {
        self.games_session.delete_session(session_id)
    }

    pub async fn rncp_send(
        &self,
        destination_hash_hex: &str,
        data: Vec<u8>,
        display_path: String,
        capability: ConsumedPathCapability,
    ) -> serde_json::Value {
        match self
            .rncp_transfer
            .send(destination_hash_hex, data, display_path, Some(capability))
            .await
        {
            Ok(transfer_id) => serde_json::json!({ "ok": true, "transfer_id": transfer_id }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rncp_fetch(
        &self,
        destination_hash_hex: &str,
        remote_path: &str,
        save_dir: PathBuf,
        display_dir: PathBuf,
        capability: Option<ConsumedPathCapability>,
    ) -> serde_json::Value {
        match self
            .rncp_transfer
            .fetch(
                destination_hash_hex,
                remote_path,
                save_dir,
                display_dir,
                capability,
            )
            .await
        {
            Ok(transfer_id) => serde_json::json!({ "ok": true, "transfer_id": transfer_id }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rncp_cancel(&self, transfer_id: &str) -> serde_json::Value {
        match self.rncp_transfer.cancel(transfer_id).await {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rncp_accept(&self, transfer_id: &str) -> serde_json::Value {
        match self.rncp_transfer.accept(transfer_id).await {
            Ok(mut payload) => {
                if let Some(map) = payload.as_object_mut() {
                    map.insert("ok".into(), serde_json::Value::Bool(true));
                }
                payload
            }
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rncp_reject(&self, transfer_id: &str) -> serde_json::Value {
        match self.rncp_transfer.reject(transfer_id).await {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rncp_status(&self) -> serde_json::Value {
        self.rncp_transfer.status().await
    }

    pub async fn rncp_configure_policy(
        &self,
        mode: &str,
        allowed: Vec<String>,
        blocked: Vec<String>,
    ) -> Result<(), String> {
        self.rncp_transfer
            .configure_policy(mode, allowed, blocked)
            .await
    }

    pub async fn rncp_start_listener(
        &self,
        save_dir: PathBuf,
        display_save_dir: PathBuf,
        allow_fetch: bool,
        fetch_jail: Option<PathBuf>,
        overwrite: bool,
        capability: Option<ConsumedPathCapability>,
    ) -> serde_json::Value {
        match self
            .rncp_transfer
            .start_listener(
                save_dir,
                display_save_dir,
                allow_fetch,
                fetch_jail,
                overwrite,
                capability,
            )
            .await
        {
            Ok(mut payload) => {
                if let Some(map) = payload.as_object_mut() {
                    map.insert("ok".into(), serde_json::Value::Bool(true));
                }
                payload
            }
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub async fn rncp_stop_listener(&self) {
        self.rncp_transfer.stop_listener().await;
    }

    pub async fn rncp_listener_status(&self) -> serde_json::Value {
        self.rncp_transfer.listener_status().await
    }

    pub async fn rncp_receive_destination_hash(&self) -> Option<String> {
        self.rncp_transfer.receive_destination_hash().await
    }

    pub async fn rncp_announce_now(&self) -> serde_json::Value {
        match self.rncp_transfer.announce_now().await {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => serde_json::json!({ "ok": false, "error": e }),
        }
    }

    pub fn identity_hash_hex(&self) -> String {
        hex::encode(self.identity.hash)
    }

    /// Runtime handle + identity for embedded rngit client/host work.
    pub fn rngit_runtime(&self) -> reticulum::ReticulumHandle {
        self.handle.clone()
    }

    pub fn rngit_identity(&self) -> Identity {
        self.identity.clone()
    }

    /// Live path-table hops + interface name for a destination (propagation list enrichment).
    pub fn live_path_fields_for_destination(
        &self,
        destination_hash_hex: &str,
    ) -> (Option<u8>, Option<String>) {
        let clean = destination_hash_hex.trim().to_lowercase();
        self.path_peer_cache
            .lock()
            .ok()
            .and_then(|cache| {
                cache
                    .iter()
                    .find(|p| p.destination_hash == clean)
                    .map(|p| (p.hops, p.interface.clone().filter(|name| !name.is_empty())))
            })
            .unwrap_or((None, None))
    }

    /// rnsh/rncp gating decision for `destination_hash_hex`: resolves the
    /// path-table egress interface (if known) to a transport atom via
    /// [`super::via::classify_path_interface_name`] and buckets it with
    /// [`path_speed::path_capability_from_atoms`]. Uses config interface
    /// rows (cheap, no transport round-trip) rather than [`Self::fetch_interfaces`].
    pub fn path_capability(&self, destination_hash_hex: &str) -> serde_json::Value {
        let clean = destination_hash_hex.trim().to_lowercase();
        let peer = self
            .path_peer_cache
            .lock()
            .ok()
            .and_then(|cache| cache.iter().find(|p| p.destination_hash == clean).cloned());
        let config_rows = config::interfaces_from_config_dir(&self.config_dir).unwrap_or_default();
        let atoms: Vec<&'static str> = peer
            .as_ref()
            .and_then(|p| p.interface.as_deref())
            .map(|name| vec![classify_path_interface_name(name, &config_rows)])
            .unwrap_or_default();
        let hops = peer.as_ref().and_then(|p| p.hops).map(u32::from);
        let cap = path_speed::path_capability_from_atoms(&clean, &atoms, hops);
        serde_json::json!({
            "destination_hash": cap.destination_hash,
            "speed": cap.speed.as_str(),
            "via_atoms": cap.via_atoms,
            "hops": cap.hops,
            "transfer_allowed": cap.transfer_allowed,
            "shell_allowed": cap.shell_allowed,
            "reason_key": cap.reason_key,
        })
    }

    fn spawn_maintenance(&self, _event_tx: broadcast::Sender<String>) {
        let handle = self.handle.clone();
        let router = self.router.clone();
        let peer_via_cache = self.peer_via_cache.clone();
        let path_peer_cache = self.path_peer_cache.clone();
        let path_peer_cache_fetched_at = self.path_peer_cache_fetched_at.clone();
        let display_name_cache = self.display_name_cache.clone();
        let outbound = self.outbound.clone();
        let event_tx = self.event_tx.clone();
        let propagation = self.propagation.clone();
        let config_dir = self.config_dir.clone();
        let local_identity_hash = self.identity.hash;
        let discovered_propagation = self.discovered_propagation.clone();
        let persisted = self.persisted.clone();
        let pn_hosting_policy = self.pn_hosting_policy.clone();
        let local_drain_tasks = Arc::clone(&self.local_drain_tasks);
        let inbound_lxmf = Arc::clone(&self.inbound_lxmf);
        let suppress_announces = self.suppress_announces;
        self.background_tasks.spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(2));
            let mut known_path_hashes: HashSet<String> = HashSet::new();
            let mut prev_peer_by_hash: HashMap<String, PeerRow> = HashMap::new();
            let mut last_host_periodic_get_at: Option<Instant> = None;
            let mut host_periodic_get_rr: usize = 0;
            let mut last_announce_queue_watchdog_by_interface: HashMap<u64, Instant> =
                HashMap::new();
            let mut slow_rf_filter_applied: Option<bool> = None;
            loop {
                interval.tick().await;
                // Apply the slow-RF announce filter stack setting (default on)
                // to the transport actor whenever it changes; no restart needed.
                {
                    let want = config::get_stack_settings(&config_dir)
                        .map(|s| s.slow_rf_announce_filter)
                        .unwrap_or(true);
                    if slow_rf_filter_applied != Some(want) {
                        match handle
                            .query_control(TransportQuery::SetSlowRfAnnounceFilter {
                                enabled: want,
                            })
                            .await
                        {
                            Some(TransportQueryResponse::Ok) => {
                                slow_rf_filter_applied = Some(want);
                                tracing::info!(
                                    enabled = want,
                                    "slow-RF announce filter applied (unsolicited internet announces onto <=10 kbps interfaces)"
                                );
                            }
                            other => {
                                tracing::debug!(
                                    ?other,
                                    "slow-RF announce filter: SetSlowRfAnnounceFilter not confirmed"
                                );
                            }
                        }
                    }
                }
                // Keep Auto / private-LAN policy inputs fresh (host from config, online from stats).
                {
                    let config_rows =
                        config::interfaces_from_config_dir(&config_dir).unwrap_or_default();
                    let merged = if let Ok(Some(TransportQueryResponse::InterfaceStats(stats))) =
                        tokio::time::timeout(
                            TRANSPORT_QUERY_TIMEOUT,
                            handle.query_control(TransportQuery::GetInterfaceStats),
                        )
                        .await
                    {
                        // Slow-RF announce-rebroadcast backlog watchdog: queued
                        // announces are deduped per destination but arrive from
                        // fast boundary hubs far faster than ANNOUNCE_CAP spacing
                        // can drain them over LoRa, so the backlog otherwise
                        // grows for hours with stale destinations. Dropping the
                        // queue lets fresh announces (which peers re-send
                        // periodically) take the limited airtime instead.
                        {
                            // Cooldown is per interface: only interfaces whose
                            // own last prune is older than the cooldown (or
                            // that were never pruned) are candidates, so one
                            // interface's prune does not delay another's.
                            let now = Instant::now();
                            let worst = stats
                                .iter()
                                .filter(|s| {
                                    announce_queue_watchdog_needed(
                                        s.announce_queue.unwrap_or(0),
                                        s.bitrate,
                                    ) && announce_queue_watchdog_due(
                                        last_announce_queue_watchdog_by_interface
                                            .get(&s.id)
                                            .copied(),
                                        now,
                                    )
                                })
                                .max_by_key(|s| s.announce_queue.unwrap_or(0));
                            // No let-chains: declared Rust minimum is 1.85.
                            if let Some(worst) = worst {
                                let queued = worst.announce_queue.unwrap_or(0);
                                match handle
                                    .query_control(TransportQuery::DropAnnounceQueue {
                                        interface_id: worst.id,
                                    })
                                    .await
                                {
                                    Some(TransportQueryResponse::Ok) => {
                                        last_announce_queue_watchdog_by_interface
                                            .insert(worst.id, Instant::now());
                                        tracing::warn!(
                                            interface = %worst.name,
                                            announce_queue = queued,
                                            bitrate = worst.bitrate,
                                            "announce queue watchdog: dropping stale announce rebroadcast backlog for slow RF interface"
                                        );
                                    }
                                    other => {
                                        tracing::debug!(
                                            ?other,
                                            "announce queue watchdog: DropAnnounceQueue not confirmed"
                                        );
                                    }
                                }
                            }
                        }
                        let live_rows: Vec<InterfaceRow> = stats
                            .iter()
                            .enumerate()
                            .map(|(i, s)| {
                                let (tx_queue_used, tx_queue_max) = live_interface_tx_queue_fields(
                                    s.online,
                                    s.tx_queue_used,
                                    s.tx_queue_max,
                                );
                                InterfaceRow {
                                    id: format!("rns-{i}"),
                                    name: s.name.clone(),
                                    iface_type: s.mode.clone(),
                                    enabled: s.online,
                                    status: if s.online { "up" } else { "down" }.into(),
                                    host: None,
                                    port: None,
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
                                    runtime_mode: live_interface_runtime_mode_if_online(
                                        s.online, &s.mode,
                                    ),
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
                                    tx_queue_used,
                                    tx_queue_max,
                                    protocol_violations: if s.online { Some(s.protocol_violations) } else { None },
                                    ifac_violations: if s.online { Some(s.ifac_violations) } else { None },
                                    packet_filter_hits: if s.online { Some(s.packet_filter_hits) } else { None },
                                    tx_dropped_bytes: if s.online { Some(s.tx_dropped_bytes) } else { None },
                                    host_rssi: None,
                                    extra_config: std::collections::HashMap::new(),
                                }
                            })
                            .collect();
                        merge_live_interfaces_with_config(&config_rows, live_rows)
                    } else {
                        config_rows
                    };
                    let mut merged = merged;
                    super::ble::attach_ble_rnode_host_rssi(&mut merged);
                    if let Ok(mut driver) = outbound.lock() {
                        driver.update_interfaces(merged);
                    }
                }
                // Only replace the outbound path table on a successful GetPathTable.
                // Timeout/empty fallback must NOT wipe known routes (that forced every
                // LXMF send onto the propagation node with hasPath:false).
                let path_entries = if let Ok(Some(TransportQueryResponse::PathTable(entries))) =
                    tokio::time::timeout(
                        TRANSPORT_QUERY_TIMEOUT,
                        handle.query_control(TransportQuery::GetPathTable),
                    )
                    .await
                {
                    if let Ok(mut cache) = peer_via_cache.lock() {
                        cache.clear();
                        for entry in &entries {
                            let key = hex::encode(entry.hash);
                            cache.insert(key, entry.interface.clone());
                        }
                    }
                    // Announces usually arrive before the path they create, so discovered
                    // PN mediums are resolved here as well, not only at announce time.
                    {
                        let iface_by_dest: HashMap<String, String> = entries
                            .iter()
                            .map(|e| (hex::encode(e.hash), e.interface.clone()))
                            .collect();
                        let config_rows =
                            config::interfaces_from_config_dir(&config_dir).unwrap_or_default();
                        let changed_media =
                            reconcile_discovered_media(&discovered_propagation, &|dest| {
                                iface_by_dest
                                    .get(dest)
                                    .filter(|name| !name.is_empty())
                                    .map(|name| medium_for_path_interface(name, &config_rows))
                            });
                        if !changed_media.is_empty() {
                            for row in &changed_media {
                                let frame = serde_json::json!({
                                    "type": "propagation.discovered",
                                    "payload": discovered_propagation_payload(row),
                                });
                                let _ = event_tx.send(frame.to_string());
                            }
                            rebuild_pn_cascade_candidates(
                                &persisted,
                                &discovered_propagation,
                                &outbound,
                                &pn_hosting_policy,
                            )
                            .await;
                        }
                    }
                    let name_lookup = display_name_cache
                        .lock()
                        .ok()
                        .map(|c| c.clone())
                        .unwrap_or_default();
                    let pubkey_lookup = outbound
                        .lock()
                        .ok()
                        .map(|d| {
                            entries
                                .iter()
                                .filter_map(|e| {
                                    let destination_hash = hex::encode(e.hash);
                                    d.public_key_for(&destination_hash)
                                        .map(|pk| (destination_hash, hex::encode(pk)))
                                })
                                .collect::<HashMap<_, _>>()
                        })
                        .unwrap_or_default();
                    let peer_rows: Vec<PeerRow> = entries
                        .iter()
                        .map(|e| {
                            let destination_hash = hex::encode(e.hash);
                            let display_name = name_lookup.get(&destination_hash).cloned();
                            let public_key = pubkey_lookup.get(&destination_hash).cloned();
                            PeerRow {
                                destination_hash,
                                display_name,
                                hops: Some(e.hops),
                                last_seen: Some(e.timestamp as u64),
                                interface: Some(e.interface.clone()),
                                path_hash: e.via.map(hex::encode),
                                via_hash: e.via.map(hex::encode),
                                public_key,
                            }
                        })
                        .collect();
                    if let Ok(mut cache) = path_peer_cache.lock() {
                        *cache = peer_rows.clone();
                    }
                    if let Ok(mut at) = path_peer_cache_fetched_at.lock() {
                        *at = Some(Instant::now());
                    }
                    let next_hashes: HashSet<String> = peer_rows
                        .iter()
                        .map(|p| p.destination_hash.clone())
                        .collect();
                    let added = path_table_added_hashes_capped(&known_path_hashes, &next_hashes);
                    let mut patch_peers: Vec<&PeerRow> = Vec::new();
                    for peer in &peer_rows {
                        if added.iter().any(|h| h == &peer.destination_hash) {
                            patch_peers.push(peer);
                            continue;
                        }
                        match prev_peer_by_hash.get(&peer.destination_hash) {
                            Some(prev) if peer_route_fields_equal(prev, peer) => {}
                            _ if known_path_hashes.contains(&peer.destination_hash) => {
                                patch_peers.push(peer);
                            }
                            _ => {}
                        }
                    }
                    if patch_peers.len() > MAX_PEERS_UPDATED_ADDED {
                        patch_peers.truncate(MAX_PEERS_UPDATED_ADDED);
                    }
                    if !patch_peers.is_empty() {
                        let patches: Vec<serde_json::Value> = patch_peers
                            .iter()
                            .map(|p| {
                                serde_json::json!({
                                    "destination_hash": p.destination_hash,
                                    "display_name": p.display_name,
                                    "hops": p.hops,
                                    "last_seen": p.last_seen,
                                    "interface": p.interface,
                                    "path_hash": p.path_hash,
                                    "via_hash": p.via_hash,
                                    "public_key": p.public_key,
                                })
                            })
                            .collect();
                        let frame = serde_json::json!({
                            "type": "peers_updated",
                            "payload": {
                                "added": added,
                                "patches": patches,
                                "count": next_hashes.len(),
                            }
                        });
                        let _ = event_tx.send(frame.to_string());
                    }
                    known_path_hashes = next_hashes;
                    prev_peer_by_hash = peer_rows
                        .into_iter()
                        .map(|p| (p.destination_hash.clone(), p))
                        .collect();
                    Some(
                        entries
                            .iter()
                            .map(path_table_route_from_entry)
                            .collect::<Vec<_>>(),
                    )
                } else {
                    tracing::debug!(
                        "maintenance path table query timed out after {:?}; keeping prior routes",
                        TRANSPORT_QUERY_TIMEOUT
                    );
                    None
                };
                let need_inbox_drain = propagation.take_inbox_drain_request();
                let continue_local_inbox = propagation.take_local_inbox_continuation();
                let mut start_silent_get: Option<([u8; 16], &'static str)> = None;
                let mut pending_destination_retains: Vec<[u8; 16]> = Vec::new();
                {
                    let mut router = router.lock().await;
                    if let Ok(mut driver) = outbound.lock() {
                        if let Some(ref entries) = path_entries {
                            driver.update_path_table(entries);
                        }
                        if !suppress_announces {
                            driver.process_tick(&mut router, &event_tx);
                            pending_destination_retains =
                                lxmf_outbound::LxmfOutboundDriver::take_destination_retains(
                                    &mut router,
                                );
                            let known_identities = driver.known_identities_for_propagation();
                            let terminal = propagation.tick(&known_identities, &mut router);
                            if let Some((ok, peer_hash)) = terminal {
                                driver.set_propagation_sync_target(None);
                                // After host peer `/offer` Completes, pull our inbox from that
                                // peer via silent client `/get` (sequenced; no dual Link race).
                                if ok
                                    && propagation.is_local_serving()
                                    && !driver.has_inflight_delivery_to(&peer_hash)
                                {
                                    propagation.queue_post_peer_get(peer_hash);
                                }
                            }
                            if let Some(peer_hash) = propagation.take_pending_post_peer_get() {
                                if propagation.is_local_serving()
                                    && !propagation.sync_active()
                                    && !driver.has_inflight_delivery_to(&peer_hash)
                                    && !driver.has_inflight_propagation_link_deposit()
                                    && driver.propagation_sync_target().is_none()
                                {
                                    driver.set_propagation_sync_target(Some(peer_hash));
                                    start_silent_get = Some((peer_hash, "get_post_peer"));
                                } else {
                                    propagation.queue_post_peer_get(peer_hash);
                                }
                            }
                            // Host quiet-store inbox refresh (lxmd ~90s outbound /get parity).
                            let due_periodic = last_host_periodic_get_at
                                .is_none_or(|at| at.elapsed() >= HOST_PERIODIC_GET_INTERVAL);
                            if due_periodic
                                && start_silent_get.is_none()
                                && propagation.is_local_serving()
                                && !propagation.sync_active()
                                && !propagation.client_download_active()
                                && driver.propagation_sync_target().is_none()
                            {
                                if let Some(peer_hash) = next_host_periodic_get_target(
                                    &router,
                                    driver.preferred_pn_hash(),
                                    &driver,
                                    &mut host_periodic_get_rr,
                                ) {
                                    if !driver.has_inflight_delivery_to(&peer_hash)
                                        && !driver.has_inflight_propagation_link_deposit()
                                    {
                                        driver.set_propagation_sync_target(Some(peer_hash));
                                        start_silent_get = Some((peer_hash, "get_periodic"));
                                        last_host_periodic_get_at = Some(Instant::now());
                                    }
                                } else {
                                    // No eligible peer yet — still advance the timer so we do
                                    // not spin every 2s while peers are missing identity.
                                    last_host_periodic_get_at = Some(Instant::now());
                                }
                            }
                            // Local Host: push inventory to peered PNs when the sync task is idle
                            // and no user Sync / deposit / silent /get owns the PN Link.
                            if propagation.is_local_serving()
                                && !propagation.sync_active()
                                && !propagation.client_download_active()
                                && driver.propagation_sync_target().is_none()
                            {
                                drive_local_host_peer_sync(
                                    &propagation,
                                    &mut router,
                                    &mut driver,
                                    local_identity_hash,
                                );
                            }
                        }
                    }
                }
                if !pending_destination_retains.is_empty() {
                    apply_destination_retains(&handle, pending_destination_retains).await;
                }
                // Peer Resource accept → drain our lxmf.delivery mail into Chat (same unit as
                // Sync: the mail stays in the store until the app confirms it).
                // Host-ingress drains stay serving-gated. An ack continuation does not:
                // withheld local mail must be delivered even when hosting is off.
                if !suppress_announces
                    && ((need_inbox_drain && propagation.is_local_serving())
                        || continue_local_inbox)
                {
                    spawn_local_inbox_drain(
                        &local_drain_tasks,
                        Arc::clone(&propagation),
                        Arc::clone(&router),
                        Arc::clone(&inbound_lxmf),
                        "local_auto",
                        None,
                    );
                }
                if let Some((peer_hash, retrieve_mode)) = start_silent_get {
                    let pn_hex = hex::encode(peer_hash);
                    let outbound_for_clear = Arc::clone(&outbound);
                    // Path-table hops from the maintenance tick — avoid hops=1 default on RF.
                    let initial_path_hops = outbound
                        .lock()
                        .ok()
                        .and_then(|d| d.path_route_for(&peer_hash).map(|(hops, _)| hops));
                    // Only clear the sync latch when we still own this peer — a newer
                    // user Sync may have claimed the target after cancel_client_download.
                    let on_terminal: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
                        if let Ok(mut driver) = outbound_for_clear.lock()
                            && driver.propagation_sync_target() == Some(peer_hash) {
                                driver.clear_propagation_identity_pins();
                                driver.set_propagation_sync_target(None);
                            }
                    });
                    // Dedicated cancel; user Sync cancel_propagation_sync still
                    // cancel_client_download()s so this poll loop exits on Idle/Failed.
                    let cancel = Arc::new(AtomicBool::new(false));
                    let started = spawn_client_download_driver_task(
                        None,
                        Arc::clone(&propagation),
                        Arc::clone(&router),
                        Arc::clone(&outbound),
                        Arc::new(AtomicU64::new(0)),
                        peer_hash,
                        pn_hex.clone(),
                        cancel,
                        0,
                        event_tx.clone(),
                        Some(on_terminal),
                        false,
                        retrieve_mode,
                        initial_path_hops,
                    );
                    if started {
                        tracing::info!(
                            target: "propagation-retrieve",
                            pn_hash = %pn_hex,
                            retrieve_mode,
                            "silent client /get queued"
                        );
                    } else if let Ok(mut driver) = outbound.lock() {
                        if driver.propagation_sync_target() == Some(peer_hash) {
                            driver.set_propagation_sync_target(None);
                        }
                        if retrieve_mode == "get_post_peer" {
                            propagation.queue_post_peer_get(peer_hash);
                        }
                    }
                }
                // Skip tick when outbound is locked — never drain LRPROOF against an empty map.
            }
        });
    }

    /// Register handler for announces carrying identity public keys (LXMF path proofs).
    ///
    /// `receive_path_responses: true` matches lxmd — path responses often carry the
    /// destination public key needed for Direct LRPROOF while already filling the path table.
    pub fn register_lxmf_identity_announce_handler(&self) {
        let transport_tx = self.handle.transport_tx.clone();
        let outbound = self.outbound.clone();
        let event_tx = self.event_tx.clone();
        let display_name_cache = self.display_name_cache.clone();
        let voice_session = self.voice_session.clone();
        self.background_tasks.spawn(async move {
            let (callback_tx, mut callback_rx) =
                tokio::sync::mpsc::channel::<AnnounceHandlerEvent>(256);
            if transport_tx
                .send(TransportMessage::RegisterAnnounceHandler {
                    aspect_filter: None,
                    receive_path_responses: true,
                    callback_tx,
                })
                .await
                .is_err()
            {
                tracing::warn!(
                    "LXMF identity announce handler registration failed: transport closed"
                );
                return;
            }

            // Coalesce WS emits: ≤1 frame per flush window (O(1) bus), even under
            // 100k-scale announce storms. Side effects (keys / name cache) stay immediate.
            let mut coalescer = AnnounceWsCoalescer::new();
            let mut window_start: Option<tokio::time::Instant> = None;
            loop {
                let flush_deadline =
                    window_start.map(|start| start + coalescer.coalesce_duration());
                tokio::select! {
                    evt = callback_rx.recv() => {
                        let Some(evt) = evt else { break; };
                        let dest_hex = hex::encode(evt.destination_hash);
                        if let Some(pub_key) = evt.public_key
                            && let Ok(mut driver) = outbound.lock() {
                                driver.register_identity_key(&dest_hex, pub_key);
                            }
                        // Named announces update the display-name cache for peer labels only —
                        // do not upsert LXMF contacts (contacts are messaged / explicitly saved).
                        let display_name = parse_announce_display_name(evt.app_data.as_deref());
                        if let Some(ref name) = display_name
                            && let Ok(mut cache) = display_name_cache.lock() {
                                insert_display_name_bounded(&mut cache, dest_hex.clone(), name.clone());
                            }
                        if coalescer.is_empty() {
                            window_start = Some(tokio::time::Instant::now());
                        }
                        let identity_hash_hex = evt.identity_hash.map(hex::encode);
                        if let Some(ref id_hex) = identity_hash_hex {
                            voice_session
                                .remember_identity_for_dest(&dest_hex, id_hex)
                                .await;
                        }
                        coalescer.push(AnnounceWsRow {
                            destination_hash: dest_hex,
                            display_name,
                            hops: evt.hops,
                            aspect: resolve_announce_aspect(&evt.name_hash).map(str::to_string),
                            identity_hash: identity_hash_hex,
                            emitted: evt.emitted,
                        });
                    }
                    () = async {
                        match flush_deadline {
                            Some(deadline) => tokio::time::sleep_until(deadline).await,
                            None => std::future::pending::<()>().await,
                        }
                    }, if flush_deadline.is_some() => {
                        let rows = coalescer.take_flush_rows();
                        window_start = None;
                        if let Some(frame) = build_announce_received_frame(&rows) {
                            let _ = event_tx.send(frame);
                        }
                    }
                }
            }
            // Drain any leftover pending on handler exit.
            let rows = coalescer.take_flush_rows();
            if let Some(frame) = build_announce_received_frame(&rows) {
                let _ = event_tx.send(frame);
            }
        });
    }

    /// Backfill `known_identities` from transport recent-announce cache (includes path responses).
    async fn hydrate_identity_from_recent_announces(&self, destination_hex: &str) -> bool {
        let already = self
            .outbound
            .lock()
            .map(|d| d.identity_known_for(destination_hex))
            .unwrap_or(false);
        if already {
            return true;
        }
        let resp = self
            .query_control_timed(TransportQuery::GetRecentAnnounces)
            .await;
        let Some(TransportQueryResponse::Announces(entries)) = resp else {
            return false;
        };
        let key = destination_hex.to_lowercase();
        let mut hydrated = false;
        for entry in &entries {
            let dest = hex::encode(entry.dest_hash);
            if dest.to_lowercase() != key {
                continue;
            }
            if let Some(pub_key) = entry.public_key {
                if let Ok(mut driver) = self.outbound.lock() {
                    driver.register_identity_key(&dest, pub_key);
                }
                hydrated = true;
                break;
            }
        }
        hydrated
    }

    /// Refresh outbound path table from transport when GetPathTable succeeds.
    async fn refresh_outbound_path_table(&self) -> bool {
        self.refresh_outbound_path_table_within(TRANSPORT_QUERY_TIMEOUT)
            .await
    }

    async fn refresh_outbound_path_table_within(&self, query_timeout: Duration) -> bool {
        let Some(TransportQueryResponse::PathTable(entries)) = self
            .query_control_timed_for(TransportQuery::GetPathTable, query_timeout)
            .await
        else {
            return false;
        };
        if let Ok(mut cache) = self.peer_via_cache.lock() {
            cache.clear();
            for entry in &entries {
                cache.insert(hex::encode(entry.hash), entry.interface.clone());
            }
        }
        let path_entries: Vec<PathTableRoute> =
            entries.iter().map(path_table_route_from_entry).collect();
        if let Ok(mut driver) = self.outbound.lock() {
            driver.update_path_table(&path_entries);
        }
        true
    }

    /// Recent stamp work plus the Reticulum stamp-drop counters for Diagnostics.
    pub async fn stamp_diagnostics(&self, budget: Duration) -> serde_json::Value {
        let counters = match self
            .query_control_timed_for(TransportQuery::GetTrafficTotals, budget)
            .await
        {
            Some(TransportQueryResponse::TrafficTotals(totals)) => serde_json::json!({
                "announces_dropped_no_stamp": totals.announces_dropped_no_stamp,
                "announces_dropped_low_stamp": totals.announces_dropped_low_stamp,
                "path_requests_dropped_no_stamp": totals.path_requests_dropped_no_stamp,
                "path_requests_dropped_low_stamp": totals.path_requests_dropped_low_stamp,
                "link_requests_refused_low_stamp": totals.link_requests_refused_low_stamp,
            }),
            _ => serde_json::Value::Null,
        };
        serde_json::json!({
            "recent": stamp_activity::snapshot(),
            "counters": counters,
        })
    }

    /// Live transport table sizes (paths / announces / links / reverse / hashlist)
    /// for Diagnostics. The caller passes the remaining diagnostics budget so the
    /// endpoint stays inside its overall deadline; zero returns `None`.
    pub async fn transport_table_sizes(&self, budget: Duration) -> Option<serde_json::Value> {
        let Some(TransportQueryResponse::TableSizes(sizes)) = self
            .query_control_timed_for(TransportQuery::GetTableSizes, budget)
            .await
        else {
            return None;
        };
        Some(serde_json::json!({
            "path_table": sizes.path_table,
            "announce_table": sizes.announce_table,
            "held_announces": sizes.held_announces,
            "link_table": sizes.link_table,
            "reverse_table": sizes.reverse_table,
            "packet_hashlist": sizes.packet_hashlist,
            "packet_hashlist_max": sizes.packet_hashlist_max,
        }))
    }

    /// Empty-slot RRC rediscovery under a shared wall-clock budget (ensure +
    /// refresh + second route selection).
    async fn rediscover_rrc_path_route(
        &self,
        dest_hash_hex: &str,
        budget: Duration,
    ) -> Option<(u8, Option<String>)> {
        let deadline = tokio::time::Instant::now() + budget;
        let ensure_budget = rrc_rediscovery_remaining(deadline)?;
        let _ = self
            .ensure_path_for_direct_with_opts(dest_hash_hex, true, ensure_budget, true)
            .await;
        if let Some(rem) = rrc_rediscovery_remaining(deadline) {
            let _ = self.refresh_outbound_path_table_within(rem).await;
        }
        let rem = rrc_rediscovery_remaining(deadline)?;
        self.best_rrc_path_route_within(dest_hash_hex, rem).await
    }

    /// Discover a path to the destination before falling back to the propagation node.
    /// When `force` is true, drop any cached path and RequestPath so we wait for a
    /// fresh route response instead of returning on the stale `has_path_to` entry.
    async fn ensure_path_for_direct(&self, destination_hex: &str, force: bool) -> bool {
        self.ensure_path_for_direct_with_opts(destination_hex, force, Duration::from_secs(8), false)
            .await
            .ok
    }

    /// Shared path gate for offer probe + Sync (`PROPAGATION_PATH_UNKNOWN`).
    async fn ensure_propagation_path_or_unknown(
        &self,
        dest_hex: &str,
        force: bool,
    ) -> Result<(), String> {
        if self.ensure_path_for_direct(dest_hex, force).await {
            Ok(())
        } else {
            Err("PROPAGATION_PATH_UNKNOWN".into())
        }
    }

    /// Like [`Self::ensure_path_for_direct`], with a custom wait and optional
    /// fall-through when a forced DropPath never observes path absence (common
    /// on TCP hub routes that reinstall immediately).
    ///
    /// `ok` alone is not enough for Nomad TCP: `kind` distinguishes a cache hit,
    /// a real DropPath→RequestPath rediscovery, and stale accept fall-through.
    async fn ensure_path_for_direct_with_opts(
        &self,
        destination_hex: &str,
        force: bool,
        max_wait: Duration,
        accept_existing_on_timeout: bool,
    ) -> PathEnsureReport {
        let already = self
            .outbound
            .lock()
            .map(|d| d.has_path_to(destination_hex))
            .unwrap_or(false);
        if already && !force {
            return PathEnsureReport {
                ok: true,
                kind: PathEnsureKind::CachedHit,
                had_cached: true,
                saw_path_absent: false,
            };
        }
        let hops_before = self.hops_to_destination(destination_hex).await;
        let Ok(dest) = parse_hash16(destination_hex) else {
            return PathEnsureReport {
                ok: false,
                kind: PathEnsureKind::Missing,
                had_cached: already,
                saw_path_absent: false,
            };
        };

        // Drop the installed route first so the wait loop cannot succeed on the
        // same stale path-table entry (mirrors LXMF `drop_existing` path requests).
        let mut saw_path_absent = !(force && already);
        if force && already {
            let _ = self
                .query_control_timed(TransportQuery::DropPath { dest })
                .await;
            if let Ok(mut driver) = self.outbound.lock() {
                driver.clear_path_to(destination_hex);
            }
            if let Ok(mut cache) = self.peer_via_cache.lock() {
                cache.remove(&destination_hex.to_lowercase());
            }
            let _ = self.refresh_outbound_path_table().await;
            let still_present = self
                .outbound
                .lock()
                .map(|d| d.has_path_to(destination_hex))
                .unwrap_or(false);
            if !still_present {
                saw_path_absent = true;
            }
        }

        let _ = self
            .handle
            .transport_tx
            .send(TransportMessage::RequestPath {
                destination_hash: dest,
            })
            .await;
        let deadline = tokio::time::Instant::now() + max_wait;
        while tokio::time::Instant::now() < deadline {
            let _ = self.refresh_outbound_path_table().await;
            let has_path = self
                .outbound
                .lock()
                .map(|d| d.has_path_to(destination_hex))
                .unwrap_or(false);
            if !has_path {
                saw_path_absent = true;
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            }
            if !force_path_refresh_accepts_current_path(force, already, saw_path_absent) {
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            }
            let hops_after = self.hops_to_destination(destination_hex).await;
            if force && hops_before != hops_after {
                tracing::info!(
                    target: "propagation-sync",
                    dest = %destination_hex,
                    hops_before = ?hops_before,
                    hops_after = ?hops_after,
                    "refreshed path hops before propagation sync"
                );
            }
            return PathEnsureReport {
                ok: true,
                kind: PathEnsureKind::Rediscovered,
                had_cached: already,
                saw_path_absent,
            };
        }
        // Forced refresh: only accept a path that passed the same absence gate as
        // the wait loop — never the never-invalidated stale route (unless Nomad
        // fall-through via accept_existing_on_timeout).
        let _ = self.refresh_outbound_path_table().await;
        let has_path = self
            .outbound
            .lock()
            .map(|d| d.has_path_to(destination_hex))
            .unwrap_or(false);
        let accept = force_path_refresh_timeout_accepts(
            force,
            already,
            has_path,
            saw_path_absent,
            accept_existing_on_timeout,
        );
        if force && already {
            tracing::info!(
                target: "propagation-sync",
                dest = %destination_hex,
                hops = ?hops_before,
                has_path,
                saw_path_absent,
                accept,
                accept_existing_on_timeout,
                "path refresh timed out after dropping cached route"
            );
        }
        PathEnsureReport {
            ok: accept,
            kind: path_ensure_kind_after_timeout(
                accept,
                force,
                already,
                saw_path_absent,
                accept_existing_on_timeout,
            ),
            had_cached: already,
            saw_path_absent,
        }
    }

    /// Ensure destination public key is known before choosing Direct delivery.
    async fn ensure_identity_for_direct(&self, destination_hex: &str) -> bool {
        if self
            .hydrate_identity_from_recent_announces(destination_hex)
            .await
        {
            return true;
        }
        let Ok(dest) = parse_hash16(destination_hex) else {
            return false;
        };
        let _ = self
            .handle
            .transport_tx
            .send(TransportMessage::RequestPath {
                destination_hash: dest,
            })
            .await;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < deadline {
            if self
                .outbound
                .lock()
                .map(|d| d.identity_known_for(destination_hex))
                .unwrap_or(false)
            {
                return true;
            }
            let _ = self
                .hydrate_identity_from_recent_announces(destination_hex)
                .await;
            if self
                .outbound
                .lock()
                .map(|d| d.identity_known_for(destination_hex))
                .unwrap_or(false)
            {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        false
    }

    /// Snapshot of RMAP v4 discovered interfaces from rsReticulum DiscoveryStore.
    pub async fn fetch_rmap_discovered(&self) -> Vec<super::rmap_discovery::RmapDiscoveredWireRow> {
        let rows = self.handle.discovered_interfaces().await;
        super::rmap_discovery::list_discovered_wire_rows_from_store(&rows)
    }

    /// Poll DiscoveryStore and emit `rmap.discovery` WebSocket events when the set changes.
    pub fn register_rmap_discovery_watcher(&self, event_tx: broadcast::Sender<String>) {
        let handle = self.handle.clone();
        self.background_tasks.spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(10));
            let mut last_fingerprint = String::new();
            loop {
                interval.tick().await;
                let rows = handle.discovered_interfaces().await;
                let wire = super::rmap_discovery::list_discovered_wire_rows_from_store(&rows);
                let fingerprint = serde_json::to_string(&wire).unwrap_or_default();
                if fingerprint == last_fingerprint {
                    continue;
                }
                last_fingerprint = fingerprint;
                let frame = serde_json::json!({
                    "type": "rmap.discovery",
                    "payload": { "discovered": wire },
                });
                let _ = event_tx.send(frame.to_string());
            }
        });
    }

    /// Build a signed outbound LXMF message whose [`LxMessage::hash`] matches
    /// Direct link-delivery completion events (Unsigned packs fail with `NotSigned`
    /// and leave the session stuck in `Transferring`).
    ///
    /// Reply fields (`FIELD_REPLY_TO` / optional `FIELD_REPLY_QUOTE`) are set
    /// before `sign()` so they are covered by the message hash.
    fn prepare_signed_outbound_lxmf(
        &self,
        dest: [u8; 16],
        title: &str,
        content: &str,
        method: DeliveryMethod,
        reply_to: Option<[u8; 32]>,
        reply_quote: Option<&str>,
    ) -> Result<(LxMessage, String), String> {
        self.prepare_signed_outbound_lxmf_with_media(
            dest,
            title,
            content,
            method,
            reply_to,
            reply_quote,
            &OutboundMedia::default(),
        )
    }

    /// Like [`prepare_signed_outbound_lxmf`], optionally stamping native media fields
    /// (`FIELD_AUDIO` voice memo, `FIELD_IMAGE`, `FIELD_FILE_ATTACHMENTS`) before `sign()`
    /// so they are covered by the message hash.
    #[allow(clippy::too_many_arguments)] // mirrors prepare_signed_outbound_lxmf + media bundle
    fn prepare_signed_outbound_lxmf_with_media(
        &self,
        dest: [u8; 16],
        title: &str,
        content: &str,
        method: DeliveryMethod,
        reply_to: Option<[u8; 32]>,
        reply_quote: Option<&str>,
        media: &OutboundMedia,
    ) -> Result<(LxMessage, String), String> {
        let mut msg = lxmf_compose::new_draft(
            dest,
            parse_hash16(&self.lxmf_hash_hex)?,
            title,
            content,
            method,
        )?;
        apply_reply_fields(&mut msg, reply_to, reply_quote)?;
        if let Some(bytes) = media.audio.as_deref() {
            if bytes.len() > MAX_LXMF_AUDIO_FIELD_BYTES {
                return Err(format!(
                    "audio_too_large: {} > {}",
                    bytes.len(),
                    MAX_LXMF_AUDIO_FIELD_BYTES
                ));
            }
            msg.set_audio_field(AM_OPUS_OGG, bytes)
                .map_err(|e| format!("lxmf set_audio_field: {e:?}"))?;
        }
        if let Some((format, bytes)) = media.image.as_ref() {
            msg.set_image_field(format, bytes)
                .map_err(|e| format!("lxmf set_image_field: {e:?}"))?;
        }
        if !media.files.is_empty() {
            let refs: Vec<(&str, &[u8])> = media
                .files
                .iter()
                .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
                .collect();
            msg.set_file_attachments_field(&refs)
                .map_err(|e| format!("lxmf set_file_attachments_field: {e:?}"))?;
        }
        let signing_key = self
            .identity
            .get_signing_key()
            .ok_or_else(|| "lxmf sign: identity has no signing key".to_string())?;
        self.sign_persist_finalize(msg, &signing_key, method)
    }

    /// Like [`prepare_signed_outbound_lxmf`](Self::prepare_signed_outbound_lxmf), but
    /// stamps arbitrary custom fields (e.g. LRGP's `FIELD_CUSTOM_TYPE` / `FIELD_CUSTOM_META`
    /// envelope bytes) before signing so they are covered by the message hash.
    fn prepare_signed_outbound_lxmf_with_fields(
        &self,
        dest: [u8; 16],
        title: &str,
        content: &str,
        method: DeliveryMethod,
        fields: &HashMap<u8, Vec<u8>>,
    ) -> Result<(LxMessage, String), String> {
        let mut msg = lxmf_compose::new_draft(
            dest,
            parse_hash16(&self.lxmf_hash_hex)?,
            title,
            content,
            method,
        )?;
        for (&field_id, bytes) in fields {
            // LRGP packs native MessagePack field values (0xFB string / 0xFD map).
            // `set_field` would wrap those in BIN and break Python/Ratspeak peers.
            msg.set_msgpack_field(field_id, bytes.clone())
                .map_err(|e| format!("lxmf set_msgpack_field {field_id:#x}: {e}"))?;
        }
        let signing_key = self
            .identity
            .get_signing_key()
            .ok_or_else(|| "lxmf sign: identity has no signing key".to_string())?;
        self.sign_persist_finalize(msg, &signing_key, method)
    }

    fn delivery_method_label(method: DeliveryMethod) -> &'static str {
        match method {
            DeliveryMethod::Direct => "direct",
            DeliveryMethod::Propagated => "propagated",
            DeliveryMethod::Opportunistic => "opportunistic",
            DeliveryMethod::Paper => "paper",
        }
    }

    fn parse_delivery_method_label(label: &str) -> DeliveryMethod {
        match label {
            "propagated" => DeliveryMethod::Propagated,
            "opportunistic" => DeliveryMethod::Opportunistic,
            "paper" => DeliveryMethod::Paper,
            _ => DeliveryMethod::Direct,
        }
    }

    /// Sign, persist `ResumableLxMessage` for crash resume, then finalize for `try_send`.
    fn sign_persist_finalize(
        &self,
        draft: lxmf_core::message::LxMessageDraft,
        signing_key: &rns_crypto::ed25519::Ed25519PrivateKey,
        method: DeliveryMethod,
    ) -> Result<(LxMessage, String), String> {
        let signed = lxmf_compose::sign_draft(draft, signing_key)?;
        // Paper messages are operator-exported offline artifacts — do not resume them
        // across sidecar restarts (they are not in-flight RF/PN deliveries).
        if method != DeliveryMethod::Paper
            && let Some(store) = &self.resumable_store
        {
            let hash_hex = hex::encode(signed.message_id());
            let method_label = Self::delivery_method_label(method);
            if let Err(e) = store.upsert(&hash_hex, method_label, signed.to_resumable().as_bytes())
            {
                tracing::warn!(
                    target: "lxmf-outbound",
                    message_hash = %hash_hex,
                    error = %e,
                    "failed to persist resumable signed outbound"
                );
            }
        }
        lxmf_compose::finalize_signed(signed)
    }

    /// Re-queue signed outbound that survived a sidecar restart (LXMF 1.4).
    async fn restore_resumable_outbound(&self) {
        let Some(store) = &self.resumable_store else {
            return;
        };
        let rows = match store.list_all() {
            Ok(rows) => rows,
            Err(e) => {
                tracing::warn!(error = %e, "failed to list resumable outbound");
                return;
            }
        };
        if rows.is_empty() {
            return;
        }
        let pubkey = self.identity.get_public_key();
        let mut router = self.router.lock().await;
        for row in rows {
            if row.method == "paper" {
                tracing::debug!(
                    message_hash = %row.message_hash,
                    "dropping paper resumable outbound on restore"
                );
                let _ = store.delete(&row.message_hash);
                continue;
            }
            let stored = match lxmf_core::message::ResumableLxMessage::from_bytes(row.bytes.clone())
            {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(
                        message_hash = %row.message_hash,
                        error = ?e,
                        "dropping corrupt resumable outbound"
                    );
                    let _ = store.delete(&row.message_hash);
                    continue;
                }
            };
            let method = Self::parse_delivery_method_label(&row.method);
            let signed = match router.restore_signed(&stored, &pubkey, method) {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(
                        message_hash = %row.message_hash,
                        error = ?e,
                        "restore_signed failed; dropping resumable row"
                    );
                    let _ = store.delete(&row.message_hash);
                    continue;
                }
            };
            match router.submit_signed(signed) {
                Ok(()) => {
                    tracing::info!(
                        target: "lxmf-outbound",
                        message_hash = %row.message_hash,
                        "restored resumable signed outbound"
                    );
                }
                Err(lxmf_core::message::MessageError::AlreadyQueued) => {
                    tracing::debug!(
                        target: "lxmf-outbound",
                        message_hash = %row.message_hash,
                        "resumable outbound already queued"
                    );
                }
                Err(e) => {
                    tracing::warn!(
                        target: "lxmf-outbound",
                        message_hash = %row.message_hash,
                        error = ?e,
                        "submit_signed after restore failed"
                    );
                }
            }
        }
    }

    /// Resolve a Direct-vs-Propagated delivery method for an LRGP action, mirroring
    /// [`send_lxmf`](Self::send_lxmf)'s fallback chain. On `Err`, the caller must
    /// roll back the prepared action and return the JSON payload as-is.
    async fn resolve_game_delivery_method(
        &self,
        dest_hash: &str,
    ) -> Result<DeliveryMethod, serde_json::Value> {
        let (mut has_path, mut identity_known) = self
            .outbound
            .lock()
            .map(|d| (d.has_path_to(dest_hash), d.identity_known_for(dest_hash)))
            .unwrap_or((false, false));

        let preferred_pn_hash = {
            let mut router = self.router.lock().await;
            if let Ok(driver) = self.outbound.lock() {
                driver.ensure_router_pn_for_dispatch(&mut router);
            }
            router.outbound_propagation_node.map(hex::encode)
        };
        let preferred_pn_set = preferred_pn_hash.is_some();
        if let Some(ref pn_hex) = preferred_pn_hash {
            let _ = self.refresh_pn_announce_costs(pn_hex).await;
        }

        if !has_path {
            has_path = self.ensure_path_for_direct(dest_hash, false).await;
        }
        if has_path && !identity_known {
            identity_known = self.ensure_identity_for_direct(dest_hash).await;
        }

        match lxmf_outbound::choose_lxmf_send_route(has_path, identity_known, preferred_pn_set) {
            lxmf_outbound::LxmfSendRoute::Direct => Ok(DeliveryMethod::Direct),
            lxmf_outbound::LxmfSendRoute::Propagated => Ok(DeliveryMethod::Propagated),
            lxmf_outbound::LxmfSendRoute::NoPropagationNode => Err(serde_json::json!({
                "ok": false,
                "error": "no_propagation_node",
                "destination_hash": dest_hash,
            })),
        }
    }

    /// Dispatch an LRGP game action: validate/snapshot via [`GamesSessionManager`],
    /// send the resulting envelope over LXMF (Direct-preferred, Propagated fallback),
    /// then commit or roll back the session mutation based on send outcome.
    pub async fn send_game_action(
        &self,
        dest_hash: &str,
        app_id: &str,
        command: &str,
        session_id: Option<&str>,
        payload: Option<&serde_json::Value>,
    ) -> Result<serde_json::Value, String> {
        let action = match self
            .games_session
            .prepare_action(dest_hash, app_id, command, session_id, payload)
        {
            Ok(a) => a,
            Err(e) => return Ok(serde_json::json!({ "ok": false, "error": e })),
        };

        let dest = match parse_hash16(&action.dest_hash) {
            Ok(d) => d,
            Err(e) => {
                self.games_session
                    .rollback_action(action, Some("invalid_dest_hash"));
                return Err(e);
            }
        };

        let delivery_method = match self.resolve_game_delivery_method(&action.dest_hash).await {
            Ok(m) => m,
            Err(no_route_json) => {
                self.games_session
                    .rollback_action(action, Some("no_propagation_node"));
                return Ok(no_route_json);
            }
        };

        let (msg, message_hash_hex) = match self.prepare_signed_outbound_lxmf_with_fields(
            dest,
            "",
            &action.fallback_text,
            delivery_method,
            &action.fields,
        ) {
            Ok(v) => v,
            Err(e) => {
                self.games_session
                    .rollback_action(action, Some("sign_failed"));
                return Err(e);
            }
        };

        let (send_result, game_retains) = {
            let mut router = self.router.lock().await;
            let msg_id = msg.message_id();
            if delivery_method == DeliveryMethod::Propagated
                && let Ok(mut driver) = self.outbound.lock()
            {
                driver.ensure_router_pn_for_dispatch(&mut router);
                if let Some(pn_hash) = router.outbound_propagation_node {
                    let _ = driver.register_initial_propagated_target(msg_id, pn_hash);
                }
            }
            let res = router.try_send(msg);
            let mut retains = Vec::new();
            if res.is_ok()
                && let Ok(mut driver) = self.outbound.lock()
            {
                driver.process_tick(&mut router, &self.event_tx);
                retains = lxmf_outbound::LxmfOutboundDriver::take_destination_retains(&mut router);
            } else if res.is_err()
                && delivery_method == DeliveryMethod::Propagated
                && let Ok(mut driver) = self.outbound.lock()
            {
                driver.clear_propagated_target(msg_id);
            }
            (res, retains)
        };
        if !game_retains.is_empty() {
            apply_destination_retains(&self.handle, game_retains).await;
        }
        if let Err(e) = send_result {
            self.games_session
                .rollback_action(action, Some("send_failed"));
            return Err(format!("lxmf game action send: {e:?}"));
        }

        self.games_session
            .commit_action(&action, Some(&message_hash_hex));

        Ok(serde_json::json!({
            "ok": true,
            "app_id": action.app_id,
            "session_id": action.session_id,
            "destination_hash": action.dest_hash,
            "message_hash": message_hash_hex,
        }))
    }

    /// Resend the last *successfully sent* envelope for a session verbatim
    /// (same nonce). Envelopes are only cached after a successful LXMF send
    /// (`commit_action`); failed sends are rolled back and leave no resend
    /// cache entry. Does not re-dispatch game logic.
    pub async fn resend_last_game_action(
        &self,
        session_id: &str,
    ) -> Result<serde_json::Value, String> {
        let resend = match self.games_session.prepare_resend(session_id) {
            Ok(r) => r,
            Err(e) => return Ok(serde_json::json!({ "ok": false, "error": e })),
        };

        let dest = parse_hash16(&resend.dest_hash)?;
        let delivery_method = match self.resolve_game_delivery_method(&resend.dest_hash).await {
            Ok(m) => m,
            Err(no_route_json) => return Ok(no_route_json),
        };

        let (msg, message_hash_hex) = self.prepare_signed_outbound_lxmf_with_fields(
            dest,
            "",
            &resend.fallback_text,
            delivery_method,
            &resend.fields,
        )?;

        let resend_retains = {
            let mut router = self.router.lock().await;
            let msg_id = msg.message_id();
            if delivery_method == DeliveryMethod::Propagated
                && let Ok(mut driver) = self.outbound.lock()
            {
                driver.ensure_router_pn_for_dispatch(&mut router);
                if let Some(pn_hash) = router.outbound_propagation_node {
                    let _ = driver.register_initial_propagated_target(msg_id, pn_hash);
                }
            }
            if let Err(e) = router.try_send(msg) {
                if delivery_method == DeliveryMethod::Propagated
                    && let Ok(mut driver) = self.outbound.lock()
                {
                    driver.clear_propagated_target(msg_id);
                }
                return Err(format!("lxmf game resend: {e:?}"));
            }
            if let Ok(mut driver) = self.outbound.lock() {
                driver.process_tick(&mut router, &self.event_tx);
                lxmf_outbound::LxmfOutboundDriver::take_destination_retains(&mut router)
            } else {
                Vec::new()
            }
        };
        if !resend_retains.is_empty() {
            apply_destination_retains(&self.handle, resend_retains).await;
        }

        self.games_session
            .emit_action_result(&resend.app_id, session_id, true, None);
        self.games_session.note_resend_enqueued(
            session_id,
            &resend.app_id,
            Some(&message_hash_hex),
        );

        Ok(serde_json::json!({
            "ok": true,
            "app_id": resend.app_id,
            "session_id": session_id,
            "destination_hash": resend.dest_hash,
            "message_hash": message_hash_hex,
        }))
    }

    pub async fn send_reaction(
        &self,
        req: &LxmfReactionRequest,
    ) -> Result<serde_json::Value, String> {
        let dest = parse_hash16(&req.destination_hash)?;
        let has_path = self
            .outbound
            .lock()
            .map(|d| d.has_path_to(&req.destination_hash))
            .unwrap_or(false);

        let delivery_method = if has_path {
            DeliveryMethod::Direct
        } else {
            let mut router = self.router.lock().await;
            if let Ok(driver) = self.outbound.lock() {
                driver.ensure_router_pn_for_dispatch(&mut router);
            }
            if router.outbound_propagation_node.is_some() {
                DeliveryMethod::Propagated
            } else {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "no_propagation_node",
                    "destination_hash": req.destination_hash,
                }));
            }
        };

        // Stamp the standard LXMF FIELD_REACTION (0x40) so Ratspeak / Sideband peers
        // render a structured tapback. The emoji is always kept as message content so
        // clients that ignore 0x40 still show something. Empty/overlong emoji and an
        // unparsable target_hash are rejected before signing (no content-only DM).
        super::types::validate_lxmf_reaction_request(req)?;
        let reaction_target = parse_hash32(req.target_hash.trim())?;
        let reaction_target_out = Some(req.target_hash.clone());
        let (msg, message_hash_hex) = {
            let mut fields = HashMap::new();
            fields.insert(
                FIELD_REACTION,
                encode_reaction_field(&reaction_target, &req.emoji),
            );
            self.prepare_signed_outbound_lxmf_with_fields(
                dest,
                "",
                &req.emoji,
                delivery_method,
                &fields,
            )?
        };
        let mut router = self.router.lock().await;
        let msg_id = msg.message_id();
        if delivery_method == DeliveryMethod::Propagated
            && let Ok(mut driver) = self.outbound.lock()
        {
            driver.ensure_router_pn_for_dispatch(&mut router);
            if let Some(pn_hash) = router.outbound_propagation_node {
                let _ = driver.register_initial_propagated_target(msg_id, pn_hash);
            }
        }
        if let Err(e) = router.try_send(msg) {
            if delivery_method == DeliveryMethod::Propagated
                && let Ok(mut driver) = self.outbound.lock()
            {
                driver.clear_propagated_target(msg_id);
            }
            return Err(format!("lxmf reaction send: {e:?}"));
        }

        let ts_ms = (std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
            * 1000) as i64;
        let payload = serde_json::json!({
            "sender_hash": self.lxmf_hash_hex,
            "sender_name": self.display_name,
            "text": req.emoji,
            "timestamp": ts_ms,
            "to_hash": req.destination_hash,
            "reaction_target": reaction_target_out,
            "direction": "outbound",
            "message_hash": message_hash_hex,
            "delivery_status": "sending"
        });

        if let Ok(mut driver) = self.outbound.lock() {
            driver.process_tick(&mut router, &self.event_tx);
        }

        Ok(payload)
    }

    pub async fn set_local_propagation_serving(&self, enabled: bool) {
        let mut router = self.router.lock().await;
        self.propagation.set_local_serving(enabled, &mut router);
        drop(router);

        if enabled {
            let policy = self
                .pn_hosting_policy
                .lock()
                .ok()
                .map(|p| p.clone())
                .unwrap_or_default();
            let drain_bridge = Arc::clone(&self.propagation);
            let on_inbound_accepted: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
                drain_bridge.request_inbox_drain();
            });
            if let Err(e) = self.prop_serve.start(
                &self.handle.transport_tx,
                &self.identity,
                self.propagation.local_dest_hash_bytes(),
                &self.propagation.local_node(),
                &policy,
                Some(on_inbound_accepted),
            ) {
                tracing::error!(target: "propagation-serve", "failed to start serve: {e}");
                let mut router = self.router.lock().await;
                self.propagation.set_local_serving(false, &mut router);
                if let Ok(mut driver) = self.outbound.lock() {
                    driver.set_local_prop_node(None);
                }
                return;
            }
            // Cascade Completes deposit into this store in-process (no self-Link).
            // Pin the lxmf.propagation dest pubkey for any Link fallback path.
            if let Ok(mut driver) = self.outbound.lock() {
                let local_hex = self.propagation.local_dest_hash_hex();
                driver.pin_identity_for_propagation(&local_hex, self.identity.get_public_key());
                driver.set_local_prop_node(Some(self.propagation.local_node()));
            }
            if self.suppress_announces {
                tracing::info!(
                    target: "propagation-announce",
                    "scan-mode restart: propagation announce loop suppressed"
                );
            } else {
                self.prop_announce.start(
                    self.handle.transport_tx.clone(),
                    self.identity.clone(),
                    self.propagation.local_dest_hash_bytes(),
                    Arc::clone(&self.pn_hosting_policy),
                    policy.announce_at_start,
                );
            }
        } else {
            self.prop_announce.stop();
            self.prop_serve.stop();
            if let Ok(mut driver) = self.outbound.lock() {
                driver.set_local_prop_node(None);
            }
        }
    }

    /// Restore hosted propagation-node peer state written by `save_peer`.
    ///
    /// rsLXMF 1.5.2 stores peer sync/handled state in `peers.db` and migrates
    /// pre-1.5.2 per-peer files through `PropagationNode::load_peer_state()`;
    /// `with_storage_unloaded` only locks the store, so without this the hosted
    /// PN forgets handled-message lists on every restart and the one-time
    /// migration never runs. Callers run this after the messagestore loads.
    pub(crate) async fn restore_propagation_peer_state(&self) {
        let node = self.propagation.local_node();
        let loaded = tokio::task::spawn_blocking(move || {
            node.lock()
                .map_err(|_| "propagation node lock poisoned".to_string())
                .and_then(|node| node.load_peer_state().map_err(|e| e.to_string()))
        })
        .await;
        let peers = match loaded {
            Ok(Ok(peers)) => peers,
            Ok(Err(e)) => {
                tracing::warn!(
                    target: "propagation-sync",
                    error = %e,
                    "failed to load persisted host peer state"
                );
                return;
            }
            Err(e) => {
                tracing::warn!(
                    target: "propagation-sync",
                    error = %e,
                    "host peer state load task failed"
                );
                return;
            }
        };
        if peers.is_empty() {
            return;
        }
        let mut router = self.router.lock().await;
        let restored = merge_restored_host_peers(&router.static_peers, peers);
        let count = restored.len();
        for peer in restored {
            router.peers.insert(peer.destination_hash, peer);
        }
        if count > 0 {
            tracing::info!(
                target: "propagation-sync",
                count,
                "restored persisted host peer state"
            );
        }
    }

    pub async fn apply_pn_hosting_policy(&self, policy: &PnHostingPolicy) -> Result<(), String> {
        {
            let mut slot = self
                .pn_hosting_policy
                .lock()
                .map_err(|_| "pn_hosting_policy_mutex_poisoned".to_string())?;
            *slot = policy.clone();
        }
        {
            let mut router = self.router.lock().await;
            apply_pn_hosting_policy_to_router(&mut router, policy);
        }
        if let Ok(mut node) = self.propagation.local_node().lock() {
            apply_pn_hosting_policy_to_node(&mut node, policy);
        }
        if let Ok(mut driver) = self.outbound.lock() {
            driver
                .set_propagation_max_message_size(policy.propagation_limit_kb.saturating_mul(1024));
        }
        // Restart announce loop with updated interval / name when serving.
        if self.propagation.is_local_serving() && !self.suppress_announces {
            self.prop_announce.start(
                self.handle.transport_tx.clone(),
                self.identity.clone(),
                self.propagation.local_dest_hash_bytes(),
                Arc::clone(&self.pn_hosting_policy),
                false,
            );
        }
        Ok(())
    }

    /// Lightweight `/offer` capability probe before persisting a remote PN.
    ///
    /// Returns `Ok(())` when the remote answers `/offer` (including LXMF offer
    /// errors that prove the handler ran). Hard-fails with
    /// `PROPAGATION_OFFER_UNSUPPORTED` only when the offer response is
    /// unrecognized (`Unknown`).
    pub async fn probe_propagation_offer(&self, destination_hash: &str) -> Result<(), String> {
        let dest_hex = destination_hash.trim().to_lowercase();
        let hash = parse_hash16(&dest_hex)?;
        self.cancel_propagation_sync().await;
        self.rehydrate_propagation_identities_from_persisted();
        let identity_ok = self.ensure_identity_for_direct(&dest_hex).await;
        self.ensure_propagation_path_or_unknown(&dest_hex, true)
            .await?;
        let identity_known_after = self
            .outbound
            .lock()
            .map(|d| d.identity_known_for(&dest_hex))
            .unwrap_or(false);
        if !identity_ok || !identity_known_after {
            return Err("PROPAGATION_IDENTITY_UNKNOWN".into());
        }
        let target_class = self.classify_propagation_sync_target(&dest_hex).await;
        if target_class == "delivery" || target_class == "other" {
            return Err("PROPAGATION_TARGET_NOT_PN".into());
        }
        let peering = self.resolve_propagation_peering(&dest_hex).await?;
        // Claim outbound sync target so PN deposits defer during the offer probe
        // (same latch as start_propagation_sync). cancel_propagation_sync clears it
        // on every polling exit; release immediately if start_sync never begins.
        if let Ok(mut driver) = self.outbound.lock() {
            driver.set_propagation_sync_target(Some(hash));
        }
        if !self.propagation.start_sync(hash, Some(peering)) {
            if let Ok(mut driver) = self.outbound.lock() {
                driver.set_propagation_sync_target(None);
            }
            return Err("PROPAGATION_OFFER_PROBE_FAILED".into());
        }

        let deadline = Instant::now() + Duration::from_secs(45);
        loop {
            if Instant::now() >= deadline {
                self.cancel_propagation_sync().await;
                return Err("PROPAGATION_OFFER_PROBE_TIMEOUT".into());
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
            if let Some(err) = self.propagation.last_offer_error() {
                self.cancel_propagation_sync().await;
                return if err == "Unknown" {
                    Err("PROPAGATION_OFFER_UNSUPPORTED".into())
                } else {
                    // Handler ran (NoIdentity / InvalidKey / …) — path exists.
                    Ok(())
                };
            }
            if let Some(err) = self.propagation.last_establish_error() {
                self.cancel_propagation_sync().await;
                return Err(format!("propagation establish failed: {err}"));
            }
            let progress = self.propagation.sync_progress();
            let peak = self.propagation.last_peak_progress();
            // `/offer` answer / later stages prove the handler ran. Link
            // establishment alone stays below this threshold.
            // Peak survives tip's Complete/Failed → Idle collapse (live progress drops to 0).
            if progress >= 25.0 || peak >= 25.0 {
                self.cancel_propagation_sync().await;
                return Ok(());
            }
            if !self.propagation.sync_active()
                && progress <= 0.0
                && let Some(ok) = self.propagation.last_finished_ok()
            {
                self.cancel_propagation_sync().await;
                return if ok {
                    Ok(())
                } else if self.propagation.last_offer_error() == Some("Unknown") {
                    Err("PROPAGATION_OFFER_UNSUPPORTED".into())
                } else {
                    Err("PROPAGATION_OFFER_PROBE_FAILED".into())
                };
            }
        }
    }

    pub fn propagation_local_stats(&self) -> (usize, usize) {
        self.propagation.local_stats()
    }

    pub fn propagation_local_hash(&self) -> String {
        self.propagation.local_dest_hash_hex()
    }

    /// Classify a destination announce as an LXMF propagation node (or not).
    ///
    /// Sync links to non-PN destinations (hubs, lxmf.delivery, etc.) can complete the
    /// RNS handshake then hang forever on `/offer` — fail before Establishing when the
    /// announce positively identifies a non-PN. Missing/aged announces (`unknown`) are
    /// allowed when identity is already known (caller gates identity).
    async fn classify_propagation_sync_target(&self, destination_hex: &str) -> &'static str {
        let prop_nh = rns_identity::name_hash::name_hash("lxmf.propagation");
        let delivery_nh = rns_identity::name_hash::name_hash("lxmf.delivery");
        let resp = self
            .query_control_timed(TransportQuery::GetRecentAnnounces)
            .await;
        let Some(TransportQueryResponse::Announces(entries)) = resp else {
            return "unknown";
        };
        classify_propagation_target_name_hashes(
            destination_hex,
            &entries
                .iter()
                .map(|e| (hex::encode(e.dest_hash), e.name_hash))
                .collect::<Vec<_>>(),
            &prop_nh,
            &delivery_nh,
        )
    }

    pub async fn start_propagation_sync(
        self: Arc<Self>,
        destination_hash: &str,
    ) -> Result<(), String> {
        let hash = parse_hash16(destination_hash)?;
        let dest_hex = destination_hash.to_lowercase();
        // Ownership token before the first await: a newer Sync for the same PN supersedes this
        // one, and every pin / abort below must check it (the target hash cannot tell runs apart).
        let Ok(token) = self
            .outbound
            .lock()
            .map(|mut d| d.begin_propagation_sync_owner())
        else {
            return Err("propagation sync unavailable".into());
        };
        let release_claim = || {
            if let Ok(mut driver) = self.outbound.lock() {
                driver.release_propagation_sync_owner(token, hash);
            }
        };
        // Cancel any in-flight sync/emitter before starting a new one.
        self.cancel_propagation_sync().await;
        // Claim the PN Link early so outbound packed deposits defer instead of racing.
        if let Ok(mut driver) = self.outbound.lock() {
            if !driver.owns_propagation_sync(token) {
                return Err("PROPAGATION_SYNC_SUPERSEDED".into());
            }
            if driver.has_inflight_delivery_to(&hash)
                || driver.has_inflight_propagation_link_deposit()
            {
                driver.release_propagation_sync_owner(token, hash);
                tracing::info!(
                    target: "propagation-sync",
                    dest = %dest_hex,
                    "deferring propagation sync — outbound PN deposit already in flight"
                );
                return Err("PROPAGATION_SYNC_OUTBOUND_BUSY".into());
            }
            driver.set_propagation_sync_target(Some(hash));
        }
        // Re-apply persisted PN pubkey before identity wait (announce flood may have evicted it).
        self.rehydrate_propagation_identities_from_persisted();
        // Link proofs are ignored unless the destination pubkey is in known_identities.
        // Resolve identity before Establishing; hard path gate comes after announce settle
        // and before peering PoW (never start Establishing / stamp work without a path).
        let identity_ok = self.ensure_identity_for_direct(&dest_hex).await;
        let identity_known_after = self
            .outbound
            .lock()
            .map(|d| d.identity_known_for(&dest_hex))
            .unwrap_or(false);
        let target_class = self.classify_propagation_sync_target(&dest_hex).await;
        if !identity_ok || !identity_known_after {
            release_claim();
            return Err("PROPAGATION_IDENTITY_UNKNOWN".into());
        }
        // Pin now: the announce settle + path gate below take 10s+, long enough for an
        // announce flood to evict the PN pubkey before LRPROOF validation.
        if let Ok(mut driver) = self.outbound.lock() {
            driver.pin_known_identity_for_propagation_owned(token, &dest_hex);
        }
        // Only hard-reject destinations positively classified as non-PN.
        if target_class == "delivery" || target_class == "other" {
            release_claim();
            return Err("PROPAGATION_TARGET_NOT_PN".into());
        }
        // Fresh LXMF delivery announce so the PN can return LRPROOF (reverse path).
        let announced = self
            .ensure_lxmf_announce_for_propagation_sync(&dest_hex)
            .await;
        if announced {
            tracing::info!(
                target: "propagation-sync",
                dest = %dest_hex,
                settle_ms = PROPAGATION_SYNC_ANNOUNCE_SETTLE.as_millis(),
                "settling after LXMF announce before propagation sync"
            );
            tokio::time::sleep(PROPAGATION_SYNC_ANNOUNCE_SETTLE).await;
        }
        // After settle: bail if an outbound deposit claimed the PN Link.
        let outbound_busy = self
            .outbound
            .lock()
            .map(|d| d.has_inflight_delivery_to(&hash) || d.has_inflight_propagation_link_deposit())
            .unwrap_or(false);
        if outbound_busy {
            release_claim();
            tracing::info!(
                target: "propagation-sync",
                dest = %dest_hex,
                "deferring propagation sync — outbound PN deposit in flight"
            );
            return Err("PROPAGATION_SYNC_OUTBOUND_BUSY".into());
        }
        // Hard path gate after announce settle so RequestPath can benefit from the announce.
        // Do this before peering PoW — nonzero peering_cost stamps are expensive and useless
        // when there is no path (would previously burn CPU then stall into syncTimedOut).
        if let Err(err) = self
            .ensure_propagation_path_or_unknown(&dest_hex, false)
            .await
        {
            // Path gate awaits; only clear if we still own this attempt's latch.
            let hops_at_abort = self.hops_to_destination(&dest_hex).await;
            release_claim();
            tracing::info!(
                target: "propagation-sync",
                dest = %dest_hex,
                hops = ?hops_at_abort,
                "propagation sync aborted — no path to PN"
            );
            return Err(err);
        }
        // Re-read after ensure: RequestPath may have installed a multi-hop route that
        // was absent (None) before the gate — pass that into the download driver.
        let hops = self.hops_to_destination(&dest_hex).await;
        // Pin PN pubkey for the duration of the client `/get` link so announce-flood
        // eviction cannot drop it before LRPROOF validation (see known_identities cap).
        let pin_known = || {
            self.outbound
                .lock()
                .map(|mut d| d.pin_known_identity_for_propagation_owned(token, &dest_hex))
                .unwrap_or(false)
        };
        let still_owner = || {
            self.outbound
                .lock()
                .map(|d| d.owns_propagation_sync(token))
                .unwrap_or(false)
        };
        let mut pinned = pin_known();
        if !pinned && still_owner() {
            self.ensure_identity_for_direct(&dest_hex).await;
            pinned = pin_known();
        }
        if !still_owner() {
            return Err("PROPAGATION_SYNC_SUPERSEDED".into());
        }
        if !pinned {
            // Without the pubkey every LRPROOF is ignored; failover rounds cannot help.
            release_claim();
            tracing::info!(
                target: "propagation-sync",
                dest = %dest_hex,
                hops = ?hops,
                "propagation sync aborted — PN identity unknown before client /get"
            );
            return Err("PROPAGATION_IDENTITY_UNKNOWN".into());
        }
        let local_serving = self.propagation.is_local_serving();
        let (msg_count, msg_bytes) = self.propagation.local_stats();
        tracing::info!(
            target: "propagation-sync",
            dest = %dest_hex,
            path_ok = true,
            hops = ?hops,
            pinned,
            local_serving,
            msg_count,
            msg_bytes,
            "starting remote propagation sync (client /get; peer /offer deferred to host loop)"
        );
        // Fresh cancel token + generation so a prior emitter cannot cancel/clear this run.
        let (cancel, run_id) = {
            let Ok(_lifecycle) = self.propagation.lock_sync_lifecycle() else {
                release_claim();
                return Err("propagation sync unavailable".into());
            };
            let Ok(mut slot) = self.sync_cancel.lock() else {
                release_claim();
                return Err("propagation sync unavailable".into());
            };
            let cancel = Arc::new(AtomicBool::new(false));
            *slot = Arc::clone(&cancel);
            let run_id = self.sync_run_id.fetch_add(1, Ordering::SeqCst) + 1;
            (cancel, run_id)
        };
        // User Sync retrieves inbox mail via client `/get` (Python
        // `request_messages_from_propagation_node`). Peer `/offer` inventory push is
        // owned by the local-host peer loop when serving — running it here with a
        // nonempty messagestore hangs at AwaitingResponse against remotes that are
        // not our peers, and the UI progress bar never Completes.
        let outbound = Arc::clone(&self.outbound);
        let on_terminal: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            if let Ok(mut driver) = outbound.lock() {
                // Guard against clearing a newer Sync for the same PN.
                driver.release_propagation_sync_owner(token, hash);
            }
        });
        if !self.spawn_client_download_driver(
            Some(Arc::clone(&self)),
            hash,
            dest_hex.clone(),
            Arc::clone(&cancel),
            run_id,
            self.event_tx.clone(),
            Some(on_terminal),
            true,
            hops,
        ) {
            // Download did not start — drop our claim only if this run still owns it.
            // Never wipe another owner's latch (overlapping silent `/get` / Sync).
            release_claim();
            // Client `/get` already in flight (host silent retrieve / prior Sync).
            return Err("PROPAGATION_RETRIEVE_BUSY".into());
        }
        Ok(())
    }

    /// Drive the client `/get` download to completion.
    ///
    /// When `emit_ui` is true, emits Sync UI progress over WS. Host-loop retrieves
    /// after peer `/offer` Completes use `emit_ui: false` so they do not stomp the
    /// user's Sync bar.
    ///
    /// Ticks [`PropagationBridge::poll_client_download`] on a short interval,
    /// feeding it the current known-identity map (for link-proof validation) and,
    /// on a terminal Complete, delivering each decoded message through the router
    /// delivery callback — the same path Direct/opportunistic inbound uses, so WS
    /// `lxmf_message`, the recent ring, and renderer catch-up all fire unchanged.
    ///
    /// Returns `false` when the client refuses to start (already active).
    #[allow(clippy::too_many_arguments)] // shared /get driver args mirror spawn_client_download_driver_task
    fn spawn_client_download_driver(
        &self,
        live: Option<Arc<LiveBridge>>,
        pn_hash: [u8; 16],
        pn_hex: String,
        cancel: Arc<AtomicBool>,
        run_id: u64,
        event_tx: broadcast::Sender<String>,
        on_terminal: Option<Arc<dyn Fn() + Send + Sync>>,
        emit_ui: bool,
        initial_path_hops: Option<u8>,
    ) -> bool {
        spawn_client_download_driver_task(
            live,
            Arc::clone(&self.propagation),
            Arc::clone(&self.router),
            Arc::clone(&self.outbound),
            Arc::clone(&self.sync_run_id),
            pn_hash,
            pn_hex,
            cancel,
            run_id,
            event_tx,
            on_terminal,
            emit_ui,
            if emit_ui { "get" } else { "get_post_peer" },
            initial_path_hops,
        )
    }

    /// Drain the in-process (`local-prop`) PN store of our own mail into Chat.
    ///
    /// `local-prop` Sync has no remote link to `/get` against, so we replay the
    /// local node's own list → serve → purge and deliver each decoded message
    /// through the router callback (same ingest as remote retrieval). Returns the
    /// number of messages delivered, or `None` when no drain ran (a stop had already
    /// closed the drain set) or the drain panicked.
    pub async fn drain_local_propagation_inbox(&self) -> Option<usize> {
        let (done, delivered) = tokio::sync::oneshot::channel();
        spawn_local_inbox_drain(
            &self.local_drain_tasks,
            Arc::clone(&self.propagation),
            Arc::clone(&self.router),
            Arc::clone(&self.inbound_lxmf),
            "local",
            Some(done),
        );
        // A caller dropped here (an HTTP timeout) leaves the drain running to delivery.
        // No answer means the stack was already stopping and nothing was drained.
        delivered.await.ok()
    }

    /// The app has these inbound messages (stored, or dropped on purpose). Retire any pending
    /// `local-prop` copies from the local store ([`PropagationBridge::take_local_inbox`]). The
    /// work runs on the drain task set, so a stop waits for the store; this returns at once.
    pub fn acknowledge_inbound_lxmf(&self, message_ids: Vec<[u8; 32]>) {
        if message_ids.is_empty() {
            return;
        }
        let propagation = Arc::clone(&self.propagation);
        self.local_drain_tasks.spawn(async move {
            let confirmed = tokio::task::spawn_blocking(move || {
                propagation.acknowledge_local_inbox(&message_ids)
            })
            .await;
            if let Err(error) = confirmed {
                tracing::error!(
                    target: "propagation-retrieve",
                    error = %error,
                    "local-prop inbox confirmation failed"
                );
            }
        });
    }

    /// `local-prop` Sync. While the messagestore load still holds the node, answer
    /// [`LocalPropagationSync::Loading`] at once (an HTTP caller must not wait out the scan)
    /// and drain our mail once when the load finishes.
    pub async fn sync_local_propagation_inbox(&self) -> LocalPropagationSync {
        match self.propagation.begin_local_inbox_sync() {
            LocalInboxSync::DrainNow => match self.drain_local_propagation_inbox().await {
                Some(delivered) => LocalPropagationSync::Drained(delivered),
                None => LocalPropagationSync::Unavailable,
            },
            LocalInboxSync::Loading { queue_drain } => {
                if queue_drain {
                    let propagation = Arc::clone(&self.propagation);
                    let router = Arc::clone(&self.router);
                    let drains = Arc::clone(&self.local_drain_tasks);
                    let inbound = Arc::clone(&self.inbound_lxmf);
                    // Only the wait is a background task: a stop or restart cancels it before
                    // any mail is touched, instead of keeping this generation's store and
                    // router alive until the scan ends. The drain is handed to
                    // `local_drain_tasks`, which a stop lets finish.
                    self.spawn_background(async move {
                        if propagation.local_inbox_ready_after_load().await {
                            spawn_local_inbox_drain(
                                &drains,
                                propagation,
                                router,
                                inbound,
                                "local_after_load",
                                None,
                            );
                        }
                    });
                }
                LocalPropagationSync::Loading
            }
        }
    }

    /// Resolve identity hashes + peering stamp for a remote LXMF PN `/offer`.
    ///
    /// PNs with peering_cost > 0 reject empty keys (`ErrorInvalidKey`). When cost is 0,
    /// an empty key is valid and we still pass identity hashes for completeness.
    async fn resolve_propagation_peering(
        &self,
        destination_hex: &str,
    ) -> Result<([u8; 16], [u8; 16], f64, Option<Vec<u8>>), String> {
        let pub_key = self
            .outbound
            .lock()
            .ok()
            .and_then(|d| d.public_key_for(destination_hex))
            .ok_or_else(|| "PROPAGATION_IDENTITY_UNKNOWN".to_string())?;
        let peer_identity = Identity::from_public_key(&pub_key)
            .map_err(|e| format!("PROPAGATION_IDENTITY_UNKNOWN: {e}"))?;
        let peer_id = peer_identity.hash;
        let local_id = self.identity.hash;
        let peering_cost = self
            .refresh_pn_announce_costs(destination_hex)
            .await
            .map(|(_, peering)| peering)
            .unwrap_or(lxmf_core::constants::PEERING_COST);
        let max_cost = self
            .pn_hosting_policy
            .lock()
            .ok()
            .map(|p| f64::from(p.max_peering_cost))
            .unwrap_or(lxmf_core::constants::MAX_PEERING_COST);
        if peering_cost > max_cost {
            return Err("PROPAGATION_PEER_COST_EXCEEDS_MAX".into());
        }
        let precomputed = if peering_cost <= 0.0 {
            Some(Vec::new())
        } else {
            let stamp = tokio::task::spawn_blocking(move || {
                let mut peering_id = Vec::with_capacity(32);
                peering_id.extend_from_slice(&peer_id);
                peering_id.extend_from_slice(&local_id);
                let ctl = rns_identity::stamps::StampControl::default();
                lxmf_core::stamper::generate_stamp(
                    &peering_id,
                    peering_cost,
                    lxmf_core::constants::STAMP_WORKBLOCK_EXPAND_ROUNDS_PEERING,
                    &ctl,
                )
                .ok()
                .flatten()
                .map(|(stamp, _)| stamp.to_vec())
            })
            .await
            .map_err(|e| format!("PROPAGATION_PEERING_STAMP_FAILED: {e}"))?
            .ok_or_else(|| "PROPAGATION_PEERING_STAMP_FAILED".to_string())?;
            Some(stamp)
        };
        Ok((local_id, peer_id, peering_cost, precomputed))
    }

    /// Learn PN stamp/peering costs from a recent `lxmf.propagation` announce (lxmd parity).
    /// Returns `(stamp_cost, peering_cost)` when found.
    async fn refresh_pn_announce_costs(&self, destination_hex: &str) -> Option<(f64, f64)> {
        let resp = self
            .query_control_timed(TransportQuery::GetRecentAnnounces)
            .await;
        let TransportQueryResponse::Announces(entries) = resp? else {
            return None;
        };
        let key = destination_hex.to_lowercase();
        for entry in &entries {
            if hex::encode(entry.dest_hash).to_lowercase() != key {
                continue;
            }
            let parsed = entry
                .app_data
                .as_deref()
                .and_then(lxmf_core::handlers::parse_pn_announce_data)?;
            let mut router = self.router.lock().await;
            router.set_stamp_cost(entry.dest_hash, parsed.stamp_cost);
            tracing::info!(
                target: "propagation-sync",
                dest = %key,
                stamp_cost = parsed.stamp_cost,
                peering_cost = parsed.peering_cost,
                "cached PN announce stamp/peering costs"
            );
            return Some((parsed.stamp_cost, parsed.peering_cost));
        }
        None
    }

    pub fn propagation_is_local_serving(&self) -> bool {
        self.propagation.is_local_serving()
    }

    pub async fn wait_propagation_messagestore_loaded(&self) -> Result<(), String> {
        self.propagation.wait_messagestore_loaded().await
    }

    /// True while the local PN messagestore is still loading (serve is deferred until then).
    pub fn propagation_messagestore_load_pending(&self) -> bool {
        self.propagation.messagestore_load_pending()
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // async matches StackHandle propagation cancel API
    pub async fn cancel_propagation_sync(&self) {
        // Invalidate in-flight emitters before flipping cancel / clearing pins.
        // Hold lifecycle so emitter check+effect cannot race this generation bump.
        // Drop the std MutexGuard before awaiting the router (axum Handler requires Send).
        let pending = {
            let _lifecycle = self.propagation.lock_sync_lifecycle().ok();
            self.sync_run_id.fetch_add(1, Ordering::SeqCst);
            if let Ok(slot) = self.sync_cancel.lock() {
                slot.store(true, Ordering::SeqCst);
            }
            self.propagation.cancel_sync();
            let pending = self.propagation.cancel_client_download();
            self.propagation.clear_pending_post_peer_get();
            if let Ok(mut driver) = self.outbound.lock() {
                driver.clear_propagation_identity_pins();
                driver.set_propagation_sync_target(None);
            }
            pending
        };
        if !pending.is_empty() {
            let router = self.router.lock().await;
            deliver_client_download_messages(&router, &pending);
        }
    }

    pub async fn set_outbound_propagation_node(&self, destination_hash: Option<&str>) {
        let hash = destination_hash.and_then(lxmf_outbound::parse_propagation_hash);
        let mut router = self.router.lock().await;
        if let Ok(mut driver) = self.outbound.lock() {
            driver.set_propagation_node(&mut router, hash);
        }
        drop(router);
        if let Some(hex) = destination_hash {
            let _ = self.refresh_pn_announce_costs(hex).await;
        }
    }

    /// Rebuild Direct→PN cascade candidate list from persisted propagation rows.
    ///
    /// Propagation mode `Off` yields an empty list, so Direct failures never deposit on a
    /// remote PN or the local inbox.
    pub async fn refresh_pn_cascade_candidates(&self) {
        rebuild_pn_cascade_candidates(
            &self.persisted,
            &self.discovered_propagation,
            &self.outbound,
            &self.pn_hosting_policy,
        )
        .await;
    }

    pub async fn fetch_interfaces(&self) -> Result<Vec<InterfaceRow>, String> {
        let config_rows =
            super::config::interfaces_from_config_dir(&self.config_dir).unwrap_or_default();
        let resp = self
            .query_control_timed(TransportQuery::GetInterfaceStats)
            .await;
        let Some(TransportQueryResponse::InterfaceStats(stats)) = resp else {
            tracing::debug!("live fetch_interfaces unavailable, using config rows");
            let mut rows = config_rows;
            super::ble::attach_ble_rnode_host_rssi(&mut rows);
            return Ok(rows);
        };
        let live_rows: Vec<InterfaceRow> = stats
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let (tx_queue_used, tx_queue_max) =
                    live_interface_tx_queue_fields(s.online, s.tx_queue_used, s.tx_queue_max);
                InterfaceRow {
                    id: format!("rns-{i}"),
                    name: s.name.clone(),
                    iface_type: s.mode.clone(),
                    enabled: s.online,
                    status: if s.online { "up" } else { "down" }.into(),
                    host: None,
                    port: None,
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
                    runtime_mode: live_interface_runtime_mode_if_online(s.online, &s.mode),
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
                    tx_queue_used,
                    tx_queue_max,
                    protocol_violations: if s.online {
                        Some(s.protocol_violations)
                    } else {
                        None
                    },
                    ifac_violations: if s.online {
                        Some(s.ifac_violations)
                    } else {
                        None
                    },
                    packet_filter_hits: if s.online {
                        Some(s.packet_filter_hits)
                    } else {
                        None
                    },
                    tx_dropped_bytes: if s.online {
                        Some(s.tx_dropped_bytes)
                    } else {
                        None
                    },
                    host_rssi: None,
                    extra_config: std::collections::HashMap::new(),
                }
            })
            .collect();
        let mut merged = merge_live_interfaces_with_config(&config_rows, live_rows);
        super::ble::attach_ble_rnode_host_rssi(&mut merged);
        Ok(merged)
    }

    /// Snapshot of LXMF / Nomad announce display names (labels only — not contacts).
    pub fn display_name_snapshot(&self) -> HashMap<String, String> {
        self.display_name_cache
            .lock()
            .map(|cache| cache.clone())
            .unwrap_or_default()
    }

    /// Local identity public key as 128 lowercase hex (X25519 ∥ Ed25519).
    pub fn identity_public_key_hex(&self) -> String {
        hex::encode(self.identity.get_public_key())
    }

    /// Register a peer destination public key for Direct LXMF / Columba QR import.
    pub fn register_known_identity(
        &self,
        destination_hash: &str,
        public_key: [u8; 64],
    ) -> Result<(), String> {
        let mut driver = self
            .outbound
            .lock()
            .map_err(|_| "outbound driver lock poisoned".to_string())?;
        driver.register_identity_key(destination_hash, public_key);
        Ok(())
    }

    /// Fetch path-table peers. When `force` is false and the maintenance cache is
    /// fresher than [`PATH_PEER_CACHE_TTL`], return that snapshot (avoids a second
    /// GetPathTable on every automatic poll).
    pub async fn fetch_peers(&self, force: bool) -> Result<Vec<PeerRow>, String> {
        if !force
            && let (Ok(cache), Ok(at)) = (
                self.path_peer_cache.lock(),
                self.path_peer_cache_fetched_at.lock(),
            )
            && let Some(fetched_at) = *at
            && fetched_at.elapsed() < PATH_PEER_CACHE_TTL
            && !cache.is_empty()
        {
            return Ok(cache.clone());
        }
        let resp = self.query_control_timed(TransportQuery::GetPathTable).await;
        let Some(TransportQueryResponse::PathTable(entries)) = resp else {
            return Err("path table query timed out or unavailable".into());
        };
        if let Ok(mut cache) = self.peer_via_cache.lock() {
            cache.clear();
            for entry in &entries {
                let key = hex::encode(entry.hash);
                cache.insert(key, entry.interface.clone());
            }
        }
        let name_lookup = self
            .display_name_cache
            .lock()
            .ok()
            .map(|c| c.clone())
            .unwrap_or_default();
        let pubkey_lookup = self
            .outbound
            .lock()
            .ok()
            .map(|d| {
                // Collect known keys once per fetch to avoid locking per peer.
                entries
                    .iter()
                    .filter_map(|e| {
                        let destination_hash = hex::encode(e.hash);
                        d.public_key_for(&destination_hash)
                            .map(|pk| (destination_hash, hex::encode(pk)))
                    })
                    .collect::<HashMap<_, _>>()
            })
            .unwrap_or_default();
        let peers: Vec<PeerRow> = entries
            .iter()
            .map(|e| {
                let destination_hash = hex::encode(e.hash);
                let display_name = name_lookup.get(&destination_hash).cloned();
                let public_key = pubkey_lookup.get(&destination_hash).cloned();
                PeerRow {
                    destination_hash,
                    display_name,
                    hops: Some(e.hops),
                    last_seen: Some(e.timestamp as u64),
                    interface: Some(e.interface.clone()),
                    path_hash: e.via.map(hex::encode),
                    via_hash: e.via.map(hex::encode),
                    public_key,
                }
            })
            .collect();
        if let Ok(mut cache) = self.path_peer_cache.lock() {
            *cache = peers.clone();
        }
        if let Ok(mut at) = self.path_peer_cache_fetched_at.lock() {
            *at = Some(Instant::now());
        }
        Ok(peers)
    }

    pub async fn request_path(&self, hash: &str) -> Result<(), String> {
        let dest = parse_hash16(hash)?;
        self.handle
            .transport_tx
            .send(TransportMessage::RequestPath {
                destination_hash: dest,
            })
            .await
            .map_err(|e| e.to_string())
    }

    /// Drop any cached route, then RequestPath so path ranking can move off stale TCP slots.
    pub async fn request_path_force(&self, hash: &str) -> Result<(), String> {
        let dest = parse_hash16(hash)?;
        let _ = self
            .query_control_timed(TransportQuery::DropPath { dest })
            .await;
        if let Ok(mut driver) = self.outbound.lock() {
            driver.clear_path_to(hash);
        }
        if let Ok(mut cache) = self.peer_via_cache.lock() {
            cache.remove(&hash.to_lowercase());
        }
        let _ = self.refresh_outbound_path_table().await;
        self.request_path(hash).await
    }

    /// Drop every cached route: transport path table plus the local path caches.
    ///
    /// Deliberately does not call `refresh_outbound_path_table()` — the table must stay
    /// empty until announces repopulate it. Local caches are cleared even when the
    /// control query times out, since the transport-side drop may still have applied.
    pub async fn drop_path_table(&self) -> Result<i64, String> {
        let resp = self
            .query_control_timed(TransportQuery::DropPathTable)
            .await;
        let cleared = cleared_count_from_drop_path_table(resp);
        if let Ok(mut driver) = self.outbound.lock() {
            driver.clear_all_paths();
        }
        if let Ok(mut cache) = self.peer_via_cache.lock() {
            cache.clear();
        }
        cleared
    }

    /// Drop transport routes learned through `iface_name`; returns next hops dropped.
    ///
    /// Called when an interface is disabled or deleted: every route whose next hop was
    /// reachable only through it is now dead, but RNS keeps the entry until a delivery
    /// attempt fails — which is what makes a stale via survive an interface toggle.
    /// Local caches are cleared even when a control query times out, since the
    /// transport-side drop may still have applied.
    pub async fn drop_routes_for_interface(&self, iface_name: &str, vias: &[String]) -> usize {
        let mut dropped = 0usize;
        for via_hex in vias {
            let Ok(next_hop) = parse_hash16(via_hex) else {
                continue;
            };
            if self
                .query_control_timed(TransportQuery::DropAllVia { next_hop })
                .await
                .is_none()
            {
                tracing::debug!(
                    iface = %iface_name,
                    via = %via_hex,
                    "drop_routes_for_interface: DropAllVia timed out or failed"
                );
                continue;
            }
            dropped += 1;
        }
        let stale_dests: Vec<String> = match self.peer_via_cache.lock() {
            Ok(mut cache) => {
                let dests: Vec<String> = cache
                    .iter()
                    .filter(|(_, name)| name.eq_ignore_ascii_case(iface_name))
                    .map(|(dest, _)| dest.clone())
                    .collect();
                for dest in &dests {
                    cache.remove(dest);
                }
                dests
            }
            Err(_) => Vec::new(),
        };
        // `DropAllVia` only reaches destinations behind a next hop. A direct neighbour on
        // this interface has no via, so without an explicit `DropPath` the transport keeps
        // the route and the next maintenance tick reinstalls it into `peer_via_cache`.
        for dest in &stale_dests {
            let Ok(dest_hash) = parse_hash16(dest) else {
                continue;
            };
            if self
                .query_control_timed(TransportQuery::DropPath { dest: dest_hash })
                .await
                .is_none()
            {
                tracing::debug!(
                    iface = %iface_name,
                    dest = %dest,
                    "drop_routes_for_interface: DropPath timed out or failed"
                );
            }
        }
        if let Ok(mut driver) = self.outbound.lock() {
            for dest in &stale_dests {
                driver.clear_path_to(dest);
            }
        }
        // The maintained path-table snapshot backs `fetch_peers(false)` and
        // `live_path_fields_for_destination`, so it must not keep serving a route on an
        // interface that is gone. Identity fields stay; the route clears as one unit.
        if let Ok(mut cache) = self.path_peer_cache.lock() {
            for peer in cache.iter_mut() {
                let learned_here = peer
                    .interface
                    .as_deref()
                    .is_some_and(|name| name.eq_ignore_ascii_case(iface_name));
                if !learned_here {
                    continue;
                }
                peer.interface = None;
                peer.path_hash = None;
                peer.via_hash = None;
                peer.hops = None;
            }
        }
        dropped
    }

    pub async fn probe_peer(&self, hash: &str) -> Result<serde_json::Value, String> {
        let dest = parse_hash16(hash)?;
        match self
            .handle
            .await_path(dest, std::time::Duration::from_secs(8))
            .await
        {
            Ok(hops) => Ok(serde_json::json!({ "ok": true, "hops": hops })),
            Err(e) => Ok(serde_json::json!({ "ok": false, "error": format!("{e:?}") })),
        }
    }

    /// Apply the global path-medium preference; returns destinations rerouted.
    pub async fn apply_path_medium_preference(
        &self,
        preference: PathMediumPreferenceSetting,
    ) -> Result<i64, String> {
        let resp = self
            .query_control_timed(TransportQuery::SetPathMediumPreference {
                preference: path_medium::to_transport_preference(preference),
            })
            .await;
        match resp {
            Some(TransportQueryResponse::IntResult(rerouted)) => Ok(rerouted),
            _ => Err("path_medium_preference_apply_failed".into()),
        }
    }

    /// Pin (or unpin with `None`) one destination to a medium; returns whether the active route moved.
    pub async fn apply_peer_medium_pin(
        &self,
        hash: &str,
        pin: Option<PathMediumSetting>,
    ) -> Result<bool, String> {
        let dest = parse_hash16(hash)?;
        let resp = self
            .query_control_timed(TransportQuery::SetPeerMediumPin {
                dest,
                pin: pin.map(path_medium::to_transport_medium),
            })
            .await;
        match resp {
            Some(TransportQueryResponse::BoolResult(moved)) => Ok(moved),
            _ => Err("peer_medium_pin_apply_failed".into()),
        }
    }

    /// Ranked path slots for `hash` (active first) plus the preference the transport applies there.
    pub async fn path_slots(
        &self,
        hash: &str,
    ) -> Result<(Vec<serde_json::Value>, PathMediumPreferenceSetting), String> {
        let dest = parse_hash16(hash)?;
        let resp = self
            .query_control_timed(TransportQuery::GetPathSlots { dest })
            .await;
        let Some(TransportQueryResponse::PathSlots(entry)) = resp else {
            return Err("path_slots_query_failed".into());
        };
        let paths = entry
            .slots
            .iter()
            .map(|slot| {
                serde_json::json!({
                    "active": slot.active,
                    "hops": slot.hops,
                    "via_hash": slot.via.map(hex::encode),
                    "interface": slot.interface,
                    "interface_id": slot.interface_id,
                    "medium": slot.medium.as_str(),
                    "timestamp": slot.timestamp,
                    "expires": slot.expires,
                    "expired": slot.expired,
                })
            })
            .collect();
        Ok((
            paths,
            path_medium::from_transport_preference(entry.preference),
        ))
    }

    pub async fn send_lxmf(&self, req: &LxmfSendRequest) -> Result<serde_json::Value, String> {
        let dest = parse_hash16(&req.destination_hash)?;
        let (mut has_path, mut identity_known) = self
            .outbound
            .lock()
            .map(|d| {
                (
                    d.has_path_to(&req.destination_hash),
                    d.identity_known_for(&req.destination_hash),
                )
            })
            .unwrap_or((false, false));

        let preferred_pn_hash = {
            let mut router = self.router.lock().await;
            if let Ok(driver) = self.outbound.lock() {
                driver.ensure_router_pn_for_dispatch(&mut router);
            }
            router.outbound_propagation_node.map(hex::encode)
        };
        let preferred_pn_set = preferred_pn_hash.is_some();
        // Ensure preferred PN stamp cost is cached before any Direct→Propagated fallback pack.
        if let Some(ref pn_hex) = preferred_pn_hash {
            let _ = self.refresh_pn_announce_costs(pn_hex).await;
        }

        // Prefer Direct when a path can be discovered — do not immediately park on
        // the preferred PN just because the local path table was empty at click time.
        if !has_path {
            has_path = self
                .ensure_path_for_direct(&req.destination_hash, false)
                .await;
        }
        // Path alone is not enough for Direct (LRPROOF needs pubkey). Learn it from
        // recent announces / path responses before deciding Propagated.
        if has_path && !identity_known {
            identity_known = self.ensure_identity_for_direct(&req.destination_hash).await;
        }

        let delivery_method =
            match lxmf_outbound::choose_lxmf_send_route(has_path, identity_known, preferred_pn_set)
            {
                lxmf_outbound::LxmfSendRoute::Direct => DeliveryMethod::Direct,
                lxmf_outbound::LxmfSendRoute::Propagated => DeliveryMethod::Propagated,
                lxmf_outbound::LxmfSendRoute::NoPropagationNode => {
                    return Ok(serde_json::json!({
                        "ok": false,
                        "error": "no_propagation_node",
                        "destination_hash": req.destination_hash,
                    }));
                }
            };
        let mut delivery_method_str = match delivery_method {
            DeliveryMethod::Direct => "direct",
            DeliveryMethod::Propagated => "propagated",
            DeliveryMethod::Opportunistic => "opportunistic",
            DeliveryMethod::Paper => "paper",
        };

        let ifaces = self.fetch_interfaces().await.unwrap_or_default();
        let egress_via = self.resolve_lxmf_egress_via(
            &ifaces,
            &req.destination_hash,
            delivery_method,
            preferred_pn_hash.as_deref(),
        );

        let send_started_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let reply_to = parse_optional_reply_to_hash(req.reply_to_hash.as_deref());
        let reply_quote = req
            .reply_preview_text
            .as_deref()
            .map(str::trim)
            .filter(|q| !q.is_empty());
        let mut media = decode_outbound_attachments(req)?;
        media.audio = decode_lxmf_audio_request(req.audio.as_ref())?;
        let content = if req.text.trim().is_empty() && media.audio.is_some() {
            "[voice:0]".to_string()
        } else if req.text.trim().is_empty() {
            outbound_attachment_marker_text(&media).unwrap_or_else(|| req.text.clone())
        } else {
            req.text.clone()
        };
        let (msg, message_hash_hex) = self.prepare_signed_outbound_lxmf_with_media(
            dest,
            "",
            &content,
            delivery_method,
            reply_to,
            reply_quote,
            &media,
        )?;
        // Echo metadata only (no bytes): the renderer already holds the outbound file.
        let attachment_echo = if media.has_files_or_image() {
            attachment_json_from_message(&msg).map(strip_attachment_echo_bytes)
        } else {
            None
        };
        let mut router = self.router.lock().await;
        let msg_id = msg.message_id();
        if delivery_method == DeliveryMethod::Propagated
            && let Ok(mut driver) = self.outbound.lock()
        {
            driver.ensure_router_pn_for_dispatch(&mut router);
            if let Some(pn_hash) = router.outbound_propagation_node {
                delivery_method_str = driver.register_initial_propagated_target(msg_id, pn_hash);
            }
        }
        if let Err(e) = router.try_send(msg) {
            if delivery_method == DeliveryMethod::Propagated
                && let Ok(mut driver) = self.outbound.lock()
            {
                driver.clear_propagated_target(msg_id);
            }
            return Err(format!("lxmf send: {e:?}"));
        }

        let ts_ms = (std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
            * 1000) as i64;
        let reply_to_hash_echo = reply_to
            .map(hex::encode)
            .or_else(|| req.reply_to_hash.clone());
        let mut payload = serde_json::json!({
            "sender_hash": self.lxmf_hash_hex,
            "sender_name": self.display_name,
            "text": content,
            "timestamp": ts_ms,
            "to_hash": req.destination_hash,
            "reply_to_hash": reply_to_hash_echo,
            "reply_to_id": req.reply_to_id,
            "direction": "outbound",
            "delivery_method": delivery_method_str,
            "sent_via": egress_via,
            "received_via": egress_via,
            "delivery_status": "sending",
            "message_hash": message_hash_hex.clone(),
        });
        if let Some(quote) = reply_quote
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert(
                "reply_preview_text".into(),
                serde_json::Value::String(quote.to_string()),
            );
        }
        if let Some(ref bytes) = media.audio
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("audio".into(), audio_json_from_bytes(AM_OPUS_OGG, bytes));
        }
        if let Some(attachment) = attachment_echo
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("attachment".into(), attachment);
        }

        let send_retains = if let Ok(mut driver) = self.outbound.lock() {
            driver.process_tick(&mut router, &self.event_tx);
            lxmf_outbound::LxmfOutboundDriver::take_destination_retains(&mut router)
        } else {
            Vec::new()
        };
        drop(router);
        if !send_retains.is_empty() {
            apply_destination_retains(&self.handle, send_retains).await;
        }

        self.schedule_egress_tap_upgrade(
            message_hash_hex.clone(),
            req.destination_hash.clone(),
            preferred_pn_hash,
            egress_via.clone(),
            ifaces,
            send_started_ms,
        );

        Ok(serde_json::json!({
            "ok": true,
            "destination_hash": req.destination_hash,
            "text": content,
            "delivery_method": delivery_method_str,
            "sent_via": egress_via,
            "delivery_status": "queued",
            "message": payload
        }))
    }

    /// Cancel a pending outbound LXMF message (router queue and/or Direct link session) and
    /// emit terminal `lxmf_outbound_status` `failed` / `error: "cancelled"`.
    ///
    /// Returns `{ ok: true, cancelled: false }` when the message already left the router
    /// (delivered / failed) so the renderer can reconcile without a false error.
    pub async fn cancel_outbound_message(
        &self,
        message_hash_hex: &str,
    ) -> Result<serde_json::Value, String> {
        let hash = parse_hash32(message_hash_hex)?;
        let router_cancelled = {
            let mut router = self.router.lock().await;
            router.cancel_outbound(&hash)
        };
        let link_cancelled = self
            .outbound
            .lock()
            .map(|mut d| d.cancel_message(&hash))
            .unwrap_or(false);
        let cancelled = router_cancelled || link_cancelled;
        if cancelled {
            lxmf_outbound::emit_outbound_cancelled(&self.event_tx, &hex::encode(hash));
        }
        Ok(serde_json::json!({
            "ok": true,
            "cancelled": cancelled,
            "message_hash": hex::encode(hash),
        }))
    }

    /// Router outbound progress for `message_hash_hex` (`progress: null` when not pending).
    pub async fn outbound_message_progress(
        &self,
        message_hash_hex: &str,
    ) -> Result<serde_json::Value, String> {
        let hash = parse_hash32(message_hash_hex)?;
        let progress = {
            let router = self.router.lock().await;
            router.get_outbound_progress(&hash)
        };
        Ok(serde_json::json!({
            "ok": true,
            "message_hash": hex::encode(hash),
            "progress": progress,
        }))
    }

    /// Encode a signed LXMF message as an encrypted `lxm://` paper URI (no network send).
    pub async fn create_lxmf_paper(
        &self,
        req: &LxmfSendRequest,
    ) -> Result<serde_json::Value, String> {
        let dest = parse_hash16(&req.destination_hash)?;
        let mut identity_known = self
            .outbound
            .lock()
            .map(|d| d.identity_known_for(&req.destination_hash))
            .unwrap_or(false);
        if !identity_known {
            identity_known = self.ensure_identity_for_direct(&req.destination_hash).await;
        }
        if !identity_known {
            return Ok(serde_json::json!({
                "ok": false,
                "error": "identity_unknown",
                "destination_hash": req.destination_hash,
            }));
        }

        let reply_to = parse_optional_reply_to_hash(req.reply_to_hash.as_deref());
        let reply_quote = req
            .reply_preview_text
            .as_deref()
            .map(str::trim)
            .filter(|q| !q.is_empty());
        let (msg, message_hash_hex) = self.prepare_signed_outbound_lxmf(
            dest,
            "",
            &req.text,
            DeliveryMethod::Paper,
            reply_to,
            reply_quote,
        )?;

        let dest_hex = req.destination_hash.to_lowercase();
        let uri_result = {
            let driver = self
                .outbound
                .lock()
                .map_err(|_| "outbound lock poisoned".to_string())?;
            msg.to_paper_uri(|plaintext| {
                driver
                    .encrypt_for_destination(&dest_hex, plaintext)
                    .ok_or_else(|| {
                        lxmf_core::message::MessageError::PackFailed(format!(
                            "no identity key for destination {dest_hex}"
                        ))
                    })
            })
        };
        let uri = match uri_result {
            Ok(uri) => uri,
            Err(lxmf_core::message::MessageError::PackFailed(ref s))
                if s.contains("exceeds maximum size") =>
            {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "paper_too_large",
                }));
            }
            Err(lxmf_core::message::MessageError::PackFailed(ref s))
                if s.contains("no identity key") =>
            {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "identity_unknown",
                    "destination_hash": req.destination_hash,
                }));
            }
            Err(_other) => {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "internal_error",
                }));
            }
        };

        let ts_ms = (std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
            * 1000) as i64;
        let reply_to_hash_echo = reply_to
            .map(hex::encode)
            .or_else(|| req.reply_to_hash.clone());
        let mut payload = serde_json::json!({
            "sender_hash": self.lxmf_hash_hex,
            "sender_name": self.display_name,
            "text": req.text,
            "timestamp": ts_ms,
            "to_hash": req.destination_hash,
            "reply_to_hash": reply_to_hash_echo,
            "reply_to_id": req.reply_to_id,
            "direction": "outbound",
            "delivery_method": "paper",
            "sent_via": "paper",
            "received_via": "paper",
            "delivery_status": "delivered",
            "message_hash": message_hash_hex.clone(),
        });
        if let Some(quote) = reply_quote
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert(
                "reply_preview_text".into(),
                serde_json::Value::String(quote.to_string()),
            );
        }

        Ok(serde_json::json!({
            "ok": true,
            "uri": uri,
            "message_hash": message_hash_hex,
            "delivery_method": "paper",
            "message": payload,
        }))
    }

    /// Decrypt an `lxm://` paper URI with the local identity and deliver as inbound LXMF.
    pub async fn ingest_lxmf_paper(&self, uri: &str) -> Result<serde_json::Value, String> {
        // PAPER_MDU ciphertext bound + dest hash + base64url overhead; reject before router lock.
        const MAX_PAPER_URI_CHARS: usize = 16_384;
        let trimmed = uri.trim();
        if trimmed.is_empty() {
            return Ok(serde_json::json!({
                "ok": false,
                "error": "invalid_uri",
            }));
        }
        if trimmed.len() > MAX_PAPER_URI_CHARS {
            return Ok(serde_json::json!({
                "ok": false,
                "error": "paper_too_large",
            }));
        }

        let identity = self.identity.clone();
        let mut router = self.router.lock().await;
        let ingest = match router.ingest_lxm_uri(trimmed, false, |ciphertext| {
            identity
                .decrypt(ciphertext, None, false)
                .map_err(|_| lxmf_core::message::MessageError::PackFailed("decrypt".into()))
        }) {
            Ok(ingest) => ingest,
            Err(
                lxmf_core::message::MessageError::InvalidUri(_)
                | lxmf_core::message::MessageError::TooShort(_),
            ) => {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "invalid_uri",
                }));
            }
            Err(lxmf_core::message::MessageError::PackFailed(ref s)) if s == "decrypt" => {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "decrypt_failed",
                }));
            }
            Err(_) => {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "internal_error",
                }));
            }
        };
        let lxmf_core::router::PaperIngest::Delivered(message) = ingest else {
            return Ok(serde_json::json!({
                "ok": false,
                "error": "duplicate",
            }));
        };

        let sender_hex = hex::encode(message.source_hash());
        let inbound_sender_name = self
            .display_name_cache
            .lock()
            .ok()
            .map(|cache| resolve_inbound_sender_name_map(&cache, &sender_hex))
            .unwrap_or_else(|| sender_hex.get(..12).unwrap_or(&sender_hex).to_string());
        let payload = lxmf_payload_from_message(
            &message,
            &self.lxmf_hash_hex,
            &self.display_name,
            Some("paper"),
            None,
            "inbound",
            Some(&inbound_sender_name),
        );
        Ok(serde_json::json!({
            "ok": true,
            "message": payload,
        }))
    }

    pub async fn apply_interfaces(&self, stack: &StackHandle) -> Result<(), String> {
        let interfaces = stack.list_interfaces().await;
        if let Ok(mut current) = self.reception_interfaces.lock() {
            refresh_ble_peer_reception_interfaces(&mut current, &interfaces);
        }
        tracing::info!(
            count = interfaces.len(),
            "apply_interfaces: syncing {} interface(s) from config",
            interfaces.len()
        );
        if let Ok(mut driver) = self.outbound.lock() {
            driver.update_interfaces(interfaces.clone());
        }
        self.sync_ble_peer_interfaces(&interfaces).await
    }

    #[cfg(feature = "rns-ble")]
    pub(crate) async fn sync_ble_peer_interfaces(
        &self,
        interfaces: &[InterfaceRow],
    ) -> Result<(), String> {
        let desired: HashMap<String, &InterfaceRow> = interfaces
            .iter()
            .filter(|i| i.iface_type == "ble_peer" && i.enabled)
            .map(|i| (i.id.clone(), i))
            .collect();

        let to_remove: Vec<String> = {
            let state = self.ble_peer_state.lock().await;
            state
                .spawned
                .keys()
                .filter(|id| !desired.contains_key(*id))
                .cloned()
                .collect()
        };

        for id in to_remove {
            self.teardown_ble_peer_by_config_id(&id).await;
        }

        for (id, row) in desired {
            let already = self.ble_peer_state.lock().await.spawned.contains_key(&id);
            if already {
                continue;
            }
            match self.spawn_ble_peer_for_row(row).await {
                Ok(runtime_id) => {
                    self.ble_peer_state
                        .lock()
                        .await
                        .spawned
                        .insert(id.clone(), runtime_id);
                    self.emit_event(
                        "interface.state",
                        serde_json::json!({ "id": id, "action": "ble_peer_spawned" }),
                    );
                }
                Err(e) => {
                    tracing::warn!(interface_id = %id, error = %e, "BLE Peer spawn failed");
                    self.emit_event(
                        "interface.state",
                        serde_json::json!({ "id": id, "action": "ble_peer_failed", "error": e }),
                    );
                }
            }
        }

        Ok(())
    }

    #[cfg(not(feature = "rns-ble"))]
    async fn sync_ble_peer_interfaces(&self, _interfaces: &[InterfaceRow]) -> Result<(), String> {
        Ok(())
    }

    #[cfg(feature = "rns-ble")]
    async fn spawn_ble_peer_for_row(&self, row: &InterfaceRow) -> Result<u64, String> {
        let identity_hash = self.identity.hash.to_vec();
        let foreground_wake = { self.ble_peer_state.lock().await.foreground_wake.clone() };
        reticulum::spawn_ble_peer_runtime(
            &self.handle,
            &row.name,
            identity_hash,
            None,
            foreground_wake,
            row.seed_addresses.clone(),
        )
        .await
    }

    #[cfg(feature = "rns-ble")]
    async fn teardown_ble_peer_by_config_id(&self, config_id: &str) {
        let runtime_id = {
            let mut state = self.ble_peer_state.lock().await;
            state.spawned.remove(config_id)
        };
        if let Some(runtime_id) = runtime_id {
            reticulum::teardown_ble_peer_interface(&self.handle, runtime_id).await;
            self.emit_event(
                "interface.state",
                serde_json::json!({ "id": config_id, "action": "ble_peer_stopped" }),
            );
        }
    }

    #[allow(clippy::needless_pass_by_value)] // payload is moved into the broadcast frame
    fn emit_event(&self, event_type: &str, payload: serde_json::Value) {
        let msg = serde_json::json!({ "type": event_type, "payload": payload });
        let _ = self.event_tx.send(msg.to_string());
    }

    /// Progress for Nomad page/file Link attempts (renderer loading status).
    fn emit_nomad_page_progress(
        &self,
        dest_hash: &str,
        path: &str,
        phase: &str,
        request_id: Option<&str>,
        mut payload: serde_json::Value,
    ) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "destination_hash".into(),
                serde_json::json!(dest_hash.to_lowercase()),
            );
            obj.insert("path".into(), serde_json::json!(path));
            obj.insert("phase".into(), serde_json::json!(phase));
            if let Some(id) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
                obj.insert("request_id".into(), serde_json::json!(id));
            }
        }
        self.emit_event("nomad.page_progress", payload);
    }
}

pub(super) fn lxmf_payload_from_message(
    msg: &LxMessage,
    self_lxmf_hash: &str,
    self_name: &str,
    received_via: Option<&str>,
    sent_via: Option<&str>,
    direction: &str,
    inbound_sender_name: Option<&str>,
) -> serde_json::Value {
    let sender_hex = hex::encode(msg.source_hash());
    let to_hex = hex::encode(msg.destination_hash());
    let is_outbound = direction == "outbound";
    let sender_hash = if is_outbound {
        self_lxmf_hash
    } else {
        sender_hex.as_str()
    };
    let sender_name = if is_outbound {
        self_name.to_string()
    } else {
        inbound_sender_name
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| sender_hex.get(..12).unwrap_or(&sender_hex).to_string())
    };
    let message_hash = hex::encode(msg.message_id());
    let ts_ms = (msg.timestamp() * 1000.0) as i64;
    let mut payload = serde_json::json!({
        "sender_hash": sender_hash,
        "sender_name": sender_name,
        "text": msg.content_text(),
        "timestamp": ts_ms,
        "to_hash": to_hex,
        "direction": direction,
        "message_hash": message_hash,
        "delivery_method": match msg.method {
            DeliveryMethod::Direct => "direct",
            DeliveryMethod::Propagated => "propagated",
            DeliveryMethod::Opportunistic => "opportunistic",
            DeliveryMethod::Paper => "paper",
        },
    });
    if let Some(via) = received_via
        && let Some(obj) = payload.as_object_mut()
    {
        obj.insert("received_via".into(), serde_json::Value::String(via.into()));
    }
    if let Some(via) = sent_via
        && let Some(obj) = payload.as_object_mut()
    {
        obj.insert("sent_via".into(), serde_json::Value::String(via.into()));
    }
    if let Some(attachment) = attachment_json_from_message(msg)
        && let Some(obj) = payload.as_object_mut()
    {
        if let Some(text) = attachment
            .get("file_name")
            .and_then(|n| n.as_str())
            .zip(attachment.get("mime_type").and_then(|m| m.as_str()))
        {
            obj.insert(
                "text".into(),
                serde_json::Value::String(format!("[file:{}:{}]", text.0, text.1)),
            );
        }
        obj.insert("attachment".into(), attachment);
    }
    if let Some(audio) = audio_json_from_message(msg)
        && let Some(obj) = payload.as_object_mut()
    {
        let text_empty = obj
            .get("text")
            .and_then(|t| t.as_str())
            .is_none_or(|t| t.trim().is_empty());
        if text_empty {
            obj.insert("text".into(), serde_json::Value::String("[voice:0]".into()));
        }
        obj.insert("audio".into(), audio);
    }
    if let Some(icon) = icon_appearance_json_from_message(msg)
        && let Some(obj) = payload.as_object_mut()
    {
        obj.insert("icon_appearance".into(), icon);
    }
    // A structured reaction (0x40) wins over a reply (0x30) for tapback classification:
    // renderer ingest keys off `reaction_target`, so we must not also emit `reply_to_hash`
    // (which would render a reply bubble). When 0x40 is absent, reply/plain paths are
    // unchanged.
    if let Some(reaction) = reaction_fields_from_message(msg) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "reaction_target".into(),
                serde_json::Value::String(reaction.reaction_target),
            );
            // Fall back to the field emoji only when the message content is empty,
            // so peers that carry the emoji solely in 0x40 still show it.
            let text_empty = obj
                .get("text")
                .and_then(|t| t.as_str())
                .map(|t| t.trim().is_empty())
                .unwrap_or(true);
            if text_empty && let Some(emoji) = reaction.emoji {
                obj.insert("text".into(), serde_json::Value::String(emoji));
            }
        }
    } else if let Some(reply) = reply_fields_from_message(msg)
        && let Some(obj) = payload.as_object_mut()
    {
        obj.insert(
            "reply_to_hash".into(),
            serde_json::Value::String(reply.reply_to_hash),
        );
        if let Some(quote) = reply.reply_preview_text {
            obj.insert(
                "reply_preview_text".into(),
                serde_json::Value::String(quote),
            );
        }
    }
    payload
}

struct LxmfReplyFields {
    reply_to_hash: String,
    reply_preview_text: Option<String>,
}

/// Truncate UTF-8 quote text for LXMF `FIELD_REPLY_QUOTE` (encoder + decoder).
fn truncate_reply_quote(quote: &str) -> Option<String> {
    let trimmed = quote.trim();
    if trimmed.is_empty() {
        return None;
    }
    let truncated: String = trimmed.chars().take(REPLY_QUOTE_MAX_CHARS).collect();
    if truncated.is_empty() {
        None
    } else {
        Some(truncated)
    }
}

/// Stamp reply fields before `sign()` so they are covered by the message hash.
fn apply_reply_fields(
    msg: &mut LxMessageDraft,
    reply_to: Option<[u8; 32]>,
    reply_quote: Option<&str>,
) -> Result<(), String> {
    let Some(parent_id) = reply_to else {
        return Ok(());
    };
    msg.set_field(FIELD_REPLY_TO, parent_id.to_vec())
        .map_err(|e| format!("lxmf set_field reply_to: {e:?}"))?;
    if let Some(quote) = reply_quote.and_then(truncate_reply_quote) {
        msg.set_field(FIELD_REPLY_QUOTE, quote.as_bytes().to_vec())
            .map_err(|e| format!("lxmf set_field reply_quote: {e:?}"))?;
    }
    Ok(())
}

/// Decode LXMF 1.0 `FIELD_REPLY_TO` (0x30) and optional `FIELD_REPLY_QUOTE` (0x31).
fn reply_fields_from_message(msg: &LxMessage) -> Option<LxmfReplyFields> {
    let raw = lxmf_compose::message_field_bytes(msg, FIELD_REPLY_TO)?;
    if raw.len() != 32 {
        return None;
    }
    let reply_to_hash = hex::encode(raw);
    let reply_preview_text =
        lxmf_compose::message_field_bytes(msg, FIELD_REPLY_QUOTE).and_then(|bytes| {
            let s = std::str::from_utf8(bytes).ok()?;
            truncate_reply_quote(s)
        });
    Some(LxmfReplyFields {
        reply_to_hash,
        reply_preview_text,
    })
}

struct LxmfReactionFields {
    /// Lowercase 64-hex parent message hash.
    reaction_target: String,
    /// Reaction content (emoji) when carried in the field; may be absent.
    emoji: Option<String>,
}

/// Encode a standard LXMF `FIELD_REACTION` (0x40) value as a msgpack map keyed by
/// `REACTION_TO` (0x00 = 32-byte parent hash, Binary) and `REACTION_CONTENT`
/// (0x01 = UTF-8 emoji). Returned bytes are a single complete msgpack value for
/// [`LxMessage::set_msgpack_field`].
fn encode_reaction_field(target: &[u8; 32], emoji: &str) -> Vec<u8> {
    let map = rmpv::Value::Map(vec![
        (
            rmpv::Value::Integer(rmpv::Integer::from(REACTION_TO)),
            rmpv::Value::Binary(target.to_vec()),
        ),
        (
            rmpv::Value::Integer(rmpv::Integer::from(REACTION_CONTENT)),
            rmpv::Value::String(emoji.into()),
        ),
    ]);
    let mut buf = Vec::new();
    // Encoding a well-formed rmpv value to a Vec is infallible.
    let _ = rmpv::encode::write_value(&mut buf, &map);
    buf
}

/// Normalize a `REACTION_TO` msgpack value to a lowercase 64-hex string.
/// Accepts raw 32-byte Binary (Python/Sideband) or a 64-char ASCII-hex string
/// (Ratspeak-compatible). Anything else is rejected.
fn reaction_target_hex(value: &rmpv::Value) -> Option<String> {
    match value {
        rmpv::Value::Binary(bin) if bin.len() == 32 => Some(hex::encode(bin)),
        rmpv::Value::String(s) => {
            let text = s.as_str()?.trim();
            if text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit()) {
                Some(text.to_ascii_lowercase())
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Extract reaction content (emoji) from a `REACTION_CONTENT` msgpack value.
fn reaction_content_text(value: &rmpv::Value) -> Option<String> {
    let text = match value {
        rmpv::Value::String(s) => s.as_str()?.to_string(),
        rmpv::Value::Binary(bin) => std::str::from_utf8(bin).ok()?.to_string(),
        _ => return None,
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Decode LXMF 1.0.1 `FIELD_REACTION` (0x40). Fail-open: any missing/malformed
/// field (not a msgpack map, missing/invalid `REACTION_TO`, wrong types) returns
/// `None` so the message ingests as normal text/reply.
fn reaction_fields_from_message(msg: &LxMessage) -> Option<LxmfReactionFields> {
    let raw = lxmf_compose::message_field_bytes(msg, FIELD_REACTION)?;
    let mut cursor = Cursor::new(raw);
    let value = rmpv::decode::read_value(&mut cursor).ok()?;
    // A conformant FIELD_REACTION is exactly one msgpack map. Trailing bytes after the map mean
    // the field is malformed, so fail open (ingest as normal text/reply) rather than trust it.
    if cursor.position() as usize != raw.len() {
        return None;
    }
    let map = value.as_map()?;
    let mut reaction_target: Option<String> = None;
    let mut emoji: Option<String> = None;
    for (key, val) in map {
        match key.as_u64() {
            Some(k) if k == u64::from(REACTION_TO) => reaction_target = reaction_target_hex(val),
            Some(k) if k == u64::from(REACTION_CONTENT) => emoji = reaction_content_text(val),
            _ => {}
        }
    }
    Some(LxmfReactionFields {
        reaction_target: reaction_target?,
        emoji,
    })
}

fn mime_from_file_name(file_name: &str) -> String {
    let lower = file_name.to_lowercase();
    if lower.ends_with(".webm") {
        "audio/webm".into()
    } else if lower.ends_with(".ogg") {
        "audio/ogg".into()
    } else if lower.ends_with(".wav") {
        "audio/wav".into()
    } else if lower.ends_with(".mp3") {
        "audio/mpeg".into()
    } else if lower.ends_with(".png") {
        "image/png".into()
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg".into()
    } else if lower.ends_with(".gif") {
        "image/gif".into()
    } else if lower.ends_with(".webp") {
        "image/webp".into()
    } else if lower.ends_with(".bmp") {
        "image/bmp".into()
    } else if lower.ends_with(".avif") {
        "image/avif".into()
    } else {
        "application/octet-stream".into()
    }
}

fn rgb_triplet_from_msgpack(value: &rmpv::Value) -> Option<[u8; 3]> {
    let bytes = match value {
        rmpv::Value::Binary(bin) if bin.len() >= 3 => bin.as_slice(),
        rmpv::Value::Array(arr) if arr.len() >= 3 => {
            let r = arr.first()?.as_u64()? as u8;
            let g = arr.get(1)?.as_u64()? as u8;
            let b = arr.get(2)?.as_u64()? as u8;
            return Some([r, g, b]);
        }
        _ => return None,
    };
    Some([bytes[0], bytes[1], bytes[2]])
}

fn icon_appearance_json_from_message(msg: &LxMessage) -> Option<serde_json::Value> {
    let field = lxmf_compose::message_field_bytes(msg, FIELD_ICON_APPEARANCE)?;
    let value = rmpv::decode::read_value(&mut Cursor::new(field)).ok()?;
    let arr = value.as_array()?;
    let icon_name = arr.first()?.as_str()?.to_string();
    if icon_name.trim().is_empty() {
        return None;
    }
    let fg = rgb_triplet_from_msgpack(arr.get(1)?)?;
    let bg = rgb_triplet_from_msgpack(arr.get(2)?)?;
    Some(serde_json::json!({
        "icon_name": icon_name,
        "foreground_rgb": [fg[0], fg[1], fg[2]],
        "background_rgb": [bg[0], bg[1], bg[2]],
    }))
}

fn attachment_json_from_message(msg: &LxMessage) -> Option<serde_json::Value> {
    use base64::Engine as _;

    let mut attachments: Vec<serde_json::Value> = Vec::new();

    if let Ok(files) = msg.file_attachments() {
        for (raw_name, bytes) in files {
            // Safe-receive: wire names are peer-controlled (paths, `[file:…]` delimiters, bidi).
            let file_name = sanitize_attachment_file_name(&raw_name);
            let mime_type = mime_from_file_name(&file_name);
            attachments.push(serde_json::json!({
                "file_name": file_name,
                "mime_type": mime_type,
                "size_bytes": bytes.len(),
                "data_base64": base64::engine::general_purpose::STANDARD.encode(bytes),
            }));
        }
    }

    if attachments.is_empty()
        && let Ok(Some((format, bytes))) = msg.image_attachment()
    {
        // Peer-controlled format string — keep only ASCII alnum and cap the extension length.
        let ext: String = format
            .trim()
            .trim_start_matches('.')
            .to_lowercase()
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(8)
            .collect();
        let file_name = if ext.is_empty() {
            "image.bin".to_string()
        } else {
            format!("image.{ext}")
        };
        let mime_type = mime_from_file_name(&file_name);
        attachments.push(serde_json::json!({
            "file_name": file_name,
            "mime_type": mime_type,
            "size_bytes": bytes.len(),
            "data_base64": base64::engine::general_purpose::STANDARD.encode(bytes),
        }));
    }

    let first = attachments.first()?.clone();
    let mut out = first;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("attachments".into(), serde_json::Value::Array(attachments));
    }
    Some(out)
}

/// Drop `data_base64` from an attachment echo (top-level + `attachments[]`).
fn strip_attachment_echo_bytes(mut attachment: serde_json::Value) -> serde_json::Value {
    fn strip(obj: &mut serde_json::Map<String, serde_json::Value>) {
        obj.remove("data_base64");
    }
    if let Some(obj) = attachment.as_object_mut() {
        strip(obj);
        if let Some(list) = obj.get_mut("attachments").and_then(|v| v.as_array_mut()) {
            for item in list {
                if let Some(o) = item.as_object_mut() {
                    strip(o);
                }
            }
        }
    }
    attachment
}

/// `[file:name:mime]` marker for an attachment-only outbound message (same shape the
/// inbound path synthesises, so chat renders both through `ReticulumAttachmentLine`).
fn outbound_attachment_marker_text(media: &OutboundMedia) -> Option<String> {
    let name = if let Some((name, _)) = media.files.first() {
        name.clone()
    } else {
        let (format, _) = media.image.as_ref()?;
        format!("image.{format}")
    };
    let mime = mime_from_file_name(&name);
    Some(format!("[file:{name}:{mime}]"))
}

fn audio_json_from_bytes(mode: u8, bytes: &[u8]) -> serde_json::Value {
    use base64::Engine as _;
    serde_json::json!({
        "mode": mode,
        "size_bytes": bytes.len(),
        "data_base64": base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// Decode native `FIELD_AUDIO` for WS/HTTP payloads. Malformed audio fails open
/// (returns `None`) without poisoning the rest of the message.
fn audio_json_from_message(msg: &LxMessage) -> Option<serde_json::Value> {
    let audio = msg.audio_field().ok()??;
    Some(audio_json_from_bytes(audio.mode, audio.bytes))
}

fn decode_lxmf_audio_request(
    audio: Option<&super::types::LxmfAudioRequest>,
) -> Result<Option<Vec<u8>>, String> {
    use base64::Engine as _;
    let Some(audio) = audio else {
        return Ok(None);
    };
    if audio.mode != AM_OPUS_OGG {
        return Err(format!(
            "unsupported_audio_mode: {} (expected {AM_OPUS_OGG})",
            audio.mode
        ));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio.data_base64.as_bytes())
        .map_err(|e| format!("audio_base64_decode: {e}"))?;
    if bytes.len() > MAX_LXMF_AUDIO_FIELD_BYTES {
        return Err(format!(
            "audio_too_large: {} > {}",
            bytes.len(),
            MAX_LXMF_AUDIO_FIELD_BYTES
        ));
    }
    if bytes.is_empty() {
        return Err("audio_empty".into());
    }
    Ok(Some(bytes))
}

#[allow(clippy::needless_pass_by_value)] // payload is moved into the broadcast frame
pub(super) fn emit_lxmf_event(event_tx: &broadcast::Sender<String>, payload: serde_json::Value) {
    let frame = serde_json::json!({
        "type": "lxmf_message",
        "payload": payload
    });
    let _ = event_tx.send(frame.to_string());
}

/// True when a hub announce carries the RNS 1.6 stamp extension.
/// Older RRC hubs announce without that extension.
fn rrc_hub_announce_is_stamped(app_data: Option<&[u8]>) -> bool {
    let Some(bytes) = app_data else {
        return false;
    };
    matches!(
        rns_identity::announce::parse_announce_ext(Some(bytes)),
        rns_identity::announce::AnnounceExtParse::Present(_)
    ) && bytes.len() >= rns_identity::announce::ANNOUNCE_EXT_LENGTH
}

/// Stamp status for the announce-handler callback. Validated stamps are
/// stripped from `app_data` before dispatch, so a recalled stamp value `> 0`
/// still marks the hub as stamped. A failed query or unknown destination stays
/// unknown (`None`) unless `app_data` still carries the extension. A successful
/// recalled value of zero is unstamped. Name parsing stays on `app_data`.
fn rrc_hub_callback_announce_stamped(
    app_data: Option<&[u8]>,
    query_ok: bool,
    recalled_stamp_value: Option<f64>,
) -> Option<bool> {
    if rrc_hub_announce_is_stamped(app_data) {
        return Some(true);
    }
    if !query_ok {
        return None;
    }
    match recalled_stamp_value {
        Some(value) if value > 0.0 => Some(true),
        Some(_) => Some(false),
        None => None,
    }
}

/// Strip a trailing RNS 1.6 stamp extension when the runtime left it on
/// `app_data` (stamp present but not validated). Older unstamped announces
/// have no extension and pass through unchanged.
fn rrc_hub_announce_payload(app_data: &[u8]) -> &[u8] {
    match rns_identity::announce::parse_announce_ext(Some(app_data)) {
        rns_identity::announce::AnnounceExtParse::Present(_)
            if app_data.len() >= rns_identity::announce::ANNOUNCE_EXT_LENGTH =>
        {
            &app_data[..app_data.len() - rns_identity::announce::ANNOUNCE_EXT_LENGTH]
        }
        _ => app_data,
    }
}

/// rrcd announces `app_data` as CBOR `{"proto":"rrc","v":1,"hub":"<name>"}`.
fn parse_rrc_hub_announce_name(app_data: Option<&[u8]>) -> Option<String> {
    let bytes = rrc_hub_announce_payload(app_data?);
    if bytes.is_empty() {
        return None;
    }
    if let Ok(value) = ciborium::from_reader::<ciborium::Value, _>(std::io::Cursor::new(bytes))
        && let Some(name) = rrc_hub_name_from_cbor(&value)
    {
        return sanitize_rrc_hub_display_name(&name);
    }
    // Fallback for non-rrcd hubs that use LXMF/Nomad-style announce payloads.
    parse_announce_display_name(Some(bytes)).and_then(|n| sanitize_rrc_hub_display_name(&n))
}

fn rrc_hub_name_from_cbor(value: &ciborium::Value) -> Option<String> {
    let ciborium::Value::Map(entries) = value else {
        return None;
    };
    for (k, v) in entries {
        let key = match k {
            ciborium::Value::Text(t) => t.as_str(),
            _ => continue,
        };
        if key != "hub" && key != "name" && key != "hub_name" {
            continue;
        }
        if let ciborium::Value::Text(name) = v {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn sanitize_rrc_hub_display_name(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if !is_plausible_display_name(trimmed) {
        return None;
    }
    // Reject protocol/aspect noise often mis-parsed from foreign announce payloads.
    match trimmed.to_ascii_lowercase().as_str() {
        "lxmf" | "rrc" | "proto" | "reticulum" | "rrc.hub" | "lxmf.delivery" => None,
        _ => Some(trimmed.to_string()),
    }
}

/// LXMF / Nomad announces encode display names in app_data as msgpack
/// `[display_name_bytes, ...]`, msgpack maps, JSON objects (`server_name`), or raw UTF-8.
fn parse_announce_display_name(app_data: Option<&[u8]>) -> Option<String> {
    let bytes = app_data?;
    if bytes.is_empty() {
        return None;
    }
    if let Ok(value) = rmpv::decode::read_value(&mut Cursor::new(bytes)) {
        match value {
            rmpv::Value::Array(arr) => {
                if let Some(name) = arr.first().and_then(nomad_name_from_msgpack_value) {
                    return sanitize_parsed_display_name(&name);
                }
            }
            rmpv::Value::Map(map) => {
                if let Some(name) = display_name_from_msgpack_map(&map) {
                    return sanitize_parsed_display_name(&name);
                }
            }
            _ => {}
        }
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        let trimmed = text.trim();
        if trimmed.starts_with('{') {
            if let Some(name) = display_name_from_json_str(trimmed) {
                return sanitize_parsed_display_name(&name);
            }
            return None;
        }
        return sanitize_parsed_display_name(trimmed);
    }
    None
}

fn sanitize_parsed_display_name(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if is_plausible_display_name(trimmed) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn display_name_from_json_str(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    display_name_from_json_value(&value)
}

fn display_name_from_json_value(value: &serde_json::Value) -> Option<String> {
    let obj = value.as_object()?;
    for key in ["server_name", "name", "display_name", "title"] {
        if let Some(name) = obj
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(name.to_string());
        }
    }
    None
}

fn display_name_from_msgpack_map(map: &[(rmpv::Value, rmpv::Value)]) -> Option<String> {
    for key in ["server_name", "name", "display_name", "title"] {
        for (k, v) in map {
            if k.as_str() == Some(key)
                && let Some(name) = nomad_name_from_msgpack_value(v)
            {
                return Some(name);
            }
        }
    }
    None
}

fn is_plausible_display_name(s: &str) -> bool {
    if s.is_empty() || s.len() > 128 {
        return false;
    }
    s.chars().all(|c| !c.is_control() || c == ' ' || c == '\t')
}

fn nomad_name_from_msgpack_value(value: &rmpv::Value) -> Option<String> {
    match value {
        rmpv::Value::Binary(bin) => std::str::from_utf8(bin)
            .ok()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        rmpv::Value::String(s) => {
            let trimmed = s.as_str()?.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    }
}

fn contacts_to_name_map(contacts: &[ContactRow]) -> HashMap<String, String> {
    contacts
        .iter()
        .filter_map(|c| {
            let name = c.display_name.as_ref()?.trim();
            if name.is_empty() {
                return None;
            }
            Some((c.destination_hash.clone(), name.to_string()))
        })
        .collect()
}

#[cfg(test)]
fn resolve_inbound_sender_name(contacts: &[ContactRow], sender_hash: &str) -> String {
    resolve_inbound_sender_name_map(&contacts_to_name_map(contacts), sender_hash)
}

fn resolve_inbound_sender_name_map(names: &HashMap<String, String>, sender_hash: &str) -> String {
    let prefix = sender_hash.get(..12).unwrap_or(sender_hash);
    names
        .get(sender_hash)
        .map(|name| name.trim())
        .filter(|name| !name.is_empty() && *name != prefix)
        .map(str::to_string)
        .unwrap_or_else(|| prefix.to_string())
}

/// Success metadata for a remote Nomad Link query (page or file).
struct NomadRemoteQueryOk {
    egress: &'static str,
    timeout_secs: u64,
    path_hops: u8,
    link_hops: u8,
    force_path_ok: Option<bool>,
    path_ensure_kind: Option<&'static str>,
    elapsed_ms: u64,
    /// Msgpack Resource metadata from a file response (`{"name": ...}`), if any.
    resource_metadata: Option<Vec<u8>>,
}

/// Diagnostics for a failed remote Nomad Link query (page or file).
struct NomadRemoteQueryError {
    code: String,
    egress: Option<&'static str>,
    path_hops: Option<u8>,
    link_hops: Option<u8>,
    timeout_secs: Option<u64>,
    force_path_ok: Option<bool>,
    path_ensure_kind: Option<&'static str>,
    raw_error: Option<String>,
    elapsed_ms: Option<u64>,
    /// Local interface names attempted (including via-aware failovers).
    tried_interfaces: Option<Vec<String>>,
    /// In-request via/iface failover rounds completed (0 if none).
    failover_rounds: Option<u8>,
    /// Last local interface used for the Link attempt.
    last_iface: Option<String>,
}

fn elapsed_ms_since(started: tokio::time::Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn insert_nomad_link_budget_fields(
    obj: &mut serde_json::Map<String, serde_json::Value>,
    path_hops: Option<u8>,
    link_hops: Option<u8>,
    timeout_secs: Option<u64>,
    force_path_ok: Option<bool>,
    path_ensure_kind: Option<&str>,
    elapsed_ms: Option<u64>,
) {
    if let Some(path_hops) = path_hops {
        obj.insert("path_hops".into(), serde_json::json!(path_hops));
    }
    if let Some(link_hops) = link_hops {
        obj.insert("link_hops".into(), serde_json::json!(link_hops));
    }
    if let Some(timeout_secs) = timeout_secs {
        obj.insert("timeout_secs".into(), serde_json::json!(timeout_secs));
        // Matches LinkClient proof-budget overlay: remaining overall deadline.
        obj.insert(
            "proof_budget_secs".into(),
            serde_json::json!(nomad_timeouts::nomad_link_proof_budget_secs(timeout_secs)),
        );
    }
    if let Some(force_path_ok) = force_path_ok {
        obj.insert("force_path_ok".into(), serde_json::json!(force_path_ok));
    }
    if let Some(kind) = path_ensure_kind.filter(|s| !s.is_empty()) {
        obj.insert("path_ensure_kind".into(), serde_json::json!(kind));
    }
    if let Some(elapsed_ms) = elapsed_ms {
        obj.insert("elapsed_ms".into(), serde_json::json!(elapsed_ms));
    }
}

fn merge_nomad_remote_ok_fields(out: &mut serde_json::Value, meta: &NomadRemoteQueryOk) {
    let obj = out.as_object_mut().expect("json object");
    obj.insert("egress".into(), serde_json::json!(meta.egress));
    insert_nomad_link_budget_fields(
        obj,
        Some(meta.path_hops),
        Some(meta.link_hops),
        Some(meta.timeout_secs),
        meta.force_path_ok,
        meta.path_ensure_kind,
        Some(meta.elapsed_ms),
    );
}

/// Oversized remote Nomad page/file response — keep Link-budget diagnostics.
fn nomad_response_too_large_json(meta: &NomadRemoteQueryOk) -> serde_json::Value {
    let mut out = serde_json::json!({ "ok": false, "error": "response_too_large" });
    merge_nomad_remote_ok_fields(&mut out, meta);
    out
}

/// Remote Nomad page/file error JSON; include path-aware egress and Link budgets when known.
fn nomad_remote_error_json(err: &NomadRemoteQueryError) -> serde_json::Value {
    let mut out = serde_json::json!({ "ok": false, "error": err.code });
    let obj = out.as_object_mut().expect("json object");
    if let Some(egress) = err.egress {
        obj.insert("egress".into(), serde_json::json!(egress));
    }
    insert_nomad_link_budget_fields(
        obj,
        err.path_hops,
        err.link_hops,
        err.timeout_secs,
        err.force_path_ok,
        err.path_ensure_kind,
        err.elapsed_ms,
    );
    if let Some(raw) = err.raw_error.as_deref().filter(|s| !s.is_empty()) {
        obj.insert("raw_error".into(), serde_json::json!(raw));
    }
    if let Some(ifaces) = err.tried_interfaces.as_ref().filter(|v| !v.is_empty()) {
        obj.insert("tried_interfaces".into(), serde_json::json!(ifaces));
    }
    if let Some(rounds) = err.failover_rounds {
        obj.insert("failover_rounds".into(), serde_json::json!(rounds));
    }
    if let Some(iface) = err
        .last_iface
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        obj.insert("iface".into(), serde_json::json!(iface));
    }
    out
}

/// After a forced DropPath, accept a path only once it has been observed absent
/// and then reinstalled — otherwise the first refresh succeeds on the stale route.
fn force_path_refresh_accepts_current_path(
    force: bool,
    had_path_at_start: bool,
    saw_path_absent: bool,
) -> bool {
    if !force || !had_path_at_start {
        return true;
    }
    saw_path_absent
}

/// Shared wall-clock budget for RRC empty-slot rediscovery (ensure + refresh + reselect).
const RRC_CONNECT_PATH_REDISCOVERY_BUDGET: Duration = Duration::from_secs(8);

fn rrc_rediscovery_remaining(deadline: tokio::time::Instant) -> Option<Duration> {
    let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
    (!rem.is_zero()).then_some(rem)
}

fn rrc_path_not_ready_response() -> serde_json::Value {
    serde_json::json!({ "ok": false, "error": "path not ready" })
}

/// Sync stand-in for [`LiveBridge::rediscover_rrc_path_route`] so tests can
/// assert forced RequestPath → path-table refresh → second route selection
/// without a live transport.
#[cfg(test)]
fn rrc_empty_slot_rediscovery_sync<E, R, S>(
    budget: Duration,
    mut ensure_forced_request_path: E,
    mut refresh_outbound: R,
    mut second_route_select: S,
) -> Option<(u8, Option<String>)>
where
    E: FnMut(Duration),
    R: FnMut(Duration),
    S: FnMut(Duration) -> Option<(u8, Option<String>)>,
{
    let deadline = std::time::Instant::now() + budget;
    let remaining = |deadline: std::time::Instant| {
        let rem = deadline.saturating_duration_since(std::time::Instant::now());
        (!rem.is_zero()).then_some(rem)
    };
    let ensure_budget = remaining(deadline)?;
    ensure_forced_request_path(ensure_budget);
    if let Some(rem) = remaining(deadline) {
        refresh_outbound(rem);
    }
    remaining(deadline).and_then(&mut second_route_select)
}

/// Timeout decision for [`LiveStack::ensure_path_for_direct_with_opts`].
///
/// `accept_existing_on_timeout` is only for forced refresh of a path that was
/// already present (stale fall-through). Non-force probes accept any path that
/// appeared by timeout without that flag.
#[allow(clippy::fn_params_excessive_bools)] // mirrors ensure_path wait-loop flags
fn force_path_refresh_timeout_accepts(
    force: bool,
    had_path_at_start: bool,
    has_path: bool,
    saw_path_absent: bool,
    accept_existing_on_timeout: bool,
) -> bool {
    if !has_path {
        return false;
    }
    if force && had_path_at_start {
        // Reserve accept_existing_on_timeout for forced stale-path fall-through.
        return force_path_refresh_accepts_current_path(force, had_path_at_start, saw_path_absent)
            || accept_existing_on_timeout;
    }
    // Non-force probe (or force with no path at start): accept a path that appeared.
    true
}

/// Read the cleared-route count out of a `DropPathTable` response.
///
/// `None` means the control query timed out. The drop may still have applied on the
/// transport side, so callers must clear local caches regardless — the count is simply
/// unknown and reported as an error for the UI.
fn cleared_count_from_drop_path_table(resp: Option<TransportQueryResponse>) -> Result<i64, String> {
    match resp {
        Some(TransportQueryResponse::IntResult(cleared)) => Ok(cleared),
        Some(other) => Err(format!("unexpected DropPathTable response: {other:?}")),
        None => Err("transport query timed out".to_string()),
    }
}

/// Classify path-ensure outcome after the RequestPath wait times out.
#[allow(clippy::fn_params_excessive_bools)] // mirrors force_path_refresh_timeout_accepts flags
fn path_ensure_kind_after_timeout(
    accept: bool,
    force: bool,
    had_path_at_start: bool,
    saw_path_absent: bool,
    accept_existing_on_timeout: bool,
) -> PathEnsureKind {
    if !accept {
        PathEnsureKind::Missing
    } else if force && had_path_at_start && !saw_path_absent && accept_existing_on_timeout {
        PathEnsureKind::StaleAccept
    } else {
        PathEnsureKind::Rediscovered
    }
}

/// Hashes present in `next` but not in `prev` (path-table membership growth).
fn path_table_added_hashes(prev: &HashSet<String>, next: &HashSet<String>) -> Vec<String> {
    next.difference(prev).cloned().collect()
}

pub(super) fn parse_hash16(hex_str: &str) -> Result<[u8; 16], String> {
    let trimmed = hex_str.trim();
    if trimmed.len() != 32 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("hash must be exactly 32 hex characters".into());
    }
    let bytes = hex::decode(trimmed).map_err(|e| e.to_string())?;
    let mut out = [0u8; 16];
    out.copy_from_slice(&bytes[..16]);
    Ok(out)
}

/// LXMF message id / reply-to target is a full SHA-256 (64 hex chars → 32 bytes).
pub(super) fn parse_hash32(hex_str: &str) -> Result<[u8; 32], String> {
    let trimmed = hex_str.trim();
    if trimmed.len() != 64 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("message hash must be exactly 64 hex characters".into());
    }
    let bytes = hex::decode(trimmed).map_err(|e| e.to_string())?;
    let mut out = [0u8; 32];
    out.copy_from_slice(&bytes[..32]);
    Ok(out)
}

/// Parse optional reply parent hash; invalid lengths are omitted (plain DM) with a warning log.
fn parse_optional_reply_to_hash(hex_str: Option<&str>) -> Option<[u8; 32]> {
    let raw = hex_str.map(str::trim).filter(|s| !s.is_empty())?;
    match parse_hash32(raw) {
        Ok(bytes) => Some(bytes),
        Err(err) => {
            tracing::warn!(error = %err, "ignoring invalid reply_to_hash");
            None
        }
    }
}

/// Bridge `lxmf_outbound_status` WS frames into Games session `delivery_state`.
fn spawn_games_lxmf_outbound_bridge(
    tasks: &LiveTasks,
    games: Arc<GamesSessionManager>,
    mut rx: broadcast::Receiver<String>,
) {
    tasks.spawn(async move {
        loop {
            match rx.recv().await {
                Ok(frame) => {
                    // Skip non-status frames before JSON parse (hot receive path).
                    if !frame.contains("lxmf_outbound_status") {
                        continue;
                    }
                    let Ok(v) = serde_json::from_str::<serde_json::Value>(&frame) else {
                        continue;
                    };
                    if v.get("type").and_then(|t| t.as_str()) != Some("lxmf_outbound_status") {
                        continue;
                    }
                    let Some(payload) = v.get("payload") else {
                        continue;
                    };
                    let Some(hash) = payload.get("message_hash").and_then(|h| h.as_str()) else {
                        continue;
                    };
                    let Some(status) = payload.get("status").and_then(|s| s.as_str()) else {
                        continue;
                    };
                    let method = payload.get("delivery_method").and_then(|m| m.as_str());
                    games.apply_outbound_status(hash, status, method);
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

/// Min interval between inbound-LXMF receipt warns (developer-bundle visibility without spam).
const INBOUND_LXMF_WARN_INTERVAL: Duration = Duration::from_secs(5);
static LAST_INBOUND_LXMF_WARN_MS: AtomicU64 = AtomicU64::new(0);

fn rate_limited_inbound_lxmf_warn(from: &str, message_hash: &str) {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let prev = LAST_INBOUND_LXMF_WARN_MS.load(Ordering::Relaxed);
    if now_ms.saturating_sub(prev) < INBOUND_LXMF_WARN_INTERVAL.as_millis() as u64 {
        return;
    }
    LAST_INBOUND_LXMF_WARN_MS.store(now_ms, Ordering::Relaxed);
    tracing::warn!(
        from = %from,
        message_hash = %message_hash,
        "inbound LXMF queued for clients"
    );
}

/// Cap membership growth event payloads under path-table floods.
const MAX_PEERS_UPDATED_ADDED: usize = 4096;
/// Bound announce / contact display-name labels independently of the live path table.
const MAX_DISPLAY_NAME_CACHE: usize = 100_000;
/// Serve HTTP peer list from the maintenance snapshot when newer than this.
const PATH_PEER_CACHE_TTL: Duration = Duration::from_secs(2);

/// Insert or refresh a destination label; evict an arbitrary oldest-ish entry when full.
fn insert_display_name_bounded(cache: &mut HashMap<String, String>, hash: String, name: String) {
    if cache.len() >= MAX_DISPLAY_NAME_CACHE
        && !cache.contains_key(&hash)
        && let Some(evict) = cache.keys().next().cloned()
    {
        cache.remove(&evict);
    }
    cache.insert(hash, name);
}
/// After preempting the prior query, allow time for LinkClient to unwind and
/// release the lock before surfacing `nomad_busy` to a newer request.
/// Wait for a preempted Nomad Link query to unwind (not the full page budget).
const NOMAD_LINK_LOCK_WAIT: Duration = Duration::from_secs(8);

/// Cap DropPath + rediscover before a Nomad Link attempt (inside overall TCP budget).
const NOMAD_FORCE_PATH_REFRESH_WAIT: Duration = Duration::from_secs(4);

/// Strict TCP/network DropPath→RequestPath wait before Link (no stale-accept fall-through).
const NOMAD_TCP_PATH_PROBE_WAIT: Duration = Duration::from_secs(5);

fn path_table_route_from_entry(e: &PathTableRpcEntry) -> PathTableRoute {
    PathTableRoute {
        hash: e.hash,
        hops: e.hops,
        hex_key: hex::encode(e.hash),
        interface: Some(e.interface.clone()).filter(|s| !s.is_empty()),
        via: e.via.map(hex::encode),
    }
}

#[allow(clippy::too_many_arguments, clippy::result_large_err)] // Nomad Link diagnostics bundle
fn finish_nomad_link_result(
    result: Result<(Vec<u8>, Option<Vec<u8>>), NomadRemoteQueryError>,
    hash_hex: &str,
    identity_hash_hex: &str,
    hops: u8,
    link_hops: u8,
    proof_budget_secs: u64,
    timeout_secs: u64,
    egress: &'static str,
    force_path_ok: Option<bool>,
    path_ensure_kind: Option<&'static str>,
    elapsed_ms: u64,
) -> Result<(Vec<u8>, NomadRemoteQueryOk), NomadRemoteQueryError> {
    match result {
        Ok((bytes, resource_metadata)) => {
            tracing::debug!(
                target: "nomad",
                dest = %hash_hex,
                identity = %identity_hash_hex,
                path_hops = hops,
                link_hops,
                proof_budget_secs,
                timeout_secs,
                egress,
                force_path_ok = ?force_path_ok,
                path_ensure_kind = ?path_ensure_kind,
                elapsed_ms,
                has_resource_metadata = resource_metadata.is_some(),
                "Nomad Link query ok"
            );
            Ok((
                bytes,
                NomadRemoteQueryOk {
                    egress,
                    timeout_secs,
                    path_hops: hops,
                    link_hops,
                    force_path_ok,
                    path_ensure_kind,
                    elapsed_ms,
                    resource_metadata,
                },
            ))
        }
        Err(mut err) => {
            err.elapsed_ms = Some(elapsed_ms);
            tracing::warn!(
                target: "nomad",
                dest = %hash_hex,
                identity = %identity_hash_hex,
                path_hops = ?err.path_hops,
                link_hops = ?err.link_hops,
                proof_budget_secs,
                egress = ?err.egress,
                force_path_ok = ?err.force_path_ok,
                path_ensure_kind = ?err.path_ensure_kind,
                timeout_secs = ?err.timeout_secs,
                elapsed_ms,
                error = %err.code,
                raw_error = err.raw_error.as_deref().unwrap_or(""),
                "Nomad Link query failed"
            );
            Err(err)
        }
    }
}

/// Outcome of [`LiveStack::ensure_path_for_direct_with_opts`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PathEnsureKind {
    /// `has_path_to` was already true and `force` was false — not a reachability check.
    CachedHit,
    /// Path was absent (or never present), then reappeared after RequestPath.
    Rediscovered,
    /// Forced refresh timed out but accepted the never-cleared route (`accept_existing`).
    StaleAccept,
    /// No usable path after the wait.
    Missing,
}

impl PathEnsureKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::CachedHit => "cached_hit",
            Self::Rediscovered => "rediscovered",
            Self::StaleAccept => "stale_accept",
            Self::Missing => "missing",
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct PathEnsureReport {
    ok: bool,
    kind: PathEnsureKind,
    had_cached: bool,
    saw_path_absent: bool,
}

fn path_table_added_hashes_capped(prev: &HashSet<String>, next: &HashSet<String>) -> Vec<String> {
    let mut added = path_table_added_hashes(prev, next);
    if added.len() > MAX_PEERS_UPDATED_ADDED {
        added.sort();
        added.truncate(MAX_PEERS_UPDATED_ADDED);
    }
    added
}

/// Rebuild the Direct→PN cascade list from persisted rows plus, in Auto, heard announces.
///
/// Takes the shared Arcs rather than `&self` so the propagation announce task can refresh
/// the list as soon as a new PN is heard — otherwise a discovered node would only become
/// cascade-eligible after a settings write or a stack restart.
/// Medium of a path-table interface name, resolved against local config rows.
fn medium_for_path_interface(iface_name: &str, config_rows: &[InterfaceRow]) -> PathMediumSetting {
    path_medium::medium_from_via_atom(classify_path_interface_name(iface_name, config_rows))
}

/// Wire payload for a `propagation.discovered` event.
fn discovered_propagation_payload(row: &super::DiscoveredPropagationRow) -> serde_json::Value {
    serde_json::json!({
        "destination_hash": row.destination_hash,
        "identity_hash": row.identity_hash,
        "public_key": row.public_key,
        "display_name": row.display_name,
        "hops": row.hops,
        "last_seen": row.last_seen,
        "node_state": row.node_state,
        "peering_cost": row.peering_cost,
        "medium": row.medium.map(PathMediumSetting::as_str),
    })
}

/// Refresh discovered-PN mediums against the current path table; returns changed rows.
///
/// A PN's medium is only knowable once a path to it exists, and an announce usually
/// arrives before (or creates) that path — so resolving it once at announce time leaves
/// the row stale until the next announce, up to a full announce interval away. A route
/// that later moves from RF to a network interface has the same problem in reverse, and
/// would keep the node wrongly demoted out of the Auto shortlist.
fn reconcile_discovered_media(
    discovered: &Arc<Mutex<HashMap<String, super::DiscoveredPropagationRow>>>,
    medium_for_dest: &dyn Fn(&str) -> Option<PathMediumSetting>,
) -> Vec<super::DiscoveredPropagationRow> {
    let Ok(mut cache) = discovered.lock() else {
        return Vec::new();
    };
    let mut changed = Vec::new();
    for row in cache.values_mut() {
        let next = medium_for_dest(&row.destination_hash);
        // A destination that dropped out of the path table keeps its last known medium:
        // clearing it would flap the ranking on every transient path expiry.
        if next.is_none() || next == row.medium {
            continue;
        }
        row.medium = next;
        changed.push(row.clone());
    }
    changed
}

/// Medium to store for a re-announced PN: the fresh path-cache lookup, or the last known
/// medium when the path is momentarily absent. Clearing it would flip the row against the
/// next `reconcile_discovered_media` tick and rebuild the cascade on every announce.
fn announced_medium(
    previous: Option<&super::DiscoveredPropagationRow>,
    fresh: Option<PathMediumSetting>,
) -> Option<PathMediumSetting> {
    fresh.or_else(|| previous.and_then(|p| p.medium))
}

async fn rebuild_pn_cascade_candidates(
    persisted: &Arc<RwLock<PersistedState>>,
    discovered_propagation: &Arc<Mutex<HashMap<String, super::DiscoveredPropagationRow>>>,
    outbound: &Arc<Mutex<LxmfOutboundDriver>>,
    pn_hosting_policy: &Arc<Mutex<PnHostingPolicy>>,
) {
    use pn_cascade::{auto_discovered_candidates, candidates_for_propagation_mode};
    let (rows, self_hash, mode, auto_blacklist) = {
        let state = persisted.read().await;
        let rows: Vec<(String, bool, Option<String>, Option<u8>)> = state
            .propagation
            .iter()
            .map(|p| (p.id.clone(), p.enabled, p.destination_hash.clone(), p.hops))
            .collect();
        let self_hash = state.identity.lxmf_hash.clone();
        let auto_blacklist: std::collections::HashSet<[u8; 16]> = state
            .propagation_auto_blacklist
            .iter()
            .filter_map(|h| parse_hash16(h).ok())
            .collect();
        (rows, self_hash, state.propagation_mode, auto_blacklist)
    };
    let mut candidates = candidates_for_propagation_mode(&rows, &self_hash, mode);
    // Auto ignores blacklisted remotes for outbound deposit; Manual Prefer/deposit still may.
    if mode.is_auto() {
        candidates.retain(|c| c.is_local || !auto_blacklist.contains(&c.hash));
    }
    let discovered_rows: Vec<super::DiscoveredPropagationRow> = discovered_propagation
        .lock()
        .map(|cache| cache.values().cloned().collect())
        .unwrap_or_default();
    let max_peering_cost = pn_hosting_policy
        .lock()
        .map(|p| p.max_peering_cost)
        .unwrap_or(super::pn_hosting_policy::DEFAULT_MAX_PEERING_COST);
    candidates.extend(auto_discovered_candidates(
        &discovered_rows,
        &candidates,
        &self_hash,
        mode,
        max_peering_cost,
        &auto_blacklist,
    ));
    if let Ok(mut driver) = outbound.lock() {
        driver.set_pn_cascade_candidates(candidates);
    }
}

/// Compare route-relevant fields (ignore `last_seen` / display_name churn).
fn peer_route_fields_equal(a: &PeerRow, b: &PeerRow) -> bool {
    a.hops == b.hops
        && a.interface == b.interface
        && a.path_hash == b.path_hash
        && a.via_hash == b.via_hash
        && a.public_key == b.public_key
}

/// Resolve Link initiator hops for PN Sync client `/get` (Nomad TCP hop scaling).
fn resolve_propagation_link_hops(iface: Option<&str>, path_hops: u8) -> (u8, &'static str, u64) {
    let egress = iface.map(classify_interface).unwrap_or("network");
    let link_hops = nomad_timeouts::propagation_link_initiator_hops(egress, path_hops.max(1));
    let proof_budget_secs = nomad_timeouts::propagation_link_proof_budget_secs(link_hops);
    (link_hops, egress, proof_budget_secs)
}

/// Deliver LXMF already admitted by a client `/get` (have-id persisted) so cancel /
/// failover cannot drop mail that will not be re-offered.
fn deliver_client_download_messages(
    router: &LxmRouter,
    messages: &[lxmf_core::message::LxMessage],
) {
    if messages.is_empty() {
        return;
    }
    if let Some(ref cb) = router.delivery_callback {
        for msg in messages {
            cb(msg);
        }
    }
}

/// Most message hashes one inbound confirmation may carry (the app batches up to this many).
pub(crate) const MAX_INBOUND_ACK_HASHES: usize = 256;

/// Parse the hex `message_hash`es the app confirms: 32 bytes each, at most
/// [`MAX_INBOUND_ACK_HASHES`].
pub(crate) fn parse_inbound_ack_hashes(hashes: &[String]) -> Result<Vec<[u8; 32]>, String> {
    if hashes.len() > MAX_INBOUND_ACK_HASHES {
        return Err("TOO_MANY_MESSAGE_HASHES".into());
    }
    hashes
        .iter()
        .map(|hash| {
            let mut id = [0u8; 32];
            hex::decode_to_slice(hash, &mut id).map_err(|_| "INVALID_MESSAGE_HASH".to_string())?;
            Ok(id)
        })
        .collect()
}

/// How long a stop waits for a started `local-prop` drain to finish with the store (the next
/// generation opens it again). The drain's delivery to Chat is not waited for.
const LOCAL_DRAIN_STOP_BUDGET: Duration = Duration::from_secs(10);

/// Drain our mail out of the local (`local-prop`) store and hand it to Chat as one unit on
/// `tasks`. The drain deletes the mail from the store and records it as retrieved before it
/// returns, so the delivery must not be separable from it: both run in one `spawn_blocking`
/// closure, which a stop that aborts `tasks` cannot stop once it has started (aborting the
/// task only drops the wait for it). The closure releases the store before it waits for the
/// router, and the task on `tasks` ends at that release, so a stop waits for the store and not
/// for the router. Delivery holds while the sidecar process runs; a process that is killed
/// mid-drain loses what the drain took. The closure answers `done` itself; when `tasks` is
/// already stopped nothing runs, `done` is dropped and the mail stays in the store.
fn spawn_local_inbox_drain(
    tasks: &Arc<LiveTasks>,
    propagation: Arc<PropagationBridge>,
    router: Arc<tokio::sync::Mutex<LxmRouter>>,
    inbound: Arc<super::lxmf_inbound_log::LxmfInboundBuffer>,
    retrieve_mode: &'static str,
    done: Option<tokio::sync::oneshot::Sender<usize>>,
) {
    let confirm_tasks = Arc::clone(tasks);
    tasks.spawn(async move {
        let (store_released, store_released_rx) = tokio::sync::oneshot::channel::<()>();
        // Blocking file I/O and per-message decryption: keep it off the async workers.
        let drain = tokio::task::spawn_blocking(move || {
            let (messages, listed) = propagation.take_local_inbox();
            // A restart opens this store again; do not hold it while the router is busy.
            let store = Arc::downgrade(&propagation);
            drop(propagation);
            let _ = store_released.send(());
            let (delivered, consumed) =
                deliver_local_inbox_drain(&router, &inbound, &messages, listed, retrieve_mode);
            // Mail the sidecar consumed itself (a game move, mail that is not incoming) never
            // reaches the inbound ring, so the app can never confirm it: confirm it here. Mail
            // in the ring waits for the app. A generation that stopped meanwhile skips this
            // and the mail stays in the store.
            if !consumed.is_empty()
                && let Some(store) = store.upgrade()
            {
                confirm_tasks.spawn(async move {
                    let _ = tokio::task::spawn_blocking(move || {
                        store.acknowledge_local_inbox(&consumed)
                    })
                    .await;
                });
            }
            if let Some(done) = done {
                let _ = done.send(delivered);
            }
        });
        // No release means the closure ended before it: report how (a panic in the drain).
        if store_released_rx.await.is_err()
            && let Err(error) = drain.await
        {
            tracing::error!(
                target: "propagation-retrieve",
                error = %error,
                retrieve_mode,
                "local-prop inbox drain join failed"
            );
        }
    });
}

/// Deliver mail drained from the local (`local-prop`) store into Chat and log the drain.
/// Runs on the drain's blocking thread, so it waits for the router with `blocking_lock`.
/// Returns how many messages it handed out and the ids the sidecar consumed itself (those
/// the delivery callback did not put in the inbound ring for the app).
fn deliver_local_inbox_drain(
    router: &tokio::sync::Mutex<LxmRouter>,
    inbound: &super::lxmf_inbound_log::LxmfInboundBuffer,
    messages: &[lxmf_core::message::LxMessage],
    listed: usize,
    retrieve_mode: &'static str,
) -> (usize, Vec<[u8; 32]>) {
    let mut consumed = Vec::new();
    if !messages.is_empty() {
        let router = router.blocking_lock();
        if let Some(ref cb) = router.delivery_callback {
            for msg in messages {
                cb(msg);
                // Ask right after this message's own delivery: by the end of a drain longer
                // than the ring, the earliest messages have left it although the app has them.
                let id = msg.message_id();
                if !inbound.contains(&hex::encode(id)) {
                    consumed.push(id);
                }
            }
        }
    }
    tracing::info!(
        target: "propagation-retrieve",
        listed,
        delivered = messages.len(),
        retrieve_mode,
        "local-prop inbox drain Completes"
    );
    (messages.len(), consumed)
}

/// Outcome of one establish failover for a client `/get` driver.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DownloadFailover {
    /// Restarted on a new route; keep polling.
    Restarted,
    /// No failover left, or the idle client refused to restart: fail this run.
    Exhausted,
    /// The client was cancelled, superseded or taken over during the path wait.
    /// It is no longer this run's, so the driver must not touch it.
    Abandoned,
}

/// After establish failure, suppress dead iface/via and retry client `/get` on another hub.
#[allow(clippy::too_many_arguments)] // mirrors Nomad path failover state threaded through driver loop
async fn propagation_download_attempt_failover(
    live: Option<&Arc<LiveBridge>>,
    bridge: &PropagationBridge,
    router: &Arc<tokio::sync::Mutex<LxmRouter>>,
    pn_hash: [u8; 16],
    pn_hex: &str,
    failover_round: &mut u8,
    tried_interfaces: &mut Vec<String>,
    blocked_ifaces: &mut Vec<String>,
    blocked_vias: &mut Vec<String>,
    live_ifaces: &[String],
    current_iface: &mut Option<String>,
    current_via: &mut Option<String>,
    path_hops: &mut u8,
    active_link_hops: &mut u8,
) -> DownloadFailover {
    if live.is_none() || !should_attempt_propagation_via_failover(*failover_round) {
        return DownloadFailover::Exhausted;
    }
    // Every await below can span a user Cancel or a newer Sync; the epoch from this
    // abort lets the restart see that and leave the client alone.
    let (pending, epoch) = bridge.abort_client_download_for_failover();
    if !pending.is_empty() {
        let router = router.lock().await;
        deliver_client_download_messages(&router, &pending);
    }
    *failover_round = failover_round.saturating_add(1);
    record_path_failover_attempt(
        tried_interfaces,
        blocked_ifaces,
        blocked_vias,
        current_iface.as_deref(),
        current_via.as_deref(),
    );
    let Some(live_ref) = live else {
        return DownloadFailover::Exhausted;
    };
    if let Some(found) = live_ref
        .suppress_via_and_rediscover(pn_hex, blocked_ifaces, blocked_vias, live_ifaces)
        .await
    {
        *current_iface = found.iface.clone();
        *current_via = found.via.clone();
        *path_hops = found.hops.max(1);
    }
    let (link_hops, egress, proof_budget_secs) =
        resolve_propagation_link_hops(current_iface.as_deref(), *path_hops);
    *active_link_hops = link_hops;
    let restart = bridge.restart_client_download_if_unclaimed(pn_hash, link_hops, epoch);
    if restart == FailoverRestart::Refused {
        tracing::info!(
            target: "propagation-sync",
            pn_hash = %pn_hex,
            failover_round = *failover_round,
            "propagation client /get failover skipped: client cancelled or taken over during path rediscovery"
        );
        return DownloadFailover::Abandoned;
    }
    tracing::info!(
        target: "propagation-sync",
        pn_hash = %pn_hex,
        failover_round = *failover_round,
        iface = ?current_iface,
        via_prefix = via_prefix(current_via.as_deref()),
        path_hops = *path_hops,
        link_hops,
        egress,
        proof_budget_secs,
        establish_error = ?bridge.last_establish_error(),
        tried_interfaces = ?tried_interfaces,
        "propagation client /get establish failover"
    );
    if restart == FailoverRestart::Restarted {
        DownloadFailover::Restarted
    } else {
        DownloadFailover::Exhausted
    }
}

/// Shared client `/get` driver used by user Sync (`emit_ui: true`) and post-peer
/// silent retrieve (`emit_ui: false`).
#[allow(clippy::too_many_arguments)] // bridge + router + outbound + UI/callback wiring
fn spawn_client_download_driver_task(
    live: Option<Arc<LiveBridge>>,
    bridge: Arc<PropagationBridge>,
    router: Arc<tokio::sync::Mutex<LxmRouter>>,
    outbound: Arc<std::sync::Mutex<LxmfOutboundDriver>>,
    active_run_id: Arc<AtomicU64>,
    pn_hash: [u8; 16],
    pn_hex: String,
    cancel: Arc<AtomicBool>,
    run_id: u64,
    event_tx: broadcast::Sender<String>,
    on_terminal: Option<Arc<dyn Fn() + Send + Sync>>,
    emit_ui: bool,
    retrieve_mode: &'static str,
    initial_path_hops: Option<u8>,
) -> bool {
    // Resolve egress iface + hops from the path-table cache before Link start so
    // RF/BLE routes use path-scaled initiator hops (not the network TCP floor default).
    let cached_route = outbound
        .lock()
        .ok()
        .and_then(|d| d.path_route_for(&pn_hash));
    let route_iface = cached_route.as_ref().and_then(|(_, iface)| iface.clone());
    let mut path_hops = initial_path_hops
        .or_else(|| cached_route.map(|(hops, _)| hops))
        .unwrap_or(1)
        .max(1);
    let (link_hops, egress, proof_budget_secs) =
        resolve_propagation_link_hops(route_iface.as_deref(), path_hops);
    tracing::info!(
        target: "propagation-retrieve",
        pn_hash = %pn_hex,
        path_hops,
        link_hops,
        egress,
        path_iface = ?route_iface,
        proof_budget_secs,
        retrieve_mode,
        "starting client /get download"
    );
    if !bridge.start_client_download(pn_hash, link_hops) {
        tracing::debug!(
            target: "propagation-retrieve",
            pn_hash = %pn_hex,
            "client /get download not started (already active or unavailable)"
        );
        return false;
    }
    tokio::spawn(async move {
        const POLL_INTERVAL: Duration = Duration::from_millis(500);
        // Extra wait after Link proof budget before treating Establishing as stalled.
        const ESTABLISH_STALL_GRACE: Duration = Duration::from_secs(5);
        // Cover RF max initiator hops (32×6s) across 1+MAX_VIA_FAILOVERS attempts plus
        // rediscovery probe waits so the overall watchdog does not cut off failover.
        let download_watchdog = Duration::from_secs(
            nomad_timeouts::propagation_link_proof_budget_secs(32)
                * u64::from(1 + path_failover::MAX_VIA_FAILOVERS)
                + path_failover::VIA_FAILOVER_PROBE_WAIT.as_secs()
                    * u64::from(path_failover::MAX_VIA_FAILOVERS)
                + path_failover::VIA_FAILOVER_EXTRA_PROBE_WAIT.as_secs()
                    * u64::from(path_failover::MAX_VIA_FAILOVERS),
        );
        let mut interval = tokio::time::interval(POLL_INTERVAL);
        let attempt_started = Instant::now();
        let mut failover_round: u8 = 0;
        let mut tried_interfaces: Vec<String> = Vec::new();
        let mut blocked_ifaces: Vec<String> = Vec::new();
        let mut blocked_vias: Vec<String> = Vec::new();
        let mut live_ifaces: Vec<String> = Vec::new();
        let mut current_iface: Option<String> = route_iface;
        let mut current_via: Option<String> = None;
        let mut active_link_hops = link_hops;
        if let Some(ref live_ref) = live {
            if let Ok(ifaces) = live_ref.fetch_interfaces().await {
                live_ifaces = super::auto_path_policy::order_live_ifaces_private_first(
                    &live_interface_names(&ifaces),
                    &ifaces,
                );
            }
            if let Ok((slots, _)) = live_ref.path_slots(&pn_hex).await {
                current_via = active_via_hash_from_slots(&slots);
                if let Some(active) = slots.iter().find(|s| {
                    s.get("active")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false)
                }) {
                    current_iface = active
                        .get("interface")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    if let Some(h) = active.get("hops").and_then(serde_json::Value::as_u64) {
                        path_hops = (h as u8).max(1);
                    }
                    // Stall budget only — Link already started with pre-slot hops.
                    let (refined, _, _) =
                        resolve_propagation_link_hops(current_iface.as_deref(), path_hops);
                    active_link_hops = refined;
                }
            }
            record_path_failover_attempt(
                &mut tried_interfaces,
                &mut blocked_ifaces,
                &mut blocked_vias,
                current_iface.as_deref(),
                current_via.as_deref(),
            );
        }
        let emit_progress = |active: bool, progress: f64, message: Option<&str>| {
            if !emit_ui {
                return;
            }
            let payload = serde_json::json!({
                "active": active,
                "progress": progress,
                "message": message,
            });
            let frame = serde_json::json!({
                "type": "propagation_sync",
                "payload": payload,
            });
            let _ = event_tx.send(frame.to_string());
        };
        let clear_pins = || {
            if emit_ui {
                bridge.run_if_current(&active_run_id, run_id, || {
                    if let Some(ref cb) = on_terminal {
                        cb();
                    }
                });
            } else if let Some(ref cb) = on_terminal {
                cb();
            }
        };
        let still_current = || {
            if !emit_ui {
                return true;
            }
            PropagationBridge::is_current_sync_run(active_run_id.load(Ordering::SeqCst), run_id)
        };
        // Cancelled or superseded: an abandoned failover then stops without a terminal.
        let run_ended = || cancel.load(Ordering::SeqCst) || !still_current();
        let run_guarded = |f: &dyn Fn()| {
            if emit_ui {
                bridge.run_if_current(&active_run_id, run_id, f);
            } else {
                f();
            }
        };
        let terminal_establish_failure =
            |bridge: &PropagationBridge, round: u8, tried: &[String]| {
                let message = bridge.propagation_establish_fail_message();
                tracing::info!(
                    target: "propagation-sync",
                    pn_hash = %pn_hex,
                    failover_round = round,
                    message = %message,
                    tried_interfaces = ?tried,
                    "propagation client /get establish failed"
                );
                message
            };
        let terminal_download_failure =
            |bridge: &PropagationBridge, progress: f64, round: u8, tried: &[String]| {
                if progress < PropagationBridge::CLIENT_LINK_ESTABLISHED_PROGRESS {
                    return terminal_establish_failure(bridge, round, tried);
                }
                let message = bridge.client_download_fail_message(progress);
                tracing::info!(
                    target: "propagation-sync",
                    pn_hash = %pn_hex,
                    progress,
                    message = %message,
                    tried_interfaces = ?tried,
                    "propagation client /get request failed"
                );
                message
            };
        'attempt: loop {
            let round_started = Instant::now();
            let establish_stall = Duration::from_secs(
                nomad_timeouts::propagation_link_proof_budget_secs(active_link_hops),
            ) + ESTABLISH_STALL_GRACE;
            let mut last_logged_progress = -1.0_f64;
            run_guarded(&|| {
                emit_progress(true, 10.0, None);
            });
            loop {
                interval.tick().await;
                if !still_current() {
                    break 'attempt;
                }
                if cancel.load(Ordering::SeqCst) {
                    let pending = bridge.cancel_client_download();
                    if !pending.is_empty() {
                        let router = router.lock().await;
                        deliver_client_download_messages(&router, &pending);
                    }
                    break 'attempt;
                }
                let progress = bridge.client_download_progress();
                if progress <= 10.0
                    && bridge.client_download_active()
                    && round_started.elapsed() > establish_stall
                {
                    tracing::info!(
                        target: "propagation-retrieve",
                        pn_hash = %pn_hex,
                        failover_round,
                        active_link_hops,
                        establish_stall_secs = establish_stall.as_secs(),
                        establish_error = ?bridge.last_establish_error(),
                        "client /get stalled while establishing"
                    );
                    let failover = propagation_download_attempt_failover(
                        live.as_ref(),
                        &bridge,
                        &router,
                        pn_hash,
                        &pn_hex,
                        &mut failover_round,
                        &mut tried_interfaces,
                        &mut blocked_ifaces,
                        &mut blocked_vias,
                        &live_ifaces,
                        &mut current_iface,
                        &mut current_via,
                        &mut path_hops,
                        &mut active_link_hops,
                    )
                    .await;
                    if failover == DownloadFailover::Restarted {
                        continue 'attempt;
                    }
                    if failover == DownloadFailover::Abandoned && run_ended() {
                        break 'attempt;
                    }
                    record_path_failover_attempt(
                        &mut tried_interfaces,
                        &mut blocked_ifaces,
                        &mut blocked_vias,
                        current_iface.as_deref(),
                        current_via.as_deref(),
                    );
                    run_guarded(&|| {
                        bridge.note_client_establish_timeout();
                        let message =
                            terminal_establish_failure(&bridge, failover_round, &tried_interfaces);
                        emit_progress(false, 0.0, Some(&message));
                    });
                    break 'attempt;
                }
                if attempt_started.elapsed() > download_watchdog {
                    tracing::info!(
                        target: "propagation-retrieve",
                        pn_hash = %pn_hex,
                        download_watchdog_secs = download_watchdog.as_secs(),
                        "client /get download watchdog timeout"
                    );
                    let failover = propagation_download_attempt_failover(
                        live.as_ref(),
                        &bridge,
                        &router,
                        pn_hash,
                        &pn_hex,
                        &mut failover_round,
                        &mut tried_interfaces,
                        &mut blocked_ifaces,
                        &mut blocked_vias,
                        &live_ifaces,
                        &mut current_iface,
                        &mut current_via,
                        &mut path_hops,
                        &mut active_link_hops,
                    )
                    .await;
                    if failover == DownloadFailover::Restarted {
                        continue 'attempt;
                    }
                    if failover == DownloadFailover::Abandoned && run_ended() {
                        break 'attempt;
                    }
                    record_path_failover_attempt(
                        &mut tried_interfaces,
                        &mut blocked_ifaces,
                        &mut blocked_vias,
                        current_iface.as_deref(),
                        current_via.as_deref(),
                    );
                    let message = terminal_download_failure(
                        &bridge,
                        progress,
                        failover_round,
                        &tried_interfaces,
                    );
                    run_guarded(&|| {
                        emit_progress(false, 0.0, Some(&message));
                    });
                    break 'attempt;
                }
                if (progress - last_logged_progress).abs() >= 0.5 {
                    last_logged_progress = progress;
                    run_guarded(&|| {
                        emit_progress(true, progress, None);
                    });
                }
                let known = outbound
                    .lock()
                    .ok()
                    .map(|d| d.known_identities_for_propagation())
                    .unwrap_or_default();
                match bridge.poll_client_download(&known) {
                    ClientDownloadPoll::Idle => break 'attempt,
                    ClientDownloadPoll::InProgress => {}
                    ClientDownloadPoll::Failed => {
                        tracing::info!(
                            target: "propagation-retrieve",
                            pn_hash = %pn_hex,
                            progress,
                            establish_error = ?bridge.last_establish_error(),
                            "client /get download failed"
                        );
                        let failover = if progress <= 10.0 {
                            propagation_download_attempt_failover(
                                live.as_ref(),
                                &bridge,
                                &router,
                                pn_hash,
                                &pn_hex,
                                &mut failover_round,
                                &mut tried_interfaces,
                                &mut blocked_ifaces,
                                &mut blocked_vias,
                                &live_ifaces,
                                &mut current_iface,
                                &mut current_via,
                                &mut path_hops,
                                &mut active_link_hops,
                            )
                            .await
                        } else {
                            DownloadFailover::Exhausted
                        };
                        if failover == DownloadFailover::Restarted {
                            continue 'attempt;
                        }
                        if failover == DownloadFailover::Abandoned && run_ended() {
                            break 'attempt;
                        }
                        record_path_failover_attempt(
                            &mut tried_interfaces,
                            &mut blocked_ifaces,
                            &mut blocked_vias,
                            current_iface.as_deref(),
                            current_via.as_deref(),
                        );
                        let message = terminal_download_failure(
                            &bridge,
                            progress,
                            failover_round,
                            &tried_interfaces,
                        );
                        // An abandoned failover no longer owns the client; aborting it
                        // here would end the newer download that took it over.
                        if failover != DownloadFailover::Abandoned {
                            let pending = bridge.cancel_client_download();
                            if !pending.is_empty() {
                                let router = router.lock().await;
                                deliver_client_download_messages(&router, &pending);
                            }
                        }
                        run_guarded(&|| {
                            emit_progress(false, 0.0, Some(&message));
                        });
                        break 'attempt;
                    }
                    ClientDownloadPoll::Complete {
                        messages,
                        listed,
                        downloaded,
                    } => {
                        let delivered = messages.len();
                        {
                            let router = router.lock().await;
                            if let Some(ref cb) = router.delivery_callback {
                                for msg in &messages {
                                    cb(msg);
                                }
                            }
                        }
                        tracing::info!(
                            target: "propagation-retrieve",
                            pn_hash = %pn_hex,
                            listed,
                            downloaded,
                            delivered,
                            retrieve_mode,
                            "client /get download Completes"
                        );
                        run_guarded(&|| {
                            emit_progress(false, 100.0, None);
                        });
                        break 'attempt;
                    }
                }
            }
        }
        clear_pins();
    });
    true
}

/// Pick the next Host periodic `/get` target: Prefer/outbound first when peered
/// and identity-known, else round-robin over alive peered remotes.
fn next_host_periodic_get_target(
    router: &LxmRouter,
    preferred: Option<[u8; 16]>,
    driver: &LxmfOutboundDriver,
    rr: &mut usize,
) -> Option<[u8; 16]> {
    let identity_known = |hash: &[u8; 16]| driver.identity_known_for(&hex::encode(hash));
    if let Some(pref) = preferred
        && let Some(peer) = router.peers.get(&pref)
        && peer.alive
        && identity_known(&pref)
    {
        return Some(pref);
    }
    let mut candidates: Vec<[u8; 16]> = router
        .peers
        .values()
        .filter(|p| p.alive && identity_known(&p.destination_hash))
        .map(|p| p.destination_hash)
        .collect();
    if candidates.is_empty() {
        return None;
    }
    candidates.sort_unstable();
    let idx = *rr % candidates.len();
    *rr = rr.wrapping_add(1);
    Some(candidates[idx])
}

/// Pure announce classification for propagation sync targets.
///
/// `entries` is `(dest_hash_hex, name_hash)` pairs from recent announces.
/// While Host PN is on, push inventory to peered PNs (lxmd `drive_pending_peer_syncs` parity).
///
/// Skips when the shared sync task is busy or a user Sync/deposit owns the PN Link.
fn drive_local_host_peer_sync(
    propagation: &Arc<PropagationBridge>,
    router: &mut LxmRouter,
    driver: &mut LxmfOutboundDriver,
    local_identity_hash: [u8; 16],
) {
    propagation.drain_peering_key_results(router);

    let offer_generation = match propagation.local_node().lock() {
        Ok(node) => node.offer_generation(),
        Err(_) => return,
    };

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64();
    let pass = router.sync_peers(now, offer_generation);
    if !pass.culled.is_empty() {
        tracing::debug!(
            target: "propagation-sync",
            culled = pass.culled.len(),
            "culled unreachable host propagation peers"
        );
    }
    let Some(peer_hash) = pass.selected else {
        return;
    };
    let Some(peer) = router.peers.get(&peer_hash) else {
        return;
    };
    if !peer.stamp_costs_known() {
        return;
    }
    if peer.peering_cost > 0.0 && !peer.peering_key_ready() {
        if propagation.peering_key_job_inflight(&peer_hash) {
            return;
        }
        let peer_hex = hex::encode(peer_hash);
        let Some(pub_key) = driver.public_key_for(&peer_hex) else {
            tracing::debug!(
                target: "propagation-sync",
                peer = %peer_hex,
                "host peer sync postponed until identity is known"
            );
            return;
        };
        let Ok(peer_identity) = Identity::from_public_key(&pub_key) else {
            return;
        };
        propagation.spawn_peering_key_job(
            peer_hash,
            peer.peering_cost,
            peer_identity.hash,
            local_identity_hash,
        );
        return;
    }

    if driver.has_inflight_delivery_to(&peer_hash) {
        return;
    }

    let ready_policy = OutboundOfferPolicy::from(peer);
    if peer.peering_cost > 0.0 && ready_policy.peering_key.is_empty() {
        return;
    }

    if propagation.start_sync_with_policy(ready_policy) {
        if let Some(peer) = router.peers.get_mut(&peer_hash) {
            peer.begin_sync();
        }
        driver.set_propagation_sync_target(Some(peer_hash));
        tracing::info!(
            target: "propagation-sync",
            peer = %hex::encode(peer_hash),
            "local host queued outbound peer inventory sync"
        );
    } else if propagation.last_establish_error() == Some("LinkCostTooHigh")
        && let Some(peer) = router.peers.get_mut(&peer_hash)
    {
        // Alive peers ignore backoff, so skip this generation instead of
        // reselecting a destination whose announced link cost we will not grind.
        peer.mark_offer_generation_processed(offer_generation);
        tracing::info!(
            target: "propagation-sync",
            peer = %hex::encode(peer_hash),
            "local host skipped peer whose announced link cost is above the sidecar budget"
        );
    }
}

fn classify_propagation_target_name_hashes(
    destination_hex: &str,
    entries: &[(String, [u8; 10])],
    prop_nh: &[u8; 10],
    delivery_nh: &[u8; 10],
) -> &'static str {
    let key = destination_hex.to_lowercase();
    for (dest_hex, name_hash) in entries {
        if dest_hex.to_lowercase() != key {
            continue;
        }
        if name_hash == prop_nh {
            return "propagation";
        }
        if name_hash == delivery_nh {
            return "delivery";
        }
        return "other";
    }
    "unknown"
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;

    #[tokio::test]
    async fn soft_restart_releases_old_lxmf_and_games_state_and_keeps_gatt() {
        let dir = tempfile::tempdir().expect("temp stack");
        let config_dir = dir.path().join("config");
        let storage_dir = dir.path().join("storage");
        std::fs::create_dir_all(&config_dir).expect("config directory");
        std::fs::write(
            config_dir.join("config"),
            "[reticulum]\n  share_instance = No\n  enable_transport = No\n[interfaces]\n",
        )
        .expect("isolated config");
        let (events, _) = broadcast::channel(256);
        let stack =
            Arc::new(Box::pin(StackHandle::bootstrap(config_dir, storage_dir, events)).await);
        stack
            .identity_generate(None, false)
            .await
            .expect("identity");
        stack.attach_live().await.expect("first stack");
        let original = stack.live_opt().expect("attached");
        let old_router = Arc::downgrade(&original.router);
        let old_games = Arc::downgrade(&original.games_session);
        let gatt = Arc::clone(stack.gatt());
        drop(original);

        stack.soft_restart().await.expect("restart");

        assert!(
            old_router.upgrade().is_none(),
            "old LXMF loop retained its router"
        );
        assert!(
            old_games.upgrade().is_none(),
            "old Games subscriber survived restart"
        );
        assert!(Arc::ptr_eq(&gatt, stack.gatt()));
        assert!(stack.rns_ready().await);
        assert!(stack.lxmf_ready().await);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn scan_mode_soft_restart_suppresses_lxmf_delivery_announces() {
        rns_runtime::destination_stamper::configure(
            rns_transport::stamps::StampPolicy {
                stamp_destinations: false,
                ..rns_transport::stamps::StampPolicy::default()
            },
            None,
        );
        let dir = tempfile::tempdir().expect("temp stack");
        let config_dir = dir.path().join("config");
        let storage_dir = dir.path().join("storage");
        std::fs::create_dir_all(&config_dir).expect("config directory");
        std::fs::write(
            config_dir.join("config"),
            "[reticulum]\n  share_instance = No\n  enable_transport = No\n[interfaces]\n",
        )
        .expect("isolated config");
        let (events, _) = broadcast::channel(256);
        let stack =
            Arc::new(Box::pin(StackHandle::bootstrap(config_dir, storage_dir, events)).await);
        stack
            .identity_generate(None, false)
            .await
            .expect("identity");
        stack
            .soft_restart_with_suppressed_announces(true)
            .await
            .expect("scan-mode restart");
        let live = stack.live_opt().expect("attached");
        assert!(live.suppress_announces);

        tokio::time::sleep(Duration::from_millis(2300)).await;
        assert!(
            live.last_lxmf_announce_at
                .lock()
                .expect("announce timestamp lock")
                .is_none(),
            "scan-mode restart must not send startup LXMF delivery announce"
        );
        drop(live);

        stack.soft_restart().await.expect("normal restart");
        let restored = stack.live_opt().expect("attached");
        assert!(!restored.suppress_announces);
        rns_runtime::destination_stamper::configure(
            rns_transport::stamps::StampPolicy {
                stamp_destinations: false,
                ..rns_transport::stamps::StampPolicy::default()
            },
            None,
        );
        tokio::time::sleep(Duration::from_millis(2300)).await;
        assert!(
            restored
                .last_lxmf_announce_at
                .lock()
                .expect("announce timestamp lock")
                .is_some(),
            "normal restart should send the startup LXMF delivery announce"
        );
        drop(restored);
        stack.detach_live().await.expect("cleanup live stack");
    }

    /// Attached stack with no interfaces, its first messagestore load already finished.
    async fn isolated_live_stack(dir: &std::path::Path) -> Arc<StackHandle> {
        isolated_live_stack_with_events(dir).await.0
    }

    /// [`isolated_live_stack`] that keeps the event stream, so a test reads what the app gets.
    async fn isolated_live_stack_with_events(
        dir: &std::path::Path,
    ) -> (Arc<StackHandle>, broadcast::Receiver<String>) {
        let config_dir = dir.join("config");
        let storage_dir = dir.join("storage");
        std::fs::create_dir_all(&config_dir).expect("config directory");
        std::fs::write(
            config_dir.join("config"),
            "[reticulum]\n  share_instance = No\n  enable_transport = No\n[interfaces]\n",
        )
        .expect("isolated config");
        let (events, events_rx) = broadcast::channel(256);
        let stack =
            Arc::new(Box::pin(StackHandle::bootstrap(config_dir, storage_dir, events)).await);
        stack
            .identity_generate(None, false)
            .await
            .expect("identity");
        stack.attach_live().await.expect("live stack");
        stack
            .live_opt()
            .expect("attached")
            .wait_propagation_messagestore_loaded()
            .await
            .expect("first messagestore load");
        (stack, events_rx)
    }

    /// `(text, message_hash)` of the next `lxmf_message` frame the app would receive, polled.
    async fn next_app_message(
        events: &mut broadcast::Receiver<String>,
    ) -> Option<(String, String)> {
        use tokio::sync::broadcast::error::TryRecvError;
        for _ in 0..100 {
            loop {
                match events.try_recv() {
                    Ok(frame) => {
                        let Ok(frame) = serde_json::from_str::<serde_json::Value>(&frame) else {
                            continue;
                        };
                        if frame["type"] == "lxmf_message" {
                            let payload = &frame["payload"];
                            return Some((
                                payload["text"].as_str().unwrap_or_default().to_string(),
                                payload["message_hash"]
                                    .as_str()
                                    .unwrap_or_default()
                                    .to_string(),
                            ));
                        }
                    }
                    Err(TryRecvError::Lagged(_)) => {}
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Closed) => return None,
                }
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        None
    }

    #[tokio::test]
    async fn local_prop_sync_answers_at_once_while_the_messagestore_load_holds_the_node() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        // Stand in for a long load: the result is pending and the scan holds the node.
        live.propagation.set_messagestore_load_result_for_test(None);
        let node = live.propagation.local_node();
        let (held_tx, held_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let load = std::thread::spawn(move || {
            let _scan = node.lock().expect("node lock");
            held_tx.send(()).expect("node held");
            let _ = release_rx.recv();
        });
        held_rx.recv().expect("node held");

        let answer = tokio::time::timeout(
            Duration::from_secs(3),
            stack.start_propagation_sync("local-prop"),
        )
        .await;

        release_tx.send(()).expect("end the load");
        load.join().expect("load thread");
        live.propagation
            .set_messagestore_load_result_for_test(Some(Ok(())));
        assert_eq!(
            answer.expect("local-prop Sync waited on the messagestore load"),
            Err("PROPAGATION_LOCAL_STORE_LOADING".to_string()),
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn soft_restart_with_a_drain_waiting_on_the_load_releases_the_old_stack() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        live.propagation.set_messagestore_load_result_for_test(None);
        assert_eq!(
            stack.start_propagation_sync("local-prop").await,
            Err("PROPAGATION_LOCAL_STORE_LOADING".to_string()),
        );
        let old_router = Arc::downgrade(&live.router);
        let old_propagation = Arc::downgrade(&live.propagation);
        drop(live);

        stack.soft_restart().await.expect("restart");

        assert!(
            old_router.upgrade().is_none(),
            "the drain waiting on the load kept the old router"
        );
        assert!(
            old_propagation.upgrade().is_none(),
            "the drain waiting on the load kept the old propagation store"
        );
        stack.detach_live().await.expect("cleanup live stack");
    }

    /// Send every message the router hands to Chat into a channel the test reads.
    async fn capture_deliveries(
        router: &Arc<tokio::sync::Mutex<LxmRouter>>,
    ) -> std::sync::mpsc::Receiver<String> {
        let (tx, rx) = std::sync::mpsc::channel();
        router.lock().await.delivery_callback = Some(Box::new(move |message: &LxMessage| {
            let _ = tx.send(message.content_text().to_string());
        }));
        rx
    }

    /// Next message handed to Chat, polled so the runtime keeps running the drain task.
    async fn next_delivery(deliveries: &std::sync::mpsc::Receiver<String>) -> Option<String> {
        for _ in 0..100 {
            if let Ok(text) = deliveries.try_recv() {
                return Some(text);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        None
    }

    /// How many of our messages the local store lists, waiting out brief holds of the node by
    /// the live stack's own background work (the hook answers `None` while it is held).
    async fn own_mail_listed(propagation: &PropagationBridge) -> Option<usize> {
        for _ in 0..100 {
            if let Some(listed) = propagation.own_mail_listed_for_test() {
                return Some(listed);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        None
    }

    /// True once a drain has taken our mail for Chat (it waits in the store for the app).
    async fn wait_until_own_mail_taken(propagation: &PropagationBridge) -> bool {
        for _ in 0..150 {
            if propagation.local_inbox_pending_for_test() > 0 {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    /// True once none of our mail is left in the local store.
    async fn wait_until_store_holds_none_of_our_mail(propagation: &PropagationBridge) -> bool {
        for _ in 0..150 {
            if propagation.own_mail_listed_for_test() == Some(0) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    #[tokio::test]
    async fn soft_restart_after_the_queued_drain_took_the_mail_still_delivers_it() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        let router = Arc::clone(&live.router);
        let deliveries = capture_deliveries(&router).await;
        live.propagation.set_messagestore_load_result_for_test(None);
        live.propagation
            .deposit_own_mail_for_test("queued during the load");
        assert_eq!(own_mail_listed(&live.propagation).await, Some(1));
        assert_eq!(
            stack.start_propagation_sync("local-prop").await,
            Err("PROPAGATION_LOCAL_STORE_LOADING".to_string()),
        );

        // The load ends and the queued drain takes the mail while delivery waits on the router.
        let held_router = Arc::clone(&router).lock_owned().await;
        live.propagation
            .set_messagestore_load_result_for_test(Some(Ok(())));
        assert!(
            wait_until_own_mail_taken(&live.propagation).await,
            "the queued drain never took the mail"
        );
        drop(live);

        let release_router = async {
            tokio::time::sleep(Duration::from_millis(300)).await;
            drop(held_router);
        };
        let (restarted, ()) = tokio::join!(stack.soft_restart(), release_router);
        restarted.expect("restart");

        assert_eq!(
            next_delivery(&deliveries).await.as_deref(),
            Some("queued during the load"),
            "a restart dropped mail the drain had already taken out of the store"
        );
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn local_prop_sync_dropped_after_the_drain_took_the_mail_still_delivers_it() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        let router = Arc::clone(&live.router);
        let deliveries = capture_deliveries(&router).await;
        live.propagation
            .deposit_own_mail_for_test("drained by a dropped request");
        assert_eq!(own_mail_listed(&live.propagation).await, Some(1));

        // The HTTP request is dropped (a client timeout) while delivery waits on the router.
        let held_router = Arc::clone(&router).lock_owned().await;
        let request = tokio::time::timeout(
            Duration::from_millis(500),
            stack.start_propagation_sync("local-prop"),
        )
        .await;
        assert!(
            request.is_err(),
            "the Sync finished while the router was held"
        );
        assert!(
            wait_until_own_mail_taken(&live.propagation).await,
            "the drain never took the mail"
        );
        drop(held_router);

        assert_eq!(
            next_delivery(&deliveries).await.as_deref(),
            Some("drained by a dropped request"),
            "a dropped Sync request lost mail the drain had already taken out of the store"
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn soft_restart_does_not_wait_for_a_started_drain_and_its_mail_still_arrives() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        let router = Arc::clone(&live.router);
        let deliveries = capture_deliveries(&router).await;
        live.propagation.set_messagestore_load_result_for_test(None);
        live.propagation
            .deposit_own_mail_for_test("taken before the restart");
        assert_eq!(own_mail_listed(&live.propagation).await, Some(1));
        assert_eq!(
            stack.start_propagation_sync("local-prop").await,
            Err("PROPAGATION_LOCAL_STORE_LOADING".to_string()),
        );

        // The load ends and the queued drain takes the mail while delivery waits on the router;
        // the router stays held through the whole restart (the real `prepare_stop`).
        let held_router = Arc::clone(&router).lock_owned().await;
        live.propagation
            .set_messagestore_load_result_for_test(Some(Ok(())));
        assert!(
            wait_until_own_mail_taken(&live.propagation).await,
            "the queued drain never took the mail"
        );
        drop(live);
        let restarted = tokio::time::timeout(Duration::from_secs(3), stack.soft_restart()).await;
        assert!(
            matches!(restarted, Ok(Ok(()))),
            "the restart waited on, or was blocked by, a drain held on the router: {restarted:?}"
        );
        drop(held_router);

        assert_eq!(
            next_delivery(&deliveries).await.as_deref(),
            Some("taken before the restart"),
            "a restart dropped mail the drain had already taken out of the store"
        );
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn local_prop_sync_after_a_stop_closed_the_drains_reports_not_live_and_keeps_the_mail() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        live.propagation
            .deposit_own_mail_for_test("left for the next stack");
        assert_eq!(own_mail_listed(&live.propagation).await, Some(1));

        // A stop has closed the drain set while this Sync still reaches the live bridge.
        live.local_drain_tasks.stop().await;
        assert_eq!(
            stack.start_propagation_sync("local-prop").await,
            Err("PROPAGATION_STACK_NOT_LIVE".to_string()),
            "a Sync whose drain never ran reported success"
        );
        assert_eq!(
            own_mail_listed(&live.propagation).await,
            Some(1),
            "the mail left the store although no drain ran"
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn local_prop_sync_drains_our_mail_once_and_answers_ok_after_delivery() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        let router = Arc::clone(&live.router);
        let deliveries = capture_deliveries(&router).await;
        live.propagation
            .deposit_own_mail_for_test("drained by a Sync");
        assert_eq!(own_mail_listed(&live.propagation).await, Some(1));

        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        assert_eq!(
            deliveries.try_recv().ok().as_deref(),
            Some("drained by a Sync"),
            "the Sync answered before its mail reached Chat"
        );
        assert!(
            deliveries.try_recv().is_err(),
            "the Sync delivered the mail twice"
        );
        // This callback never buffers the message for the app, so the drain retires it itself.
        assert!(wait_until_store_holds_none_of_our_mail(&live.propagation).await);
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn local_prop_sync_hands_our_mail_to_the_app_and_keeps_it_in_the_store() {
        let dir = tempfile::tempdir().expect("temp stack");
        let (stack, mut events) = isolated_live_stack_with_events(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        live.propagation
            .deposit_own_mail_for_test("held until the app confirms it");

        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        let (text, _) = next_app_message(&mut events)
            .await
            .expect("the app received our mail");
        assert_eq!(text, "held until the app confirms it");
        assert_eq!(
            own_mail_listed(&live.propagation).await,
            Some(1),
            "the Sync deleted our mail before the app confirmed it"
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn a_drain_larger_than_the_inbound_ring_keeps_all_of_it_for_the_app() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        let count = crate::stack::lxmf_inbound_log::MAX_LXMF_INBOUND_LOG + 1;
        for n in 0..count {
            live.propagation
                .deposit_own_mail_for_test(&format!("message {n} of a long backlog"));
        }

        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        // Let every drain task finish, the confirmation of consumed mail included.
        live.local_drain_tasks.finish(Duration::from_secs(30)).await;
        assert_eq!(
            own_mail_listed(&live.propagation).await,
            Some(count),
            "mail the app never confirmed left the store"
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn a_second_sync_in_the_same_process_keeps_unconfirmed_mail_without_sending_it_again() {
        let dir = tempfile::tempdir().expect("temp stack");
        let (stack, mut events) = isolated_live_stack_with_events(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        live.propagation
            .deposit_own_mail_for_test("the app has not confirmed this yet");
        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        let (_, first_hash) = next_app_message(&mut events).await.expect("first delivery");

        // The inbound ring still holds the message, so a second take in this process does not
        // send it again; the app can still read it from the ring (`GET /api/v1/lxmf/recent`).
        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        assert_eq!(next_app_message(&mut events).await, None);
        assert_eq!(own_mail_listed(&live.propagation).await, Some(1));

        assert_eq!(
            stack.acknowledge_inbound_lxmf(std::slice::from_ref(&first_hash)),
            Ok(1)
        );
        assert!(wait_until_store_holds_none_of_our_mail(&live.propagation).await);
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn mail_the_app_never_confirmed_survives_a_restart_and_reaches_the_app_again() {
        let dir = tempfile::tempdir().expect("temp stack");
        let (stack, mut events) = isolated_live_stack_with_events(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        live.propagation
            .deposit_own_mail_for_test("sent while the app was quitting");
        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        let (_, first_hash) = next_app_message(&mut events).await.expect("first delivery");
        drop(live);

        // No confirmation came (the app quit and the process ended); the next process opens
        // the same folders with a fresh event stream and inbound ring.
        stack.detach_live().await.expect("stop the first process");
        drop(stack);
        let (stack, mut events) = reopen_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached again");
        assert_eq!(
            own_mail_listed(&live.propagation).await,
            Some(1),
            "mail the app never confirmed was lost"
        );
        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        let (text, hash) = next_app_message(&mut events)
            .await
            .expect("the mail reaches the app again");
        assert_eq!(
            (text.as_str(), hash),
            ("sent while the app was quitting", first_hash)
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    /// A new stack over the folders an earlier one used, as the next process opens them (the
    /// identity generated before is loaded, not replaced).
    async fn reopen_live_stack(
        dir: &std::path::Path,
    ) -> (Arc<StackHandle>, broadcast::Receiver<String>) {
        let (events, events_rx) = broadcast::channel(256);
        let stack = Arc::new(
            Box::pin(StackHandle::bootstrap(
                dir.join("config"),
                dir.join("storage"),
                events,
            ))
            .await,
        );
        stack.attach_live().await.expect("live stack");
        stack
            .live_opt()
            .expect("attached")
            .wait_propagation_messagestore_loaded()
            .await
            .expect("messagestore load");
        (stack, events_rx)
    }

    #[tokio::test]
    async fn mail_the_sidecar_consumes_itself_leaves_the_store_without_the_app() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        // A callback that never buffers the message stands for the sidecar consuming it (a game
        // move, or mail that is not incoming): the app never gets it, so it never confirms it.
        let deliveries = capture_deliveries(&live.router).await;
        live.propagation.deposit_own_mail_for_test("a game move");

        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        assert_eq!(
            next_delivery(&deliveries).await.as_deref(),
            Some("a game move")
        );
        assert!(
            wait_until_store_holds_none_of_our_mail(&live.propagation).await,
            "mail no one will confirm stayed in the store"
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn mail_the_app_confirms_leaves_the_store() {
        let dir = tempfile::tempdir().expect("temp stack");
        let (stack, mut events) = isolated_live_stack_with_events(dir.path()).await;
        let live = stack.live_opt().expect("attached");
        let id = live
            .propagation
            .deposit_own_mail_for_test("confirmed by the app");
        assert_eq!(stack.start_propagation_sync("local-prop").await, Ok(()));
        let (_, hash) = next_app_message(&mut events)
            .await
            .expect("the app received our mail");
        assert_eq!(hash, hex::encode(id));
        assert_eq!(own_mail_listed(&live.propagation).await, Some(1));

        assert_eq!(
            stack.acknowledge_inbound_lxmf(&[hash.to_uppercase()]),
            Ok(1)
        );
        assert!(
            wait_until_store_holds_none_of_our_mail(&live.propagation).await,
            "confirmed mail stayed in the store"
        );
        drop(live);
        stack.detach_live().await.expect("cleanup live stack");
    }

    #[tokio::test]
    async fn inbound_confirmation_refuses_bad_input_and_a_stack_that_is_not_live() {
        let dir = tempfile::tempdir().expect("temp stack");
        let stack = isolated_live_stack(dir.path()).await;
        assert_eq!(
            stack.acknowledge_inbound_lxmf(&["zz".repeat(32)]),
            Err("INVALID_MESSAGE_HASH".to_string())
        );
        assert_eq!(
            stack.acknowledge_inbound_lxmf(&["ab".repeat(31)]),
            Err("INVALID_MESSAGE_HASH".to_string())
        );
        let too_many = vec!["ab".repeat(32); MAX_INBOUND_ACK_HASHES + 1];
        assert_eq!(
            stack.acknowledge_inbound_lxmf(&too_many),
            Err("TOO_MANY_MESSAGE_HASHES".to_string())
        );
        assert_eq!(stack.acknowledge_inbound_lxmf(&[]), Ok(0));
        stack.detach_live().await.expect("detach");
        assert_eq!(
            stack.acknowledge_inbound_lxmf(&["ab".repeat(32)]),
            Err("PROPAGATION_STACK_NOT_LIVE".to_string())
        );
    }
}

#[cfg(test)]
mod announce_display_name_tests {
    use super::*;

    #[test]
    fn classify_propagation_target_accepts_prop_and_unknown() {
        let prop_nh = rns_identity::name_hash::name_hash("lxmf.propagation");
        let delivery_nh = rns_identity::name_hash::name_hash("lxmf.delivery");
        let dest = "aabbccddeeff00112233445566778899";
        let other_nh = [0u8; 10];
        assert_eq!(
            classify_propagation_target_name_hashes(
                dest,
                &[(dest.to_string(), prop_nh)],
                &prop_nh,
                &delivery_nh,
            ),
            "propagation"
        );
        assert_eq!(
            classify_propagation_target_name_hashes(
                dest,
                &[(dest.to_string(), delivery_nh)],
                &prop_nh,
                &delivery_nh,
            ),
            "delivery"
        );
        assert_eq!(
            classify_propagation_target_name_hashes(
                dest,
                &[(dest.to_string(), other_nh)],
                &prop_nh,
                &delivery_nh,
            ),
            "other"
        );
        assert_eq!(
            classify_propagation_target_name_hashes(dest, &[], &prop_nh, &delivery_nh),
            "unknown"
        );
        assert_eq!(
            classify_propagation_target_name_hashes(
                dest,
                &[("ffffffffffff00112233445566778899".into(), prop_nh)],
                &prop_nh,
                &delivery_nh,
            ),
            "unknown"
        );
    }

    #[test]
    fn path_table_added_hashes_reports_only_new_membership() {
        let prev: HashSet<String> = ["aa".into(), "bb".into()].into_iter().collect();
        let next: HashSet<String> = ["bb".into(), "cc".into()].into_iter().collect();
        let mut added = path_table_added_hashes(&prev, &next);
        added.sort();
        assert_eq!(added, vec!["cc".to_string()]);
    }

    #[test]
    fn peer_route_fields_equal_includes_public_key() {
        let base = PeerRow {
            destination_hash: "aa".into(),
            display_name: Some("Alice".into()),
            hops: Some(1),
            last_seen: Some(1),
            interface: Some("tcp".into()),
            path_hash: Some("bb".into()),
            via_hash: Some("cc".into()),
            public_key: Some("dd".repeat(64)),
        };
        let mut other = base.clone();
        other.last_seen = Some(99);
        other.display_name = Some("Bob".into());
        assert!(peer_route_fields_equal(&base, &other));
        other.public_key = Some("ee".repeat(64));
        assert!(!peer_route_fields_equal(&base, &other));
        other.public_key = None;
        assert!(!peer_route_fields_equal(&base, &other));
    }

    #[test]
    fn force_path_refresh_rejects_stale_route_until_absent_then_accepts_refresh() {
        // Existing stale route still installed — must not accept yet.
        assert!(!force_path_refresh_accepts_current_path(true, true, false));
        // After DropPath absence was observed, a reinstalled path is acceptable.
        assert!(force_path_refresh_accepts_current_path(true, true, true));
        // Non-force / first discovery: any installed path is fine.
        assert!(force_path_refresh_accepts_current_path(false, true, false));
        assert!(force_path_refresh_accepts_current_path(true, false, false));
    }

    #[test]
    fn request_path_force_clears_peer_via_without_outbound_cache() {
        use super::lxmf_outbound::LxmfOutboundDriver;
        use rns_identity::identity::Identity;
        use std::collections::HashMap;
        use tokio::sync::mpsc;

        let hash = "d765e919676aa0340412a1afae006553";
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        assert!(!driver.has_path_to(hash));

        let mut peer_via_cache: HashMap<String, String> =
            HashMap::from([(hash.to_lowercase(), "TTP_TCP".into())]);

        // Mirrors request_path_force cleanup (must run even when has_path_to is false).
        driver.clear_path_to(hash);
        peer_via_cache.remove(&hash.to_lowercase());

        assert!(!driver.has_path_to(hash));
        assert!(!peer_via_cache.contains_key(hash));
    }

    #[test]
    fn cleared_count_from_drop_path_table_maps_every_response_kind() {
        assert_eq!(
            cleared_count_from_drop_path_table(Some(TransportQueryResponse::IntResult(0))),
            Ok(0)
        );
        assert_eq!(
            cleared_count_from_drop_path_table(Some(TransportQueryResponse::IntResult(7))),
            Ok(7)
        );
        // Timeout: count unknown, but callers still clear local caches.
        assert!(
            cleared_count_from_drop_path_table(None)
                .unwrap_err()
                .contains("timed out")
        );
        // Wrong variant must not be silently reported as a successful clear.
        assert!(
            cleared_count_from_drop_path_table(Some(TransportQueryResponse::Ok))
                .unwrap_err()
                .contains("unexpected"),
            "unexpected variants must surface as an error"
        );
    }

    #[test]
    fn drop_path_table_clears_driver_and_peer_via_cache() {
        use super::lxmf_outbound::{LxmfOutboundDriver, PathTableRoute};
        use rns_identity::identity::Identity;
        use std::collections::HashMap;
        use tokio::sync::mpsc;

        let hash = "d765e919676aa0340412a1afae006553";
        let dest_hash: [u8; 16] = hex::decode(hash).unwrap().try_into().unwrap();
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 3,
            hex_key: hash.to_string(),
            interface: Some("TTP_TCP".into()),
            via: None,
        }]);
        assert!(driver.has_path_to(hash));

        let mut peer_via_cache: HashMap<String, String> =
            HashMap::from([(hash.to_lowercase(), "TTP_TCP".into())]);

        // Mirrors drop_path_table cleanup (transport DropPath Table happens via query_control).
        driver.clear_all_paths();
        peer_via_cache.clear();

        assert!(!driver.has_path_to(hash));
        assert!(peer_via_cache.is_empty());
    }

    #[test]
    fn force_path_refresh_simulates_stale_then_refreshed_route() {
        // Simulate ensure_path_for_direct force wait: start with stale path present.
        let had_path_at_start = true;
        let force = true;
        let mut saw_path_absent = false;

        // Tick 1: stale path still present → do not accept.
        let has_path = true;
        assert!(
            has_path
                && !force_path_refresh_accepts_current_path(
                    force,
                    had_path_at_start,
                    saw_path_absent
                ),
            "must not accept stale route before DropPath absence"
        );

        // Tick 2: DropPath cleared the route.
        let has_path = false;
        if !has_path {
            saw_path_absent = true;
        }
        assert!(saw_path_absent);

        // Tick 3: RequestPath installed a refreshed route (fewer hops).
        let has_path = true;
        let hops_after = Some(2u8);
        assert!(force_path_refresh_accepts_current_path(
            force,
            had_path_at_start,
            saw_path_absent
        ));
        assert!(has_path);
        assert_eq!(hops_after, Some(2));
    }

    #[test]
    fn rrc_connect_empty_slots_rediscovery_requests_path_then_rejects() {
        // Mirrors LiveBridge::rrc_connect when the first best_rrc_path_route is
        // empty: forced RequestPath + outbound refresh + second select, then
        // "path not ready" when rediscovery still yields no route.
        use std::cell::RefCell;

        let steps: RefCell<Vec<&'static str>> = RefCell::new(Vec::new());
        let ensure_budgets: RefCell<Vec<Duration>> = RefCell::new(Vec::new());
        let refresh_budgets: RefCell<Vec<Duration>> = RefCell::new(Vec::new());
        let select_budgets: RefCell<Vec<Duration>> = RefCell::new(Vec::new());

        let first_route: Option<(u8, Option<String>)> = None;
        assert!(first_route.is_none());

        let second = rrc_empty_slot_rediscovery_sync(
            RRC_CONNECT_PATH_REDISCOVERY_BUDGET,
            |budget| {
                steps.borrow_mut().push("forced_request_path");
                ensure_budgets.borrow_mut().push(budget);
            },
            |budget| {
                steps.borrow_mut().push("refresh_outbound_path_table");
                refresh_budgets.borrow_mut().push(budget);
            },
            |budget| {
                steps.borrow_mut().push("second_route_selection");
                select_budgets.borrow_mut().push(budget);
                None
            },
        );

        assert_eq!(
            steps.into_inner(),
            [
                "forced_request_path",
                "refresh_outbound_path_table",
                "second_route_selection"
            ]
        );
        let ensure_budgets = ensure_budgets.into_inner();
        let refresh_budgets = refresh_budgets.into_inner();
        let select_budgets = select_budgets.into_inner();
        assert_eq!(ensure_budgets.len(), 1);
        assert!(ensure_budgets[0] <= RRC_CONNECT_PATH_REDISCOVERY_BUDGET);
        assert_eq!(refresh_budgets.len(), 1);
        assert!(refresh_budgets[0] <= ensure_budgets[0]);
        assert_eq!(select_budgets.len(), 1);
        assert!(select_budgets[0] <= refresh_budgets[0]);
        assert!(second.is_none());
        let rejected = rrc_path_not_ready_response();
        assert_eq!(rejected["ok"], false);
        assert_eq!(rejected["error"], "path not ready");
    }

    #[test]
    fn rrc_connect_empty_slots_rediscovery_accepts_second_route() {
        let second = rrc_empty_slot_rediscovery_sync(
            RRC_CONNECT_PATH_REDISCOVERY_BUDGET,
            |_| {},
            |_| {},
            |_| Some((2, Some("TCP Client Interface".into()))),
        );
        assert_eq!(second, Some((2, Some("TCP Client Interface".into()))));
    }

    #[test]
    fn rrc_rediscovery_remaining_is_none_when_deadline_elapsed() {
        let past = tokio::time::Instant::now() - Duration::from_secs(1);
        assert!(rrc_rediscovery_remaining(past).is_none());
        let future = tokio::time::Instant::now() + Duration::from_secs(2);
        let rem = rrc_rediscovery_remaining(future).expect("future deadline");
        assert!(rem <= Duration::from_secs(2));
        assert!(!rem.is_zero());
    }

    #[test]
    fn rrc_connect_deadline_starts_at_http_entry_and_covers_preflight() {
        let start = tokio::time::Instant::now();
        let deadline = initial_connect_deadline_from(start);
        assert_eq!(
            deadline.saturating_duration_since(start),
            Duration::from_secs(120)
        );
        let after_preflight = start + Duration::from_secs(16);
        let remaining = deadline.saturating_duration_since(after_preflight);
        assert!(remaining < Duration::from_secs(120));
        assert!(remaining > Duration::from_secs(100));
        // 135s proxy timeout still has margin after a 120s sidecar budget.
        assert!(Duration::from_secs(135) > Duration::from_secs(120));
    }

    #[test]
    fn force_path_refresh_timeout_rejects_never_absent_stale_route() {
        // DropPath failed / path never cleared — timeout must not accept stale route.
        let has_path = true;
        let saw_path_absent = false;
        assert!(
            !(has_path && force_path_refresh_accepts_current_path(true, true, saw_path_absent))
        );
        // Absence observed then path reinstalled — timeout may accept.
        assert!(has_path && force_path_refresh_accepts_current_path(true, true, true));
        // Absence observed but no path came back — reject.
        let has_path = false;
        assert!(!(has_path && force_path_refresh_accepts_current_path(true, true, true)));
        // Non-force discovery with a path present — accept.
        let has_path = true;
        assert!(has_path && force_path_refresh_accepts_current_path(false, false, false));
    }

    #[test]
    fn nomad_remote_error_json_includes_egress_and_link_budget_when_known() {
        let with_diag = nomad_remote_error_json(&NomadRemoteQueryError {
            code: "link_timeout".into(),
            egress: Some("tcp"),
            path_hops: Some(1),
            link_hops: Some(3),
            timeout_secs: Some(45),
            force_path_ok: Some(true),
            path_ensure_kind: None,
            raw_error: Some("timed out waiting for link proof".into()),
            elapsed_ms: Some(18_250),
            tried_interfaces: Some(vec!["Ratspeak".into(), "RNS_Transport_US-East".into()]),
            failover_rounds: Some(1),
            last_iface: Some("RNS_Transport_US-East".into()),
        });
        assert_eq!(with_diag["ok"], false);
        assert_eq!(with_diag["error"], "link_timeout");
        assert_eq!(with_diag["egress"], "tcp");
        assert_eq!(with_diag["path_hops"], 1);
        assert_eq!(with_diag["link_hops"], 3);
        assert_eq!(with_diag["proof_budget_secs"], 45);
        assert_eq!(with_diag["timeout_secs"], 45);
        assert_eq!(with_diag["force_path_ok"], true);
        assert_eq!(with_diag["elapsed_ms"], 18250);
        assert_eq!(with_diag["raw_error"], "timed out waiting for link proof");
        assert_eq!(
            with_diag["tried_interfaces"],
            serde_json::json!(["Ratspeak", "RNS_Transport_US-East"])
        );
        assert_eq!(with_diag["failover_rounds"], 1);
        assert_eq!(with_diag["iface"], "RNS_Transport_US-East");

        let without = nomad_remote_error_json(&NomadRemoteQueryError {
            code: "missing_identity_hash".into(),
            egress: None,
            path_hops: None,
            link_hops: None,
            timeout_secs: None,
            force_path_ok: None,
            path_ensure_kind: None,
            raw_error: None,
            elapsed_ms: None,
            tried_interfaces: None,
            failover_rounds: None,
            last_iface: None,
        });
        assert_eq!(without["ok"], false);
        assert_eq!(without["error"], "missing_identity_hash");
        assert!(without.get("egress").is_none());
        assert!(without.get("link_hops").is_none());
        assert!(without.get("timeout_secs").is_none());
        assert!(without.get("failover_rounds").is_none());
        assert!(without.get("iface").is_none());
    }

    #[test]
    fn nomad_remote_ok_json_includes_link_budget_fields() {
        let mut out = serde_json::json!({ "ok": true, "content": "hi" });
        merge_nomad_remote_ok_fields(
            &mut out,
            &NomadRemoteQueryOk {
                egress: "tcp",
                timeout_secs: 45,
                path_hops: 1,
                link_hops: 3,
                force_path_ok: None,
                path_ensure_kind: None,
                elapsed_ms: 4200,
                resource_metadata: None,
            },
        );
        assert_eq!(out["egress"], "tcp");
        assert_eq!(out["path_hops"], 1);
        assert_eq!(out["link_hops"], 3);
        assert_eq!(out["proof_budget_secs"], 45);
        assert_eq!(out["timeout_secs"], 45);
        assert_eq!(out["elapsed_ms"], 4200);
        assert!(out.get("force_path_ok").is_none());
    }

    #[test]
    fn nomad_response_too_large_json_retains_link_budget_diagnostics() {
        let meta = NomadRemoteQueryOk {
            egress: "tcp",
            timeout_secs: 45,
            path_hops: 5,
            link_hops: 5,
            force_path_ok: Some(false),
            path_ensure_kind: Some("cached_hit"),
            elapsed_ms: 1200,
            resource_metadata: None,
        };
        // Same helper used by remote page and file oversized branches.
        let out = nomad_response_too_large_json(&meta);
        assert_eq!(out["ok"], false);
        assert_eq!(out["error"], "response_too_large");
        assert_eq!(out["egress"], "tcp");
        assert_eq!(out["path_hops"], 5);
        assert_eq!(out["link_hops"], 5);
        assert_eq!(out["proof_budget_secs"], 45);
        assert_eq!(out["timeout_secs"], 45);
        assert_eq!(out["force_path_ok"], false);
        assert_eq!(out["path_ensure_kind"], "cached_hit");
        assert_eq!(out["elapsed_ms"], 1200);
    }

    #[test]
    fn force_path_refresh_timeout_accepts_fallthrough_when_never_absent() {
        // Nomad force refresh: path never left the table, but fall-through is on.
        assert!(force_path_refresh_timeout_accepts(
            true, true, true, false, true
        ));
        // Same never-absent stale route without fall-through must reject.
        assert!(!force_path_refresh_timeout_accepts(
            true, true, true, false, false
        ));
        // Absence observed then path back — accept even without fall-through.
        assert!(force_path_refresh_timeout_accepts(
            true, true, true, true, false
        ));
        // No path at timeout — never accept.
        assert!(!force_path_refresh_timeout_accepts(
            true, true, false, true, true
        ));
        // Force started without a path: accept whatever appeared (accept_existing unused).
        assert!(force_path_refresh_timeout_accepts(
            true, false, true, false, true
        ));
        assert!(force_path_refresh_timeout_accepts(
            true, false, true, false, false
        ));
        // Non-force first probe: path that appears by timeout is accepted even when
        // accept_existing_on_timeout is false (reserved for forced stale fall-through).
        assert!(force_path_refresh_timeout_accepts(
            false, false, true, true, false
        ));
        assert!(!force_path_refresh_timeout_accepts(
            false, false, false, true, false
        ));
    }

    #[test]
    fn path_ensure_kind_after_timeout_matches_accept_matrix() {
        // Same input matrix as force_path_refresh_timeout_accepts_fallthrough_when_never_absent.
        let cases: &[(bool, bool, bool, bool, bool, PathEnsureKind)] = &[
            // force, had_start, has_path, saw_absent, accept_existing → kind
            (true, true, true, false, true, PathEnsureKind::StaleAccept),
            (true, true, true, false, false, PathEnsureKind::Missing),
            (true, true, true, true, false, PathEnsureKind::Rediscovered),
            (true, true, false, true, true, PathEnsureKind::Missing),
            (true, false, true, false, true, PathEnsureKind::Rediscovered),
            (
                true,
                false,
                true,
                false,
                false,
                PathEnsureKind::Rediscovered,
            ),
            (
                false,
                false,
                true,
                true,
                false,
                PathEnsureKind::Rediscovered,
            ),
            (false, false, false, true, false, PathEnsureKind::Missing),
        ];
        for &(force, had_start, has_path, saw_absent, accept_existing, expected) in cases {
            let accept = force_path_refresh_timeout_accepts(
                force,
                had_start,
                has_path,
                saw_absent,
                accept_existing,
            );
            assert_eq!(
                path_ensure_kind_after_timeout(
                    accept,
                    force,
                    had_start,
                    saw_absent,
                    accept_existing,
                ),
                expected,
                "force={force} had_start={had_start} has_path={has_path} saw_absent={saw_absent} accept_existing={accept_existing} accept={accept}"
            );
        }
    }

    #[test]
    fn path_table_added_hashes_empty_when_membership_unchanged() {
        let prev: HashSet<String> = ["aa".into()].into_iter().collect();
        let next: HashSet<String> = ["aa".into()].into_iter().collect();
        assert!(
            path_table_added_hashes(&prev, &next).is_empty(),
            "{:?}",
            path_table_added_hashes(&prev, &next)
        );
    }

    #[test]
    fn parse_rrc_hub_announce_name_cbor_hub_key() {
        let mut buf = Vec::new();
        let map = ciborium::Value::Map(vec![
            (
                ciborium::Value::Text("proto".into()),
                ciborium::Value::Text("rrc".into()),
            ),
            (
                ciborium::Value::Text("v".into()),
                ciborium::Value::Integer(1.into()),
            ),
            (
                ciborium::Value::Text("hub".into()),
                ciborium::Value::Text("rnscommunity".into()),
            ),
        ]);
        ciborium::into_writer(&map, &mut buf).unwrap();
        assert_eq!(
            parse_rrc_hub_announce_name(Some(&buf)),
            Some("rnscommunity".into())
        );

        let mut stamped = buf.clone();
        stamped.extend_from_slice(&[0xC1, 0x00]);
        stamped.extend_from_slice(&[0x11; 14]);
        stamped.extend_from_slice(&[0x00, 0x00]);
        assert_eq!(
            parse_rrc_hub_announce_name(Some(&stamped)),
            Some("rnscommunity".into())
        );
        assert!(!rrc_hub_announce_is_stamped(Some(&buf)));
        assert!(rrc_hub_announce_is_stamped(Some(&stamped)));
        assert!(!rrc_hub_announce_is_stamped(Some(b"Legacy Hub")));
        assert!(!rrc_hub_announce_is_stamped(None));
        // Validated stamps are stripped before the handler callback. Name
        // parsing still uses the normalized payload; stamp status comes from
        // the recalled stamp value.
        assert_eq!(
            parse_rrc_hub_announce_name(Some(&buf)),
            Some("rnscommunity".into())
        );
        assert_eq!(
            rrc_hub_callback_announce_stamped(Some(&buf), true, Some(0.0)),
            Some(false)
        );
        assert_eq!(
            rrc_hub_callback_announce_stamped(Some(&buf), true, Some(8.5)),
            Some(true)
        );
        assert_eq!(
            rrc_hub_callback_announce_stamped(Some(&stamped), false, None),
            Some(true)
        );
        assert_eq!(
            rrc_hub_callback_announce_stamped(Some(&buf), false, None),
            None
        );
        assert_eq!(
            rrc_hub_callback_announce_stamped(Some(b"Legacy Hub"), true, Some(0.0)),
            Some(false)
        );
        assert_eq!(
            rrc_hub_callback_announce_stamped(Some(b"Legacy Hub"), true, None),
            None
        );
        assert_eq!(
            parse_rrc_hub_announce_name(Some(b"Legacy Hub")),
            Some("Legacy Hub".into())
        );
    }

    #[test]
    fn parse_rrc_hub_announce_name_rejects_lxmf_noise() {
        assert_eq!(parse_rrc_hub_announce_name(Some(b"LXMF")), None);
    }

    #[test]
    fn parse_announce_display_name_raw_utf8() {
        assert_eq!(
            parse_announce_display_name(Some(b"Alice Node")),
            Some("Alice Node".into())
        );
    }

    #[test]
    fn parse_announce_display_name_msgpack_binary() {
        let mut buf = Vec::new();
        rmpv::encode::write_value(
            &mut buf,
            &rmpv::Value::Array(vec![rmpv::Value::Binary(b"Mesh Peer".to_vec())]),
        )
        .unwrap();
        assert_eq!(
            parse_announce_display_name(Some(&buf)),
            Some("Mesh Peer".into())
        );
    }

    #[test]
    fn parse_announce_display_name_empty_is_none() {
        assert_eq!(parse_announce_display_name(Some(b"")), None);
        assert_eq!(parse_announce_display_name(None), None);
    }

    #[test]
    fn parse_announce_display_name_rejects_control_chars() {
        assert_eq!(parse_announce_display_name(Some(b"bad\x01name")), None);
    }

    #[test]
    fn parse_announce_display_name_json_server_name() {
        let json = br#"{"server_name": "Aurora Mesh \u2014 Cosmos BBS"}"#;
        assert_eq!(
            parse_announce_display_name(Some(json)),
            Some("Aurora Mesh — Cosmos BBS".into())
        );
    }

    #[test]
    fn parse_announce_display_name_json_rmap_geo_blob_is_none() {
        let json = br#"{"h":"5440f5d4485a00fb8441ad94fbdee46e","ha":"0","c":"1","c_n":"County/Region/City","r":"1","r_n":"Country,Country/Region"}"#;
        assert_eq!(parse_announce_display_name(Some(json)), None);
    }

    #[test]
    fn parse_announce_display_name_rejects_unknown_json_object() {
        assert_eq!(parse_announce_display_name(Some(br#"{"foo":"bar"}"#)), None);
    }

    #[test]
    fn resolve_inbound_sender_name_map_uses_cache_entry() {
        let mut names = HashMap::new();
        names.insert("aa".repeat(16), "Alice".into());
        assert_eq!(
            resolve_inbound_sender_name_map(&names, &"aa".repeat(16)),
            "Alice"
        );
    }

    #[test]
    fn resolve_inbound_sender_name_prefers_contact_display_name() {
        let contacts = vec![ContactRow {
            destination_hash: "aa".repeat(16),
            display_name: Some("Alice".into()),
            last_heard: None,
            favorited: false,
        }];
        assert_eq!(
            resolve_inbound_sender_name(&contacts, &"aa".repeat(16)),
            "Alice"
        );
    }

    #[test]
    fn resolve_inbound_sender_name_falls_back_to_hash_prefix() {
        let contacts = vec![];
        let hash = "deadbeef".repeat(4);
        assert_eq!(
            resolve_inbound_sender_name(&contacts, &hash),
            "deadbeefdead"
        );
    }

    #[test]
    fn parse_hash16_requires_exact_32_hex() {
        assert!(parse_hash16("aabbccddeeff00112233445566778899").is_ok());
        assert!(parse_hash16("AABBCCDDEEFF00112233445566778899").is_ok());
        assert!(parse_hash16("aabb").is_err());
        assert!(parse_hash16("aabbccddeeff00112233445566778899ff").is_err());
        assert!(parse_hash16("aabbccddeeff0011223344556677889g").is_err());
        assert!(parse_hash16("aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99").is_err());
    }

    #[test]
    fn path_table_added_hashes_capped_truncates_large_deltas() {
        let prev: HashSet<String> = HashSet::new();
        let next: HashSet<String> = (0..(MAX_PEERS_UPDATED_ADDED + 10))
            .map(|i| format!("{i:032x}"))
            .collect();
        let added = path_table_added_hashes_capped(&prev, &next);
        assert_eq!(added.len(), MAX_PEERS_UPDATED_ADDED);
    }

    #[test]
    fn insert_display_name_bounded_evicts_when_full() {
        let mut cache = HashMap::new();
        for i in 0..MAX_DISPLAY_NAME_CACHE {
            insert_display_name_bounded(&mut cache, format!("{i:032x}"), format!("n{i}"));
        }
        assert_eq!(cache.len(), MAX_DISPLAY_NAME_CACHE);
        insert_display_name_bounded(&mut cache, "ff".repeat(16), "overflow".into());
        assert_eq!(cache.len(), MAX_DISPLAY_NAME_CACHE);
        assert_eq!(
            cache.get(&"ff".repeat(16)).map(String::as_str),
            Some("overflow")
        );
        // Refresh of existing key must not grow past the cap.
        insert_display_name_bounded(&mut cache, "ff".repeat(16), "renamed".into());
        assert_eq!(cache.len(), MAX_DISPLAY_NAME_CACHE);
        assert_eq!(
            cache.get(&"ff".repeat(16)).map(String::as_str),
            Some("renamed")
        );
    }
}

#[cfg(test)]
mod nomad_private_first_failover_tests {
    use super::*;
    use crate::stack::auto_path_policy::order_live_ifaces_private_first;
    use crate::stack::path_failover::{live_interface_names, remaining_live_ifaces};
    use crate::stack::types::interface_discovery_defaults;

    fn iface_row(name: &str, status: &str, host: Option<&str>) -> InterfaceRow {
        let (
            discoverable,
            latitude,
            longitude,
            height,
            discovery_name,
            announce_interval_min,
            connectable,
            reachable_on,
            discovery_lxmf_address,
            discovery_stamp_value,
            discovery_encrypt,
            publish_ifac,
        ) = interface_discovery_defaults();
        InterfaceRow {
            id: name.to_lowercase().replace(' ', "-"),
            name: name.into(),
            iface_type: "tcp".into(),
            enabled: true,
            status: status.into(),
            host: host.map(str::to_string),
            port: None,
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
            seed_addresses: vec![],
            discoverable,
            latitude,
            longitude,
            height,
            discovery_name,
            announce_interval_min,
            connectable,
            reachable_on,
            discovery_lxmf_address,
            discovery_stamp_value,
            discovery_encrypt,
            publish_ifac,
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
            extra_config: std::collections::HashMap::default(),
        }
    }

    /// Mirrors LiveBridge::query_nomad_node prefer-list construction after a failed path.
    #[test]
    fn live_bridge_prefer_list_is_private_first_excluding_blocked() {
        let interfaces = [
            iface_row("Ratspeak 2", "up", Some("2.ratspeak.org")),
            iface_row("Local Transport Pi", "up", Some("192.168.1.111")),
            iface_row("Auto", "up", None),
        ];
        // LiveBridge uses iface_type detection via auto_path_policy for private;
        // mark Auto as auto type so it is not a private network target.
        let mut interfaces = interfaces.to_vec();
        interfaces[2].iface_type = "auto".into();

        let live_ifaces =
            order_live_ifaces_private_first(&live_interface_names(&interfaces), &interfaces);
        assert_eq!(
            live_ifaces.first().map(String::as_str),
            Some("Local Transport Pi")
        );
        let prefer = remaining_live_ifaces(&live_ifaces, &["Auto".into()]);
        assert_eq!(
            prefer,
            vec!["Local Transport Pi".to_string(), "Ratspeak 2".to_string()]
        );
        // Neither host private → preserve input order after filter.
        let public_only = [
            iface_row("Ratspeak 2", "up", Some("2.ratspeak.org")),
            iface_row("TTP", "up", Some("1.ratspeak.org")),
        ];
        let live_public =
            order_live_ifaces_private_first(&live_interface_names(&public_only), &public_only);
        assert_eq!(
            live_public,
            vec!["Ratspeak 2".to_string(), "TTP".to_string()]
        );
    }
}

#[cfg(test)]
mod icon_appearance_tests {
    use super::*;
    use lxmf_core::constants::FIELD_ICON_APPEARANCE;

    #[test]
    fn icon_appearance_json_from_message_parses_msgpack_field() {
        let mut buf = Vec::new();
        rmpv::encode::write_value(
            &mut buf,
            &rmpv::Value::Array(vec![
                rmpv::Value::String("hiking".into()),
                rmpv::Value::Binary(vec![255, 255, 0]),
                rmpv::Value::Binary(vec![0, 0, 255]),
            ]),
        )
        .expect("encode icon appearance");

        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "hello",
            DeliveryMethod::Direct,
        );
        msg.set_field(FIELD_ICON_APPEARANCE, buf)
            .expect("set field");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        let json = icon_appearance_json_from_message(&msg).expect("icon json");
        assert_eq!(json["icon_name"], "hiking");
        assert_eq!(json["foreground_rgb"], serde_json::json!([255, 255, 0]));
        assert_eq!(json["background_rgb"], serde_json::json!([0, 0, 255]));
    }
}

#[cfg(test)]
mod audio_field_tests {
    use super::*;
    use base64::Engine as _;
    use lxmf_core::constants::AM_OPUS_OGG;
    use lxmf_core::message::LxMessage;

    #[test]
    fn audio_json_from_message_round_trips_opus_ogg() {
        let ogg = b"OggS\0fake-opus-bytes";
        let mut msg =
            lxmf_compose::test_support::draft([0u8; 16], [1u8; 16], "", "", DeliveryMethod::Direct);
        msg.set_audio_field(AM_OPUS_OGG, ogg).expect("set audio");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        let json = audio_json_from_message(&msg).expect("audio json");
        assert_eq!(json["mode"], AM_OPUS_OGG);
        assert_eq!(json["size_bytes"], ogg.len());
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(json["data_base64"].as_str().expect("b64"))
            .expect("decode");
        assert_eq!(decoded, ogg);
    }

    #[test]
    fn audio_json_from_message_malformed_fail_open() {
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "hi",
            DeliveryMethod::Direct,
        );
        // Intentionally malformed: array of 3 elements instead of [mode, bytes].
        msg.set_msgpack_field(
            lxmf_core::constants::FIELD_AUDIO,
            vec![0x93, AM_OPUS_OGG, 0xc4, 0x00, 0xc0],
        )
        .expect("set malformed");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        assert!(audio_json_from_message(&msg).is_none());
        let payload = lxmf_payload_from_message(
            &msg,
            "aa".repeat(16).as_str(),
            "Self",
            None,
            None,
            "inbound",
            None,
        );
        assert_eq!(payload["text"], "hi");
        assert!(payload.get("audio").is_none());
    }

    #[test]
    fn lxmf_payload_sets_voice_marker_when_text_empty() {
        let ogg = b"OggS\0memo";
        let mut msg =
            lxmf_compose::test_support::draft([0u8; 16], [1u8; 16], "", "", DeliveryMethod::Direct);
        msg.set_audio_field(AM_OPUS_OGG, ogg).expect("set audio");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        let payload = lxmf_payload_from_message(
            &msg,
            "aa".repeat(16).as_str(),
            "Self",
            None,
            None,
            "inbound",
            None,
        );
        assert_eq!(payload["text"], "[voice:0]");
        assert!(payload.get("audio").is_some());
        assert!(payload.get("attachment").is_none());
    }

    #[test]
    fn decode_lxmf_audio_request_rejects_oversize() {
        let oversized = vec![0u8; MAX_LXMF_AUDIO_FIELD_BYTES + 1];
        let req = super::super::types::LxmfAudioRequest {
            mode: AM_OPUS_OGG,
            data_base64: base64::engine::general_purpose::STANDARD.encode(&oversized),
        };
        let err = decode_lxmf_audio_request(Some(&req)).expect_err("oversize");
        assert!(err.starts_with("audio_too_large"), "{err}");
    }

    #[test]
    fn outbound_attachment_marker_text_uses_first_file_or_image() {
        let mut media = OutboundMedia::default();
        assert!(outbound_attachment_marker_text(&media).is_none());
        media.image = Some(("jpeg".into(), vec![0xff, 0xd8, 0xff]));
        assert_eq!(
            outbound_attachment_marker_text(&media).as_deref(),
            Some("[file:image.jpeg:image/jpeg]")
        );
        media.files.push(("notes.txt".into(), b"hi".to_vec()));
        assert_eq!(
            outbound_attachment_marker_text(&media).as_deref(),
            Some("[file:notes.txt:application/octet-stream]")
        );
    }

    #[test]
    fn file_attachments_round_trip_through_attachment_json_and_strip_bytes() {
        use rns_identity::identity::Identity;
        let identity = Identity::new();
        let signing = identity.get_signing_key().expect("signing key");
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            identity.hash,
            "",
            "[file:a.png:image/png]",
            DeliveryMethod::Direct,
        );
        msg.set_file_attachments_field(&[("a.png", b"\x89PNG-one".as_slice()), ("b.txt", b"two")])
            .expect("set files");
        let msg = lxmf_compose::test_support::finalize(msg, &signing);
        let packed = msg.pack().expect("pack");
        let inbound = LxMessage::unpack(&packed).expect("unpack");
        let json = attachment_json_from_message(&inbound).expect("attachment json");
        assert_eq!(json["file_name"], "a.png");
        assert_eq!(json["mime_type"], "image/png");
        assert_eq!(json["attachments"].as_array().map(Vec::len), Some(2));
        assert!(json["data_base64"].is_string());
        let stripped = strip_attachment_echo_bytes(json);
        assert!(stripped.get("data_base64").is_none());
        assert!(stripped["attachments"][1].get("data_base64").is_none());
        assert_eq!(stripped["attachments"][1]["file_name"], "b.txt");
    }

    #[test]
    fn inbound_attachment_json_sanitizes_hostile_file_names() {
        let mut msg =
            lxmf_compose::test_support::draft([0u8; 16], [0u8; 16], "", "", DeliveryMethod::Direct);
        msg.set_file_attachments_field(&[("../../x[1]:evil.exe", b"MZ".as_slice())])
            .expect("set");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        let json = attachment_json_from_message(&msg).expect("json");
        assert_eq!(json["file_name"], "x_1__evil.exe");
    }

    #[test]
    fn inbound_image_json_sanitizes_hostile_format_extension() {
        let mut msg =
            lxmf_compose::test_support::draft([0u8; 16], [0u8; 16], "", "", DeliveryMethod::Direct);
        msg.set_image_field("../evil.exe!!!!", b"\x89PNG".as_slice())
            .expect("set image");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        let json = attachment_json_from_message(&msg).expect("json");
        assert_eq!(json["file_name"], "image.evilexe");
        let mut empty =
            lxmf_compose::test_support::draft([0u8; 16], [0u8; 16], "", "", DeliveryMethod::Direct);
        empty
            .set_image_field("!!!", b"\x89PNG".as_slice())
            .expect("set image");
        let empty = lxmf_compose::test_support::finalize_default(empty);
        let empty_json = attachment_json_from_message(&empty).expect("json");
        assert_eq!(empty_json["file_name"], "image.bin");
    }

    #[test]
    fn attachment_field_changes_message_hash_after_sign() {
        use rns_identity::identity::Identity;
        let identity = Identity::new();
        let signing = identity.get_signing_key().expect("signing key");
        let without = lxmf_compose::test_support::draft(
            [0u8; 16],
            identity.hash,
            "",
            "x",
            DeliveryMethod::Direct,
        );
        let without = lxmf_compose::test_support::finalize(without, &signing);
        let mut with = lxmf_compose::test_support::draft(
            [0u8; 16],
            identity.hash,
            "",
            "x",
            DeliveryMethod::Direct,
        );
        with.set_file_attachments_field(&[("a.txt", b"hi".as_slice())])
            .expect("set");
        let with = lxmf_compose::test_support::finalize(with, &signing);
        assert_ne!(without.message_id(), with.message_id());
    }

    #[test]
    fn set_audio_field_changes_message_hash_after_sign() {
        use rns_identity::identity::Identity;
        let identity = Identity::new();
        let signing = identity.get_signing_key().expect("signing key");
        let source = identity.hash;

        let without = lxmf_compose::test_support::draft(
            [0u8; 16],
            source,
            "",
            "[voice:0]",
            DeliveryMethod::Direct,
        );
        let without = lxmf_compose::test_support::finalize(without, &signing);
        let hash_without = without.message_id();

        let mut with = lxmf_compose::test_support::draft(
            [0u8; 16],
            source,
            "",
            "[voice:0]",
            DeliveryMethod::Direct,
        );
        with.set_audio_field(AM_OPUS_OGG, b"OggS\0x")
            .expect("set audio");
        let with = lxmf_compose::test_support::finalize(with, &signing);
        let hash_with = with.message_id();
        assert_ne!(hash_without, hash_with);
    }
}

#[cfg(test)]
mod reply_field_tests {
    use super::*;

    #[test]
    fn parse_hash32_requires_exact_64_hex() {
        let ok = "aa".repeat(32);
        assert!(parse_hash32(&ok).is_ok());
        assert!(parse_hash32("aabb").is_err());
        assert!(parse_hash32(&"aa".repeat(16)).is_err());
        assert!(parse_optional_reply_to_hash(Some("not-a-hash")).is_none());
        assert!(parse_optional_reply_to_hash(None).is_none());
        assert_eq!(
            parse_optional_reply_to_hash(Some(&ok)).map(hex::encode),
            Some(ok)
        );
    }

    #[test]
    fn reply_fields_round_trip_on_lxmf_message() {
        let parent_id = [0x11u8; 32];
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "reply body",
            DeliveryMethod::Direct,
        );
        msg.set_field(FIELD_REPLY_TO, parent_id.to_vec())
            .expect("set field");
        msg.set_field(FIELD_REPLY_QUOTE, b"original snippet".to_vec())
            .expect("set field");
        let msg = lxmf_compose::test_support::finalize_default(msg);

        let fields = reply_fields_from_message(&msg).expect("reply fields");
        assert_eq!(fields.reply_to_hash, hex::encode(parent_id));
        assert_eq!(
            fields.reply_preview_text.as_deref(),
            Some("original snippet")
        );

        let payload = lxmf_payload_from_message(
            &msg,
            "aabbccddeeff00112233445566778899",
            "Self",
            None,
            None,
            "inbound",
            Some("Alice"),
        );
        assert_eq!(payload["reply_to_hash"], hex::encode(parent_id));
        assert_eq!(payload["reply_preview_text"], "original snippet");
        assert_eq!(payload["text"], "reply body");
    }

    #[test]
    fn reply_fields_omit_invalid_length_reply_to() {
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "hi",
            DeliveryMethod::Direct,
        );
        msg.set_field(FIELD_REPLY_TO, vec![0u8; 16])
            .expect("set field");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        assert!(reply_fields_from_message(&msg).is_none());
    }

    #[test]
    fn apply_reply_fields_caps_quote_length() {
        let parent_id = [0x22u8; 32];
        let long = "x".repeat(REPLY_QUOTE_MAX_CHARS + 40);
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "reply",
            DeliveryMethod::Direct,
        );
        apply_reply_fields(&mut msg, Some(parent_id), Some(&long)).expect("reply fields");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        let fields = reply_fields_from_message(&msg).expect("reply fields");
        assert_eq!(
            fields
                .reply_preview_text
                .as_ref()
                .map(|s| s.chars().count()),
            Some(REPLY_QUOTE_MAX_CHARS)
        );
    }

    #[test]
    fn lxmf_payload_sets_paper_delivery_method_and_received_via() {
        let msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "paper body",
            DeliveryMethod::Paper,
        );
        let msg = lxmf_compose::test_support::finalize_default(msg);
        let payload = lxmf_payload_from_message(
            &msg,
            "aabbccddeeff00112233445566778899",
            "Self",
            Some("paper"),
            None,
            "inbound",
            Some("Bob"),
        );
        assert_eq!(payload["delivery_method"], "paper");
        assert_eq!(payload["received_via"], "paper");
        assert_eq!(payload["text"], "paper body");
        assert_eq!(payload["sender_name"], "Bob");
    }

    fn write_reaction_map(pairs: Vec<(rmpv::Value, rmpv::Value)>) -> Vec<u8> {
        let mut buf = Vec::new();
        rmpv::encode::write_value(&mut buf, &rmpv::Value::Map(pairs)).expect("encode reaction");
        buf
    }

    #[test]
    fn encode_reaction_field_round_trips_target_and_emoji() {
        let target = [0x11u8; 32];
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "👍",
            DeliveryMethod::Direct,
        );
        msg.set_msgpack_field(FIELD_REACTION, encode_reaction_field(&target, "👍"))
            .expect("set reaction field");
        let msg = lxmf_compose::test_support::finalize_default(msg);

        let decoded = reaction_fields_from_message(&msg).expect("reaction fields");
        assert_eq!(decoded.reaction_target, hex::encode(target));
        assert_eq!(decoded.emoji.as_deref(), Some("👍"));

        let payload = lxmf_payload_from_message(
            &msg,
            "aabbccddeeff00112233445566778899",
            "Self",
            None,
            None,
            "inbound",
            Some("Alice"),
        );
        assert_eq!(payload["reaction_target"], hex::encode(target));
        // Emoji stays as message content for clients that ignore 0x40.
        assert_eq!(payload["text"], "👍");
        assert!(payload.get("reply_to_hash").is_none());
    }

    #[test]
    fn reaction_missing_field_leaves_payload_untouched() {
        let msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "hello",
            DeliveryMethod::Direct,
        );
        let msg = lxmf_compose::test_support::finalize_default(msg);
        assert!(reaction_fields_from_message(&msg).is_none());

        let payload = lxmf_payload_from_message(
            &msg,
            "aabbccddeeff00112233445566778899",
            "Self",
            None,
            None,
            "inbound",
            Some("Alice"),
        );
        assert!(payload.get("reaction_target").is_none());
        assert_eq!(payload["text"], "hello");
    }

    #[test]
    fn reaction_decodes_from_64_hex_string_target() {
        let target_hex = "AB".repeat(32); // uppercase, Ratspeak-style hex string
        let map = write_reaction_map(vec![
            (
                rmpv::Value::Integer(rmpv::Integer::from(REACTION_TO)),
                rmpv::Value::String(target_hex.as_str().into()),
            ),
            (
                rmpv::Value::Integer(rmpv::Integer::from(REACTION_CONTENT)),
                rmpv::Value::String("🎉".into()),
            ),
        ]);
        let mut msg =
            lxmf_compose::test_support::draft([0u8; 16], [1u8; 16], "", "", DeliveryMethod::Direct);
        msg.set_msgpack_field(FIELD_REACTION, map)
            .expect("set field");
        let msg = lxmf_compose::test_support::finalize_default(msg);

        let decoded = reaction_fields_from_message(&msg).expect("reaction fields");
        assert_eq!(decoded.reaction_target, target_hex.to_ascii_lowercase());
        assert_eq!(decoded.emoji.as_deref(), Some("🎉"));

        // Content was empty, so the field emoji fills `text`.
        let payload = lxmf_payload_from_message(
            &msg,
            "aabbccddeeff00112233445566778899",
            "Self",
            None,
            None,
            "inbound",
            Some("Alice"),
        );
        assert_eq!(payload["text"], "🎉");
    }

    #[test]
    fn reaction_malformed_field_is_ignored() {
        // Not a msgpack map (a plain string value).
        let mut buf = Vec::new();
        rmpv::encode::write_value(&mut buf, &rmpv::Value::String("garbage".into()))
            .expect("encode garbage");
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "still here",
            DeliveryMethod::Direct,
        );
        msg.set_msgpack_field(FIELD_REACTION, buf)
            .expect("set field");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        assert!(reaction_fields_from_message(&msg).is_none());

        // Map present but REACTION_TO has a bad length → treated as absent.
        let bad_len = write_reaction_map(vec![(
            rmpv::Value::Integer(rmpv::Integer::from(REACTION_TO)),
            rmpv::Value::Binary(vec![0u8; 16]),
        )]);
        let mut msg2 = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "still here",
            DeliveryMethod::Direct,
        );
        msg2.set_msgpack_field(FIELD_REACTION, bad_len)
            .expect("set field");
        let msg2 = lxmf_compose::test_support::finalize_default(msg2);
        assert!(reaction_fields_from_message(&msg2).is_none());

        let payload = lxmf_payload_from_message(
            &msg2,
            "aabbccddeeff00112233445566778899",
            "Self",
            None,
            None,
            "inbound",
            Some("Alice"),
        );
        assert!(payload.get("reaction_target").is_none());
        assert_eq!(payload["text"], "still here");
    }

    #[test]
    fn reaction_wins_over_reply_when_both_present() {
        let reaction_target = [0x22u8; 32];
        let reply_parent = [0x33u8; 32];
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "😀",
            DeliveryMethod::Direct,
        );
        msg.set_field(FIELD_REPLY_TO, reply_parent.to_vec())
            .expect("set field");
        msg.set_field(FIELD_REPLY_QUOTE, b"quoted".to_vec())
            .expect("set field");
        msg.set_msgpack_field(
            FIELD_REACTION,
            encode_reaction_field(&reaction_target, "😀"),
        )
        .expect("set reaction field");
        let msg = lxmf_compose::test_support::finalize_default(msg);

        let payload = lxmf_payload_from_message(
            &msg,
            "aabbccddeeff00112233445566778899",
            "Self",
            None,
            None,
            "inbound",
            Some("Alice"),
        );
        assert_eq!(payload["reaction_target"], hex::encode(reaction_target));
        // A reaction must not also render as a reply bubble.
        assert!(payload.get("reply_to_hash").is_none());
        assert!(payload.get("reply_preview_text").is_none());
    }

    #[test]
    fn reaction_field_with_trailing_bytes_is_rejected() {
        // A well-formed reaction map that is followed by extra bytes must fail open: the field
        // is malformed, so decoding returns None (ingest as normal text) rather than trust it.
        let target = [0x44u8; 32];
        let mut buf = encode_reaction_field(&target, "🔥");
        buf.push(0x00); // trailing byte after the complete msgpack map
        // Use the raw field setter: set_msgpack_field itself rejects trailing bytes, but a hostile
        // or buggy peer can still place raw bytes in the field, which decode must reject.
        let mut msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "🔥",
            DeliveryMethod::Direct,
        );
        msg.set_field(FIELD_REACTION, buf).expect("set field");
        let msg = lxmf_compose::test_support::finalize_default(msg);
        assert!(reaction_fields_from_message(&msg).is_none());

        // Sanity: the same map without trailing bytes still decodes.
        let mut ok_msg = lxmf_compose::test_support::draft(
            [0u8; 16],
            [1u8; 16],
            "",
            "🔥",
            DeliveryMethod::Direct,
        );
        ok_msg
            .set_msgpack_field(FIELD_REACTION, encode_reaction_field(&target, "🔥"))
            .expect("set field");
        let ok_msg = lxmf_compose::test_support::finalize_default(ok_msg);
        let decoded = reaction_fields_from_message(&ok_msg).expect("reaction fields");
        assert_eq!(decoded.reaction_target, hex::encode(target));
    }
}

#[cfg(test)]
mod discovered_medium_reconcile_tests {
    use super::*;

    fn discovered_row(
        destination_hash: &str,
        medium: Option<PathMediumSetting>,
    ) -> super::super::DiscoveredPropagationRow {
        super::super::DiscoveredPropagationRow {
            destination_hash: destination_hash.to_string(),
            identity_hash: None,
            public_key: None,
            display_name: Some("Gateway PN".into()),
            hops: Some(2),
            last_seen: Some(1_700_000_000),
            node_state: true,
            peering_cost: 0.0,
            medium,
        }
    }

    fn cache(
        rows: Vec<super::super::DiscoveredPropagationRow>,
    ) -> Arc<Mutex<HashMap<String, super::super::DiscoveredPropagationRow>>> {
        Arc::new(Mutex::new(
            rows.into_iter()
                .map(|r| (r.destination_hash.clone(), r))
                .collect(),
        ))
    }

    #[test]
    fn announce_before_path_fills_in_the_medium_later() {
        let hash = "aa".repeat(16);
        let discovered = cache(vec![discovered_row(&hash, None)]);

        let changed = reconcile_discovered_media(&discovered, &|_| Some(PathMediumSetting::Rf));

        assert_eq!(
            changed.len(),
            1,
            "row must be re-emitted once the path lands"
        );
        assert_eq!(changed[0].medium, Some(PathMediumSetting::Rf));
        assert_eq!(
            discovered.lock().unwrap().get(&hash).unwrap().medium,
            Some(PathMediumSetting::Rf)
        );
    }

    #[test]
    fn route_moving_from_rf_to_network_updates_the_row() {
        let hash = "bb".repeat(16);
        let discovered = cache(vec![discovered_row(&hash, Some(PathMediumSetting::Rf))]);

        let changed =
            reconcile_discovered_media(&discovered, &|_| Some(PathMediumSetting::Network));

        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0].medium, Some(PathMediumSetting::Network));
    }

    #[test]
    fn unchanged_medium_emits_nothing() {
        let hash = "cc".repeat(16);
        let discovered = cache(vec![discovered_row(
            &hash,
            Some(PathMediumSetting::Network),
        )]);

        let changed =
            reconcile_discovered_media(&discovered, &|_| Some(PathMediumSetting::Network));

        assert!(changed.is_empty());
    }

    #[test]
    fn destination_absent_from_the_path_table_keeps_its_last_medium() {
        let hash = "dd".repeat(16);
        let discovered = cache(vec![discovered_row(&hash, Some(PathMediumSetting::Rf))]);

        let changed = reconcile_discovered_media(&discovered, &|_| None);

        assert!(changed.is_empty(), "a transient path expiry must not flap");
        assert_eq!(
            discovered.lock().unwrap().get(&hash).unwrap().medium,
            Some(PathMediumSetting::Rf)
        );
    }

    #[test]
    fn announce_without_path_keeps_the_last_known_medium() {
        let hash = "ee".repeat(16);
        let prev = discovered_row(&hash, Some(PathMediumSetting::Rf));

        assert_eq!(
            announced_medium(Some(&prev), None),
            Some(PathMediumSetting::Rf),
            "a cache miss at announce time must not flap against the path-table tick"
        );
        assert_eq!(
            announced_medium(Some(&prev), Some(PathMediumSetting::Network)),
            Some(PathMediumSetting::Network)
        );
        assert_eq!(announced_medium(None, None), None);
    }

    #[test]
    fn medium_for_path_interface_classifies_rf_and_tcp() {
        assert_eq!(
            medium_for_path_interface("RNodeInterface[LoRa]", &[]),
            PathMediumSetting::Rf
        );
        assert_eq!(
            medium_for_path_interface("TCPInterface[hub/10.0.0.5:4242]", &[]),
            PathMediumSetting::Network
        );
    }
}

#[cfg(test)]
mod live_tx_queue_fields_tests {
    use std::time::{Duration, Instant};

    use super::{
        ANNOUNCE_QUEUE_WATCHDOG_COOLDOWN, announce_queue_watchdog_due,
        announce_queue_watchdog_needed, live_interface_runtime_mode_if_online,
        live_interface_tx_queue_fields,
    };

    #[test]
    fn announce_queue_watchdog_cooldown_tracks_each_interface_independently() {
        let now = Instant::now();
        // Never pruned: due. Just pruned: not due until its own cooldown passes.
        assert!(announce_queue_watchdog_due(None, now));
        assert!(!announce_queue_watchdog_due(Some(now), now));
        assert!(announce_queue_watchdog_due(
            Some(now),
            now + ANNOUNCE_QUEUE_WATCHDOG_COOLDOWN + Duration::from_secs(1),
        ));
    }

    #[test]
    fn announce_queue_watchdog_only_for_slow_rf_backlog() {
        // SF8 RNode (~3125 bps) with a stale backlog triggers.
        assert!(announce_queue_watchdog_needed(2_461, 3_125));
        assert!(announce_queue_watchdog_needed(1_000, 3_125));
        // Below threshold, or a fast interface, does not.
        assert!(!announce_queue_watchdog_needed(999, 3_125));
        assert!(!announce_queue_watchdog_needed(5_000, 1_000_000));
        // Unknown bitrate (0) is not a slow interface.
        assert!(!announce_queue_watchdog_needed(1_000, 0));
    }

    #[test]
    fn online_stats_populate_used_and_max() {
        assert_eq!(
            live_interface_tx_queue_fields(true, 64, 256),
            (Some(64), Some(256))
        );
        assert_eq!(
            live_interface_tx_queue_fields(true, 0, 256),
            (Some(0), Some(256))
        );
    }

    #[test]
    fn offline_or_zero_capacity_remain_unset() {
        assert_eq!(live_interface_tx_queue_fields(false, 64, 256), (None, None));
        assert_eq!(live_interface_tx_queue_fields(false, 0, 0), (None, None));
        // Zero-capacity must stay unavailable rather than Some(0).
        assert_eq!(live_interface_tx_queue_fields(true, 0, 0), (None, None));
        assert_eq!(live_interface_tx_queue_fields(true, 10, 0), (None, None));
    }

    #[test]
    fn offline_exposes_no_runtime_mode() {
        assert_eq!(
            live_interface_runtime_mode_if_online(false, "AccessPoint"),
            None
        );
        assert_eq!(
            live_interface_runtime_mode_if_online(true, "AccessPoint").as_deref(),
            Some("access_point")
        );
    }
}

#[cfg(test)]
mod propagation_peer_restore_tests {
    use super::merge_restored_host_peers;
    use lxmf_core::peer::LxmPeer;

    #[test]
    fn drops_removed_static_peers_and_keeps_dynamic_ones() {
        let keep_static = [1u8; 16];
        let removed_static = [2u8; 16];
        let dynamic = [3u8; 16];
        let mut kept = LxmPeer::new(keep_static);
        kept.is_static = true;
        let mut removed = LxmPeer::new(removed_static);
        removed.is_static = true;
        let restored =
            merge_restored_host_peers(&[keep_static], vec![kept, removed, LxmPeer::new(dynamic)]);
        let hashes: Vec<[u8; 16]> = restored.iter().map(|peer| peer.destination_hash).collect();
        assert_eq!(hashes, vec![keep_static, dynamic]);
        assert!(restored[0].is_static);
        assert!(!restored[1].is_static);
    }

    #[test]
    fn marks_previously_dynamic_configured_peer_static() {
        let peer = [4u8; 16];
        let restored = merge_restored_host_peers(&[peer], vec![LxmPeer::new(peer)]);
        assert_eq!(restored.len(), 1);
        assert!(restored[0].is_static);
    }
}
