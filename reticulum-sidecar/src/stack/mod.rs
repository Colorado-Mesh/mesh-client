//! Persistent stack state + optional live RNS/LXMF bridge.

mod announce_ws_coalesce;
mod auto_bind_busy;
mod auto_path_policy;
mod ble;
pub mod config;
pub mod config_audit;
#[cfg(feature = "rns-stack")]
mod discovery_persistence;
mod identity_apply;
#[cfg(feature = "rns-stack")]
mod identity_backup;
mod identity_import;
mod identity_slots;
#[cfg(feature = "rns-stack")]
mod instance_policy;
pub mod interface_catalog;
mod local_rnode_primary;
mod lxmf_inbound_log;
pub(crate) mod nomad_content_source;
mod nomad_file;
mod nomad_link_errors;
mod nomad_link_reuse;
mod nomad_link_schedule;
#[cfg(feature = "rns-stack")]
mod nomad_request_payload;
mod nomad_timeouts;
mod packet_log;
mod path_failover;
mod path_medium;
mod path_speed;
mod persistence;
#[cfg(feature = "rns-stack")]
mod pn_hosting_apply;
mod pn_hosting_policy;
#[cfg(feature = "rns-stack")]
mod pn_inbound;
mod propagation_mode;
pub mod rf_profiles;
mod rmap_discovery;
mod rrc_codec;
mod rrc_defaults;
mod rrc_hub_audit;
mod rrc_hub_commands;
mod rrc_hub_protocol;
mod rrc_hub_state;
#[cfg(feature = "rns-stack")]
mod stamp_activity;
mod topology;
mod types;
mod via;

#[cfg(feature = "rns-stack")]
mod games_outbound_store;
#[cfg(feature = "rns-stack")]
mod games_session;
#[cfg(all(test, feature = "rns-stack"))]
mod interop_tcp_tests;
#[cfg(feature = "rns-stack")]
mod link_task;
#[cfg(feature = "rns-stack")]
mod live;
#[cfg(feature = "rns-stack")]
mod live_tasks;
#[cfg(feature = "rns-stack")]
mod lxmf_attachments;
#[cfg(feature = "rns-stack")]
mod lxmf_compose;
#[cfg(feature = "rns-stack")]
mod lxmf_delivery;
#[cfg(feature = "rns-stack")]
mod lxmf_reception;
#[cfg(feature = "rns-stack")]
mod lxmf_resumable_store;
#[cfg(feature = "rns-stack")]
mod nomad_page_acl;
#[cfg(feature = "rns-stack")]
mod nomad_server;
#[cfg(feature = "rns-stack")]
mod propagation_announce;
#[cfg(feature = "rns-stack")]
mod propagation_bridge;
#[cfg(feature = "rns-stack")]
mod propagation_download;
#[cfg(feature = "rns-stack")]
mod propagation_serve;
#[cfg(feature = "rns-stack")]
mod rncp_staging;
#[cfg(feature = "rns-stack")]
mod rncp_transfer;
#[cfg(feature = "rns-stack")]
mod rngit;
#[cfg(feature = "rns-stack")]
mod rnsh_session;
#[cfg(feature = "rns-stack")]
mod rrc_hub;
#[cfg(feature = "rns-stack")]
mod rrc_link;
#[cfg(feature = "rns-stack")]
mod rrc_session;
#[cfg(feature = "rns-stack")]
mod stamped_announce;
#[cfg(feature = "rns-stack")]
mod voice_memo;
#[cfg(feature = "rns-stack")]
mod voice_session;

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use crate::api::path_capability::{ConsumedPathCapability, MAX_AUTHORIZED_FILE_BYTES};

pub use config::{
    ImportMode, ImportResult, StackSettings, StackSettingsPatch, UpdateInterfacePatch,
};
use lxmf_inbound_log::{LxmfInboundBuffer, MAX_LXMF_INBOUND_LOG};
use packet_log::{MAX_WIRE_PACKET_LOG, PacketLogBuffer, WirePacketRow};
pub use path_medium::{PathMediumPreferenceSetting, PathMediumSetting};
use persistence::PersistedState;
pub use pn_hosting_policy::PnHostingPolicy;
pub use propagation_mode::parse_propagation_mode;
pub use rrc_hub_state::{
    MAX_RRC_HUB_BAN_DURATION_SECONDS, MAX_RRC_HUB_BAN_REASON_CHARS, RrcHubAuditEntry,
    RrcHubBanRecord, RrcHubConfig, RrcHubModerationRequest, RrcHubPersisted, RrcHubPerson,
    RrcHubRoomConfig, RrcHubRoomRegistry, RrcHubRoomRow, RrcHubStatus, RrcHubStore,
};
use tokio::sync::{Mutex, RwLock, broadcast};
pub use types::{
    AddInterfaceRequest, ContactRow, DiscoveredPropagationRow, InterfaceRow,
    LxmfPaperCreateRequest, LxmfPaperIngestRequest, LxmfReactionRequest, LxmfSendRequest,
    NomadNodeRow, NomadServingStatus, PeerRow, RrcHubRow, RrcReactionRequest, StackIdentity,
    validate_lxmf_reaction_request,
};

#[cfg(not(feature = "rns-stack"))]
const NOMAD_REQUIRES_STACK: &str = "Nomad serving requires an rns-stack sidecar build";

/// Windows cannot host Nomad CGI. Reject `true`.
#[cfg(windows)]
pub(crate) fn normalize_nomad_allow_executable_pages(
    allow: Option<bool>,
) -> Result<Option<bool>, String> {
    if allow == Some(true) {
        return Err("nomad executable pages are not supported on Windows".into());
    }
    Ok(allow)
}

/// Non-Windows builds keep the requested CGI flag.
#[cfg(not(windows))]
#[allow(clippy::unnecessary_wraps)] // Same Result signature as the Windows reject path.
pub(crate) fn normalize_nomad_allow_executable_pages(
    allow: Option<bool>,
) -> Result<Option<bool>, String> {
    Ok(allow)
}

/// Persisted `allow_executable_pages` applied when the stack restores Nomad serving.
pub(crate) fn restored_nomad_allow_executable_pages(stored: bool) -> bool {
    #[cfg(windows)]
    {
        let _ = stored;
        false
    }
    #[cfg(not(windows))]
    {
        stored
    }
}

#[cfg(test)]
mod nomad_executable_pages_tests {
    use super::{normalize_nomad_allow_executable_pages, restored_nomad_allow_executable_pages};

    #[cfg(windows)]
    #[test]
    fn windows_rejects_executable_pages_and_forces_restore_off() {
        assert!(normalize_nomad_allow_executable_pages(Some(true)).is_err());
        assert_eq!(
            normalize_nomad_allow_executable_pages(Some(false)).unwrap(),
            Some(false)
        );
        assert!(!restored_nomad_allow_executable_pages(true));
        assert!(!restored_nomad_allow_executable_pages(false));
    }

    #[cfg(not(windows))]
    #[test]
    fn non_windows_keeps_executable_pages() {
        assert_eq!(
            normalize_nomad_allow_executable_pages(Some(true)).unwrap(),
            Some(true)
        );
        assert!(restored_nomad_allow_executable_pages(true));
    }
}
const NOMAD_DISPLAY_NAME_MAX_CHARS: usize = 128;

/// Live view of the local propagation node for the `local-prop` list row.
#[cfg(feature = "rns-stack")]
struct LocalPropagationStats {
    count: usize,
    bytes: usize,
    /// Router is serving the local PN (deferred until the messagestore finishes loading).
    serving: bool,
    /// Background messagestore load has not finished yet.
    load_pending: bool,
    hash: String,
}

/// Status label for the `local-prop` row.
///
/// `loading` distinguishes "enabled but the messagestore is still being read from disk"
/// from a user-disabled node, so the renderer can say so instead of reporting a sync failure.
#[cfg(any(feature = "rns-stack", test))]
fn local_propagation_status(
    serving: bool,
    load_pending: bool,
    persisted_enabled: bool,
) -> &'static str {
    if serving {
        return "active";
    }
    if load_pending && persisted_enabled {
        return "loading";
    }
    "idle"
}

/// Parse Columba register-known inputs and require dest == LXMF delivery hash of the key.
#[cfg(feature = "rns-stack")]
fn validated_known_identity_key(
    destination_hash: &str,
    public_key_hex: &str,
) -> Result<(String, [u8; 64]), String> {
    use rns_identity::destination::Destination;
    use rns_identity::identity::Identity;

    let dest = destination_hash.trim().to_lowercase();
    if dest.len() != 32 || !dest.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid_destination_hash".into());
    }
    let key_hex = public_key_hex.trim().to_lowercase();
    if key_hex.len() != 128 || !key_hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("invalid_public_key".into());
    }
    let bytes = hex::decode(&key_hex).map_err(|_| "invalid_public_key".to_string())?;
    let key: [u8; 64] = bytes
        .try_into()
        .map_err(|_| "invalid_public_key".to_string())?;
    let identity = Identity::from_public_key(&key).map_err(|_| "invalid_public_key".to_string())?;
    let expected = hex::encode(Destination::hash_from_name_and_identity(
        identity_apply::LXMF_APP_NAME,
        Some(&identity.hash),
    ));
    if expected != dest {
        return Err("destination_mismatch".into());
    }
    Ok((dest, key))
}

/// Trim, reject control characters, and cap length for announce/UI display names.
fn sanitize_nomad_display_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.chars().any(char::is_control) {
        return Err("display_name_invalid".into());
    }
    if trimmed.chars().count() > NOMAD_DISPLAY_NAME_MAX_CHARS {
        return Err("display_name_too_long".into());
    }
    Ok(trimmed.to_string())
}

pub struct StackHandle {
    pub config_dir: PathBuf,
    pub storage_dir: PathBuf,
    inner: Arc<RwLock<PersistedState>>,
    event_tx: broadcast::Sender<String>,
    packet_log: Arc<PacketLogBuffer>,
    /// Recent inbound LXMF payloads for WS lag / reconnect catch-up (not durable across restart).
    inbound_lxmf: Arc<LxmfInboundBuffer>,
    /// When true, `list_contacts` must retry persisting contact name overlays after a prior save failure.
    contact_name_persist_dirty: std::sync::atomic::AtomicBool,
    /// Serializes create / switch / delete so on-disk slot state cannot interleave.
    identity_op_lock: Mutex<()>,
    /// Serializes path-medium preference/pin persist → live-apply → rollback sequences.
    path_medium_op_lock: Mutex<()>,
    /// Serializes rnsd config file read-modify-write (stack settings, full config put/import).
    config_op_lock: Mutex<()>,
    /// Serializes Nomad serving preference updates through stop/start so concurrent
    /// PUTs cannot apply an older allow_executable / display_name after a newer one.
    nomad_serving_op_lock: Mutex<()>,
    /// Serializes RRC hub config / enable / identity mutations.
    rrc_hub_op_lock: Mutex<()>,
    /// Shared ordered writer lock for `rrc_hub.json` (REST mutations + hub runtime worker).
    rrc_hub_store_lock: Arc<tokio::sync::Mutex<()>>,
    /// App-wide BLE GATT sessions (Meshtastic / MeshCore) + MAC registry.
    gatt: Arc<crate::gatt::GattManager>,
    #[cfg(feature = "rns-stack")]
    /// Live RNS bridge; replaceable so soft restart can keep HTTP + GATT up.
    live: std::sync::RwLock<Option<Arc<live::LiveBridge>>>,
    /// Serializes attach_live so concurrent callers cannot spawn duplicate live bridges.
    #[cfg(feature = "rns-stack")]
    attach_live_lock: Mutex<()>,
    /// Opus/Ogg voice-memo encoder sessions (independent of live LXST calls).
    #[cfg(feature = "rns-stack")]
    voice_memo: Arc<voice_memo::VoiceMemoManager>,
    /// rngit client + host manager (state, jobs, hosted destination).
    #[cfg(feature = "rns-stack")]
    rngit: Arc<rngit::RngitManager>,
    /// Test-only: next preference/pin apply returns this error after persist (exercises rollback).
    #[cfg(test)]
    test_path_medium_apply_error: Mutex<Option<String>>,
}

impl StackHandle {
    pub async fn bootstrap(
        config_dir: PathBuf,
        storage_dir: PathBuf,
        event_tx: broadcast::Sender<String>,
    ) -> Self {
        if !config::config_path(&config_dir).exists()
            && let Ok(content) = config::read_config(&config_dir)
        {
            let _ = config::write_config(&config_dir, &content);
        }

        if let Err(e) = config::ensure_discover_interfaces_enabled(&config_dir) {
            tracing::warn!("failed to enable discover_interfaces in config: {e}");
        }

        if let Err(e) = config::ensure_announce_interval_sec_default(&config_dir) {
            tracing::warn!("failed to set default announce_interval_sec in config: {e}");
        }

        if let Err(e) = config::ensure_share_instance_defaults(&config_dir) {
            tracing::warn!("failed to set share_instance / instance_name defaults: {e}");
        }

        match config::ensure_decommissioned_hubs_disabled(&config_dir) {
            Ok(disabled) if !disabled.is_empty() => {
                tracing::info!(
                    "disabled decommissioned testnet hubs: {}",
                    disabled.join(", ")
                );
            }
            Ok(_) => {}
            Err(e) => {
                tracing::warn!("failed to disable decommissioned testnet hubs: {e}");
            }
        }

        if let Err(e) = config::repair_rnode_radio_fields_in_config(&config_dir) {
            tracing::warn!("failed to repair RNode radio fields in config: {e}");
        }

        match config::repair_flow_control_defaults_in_config(&config_dir) {
            Ok(true) => {
                tracing::info!("enabled flow_control default on RF interfaces missing the key");
            }
            Ok(false) => {}
            Err(e) => {
                tracing::warn!("failed to apply flow_control defaults in config: {e}");
            }
        }

        match config::repair_ignore_config_warnings_in_config(&config_dir) {
            Ok(true) => {
                tracing::info!(
                    "reconciled ignore_config_warnings for discoverable interfaces with non-AP/Gateway mode"
                );
            }
            Ok(false) => {}
            Err(e) => {
                tracing::warn!("failed to reconcile ignore_config_warnings in config: {e}");
            }
        }

        match config::repair_static_transport_identity_in_config(&config_dir) {
            Ok(true) => {
                tracing::info!(
                    "enabled static_transport_identity for discoverable interfaces on a non-transport instance"
                );
            }
            Ok(false) => {}
            Err(e) => {
                tracing::warn!("failed to reconcile static_transport_identity in config: {e}");
            }
        }

        match config::repair_always_stamp_lrs_in_config(&config_dir) {
            Ok(true) => tracing::info!("enabled [stamps] always_stamp_lrs in config"),
            Ok(false) => {}
            Err(e) => {
                tracing::warn!("failed to enable always_stamp_lrs in config: {e}");
            }
        }

        match config::repair_enforce_stamps_default_in_config(&config_dir) {
            Ok(true) => tracing::info!(
                "wrote [stamps] enforce_stamps = No so older unstamped peers stay reachable"
            ),
            Ok(false) => {}
            Err(e) => {
                tracing::warn!("failed to persist default enforce_stamps in config: {e}");
            }
        }

        let mut persisted = PersistedState::load(&config_dir, &storage_dir);
        persisted.ensure_defaults();
        if let Ok(ifaces) = config::interfaces_from_config_dir(&config_dir) {
            persisted.interfaces = ifaces;
        }

        #[cfg(feature = "rns-stack")]
        {
            if let Err(e) = identity_slots::ensure_slot_layout(&config_dir) {
                tracing::warn!("identity slot layout on bootstrap failed: {e}");
            }
            if let Err(e) = identity_apply::reconcile_persisted_identity_from_file(
                &mut persisted,
                &config_dir,
                &storage_dir,
            ) {
                tracing::warn!("identity reconcile on bootstrap failed: {e}");
            }
            if persisted.identity.configured
                && let Err(e) = identity_slots::sync_active_slot_from_working(
                    &config_dir,
                    persisted.identity.display_name.as_deref(),
                    Some(persisted.identity.identity_hash.as_str()),
                    Some(persisted.identity.lxmf_hash.as_str()),
                )
            {
                tracing::warn!("identity slot sync on bootstrap failed: {e}");
            }
        }

        let inner = Arc::new(RwLock::new(persisted));
        // Cold start: do not advertise RNS/LXMF ready from a prior session's persisted flags
        // until attach_live finishes (HTTP listen-first path).
        {
            let mut guard = inner.write().await;
            guard.rns_ready = false;
            guard.lxmf_ready = false;
        }

        let inbound_lxmf = Arc::new(LxmfInboundBuffer::new(MAX_LXMF_INBOUND_LOG));
        #[cfg(feature = "rns-stack")]
        let packet_log = Arc::new(PacketLogBuffer::new(MAX_WIRE_PACKET_LOG));

        let gatt = crate::gatt::create_gatt_manager().await;
        let rrc_hub_store_lock = Arc::new(tokio::sync::Mutex::new(()));
        #[cfg(feature = "rns-stack")]
        let rngit = Arc::new(rngit::RngitManager::new(
            storage_dir.clone(),
            event_tx.clone(),
        ));

        #[cfg(feature = "rns-stack")]
        let handle = Self {
            config_dir,
            storage_dir,
            inner,
            event_tx,
            packet_log,
            inbound_lxmf,
            contact_name_persist_dirty: std::sync::atomic::AtomicBool::new(false),
            identity_op_lock: Mutex::new(()),
            path_medium_op_lock: Mutex::new(()),
            config_op_lock: Mutex::new(()),
            nomad_serving_op_lock: Mutex::new(()),
            rrc_hub_op_lock: Mutex::new(()),
            rrc_hub_store_lock,
            gatt,
            live: std::sync::RwLock::new(None),
            attach_live_lock: Mutex::new(()),
            voice_memo: Arc::new(voice_memo::VoiceMemoManager::new()),
            rngit,
            #[cfg(test)]
            test_path_medium_apply_error: Mutex::new(None),
        };
        #[cfg(not(feature = "rns-stack"))]
        let handle = Self {
            config_dir,
            storage_dir,
            inner,
            event_tx,
            packet_log: Arc::new(PacketLogBuffer::new(MAX_WIRE_PACKET_LOG)),
            inbound_lxmf,
            contact_name_persist_dirty: std::sync::atomic::AtomicBool::new(false),
            identity_op_lock: Mutex::new(()),
            path_medium_op_lock: Mutex::new(()),
            config_op_lock: Mutex::new(()),
            nomad_serving_op_lock: Mutex::new(()),
            rrc_hub_op_lock: Mutex::new(()),
            rrc_hub_store_lock,
            gatt,
            #[cfg(test)]
            test_path_medium_apply_error: Mutex::new(None),
        };
        // Live RNS attach happens after HTTP listen (see main + attach_live) so TCP/LXMF/RRC
        // clients can reach /api/v1/status while BLE RNode / large path tables finish loading.
        handle.emit_stats().await;
        handle
    }

    /// Finish live RNS/LXMF bring-up after the HTTP server is already accepting connections.
    #[cfg(feature = "rns-stack")]
    pub async fn attach_live(self: &Arc<Self>) -> Result<(), String> {
        let _attach_guard = self.attach_live_lock.lock().await;
        self.attach_live_locked(false).await
    }

    #[cfg(feature = "rns-stack")]
    async fn attach_live_locked(self: &Arc<Self>, suppress_announces: bool) -> Result<(), String> {
        if self.live_opt().is_some() {
            return Ok(());
        }
        let started = std::time::Instant::now();
        match Box::pin(live::LiveBridge::spawn(
            self.config_dir.clone(),
            self.storage_dir.clone(),
            self.event_tx.clone(),
            self.packet_log.clone(),
            self.inbound_lxmf.clone(),
            self.inner.clone(),
            Arc::clone(&self.rrc_hub_store_lock),
            suppress_announces,
        ))
        .await
        {
            Ok(bridge) => {
                let bridge = Arc::new(bridge);
                // Serialize attach reconciliation + publishing with management mutations so a
                // disable/config update during attach cannot be undone by the bridge's initial
                // hub restore snapshot or missed because no live bridge was published yet.
                let rrc_hub_op = self.rrc_hub_op_lock.lock().await;
                let hub_handle = bridge.rrc_hub_handle();
                let persisted_result = {
                    let _store = self.rrc_hub_store_lock.lock().await;
                    let result = RrcHubStore::load_for_update(&self.storage_dir);
                    if let Ok(persisted) = result.as_ref()
                        && hub_handle.is_running().await
                        && let Err(error) = hub_handle.apply_persisted_store(persisted).await
                    {
                        tracing::warn!(%error, "RRC hub reconcile cache failed");
                    }
                    result
                };
                let persisted = match persisted_result {
                    Ok(persisted) => Some(persisted),
                    Err(error) => {
                        tracing::warn!(%error, "[rrc-hub] failed to load store on attach");
                        hub_handle.record_error(error);
                        None
                    }
                };
                if let Some(persisted) = persisted {
                    if suppress_announces {
                        if persisted.config.enabled {
                            tracing::info!("[rrc-hub] startup suppressed during scan-mode restart");
                        }
                    } else if hub_handle.is_running().await && !persisted.config.enabled {
                        if let Err(error) = hub_handle.stop().await {
                            tracing::warn!(%error, "RRC hub disable reconcile failed");
                        }
                    } else if !hub_handle.is_running().await && persisted.config.enabled {
                        let mut config = persisted.config.clone();
                        config.enabled = true;
                        if let Err(error) = hub_handle.start(config, persisted.rooms.clone()).await
                        {
                            tracing::warn!(%error, "RRC hub enable reconcile failed");
                            hub_handle.record_error(error);
                        }
                    }
                }
                {
                    let mut inner_guard = self.inner.write().await;
                    if let Err(e) = identity_apply::reconcile_persisted_identity_from_file(
                        &mut inner_guard,
                        &self.config_dir,
                        &self.storage_dir,
                    ) {
                        tracing::warn!("identity reconcile after live spawn failed: {e}");
                    }
                }
                bridge.register_nomad_announce_handler(self.inner.clone());
                bridge.register_rrc_announce_handler(self.inner.clone());
                bridge.register_propagation_announce_handler();
                bridge.register_lxmf_identity_announce_handler();
                bridge.register_rmap_discovery_watcher(self.event_tx.clone());
                {
                    let mut slot = self
                        .live
                        .write()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if slot.is_some() {
                        tracing::warn!("live bridge already attached");
                    } else {
                        *slot = Some(Arc::clone(&bridge));
                    }
                }
                drop(rrc_hub_op);
                if suppress_announces {
                    tracing::info!("[rngit] host autostart suppressed during scan-mode restart");
                } else {
                    self.rngit_host_auto_restore().await;
                }
                if self.live_opt().is_some() {
                    // Peers.db restoration and local PN serving both wait for the messagestore
                    // scan, so peers never sync against an empty store and restored handled
                    // state is in place before serving starts.
                    {
                        let live = Arc::clone(&bridge);
                        let inner = self.inner.clone();
                        bridge.spawn_background(async move {
                            if let Err(e) = live.wait_propagation_messagestore_loaded().await {
                                tracing::warn!(
                                    error = %e,
                                    "skipping local-prop restore: messagestore load failed"
                                );
                                return;
                            }
                            // Restore after the messagestore is usable and before serving/sync
                            // can write over peers.db.
                            live.restore_propagation_peer_state().await;
                            let still_enabled = {
                                let state = inner.read().await;
                                state
                                    .propagation
                                    .iter()
                                    .find(|p| p.id == "local-prop")
                                    .map(|p| p.enabled)
                                    .unwrap_or(false)
                            };
                            if still_enabled {
                                live.set_local_propagation_serving(true).await;
                            }
                        });
                    }
                    // BLE Peer bring-up is slow (adapter/scan); keep it off the HTTP-ready path.
                    #[cfg(feature = "rns-ble")]
                    {
                        let live = Arc::clone(&bridge);
                        let config_dir = self.config_dir.clone();
                        bridge.spawn_background(async move {
                            match config::interfaces_from_config_dir(&config_dir) {
                                Ok(ifaces) => {
                                    if let Err(e) = live.sync_ble_peer_interfaces(&ifaces).await {
                                        tracing::warn!(
                                            error = %e,
                                            "background BLE Peer sync failed"
                                        );
                                    }
                                }
                                Err(e) => {
                                    tracing::warn!(
                                        error = %e,
                                        "background BLE Peer sync: config read failed"
                                    );
                                }
                            }
                        });
                    }
                }
                tracing::info!(
                    elapsed_ms = started.elapsed().as_millis() as u64,
                    "live RNS bridge attached (HTTP was already listening)"
                );
                self.emit_stats().await;
            }
            Err(e) => {
                tracing::warn!("live RNS bridge unavailable, using local stack: {e}");
                return Err(e);
            }
        }
        Ok(())
    }

    #[cfg(not(feature = "rns-stack"))]
    pub async fn attach_live(self: &Arc<Self>) -> Result<(), String> {
        Err("live rns-stack is not enabled in this build".into())
    }

    /// Clone the live RNS bridge if attached (GATT / HTTP stay up when this is None).
    #[cfg(feature = "rns-stack")]
    fn live_opt(&self) -> Option<Arc<live::LiveBridge>> {
        self.live
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Detach live RNS/LXMF without stopping HTTP or LoRa GATT sessions.
    #[cfg(feature = "rns-stack")]
    pub async fn detach_live(&self) -> Result<(), String> {
        let _attach_guard = self.attach_live_lock.lock().await;
        self.detach_live_locked().await
    }

    #[cfg(feature = "rns-stack")]
    async fn detach_live_locked(&self) -> Result<(), String> {
        // The host bounds prepare-stop to one second; save before the longer
        // transport/BLE drain, then again after producers stop if needed.
        if let Err(error) = self.flush_discovery_state().await {
            tracing::warn!(%error, "discovery state persist failed before detach");
        }
        let prior = self
            .live
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        let stopped = if let Some(live) = prior {
            tracing::info!("detach_live: shutting down RNS bridge (GATT preserved)");
            self.rngit_host_stop_for_detach().await;
            live.prepare_stop().await
        } else {
            Ok(())
        };
        {
            let mut inner = self.inner.write().await;
            inner.rns_ready = false;
            inner.lxmf_ready = false;
        }
        self.emit_stats().await;
        // Producers and the periodic writer have stopped. Flush even after a
        // failed detach, or when retrying a previous flush with no live bridge.
        let saved = self.flush_discovery_state().await.map_err(|error| {
            tracing::warn!(%error, "discovery state persist failed during detach");
            error
        });
        stopped?;
        saved?;
        Ok(())
    }

    #[cfg(not(feature = "rns-stack"))]
    pub async fn detach_live(&self) -> Result<(), String> {
        Ok(())
    }

    #[cfg(feature = "rns-stack")]
    fn iface_type_for_startup_failure_name(&self, name: &str) -> Option<String> {
        config::interfaces_from_config_dir(&self.config_dir)
            .ok()
            .and_then(|ifaces| {
                ifaces
                    .into_iter()
                    .find(|row| row.name == name)
                    .map(|row| row.iface_type)
            })
    }

    #[cfg(feature = "rns-stack")]
    fn live_auto_bind_busy_failure_message(&self) -> Option<String> {
        let live = self.live_opt()?;
        for (name, error) in live.startup_interface_failures() {
            let iface_type = self.iface_type_for_startup_failure_name(name);
            if auto_bind_busy::is_auto_data_bind_busy_error(error)
                || auto_bind_busy::is_auto_interface_bind_busy_failure(
                    iface_type.as_deref(),
                    name,
                    error,
                )
            {
                return Some(format!("{name}: {error}"));
            }
        }
        None
    }

    /// Attach live RNS after soft-detach, retrying when Auto data-port bind is still busy.
    #[cfg(feature = "rns-stack")]
    async fn soft_restart_attach_live_with_auto_bind_retry(
        self: &Arc<Self>,
        suppress_announces: bool,
    ) -> Result<(), String> {
        match self.attach_live_locked(suppress_announces).await {
            Ok(()) => {}
            Err(error) if auto_bind_busy::is_auto_data_bind_busy_error(&error) => {
                tracing::warn!(
                    error = %error,
                    "soft_restart: Auto data bind busy after settle; retrying once"
                );
                tokio::time::sleep(auto_bind_busy::SOFT_RESTART_SETTLE).await;
                self.attach_live_locked(suppress_announces).await?;
            }
            Err(error) => return Err(error),
        }
        if let Some(failure) = self.live_auto_bind_busy_failure_message() {
            tracing::warn!(
                error = %failure,
                "soft_restart: Auto data bind failed with keep_starting; detach and retry once"
            );
            self.detach_live_locked().await?;
            tokio::time::sleep(auto_bind_busy::SOFT_RESTART_SETTLE).await;
            self.attach_live_locked(suppress_announces).await?;
            if let Some(failure) = self.live_auto_bind_busy_failure_message() {
                return Err(format!("RNS init failed: interface error: {failure}"));
            }
        }
        Ok(())
    }

    /// Soft-restart live RNS: detach + re-attach while keeping HTTP and LoRa GATT.
    #[cfg(feature = "rns-stack")]
    pub async fn soft_restart(self: &Arc<Self>) -> Result<(), String> {
        self.soft_restart_with_suppressed_announces(false).await
    }

    /// Soft-restart live RNS with optional suppression of startup/periodic outbound
    /// announces. Used by stepped profile scans so each scanned frequency stays
    /// passive until the original profile is restored.
    #[cfg(feature = "rns-stack")]
    pub async fn soft_restart_with_suppressed_announces(
        self: &Arc<Self>,
        suppress_announces: bool,
    ) -> Result<(), String> {
        let _attach_guard = self.attach_live_lock.lock().await;
        tracing::info!(
            suppress_announces,
            "soft_restart: reloading live RNS without killing GATT"
        );
        self.detach_live_locked().await?;
        // Refresh interface rows from on-disk config so re-attach picks up edits.
        {
            let mut inner = self.inner.write().await;
            if let Ok(ifaces) = config::interfaces_from_config_dir(&self.config_dir) {
                inner.interfaces = ifaces;
            }
            inner.rns_ready = false;
            inner.lxmf_ready = false;
            let _ = inner.save(&self.config_dir, &self.storage_dir);
        }
        // Windows (and some Unix stacks) can briefly hold Auto's exclusive UDP data
        // port after Teardown drops the sockets; settle before re-bind.
        tokio::time::sleep(auto_bind_busy::SOFT_RESTART_SETTLE).await;
        self.soft_restart_attach_live_with_auto_bind_retry(suppress_announces)
            .await?;
        self.emit_event(
            "stack_restarted",
            serde_json::json!({ "ok": true, "soft": true }),
        );
        self.emit_stats().await;
        Ok(())
    }

    #[cfg(not(feature = "rns-stack"))]
    pub async fn soft_restart(self: &Arc<Self>) -> Result<(), String> {
        self.attach_live().await
    }

    #[cfg(not(feature = "rns-stack"))]
    pub async fn soft_restart_with_suppressed_announces(
        self: &Arc<Self>,
        _suppress_announces: bool,
    ) -> Result<(), String> {
        self.attach_live().await
    }

    #[allow(clippy::needless_pass_by_value)] // payload is moved into the broadcast frame
    pub fn emit_event(&self, event_type: &str, payload: serde_json::Value) {
        let msg = serde_json::json!({ "type": event_type, "payload": payload });
        let _ = self.event_tx.send(msg.to_string());
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<String> {
        self.event_tx.subscribe()
    }

    /// App-wide GATT session manager (Meshtastic / MeshCore + MAC registry).
    pub fn gatt(&self) -> &Arc<crate::gatt::GattManager> {
        &self.gatt
    }

    /// High-rate `voice.audio` PCM frames (dedicated `/ws/voice` bus, not shared `/ws`).
    pub fn subscribe_voice_audio(&self) -> broadcast::Receiver<String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.subscribe_voice_audio();
        }
        // No live stack: closed channel so `/ws/voice` clients exit cleanly.
        let (tx, rx) = broadcast::channel(1);
        drop(tx);
        rx
    }

    pub fn list_packets(&self, limit: usize) -> Vec<WirePacketRow> {
        self.packet_log.snapshot(limit)
    }

    pub fn clear_packets(&self) {
        self.packet_log.clear();
    }

    /// Recent inbound LXMF payloads retained for catch-up after WS lag/reconnect.
    pub fn list_recent_inbound_lxmf(
        &self,
        since_ts: Option<i64>,
        since_seq: Option<u64>,
        limit: usize,
    ) -> Vec<serde_json::Value> {
        self.inbound_lxmf.snapshot(since_ts, since_seq, limit)
    }

    pub fn inbound_lxmf_ring_len(&self) -> usize {
        self.inbound_lxmf.len()
    }

    async fn sync_interfaces_from_config(&self) {
        if let Ok(ifaces) = config::interfaces_from_config_dir(&self.config_dir) {
            let mut inner = self.inner.write().await;
            inner.interfaces = ifaces;
            drop(inner);
        }
        if let Err(e) = self.ensure_primary_local_serial_order().await {
            tracing::warn!("primary local serial order sync failed: {e}");
        }
    }

    async fn ensure_primary_local_serial_order(&self) -> Result<(), String> {
        let interfaces = match config::interfaces_from_config_dir(&self.config_dir) {
            Ok(rows) => rows,
            Err(e) => return Err(e),
        };
        let stored = {
            let inner = self.inner.read().await;
            inner.primary_local_serial_interface_id.clone()
        };
        let effective = local_rnode_primary::resolve_effective_primary_local_serial_interface_id(
            &interfaces,
            stored.as_deref(),
        );
        if let Some(effective_id) = effective
            && let Err(e) = local_rnode_primary::ensure_primary_local_serial_order(
                &self.config_dir,
                &effective_id,
            )
        {
            tracing::warn!(
                interface_id = %effective_id,
                "primary local serial reorder failed: {e}"
            );
        }
        Ok(())
    }

    async fn reconcile_primary_after_interface_change(&self) {
        let Ok(interfaces) = config::interfaces_from_config_dir(&self.config_dir) else {
            return;
        };
        let stored = {
            let inner = self.inner.read().await;
            inner.primary_local_serial_interface_id.clone()
        };
        let effective = local_rnode_primary::resolve_effective_primary_local_serial_interface_id(
            &interfaces,
            stored.as_deref(),
        );
        let mut inner = self.inner.write().await;
        inner.primary_local_serial_interface_id = effective.clone();
        if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
            tracing::warn!("failed to save stack config after primary reconcile: {e}");
        }
        drop(inner);
        if let Some(effective_id) = effective
            && let Err(e) = local_rnode_primary::ensure_primary_local_serial_order(
                &self.config_dir,
                &effective_id,
            )
        {
            tracing::warn!(
                interface_id = %effective_id,
                "primary local serial reorder failed: {e}"
            );
        }
    }

    pub async fn primary_local_serial_interface_ids(&self) -> (Option<String>, Option<String>) {
        let interfaces = match config::interfaces_from_config_dir(&self.config_dir) {
            Ok(rows) => rows,
            Err(_) => self.inner.read().await.interfaces.clone(),
        };
        let stored = self
            .inner
            .read()
            .await
            .primary_local_serial_interface_id
            .clone();
        let effective = local_rnode_primary::resolve_effective_primary_local_serial_interface_id(
            &interfaces,
            stored.as_deref(),
        );
        (stored, effective)
    }

    pub async fn set_primary_local_serial_interface(
        &self,
        id: &str,
    ) -> Result<(bool, Option<String>), String> {
        let interfaces = match config::interfaces_from_config_dir(&self.config_dir) {
            Ok(rows) => rows,
            Err(e) => return Err(e),
        };
        let row = interfaces
            .iter()
            .find(|row| row.id == id)
            .ok_or_else(|| format!("interface not found: {id}"))?;
        if !row.enabled {
            return Err("primary interface must be enabled".into());
        }
        if !local_rnode_primary::is_locally_connected_serial_interface(row) {
            return Err("interface is not a locally connected serial interface".into());
        }
        let reordered =
            local_rnode_primary::reorder_primary_local_serial_interface(&self.config_dir, id)?;
        {
            let mut inner = self.inner.write().await;
            inner.primary_local_serial_interface_id = Some(id.to_string());
            inner.save(&self.config_dir, &self.storage_dir)?;
        }
        self.sync_interfaces_from_config().await;
        Ok((reordered, Some(id.to_string())))
    }

    pub async fn emit_stats(&self) {
        let inner = self.inner.read().await;
        self.emit_event(
            "stats_update",
            serde_json::json!({
                "rns_ready": inner.rns_ready,
                "lxmf_ready": inner.lxmf_ready,
                "interface_count": inner.interfaces.len(),
                "contact_count": inner.contacts.len(),
                "peer_count": inner.peers.len(),
            }),
        );
    }

    pub async fn identity_status(&self) -> StackIdentity {
        #[cfg(feature = "rns-stack")]
        {
            let _op = self.identity_op_lock.lock().await;
            let mut inner = self.inner.write().await;
            if let Err(e) = identity_apply::reconcile_persisted_identity_from_file(
                &mut inner,
                &self.config_dir,
                &self.storage_dir,
            ) {
                tracing::debug!("identity status reconcile skipped: {e}");
            }
            inner.identity.clone()
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            self.inner.read().await.identity.clone()
        }
    }

    /// Local identity public key as 128 lowercase hex when identity is configured.
    ///
    /// Matches [`Self::identity_status`]: prefer the on-disk identity when its hash
    /// matches status (covers replace-before-live-restart), else the live bridge
    /// only when its hash matches status.
    pub async fn identity_public_key_hex(&self) -> Option<String> {
        let status = self.inner.read().await.identity.clone();
        if !status.configured {
            return None;
        }
        #[cfg(feature = "rns-stack")]
        {
            if let Ok(id) = identity_apply::load_identity_from_file(&self.config_dir) {
                let file_hash = hex::encode(id.hash);
                if file_hash.eq_ignore_ascii_case(&status.identity_hash) {
                    return Some(hex::encode(id.get_public_key()));
                }
            }
            if let Some(live) = self.live_opt()
                && live
                    .identity_hash_hex()
                    .eq_ignore_ascii_case(&status.identity_hash)
            {
                return Some(live.identity_public_key_hex());
            }
            None
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            None
        }
    }

    /// Register a destination hash + 64-byte public key for Direct LXMF (Columba QR).
    pub fn register_known_identity(
        &self,
        destination_hash: &str,
        public_key_hex: &str,
    ) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        {
            let (dest, key) = validated_known_identity_key(destination_hash, public_key_hex)?;
            let live = self.require_live()?;
            live.register_known_identity(&dest, key)?;
            Ok(())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = (destination_hash, public_key_hex);
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    async fn ensure_identity_replace_allowed(&self, replace: bool) -> Result<(), String> {
        let configured = self.inner.read().await.identity.configured;
        if configured && !replace {
            return Err("identity_already_configured".into());
        }
        Ok(())
    }

    pub async fn identity_generate(
        &self,
        display_name: Option<String>,
        replace: bool,
    ) -> Result<StackIdentity, String> {
        identity_apply::identity_requires_rns_stack()?;
        let _op = self.identity_op_lock.lock().await;
        self.ensure_identity_replace_allowed(replace).await?;
        #[cfg(feature = "rns-stack")]
        {
            let (rns_identity, mnemonic) = identity_apply::generate_identity_with_mnemonic()?;
            let mut inner = self.inner.write().await;
            let identity = identity_apply::apply_unified_identity(
                &mut inner,
                &self.config_dir,
                &self.storage_dir,
                &rns_identity,
                display_name,
                Some(mnemonic),
            )?;
            drop(inner);
            self.maybe_emit_identity_restart();
            Ok(identity)
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    pub async fn identity_import(
        &self,
        mnemonic: &str,
        display_name: Option<String>,
        replace: bool,
    ) -> Result<StackIdentity, String> {
        identity_apply::identity_requires_rns_stack()?;
        let _op = self.identity_op_lock.lock().await;
        self.ensure_identity_replace_allowed(replace).await?;
        #[cfg(feature = "rns-stack")]
        {
            let (rns_identity, normalized) = identity_apply::identity_from_mnemonic(mnemonic)?;
            let mut inner = self.inner.write().await;
            let identity = identity_apply::apply_unified_identity(
                &mut inner,
                &self.config_dir,
                &self.storage_dir,
                &rns_identity,
                display_name,
                Some(normalized),
            )?;
            drop(inner);
            self.maybe_emit_identity_restart();
            Ok(identity)
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    pub async fn identity_import_private(
        &self,
        private_key: &str,
        display_name: Option<String>,
        replace: bool,
    ) -> Result<StackIdentity, String> {
        identity_apply::identity_requires_rns_stack()?;
        let _op = self.identity_op_lock.lock().await;
        self.ensure_identity_replace_allowed(replace).await?;
        #[cfg(feature = "rns-stack")]
        {
            let bytes = identity_import::decode_private_key_input(private_key)?;
            let rns_identity = identity_apply::identity_from_private_bytes(&bytes)?;
            let mut inner = self.inner.write().await;
            let identity = identity_apply::apply_unified_identity(
                &mut inner,
                &self.config_dir,
                &self.storage_dir,
                &rns_identity,
                display_name,
                None,
            )?;
            drop(inner);
            self.maybe_emit_identity_restart();
            Ok(identity)
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    pub async fn identity_export_backup(
        &self,
        passphrase: &str,
    ) -> Result<serde_json::Value, String> {
        identity_apply::identity_requires_rns_stack()?;
        #[cfg(feature = "rns-stack")]
        {
            let snapshot = {
                let inner = self.inner.read().await;
                identity_backup::IdentityExportSnapshot::from_state(&inner)
            };
            let config_dir = self.config_dir.clone();
            let pin = passphrase.to_string();
            tokio::task::spawn_blocking(move || {
                identity_backup::export_rsi_backup(&config_dir, &snapshot, &pin)
            })
            .await
            .map_err(|e| format!("identity export task failed: {e}"))?
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = passphrase;
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    pub async fn identity_export_raw(&self, passphrase: &str) -> Result<serde_json::Value, String> {
        identity_apply::identity_requires_rns_stack()?;
        #[cfg(feature = "rns-stack")]
        {
            identity_backup::validate_backup_pin(passphrase)?;
            let snapshot = {
                let inner = self.inner.read().await;
                identity_backup::IdentityExportSnapshot::from_state(&inner)
            };
            let config_dir = self.config_dir.clone();
            tokio::task::spawn_blocking(move || {
                identity_backup::export_raw_identity(&config_dir, &snapshot)
            })
            .await
            .map_err(|e| format!("identity export task failed: {e}"))?
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = passphrase;
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    pub async fn identity_import_backup(
        &self,
        backup: serde_json::Value,
        passphrase: &str,
        display_name: Option<String>,
        replace: bool,
    ) -> Result<StackIdentity, String> {
        identity_apply::identity_requires_rns_stack()?;
        // Fast path UX check; real gate is under the write lock after Argon2.
        self.ensure_identity_replace_allowed(replace).await?;
        #[cfg(feature = "rns-stack")]
        {
            let pin = passphrase.to_string();
            let parsed = tokio::task::spawn_blocking(move || {
                identity_backup::parse_identity_backup(backup, &pin)
            })
            .await
            .map_err(|e| format!("identity import task failed: {e}"))??;
            let _op = self.identity_op_lock.lock().await;
            let mut inner = self.inner.write().await;
            if inner.identity.configured && !replace {
                return Err("identity_already_configured".into());
            }
            let identity = identity_backup::apply_parsed_backup(
                &mut inner,
                &self.config_dir,
                &self.storage_dir,
                parsed,
                display_name,
            )?;
            drop(inner);
            self.maybe_emit_identity_restart();
            Ok(identity)
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = (backup, passphrase, display_name);
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    pub async fn set_display_name(&self, name: &str) -> Result<(), String> {
        let _op = self.identity_op_lock.lock().await;
        let mut inner = self.inner.write().await;
        inner.identity.display_name = Some(name.to_string());
        inner.save(&self.config_dir, &self.storage_dir)?;
        let active = identity_slots::read_active_id(&self.config_dir);
        let _ = identity_slots::write_slot_meta(
            &self.config_dir,
            &active,
            Some(name),
            if inner.identity.configured {
                Some(inner.identity.identity_hash.as_str())
            } else {
                None
            },
            if inner.identity.configured {
                Some(inner.identity.lxmf_hash.as_str())
            } else {
                None
            },
        );
        Ok(())
    }

    pub async fn list_interfaces(&self) -> Vec<InterfaceRow> {
        let config_rows = match config::interfaces_from_config_dir(&self.config_dir) {
            Ok(rows) => rows,
            Err(_) => self.inner.read().await.interfaces.clone(),
        };

        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt()
            && let Ok(rows) = live.fetch_interfaces().await
            && !rows.is_empty()
        {
            return rows;
        }
        config_rows
    }

    pub async fn add_interface(&self, req: AddInterfaceRequest) -> Result<InterfaceRow, String> {
        {
            let inner = self.inner.read().await;
            if !inner.identity.configured {
                return Err("identity not configured".into());
            }
        }
        let row = {
            let _guard = self.config_op_lock.lock().await;
            config::add_interface_to_config(&self.config_dir, &req)?
        };
        self.sync_interfaces_from_config().await;
        self.emit_event("interface.state", serde_json::json!({ "action": "added" }));
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let _ = live.apply_interfaces(self).await;
        }
        Ok(row)
    }

    pub async fn update_interface(
        &self,
        id: &str,
        patch: UpdateInterfacePatch,
    ) -> Result<InterfaceRow, String> {
        let row = {
            let _guard = self.config_op_lock.lock().await;
            config::update_interface_in_config(&self.config_dir, id, &patch)?
        };
        self.sync_interfaces_from_config().await;
        self.emit_event(
            "interface.state",
            serde_json::json!({ "id": id, "action": "updated" }),
        );
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let _ = live.apply_interfaces(self).await;
        }
        Ok(row)
    }

    /// Configured interface name for `id`, resolved before a config mutation removes it.
    async fn interface_name_for_id(&self, id: &str) -> Option<String> {
        let inner = self.inner.read().await;
        inner
            .interfaces
            .iter()
            .find(|row| row.id.eq_ignore_ascii_case(id))
            .map(|row| row.name.clone())
    }

    /// Drop peer routes and live transport hops learned on an interface that just went away.
    async fn invalidate_routes_for_interface(&self, iface_name: &str) {
        let cleared = {
            let mut inner = self.inner.write().await;
            let cleared = clear_peer_routes_for_interface(&mut inner.peers, iface_name);
            if !cleared.is_empty()
                && let Err(e) = inner.save(&self.config_dir, &self.storage_dir)
            {
                tracing::warn!("failed to persist peers after interface route purge: {e}");
            }
            cleared
        };
        // A direct neighbour has hops with no via, so cleared route fields must drive this
        // just as much as dropped next hops.
        if cleared.is_empty() {
            return;
        }
        tracing::info!(
            iface = %iface_name,
            vias = cleared.dropped_vias.len(),
            peers = cleared.changed_peers,
            "cleared peer routes learned on removed interface"
        );
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.drop_routes_for_interface(iface_name, &cleared.dropped_vias)
                .await;
        }
        self.emit_event(
            "peers_updated",
            serde_json::json!({ "routes_cleared_interface": iface_name }),
        );
    }

    pub async fn delete_interface(&self, id: &str) -> Result<(), String> {
        let iface_name = self.interface_name_for_id(id).await;
        {
            let _guard = self.config_op_lock.lock().await;
            config::delete_interface_from_config(&self.config_dir, id)?;
        }
        self.sync_interfaces_from_config().await;
        self.reconcile_primary_after_interface_change().await;
        self.emit_event(
            "interface.state",
            serde_json::json!({ "id": id, "action": "deleted" }),
        );
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let _ = live.apply_interfaces(self).await;
        }
        if let Some(name) = iface_name {
            self.invalidate_routes_for_interface(&name).await;
        }
        Ok(())
    }

    pub async fn set_interface_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        let iface_name = if enabled {
            None
        } else {
            self.interface_name_for_id(id).await
        };
        {
            let _guard = self.config_op_lock.lock().await;
            config::set_interface_enabled_in_config(&self.config_dir, id, enabled)?;
        }
        self.sync_interfaces_from_config().await;
        self.reconcile_primary_after_interface_change().await;
        self.emit_event(
            "interface.state",
            serde_json::json!({ "id": id, "enabled": enabled }),
        );
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let _ = live.apply_interfaces(self).await;
        }
        if let Some(name) = iface_name {
            self.invalidate_routes_for_interface(&name).await;
        }
        Ok(())
    }

    pub async fn put_config_content(&self, content: &str) -> Result<(), String> {
        {
            let _guard = self.config_op_lock.lock().await;
            config::write_config(&self.config_dir, content)?;
        }
        self.sync_interfaces_from_config().await;
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let _ = live.apply_interfaces(self).await;
        }
        Ok(())
    }

    pub async fn import_config(
        &self,
        content: &str,
        mode: ImportMode,
    ) -> Result<ImportResult, String> {
        let result = {
            let _guard = self.config_op_lock.lock().await;
            config::import_config(&self.config_dir, content, mode)?
        };
        self.sync_interfaces_from_config().await;
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let _ = live.apply_interfaces(self).await;
        }
        Ok(result)
    }

    pub async fn patch_stack_settings(&self, patch: &StackSettingsPatch) -> Result<(), String> {
        let _guard = self.config_op_lock.lock().await;
        let _: StackSettings = config::apply_stack_settings_patch(&self.config_dir, patch)?;
        Ok(())
    }

    pub async fn list_contacts(&self) -> Vec<ContactRow> {
        #[cfg(feature = "rns-stack")]
        let announce_labels = self
            .live_opt()
            .map(|live| live.display_name_snapshot())
            .unwrap_or_default();
        #[cfg(not(feature = "rns-stack"))]
        let announce_labels: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();

        let mut inner = self.inner.write().await;
        let mut name_by_hash =
            topology::build_topology_name_map(&inner.peers, &[], &inner.nomad_nodes);
        topology::extend_name_map_with_announce_labels(&mut name_by_hash, &announce_labels);
        let changed = topology::overlay_contact_display_names(&mut inner.contacts, &name_by_hash);
        if changed > 0 {
            self.contact_name_persist_dirty
                .store(true, std::sync::atomic::Ordering::Relaxed);
        }
        // Failure point: contacts.json write fails after in-memory overlay. Fallback: keep
        // overlay for this process and retry persist on the next list_contacts call.
        if self
            .contact_name_persist_dirty
            .load(std::sync::atomic::Ordering::Relaxed)
        {
            match inner.save(&self.config_dir, &self.storage_dir) {
                Ok(()) => self
                    .contact_name_persist_dirty
                    .store(false, std::sync::atomic::Ordering::Relaxed),
                Err(e) => {
                    tracing::warn!("contact name persist after list_contacts failed: {e}");
                }
            }
        }
        inner.contacts.clone()
    }

    pub async fn clear_contacts(&self) -> Result<usize, String> {
        let mut inner = self.inner.write().await;
        let cleared = inner.contacts.len();
        // Announced / messaged destinations often live only in contacts; demote them to
        // peers so Clear Contacts does not empty the Peers tab.
        inner.demote_contacts_to_peers();
        inner.clear_contacts();
        inner.save(&self.config_dir, &self.storage_dir)?;
        self.emit_event(
            "contacts_updated",
            serde_json::json!({ "cleared": cleared }),
        );
        self.emit_event(
            "peers_updated",
            serde_json::json!({ "demoted_from_contacts": cleared }),
        );
        Ok(cleared)
    }

    /// List path-table peers. When `force_refresh` is true, always query live transport;
    /// otherwise the live bridge may serve a short-TTL maintained cache.
    pub async fn list_peers(&self) -> Vec<PeerRow> {
        self.list_peers_with_refresh(false).await
    }

    pub async fn list_peers_with_refresh(&self, force_refresh: bool) -> Vec<PeerRow> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let announce_labels = live.display_name_snapshot();
            let fetched = live.fetch_peers(force_refresh).await;
            let mut inner = self.inner.write().await;
            let mut peers = merge_live_peer_fetch(&mut inner.peers, fetched);
            let mut name_by_hash = topology::build_topology_name_map(
                &inner.peers,
                &inner.contacts,
                &inner.nomad_nodes,
            );
            topology::extend_name_map_with_announce_labels(&mut name_by_hash, &announce_labels);
            topology::overlay_peer_display_names(&mut peers, &name_by_hash);
            return peers;
        }
        let _ = force_refresh;
        let inner = self.inner.read().await;
        let mut peers = inner.peers.clone();
        let name_by_hash =
            topology::build_topology_name_map(&inner.peers, &inner.contacts, &inner.nomad_nodes);
        topology::overlay_peer_display_names(&mut peers, &name_by_hash);
        peers
    }

    pub async fn request_peer_path(&self, hash: &str) -> Result<(), String> {
        self.request_peer_path_with_opts(hash, false).await
    }

    pub async fn request_peer_path_with_opts(&self, hash: &str, force: bool) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let res = if force {
                live.request_path_force(hash).await
            } else {
                live.request_path(hash).await
            };
            if res.is_ok() {
                self.emit_event("peers_updated", serde_json::json!({ "hash": hash }));
            }
            return res;
        }
        let _ = (hash, force);
        Ok(())
    }

    /// Clear the whole RNS path table; returns the number of routes dropped.
    pub async fn drop_path_table(&self) -> Result<i64, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let res = live.drop_path_table().await;
            if res.is_ok() {
                self.emit_event("peers_updated", serde_json::json!({}));
            }
            return res;
        }
        Ok(0)
    }

    pub async fn probe_peer(&self, hash: &str) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let res = live.probe_peer(hash).await;
            if res.is_ok() {
                self.emit_event("peers_updated", serde_json::json!({ "hash": hash }));
            }
            return res;
        }
        let res = Ok(serde_json::json!({ "ok": true, "mode": "local", "hash": hash }));
        if res.is_ok() {
            self.emit_event("peers_updated", serde_json::json!({ "hash": hash }));
        }
        res
    }

    /// Persisted global path-medium preference (default `lowest`).
    pub async fn path_medium_preference(&self) -> PathMediumPreferenceSetting {
        self.inner.read().await.path_medium_preference
    }

    /// Persist the global preference, then hot-apply it to a live transport.
    ///
    /// Failure point: durable save — the in-memory value is rolled back so the
    /// stored and applied preference cannot diverge. Failure point: live apply —
    /// persisted preference is rolled back to the prior snapshot so disk/UI cannot
    /// drift ahead of the transport. When the stack is not live the value is
    /// stored only and applied on the next start.
    pub async fn set_path_medium_preference(
        &self,
        preference: PathMediumPreferenceSetting,
    ) -> Result<(), String> {
        let _op = self.path_medium_op_lock.lock().await;
        let snapshot = {
            let mut inner = self.inner.write().await;
            let snapshot = inner.path_medium_preference;
            inner.set_path_medium_preference(preference);
            if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                inner.set_path_medium_preference(snapshot);
                return Err(e);
            }
            snapshot
        };
        #[cfg(test)]
        if let Some(err) = self.take_test_path_medium_apply_error().await {
            self.rollback_path_medium_preference(snapshot).await;
            return Err(err);
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt()
            && let Err(e) = live.apply_path_medium_preference(preference).await
        {
            self.rollback_path_medium_preference(snapshot).await;
            return Err(e);
        }
        self.emit_event(
            "path_medium_preference",
            serde_json::json!({ "preference": preference.as_str() }),
        );
        Ok(())
    }

    /// All persisted medium pins as `{ "<32 hex dest>": "rf" | "network" }`.
    pub async fn peer_medium_pins_json(&self) -> serde_json::Value {
        self.inner.read().await.peer_medium_pins.to_json()
    }

    /// Persist a destination medium pin (`None` clears it), then hot-apply it.
    ///
    /// Failure point: live apply — pin map is rolled back to the pre-save snapshot
    /// so disk cannot drift ahead of the transport.
    pub async fn set_peer_medium_pin(
        &self,
        hash: &str,
        pin: Option<PathMediumSetting>,
    ) -> Result<String, String> {
        let _op = self.path_medium_op_lock.lock().await;
        let (canonical, pin_snapshot) = {
            let mut inner = self.inner.write().await;
            let pin_snapshot = inner.peer_medium_pins.clone();
            let canonical = inner.set_peer_medium_pin(hash, pin)?;
            if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                inner.peer_medium_pins = pin_snapshot;
                return Err(e);
            }
            (canonical, pin_snapshot)
        };
        #[cfg(test)]
        if let Some(err) = self.take_test_path_medium_apply_error().await {
            self.rollback_peer_medium_pins(pin_snapshot).await;
            return Err(err);
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt()
            && let Err(e) = live.apply_peer_medium_pin(&canonical, pin).await
        {
            self.rollback_peer_medium_pins(pin_snapshot).await;
            return Err(e);
        }
        self.emit_event("peers_updated", serde_json::json!({ "hash": canonical }));
        Ok(canonical)
    }

    async fn rollback_path_medium_preference(&self, snapshot: PathMediumPreferenceSetting) {
        let mut inner = self.inner.write().await;
        inner.set_path_medium_preference(snapshot);
        if let Err(save_err) = inner.save(&self.config_dir, &self.storage_dir) {
            tracing::warn!("path medium preference rollback persist failed: {save_err}");
        }
    }

    async fn rollback_peer_medium_pins(&self, snapshot: path_medium::PeerMediumPins) {
        let mut inner = self.inner.write().await;
        inner.peer_medium_pins = snapshot;
        if let Err(save_err) = inner.save(&self.config_dir, &self.storage_dir) {
            tracing::warn!("peer medium pin rollback persist failed: {save_err}");
        }
    }

    #[cfg(test)]
    async fn take_test_path_medium_apply_error(&self) -> Option<String> {
        self.test_path_medium_apply_error.lock().await.take()
    }

    #[cfg(test)]
    async fn force_next_path_medium_apply_error(&self, err: impl Into<String>) {
        *self.test_path_medium_apply_error.lock().await = Some(err.into());
    }

    /// Ranked transport path slots for one destination plus the stored preference / pin.
    pub async fn peer_path_slots(&self, hash: &str) -> Result<serde_json::Value, String> {
        let canonical = canonical_peer_hash(hash)?;
        let (preference, pin) = {
            let inner = self.inner.read().await;
            (
                inner.path_medium_preference,
                inner.peer_medium_pins.get(&canonical),
            )
        };
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let (paths, effective_preference) = live.path_slots(&canonical).await?;
            return Ok(peer_path_slots_json(
                &canonical,
                &PeerPathSlotsView {
                    preference,
                    pin,
                    effective_preference: Some(effective_preference),
                    paths,
                    live: true,
                },
            ));
        }
        // Stack not live: report the stored preference / pin with no live slots.
        Ok(peer_path_slots_json(
            &canonical,
            &PeerPathSlotsView {
                preference,
                pin,
                effective_preference: None,
                paths: Vec::new(),
                live: false,
            },
        ))
    }

    pub async fn list_propagation(&self) -> serde_json::Value {
        let inner = self.inner.read().await;
        let preferred_id = inner.preferred_propagation_id.clone();
        let auto_sync_interval_sec = inner.auto_sync_interval_sec;
        let propagation_mode = inner.propagation_mode;
        let pn_hosting_policy = inner.pn_hosting_policy.clone();
        #[cfg(feature = "rns-stack")]
        let local_stats = if let Some(live) = self.live_opt() {
            let (count, bytes) = live.propagation_local_stats();
            Some(LocalPropagationStats {
                count,
                bytes,
                serving: live.propagation_is_local_serving(),
                load_pending: live.propagation_messagestore_load_pending(),
                hash: live.propagation_local_hash(),
            })
        } else {
            None
        };
        let propagation: Vec<serde_json::Value> = inner
            .propagation
            .iter()
            .map(|p| {
                let preferred = preferred_id.as_deref() == Some(p.id.as_str());
                let mut hops = p.hops;
                let mut path_interface: Option<String> = None;
                #[cfg(feature = "rns-stack")]
                if p.id != "local-prop"
                    && let Some(live) = self.live_opt()
                    && let Some(dest) = p.destination_hash.as_deref()
                {
                    let (live_hops, live_iface) = live.live_path_fields_for_destination(dest);
                    if hops.is_none() {
                        hops = live_hops;
                    }
                    path_interface = live_iface;
                }
                let mut row = serde_json::json!({
                    "id": p.id,
                    "name": p.name,
                    "hops": hops,
                    "enabled": p.enabled,
                    "status": p.status,
                    "preferred": preferred,
                    "destination_hash": p.destination_hash,
                });
                if let Some(iface) = path_interface
                    && let Some(obj) = row.as_object_mut()
                {
                    obj.insert("interface".into(), serde_json::Value::String(iface));
                }
                #[cfg(feature = "rns-stack")]
                if p.id == "local-prop"
                    && let Some(stats) = &local_stats
                    && let Some(obj) = row.as_object_mut()
                {
                    obj.insert(
                        "message_count".into(),
                        serde_json::Value::Number(stats.count.into()),
                    );
                    obj.insert(
                        "storage_bytes".into(),
                        serde_json::Value::Number(stats.bytes.into()),
                    );
                    // Keep the user's Host toggle (persisted). Serving is
                    // reflected in `status` (`active` / `loading` / `idle`) —
                    // overwriting enabled with serving hid local-prop from
                    // Auto settle whenever the node was not yet announcing.
                    obj.insert("enabled".into(), serde_json::Value::Bool(p.enabled));
                    obj.insert(
                        "status".into(),
                        serde_json::Value::String(
                            local_propagation_status(stats.serving, stats.load_pending, p.enabled)
                                .into(),
                        ),
                    );
                    obj.insert(
                        "destination_hash".into(),
                        serde_json::Value::String(stats.hash.clone()),
                    );
                }
                row
            })
            .collect();
        let auto_blacklist = inner.propagation_auto_blacklist.clone();
        serde_json::json!({
            "propagation": propagation,
            "preferred_id": preferred_id,
            "auto_sync_interval_sec": auto_sync_interval_sec,
            "propagation_mode": propagation_mode.as_str(),
            "propagation_auto_blacklist": auto_blacklist,
            "pn_hosting_policy": pn_hosting_policy,
        })
    }

    pub async fn add_propagation_auto_blacklist(
        &self,
        destination_hash: &str,
    ) -> Result<(), String> {
        {
            let mut inner = self.inner.write().await;
            inner.add_propagation_auto_blacklist(destination_hash)?;
            inner.save(&self.config_dir, &self.storage_dir)?;
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.refresh_pn_cascade_candidates().await;
        }
        Ok(())
    }

    pub async fn remove_propagation_auto_blacklist(
        &self,
        destination_hash: &str,
    ) -> Result<(), String> {
        {
            let mut inner = self.inner.write().await;
            inner.remove_propagation_auto_blacklist(destination_hash)?;
            inner.save(&self.config_dir, &self.storage_dir)?;
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.refresh_pn_cascade_candidates().await;
        }
        Ok(())
    }

    pub fn list_discovered_propagation(&self) -> Vec<DiscoveredPropagationRow> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.list_discovered_propagation();
        }
        Vec::new()
    }

    pub async fn set_preferred_propagation(&self, id: &str) -> Result<(), String> {
        let (prop_hash, mode) = {
            let mut inner = self.inner.write().await;
            inner.set_preferred_propagation(id)?;
            let hash = inner
                .propagation
                .iter()
                .find(|p| p.id == id)
                .and_then(|p| p.destination_hash.clone());
            let mode = inner.propagation_mode;
            inner.save(&self.config_dir, &self.storage_dir)?;
            (hash, mode)
        };
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            // Mode Off keeps Preferred on disk but never arms it for outbound.
            let armed = if mode.is_off() {
                None
            } else {
                prop_hash.as_deref()
            };
            live.set_outbound_propagation_node(armed).await;
            live.refresh_pn_cascade_candidates().await;
            if prop_hash.is_none() {
                tracing::warn!(
                    target: "lxmf-outbound",
                    preferred_id = %id,
                    "set_preferred_propagation: preferred row has no destination_hash"
                );
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        let _ = mode;
        Ok(())
    }

    /// Apply the renderer propagation mode. `Off` disarms the outbound PN and empties the
    /// Direct→PN cascade so nothing is deposited on any propagation node.
    pub async fn set_propagation_mode(&self, mode: &str) -> Result<(), String> {
        let mode = parse_propagation_mode(mode)?;
        let prop_hash = {
            let mut inner = self.inner.write().await;
            // Snapshot for rollback if durable save fails after in-memory mutate.
            let snapshot = inner.propagation_mode;
            inner.set_propagation_mode(mode);
            let hash = inner.preferred_propagation_id.as_ref().and_then(|id| {
                inner
                    .propagation
                    .iter()
                    .find(|p| p.id == *id)
                    .and_then(|p| p.destination_hash.clone())
            });
            if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                inner.set_propagation_mode(snapshot);
                return Err(e);
            }
            hash
        };
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let armed = if mode.is_off() {
                None
            } else {
                prop_hash.as_deref()
            };
            live.set_outbound_propagation_node(armed).await;
            live.refresh_pn_cascade_candidates().await;
        }
        #[cfg(not(feature = "rns-stack"))]
        let _ = prop_hash;
        Ok(())
    }

    pub async fn set_propagation_auto_sync_interval(&self, sec: u32) -> Result<(), String> {
        let mut inner = self.inner.write().await;
        inner.set_auto_sync_interval_sec(sec);
        inner.save(&self.config_dir, &self.storage_dir)?;
        Ok(())
    }

    pub async fn set_pn_hosting_policy(&self, policy: PnHostingPolicy) -> Result<(), String> {
        let policy = {
            let mut inner = self.inner.write().await;
            // Snapshot for rollback if durable save fails after in-memory mutate.
            let snapshot = inner.pn_hosting_policy.clone();
            inner.set_pn_hosting_policy(policy)?;
            let policy = inner.pn_hosting_policy.clone();
            if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                inner.pn_hosting_policy = snapshot;
                return Err(e);
            }
            policy
        };
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.apply_pn_hosting_policy(&policy).await?;
        }
        Ok(())
    }

    /// The app confirms inbound LXMF it has handled, by hex `message_hash`, so `local-prop` mail
    /// held for it can leave the local store. Returns how many hashes were accepted.
    pub fn acknowledge_inbound_lxmf(&self, message_hashes: &[String]) -> Result<usize, String> {
        #[cfg(feature = "rns-stack")]
        {
            let ids = live::parse_inbound_ack_hashes(message_hashes)?;
            if ids.is_empty() {
                return Ok(0);
            }
            let Some(live) = self.live_opt() else {
                return Err("PROPAGATION_STACK_NOT_LIVE".into());
            };
            let accepted = ids.len();
            live.acknowledge_inbound_lxmf(ids);
            Ok(accepted)
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = message_hashes;
            Err("PROPAGATION_STACK_NOT_LIVE".into())
        }
    }

    pub async fn start_propagation_sync(&self, propagation_id: &str) -> Result<(), String> {
        let prop_hash = {
            let inner = self.inner.read().await;
            inner
                .propagation
                .iter()
                .find(|p| p.id == propagation_id)
                .and_then(|p| p.destination_hash.clone())
                .ok_or_else(|| format!("propagation node not found: {propagation_id}"))?
        };
        let lxmf = {
            let inner = self.inner.read().await;
            inner.identity.lxmf_hash.clone()
        };
        let is_local = propagation_id == "local-prop";
        let local_prop_hash = {
            #[cfg(feature = "rns-stack")]
            {
                self.live_opt()
                    .map(|live| live.propagation_local_hash())
                    .unwrap_or_default()
            }
            #[cfg(not(feature = "rns-stack"))]
            {
                String::new()
            }
        };
        let sync_self = is_local
            || prop_hash.eq_ignore_ascii_case(&lxmf)
            || (!local_prop_hash.is_empty() && prop_hash.eq_ignore_ascii_case(&local_prop_hash));
        // Local inbox lives in this process — settle without a self LinkRequest,
        // but still drain our own mail out of the local PN store into Chat.
        if is_local {
            #[cfg(feature = "rns-stack")]
            {
                let Some(live) = self.live_opt() else {
                    // Match remotes: Auto cascade soft-defers and retries when attach lags.
                    return Err("PROPAGATION_STACK_NOT_LIVE".into());
                };
                // A large local store can hold the node for minutes while it loads; answer
                // now (the drain is queued for when the load ends) instead of making the
                // caller wait out the scan past its request timeout.
                match live.sync_local_propagation_inbox().await {
                    live::LocalPropagationSync::Loading => {
                        return Err("PROPAGATION_LOCAL_STORE_LOADING".into());
                    }
                    // A stop closed the drain set before this Sync's drain ran: no mail moved,
                    // so report the stack as not live (Auto defers and retries) instead of
                    // completing.
                    live::LocalPropagationSync::Unavailable => {
                        return Err("PROPAGATION_STACK_NOT_LIVE".into());
                    }
                    live::LocalPropagationSync::Drained(_) => {}
                }
            }
            self.emit_event(
                "propagation_sync",
                serde_json::json!({
                    "active": false,
                    "progress": 100.0,
                    "message": null,
                }),
            );
            return Ok(());
        }
        // Remote row pointing at our own hashes would still try a self-link.
        if sync_self {
            return Err("LOCAL_PROPAGATION_SYNC_UNSUPPORTED".into());
        }
        #[cfg(feature = "rns-stack")]
        {
            if let Some(live) = self.live_opt() {
                live.clone().start_propagation_sync(&prop_hash).await?;
                return Ok(());
            }
            // Never fall through to the persistence stub: it marks sync active at
            // progress 0 with no emitter, so the renderer stall-watchdogs for 45s.
            // Match start_propagation_sync_by_hash — cascade can defer/retry.
            Err("PROPAGATION_STACK_NOT_LIVE".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let mut inner = self.inner.write().await;
            inner.start_propagation_sync(propagation_id)?;
            inner.save(&self.config_dir, &self.storage_dir)?;
            self.emit_event("propagation_sync", inner.propagation_sync.clone());
            Ok(())
        }
    }

    /// One-time remote sync by destination hash. Does not add a configured row or change Preferred.
    pub async fn start_propagation_sync_by_hash(
        &self,
        destination_hash: &str,
    ) -> Result<(), String> {
        let prop_hash = destination_hash.trim().to_lowercase();
        if prop_hash.len() != 32 || !prop_hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("destination_hash must be 32 hex characters".into());
        }
        let lxmf = {
            let inner = self.inner.read().await;
            inner.identity.lxmf_hash.clone()
        };
        let local_prop_hash = {
            #[cfg(feature = "rns-stack")]
            {
                self.live_opt()
                    .map(|live| live.propagation_local_hash())
                    .unwrap_or_default()
            }
            #[cfg(not(feature = "rns-stack"))]
            {
                String::new()
            }
        };
        if prop_hash.eq_ignore_ascii_case(&lxmf)
            || (!local_prop_hash.is_empty() && prop_hash.eq_ignore_ascii_case(&local_prop_hash))
        {
            return Err("LOCAL_PROPAGATION_SYNC_UNSUPPORTED".into());
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.clone().start_propagation_sync(&prop_hash).await?;
            return Ok(());
        }
        Err("PROPAGATION_STACK_NOT_LIVE".into())
    }

    pub async fn cancel_propagation_sync(&self) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.cancel_propagation_sync().await;
            return Ok(());
        }
        let mut inner = self.inner.write().await;
        inner.cancel_propagation_sync();
        inner.save(&self.config_dir, &self.storage_dir)?;
        self.emit_event("propagation_sync", inner.propagation_sync.clone());
        Ok(())
    }

    pub async fn set_propagation_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        if id == "local-prop" {
            #[cfg(feature = "rns-stack")]
            if let Some(live) = self.live_opt() {
                live.set_local_propagation_serving(enabled).await;
            }
        }
        {
            let mut inner = self.inner.write().await;
            inner.set_propagation_enabled(id, enabled)?;
            inner.save(&self.config_dir, &self.storage_dir)?;
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.refresh_pn_cascade_candidates().await;
        }
        Ok(())
    }

    pub async fn add_propagation_node(
        &self,
        destination_hash: &str,
        name: Option<String>,
        skip_probe: bool,
    ) -> Result<serde_json::Value, String> {
        let hash = destination_hash.trim().to_lowercase();
        // Prefer live known key / discovered announce metadata before persist.
        let (pub_hex, id_hex) = {
            #[cfg(feature = "rns-stack")]
            if let Some(live) = self.live_opt() {
                let discovered = live
                    .list_discovered_propagation()
                    .into_iter()
                    .find(|d| d.destination_hash.to_lowercase() == hash);
                let id_hex = discovered.as_ref().and_then(|d| d.identity_hash.clone());
                let discovered_pub = discovered.as_ref().and_then(|d| d.public_key.clone());
                let pub_key = live.register_propagation_node_identity(
                    &hash,
                    discovered_pub.as_deref(),
                    id_hex.as_deref(),
                    false,
                );
                let pub_hex = pub_key.map(hex::encode).or(discovered_pub);
                (pub_hex, id_hex)
            } else {
                (None, None)
            }
            #[cfg(not(feature = "rns-stack"))]
            {
                let _ = skip_probe;
                (None, None)
            }
        };
        #[cfg(feature = "rns-stack")]
        if !skip_probe && let Some(live) = self.live_opt() {
            live.probe_propagation_offer(&hash).await?;
        }
        let mut inner = self.inner.write().await;
        let mut row = inner.add_propagation_node(destination_hash, name)?;
        if (pub_hex.is_some() || id_hex.is_some())
            && let Some(node) = inner.propagation.iter_mut().find(|p| p.id == row.id)
        {
            if pub_hex.is_some() {
                node.public_key = pub_hex.clone();
            }
            if id_hex.is_some() {
                node.identity_hash = id_hex.clone();
            }
            row = node.clone();
        }
        inner.save(&self.config_dir, &self.storage_dir)?;
        drop(inner);
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.refresh_pn_cascade_candidates().await;
        }
        Ok(serde_json::json!({ "ok": true, "node": row }))
    }

    pub async fn remove_propagation_node(&self, id: &str) -> Result<(), String> {
        // Live sync tracks progress in PropagationBridge, not persisted flags — always
        // cancel before mutating so RF/`/offer` work cannot outlive a deleted node.
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.cancel_propagation_sync().await;
            // Quiet supersede — renderer must not map this to "node unreachable".
            self.emit_event(
                "propagation_sync",
                serde_json::json!({
                    "active": false,
                    "progress": 0.0,
                    "message": "PROPAGATION_SYNC_SUPERSEDED",
                }),
            );
        }
        let cleared_preferred = {
            let mut inner = self.inner.write().await;
            let was_preferred = inner.preferred_propagation_id.as_deref() == Some(id);
            // Snapshot for rollback if durable save fails after in-memory mutate.
            let snapshot = serde_json::to_value(&*inner).ok();
            inner.remove_propagation_node(id)?;
            if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                if let Some(snap) = snapshot
                    && let Ok(restored) = serde_json::from_value::<PersistedState>(snap)
                {
                    inner.restore_after_failed_save(restored);
                }
                return Err(e);
            }
            was_preferred
        };
        if cleared_preferred {
            #[cfg(feature = "rns-stack")]
            if let Some(live) = self.live_opt() {
                live.set_outbound_propagation_node(None).await;
            }
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.refresh_pn_cascade_candidates().await;
        }
        Ok(())
    }

    pub async fn rename_propagation_node(&self, id: &str, name: &str) -> Result<(), String> {
        let mut inner = self.inner.write().await;
        let snapshot = serde_json::to_value(&*inner).ok();
        inner.rename_propagation_node(id, name)?;
        if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
            if let Some(snap) = snapshot
                && let Ok(restored) = serde_json::from_value::<PersistedState>(snap)
            {
                inner.restore_after_failed_save(restored);
            }
            return Err(e);
        }
        Ok(())
    }

    pub async fn ping_destination(
        &self,
        destination_hash: &str,
    ) -> Result<serde_json::Value, String> {
        let started = std::time::Instant::now();
        let probe = self.probe_peer(destination_hash).await?;
        let rtt_ms = started.elapsed().as_millis() as u64;
        let ok = probe
            .get("ok")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        Ok(serde_json::json!({ "ok": ok, "rtt_ms": rtt_ms }))
    }

    pub async fn list_rmap_discovered(&self) -> Vec<rmap_discovery::RmapDiscoveredWireRow> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.fetch_rmap_discovered().await;
        }
        #[cfg(not(feature = "rns-stack"))]
        let _ = self;
        Vec::new()
    }

    pub async fn topology_snapshot(&self) -> serde_json::Value {
        let peers = self.list_peers().await;
        let (selected, total) =
            topology::select_peers_for_topology(&peers, topology::TOPOLOGY_PEER_CAP);
        let truncated = total > selected.len();
        let (mut nodes, edges) = topology::build_topology(&selected);
        let inner = self.inner.read().await;
        let mut name_by_hash =
            topology::build_topology_name_map(&inner.peers, &inner.contacts, &inner.nomad_nodes);
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            topology::extend_name_map_with_announce_labels(
                &mut name_by_hash,
                &live.display_name_snapshot(),
            );
        }
        topology::merge_topology_display_names(&mut nodes, &name_by_hash);
        serde_json::json!({
            "nodes": nodes,
            "edges": edges,
            "total": total,
            "shown": nodes.len(),
            "truncated": truncated,
        })
    }

    pub async fn clear_announces(&self) -> Result<(), String> {
        let mut inner = self.inner.write().await;
        inner.clear_peers();
        inner.save(&self.config_dir, &self.storage_dir)?;
        self.emit_event("peers_updated", serde_json::json!({ "cleared": true }));
        Ok(())
    }

    /// Send an LXMF delivery announce immediately (live stack only).
    pub async fn announce_now(&self) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.announce_lxmf_now().await;
        }
        #[cfg(feature = "rns-stack")]
        {
            Err("live RNS bridge unavailable; start stack with identity configured".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("announce requires an rns-stack sidecar build".into())
        }
    }

    pub async fn list_nomad_nodes(&self) -> Vec<NomadNodeRow> {
        let mut nodes = self.inner.read().await.nomad_nodes.clone();
        // Own Nomad announces often sit in the path table as multi-hop echoes.
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let our_id = live.identity_hash_hex();
            for node in &mut nodes {
                if node
                    .identity_hash
                    .as_ref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&our_id))
                {
                    node.hops = Some(0);
                }
            }
        }
        nodes
    }

    pub async fn set_nomad_favorite(&self, hash: &str, favorited: bool) -> Result<(), String> {
        let mut inner = self.inner.write().await;
        inner.set_nomad_favorite(hash, favorited);
        inner.save(&self.config_dir, &self.storage_dir)?;
        Ok(())
    }

    /// Persist whether we identify to one Nomad node. Turning it off also
    /// closes a cached identified Link to that node.
    pub async fn set_nomad_identify(&self, hash: &str, identify: bool) -> Result<(), String> {
        {
            let mut inner = self.inner.write().await;
            let key = hash.trim().to_lowercase();
            let matches = |n: &NomadNodeRow| n.destination_hash.to_lowercase() == key;
            let prior = inner.nomad_nodes.iter().find(|n| matches(n)).cloned();
            inner.set_nomad_identify(hash, identify);
            if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                // Failure point: disk write. Fallback: restore the row so memory
                // never reports a flag that was not persisted.
                match prior {
                    Some(row) => {
                        if let Some(slot) = inner.nomad_nodes.iter_mut().find(|n| matches(n)) {
                            *slot = row;
                        }
                    }
                    None => inner.nomad_nodes.retain(|n| !matches(n)),
                }
                return Err(e);
            }
        }
        #[cfg(feature = "rns-stack")]
        if !identify && let Some(live) = self.live_opt() {
            live.close_identified_nomad_link(Some(hash)).await;
        }
        Ok(())
    }

    /// Stop identifying to every Nomad node; returns how many flags changed.
    pub async fn clear_nomad_identify_all(&self) -> Result<usize, String> {
        let cleared = {
            let mut inner = self.inner.write().await;
            let identifying: Vec<String> = inner
                .nomad_nodes
                .iter()
                .filter(|n| n.identify)
                .map(|n| n.destination_hash.clone())
                .collect();
            let cleared = inner.clear_nomad_identify_all();
            if cleared > 0
                && let Err(e) = inner.save(&self.config_dir, &self.storage_dir)
            {
                for node in &mut inner.nomad_nodes {
                    if identifying.contains(&node.destination_hash) {
                        node.identify = true;
                    }
                }
                return Err(e);
            }
            cleared
        };
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.close_identified_nomad_link(None).await;
        }
        Ok(cleared)
    }

    #[cfg(feature = "rns-stack")]
    fn require_live(&self) -> Result<Arc<live::LiveBridge>, String> {
        self.live_opt()
            .ok_or_else(|| "Nomad serving requires a live RNS stack".into())
    }

    pub async fn nomad_serving_status(&self) -> NomadServingStatus {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.nomad_serving_status().await;
        }
        let inner = self.inner.read().await;
        NomadServingStatus {
            enabled: inner.nomad_serving_enabled,
            running: false,
            destination_hash: None,
            identity_hash: None,
            display_name: inner
                .nomad_serving_display_name
                .clone()
                .unwrap_or_else(|| "Nomad node".into()),
            page_count: 0,
            file_count: 0,
            stats: types::NomadServeStatsRow::default(),
            content_root: String::new(),
            content_source: inner.nomad_serving_content_source.clone(),
            content_layout: inner
                .nomad_serving_content_source
                .as_ref()
                .map(|_| "site_root".into()),
            watcher_status: Some("ok".into()),
            last_error: if inner.nomad_serving_content_source.is_none()
                && inner.nomad_serving_enabled
            {
                Some("content_source_required".into())
            } else {
                None
            },
            allow_executable_pages: inner.nomad_serving_allow_executable_pages,
        }
    }

    pub async fn set_nomad_content_source(
        &self,
        path: String,
        capability: Option<ConsumedPathCapability>,
    ) -> Result<NomadServingStatus, String> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err("content_source_required".into());
        }
        #[cfg(feature = "rns-stack")]
        {
            let live = self.require_live()?;
            let previous_source = {
                let inner = self.inner.read().await;
                inner.nomad_serving_content_source.clone()
            };
            let display_name = {
                let inner = self.inner.read().await;
                inner
                    .nomad_serving_display_name
                    .clone()
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| "Nomad node".into())
            };
            // Persist only the display preference; it is never sufficient
            // authority to serve. Doing this before the lifecycle transaction
            // means a save failure cannot disturb the running node/capability.
            {
                let mut inner = self.inner.write().await;
                inner.nomad_serving_content_source = Some(trimmed.to_string());
                if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                    inner.nomad_serving_content_source = previous_source;
                    return Err(e);
                }
            }

            match live
                .reconfigure_nomad_content_source(
                    std::path::PathBuf::from(trimmed),
                    capability,
                    display_name,
                )
                .await
            {
                Ok(_) => Ok(live.nomad_serving_status().await),
                Err(error) => {
                    let mut inner = self.inner.write().await;
                    inner.nomad_serving_content_source = previous_source;
                    if let Err(save_err) = inner.save(&self.config_dir, &self.storage_dir) {
                        tracing::warn!("nomad content-source rollback persist failed: {save_err}");
                    }
                    Err(error)
                }
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = trimmed;
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn set_nomad_serving(
        &self,
        enabled: bool,
        display_name: Option<String>,
        allow_executable_pages: Option<bool>,
    ) -> Result<NomadServingStatus, String> {
        let allow_executable_pages =
            normalize_nomad_allow_executable_pages(allow_executable_pages)?;
        let _op = self.nomad_serving_op_lock.lock().await;
        let display_name_provided = display_name.is_some();
        let sanitized_display = match display_name {
            Some(name) => Some(sanitize_nomad_display_name(&name)?),
            None => None,
        };

        #[cfg(feature = "rns-stack")]
        {
            // Reject before mutating prefs so a missing live stack leaves state untouched.
            let live = self.require_live()?;

            // Persist display-name / CGI prefs before stop/start; persist `enabled` only
            // after start/stop succeeds so a failed start cannot leave sticky enabled=true.
            let mut executable_changed = false;
            {
                let mut inner = self.inner.write().await;
                let previous_display = inner.nomad_serving_display_name.clone();
                let previous_allow = inner.nomad_serving_allow_executable_pages;
                if let Some(trimmed) = sanitized_display {
                    if trimmed.is_empty() {
                        inner.nomad_serving_display_name = None;
                    } else {
                        inner.nomad_serving_display_name = Some(trimmed);
                    }
                }
                if let Some(allow) = allow_executable_pages {
                    executable_changed = previous_allow != allow;
                    inner.nomad_serving_allow_executable_pages = allow;
                }
                if (display_name_provided || allow_executable_pages.is_some())
                    && let Err(e) = inner.save(&self.config_dir, &self.storage_dir)
                {
                    if display_name_provided {
                        inner.nomad_serving_display_name = previous_display;
                    }
                    if allow_executable_pages.is_some() {
                        inner.nomad_serving_allow_executable_pages = previous_allow;
                    }
                    return Err(e);
                }
            }

            if let Some(allow) = allow_executable_pages {
                live.nomad_server().set_allow_executable_pages(allow).await;
            }
            let name = {
                let inner = self.inner.read().await;
                inner
                    .nomad_serving_display_name
                    .clone()
                    .filter(|n| !n.trim().is_empty())
                    .or_else(|| {
                        inner
                            .identity
                            .display_name
                            .clone()
                            .filter(|n| !n.trim().is_empty() && n != "Self")
                    })
                    .unwrap_or_else(|| "Nomad node".into())
            };
            let running = live.nomad_server().is_running().await;
            // CGI flag is fixed at NomadNode::spawn — restart when it changes while live.
            if running && executable_changed {
                live.stop_nomad_serving().await?;
                if enabled {
                    live.start_nomad_serving(name.clone()).await?;
                }
            } else if enabled && running {
                live.nomad_server().set_display_name(&name).await;
                if let Err(e) = live.nomad_server().announce_now().await {
                    tracing::warn!("nomad re-announce failed: {e}");
                }
            } else if enabled {
                live.start_nomad_serving(name).await?;
            } else if running {
                // If stop fails, skip persisting enabled=false — leave sticky true
                // so restart can retry disable (mirrors enable-after-start-success).
                live.stop_nomad_serving().await?;
            }
            if enabled {
                // Refresh local host row when running (start path upserts on spawn).
                let status = live.nomad_serving_status().await;
                if let (Some(dest), Some(id_hash)) = (
                    status.destination_hash.as_ref(),
                    status.identity_hash.as_ref(),
                ) {
                    let mut inner = self.inner.write().await;
                    inner.upsert_nomad_node(
                        dest,
                        Some(id_hash.clone()),
                        Some(status.display_name.clone()),
                        Some(0),
                    );
                    if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                        tracing::warn!("nomad local host persist failed: {e}");
                    }
                }
            }
            {
                let mut inner = self.inner.write().await;
                inner.nomad_serving_enabled = enabled;
                inner.save(&self.config_dir, &self.storage_dir)?;
            }
            return Ok(live.nomad_serving_status().await);
        }

        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = allow_executable_pages;
            let _ = sanitized_display;
            let _ = display_name_provided;
            if enabled {
                return Err(NOMAD_REQUIRES_STACK.into());
            }
            {
                let mut inner = self.inner.write().await;
                inner.nomad_serving_enabled = false;
                inner.save(&self.config_dir, &self.storage_dir)?;
            }
            Ok(self.nomad_serving_status().await)
        }
    }

    pub async fn list_nomad_serving_pages(&self) -> Result<Vec<serde_json::Value>, String> {
        #[cfg(feature = "rns-stack")]
        {
            let pages = self.require_live()?.nomad_server().list_pages().await?;
            Ok(pages.into_iter().map(|e| serving_entry_json(&e)).collect())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn read_nomad_serving_page(&self, path: &str) -> Result<String, String> {
        #[cfg(feature = "rns-stack")]
        {
            return self.require_live()?.nomad_server().read_page(path).await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = path;
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn write_nomad_serving_page(&self, path: &str, content: &str) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        {
            return self
                .require_live()?
                .nomad_server()
                .write_page(path, content)
                .await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = (path, content);
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn delete_nomad_serving_page(&self, path: &str) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        {
            return self.require_live()?.nomad_server().delete_page(path).await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = path;
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn read_nomad_serving_page_acl(&self, path: &str) -> Result<Option<String>, String> {
        #[cfg(feature = "rns-stack")]
        {
            return self
                .require_live()?
                .nomad_server()
                .read_page_acl(path)
                .await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = path;
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn write_nomad_serving_page_acl(
        &self,
        path: &str,
        content: &str,
    ) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        {
            return self
                .require_live()?
                .nomad_server()
                .write_page_acl(path, content)
                .await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = (path, content);
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn delete_nomad_serving_page_acl(&self, path: &str) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        {
            return self
                .require_live()?
                .nomad_server()
                .delete_page_acl(path)
                .await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = path;
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn list_nomad_serving_files(&self) -> Result<Vec<serde_json::Value>, String> {
        #[cfg(feature = "rns-stack")]
        {
            let files = self.require_live()?.nomad_server().list_files().await?;
            Ok(files.into_iter().map(|e| serving_entry_json(&e)).collect())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn write_nomad_serving_file(
        &self,
        path: &str,
        content_base64: &str,
    ) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        {
            return self
                .require_live()?
                .nomad_server()
                .write_file_base64(path, content_base64)
                .await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = (path, content_base64);
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn delete_nomad_serving_file(&self, path: &str) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        {
            return self.require_live()?.nomad_server().delete_file(path).await;
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = path;
            Err(NOMAD_REQUIRES_STACK.into())
        }
    }

    pub async fn list_rrc_hubs(&self) -> Vec<RrcHubRow> {
        self.inner.read().await.rrc_hubs.clone()
    }

    pub async fn upsert_rrc_hub(
        &self,
        hash: &str,
        label: Option<String>,
        favorited: Option<bool>,
    ) -> Result<RrcHubRow, String> {
        let clean = hash.trim().to_lowercase().replace(':', "");
        if clean.len() != 32 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("dest_hash must be 32 hex characters".into());
        }
        let mut inner = self.inner.write().await;
        inner.upsert_rrc_hub_named(
            &clean,
            None,
            label.clone(),
            None,
            "manual",
            label.as_deref().map(|_| "manual"),
        );
        if let Some(fav) = favorited {
            inner.set_rrc_favorite(&clean, fav);
        }
        inner.save(&self.config_dir, &self.storage_dir)?;
        let hub = inner
            .rrc_hubs
            .iter()
            .find(|h| h.destination_hash.eq_ignore_ascii_case(&clean))
            .cloned()
            .ok_or_else(|| "hub upsert failed".to_string())?;
        Ok(hub)
    }

    pub async fn set_rrc_favorite(&self, hash: &str, favorited: bool) -> Result<(), String> {
        let clean = hash.trim().to_lowercase().replace(':', "");
        if clean.len() != 32 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("dest_hash must be 32 hex characters".into());
        }
        let mut inner = self.inner.write().await;
        inner.set_rrc_favorite(&clean, favorited);
        inner.save(&self.config_dir, &self.storage_dir)?;
        Ok(())
    }

    pub async fn rrc_connect(
        &self,
        dest_hash: &str,
        nickname: Option<String>,
    ) -> serde_json::Value {
        let clean = dest_hash.trim().to_lowercase().replace(':', "");
        if clean.len() != 32 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
            return serde_json::json!({ "ok": false, "error": "dest_hash must be 32 hex characters" });
        }
        let bytes = match hex::decode(&clean) {
            Ok(b) if b.len() == 16 => {
                let mut arr = [0u8; 16];
                arr.copy_from_slice(&b);
                arr
            }
            _ => {
                return serde_json::json!({ "ok": false, "error": "invalid dest_hash" });
            }
        };
        let nick = nickname
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "mesh-client".into());
        let hops = {
            let inner = self.inner.read().await;
            inner
                .rrc_hubs
                .iter()
                .find(|h| h.destination_hash.eq_ignore_ascii_case(&clean))
                .and_then(|h| h.hops)
                .unwrap_or(8)
        };
        {
            let mut inner = self.inner.write().await;
            inner.upsert_rrc_hub(&clean, None, None, Some(hops), "manual");
            let _ = inner.save(&self.config_dir, &self.storage_dir);
        }
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_connect(bytes, clean, hops, nick).await;
        }
        let _ = (bytes, nick, hops);
        serde_json::json!({
            "ok": false,
            "error": "rrc connect requires live rns-stack sidecar"
        })
    }

    pub async fn rrc_disconnect(&self, dest_hash_hex: Option<&str>) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_disconnect(dest_hash_hex).await;
        }
        let _ = dest_hash_hex;
        serde_json::json!({ "ok": true })
    }

    pub async fn rrc_status(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_status().await;
        }
        serde_json::json!({
            "sessions": [],
            "identity_hash": null,
        })
    }

    pub async fn rrc_join(
        &self,
        hub_dest_hash: &str,
        room: &str,
        key: Option<&str>,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_join(hub_dest_hash, room, key).await;
        }
        let _ = (hub_dest_hash, room, key);
        serde_json::json!({ "ok": false, "error": "rrc requires live rns-stack sidecar" })
    }

    pub async fn rrc_part(&self, hub_dest_hash: &str, room: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_part(hub_dest_hash, room).await;
        }
        let _ = (hub_dest_hash, room);
        serde_json::json!({ "ok": false, "error": "rrc requires live rns-stack sidecar" })
    }

    pub async fn rrc_send(
        &self,
        hub_dest_hash: &str,
        room: Option<&str>,
        body: &str,
        kind: Option<&str>,
        dst_hash: Option<&str>,
        reaction: Option<&RrcReactionRequest>,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live
                .rrc_send(
                    hub_dest_hash,
                    room,
                    body,
                    kind.unwrap_or("msg"),
                    dst_hash,
                    reaction,
                )
                .await;
        }
        let _ = (hub_dest_hash, room, body, kind, dst_hash, reaction);
        serde_json::json!({ "ok": false, "error": "rrc requires live rns-stack sidecar" })
    }

    pub async fn rrc_set_nick(
        &self,
        hub_dest_hash: Option<&str>,
        nickname: &str,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_set_nick(hub_dest_hash, nickname).await;
        }
        let _ = (hub_dest_hash, nickname);
        serde_json::json!({ "ok": false, "error": "rrc requires live rns-stack sidecar" })
    }

    pub async fn rrc_rooms(&self, hub_dest_hash: Option<&str>) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_rooms(hub_dest_hash).await;
        }
        let _ = hub_dest_hash;
        serde_json::json!({ "rooms": [] })
    }

    fn rrc_hub_stored_status_from_store(&self, persisted: &RrcHubPersisted) -> RrcHubStatus {
        let config = persisted.config.clone();
        let mut status = RrcHubStatus {
            enabled: config.enabled,
            running: false,
            destination_hash: None,
            identity_hash: None,
            hub_name: config.hub_name.clone(),
            started_at_ms: None,
            last_error: None,
            config,
            ..RrcHubStatus::default()
        };
        #[cfg(feature = "rns-stack")]
        {
            let path = rrc_hub_state::rrc_hub_identity_path(&self.storage_dir);
            if path.exists()
                && let Ok(identity) = identity_apply::load_identity_from_path(&path)
            {
                status.identity_hash = Some(hex::encode(identity.hash));
                status.destination_hash = Some(hex::encode(
                    rrc_hub::RrcHubHandle::destination_hash_for_identity(identity.hash),
                ));
            }
        }
        status
    }

    pub async fn rrc_hub_status(&self) -> RrcHubStatus {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let handle = live.rrc_hub_handle();
            if let Some(status) = handle.status().await {
                return status;
            }
            return match RrcHubStore::load_for_update(&self.storage_dir) {
                Ok(persisted) => {
                    let mut status = self.rrc_hub_stored_status_from_store(&persisted);
                    status.last_error = handle.current_last_error();
                    status
                }
                Err(error) => {
                    let fallback = RrcHubStore::load(&self.storage_dir);
                    let mut status = self.rrc_hub_stored_status_from_store(&fallback);
                    status.last_error = Some(error);
                    status
                }
            };
        }
        match RrcHubStore::load_for_update(&self.storage_dir) {
            Ok(persisted) => self.rrc_hub_stored_status_from_store(&persisted),
            Err(error) => {
                let fallback = RrcHubStore::load(&self.storage_dir);
                let mut status = self.rrc_hub_stored_status_from_store(&fallback);
                status.last_error = Some(error);
                status
            }
        }
    }

    fn flush_pending_rrc_hub_snapshot(&self) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let handle = live.rrc_hub_handle();
            if let Some(snapshot) = handle.take_pending_persist_snapshot()
                && let Err(error) = RrcHubStore::save(&self.storage_dir, &snapshot)
            {
                handle.restore_pending_persist_snapshot(snapshot);
                return Err(error);
            }
        }
        Ok(())
    }

    pub async fn rrc_hub_update_config(
        &self,
        mut config: RrcHubConfig,
    ) -> Result<RrcHubStatus, String> {
        let _op = self.rrc_hub_op_lock.lock().await;
        {
            let _store = self.rrc_hub_store_lock.lock().await;
            self.flush_pending_rrc_hub_snapshot()?;
            let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
            config.enabled = persisted.config.enabled;
            config.validate_and_normalize()?;
            let previous = persisted.clone();
            let old_hub_name = persisted.config.hub_name.clone();
            persisted.config = config.clone();
            RrcHubStore::save(&self.storage_dir, &persisted)?;
            #[cfg(feature = "rns-stack")]
            if let Some(live) = self.live_opt() {
                let handle = live.rrc_hub_handle();
                if let Err(error) = handle.apply_config(config.clone()).await {
                    if let Err(rollback_err) = RrcHubStore::save(&self.storage_dir, &previous) {
                        tracing::warn!(%rollback_err, "RRC hub config rollback persist failed");
                    }
                    return Err(error);
                }
                if old_hub_name != config.hub_name
                    && handle.is_running().await
                    && let Err(error) = handle.announce_now().await
                {
                    tracing::warn!(%error, "RRC hub re-announce after rename failed");
                }
            }
        }
        Ok(self.rrc_hub_status().await)
    }

    #[allow(clippy::needless_return, clippy::redundant_else)]
    pub async fn rrc_hub_set_enabled(&self, enabled: bool) -> Result<RrcHubStatus, String> {
        let _op = self.rrc_hub_op_lock.lock().await;
        #[cfg(feature = "rns-stack")]
        if enabled {
            let store_guard = self.rrc_hub_store_lock.lock().await;
            let live = self
                .live_opt()
                .ok_or_else(|| "RRC hub requires live rns-stack sidecar".to_string())?;
            let handle = live.rrc_hub_handle();
            if let Some(snapshot) = handle.take_pending_persist_snapshot()
                && let Err(error) = RrcHubStore::save(&self.storage_dir, &snapshot)
            {
                handle.restore_pending_persist_snapshot(snapshot);
                return Err(error);
            }
            let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
            let was_running = handle.is_running().await;
            if was_running {
                let live_config = handle
                    .status()
                    .await
                    .ok_or_else(|| "RRC hub is not running".to_string())?
                    .config;
                let live_was_enabled = live_config.enabled;
                let previous_live = live_config.clone();
                let mut next_config = live_config;
                next_config.enabled = true;
                if !live_was_enabled {
                    handle.apply_config(next_config.clone()).await?;
                }
                persisted.config = next_config;
                if let Err(error) = RrcHubStore::save(&self.storage_dir, &persisted) {
                    if !live_was_enabled
                        && let Err(rollback_err) = handle.apply_config(previous_live).await
                    {
                        tracing::warn!(%rollback_err, "RRC hub enable rollback apply failed");
                    }
                    return Err(error);
                }
                drop(store_guard);
                return Ok(self.rrc_hub_status().await);
            }
            let mut config = persisted.config.clone();
            config.enabled = true;
            config.validate_and_normalize()?;
            let status = handle
                .start(config.clone(), persisted.rooms.clone())
                .await?;
            persisted.config = config;
            if let Err(error) = RrcHubStore::save(&self.storage_dir, &persisted) {
                let _ = handle.stop().await;
                return Err(error);
            }
            drop(store_guard);
            return Ok(status);
        } else {
            #[cfg(feature = "rns-stack")]
            let stop_result = if let Some(live) = self.live_opt() {
                live.rrc_hub_handle().stop().await
            } else {
                Ok(())
            };
            #[cfg(not(feature = "rns-stack"))]
            let stop_result: Result<(), String> = Ok(());
            let save_result = {
                let _store = self.rrc_hub_store_lock.lock().await;
                match self.flush_pending_rrc_hub_snapshot() {
                    Ok(()) => match RrcHubStore::load_for_update(&self.storage_dir) {
                        Ok(mut persisted) => {
                            persisted.config.enabled = false;
                            RrcHubStore::save(&self.storage_dir, &persisted)
                        }
                        Err(error) => Err(error),
                    },
                    Err(error) => Err(error),
                }
            };
            save_result?;
            stop_result?;
            return Ok(self.rrc_hub_status().await);
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            if enabled {
                return Err("RRC hub requires live rns-stack sidecar".into());
            }
            let store_guard = self.rrc_hub_store_lock.lock().await;
            let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
            persisted.config.enabled = false;
            RrcHubStore::save(&self.storage_dir, &persisted)?;
            drop(store_guard);
            Ok(self.rrc_hub_status().await)
        }
    }

    pub async fn rrc_hub_announce_now(&self) -> Result<RrcHubStatus, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.rrc_hub_handle().announce_now().await?;
            return Ok(self.rrc_hub_status().await);
        }
        Err("RRC hub requires live rns-stack sidecar".into())
    }

    #[allow(clippy::needless_return)]
    pub async fn rrc_hub_regenerate_identity(self: &Arc<Self>) -> Result<RrcHubStatus, String> {
        #[cfg(feature = "rns-stack")]
        {
            let stack = Arc::clone(self);
            let task = tokio::spawn(async move {
                let _op = stack.rrc_hub_op_lock.lock().await;
                let persisted = {
                    let _store = stack.rrc_hub_store_lock.lock().await;
                    stack.flush_pending_rrc_hub_snapshot()?;
                    RrcHubStore::load_for_update(&stack.storage_dir)?
                };
                let live = stack
                    .live_opt()
                    .ok_or_else(|| "RRC hub requires live rns-stack sidecar".to_string())?;
                let handle = live.rrc_hub_handle();
                handle
                    .regenerate_identity(persisted.config, persisted.rooms)
                    .await
            });
            return match task.await {
                Ok(result) => result,
                Err(error) => Err(format!("RRC hub identity rotation task failed: {error}")),
            };
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("RRC hub requires live rns-stack sidecar".into())
        }
    }

    fn rrc_hub_room_rows(rooms: &RrcHubRoomRegistry) -> Vec<RrcHubRoomRow> {
        rooms
            .iter()
            .map(|(name, room)| RrcHubRoomRow::new(name.clone(), room.clone()))
            .collect()
    }

    pub async fn rrc_hub_rooms(&self) -> Result<Vec<RrcHubRoomRow>, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let handle = live.rrc_hub_handle();
            if let Some(rooms) = handle.rooms_snapshot().await {
                return Ok(Self::rrc_hub_room_rows(&rooms));
            }
        }
        let persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
        Ok(Self::rrc_hub_room_rows(&persisted.rooms))
    }

    pub async fn rrc_hub_upsert_room(
        &self,
        name: &str,
        mut room: RrcHubRoomConfig,
        create_only: bool,
    ) -> Result<Vec<RrcHubRoomRow>, String> {
        let _op = self.rrc_hub_op_lock.lock().await;
        let _store = self.rrc_hub_store_lock.lock().await;
        self.flush_pending_rrc_hub_snapshot()?;
        let normalized = rrc_hub_state::normalize_room_name(name)?;
        let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
        if normalized.len() > persisted.config.max_room_name_bytes as usize {
            return Err("room_name_too_long".into());
        }
        room.validate_and_normalize()?;
        if create_only && persisted.rooms.contains_key(&normalized) {
            return Err("room_exists".into());
        }
        if !persisted.rooms.contains_key(&normalized)
            && persisted.rooms.len() >= rrc_hub_state::MAX_RRC_HUB_ROOMS
        {
            return Err("too_many_rooms".into());
        }
        let previous = persisted.clone();
        persisted.rooms.insert(normalized.clone(), room.clone());
        RrcHubStore::save(&self.storage_dir, &persisted)?;
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt()
            && let Err(error) = live
                .rrc_hub_handle()
                .upsert_room(&normalized, room, create_only)
                .await
        {
            if let Err(rollback_err) = RrcHubStore::save(&self.storage_dir, &previous) {
                tracing::warn!(%rollback_err, "RRC hub room rollback persist failed");
            }
            return Err(error);
        }
        Ok(Self::rrc_hub_room_rows(&persisted.rooms))
    }

    pub async fn rrc_hub_delete_room(&self, name: &str) -> Result<Vec<RrcHubRoomRow>, String> {
        let _op = self.rrc_hub_op_lock.lock().await;
        let _store = self.rrc_hub_store_lock.lock().await;
        self.flush_pending_rrc_hub_snapshot()?;
        let normalized = rrc_hub_state::normalize_room_name(name)?;
        let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
        let previous = persisted.clone();
        if persisted.rooms.remove(&normalized).is_none() {
            return Err("room_not_found".into());
        }
        RrcHubStore::save(&self.storage_dir, &persisted)?;
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt()
            && let Err(error) = live.rrc_hub_handle().delete_room(&normalized).await
        {
            if let Err(rollback_err) = RrcHubStore::save(&self.storage_dir, &previous) {
                tracing::warn!(%rollback_err, "RRC hub room rollback persist failed");
            }
            return Err(error);
        }
        Ok(Self::rrc_hub_room_rows(&persisted.rooms))
    }

    pub async fn rrc_hub_people(&self, query: &str) -> Result<Vec<RrcHubPerson>, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rrc_hub_handle().people(query).await;
        }
        let _ = query;
        Err("RRC hub is not running".into())
    }

    pub fn rrc_hub_bans(&self) -> Result<Vec<RrcHubBanRecord>, String> {
        let now_ms = Self::rrc_hub_now_ms();
        let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
        persisted.normalize_moderation(now_ms)?;
        Ok(persisted.moderation.bans)
    }

    pub fn rrc_hub_audit_list(&self) -> Result<Vec<RrcHubAuditEntry>, String> {
        rrc_hub_audit::load_result(&self.storage_dir)
    }

    pub async fn rrc_hub_audit_clear(&self) -> Result<(), String> {
        let _op = self.rrc_hub_op_lock.lock().await;
        let _store = self.rrc_hub_store_lock.lock().await;
        rrc_hub_audit::clear(&self.storage_dir)
    }

    fn validate_rrc_hub_policy_snapshot(
        persisted: &mut RrcHubPersisted,
        now_ms: u64,
    ) -> Result<(), String> {
        persisted.config.validate_and_normalize()?;
        for room_cfg in persisted.rooms.values_mut() {
            room_cfg.validate_and_normalize()?;
        }
        persisted.normalize_moderation(now_ms)
    }

    fn rrc_hub_now_ms() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0)
    }

    pub async fn rrc_hub_moderate(
        &self,
        request: RrcHubModerationRequest,
    ) -> Result<(Vec<RrcHubBanRecord>, Option<String>, Option<String>), String> {
        let _op = self.rrc_hub_op_lock.lock().await;
        let store_guard = self.rrc_hub_store_lock.lock().await;
        self.flush_pending_rrc_hub_snapshot()?;
        let now_ms = Self::rrc_hub_now_ms();
        let identity_hex = rrc_hub_state::normalize_identity_hash(&request.identity_hash)?;
        let identity = <[u8; 16]>::try_from(
            hex::decode(&identity_hex)
                .map_err(|_| "invalid_identity_hash".to_string())?
                .as_slice(),
        )
        .map_err(|_| "invalid_identity_hash".to_string())?;
        let room = match request
            .room
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(raw) => Some(rrc_hub_state::normalize_room_name(raw)?),
            None => None,
        };
        let reason = request
            .reason
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| {
                if value.chars().count() > MAX_RRC_HUB_BAN_REASON_CHARS || value.contains('\0') {
                    Err("ban_reason_invalid".to_string())
                } else {
                    Ok(value.to_string())
                }
            })
            .transpose()?;
        let action = request.action.trim().to_ascii_lowercase();
        let expires_at_ms = match request.duration_seconds {
            None => None,
            Some(0) => return Err("ban_duration_invalid".into()),
            Some(seconds) if seconds > MAX_RRC_HUB_BAN_DURATION_SECONDS => {
                return Err("ban_duration_invalid".into());
            }
            Some(seconds) => Some(
                now_ms
                    .checked_add(seconds.saturating_mul(1000))
                    .ok_or_else(|| "ban_duration_invalid".to_string())?,
            ),
        };
        let live_only = action == "disconnect" || action == "room_kick";
        #[cfg(feature = "rns-stack")]
        let live_handle = self.live_opt().map(|live| live.rrc_hub_handle());
        #[cfg(feature = "rns-stack")]
        let hub_running = match live_handle.as_ref() {
            Some(handle) => handle.is_running().await,
            None => false,
        };
        #[cfg(not(feature = "rns-stack"))]
        let hub_running = false;
        if live_only && !hub_running {
            #[cfg(feature = "rns-stack")]
            return Err("RRC hub is not running".into());
            #[cfg(not(feature = "rns-stack"))]
            return Err("RRC hub requires live rns-stack sidecar".into());
        }
        let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
        persisted.normalize_moderation(now_ms)?;
        let previous = persisted.clone();
        let mut needs_save = true;
        let mut disconnect_after = false;
        let audit_room = room.clone();
        let audit_expires = if matches!(action.as_str(), "hub_ban_add" | "room_ban_add") {
            expires_at_ms
        } else {
            None
        };

        match action.as_str() {
            "hub_op_add" => {
                if persisted.config.banned_identities.contains(&identity_hex) {
                    return Err("identity_is_banned".into());
                }
                persisted
                    .config
                    .trusted_identities
                    .push(identity_hex.clone());
                persisted.config.trusted_identities.sort();
                persisted.config.trusted_identities.dedup();
            }
            "hub_op_remove" => {
                persisted
                    .config
                    .trusted_identities
                    .retain(|item| item != &identity_hex);
            }
            "hub_ban_add" => {
                if persisted.config.trusted_identities.contains(&identity_hex) {
                    return Err("identity_is_server_operator".into());
                }
                if !persisted.config.banned_identities.contains(&identity_hex) {
                    persisted
                        .config
                        .banned_identities
                        .push(identity_hex.clone());
                }
                persisted.config.banned_identities.sort();
                persisted.moderation.bans.retain(|record| {
                    !(record.room.is_none() && record.identity_hash == identity_hex)
                });
                persisted.moderation.bans.push(RrcHubBanRecord {
                    identity_hash: identity_hex.clone(),
                    room: None,
                    reason: reason.clone(),
                    created_at_ms: now_ms,
                    expires_at_ms,
                    created_by: Some("local-admin".into()),
                });
                disconnect_after = true;
            }
            "hub_ban_remove" => {
                persisted
                    .config
                    .banned_identities
                    .retain(|item| item != &identity_hex);
                persisted.moderation.bans.retain(|record| {
                    !(record.room.is_none() && record.identity_hash == identity_hex)
                });
            }
            "room_op_add" | "room_op_remove" | "room_voice_add" | "room_voice_remove"
            | "room_ban_add" | "room_ban_remove" => {
                let room_name = room
                    .clone()
                    .ok_or_else(|| "room_name_required".to_string())?;
                let Some(cfg) = persisted.rooms.get_mut(&room_name) else {
                    return Err("room_not_found".into());
                };
                match action.as_str() {
                    "room_op_add" => {
                        if cfg.bans.contains(&identity_hex) {
                            return Err("identity_is_room_banned".into());
                        }
                        if cfg.founder.as_deref() != Some(identity_hex.as_str()) {
                            cfg.operators.push(identity_hex.clone());
                            cfg.operators.sort();
                            cfg.operators.dedup();
                        }
                    }
                    "room_op_remove" => {
                        if cfg.founder.as_deref() == Some(identity_hex.as_str()) {
                            return Err("cannot_deop_founder".into());
                        }
                        cfg.operators.retain(|item| item != &identity_hex);
                    }
                    "room_voice_add" => {
                        cfg.voiced.push(identity_hex.clone());
                        cfg.voiced.sort();
                        cfg.voiced.dedup();
                    }
                    "room_voice_remove" => {
                        cfg.voiced.retain(|item| item != &identity_hex);
                    }
                    "room_ban_add" => {
                        if cfg.founder.as_deref() == Some(identity_hex.as_str()) {
                            return Err("cannot_ban_founder".into());
                        }
                        if !cfg.bans.contains(&identity_hex) {
                            cfg.bans.push(identity_hex.clone());
                        }
                        cfg.bans.sort();
                        cfg.operators.retain(|item| item != &identity_hex);
                        cfg.voiced.retain(|item| item != &identity_hex);
                        persisted.moderation.bans.retain(|record| {
                            !(record.room.as_deref() == Some(room_name.as_str())
                                && record.identity_hash == identity_hex)
                        });
                        persisted.moderation.bans.push(RrcHubBanRecord {
                            identity_hash: identity_hex.clone(),
                            room: Some(room_name.clone()),
                            reason: reason.clone(),
                            created_at_ms: now_ms,
                            expires_at_ms,
                            created_by: Some("local-admin".into()),
                        });
                    }
                    "room_ban_remove" => {
                        cfg.bans.retain(|item| item != &identity_hex);
                        persisted.moderation.bans.retain(|record| {
                            !(record.room.as_deref() == Some(room_name.as_str())
                                && record.identity_hash == identity_hex)
                        });
                    }
                    _ => {}
                }
            }
            "disconnect" | "room_kick" => {
                needs_save = false;
                if action == "room_kick" && room.is_none() {
                    return Err("room_name_required".into());
                }
            }
            _ => return Err("unknown_moderation_action".into()),
        }

        if needs_save {
            let commit_now_ms = Self::rrc_hub_now_ms();
            Self::validate_rrc_hub_policy_snapshot(&mut persisted, commit_now_ms)?;
            RrcHubStore::save(&self.storage_dir, &persisted)?;
        }

        // Ban notes remain local policy/audit metadata. Live enforcement uses a
        // separate generic message so private notes never reach the target.
        let enforcement_message = match action.as_str() {
            "hub_ban_add" => "banned from hub".to_string(),
            "room_ban_add" => "banned from room".to_string(),
            "disconnect" => reason
                .clone()
                .unwrap_or_else(|| "disconnected by hub owner".to_string()),
            "room_kick" => reason
                .clone()
                .unwrap_or_else(|| "kicked by hub owner".to_string()),
            _ => "removed by hub owner".to_string(),
        };
        let live_reason = enforcement_message.as_str();
        let mut live_error = None;
        // Membership edits and the live policy apply stay under the store lock so a hub-loop
        // save cannot replace the ban. Link sends happen after the lock is dropped.
        let mut deferred_kick_actions: Vec<rrc_hub_protocol::HubAction> = Vec::new();
        let mut disconnect_live = false;
        #[cfg(feature = "rns-stack")]
        if let Some(handle) = live_handle.as_ref()
            && hub_running
        {
            if live_only {
                if action == "disconnect" {
                    disconnect_live = true;
                } else {
                    let room_name = room
                        .as_deref()
                        .ok_or_else(|| "room_name_required".to_string())?;
                    let (count, actions) = handle
                        .collect_kick_actions(identity, room_name, live_reason)
                        .await?;
                    if count == 0 {
                        return Err("target_not_in_room".into());
                    }
                    deferred_kick_actions = actions;
                }
            } else {
                if needs_save && action == "room_ban_add" {
                    let room_name = room
                        .as_deref()
                        .ok_or_else(|| "room_name_required".to_string())?;
                    // An absent member still needs the saved ban applied and audited.
                    // room_kick keeps the zero-count rejection; a ban does not.
                    let (_, actions) = match handle
                        .collect_kick_actions(identity, room_name, live_reason)
                        .await
                    {
                        Ok(value) => value,
                        Err(error) => {
                            if let Err(rollback_err) =
                                RrcHubStore::save(&self.storage_dir, &previous)
                            {
                                tracing::warn!(%rollback_err, "RRC hub moderation rollback persist failed");
                                return Err(format!("moderation_state_uncertain: {error}"));
                            }
                            return Err(error);
                        }
                    };
                    deferred_kick_actions = actions;
                }
                if needs_save {
                    if let Err(error) = handle.apply_persisted_store(&persisted).await {
                        if let Err(rollback_err) = RrcHubStore::save(&self.storage_dir, &previous) {
                            tracing::warn!(%rollback_err, "RRC hub moderation rollback persist failed");
                            return Err(format!("moderation_state_uncertain: {error}"));
                        }
                        let _ = handle.apply_persisted_store(&previous).await;
                        return Err(error);
                    }
                    if disconnect_after {
                        disconnect_live = true;
                    }
                }
            }
        }
        drop(store_guard);
        #[cfg(feature = "rns-stack")]
        if let Some(handle) = live_handle.as_ref()
            && hub_running
        {
            handle.send_hub_actions(deferred_kick_actions).await;
            if disconnect_live {
                match handle.disconnect_identity(identity, live_reason).await {
                    Ok(0) if live_only => return Err("target_not_connected".into()),
                    Ok(_) => {}
                    Err(error) if live_only => return Err(error),
                    Err(error) => {
                        tracing::warn!(%error, "RRC hub ban persisted but live disconnect failed");
                        live_error = Some(format!("live disconnect failed: {error}"));
                    }
                }
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = (deferred_kick_actions, disconnect_live);
        }

        let mut audit_error = None;
        let _store = self.rrc_hub_store_lock.lock().await;
        if let Err(error) = rrc_hub_audit::append(
            &self.storage_dir,
            RrcHubAuditEntry {
                actor: "local-admin".into(),
                action,
                target_hash: Some(identity_hex),
                room: audit_room,
                reason,
                expires_at_ms: audit_expires,
                ..RrcHubAuditEntry::default()
            },
        ) {
            tracing::warn!(%error, "RRC hub moderation audit write failed");
            audit_error = Some(error);
        }
        let mut bans = persisted.moderation.bans;
        bans.sort_by(|a, b| {
            a.room
                .cmp(&b.room)
                .then_with(|| a.identity_hash.cmp(&b.identity_hash))
        });
        Ok((bans, audit_error, live_error))
    }

    pub async fn rnsh_connect(&self, destination_hash: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rnsh_connect(destination_hash).await;
        }
        let _ = destination_hash;
        serde_json::json!({ "ok": false, "error": "rnsh requires live rns-stack sidecar" })
    }

    pub async fn rnsh_input(&self, session_id: &str, data: Vec<u8>) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rnsh_input(session_id, data).await;
        }
        let _ = (session_id, data);
        serde_json::json!({ "ok": false, "error": "rnsh requires live rns-stack sidecar" })
    }

    pub async fn rnsh_resize(
        &self,
        session_id: &str,
        rows: Option<u32>,
        cols: Option<u32>,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rnsh_resize(session_id, rows, cols).await;
        }
        let _ = (session_id, rows, cols);
        serde_json::json!({ "ok": false, "error": "rnsh requires live rns-stack sidecar" })
    }

    pub async fn rnsh_disconnect(&self, session_id: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rnsh_disconnect(session_id).await;
        }
        let _ = session_id;
        serde_json::json!({ "ok": false, "error": "rnsh requires live rns-stack sidecar" })
    }

    pub async fn rnsh_status(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rnsh_status().await;
        }
        serde_json::json!({ "sessions": [] })
    }

    pub async fn rncp_send(
        &self,
        destination_hash: &str,
        path: String,
        capability: ConsumedPathCapability,
    ) -> serde_json::Value {
        let data = match capability.read_file("path", MAX_AUTHORIZED_FILE_BYTES) {
            Ok(data) => data,
            Err(error) => {
                return serde_json::json!({ "ok": false, "error": error });
            }
        };
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live
                .rncp_send(destination_hash, data, path, capability)
                .await;
        }
        let _ = (destination_hash, path, data, capability);
        serde_json::json!({ "ok": false, "error": "rncp requires live rns-stack sidecar" })
    }

    pub async fn rncp_fetch(
        &self,
        destination_hash: &str,
        remote_path: &str,
        save_path: Option<String>,
        capability: Option<ConsumedPathCapability>,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let display_dir = save_path
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| self.storage_dir.join("rncp_fetched"));
            let save_dir = match capability.as_ref() {
                Some(capability) => {
                    let Some(path) = capability.runtime_path("save_path") else {
                        return serde_json::json!({ "ok": false, "error": "picker_capability_denied" });
                    };
                    path
                }
                None => display_dir.clone(),
            };
            return live
                .rncp_fetch(
                    destination_hash,
                    remote_path,
                    save_dir,
                    display_dir,
                    capability,
                )
                .await;
        }
        let _ = (destination_hash, remote_path, save_path, capability);
        serde_json::json!({ "ok": false, "error": "rncp requires live rns-stack sidecar" })
    }

    pub async fn rncp_cancel(&self, transfer_id: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rncp_cancel(transfer_id).await;
        }
        let _ = transfer_id;
        serde_json::json!({ "ok": false, "error": "rncp requires live rns-stack sidecar" })
    }

    pub async fn rncp_accept(&self, transfer_id: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rncp_accept(transfer_id).await;
        }
        let _ = transfer_id;
        serde_json::json!({ "ok": false, "error": "rncp requires live rns-stack sidecar" })
    }

    pub async fn rncp_reject(&self, transfer_id: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rncp_reject(transfer_id).await;
        }
        let _ = transfer_id;
        serde_json::json!({ "ok": false, "error": "rncp requires live rns-stack sidecar" })
    }

    pub async fn rncp_status(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rncp_status().await;
        }
        serde_json::json!({ "transfers": [], "pending_offers": [] })
    }

    /// Force one `rncp.receive` announce while the inbound listener is enabled.
    pub async fn rncp_announce_now(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rncp_announce_now().await;
        }
        serde_json::json!({ "ok": false, "error": "rncp requires live rns-stack sidecar" })
    }

    /// `enabled: false` tears down the listener and sets policy to `off`.
    /// `enabled: true` with a non-empty `allowed` list uses `allow_all_listed`
    /// policy (only those identities can complete a transfer); an empty
    /// `allowed` list uses `ask` policy (any sender's file lands as a
    /// pending offer unless separately allow-listed).
    #[allow(clippy::too_many_arguments)]
    pub async fn rncp_set_listener(
        &self,
        enabled: bool,
        save_dir: Option<String>,
        allow_fetch: bool,
        fetch_jail: Option<String>,
        overwrite: bool,
        allowed: Vec<String>,
        blocked: Vec<String>,
        capability: Option<ConsumedPathCapability>,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            if !enabled {
                live.rncp_stop_listener().await;
                let _ = live
                    .rncp_configure_policy("off", Vec::new(), Vec::new())
                    .await;
                // Keep the last dir/policy fields so a later re-enable (or a
                // legacy state file) does not lose the user's chosen folders.
                {
                    let mut inner = self.inner.write().await;
                    inner.rncp_listener_enabled = false;
                    if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                        tracing::warn!("rncp listener persist failed: {e}");
                    }
                }
                // Stamp explicit `ok: true` success marker (same RemoteOkResponse
                // contract as enable) onto the post-disable listener status.
                return with_rncp_listener_ok(live.rncp_listener_status().await);
            }
            let mode = if allowed.is_empty() {
                "ask"
            } else {
                "allow_all_listed"
            };
            if let Err(e) = live
                .rncp_configure_policy(mode, allowed.clone(), blocked.clone())
                .await
            {
                return serde_json::json!({ "ok": false, "error": e });
            }
            let Some(save_dir_str) = save_dir.clone() else {
                return serde_json::json!({ "ok": false, "error": "save_dir_required" });
            };
            let display_save_dir = PathBuf::from(&save_dir_str);
            let save_dir_path = match capability.as_ref() {
                Some(capability) => {
                    let Some(path) = capability.runtime_path("save_dir") else {
                        return serde_json::json!({ "ok": false, "error": "picker_capability_denied" });
                    };
                    path
                }
                None => display_save_dir.clone(),
            };
            if allow_fetch && fetch_jail.is_none() {
                return serde_json::json!({ "ok": false, "error": "fetch_jail_required" });
            }
            let fetch_jail_path = if allow_fetch {
                match capability.as_ref() {
                    Some(capability) => {
                        let Some(path) = capability.runtime_path("fetch_jail") else {
                            return serde_json::json!({ "ok": false, "error": "picker_capability_denied" });
                        };
                        Some(path)
                    }
                    None => fetch_jail.clone().map(PathBuf::from),
                }
            } else {
                None
            };
            // Drain and clean the currently active staging directory before
            // changing the persisted path. Otherwise a crash after switching
            // A -> B could leave application-owned staged bytes orphaned in A.
            live.rncp_stop_listener().await;
            // Persist the display preference before opening the listener. If
            // the process exits after staging starts but before the enabled
            // state is committed, startup can reconcile application-owned
            // crash remnants while still requiring fresh picker authority.
            {
                let mut inner = self.inner.write().await;
                inner.rncp_listener_save_dir = Some(save_dir_str.clone());
                if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                    return serde_json::json!({
                        "ok": false,
                        "error": format!("persist rncp save directory before start: {e}"),
                    });
                }
            }
            let result = live
                .rncp_start_listener(
                    save_dir_path,
                    display_save_dir,
                    allow_fetch,
                    fetch_jail_path,
                    overwrite,
                    capability,
                )
                .await;
            // Persist only after a successful start so a restart does not
            // resurrect a config that never worked.
            if result.get("ok").and_then(serde_json::Value::as_bool) == Some(true) {
                let mut inner = self.inner.write().await;
                inner.rncp_listener_enabled = true;
                inner.rncp_listener_save_dir = save_dir;
                inner.rncp_listener_allow_fetch = allow_fetch;
                inner.rncp_listener_fetch_jail = fetch_jail;
                inner.rncp_listener_overwrite = overwrite;
                inner.rncp_listener_allowed = allowed;
                inner.rncp_listener_blocked = blocked;
                if let Err(e) = inner.save(&self.config_dir, &self.storage_dir) {
                    tracing::warn!("rncp listener persist failed: {e}");
                }
            }
            return result;
        }
        let _ = (
            enabled,
            save_dir,
            allow_fetch,
            fetch_jail,
            overwrite,
            allowed,
            blocked,
            capability,
        );
        serde_json::json!({ "ok": false, "error": "rncp requires live rns-stack sidecar" })
    }

    pub async fn rncp_listener_status(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.rncp_listener_status().await;
        }
        serde_json::json!({
            "enabled": false,
            "destination_hash": null,
            "inbound_mode": "off",
            "allowed": [],
            "blocked": [],
        })
    }

    pub fn path_capability(&self, destination_hash: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.path_capability(destination_hash);
        }
        let clean = destination_hash.trim().to_lowercase();
        let cap = path_speed::path_capability_from_atoms(&clean, &[], None);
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

    pub async fn remote_identity(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return serde_json::json!({
                "identity_hash": live.identity_hash_hex(),
                "rncp_receive_hash": live.rncp_receive_destination_hash().await,
            });
        }
        serde_json::json!({ "identity_hash": null, "rncp_receive_hash": null })
    }

    #[cfg(feature = "rns-stack")]
    async fn nomad_identity_hash_for(&self, hash: &str) -> Option<String> {
        let key = hash.to_lowercase();
        self.inner
            .read()
            .await
            .nomad_nodes
            .iter()
            .find(|n| n.destination_hash.to_lowercase() == key)
            .and_then(|n| n.identity_hash.clone())
    }

    pub async fn nomad_page(
        &self,
        hash: &str,
        path: &str,
        data_b64: Option<&str>,
        force_path_refresh: bool,
        request_id: Option<&str>,
        identify: bool,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let interfaces = self.inner.read().await.interfaces.clone();
            let identity_hash = self.nomad_identity_hash_for(hash).await;
            return live
                .fetch_nomad_page(
                    hash,
                    identity_hash.as_deref(),
                    path,
                    data_b64,
                    &interfaces,
                    force_path_refresh,
                    request_id,
                    identify,
                )
                .await;
        }
        let _ = (
            hash,
            path,
            data_b64,
            force_path_refresh,
            request_id,
            identify,
        );
        serde_json::json!({
            "ok": false,
            "error": "nomad page fetch requires live rns-stack sidecar"
        })
    }

    pub async fn nomad_file(
        &self,
        hash: &str,
        path: &str,
        force_path_refresh: bool,
        identify: bool,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let interfaces = self.inner.read().await.interfaces.clone();
            let identity_hash = self.nomad_identity_hash_for(hash).await;
            return live
                .fetch_nomad_file(
                    hash,
                    identity_hash.as_deref(),
                    path,
                    &interfaces,
                    force_path_refresh,
                    identify,
                )
                .await;
        }
        let _ = (hash, path, force_path_refresh, identify);
        serde_json::json!({
            "ok": false,
            "error": "nomad file fetch requires live rns-stack sidecar"
        })
    }

    pub async fn nomad_media(
        &self,
        hash: &str,
        path: &str,
        force_path_refresh: bool,
        identify: bool,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let interfaces = self.inner.read().await.interfaces.clone();
            let identity_hash = self.nomad_identity_hash_for(hash).await;
            return live
                .fetch_nomad_media(
                    hash,
                    identity_hash.as_deref(),
                    path,
                    &interfaces,
                    force_path_refresh,
                    identify,
                )
                .await;
        }
        let _ = (hash, path, force_path_refresh, identify);
        serde_json::json!({
            "ok": false,
            "error": "nomad media fetch requires live rns-stack sidecar"
        })
    }

    pub async fn lxmf_send(&self, req: LxmfSendRequest) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let res = live.send_lxmf(&req).await?;
            // Preserve structured `{ ok: false, error }` from live (e.g. no_propagation_node,
            // attachment_* / image_* validation) instead of wrapping as a success.
            if res.get("ok") == Some(&serde_json::Value::Bool(false)) {
                return Ok(res);
            }
            let payload = res.get("message").cloned().unwrap_or(res.clone());
            if payload.get("text").is_some() {
                self.emit_event("lxmf_message", payload.clone());
            }
            return Ok(serde_json::json!({
                "ok": true,
                "message": payload,
                "sent_via": res.get("sent_via"),
            }));
        }
        // Fail closed while listen-first HTTP is up but live attach has not finished.
        // Local persistence fallback would report ok without a wire send.
        #[cfg(feature = "rns-stack")]
        {
            let _ = req;
            Err("lxmf send requires live rns-stack sidecar".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let mut inner = self.inner.write().await;
            let res = inner.send_lxmf_local(&req)?;
            inner.save(&self.config_dir, &self.storage_dir)?;
            let payload = res.clone();
            drop(inner);
            self.emit_event("lxmf_message", payload);
            Ok(res)
        }
    }

    /// Cancel a queued / in-flight outbound LXMF message (attachment send **Cancel**).
    pub async fn lxmf_cancel_outbound(
        &self,
        message_hash: &str,
    ) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.cancel_outbound_message(message_hash).await;
        }
        let _ = message_hash;
        Ok(serde_json::json!({ "ok": false, "error": "identity_not_configured" }))
    }

    /// Router outbound progress (0.0..=1.0) for a pending message; `null` when not pending.
    pub async fn lxmf_outbound_progress(
        &self,
        message_hash: &str,
    ) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.outbound_message_progress(message_hash).await;
        }
        let _ = message_hash;
        Ok(serde_json::json!({ "ok": false, "error": "identity_not_configured" }))
    }

    pub async fn lxmf_paper_create(
        &self,
        req: LxmfSendRequest,
    ) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let res = live.create_lxmf_paper(&req).await?;
            if res.get("ok") == Some(&serde_json::Value::Bool(true))
                && let Some(payload) = res.get("message").cloned()
            {
                self.emit_event("lxmf_message", payload);
            }
            return Ok(res);
        }
        Ok(serde_json::json!({
            "ok": false,
            "error": "identity_not_configured",
        }))
    }

    pub async fn lxmf_paper_ingest(&self, uri: String) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            // ingest_lxm_uri fires the delivery callback (WS lxmf_message); return HTTP body only.
            return live.ingest_lxmf_paper(&uri).await;
        }
        Ok(serde_json::json!({
            "ok": false,
            "error": "identity_not_configured",
        }))
    }

    fn maybe_emit_identity_restart(&self) {
        #[cfg(feature = "rns-stack")]
        if self.live_opt().is_some() {
            self.emit_event("stack_restart_requested", serde_json::json!({ "ok": true }));
        }
    }

    pub async fn lxmf_reaction(
        &self,
        req: LxmfReactionRequest,
    ) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            let res = live.send_reaction(&req).await?;
            self.emit_event("lxmf_message", res.clone());
            return Ok(res);
        }
        #[cfg(feature = "rns-stack")]
        {
            let _ = req;
            Err("lxmf reaction requires live rns-stack sidecar".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let mut inner = self.inner.write().await;
            let res = inner.send_reaction(&req)?;
            inner.save(&self.config_dir, &self.storage_dir)?;
            drop(inner);
            self.emit_event("lxmf_message", res.clone());
            Ok(res)
        }
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // async matches StackHandle admin API awaited by HTTP handlers
    pub async fn rnode_presets(&self) -> serde_json::Value {
        rf_profiles::presets_wire_json()
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // async matches StackHandle admin API awaited by HTTP handlers
    pub async fn serial_ports(&self) -> serde_json::Value {
        serde_json::json!({ "ports": enumerate_serial_ports() })
    }

    pub async fn ble_availability(&self) -> serde_json::Value {
        // Prefer gatt manager probe when available; fall back to rns-ble probe.
        let gatt = self.gatt().availability().await;
        if gatt.get("available").and_then(serde_json::Value::as_bool) == Some(true) {
            return gatt;
        }
        ble::ble_availability().await
    }

    pub async fn ble_scan(
        &self,
        timeout_secs: u64,
        mode: &str,
    ) -> Result<serde_json::Value, String> {
        if matches!(mode, "meshtastic" | "meshcore") {
            return match self.gatt().scan(mode, timeout_secs).await {
                Ok(devices) => {
                    let devices: Vec<serde_json::Value> = devices
                        .into_iter()
                        .map(|d| {
                            serde_json::json!({
                                "address": d.address,
                                "name": d.name,
                                "rssi": d.rssi,
                                "kind": mode,
                                "service_uuids": d.service_uuids,
                            })
                        })
                        .collect();
                    Ok(serde_json::json!({ "devices": devices }))
                }
                Err(e) => Err(e.to_string()),
            };
        }
        ble::ble_scan(timeout_secs, mode).await
    }

    pub async fn lxmf_delete_message(&self, message_hash: &str) -> Result<bool, String> {
        let mut inner = self.inner.write().await;
        let removed = inner.delete_message_by_hash(message_hash)?;
        inner.save(&self.config_dir, &self.storage_dir)?;
        Ok(removed)
    }

    pub async fn request_stack_restart_with_options(
        self: &Arc<Self>,
        suppress_announces: bool,
    ) -> Result<(), String> {
        if suppress_announces {
            self.soft_restart_with_suppressed_announces(true).await
        } else {
            self.soft_restart().await
        }
    }

    /// Graceful RNS shutdown (BLE RNode detach) before the process is SIGTERM'd.
    pub async fn prepare_stop(&self) -> Result<(), String> {
        self.detach_live().await
    }

    /// Save cached discoveries without waiting for transport teardown during app quit.
    pub async fn flush_discovery_state(&self) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        discovery_persistence::flush(&self.inner, &self.config_dir, &self.storage_dir).await?;
        Ok(())
    }

    pub async fn factory_reset(&self) -> Result<(), String> {
        {
            let _op = self.identity_op_lock.lock().await;
            let mut inner = self.inner.write().await;
            inner.factory_reset_state()?;
            inner.save(&self.config_dir, &self.storage_dir)?;
        }
        self.emit_stats().await;
        Ok(())
    }

    pub async fn diagnostics_snapshot(&self) -> serde_json::Value {
        // One budget for both optional transport queries: the proxy gives this
        // endpoint 10s, so leave headroom for serialization and the handler.
        const DIAGNOSTICS_BUDGET: std::time::Duration = std::time::Duration::from_secs(8);
        let started = tokio::time::Instant::now();
        let live_interfaces = if let Ok(rows) =
            tokio::time::timeout(DIAGNOSTICS_BUDGET, self.list_interfaces()).await
        {
            rows
        } else {
            tracing::warn!("diagnostics interface query timed out; using fallback rows");
            self.inner.read().await.interfaces.clone()
        };
        let interfaces: Vec<serde_json::Value> = live_interfaces
            .iter()
            .map(|i| {
                serde_json::json!({
                    "id": i.id,
                    "name": i.name,
                    "type": i.iface_type,
                    "enabled": i.enabled,
                    "status": i.status,
                    "host": i.host,
                    "port": i.port,
                    "preset": i.preset,
                    "serial_port": i.serial_port,
                    "frequency": i.frequency,
                })
            })
            .collect();
        let (rns_ready, lxmf_ready, contact_count, peer_count, message_count) = {
            let inner = self.inner.read().await;
            (
                inner.rns_ready,
                inner.lxmf_ready,
                inner.contacts.len(),
                inner.peers.len(),
                inner.messages.len(),
            )
        };
        let announce_ws = announce_ws_coalesce::announce_ws_pressure_snapshot();
        #[cfg(feature = "rns-stack")]
        let tables = match self.live_opt() {
            Some(live) => {
                let remaining = DIAGNOSTICS_BUDGET.saturating_sub(started.elapsed());
                live.transport_table_sizes(remaining).await
            }
            None => None,
        };
        #[cfg(not(feature = "rns-stack"))]
        let tables: Option<serde_json::Value> = None;
        #[cfg(feature = "rns-stack")]
        let stamps = match self.live_opt() {
            Some(live) => {
                let remaining = DIAGNOSTICS_BUDGET.saturating_sub(started.elapsed());
                live.stamp_diagnostics(remaining).await
            }
            None => serde_json::json!({ "recent": stamp_activity::snapshot(), "counters": null }),
        };
        #[cfg(not(feature = "rns-stack"))]
        let stamps = serde_json::json!({ "recent": [], "counters": null });
        serde_json::json!({
            "rns_ready": rns_ready,
            "lxmf_ready": lxmf_ready,
            "interface_count": live_interfaces.len(),
            "contact_count": contact_count,
            "peer_count": peer_count,
            "message_count": message_count,
            "interfaces": interfaces,
            "tables": tables,
            "stamps": stamps,
            "announce_ws": {
                "last_window_ingress": announce_ws.last_window_ingress,
                "last_window_unique": announce_ws.last_window_unique,
                "last_window_overflow": announce_ws.last_window_overflow,
                "last_storm_at_ms": announce_ws.last_storm_at_ms,
                "last_flush_at_ms": announce_ws.last_flush_at_ms,
            },
        })
    }

    pub async fn config_audit(&self) -> Result<Vec<config_audit::ConfigAuditIssue>, String> {
        let settings = config::get_stack_settings(&self.config_dir)?;
        let live = self.list_interfaces().await;
        let (_, shared_instance_conflict) = self.instance_status();
        let startup_failures: Vec<(String, String)> = {
            #[cfg(feature = "rns-stack")]
            {
                self.live_opt()
                    .map(|live| live.startup_interface_failures().to_vec())
                    .unwrap_or_default()
            }
            #[cfg(not(feature = "rns-stack"))]
            {
                Vec::new()
            }
        };
        let inner = self.inner.read().await;
        let stack_running = inner.rns_ready;
        config_audit::audit_config(
            &self.config_dir,
            &live,
            &settings,
            stack_running,
            shared_instance_conflict.as_deref(),
            &startup_failures,
        )
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // async matches StackHandle config API awaited by HTTP handlers
    pub async fn config_repair(
        &self,
        request: config_audit::ConfigRepairRequest,
    ) -> Result<(Vec<String>, bool), String> {
        config_audit::repair_config(&self.config_dir, &request)
    }

    pub async fn voice_status(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_status().await;
        }
        serde_json::json!({
            "available": cfg!(feature = "rns-stack"),
            "enabled": false,
            "running": false,
            "microphone_muted": false,
            "codec": "opus",
            "reason": if cfg!(feature = "rns-stack") {
                "stack not running"
            } else {
                "rns-stack feature required"
            },
            "active_call": null,
        })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn voice_announce_now(&self) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            live.voice_announce_now().await
        } else {
            Err("live RNS bridge unavailable; start stack with identity configured".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("voice announce requires an rns-stack sidecar build".into())
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn voice_telephony_announce_wire_bytes(&self) -> Result<Vec<u8>, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_telephony_announce_wire_bytes();
        }
        #[cfg(feature = "rns-stack")]
        {
            Err("live RNS bridge unavailable; start stack with identity configured".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("voice announce wire requires an rns-stack sidecar build".into())
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn ingest_inbound_wire_packet(&self, raw: &[u8]) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.ingest_inbound_wire_packet(raw).await;
        }
        let _ = raw;
        #[cfg(feature = "rns-stack")]
        {
            Err("live RNS bridge unavailable; start stack with identity configured".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("inbound wire ingest requires an rns-stack sidecar build".into())
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn voice_peer_discoverable(
        &self,
        remote_identity_hex: &str,
        timeout: std::time::Duration,
    ) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live
                .voice_peer_discoverable(remote_identity_hex, timeout)
                .await;
        }
        let _ = (remote_identity_hex, timeout);
        #[cfg(feature = "rns-stack")]
        {
            Err("live RNS bridge unavailable; start stack with identity configured".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            Err("voice peer discover requires an rns-stack sidecar build".into())
        }
    }

    pub async fn voice_call(&self, identity_hash: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_call(identity_hash).await;
        }
        let _ = identity_hash;
        serde_json::json!({ "ok": false, "error": "voice requires live rns-stack sidecar" })
    }

    pub async fn voice_answer(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_answer().await;
        }
        serde_json::json!({ "ok": false, "error": "voice requires live rns-stack sidecar" })
    }

    pub async fn voice_reject(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_reject().await;
        }
        serde_json::json!({ "ok": false, "error": "voice requires live rns-stack sidecar" })
    }

    pub async fn voice_hangup(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_hangup().await;
        }
        serde_json::json!({ "ok": false, "error": "voice requires live rns-stack sidecar" })
    }

    pub async fn voice_mute(&self, muted: bool) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_mute(muted).await;
        }
        let _ = muted;
        serde_json::json!({ "ok": false, "error": "voice requires live rns-stack sidecar" })
    }

    pub async fn voice_audio(
        &self,
        profile: Option<u32>,
        channels: u8,
        samples_b64: &str,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.voice_audio(profile, channels, samples_b64).await;
        }
        let _ = (profile, channels, samples_b64);
        serde_json::json!({ "ok": false, "error": "voice requires live rns-stack sidecar" })
    }

    pub fn voice_memo_start(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        {
            match self.voice_memo.start() {
                Ok(v) => v,
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        serde_json::json!({ "ok": false, "error": "voice_memo requires rns-stack sidecar" })
    }

    pub fn voice_memo_audio(
        &self,
        session_id: &str,
        channels: u8,
        samples_b64: &str,
    ) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        {
            match self
                .voice_memo
                .push_audio(session_id, channels, samples_b64)
            {
                Ok(v) => v,
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = (session_id, channels, samples_b64);
            serde_json::json!({ "ok": false, "error": "voice_memo requires rns-stack sidecar" })
        }
    }

    pub fn voice_memo_stop(&self, session_id: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        {
            match self.voice_memo.stop(session_id) {
                Ok(v) => v,
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = session_id;
            serde_json::json!({ "ok": false, "error": "voice_memo requires rns-stack sidecar" })
        }
    }

    pub fn voice_memo_cancel(&self, session_id: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        {
            match self.voice_memo.cancel(session_id) {
                Ok(v) => v,
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = session_id;
            serde_json::json!({ "ok": false, "error": "voice_memo requires rns-stack sidecar" })
        }
    }

    pub async fn games_status(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.games_status().await;
        }
        serde_json::json!({
            "available": cfg!(feature = "rns-stack"),
            "enabled": false,
            "reason": "LRGP games require a live rns-stack sidecar"
        })
    }

    pub async fn games_apps(&self) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.games_apps().await;
        }
        serde_json::json!({ "apps": [] })
    }

    pub async fn games_sessions(&self, peer: Option<&str>) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.games_sessions(peer).await;
        }
        let _ = peer;
        serde_json::json!({ "sessions": [] })
    }

    pub async fn games_session_detail(&self, session_id: &str) -> serde_json::Value {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.games_session_detail(session_id).await;
        }
        let _ = session_id;
        serde_json::json!({ "session": null })
    }

    pub async fn games_send_action(
        &self,
        dest_hash: &str,
        app_id: &str,
        command: &str,
        session_id: Option<&str>,
        payload: Option<&serde_json::Value>,
    ) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live
                .send_game_action(dest_hash, app_id, command, session_id, payload)
                .await;
        }
        let _ = (dest_hash, app_id, command, session_id, payload);
        Err("LRGP games require a live rns-stack sidecar".to_string())
    }

    pub async fn games_resend_action(&self, session_id: &str) -> Result<serde_json::Value, String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.resend_last_game_action(session_id).await;
        }
        let _ = session_id;
        Err("LRGP games require a live rns-stack sidecar".to_string())
    }

    pub async fn games_mark_read(&self, session_id: &str) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.games_mark_read(session_id).await;
        }
        let _ = session_id;
        Err("LRGP games require a live rns-stack sidecar".to_string())
    }

    pub async fn games_delete_session(&self, session_id: &str) -> Result<(), String> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return live.games_delete_session(session_id).await;
        }
        let _ = session_id;
        Err("LRGP games require a live rns-stack sidecar".to_string())
    }

    pub async fn list_identities(&self) -> serde_json::Value {
        let identity = self.inner.read().await.identity.clone();
        let identities = identity_slots::list_slot_rows(&self.config_dir, &identity);
        serde_json::json!({ "identities": identities })
    }

    pub async fn create_identity_slot(
        &self,
        display_name: Option<String>,
    ) -> Result<serde_json::Value, String> {
        identity_apply::identity_requires_rns_stack()?;
        let display_name = match display_name {
            Some(name) => Some(sanitize_nomad_display_name(&name)?),
            None => None,
        };
        #[cfg(feature = "rns-stack")]
        {
            let _op = self.identity_op_lock.lock().await;
            let previous_active = identity_slots::read_active_id(&self.config_dir);
            let working_path = identity_slots::working_identity_path(&self.config_dir);
            let previous_working = fs::read(&working_path).ok();
            {
                let inner = self.inner.read().await;
                identity_slots::stash_working_into_active_slot(&self.config_dir, &inner.identity)?;
            }
            let new_id =
                identity_slots::create_empty_slot(&self.config_dir, display_name.as_deref())?;

            let applied = async {
                // Generate and apply into the staged slot first; commit active_identity last.
                let (rns_identity, mnemonic) = identity_apply::generate_identity_with_mnemonic()?;
                let mut inner = self.inner.write().await;
                let identity = identity_apply::apply_unified_identity_to_slot(
                    &mut inner,
                    &self.config_dir,
                    &self.storage_dir,
                    &rns_identity,
                    display_name.clone(),
                    Some(mnemonic),
                    Some(new_id.as_str()),
                )?;
                drop(inner);
                identity_slots::set_active_slot_pointer(&self.config_dir, &new_id)?;
                Ok::<_, String>(identity)
            }
            .await;

            match applied {
                Ok(identity) => {
                    self.maybe_emit_identity_restart();
                    Ok(serde_json::json!({
                        "ok": true,
                        "id": new_id,
                        "identity": identity,
                    }))
                }
                Err(e) => {
                    // Failure point: generate/apply after empty slot create.
                    // Fallback: restore prior active pointer + working key; drop staged slot.
                    if let Err(rb) =
                        identity_slots::write_active_id(&self.config_dir, &previous_active)
                    {
                        tracing::error!(
                            "create_identity_slot rollback active pointer failed: {rb} (original: {e})"
                        );
                    }
                    match &previous_working {
                        Some(bytes) => {
                            if let Err(rb) = fs::write(&working_path, bytes) {
                                tracing::error!(
                                    "create_identity_slot rollback working identity failed: {rb} (original: {e})"
                                );
                            }
                        }
                        None => {
                            let _ = fs::remove_file(&working_path);
                        }
                    }
                    if let Err(rb) =
                        identity_slots::remove_slot_dir_force(&self.config_dir, &new_id)
                    {
                        tracing::error!(
                            "create_identity_slot rollback remove slot failed: {rb} (original: {e})"
                        );
                    }
                    {
                        let mut inner = self.inner.write().await;
                        if let Err(rb) = identity_apply::reconcile_persisted_identity_from_file(
                            &mut inner,
                            &self.config_dir,
                            &self.storage_dir,
                        ) {
                            tracing::error!(
                                "create_identity_slot rollback reconcile failed: {rb} (original: {e})"
                            );
                        }
                    }
                    Err(e)
                }
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = display_name;
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    pub async fn switch_identity(&self, identity_id: &str) -> Result<(), String> {
        identity_apply::identity_requires_rns_stack()?;
        #[cfg(feature = "rns-stack")]
        {
            let _op = self.identity_op_lock.lock().await;
            let previous_active = identity_slots::read_active_id(&self.config_dir);
            if previous_active == identity_id {
                return Ok(());
            }
            let working_path = identity_slots::working_identity_path(&self.config_dir);
            let previous_working = fs::read(&working_path).ok();
            let previous_identity = {
                let inner = self.inner.read().await;
                identity_slots::stash_working_into_active_slot(&self.config_dir, &inner.identity)?;
                inner.identity.clone()
            };
            let target_meta = identity_slots::read_slot_meta(&self.config_dir, identity_id);
            // Install target key first; commit active pointer only after reconcile succeeds.
            identity_slots::install_slot_to_working(&self.config_dir, identity_id)?;
            let reconciled: Result<(), String> = {
                let mut inner = self.inner.write().await;
                identity_apply::reconcile_persisted_identity_from_file(
                    &mut inner,
                    &self.config_dir,
                    &self.storage_dir,
                )
                .and_then(|_| {
                    // Always load the target slot's own metadata and clear any in-memory
                    // BIP-39 mnemonic from the previously active slot so secrets cannot
                    // leak across slots (e.g. into .rsi backups).
                    inner.identity.display_name =
                        target_meta.as_ref().and_then(|m| m.display_name.clone());
                    inner.identity.mnemonic = None;
                    inner.save(&self.config_dir, &self.storage_dir)
                })
            };
            let commit_result = reconciled
                .and_then(|()| identity_slots::write_active_id(&self.config_dir, identity_id));
            match commit_result {
                Ok(()) => {
                    self.maybe_emit_identity_restart();
                    Ok(())
                }
                Err(e) => {
                    // Hold both identity_op_lock (outer `_op`) and `self.inner.write()`
                    // across working-key restoration and in-memory metadata restoration
                    // so no concurrent identity mutation or reconcile can interleave.
                    {
                        let mut inner = self.inner.write().await;
                        if let Some(bytes) = previous_working
                            && let Err(rb) = fs::write(&working_path, bytes)
                        {
                            tracing::error!(
                                "switch_identity rollback working identity failed: {rb} (original: {e})"
                            );
                        }
                        inner.identity = previous_identity;
                        inner.sync_local_propagation_hash();
                        if let Err(rb) = inner.save(&self.config_dir, &self.storage_dir) {
                            tracing::error!(
                                "switch_identity rollback state save failed: {rb} (original: {e})"
                            );
                        }
                    }
                    // Pointer was never advanced; leave previous_active as-is.
                    let _ = previous_active;
                    Err(e)
                }
            }
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            let _ = identity_id;
            Err("identity operations require an rns-stack sidecar build".into())
        }
    }

    #[allow(clippy::unused_async, clippy::unused_async_trait_impl)] // async matches StackHandle identity API awaited by HTTP handlers
    pub async fn delete_identity_slot(&self, identity_id: &str) -> Result<(), String> {
        let _op = self.identity_op_lock.lock().await;
        identity_slots::delete_slot(&self.config_dir, identity_id)
    }

    pub async fn rns_ready(&self) -> bool {
        #[cfg(feature = "rns-stack")]
        {
            // Persisted flags can be true from a prior session before live attach finishes.
            // HTTP may already be up — only report ready once the live bridge is attached.
            if self.live_opt().is_none() {
                return false;
            }
        }
        self.inner.read().await.rns_ready
    }

    pub async fn lxmf_ready(&self) -> bool {
        #[cfg(feature = "rns-stack")]
        {
            if self.live_opt().is_none() {
                return false;
            }
        }
        self.inner.read().await.lxmf_ready
    }

    /// Attach settings for other Reticulum apps; `None` until the live bridge is attached.
    pub fn shared_instance_client_settings(&self) -> Option<serde_json::Value> {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return Some(live.shared_instance_client_settings());
        }
        None
    }

    /// Live instance mode (`shared` / `standalone`) and any shared endpoint owned by
    /// another Reticulum app. `(None, None)` until the live bridge is attached.
    pub fn instance_status(&self) -> (Option<&'static str>, Option<String>) {
        #[cfg(feature = "rns-stack")]
        if let Some(live) = self.live_opt() {
            return (
                Some(live.instance_mode()),
                live.shared_instance_conflict().map(str::to_string),
            );
        }
        (None, None)
    }

    #[allow(clippy::unused_self, clippy::unnecessary_wraps)] // version probes mirror StackHandle info API
    pub fn rns_version(&self) -> Option<String> {
        #[cfg(feature = "rns-stack")]
        {
            Some("rsReticulum".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            None
        }
    }

    #[allow(clippy::unused_self, clippy::unnecessary_wraps)] // version probes mirror StackHandle info API
    pub fn lxmf_version(&self) -> Option<String> {
        #[cfg(feature = "rns-stack")]
        {
            Some("rsLXMF".into())
        }
        #[cfg(not(feature = "rns-stack"))]
        {
            None
        }
    }
}

#[cfg(feature = "rns-stack")]
fn serving_entry_json(entry: &nomad_core::NomadPageEntry) -> serde_json::Value {
    serde_json::json!({
        "path": entry.path,
        "size": entry.size,
        "modified_ms": entry.modified_ms,
    })
}

/// Strip control characters / collapse whitespace in a USB descriptor string so it can
/// be rendered safely in the picker (device descriptors are untrusted input).
fn sanitize_serial_port_label(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(64).collect())
}

/// One `/api/v1/serial/ports` row: `{ path, label? }`. Callers supply the display label.
fn serial_port_option(path: &str, label: Option<&str>) -> serde_json::Value {
    let path = path.trim();
    match label.and_then(sanitize_serial_port_label) {
        Some(label) => serde_json::json!({ "path": path, "label": label }),
        None => serde_json::json!({ "path": path }),
    }
}

/// Natural sort key so `COM2` comes before `COM10`; non-COM paths sort lexically after.
fn serial_port_path_key(path: &str) -> (u8, u32, String) {
    let upper = path.to_ascii_uppercase();
    if let Some(rest) = upper.strip_prefix("COM")
        && let Ok(number) = rest.parse::<u32>()
    {
        return (0, number, String::new());
    }
    (1, 0, upper)
}

fn enumerate_serial_ports() -> Vec<serde_json::Value> {
    let mut ports: Vec<serde_json::Value> = Vec::new();

    #[cfg(target_os = "macos")]
    {
        if let Ok(entries) = std::fs::read_dir("/dev") {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with("cu.") {
                    let path = format!("/dev/{name}");
                    ports.push(serial_port_option(&path, Some(&name)));
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(entries) = std::fs::read_dir("/dev") {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with("ttyUSB") || name.starts_with("ttyACM") {
                    let path = format!("/dev/{name}");
                    ports.push(serial_port_option(&path, Some(&name)));
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        // `serialport` reads the registry / USB CDC entries; Windows RNode ports are COM<n>.
        match serialport::available_ports() {
            Ok(entries) => {
                for entry in entries {
                    let friendly = match entry.port_type {
                        serialport::SerialPortType::UsbPort(info) => {
                            info.product.or(info.manufacturer)
                        }
                        _ => None,
                    };
                    let label = friendly
                        .map(|name| format!("{} — {name}", entry.port_name.trim()))
                        .and_then(|label| sanitize_serial_port_label(&label));
                    ports.push(serial_port_option(&entry.port_name, label.as_deref()));
                }
            }
            Err(error) => {
                tracing::warn!(%error, "serial port enumeration failed on Windows");
            }
        }
    }

    ports.sort_by_key(|port| {
        serial_port_path_key(
            port.get("path")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
        )
    });
    ports
}

/// Hard ceiling on peer rows returned / persisted after a live path-table sync.
/// Matches the renderer `MAX_MESH_ENTITY_CAP` (100_000).
const MAX_PEER_CACHE: usize = 100_000;
/// Cap on peers retained after leaving the live path table (e.g. Clear Contacts demotions).
const MAX_ORPHAN_PEERS: usize = 5_000;
/// Drop orphaned peers with `last_seen` older than this (Unix seconds). Missing
/// `last_seen` ranks as oldest and is only kept while under the orphan cap.
const ORPHAN_PEER_MAX_AGE_SECS: u64 = 30 * 86_400;

fn peer_last_seen_or_zero(peer: &PeerRow) -> u64 {
    peer.last_seen.unwrap_or(0)
}

/// Outcome of clearing peer routes for one interface.
#[derive(Debug, Default, PartialEq, Eq)]
struct ClearedPeerRoutes {
    /// Distinct next hops removed, for `DropAllVia` on the live transport.
    dropped_vias: Vec<String>,
    /// Peers whose route fields changed. A peer can have `hops` / `path_hash` without a
    /// `via_hash` (direct neighbour), so this is not implied by `dropped_vias`.
    changed_peers: usize,
}

impl ClearedPeerRoutes {
    fn is_empty(&self) -> bool {
        self.dropped_vias.is_empty() && self.changed_peers == 0
    }
}

/// Clear route fields for peers whose active path was learned on `iface_name`.
///
/// Identity fields (`display_name`, `public_key`, `last_seen`, `interface`) are kept:
/// the peer is still known, only its route is gone. Without this, disabling a TCP
/// interface leaves peers advertising a `via_hash` that is reachable on no live
/// interface, and the chat route badge renders it as real.
fn clear_peer_routes_for_interface(peers: &mut [PeerRow], iface_name: &str) -> ClearedPeerRoutes {
    let mut out = ClearedPeerRoutes::default();
    for peer in peers.iter_mut() {
        let learned_here = peer
            .interface
            .as_deref()
            .is_some_and(|name| name.eq_ignore_ascii_case(iface_name));
        if !learned_here {
            continue;
        }
        let had_route = peer.via_hash.is_some() || peer.path_hash.is_some() || peer.hops.is_some();
        if let Some(via) = peer.via_hash.take()
            && !out
                .dropped_vias
                .iter()
                .any(|v| v.eq_ignore_ascii_case(&via))
        {
            out.dropped_vias.push(via);
        }
        peer.path_hash = None;
        peer.hops = None;
        if had_route {
            out.changed_peers += 1;
        }
    }
    out
}

/// True when a peer that left the live path table still claims a route.
///
/// Orphans keep their route fields verbatim, so a peer that dropped out of the table
/// (interface down, path expired) would otherwise keep advertising a dead next hop.
fn orphan_peer_has_route(peer: &PeerRow) -> bool {
    peer.via_hash.is_some() || peer.path_hash.is_some() || peer.hops.is_some()
}

/// Strip route fields from an orphaned peer, keeping identity fields.
fn strip_orphan_peer_route(peer: &mut PeerRow) {
    peer.via_hash = None;
    peer.path_hash = None;
    peer.hops = None;
}

fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Applies a live path-table fetch to the peer cache.
///
/// Empty fetch clears the cache (intentional wipe). Non-empty fetch updates path-table
/// rows while keeping a bounded set of previously cached destinations that are not in
/// the current path table (e.g. contacts demoted to peers during Clear Contacts).
fn sync_live_peer_cache(cache: &mut Vec<PeerRow>, fetched: Vec<PeerRow>) -> Vec<PeerRow> {
    if fetched.is_empty() {
        *cache = Vec::new();
        return Vec::new();
    }
    let prev_names: std::collections::HashMap<String, String> = cache
        .iter()
        .filter_map(|p| {
            let name = p.display_name.as_ref()?.clone();
            Some((p.destination_hash.to_lowercase(), name))
        })
        .collect();
    let fetched_hashes: std::collections::HashSet<String> = fetched
        .iter()
        .map(|p| p.destination_hash.to_lowercase())
        .collect();
    let now = now_unix_secs();
    let orphan_cutoff = now.saturating_sub(ORPHAN_PEER_MAX_AGE_SECS);
    let mut preserved: Vec<PeerRow> = cache
        .iter()
        .filter(|p| !fetched_hashes.contains(&p.destination_hash.to_lowercase()))
        .filter(|p| match p.last_seen {
            Some(ts) => ts >= orphan_cutoff,
            // Keep unnamed-less/nameless orphans briefly under the cap only.
            None => true,
        })
        .cloned()
        .map(|mut peer| {
            // Left the live path table: identity stays, the route it claimed does not.
            if orphan_peer_has_route(&peer) {
                strip_orphan_peer_route(&mut peer);
            }
            peer
        })
        .collect();
    preserved.sort_by_key(|b| std::cmp::Reverse(peer_last_seen_or_zero(b)));
    if preserved.len() > MAX_ORPHAN_PEERS {
        tracing::debug!(
            retained = MAX_ORPHAN_PEERS,
            dropped = preserved.len() - MAX_ORPHAN_PEERS,
            "capping orphaned peer rows after path-table sync"
        );
        preserved.truncate(MAX_ORPHAN_PEERS);
    }
    let mut live_rows: Vec<PeerRow> = fetched
        .into_iter()
        .map(|mut peer| {
            if peer.display_name.is_none()
                && let Some(name) = prev_names.get(&peer.destination_hash.to_lowercase())
            {
                peer.display_name = Some(name.clone());
            }
            peer
        })
        .collect();
    if live_rows.len() > MAX_PEER_CACHE {
        live_rows.sort_by_key(|b| std::cmp::Reverse(peer_last_seen_or_zero(b)));
        live_rows.truncate(MAX_PEER_CACHE);
    }
    let orphan_budget = MAX_PEER_CACHE.saturating_sub(live_rows.len());
    if preserved.len() > orphan_budget {
        preserved.truncate(orphan_budget);
    }
    let mut merged = live_rows;
    merged.extend(preserved);
    *cache = merged.clone();
    merged
}

/// Canonicalize a peer destination hash for path-medium routes (32 lowercase hex).
fn canonical_peer_hash(hash: &str) -> Result<String, String> {
    topology::canonicalize_destination_hash(hash)
        .ok_or_else(|| "destination_hash must be 32 hex characters".to_string())
}

/// Path-slot response fields for one destination.
struct PeerPathSlotsView {
    /// Persisted global preference.
    preference: PathMediumPreferenceSetting,
    /// Persisted pin for this destination.
    pin: Option<PathMediumSetting>,
    /// Preference the live transport actually applies here (pin resolved); `None` when offline.
    effective_preference: Option<PathMediumPreferenceSetting>,
    paths: Vec<serde_json::Value>,
    live: bool,
}

fn peer_path_slots_json(destination_hash: &str, view: &PeerPathSlotsView) -> serde_json::Value {
    serde_json::json!({
        "ok": true,
        "destination_hash": destination_hash,
        "preference": view.preference.as_str(),
        "pin": view.pin.map(PathMediumSetting::as_str),
        "effective_preference": view.effective_preference.map(PathMediumPreferenceSetting::as_str),
        "live": view.live,
        "paths": view.paths,
    })
}

/// Apply a live path-table fetch: update cache only when non-empty; otherwise keep last known peers.
fn merge_live_peer_fetch(
    cache: &mut Vec<PeerRow>,
    fetched: Result<Vec<PeerRow>, String>,
) -> Vec<PeerRow> {
    match fetched {
        Ok(peers) if !peers.is_empty() => sync_live_peer_cache(cache, peers),
        Ok(_) => {
            tracing::debug!("live fetch_peers returned empty path table, using cache");
            cache.clone()
        }
        Err(e) => {
            tracing::debug!("live fetch_peers failed: {e}");
            cache.clone()
        }
    }
}

/// Stamp `ok: true` onto an rncp listener status object so disable returns the
/// same explicit RNCP success marker as enable (`RemoteOkResponse`).
fn with_rncp_listener_ok(mut status: serde_json::Value) -> serde_json::Value {
    if let Some(map) = status.as_object_mut() {
        map.insert("ok".into(), serde_json::Value::Bool(true));
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::broadcast;

    #[test]
    fn policy_snapshot_validation_rejects_growth_over_limit_but_accepts_duplicates() {
        let mut persisted = RrcHubPersisted::default();
        for index in 0..=super::rrc_hub_state::MAX_RRC_HUB_HASH_LIST {
            persisted
                .config
                .trusted_identities
                .push(format!("{index:032x}"));
        }
        assert_eq!(
            StackHandle::validate_rrc_hub_policy_snapshot(&mut persisted, 1_000).unwrap_err(),
            "too_many_entries: trusted"
        );
        persisted.config.trusted_identities.pop();
        persisted.config.trusted_identities.push("0".repeat(32));
        StackHandle::validate_rrc_hub_policy_snapshot(&mut persisted, 1_000).unwrap();
        assert_eq!(
            persisted.config.trusted_identities.len(),
            super::rrc_hub_state::MAX_RRC_HUB_HASH_LIST
        );
    }

    #[test]
    fn serial_port_options_natural_sort_and_sanitize_labels() {
        let mut ports = [
            serial_port_option("COM10", Some("USB bridge")),
            serial_port_option("COM2", None),
            serial_port_option("/dev/ttyUSB0", Some("ttyUSB0")),
        ];
        ports.sort_by_key(|port| {
            serial_port_path_key(
                port.get("path")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or(""),
            )
        });
        let paths: Vec<&str> = ports
            .iter()
            .map(|port| {
                port.get("path")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("")
            })
            .collect();
        assert_eq!(paths, vec!["COM2", "COM10", "/dev/ttyUSB0"]);
        assert_eq!(
            serial_port_option("COM5", Some("CP2102\n USB  bridge"))["label"],
            "CP2102 USB bridge"
        );
        assert!(
            serial_port_option("COM5", Some("   "))
                .get("label")
                .is_none()
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_serial_enumeration_reports_com_paths_only() {
        for port in enumerate_serial_ports() {
            let path = port
                .get("path")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            assert!(
                path.to_ascii_uppercase().starts_with("COM"),
                "unexpected Windows serial path {path}"
            );
        }
    }

    fn temp_stack_dirs() -> (PathBuf, PathBuf) {
        let config = tempfile::Builder::new()
            .prefix("mesh_reticulum_cfg_")
            .tempdir()
            .expect("config temp dir")
            .keep();
        let storage = tempfile::Builder::new()
            .prefix("mesh_reticulum_store_")
            .tempdir()
            .expect("storage temp dir")
            .keep();
        (config, storage)
    }

    #[cfg(feature = "rns-stack")]
    #[tokio::test]
    async fn quit_flush_persists_discovery_without_detaching_the_stack() {
        let dir = tempfile::tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let storage_dir = dir.path().join("storage");
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        {
            let mut state = handle.inner.write().await;
            state.rns_ready = true;
            state.lxmf_ready = true;
            state.upsert_rrc_hub(
                "00112233445566778899aabbccddeeff",
                None,
                Some("pending".into()),
                Some(1),
                "discovered",
            );
        }
        handle.flush_discovery_state().await.unwrap();
        let saved = PersistedState::load(&config_dir, &storage_dir);
        assert!(saved.rns_ready && saved.lxmf_ready);
        assert_eq!(saved.rrc_hubs[0].display_name.as_deref(), Some("pending"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn propagation_changes_stay_committed_after_directory_sync_failure() {
        use std::sync::atomic::Ordering;

        let dir = tempfile::tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let storage_dir = dir.path().join("storage");
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        let node_id = {
            let mut state = handle.inner.write().await;
            let node = state
                .add_propagation_node("00112233445566778899aabbccddeeff", Some("original".into()))
                .unwrap();
            state.preferred_propagation_id = Some(node.id.clone());
            state.save(&config_dir, &storage_dir).unwrap();
            state
                .fail_next_directory_sync
                .store(true, Ordering::Relaxed);
            node.id
        };

        handle
            .rename_propagation_node(&node_id, "committed")
            .await
            .unwrap();
        let saved = PersistedState::load(&config_dir, &storage_dir);
        assert_eq!(
            saved
                .propagation
                .iter()
                .find(|p| p.id == node_id)
                .unwrap()
                .name,
            "committed"
        );
        {
            let state = handle.inner.read().await;
            assert_eq!(
                state
                    .propagation
                    .iter()
                    .find(|p| p.id == node_id)
                    .unwrap()
                    .name,
                "committed"
            );
            assert!(state.directory_sync_pending());
        }

        // A later pre-rename failure must still roll back that mutation without
        // forgetting the previous committed save's pending directory sync.
        let path = storage_dir.join("mesh_client_stack.json");
        let backup = storage_dir.join("committed.json");
        fs::rename(&path, &backup).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(
            handle
                .rename_propagation_node(&node_id, "uncommitted")
                .await
                .is_err()
        );
        {
            let state = handle.inner.read().await;
            assert_eq!(
                state
                    .propagation
                    .iter()
                    .find(|p| p.id == node_id)
                    .unwrap()
                    .name,
                "committed"
            );
            assert!(state.directory_sync_pending());
        }
        fs::remove_dir(&path).unwrap();
        fs::rename(&backup, &path).unwrap();

        handle
            .inner
            .read()
            .await
            .fail_next_directory_sync
            .store(true, Ordering::Relaxed);
        handle.remove_propagation_node(&node_id).await.unwrap();
        let saved = PersistedState::load(&config_dir, &storage_dir);
        assert!(saved.propagation.iter().all(|p| p.id != node_id));
        assert!(saved.preferred_propagation_id.is_none());
        let state = handle.inner.read().await;
        assert!(state.propagation.iter().all(|p| p.id != node_id));
        assert!(state.preferred_propagation_id.is_none());
        assert!(state.directory_sync_pending());
        state.save(&config_dir, &storage_dir).unwrap();
        assert!(!state.directory_sync_pending());
    }

    #[cfg(feature = "rns-stack")]
    #[tokio::test]
    async fn prepare_stop_flushes_pending_discovery_and_retries_failed_detach_save() {
        let dir = tempfile::tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let storage_dir = dir.path().join("storage");
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        handle.inner.write().await.upsert_nomad_node(
            "00112233445566778899aabbccddeeff",
            None,
            Some("pending".into()),
            Some(1),
        );
        let path = storage_dir.join("mesh_client_stack.json");
        fs::create_dir(&path).unwrap();
        assert!(handle.prepare_stop().await.is_err());
        assert!(handle.inner.read().await.discovery_dirty());
        fs::remove_dir(&path).unwrap();
        handle.prepare_stop().await.unwrap();
        assert!(!handle.inner.read().await.discovery_dirty());
        let saved = PersistedState::load(&config_dir, &storage_dir);
        assert_eq!(
            saved.nomad_nodes[0].display_name.as_deref(),
            Some("pending")
        );
        assert!(!saved.rns_ready);
        assert!(!saved.lxmf_ready);
    }

    #[test]
    fn local_propagation_status_reports_loading_only_while_enabled_and_unloaded() {
        assert_eq!(local_propagation_status(true, false, true), "active");
        // Serving wins even if a later load is still pending.
        assert_eq!(local_propagation_status(true, true, true), "active");
        assert_eq!(local_propagation_status(false, true, true), "loading");
        // Disabled by the user — not loading, just off.
        assert_eq!(local_propagation_status(false, true, false), "idle");
        assert_eq!(local_propagation_status(false, false, true), "idle");
    }

    #[test]
    fn with_rncp_listener_ok_stamps_ok_true_on_status() {
        let status = serde_json::json!({
            "enabled": false,
            "inbound_mode": "off",
            "allowed": [],
            "blocked": [],
        });
        let out = with_rncp_listener_ok(status);
        assert_eq!(
            out.get("ok").and_then(serde_json::Value::as_bool),
            Some(true)
        );
        assert_eq!(
            out.get("enabled").and_then(serde_json::Value::as_bool),
            Some(false)
        );
        assert_eq!(
            out.get("inbound_mode").and_then(|v| v.as_str()),
            Some("off")
        );
    }

    #[test]
    fn merge_live_peer_fetch_preserves_cache_on_empty_or_error() {
        let mut cache = vec![PeerRow {
            destination_hash: "abc".into(),
            display_name: None,
            hops: Some(1),
            last_seen: None,
            interface: None,
            path_hash: None,
            via_hash: None,
            public_key: None,
        }];
        let empty = merge_live_peer_fetch(&mut cache, Ok(vec![]));
        assert_eq!(empty.len(), 1);
        assert_eq!(cache.len(), 1);

        let err = merge_live_peer_fetch(&mut cache, Err("path table query unavailable".into()));
        assert_eq!(err.len(), 1);
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn merge_live_peer_fetch_replaces_cache_when_non_empty() {
        let mut cache = Vec::new();
        let row = PeerRow {
            destination_hash: "deadbeef".into(),
            display_name: Some("peer".into()),
            hops: Some(2),
            last_seen: Some(1),
            interface: Some("tcp".into()),
            path_hash: None,
            via_hash: None,
            public_key: None,
        };
        let fetched = merge_live_peer_fetch(&mut cache, Ok(vec![row.clone()]));
        assert_eq!(fetched.len(), 1);
        assert_eq!(cache.len(), 1);
        assert_eq!(cache[0].destination_hash, row.destination_hash);
    }

    #[test]
    fn sync_live_peer_cache_replaces_including_empty() {
        let mut cache = vec![PeerRow {
            destination_hash: "abc".into(),
            display_name: None,
            hops: Some(1),
            last_seen: None,
            interface: None,
            path_hash: None,
            via_hash: None,
            public_key: None,
        }];
        let fetched = sync_live_peer_cache(&mut cache, vec![]);
        assert!(fetched.is_empty());
        assert!(cache.is_empty());
    }

    #[test]
    fn sync_live_peer_cache_preserves_names_via_hashmap() {
        let mut cache = vec![PeerRow {
            destination_hash: "AaBbCcDd".into(),
            display_name: Some("Alice".into()),
            hops: Some(1),
            last_seen: None,
            interface: None,
            path_hash: None,
            via_hash: None,
            public_key: None,
        }];
        let fetched = sync_live_peer_cache(
            &mut cache,
            vec![PeerRow {
                destination_hash: "aabbccdd".into(),
                display_name: None,
                hops: Some(2),
                last_seen: Some(9),
                interface: Some("tcp".into()),
                path_hash: None,
                via_hash: None,
                public_key: None,
            }],
        );
        assert_eq!(fetched.len(), 1);
        assert_eq!(fetched[0].display_name.as_deref(), Some("Alice"));
        assert_eq!(fetched[0].hops, Some(2));
    }

    #[test]
    fn sync_live_peer_cache_updates_non_empty() {
        let mut cache = Vec::new();
        let row = PeerRow {
            destination_hash: "deadbeef".into(),
            display_name: Some("peer".into()),
            hops: Some(2),
            last_seen: Some(1),
            interface: Some("tcp".into()),
            path_hash: None,
            via_hash: None,
            public_key: None,
        };
        let fetched = sync_live_peer_cache(&mut cache, vec![row.clone()]);
        assert_eq!(fetched.len(), 1);
        assert_eq!(cache.len(), 1);
        assert_eq!(cache[0].destination_hash, row.destination_hash);
    }

    #[test]
    fn upsert_nomad_node_updates_existing_display_name() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let mut state = PersistedState::load(&config_dir, &storage_dir);
        state.upsert_nomad_node("abc123", None, Some("Forum".into()), Some(2));
        state.upsert_nomad_node("ABC123", None, Some("Updated Forum".into()), Some(3));
        assert_eq!(state.nomad_nodes.len(), 1);
        assert_eq!(
            state.nomad_nodes[0].display_name.as_deref(),
            Some("Updated Forum")
        );
        assert_eq!(state.nomad_nodes[0].hops, Some(3));
        assert_eq!(state.nomad_nodes[0].status.as_deref(), Some("online"));
        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn nomad_identify_failed_save_leaves_memory_unchanged() {
        const NODE: &str = "00112233445566778899aabbccddeeff";
        const UNSEEN: &str = "ffeeddccbbaa99887766554433221100";
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        handle.set_nomad_identify(NODE, true).await.expect("save");
        std::fs::remove_dir_all(&storage_dir).expect("remove storage dir");

        let identify_of = |nodes: &[NomadNodeRow], hash: &str| {
            nodes
                .iter()
                .find(|n| n.destination_hash.eq_ignore_ascii_case(hash))
                .map(|n| n.identify)
        };
        assert!(handle.set_nomad_identify(NODE, false).await.is_err());
        assert_eq!(
            identify_of(&handle.list_nomad_nodes().await, NODE),
            Some(true)
        );
        assert!(handle.set_nomad_identify(UNSEEN, true).await.is_err());
        assert_eq!(identify_of(&handle.list_nomad_nodes().await, UNSEEN), None);
        assert!(handle.clear_nomad_identify_all().await.is_err());
        assert_eq!(
            identify_of(&handle.list_nomad_nodes().await, NODE),
            Some(true)
        );

        let _ = std::fs::remove_dir_all(config_dir);
    }

    #[tokio::test]
    async fn list_peers_stub_empty_after_clear_announces() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        handle.clear_announces().await.expect("clear announces");
        assert!(handle.list_peers().await.is_empty());
        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn start_propagation_sync_by_hash_rejects_invalid_and_leaves_list_unchanged() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        let before = handle.list_propagation().await;
        let preferred_before = before
            .get("preferred_id")
            .cloned()
            .unwrap_or(serde_json::Value::Null);
        let err = handle
            .start_propagation_sync_by_hash("dead")
            .await
            .expect_err("short hash");
        assert!(err.contains("32 hex"), "unexpected error: {err}");
        let after = handle.list_propagation().await;
        assert_eq!(
            after
                .get("preferred_id")
                .cloned()
                .unwrap_or(serde_json::Value::Null),
            preferred_before
        );
        assert_eq!(
            after
                .get("propagation")
                .and_then(|n| n.as_array())
                .map(Vec::len),
            before
                .get("propagation")
                .and_then(|n| n.as_array())
                .map(Vec::len)
        );
        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn bootstrap_clears_persisted_rns_and_lxmf_ready_until_attach_live() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let mut stale = PersistedState::load(&config_dir, &storage_dir);
        stale.rns_ready = true;
        stale.lxmf_ready = true;
        stale
            .save(&config_dir, &storage_dir)
            .expect("save stale ready flags");
        let reloaded = PersistedState::load(&config_dir, &storage_dir);
        assert!(reloaded.rns_ready);
        assert!(reloaded.lxmf_ready);

        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;

        // diagnostics_snapshot reads inner flags (not the live-gate on rns_ready()).
        let snap = handle.diagnostics_snapshot().await;
        assert_eq!(snap["rns_ready"], false);
        assert_eq!(snap["lxmf_ready"], false);
        assert!(!handle.rns_ready().await);
        assert!(!handle.lxmf_ready().await);

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[test]
    fn sync_live_peer_cache_keeps_demoted_peers_not_in_path_table() {
        let now = now_unix_secs();
        let mut cache = vec![PeerRow {
            destination_hash: "aabb01".into(),
            display_name: Some("Demoted".into()),
            hops: None,
            last_seen: Some(now),
            interface: None,
            path_hash: None,
            via_hash: None,
            public_key: None,
        }];
        let live = PeerRow {
            destination_hash: "ccdd02".into(),
            display_name: None,
            hops: Some(1),
            last_seen: Some(now),
            interface: Some("tcp".into()),
            path_hash: None,
            via_hash: None,
            public_key: None,
        };
        let merged = sync_live_peer_cache(&mut cache, vec![live]);
        assert_eq!(merged.len(), 2);
        assert!(merged.iter().any(|p| p.destination_hash == "aabb01"));
        assert!(merged.iter().any(|p| p.destination_hash == "ccdd02"));
    }

    #[test]
    fn sync_live_peer_cache_drops_stale_orphans_and_caps_count() {
        let now = now_unix_secs();
        let mut cache: Vec<PeerRow> = (0..MAX_ORPHAN_PEERS + 50)
            .map(|i| PeerRow {
                destination_hash: format!("{i:032x}"),
                display_name: Some(format!("orphan-{i}")),
                hops: None,
                last_seen: Some(now.saturating_sub(i as u64)),
                interface: None,
                path_hash: None,
                via_hash: None,
                public_key: None,
            })
            .collect();
        // One orphan older than TTL must be dropped even if under the count cap.
        cache.push(PeerRow {
            destination_hash: "ff".repeat(16),
            display_name: Some("ancient".into()),
            hops: None,
            last_seen: Some(now.saturating_sub(ORPHAN_PEER_MAX_AGE_SECS + 10)),
            interface: None,
            path_hash: None,
            via_hash: None,
            public_key: None,
        });
        let live = PeerRow {
            destination_hash: "aa".repeat(16),
            display_name: None,
            hops: Some(1),
            last_seen: Some(now),
            interface: Some("tcp".into()),
            path_hash: None,
            via_hash: None,
            public_key: None,
        };
        let merged = sync_live_peer_cache(&mut cache, vec![live]);
        assert!(merged.iter().any(|p| p.destination_hash == "aa".repeat(16)));
        assert!(!merged.iter().any(|p| p.destination_hash == "ff".repeat(16)));
        assert!(merged.len() <= 1 + MAX_ORPHAN_PEERS);
    }

    fn routed_peer(hash: &str, iface: &str, via: &str, hops: u8) -> PeerRow {
        PeerRow {
            destination_hash: hash.into(),
            display_name: Some("Desktop".into()),
            hops: Some(hops),
            last_seen: Some(now_unix_secs()),
            interface: Some(iface.into()),
            path_hash: Some(via.into()),
            via_hash: Some(via.into()),
            public_key: None,
        }
    }

    #[test]
    fn clear_peer_routes_for_interface_drops_route_and_keeps_identity() {
        let via = "f2e5117828492caf16be98d17adfba53";
        let mut peers = vec![
            routed_peer(
                "d010ea4417f71ff4fd15a6182747aaec",
                "RNS_Transport_US-East",
                via,
                2,
            ),
            routed_peer("951c8d0cc5ca40c92c48baf54d1dfc63", "ttyUSB0", "b9bd85e6", 3),
        ];

        let dropped = clear_peer_routes_for_interface(&mut peers, "rns_transport_us-east");

        assert_eq!(
            dropped.dropped_vias,
            vec![via.to_string()],
            "next hop must be reported for DropAllVia"
        );
        assert_eq!(dropped.changed_peers, 1);
        assert_eq!(peers[0].via_hash, None);
        assert_eq!(peers[0].path_hash, None);
        assert_eq!(peers[0].hops, None);
        // Identity survives: the peer is still known, only its route is gone.
        assert_eq!(peers[0].display_name.as_deref(), Some("Desktop"));
        assert!(peers[0].last_seen.is_some());
        // Peers learned on another interface are untouched.
        assert_eq!(peers[1].via_hash.as_deref(), Some("b9bd85e6"));
        assert_eq!(peers[1].hops, Some(3));
    }

    #[test]
    fn clear_peer_routes_for_interface_dedupes_shared_next_hops() {
        let via = "f2e5117828492caf16be98d17adfba53";
        let mut peers = vec![
            routed_peer("aa".repeat(16).as_str(), "Hub", via, 4),
            routed_peer("bb".repeat(16).as_str(), "Hub", via, 5),
            routed_peer("cc".repeat(16).as_str(), "Hub", "0011", 2),
        ];

        let dropped = clear_peer_routes_for_interface(&mut peers, "Hub");

        assert_eq!(
            dropped.dropped_vias,
            vec![via.to_string(), "0011".to_string()]
        );
        assert_eq!(dropped.changed_peers, 3);
        assert!(
            peers
                .iter()
                .all(|p| p.via_hash.is_none() && p.hops.is_none())
        );
    }

    #[test]
    fn clear_peer_routes_for_interface_reports_direct_neighbour_with_no_next_hop() {
        // A direct neighbour has hops but no via, so `dropped_vias` alone would make the
        // purge look like a no-op and leave the stale hop count persisted and unbroadcast.
        let mut peers = vec![routed_peer(
            "aa".repeat(16).as_str(),
            "RNodeLoRa",
            "ff00",
            1,
        )];
        peers[0].via_hash = None;
        peers[0].path_hash = None;

        let dropped = clear_peer_routes_for_interface(&mut peers, "RNodeLoRa");

        assert!(
            dropped.dropped_vias.is_empty(),
            "{:?}",
            dropped.dropped_vias
        );
        assert_eq!(dropped.changed_peers, 1);
        assert!(!dropped.is_empty());
        assert_eq!(peers[0].hops, None);
    }

    #[test]
    fn clear_peer_routes_for_interface_is_empty_when_nothing_matched() {
        let mut peers = vec![routed_peer("aa".repeat(16).as_str(), "Hub", "ff00", 1)];

        let dropped = clear_peer_routes_for_interface(&mut peers, "OtherIface");

        assert!(dropped.is_empty());
        assert_eq!(peers[0].hops, Some(1));
    }

    #[test]
    fn sync_live_peer_cache_strips_routes_from_orphaned_peers() {
        let via = "f2e5117828492caf16be98d17adfba53";
        // Desktop learned over TCP, now absent from the live (RF-only) path table.
        let mut cache = vec![routed_peer(
            "d010ea4417f71ff4fd15a6182747aaec",
            "RNS_Transport_US-East",
            via,
            2,
        )];
        let live = routed_peer("951c8d0cc5ca40c92c48baf54d1dfc63", "ttyUSB0", "b9bd85e6", 3);

        let merged = sync_live_peer_cache(&mut cache, vec![live]);

        let orphan = merged
            .iter()
            .find(|p| p.destination_hash == "d010ea4417f71ff4fd15a6182747aaec")
            .expect("orphan retained");
        assert_eq!(
            orphan.via_hash, None,
            "orphan must not keep a dead next hop"
        );
        assert_eq!(orphan.path_hash, None);
        assert_eq!(orphan.hops, None);
        assert_eq!(orphan.display_name.as_deref(), Some("Desktop"));
    }

    #[test]
    fn canonical_peer_hash_requires_32_hex() {
        assert_eq!(
            canonical_peer_hash("AABBCCDDEEFF00112233445566778899").expect("canonical"),
            "aabbccddeeff00112233445566778899"
        );
        assert!(canonical_peer_hash("abcd").is_err());
        assert!(canonical_peer_hash("aabbccddeeff0011223344556677889g").is_err());
    }

    #[test]
    fn peer_path_slots_json_reports_stored_preference_and_pin() {
        let hash = "aabbccddeeff00112233445566778899";
        let value = peer_path_slots_json(
            hash,
            &PeerPathSlotsView {
                preference: PathMediumPreferenceSetting::Rf,
                pin: Some(PathMediumSetting::Network),
                effective_preference: Some(PathMediumPreferenceSetting::Network),
                paths: vec![serde_json::json!({ "active": true, "medium": "network" })],
                live: true,
            },
        );
        assert_eq!(value["ok"], true);
        assert_eq!(value["destination_hash"], hash);
        assert_eq!(value["preference"], "rf");
        assert_eq!(value["pin"], "network");
        assert_eq!(value["effective_preference"], "network");
        assert_eq!(value["live"], true);
        assert_eq!(value["paths"].as_array().map(Vec::len), Some(1));
    }

    #[test]
    fn peer_path_slots_json_offline_omits_slots_and_effective_preference() {
        let hash = "deadbeefcafebabe0123456789abcdef";
        let value = peer_path_slots_json(
            hash,
            &PeerPathSlotsView {
                preference: PathMediumPreferenceSetting::Lowest,
                pin: None,
                effective_preference: None,
                paths: Vec::new(),
                live: false,
            },
        );
        assert_eq!(value["preference"], "lowest");
        assert!(value["pin"].is_null());
        assert!(value["effective_preference"].is_null());
        assert_eq!(value["live"], false);
        assert!(
            value["paths"].as_array().expect("array").is_empty(),
            "{:?}",
            value["paths"].as_array().expect("array")
        );
    }

    #[tokio::test]
    async fn path_medium_preference_defaults_to_lowest_and_survives_restart() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let hash = "aabbccddeeff00112233445566778899";
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        assert_eq!(
            handle.path_medium_preference().await,
            PathMediumPreferenceSetting::Lowest
        );
        assert_eq!(handle.peer_medium_pins_json().await, serde_json::json!({}));

        handle
            .set_path_medium_preference(PathMediumPreferenceSetting::Rf)
            .await
            .expect("set preference");
        let canonical = handle
            .set_peer_medium_pin(&hash.to_ascii_uppercase(), Some(PathMediumSetting::Network))
            .await
            .expect("set pin");
        assert_eq!(canonical, hash);

        let (tx2, _) = broadcast::channel(8);
        let reloaded = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx2,
        ))
        .await;
        assert_eq!(
            reloaded.path_medium_preference().await,
            PathMediumPreferenceSetting::Rf
        );
        assert_eq!(
            reloaded.peer_medium_pins_json().await,
            serde_json::json!({ hash: "network" })
        );

        // Offline path slots still report the stored preference and pin.
        let slots = reloaded.peer_path_slots(hash).await.expect("slots");
        assert_eq!(slots["preference"], "rf");
        assert_eq!(slots["pin"], "network");
        assert_eq!(slots["live"], false);

        reloaded
            .set_peer_medium_pin(hash, None)
            .await
            .expect("clear pin");
        assert_eq!(
            reloaded.peer_medium_pins_json().await,
            serde_json::json!({})
        );
        assert!(reloaded.peer_path_slots("nothex").await.is_err());

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn path_medium_preference_emits_event_only_after_success() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        // Subscribe after bootstrap so stats_update / startup noise is not in the queue.
        let mut rx = handle.subscribe_events();

        handle
            .force_next_path_medium_apply_error("path_medium_preference_apply_failed")
            .await;
        let _ = handle
            .set_path_medium_preference(PathMediumPreferenceSetting::Rf)
            .await
            .expect_err("apply must fail");
        assert!(
            rx.try_recv().is_err(),
            "failed preference apply must not emit path_medium_preference"
        );

        handle
            .set_path_medium_preference(PathMediumPreferenceSetting::Network)
            .await
            .expect("set preference");
        let raw = rx.try_recv().expect("success must emit");
        let msg: serde_json::Value = serde_json::from_str(&raw).expect("json");
        assert_eq!(msg["type"], "path_medium_preference");
        assert_eq!(msg["payload"]["preference"], "network");

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn path_medium_apply_failure_rolls_back_persisted_preference_and_pin() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let hash = "aabbccddeeff00112233445566778899";
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        assert_eq!(
            handle.path_medium_preference().await,
            PathMediumPreferenceSetting::Lowest
        );

        handle
            .force_next_path_medium_apply_error("path_medium_preference_apply_failed")
            .await;
        let err = handle
            .set_path_medium_preference(PathMediumPreferenceSetting::Rf)
            .await
            .expect_err("apply must fail");
        assert_eq!(err, "path_medium_preference_apply_failed");
        assert_eq!(
            handle.path_medium_preference().await,
            PathMediumPreferenceSetting::Lowest
        );

        // Persist a known-good pin first, then fail the next apply so rollback restores it.
        handle
            .set_peer_medium_pin(hash, Some(PathMediumSetting::Rf))
            .await
            .expect("set pin while offline/apply-ok");
        assert_eq!(
            handle.peer_medium_pins_json().await,
            serde_json::json!({ hash: "rf" })
        );
        handle
            .force_next_path_medium_apply_error("peer_medium_pin_apply_failed")
            .await;
        let pin_err = handle
            .set_peer_medium_pin(hash, Some(PathMediumSetting::Network))
            .await
            .expect_err("pin apply must fail");
        assert_eq!(pin_err, "peer_medium_pin_apply_failed");
        assert_eq!(
            handle.peer_medium_pins_json().await,
            serde_json::json!({ hash: "rf" })
        );

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn set_propagation_mode_rolls_back_when_save_fails() {
        let dir = tempfile::tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let storage_dir = dir.path().join("storage");
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        handle.set_propagation_mode("auto").await.expect("set auto");
        assert_eq!(handle.list_propagation().await["propagation_mode"], "auto");

        // A read-only file can still be atomically replaced on Unix. A directory
        // at the target path reliably fails replacement on every platform.
        let state_path = storage_dir.join("mesh_client_stack.json");
        let previous_path = storage_dir.join("previous-state.json");
        fs::rename(&state_path, &previous_path).unwrap();
        fs::create_dir(&state_path).unwrap();

        let err = handle
            .set_propagation_mode("manual")
            .await
            .expect_err("save must fail");
        assert!(!err.is_empty(), "{err:?}");
        assert_eq!(
            handle.list_propagation().await["propagation_mode"],
            "auto",
            "in-memory mode must roll back when save fails"
        );

        let previous: serde_json::Value =
            serde_json::from_slice(&fs::read(previous_path).unwrap()).unwrap();
        assert_eq!(previous["propagation_mode"], "auto");
    }

    #[tokio::test]
    async fn clear_contacts_empties_persisted_lxmf_contacts() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        {
            let mut inner = handle.inner.write().await;
            inner.upsert_contact("aabbccddeeff00112233445566778899", Some("Announced".into()));
            inner
                .save(&config_dir, &storage_dir)
                .expect("persist contact");
        }
        assert_eq!(handle.list_contacts().await.len(), 1);
        let cleared = handle.clear_contacts().await.expect("clear contacts");
        assert_eq!(cleared, 1);
        assert!(handle.list_contacts().await.is_empty());
        let peers = handle.list_peers().await;
        assert_eq!(peers.len(), 1);
        assert_eq!(
            peers[0].destination_hash,
            "aabbccddeeff00112233445566778899"
        );
        assert_eq!(peers[0].display_name.as_deref(), Some("Announced"));
        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[cfg(feature = "rns-stack")]
    #[tokio::test]
    async fn identity_public_key_hex_matches_status_after_replace_before_live_restart() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _) = broadcast::channel(8);
        let handle = Box::pin(StackHandle::bootstrap(
            config_dir.clone(),
            storage_dir.clone(),
            tx,
        ))
        .await;
        let first = handle
            .identity_generate(None, false)
            .await
            .expect("generate first identity");
        let first_key = handle
            .identity_public_key_hex()
            .await
            .expect("first public key");
        assert_eq!(first_key.len(), 128);

        let second = handle
            .identity_generate(None, true)
            .await
            .expect("replace identity");
        assert_ne!(first.identity_hash, second.identity_hash);
        // Soft restart replaces the live bridge in-process; identity replace still
        // emits stack_restart_requested for the UI to call soft restart.
        let status = handle.identity_status().await;
        assert_eq!(status.identity_hash, second.identity_hash);
        let key = handle
            .identity_public_key_hex()
            .await
            .expect("public key after replace");
        let file_id =
            identity_apply::load_identity_from_file(&config_dir).expect("load replaced identity");
        assert_eq!(key, hex::encode(file_id.get_public_key()));
        assert_eq!(hex::encode(file_id.hash), second.identity_hash);
        assert_ne!(key, first_key);

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[cfg(feature = "rns-stack")]
    #[test]
    fn validated_known_identity_key_accepts_matching_lxmf_dest() {
        use rns_identity::destination::Destination;
        use rns_identity::identity::Identity;

        let identity = Identity::new();
        let key = identity.get_public_key();
        let dest = hex::encode(Destination::hash_from_name_and_identity(
            identity_apply::LXMF_APP_NAME,
            Some(&identity.hash),
        ));
        let (parsed_dest, parsed_key) =
            validated_known_identity_key(&dest, &hex::encode(key)).expect("valid pair");
        assert_eq!(parsed_dest, dest);
        assert_eq!(parsed_key, key);
    }

    #[cfg(feature = "rns-stack")]
    #[tokio::test]
    async fn soft_restart_reports_attach_failure_and_preserves_gatt_handle() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, mut rx) = broadcast::channel(16);
        let handle = Arc::new(
            Box::pin(StackHandle::bootstrap(
                config_dir.clone(),
                storage_dir.clone(),
                tx,
            ))
            .await,
        );
        let gatt_before = Arc::as_ptr(handle.gatt());
        let error = handle
            .soft_restart()
            .await
            .expect_err("missing identity must not report a successful restart");
        assert!(error.contains("identity not configured"), "{error}");
        assert!(handle.live_opt().is_none());
        assert!(!handle.rns_ready().await);
        assert!(!handle.lxmf_ready().await);
        assert_eq!(
            Arc::as_ptr(handle.gatt()),
            gatt_before,
            "GATT manager must survive soft restart"
        );
        while let Ok(msg) = rx.try_recv() {
            assert!(
                !msg.contains("stack_restarted"),
                "failed restart emitted success"
            );
        }
        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn factory_reset_completes_without_rwlock_self_deadlock() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, mut rx) = broadcast::channel(16);
        let handle = Arc::new(
            Box::pin(StackHandle::bootstrap(
                config_dir.clone(),
                storage_dir.clone(),
                tx,
            ))
            .await,
        );
        // Drain bootstrap events so only stats_update emitted by factory_reset counts.
        while rx.try_recv().is_ok() {}
        tokio::time::timeout(std::time::Duration::from_secs(2), handle.factory_reset())
            .await
            .expect("factory_reset must not self-deadlock on self.inner")
            .expect("factory_reset should succeed");

        let mut saw_stats = false;
        while let Ok(frame) = rx.try_recv() {
            if frame.contains("\"stats_update\"") {
                saw_stats = true;
            }
        }
        assert!(saw_stats, "factory_reset should emit stats_update");

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[tokio::test]
    async fn diagnostics_snapshot_does_not_deadlock_with_concurrent_writer() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _rx) = broadcast::channel(16);
        let handle = Arc::new(
            Box::pin(StackHandle::bootstrap(
                config_dir.clone(),
                storage_dir.clone(),
                tx,
            ))
            .await,
        );
        let h1 = Arc::clone(&handle);
        let h2 = Arc::clone(&handle);
        let (snap, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async move {
            let writer = tokio::spawn(async move {
                for _ in 0..10 {
                    let _guard = h2.inner.write().await;
                    tokio::task::yield_now().await;
                }
            });
            let snap = h1.diagnostics_snapshot().await;
            writer.await.expect("writer task");
            (snap, ())
        })
        .await
        .expect("diagnostics_snapshot must not deadlock with concurrent writer");
        assert!(snap.get("interfaces").is_some());
        assert!(snap.get("tables").is_some());

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[cfg(feature = "rns-stack")]
    #[tokio::test]
    async fn switch_identity_loads_target_display_name_and_clears_previous_mnemonic() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _rx) = broadcast::channel(16);
        let handle = Arc::new(
            Box::pin(StackHandle::bootstrap(
                config_dir.clone(),
                storage_dir.clone(),
                tx,
            ))
            .await,
        );
        let first = handle
            .identity_generate(Some("Alpha".into()), false)
            .await
            .expect("generate slot A");
        assert_eq!(first.display_name.as_deref(), Some("Alpha"));
        assert!(first.mnemonic.is_some(), "slot A should have mnemonic");

        let created = handle
            .create_identity_slot(Some("Bravo".into()))
            .await
            .expect("create slot B");
        let slot_b_id = created["id"].as_str().expect("slot B id").to_string();
        assert_eq!(
            handle.identity_status().await.display_name.as_deref(),
            Some("Bravo")
        );

        // Switch back to default (Alpha): must load Alpha's display_name and clear Bravo's mnemonic.
        handle
            .switch_identity(identity_slots::DEFAULT_SLOT_ID)
            .await
            .expect("switch to default slot");
        let after_default = handle.identity_status().await;
        assert_eq!(after_default.identity_hash, first.identity_hash);
        assert_eq!(after_default.display_name.as_deref(), Some("Alpha"));
        assert!(
            after_default.mnemonic.is_none(),
            "switching identity must clear previous slot's in-memory mnemonic"
        );

        // Exporting an .rsi backup for the switched slot must NOT contain the previous slot's mnemonic.
        let backup = handle
            .identity_export_backup("test-passphrase-1234")
            .await
            .expect("export backup");
        let parsed = identity_backup::parse_identity_backup(backup, "test-passphrase-1234")
            .expect("decrypt backup");
        assert!(
            parsed.mnemonic.is_none(),
            "switched slot backup must not embed previous slot's mnemonic"
        );

        // Switch back to slot B: must load Bravo's display_name and keep mnemonic None.
        handle
            .switch_identity(&slot_b_id)
            .await
            .expect("switch to slot B");
        let after_b = handle.identity_status().await;
        assert_eq!(after_b.display_name.as_deref(), Some("Bravo"));
        assert!(after_b.mnemonic.is_none());

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[cfg(feature = "rns-stack")]
    #[tokio::test]
    async fn failed_switch_rollback_serializes_with_concurrent_identity_import_private() {
        let (config_dir, storage_dir) = temp_stack_dirs();
        let (tx, _rx) = broadcast::channel(16);
        let handle = Arc::new(
            Box::pin(StackHandle::bootstrap(
                config_dir.clone(),
                storage_dir.clone(),
                tx,
            ))
            .await,
        );
        let slot_a = handle
            .identity_generate(Some("Alpha".into()), false)
            .await
            .expect("generate slot A");
        let created = handle
            .create_identity_slot(Some("CorruptTarget".into()))
            .await
            .expect("create slot B");
        let slot_b_id = created["id"].as_str().expect("slot B id").to_string();
        handle
            .switch_identity(identity_slots::DEFAULT_SLOT_ID)
            .await
            .expect("return to slot A");

        // Corrupt slot B's key file so switching to slot B fails after copying into working.
        let slot_b_key = identity_slots::slot_identity_path(&config_dir, &slot_b_id);
        std::fs::write(&slot_b_key, b"corrupt-key-bytes").expect("corrupt slot B key");

        // Generate a valid third identity C to import concurrently via identity_import_private.
        let (id_c, _) = identity_apply::generate_identity_with_mnemonic().expect("gen C");
        let id_c_hex = hex::encode(*id_c.get_private_key().expect("private key"));
        let id_c_hash = hex::encode(id_c.hash);

        let h_switch = Arc::clone(&handle);
        let h_import = Arc::clone(&handle);
        let slot_b_clone = slot_b_id.clone();
        let (switch_res, import_res) = tokio::join!(
            h_switch.switch_identity(&slot_b_clone),
            h_import.identity_import_private(&id_c_hex, Some("Charlie".into()), true),
        );
        assert!(switch_res.is_err(), "corrupt slot switch must fail");
        let imported = import_res.expect("concurrent identity_import_private should succeed");
        assert_eq!(imported.identity_hash, id_c_hash);

        // Because identity_op_lock serializes rollback and import, the on-disk working key
        // and persisted metadata must agree (never mismatched C key + Alpha metadata).
        let final_status = handle.identity_status().await;
        let on_disk = identity_apply::load_identity_from_file(&config_dir)
            .expect("working key must be valid");
        assert_eq!(final_status.identity_hash, hex::encode(on_disk.hash));
        assert!(
            (final_status.identity_hash == id_c_hash
                && final_status.display_name.as_deref() == Some("Charlie"))
                || (final_status.identity_hash == slot_a.identity_hash
                    && final_status.display_name.as_deref() == Some("Alpha")),
            "persisted metadata must match the winning identity, got hash={} name={:?}",
            final_status.identity_hash,
            final_status.display_name
        );

        let _ = std::fs::remove_dir_all(config_dir);
        let _ = std::fs::remove_dir_all(storage_dir);
    }

    #[cfg(feature = "rns-stack")]
    #[tokio::test]
    async fn room_ban_add_applies_when_the_target_is_absent() {
        let dir = tempfile::tempdir().unwrap();
        let config_dir = dir.path().join("config");
        let storage_dir = dir.path().join("storage");
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::write(
            config_dir.join("config"),
            "[reticulum]\n  share_instance = No\n  enable_transport = No\n[interfaces]\n",
        )
        .unwrap();
        let (tx, _) = broadcast::channel(8);
        let handle = std::sync::Arc::new(
            Box::pin(StackHandle::bootstrap(
                config_dir.clone(),
                storage_dir.clone(),
                tx,
            ))
            .await,
        );
        handle.identity_generate(None, false).await.unwrap();
        handle.attach_live().await.unwrap();
        handle.rrc_hub_set_enabled(true).await.unwrap();
        handle
            .rrc_hub_upsert_room("lobby", RrcHubRoomConfig::default(), true)
            .await
            .unwrap();

        let target = "11".repeat(16);
        let (bans, audit_error, live_error) = handle
            .rrc_hub_moderate(RrcHubModerationRequest {
                action: "room_ban_add".into(),
                identity_hash: target.clone(),
                room: Some("lobby".into()),
                duration_seconds: None,
                reason: None,
            })
            .await
            .expect("absent member can still be banned");
        assert!(audit_error.is_none());
        assert!(live_error.is_none());
        assert!(
            bans.iter()
                .any(|ban| ban.identity_hash == target && ban.room.as_deref() == Some("lobby"))
        );
        let audit = handle.rrc_hub_audit_list().unwrap();
        assert!(audit.iter().any(|entry| {
            entry.action == "room_ban_add" && entry.target_hash.as_deref() == Some(target.as_str())
        }));

        let _ = handle.rrc_hub_set_enabled(false).await;
        handle.detach_live().await.unwrap();
    }

    #[cfg(feature = "rns-stack")]
    #[test]
    fn validated_known_identity_key_rejects_mismatched_dest() {
        use rns_identity::identity::Identity;

        let identity = Identity::new();
        let key_hex = hex::encode(identity.get_public_key());
        let err = validated_known_identity_key("aa".repeat(16).as_str(), &key_hex)
            .expect_err("mismatched dest");
        assert_eq!(err, "destination_mismatch");
    }
}
