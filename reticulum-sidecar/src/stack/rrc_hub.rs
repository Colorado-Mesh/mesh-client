//! Live RRC hub runtime: inbound `rrc.hub` destination, Link events, resources,
//! announce/ping/prune timers, and dedicated hub identity lifecycle.

use std::collections::VecDeque;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use rns_identity::destination::Destination;
use rns_identity::identity::Identity;
use rns_runtime::destination_runtime::{
    DestinationHandle, DestinationRuntimeOptions, IdentityGatePolicy, RegisteredDestination,
    ResourceAcceptPolicy,
};
use rns_runtime::link_manager::DestinationAnnounceOptions;
use rns_runtime::prelude::{CloseReason, ResourceStrategy};
use rns_transport::messages::TransportMessage;
use sha2::{Digest, Sha256};
use tokio::sync::{broadcast, mpsc, watch};
use tokio::task::JoinHandle;

use super::identity_apply;
use super::rrc_codec::{
    make_server_envelope, msg_type, resource_envelope_body, rrc_hub_announce_app_data,
};
use super::rrc_hub_protocol::{HubAction, MAX_RRC_HUB_REALTIME_RESOURCE_BYTES, RrcHubCore};
use super::rrc_hub_state::{
    RrcHubConfig, RrcHubRoomConfig, RrcHubRoomRegistry, RrcHubStatus, RrcHubStore,
    rrc_hub_identity_path,
};

const RRC_HUB_APP_NAME: &str = "rrc.hub";
const TICK_INTERVAL: Duration = Duration::from_millis(250);

struct RunningHub {
    core: Arc<StdMutex<RrcHubCore>>,
    destination: DestinationHandle,
    stop_tx: watch::Sender<bool>,
    task: JoinHandle<Result<(), String>>,
    destination_hash: [u8; 16],
    hub_public_key: [u8; 64],
    started_at_ms: u64,
}

pub struct RrcHubHandle {
    config_dir: PathBuf,
    storage_dir: PathBuf,
    transport_tx: mpsc::Sender<TransportMessage>,
    event_tx: broadcast::Sender<String>,
    persisted: Arc<tokio::sync::RwLock<super::persistence::PersistedState>>,
    store_lock: Arc<tokio::sync::Mutex<()>>,
    lifecycle: tokio::sync::Mutex<()>,
    pending_stop: tokio::sync::Mutex<Option<JoinHandle<Result<(), String>>>>,
    pending_persist: Arc<StdMutex<Option<super::RrcHubPersisted>>>,
    inner: tokio::sync::Mutex<Option<RunningHub>>,
    last_error: StdMutex<Option<String>>,
}

impl RrcHubHandle {
    pub fn new(
        config_dir: PathBuf,
        storage_dir: PathBuf,
        transport_tx: mpsc::Sender<TransportMessage>,
        event_tx: broadcast::Sender<String>,
        persisted: Arc<tokio::sync::RwLock<super::persistence::PersistedState>>,
        store_lock: Arc<tokio::sync::Mutex<()>>,
    ) -> Self {
        Self {
            config_dir,
            storage_dir,
            transport_tx,
            event_tx,
            persisted,
            store_lock,
            lifecycle: tokio::sync::Mutex::new(()),
            pending_stop: tokio::sync::Mutex::new(None),
            pending_persist: Arc::new(StdMutex::new(None)),
            inner: tokio::sync::Mutex::new(None),
            last_error: StdMutex::new(None),
        }
    }

    pub fn take_pending_persist_snapshot(&self) -> Option<super::RrcHubPersisted> {
        self.pending_persist
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
    }

    pub fn restore_pending_persist_snapshot(&self, snapshot: super::RrcHubPersisted) {
        if let Ok(mut slot) = self.pending_persist.lock() {
            *slot = Some(snapshot);
        }
    }

    async fn register_local_hub(
        &self,
        destination_hash: [u8; 16],
        identity_hash: [u8; 16],
        hub_name: &str,
    ) {
        let dest_hex = hex::encode(destination_hash);
        let identity_hex = hex::encode(identity_hash);
        let payload = {
            let mut state = self.persisted.write().await;
            state.upsert_rrc_hub_named(
                &dest_hex,
                Some(identity_hex.clone()),
                Some(hub_name.to_string()),
                Some(0),
                "discovered",
                Some("manual"),
            );
            if let Err(error) = state.save(&self.config_dir, &self.storage_dir) {
                tracing::warn!(%error, "RRC hub self row persist failed");
            }
            serde_json::json!({
                "destination_hash": dest_hex,
                "identity_hash": identity_hex,
                "display_name": hub_name,
                "hops": 0,
                "source": "discovered",
                "name_source": "manual",
            })
        };
        let frame = serde_json::json!({ "type": "rrc.hub", "payload": payload });
        let _ = self.event_tx.send(frame.to_string());
    }

    pub fn set_last_error(&self, error: Option<String>) {
        if let Ok(mut slot) = self.last_error.lock() {
            *slot = error;
        }
    }

    pub fn record_error(&self, error: String) {
        self.set_last_error(Some(error));
    }

    pub fn current_last_error(&self) -> Option<String> {
        self.last_error()
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|slot| slot.clone())
    }

    pub async fn is_running(&self) -> bool {
        self.inner.lock().await.is_some()
    }

    pub fn destination_hash_for_identity(identity_hash: [u8; 16]) -> [u8; 16] {
        Destination::hash_from_name_and_identity(RRC_HUB_APP_NAME, Some(&identity_hash))
    }

    /// Public key of the local hub when `dest_hash` matches the running hub.
    pub async fn local_hub_public_key(&self, dest_hash: [u8; 16]) -> Option<[u8; 64]> {
        let inner = self.inner.lock().await;
        let running = inner.as_ref()?;
        (running.destination_hash == dest_hash).then_some(running.hub_public_key)
    }

    fn recover_interrupted_identity_rotation(&self) -> Result<(), String> {
        let path = rrc_hub_identity_path(&self.storage_dir);
        let backup = self.storage_dir.join("rrc_hub_identity.rollback");
        if !backup.exists() {
            return Ok(());
        }
        let bytes = std::fs::read(&backup)
            .map_err(|error| format!("read RRC hub identity rollback: {error}"))?;
        write_private_file_atomic(&path, &bytes)?;
        std::fs::remove_file(&backup)
            .map_err(|error| format!("remove RRC hub identity rollback: {error}"))?;
        tracing::warn!("restored previous RRC hub identity after interrupted rotation");
        Ok(())
    }

    /// Load the dedicated identity, generating and atomically persisting one on first use.
    fn ensure_identity(&self) -> Result<Identity, String> {
        let path = rrc_hub_identity_path(&self.storage_dir);
        if path.exists() {
            return identity_apply::load_identity_from_path(&path);
        }
        std::fs::create_dir_all(&self.storage_dir)
            .map_err(|e| format!("create hub storage dir: {e}"))?;
        let identity = Identity::new();
        identity
            .to_file(&path)
            .map_err(|e| format!("save hub identity: {e}"))?;
        tracing::info!(
            identity_hash = %hex::encode(identity.hash),
            destination_hash = %hex::encode(Self::destination_hash_for_identity(identity.hash)),
            "generated dedicated RRC hub identity"
        );
        Ok(identity)
    }

    pub async fn start(
        &self,
        config: RrcHubConfig,
        registry: RrcHubRoomRegistry,
    ) -> Result<RrcHubStatus, String> {
        let _lifecycle = self.lifecycle.lock().await;
        self.recover_interrupted_identity_rotation()?;
        if let Some(pending) = self.pending_stop.lock().await.take() {
            // A cancelled stop can leave shutdown running. Wait with the same bound
            // stop uses, then abort, so start does not overlap the old hub loop.
            let mut pending = Some(pending);
            let _ = await_pending_stop(&mut pending).await;
        }
        self.start_locked(config, registry).await
    }

    async fn start_locked(
        &self,
        mut config: RrcHubConfig,
        mut registry: RrcHubRoomRegistry,
    ) -> Result<RrcHubStatus, String> {
        let caller_enabled = config.enabled;
        let mut moderation = super::rrc_hub_state::RrcHubModerationState::default();
        if super::rrc_hub_state::rrc_hub_state_path(&self.storage_dir).exists() {
            let mut persisted = RrcHubStore::load_for_update(&self.storage_dir)?;
            persisted.config.enabled = caller_enabled;
            persisted.config.validate_and_normalize()?;
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
                .unwrap_or(0);
            persisted.normalize_moderation(now_ms)?;
            config = persisted.config;
            registry = persisted.rooms;
            moderation = persisted.moderation;
        }
        config.validate_and_normalize()?;
        {
            let inner = self.inner.lock().await;
            if inner.is_some() {
                return self
                    .running_status_inner(inner.as_ref())
                    .ok_or_else(|| "RRC hub is already running".to_string());
            }
        }
        self.set_last_error(None);
        let identity = self.ensure_identity()?;
        let hub_public_key = identity.get_public_key();
        let hub_identity_hash = identity.hash;
        let destination_hash = Self::destination_hash_for_identity(hub_identity_hash);
        let started_monotonic = Instant::now();
        let started_wall_unix = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.0);
        let started_at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let mut core = RrcHubCore::new(
            config,
            registry,
            hub_identity_hash,
            started_monotonic,
            started_wall_unix,
        );
        core.set_moderation_state(moderation);
        let core = Arc::new(StdMutex::new(core));

        let accept_core = Arc::clone(&core);
        let resource_accept = ResourceAcceptPolicy::new(move |link_id, adv| {
            accept_core
                .lock()
                .map(|mut core| {
                    core.resource_accept_allowed(link_id, adv.data_size, Instant::now())
                })
                .unwrap_or(false)
        });
        let gate_core = Arc::clone(&core);
        let identity_gate = IdentityGatePolicy::new(move |_link_id, identity| {
            gate_core
                .lock()
                .map(|core| !core.is_banned(identity))
                .unwrap_or(false)
        });
        let options = DestinationRuntimeOptions {
            proof_strategy: rns_identity::destination::ProofStrategy::ProveNone,
            accepts_links: true,
            resource_strategy: ResourceStrategy::AcceptApp,
            event_capacity: 256,
            default_app_data: None,
            resource_accept: Some(resource_accept),
            identity_gate: Some(identity_gate),
            channel_message_types: Vec::new(),
            stamp_value: None,
            // Cost 0 accepts unstamped link requests from older RRC clients.
            // Newer clients that see this cost also skip the link-request stamp.
            // Destination announces are still stamped by the runtime.
            link_cost: Some(0.0),
            inbound_reassembly_limit: Some(MAX_RRC_HUB_REALTIME_RESOURCE_BYTES),
            endpoint_dispatch: None,
        };
        let (announce_on_start, hub_name) = {
            let core = core.lock().map_err(|_| "RRC hub state lock poisoned")?;
            (core.config.announce_on_start, core.config.hub_name.clone())
        };
        let registration = RegisteredDestination::register(
            self.transport_tx.clone(),
            identity,
            RRC_HUB_APP_NAME,
            options,
        )
        .await
        .map_err(|e| format!("register RRC hub destination: {e}"))?;
        if registration.handle.destination_hash() != destination_hash {
            let _ = registration.close().await;
            return Err("RRC hub destination hash mismatch".into());
        }
        let destination = registration.handle.clone();
        self.register_local_hub(destination_hash, hub_identity_hash, &hub_name)
            .await;
        let storage_dir = self.storage_dir.clone();
        let store_lock = Arc::clone(&self.store_lock);
        let pending_persist = Arc::clone(&self.pending_persist);
        let (stop_tx, mut stop_rx) = watch::channel(false);
        let loop_core = Arc::clone(&core);
        let loop_destination = destination.clone();
        if announce_on_start {
            let _ = announce_hub(&core, &loop_destination).await;
        }
        let task_hub_name = hub_name.clone();
        let task = tokio::spawn(async move {
            let mut registration = registration;
            let core = loop_core;
            let destination = loop_destination;
            let mut tick = tokio::time::interval(TICK_INTERVAL);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let mut last_ping = Instant::now();
            let mut last_prune = Instant::now();
            let mut last_announce = Instant::now();
            let mut persist_retry_delay = Duration::from_millis(500);
            let mut next_persist_attempt = Instant::now();
            let mut pending_actions: Vec<HubAction> = Vec::new();
            loop {
                let mut actions: Vec<HubAction> = Vec::new();
                let mut announce_requested = false;
                tokio::select! {
                    biased;
                    changed = stop_rx.changed() => {
                        if changed.is_err() || *stop_rx.borrow() {
                            break;
                        }
                    }
                    established = registration.events.links_established.recv() => {
                        if let Some(link_id) = established
                            && let Ok(mut core) = core.lock()
                        {
                            actions = core.on_link_established(link_id, Instant::now());
                        }
                    }
                    identified = registration.events.links_identified.recv() => {
                        if let Some((link_id, identity)) = identified
                            && let Ok(mut core) = core.lock()
                        {
                            actions = core.on_link_identified(link_id, identity);
                        }
                    }
                    packet = registration.events.link_packets.recv() => {
                        if let Some((data, link_id)) = packet {
                            // Serialize wire policy commands with persisted REST moderation
                            // writes/flush so an older snapshot cannot replace a newer command.
                            let _store_guard = store_lock.lock().await;
                            if let Ok(mut core) = core.lock() {
                                actions = core.on_packet(link_id, &data, Instant::now());
                            }
                        }
                    }
                    closed = registration.events.links_closed.recv() => {
                        if let Some(link_id) = closed
                            && let Ok(mut core) = core.lock()
                        {
                            actions = core.on_link_closed(link_id);
                        }
                    }
                    resource = registration.events.resource_completions.recv() => {
                        if let Some(completion) = resource
                            && let Ok(mut core) = core.lock()
                        {
                            actions = core.on_resource_completed(
                                completion.link_id,
                                completion.data,
                                Instant::now(),
                            );
                        }
                    }
                    _ = tick.tick() => {
                        let now = Instant::now();
                        if let Ok(mut core) = core.lock() {
                            let ping_due = core.config.ping_interval_s > 0.0
                                && now.saturating_duration_since(last_ping).as_secs_f64()
                                    >= core.config.ping_interval_s;
                            if ping_due {
                                actions.extend(core.tick_ping(now));
                                last_ping = now;
                            }
                            let prune_due = core.config.room_registry_prune_interval_s > 0.0
                                && now.saturating_duration_since(last_prune).as_secs_f64()
                                    >= core.config.room_registry_prune_interval_s;
                            if prune_due {
                                core.tick_prune(RrcHubCore::now_unix());
                                last_prune = now;
                            }
                            let now_ms = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
                                .unwrap_or(0);
                            core.tick_expired_bans(now_ms);
                            let announce_due = core.config.announce_period_s > 0.0
                                && now.saturating_duration_since(last_announce).as_secs_f64()
                                    >= core.config.announce_period_s;
                            if announce_due {
                                announce_requested = true;
                                last_announce = now;
                            }
                        }
                    }
                }
                if !actions.is_empty() {
                    pending_actions.append(&mut actions);
                }
                if Instant::now() >= next_persist_attempt {
                    match persist_if_dirty(&core, &storage_dir, &store_lock).await {
                        Ok(()) => {
                            persist_retry_delay = Duration::from_millis(500);
                            next_persist_attempt = Instant::now();
                        }
                        Err(error) => {
                            tracing::warn!(
                                %error,
                                retry_ms = persist_retry_delay.as_millis() as u64,
                                "RRC hub state persist failed; retrying"
                            );
                            next_persist_attempt = Instant::now() + persist_retry_delay;
                            persist_retry_delay =
                                (persist_retry_delay * 2).min(Duration::from_secs(30));
                        }
                    }
                }
                let persist_clean = core.lock().is_ok_and(|core| !core.has_persist_dirty());
                if persist_clean && !pending_actions.is_empty() {
                    tokio::select! {
                        biased;
                        changed = stop_rx.changed() => {
                            if changed.is_err() || *stop_rx.borrow() {
                                break;
                            }
                        }
                        () = execute_actions(
                            &mut pending_actions,
                            &core,
                            &destination,
                            &storage_dir,
                            &store_lock,
                        ) => {}
                    }
                }
                if announce_requested && let Err(error) = announce_hub(&core, &destination).await {
                    tracing::warn!(%error, "RRC hub periodic announce failed");
                }
            }
            let flush_result = persist_if_dirty(&core, &storage_dir, &store_lock).await;
            if let Err(ref error) = flush_result {
                tracing::warn!(%error, "RRC hub final state flush failed; preserving snapshot");
                if let Ok(core) = core.lock()
                    && let Ok(mut slot) = pending_persist.lock()
                {
                    *slot = Some(core.persisted_snapshot());
                }
            }
            let close_result = registration
                .close()
                .await
                .map_err(|error| format!("close RRC hub destination: {error}"));
            if let Err(ref error) = close_result {
                tracing::warn!(%error, "RRC hub destination close failed");
            }
            tracing::info!(hub = %task_hub_name, "RRC hub runtime stopped");
            match (flush_result, close_result) {
                (Err(error), _) => Err(format!("flush RRC hub state: {error}")),
                (_, Err(error)) => Err(error),
                (Ok(()), Ok(())) => Ok(()),
            }
        });
        let running = RunningHub {
            core,
            destination,
            stop_tx,
            task,
            destination_hash,
            hub_public_key,
            started_at_ms,
        };
        let mut inner = self.inner.lock().await;
        *inner = Some(running);
        let msg = serde_json::json!({
            "type": "rrc.host.started",
            "payload": {
                "destination_hash": hex::encode(destination_hash),
                "identity_hash": hex::encode(hub_identity_hash),
                "hub_name": hub_name,
            }
        });
        let _ = self.event_tx.send(msg.to_string());
        self.running_status_inner(inner.as_ref())
            .ok_or_else(|| "RRC hub failed to report status after start".to_string())
    }

    fn running_status_inner(&self, inner: Option<&RunningHub>) -> Option<RrcHubStatus> {
        let running = inner?;
        let core = running.core.lock().ok()?;
        Some(core.status(
            true,
            Some(hex::encode(running.destination_hash)),
            Some(running.started_at_ms),
            self.last_error(),
        ))
    }

    pub async fn status(&self) -> Option<RrcHubStatus> {
        let inner = self.inner.lock().await;
        self.running_status_inner(inner.as_ref())
    }

    pub async fn stop(&self) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().await;
        self.stop_locked_with_snapshot().await.0
    }

    async fn stop_locked(&self) -> Result<(), String> {
        self.stop_locked_with_snapshot().await.0
    }

    async fn stop_locked_with_snapshot(
        &self,
    ) -> (Result<(), String>, Option<super::RrcHubPersisted>) {
        let running = self.inner.lock().await.take();
        let final_core = running.as_ref().map(|running| Arc::clone(&running.core));
        let mut pending = self.pending_stop.lock().await;
        let had_previous = pending.is_some();
        if let Some(previous) = pending.take() {
            *pending = Some(previous);
        }
        if had_previous {
            let previous_result = await_pending_stop(&mut pending).await;
            if let Err(error) = previous_result {
                self.set_last_error(Some(error.clone()));
                if let Some(running) = running {
                    *self.inner.lock().await = Some(running);
                }
                return (Err(error), None);
            }
            self.set_last_error(None);
        }
        let Some(running) = running else {
            return (Ok(()), None);
        };
        let event_tx = self.event_tx.clone();
        let handle = tokio::spawn(shutdown_running_hub(running, event_tx));
        *pending = Some(handle);
        let result = await_pending_stop(&mut pending).await;
        let snapshot =
            final_core.and_then(|core| core.lock().ok().map(|core| core.persisted_snapshot()));
        if let Err(ref error) = result {
            self.set_last_error(Some(error.clone()));
        } else {
            self.set_last_error(None);
        }
        (result, snapshot)
    }

    pub async fn apply_config(&self, config: RrcHubConfig) -> Result<(), String> {
        let inner = self.inner.lock().await;
        if let Some(running) = inner.as_ref() {
            let mut core = running
                .core
                .lock()
                .map_err(|_| "RRC hub state lock poisoned".to_string())?;
            core.set_config(config);
        }
        Ok(())
    }

    /// Sync a live core with a freshly loaded persisted store (attach reconcile / reload).
    pub async fn apply_persisted_store(
        &self,
        persisted: &super::RrcHubPersisted,
    ) -> Result<(), String> {
        let inner = self.inner.lock().await;
        if let Some(running) = inner.as_ref() {
            let mut core = running
                .core
                .lock()
                .map_err(|_| "RRC hub state lock poisoned".to_string())?;
            core.apply_reloaded_store(persisted.clone());
        }
        Ok(())
    }

    pub async fn upsert_room(
        &self,
        name: &str,
        cfg: RrcHubRoomConfig,
        create_only: bool,
    ) -> Result<(), String> {
        let inner = self.inner.lock().await;
        if let Some(running) = inner.as_ref() {
            let mut core = running
                .core
                .lock()
                .map_err(|_| "RRC hub state lock poisoned".to_string())?;
            if create_only && core.registry.contains_key(name) {
                return Err("room_exists".into());
            }
            core.upsert_registered_room(name, cfg)?;
        }
        Ok(())
    }

    pub async fn delete_room(&self, name: &str) -> Result<(), String> {
        let inner = self.inner.lock().await;
        if let Some(running) = inner.as_ref() {
            let mut core = running
                .core
                .lock()
                .map_err(|_| "RRC hub state lock poisoned".to_string())?;
            core.delete_registered_room(name)?;
        }
        Ok(())
    }

    pub async fn people(
        &self,
        query: &str,
    ) -> Result<Vec<crate::stack::rrc_hub_state::RrcHubPerson>, String> {
        let inner = self.inner.lock().await;
        let Some(running) = inner.as_ref() else {
            return Err("RRC hub is not running".into());
        };
        let core = running
            .core
            .lock()
            .map_err(|_| "RRC hub state lock poisoned".to_string())?;
        Ok(core.people_snapshot(query))
    }

    /// Membership changes for a kick, without the link sends.
    pub async fn collect_kick_actions(
        &self,
        identity: [u8; 16],
        room: &str,
        reason: &str,
    ) -> Result<(usize, Vec<HubAction>), String> {
        let inner = self.inner.lock().await;
        let Some(running) = inner.as_ref() else {
            return Err("RRC hub is not running".into());
        };
        let mut core = running
            .core
            .lock()
            .map_err(|_| "RRC hub state lock poisoned".to_string())?;
        let link_ids: Vec<[u8; 16]> = core
            .sessions
            .iter()
            .filter_map(|(link_id, session)| {
                (session.peer_identity == Some(identity) && session.rooms.contains(room))
                    .then_some(*link_id)
            })
            .collect();
        let mut actions = Vec::new();
        for link_id in &link_ids {
            core.remove_link_from_room(room, *link_id, Some(reason), &mut actions);
        }
        Ok((link_ids.len(), actions))
    }

    /// Send hub actions that were planned while the store lock was held.
    pub async fn send_hub_actions(&self, mut actions: Vec<HubAction>) {
        if actions.is_empty() {
            return;
        }
        let inner = self.inner.lock().await;
        let Some(running) = inner.as_ref() else {
            return;
        };
        execute_actions(
            &mut actions,
            &running.core,
            &running.destination,
            &self.storage_dir,
            &self.store_lock,
        )
        .await;
    }

    /// Close every live link belonging to an identity. Returns how many links were closed.
    pub async fn disconnect_identity(
        &self,
        identity: [u8; 16],
        reason: &str,
    ) -> Result<usize, String> {
        let inner = self.inner.lock().await;
        let Some(running) = inner.as_ref() else {
            return Err("RRC hub is not running".into());
        };
        let (link_ids, actions) = {
            let mut core = running
                .core
                .lock()
                .map_err(|_| "RRC hub state lock poisoned".to_string())?;
            let ids: Vec<[u8; 16]> = core
                .sessions
                .iter()
                .filter_map(|(link_id, session)| {
                    (session.peer_identity == Some(identity)).then_some(*link_id)
                })
                .collect();
            let mut actions = Vec::new();
            for link_id in &ids {
                core.emit_error(&mut actions, *link_id, None, reason);
                actions.extend(core.on_link_closed(*link_id));
            }
            (ids, actions)
        };
        if !actions.is_empty() {
            let mut pending = actions;
            execute_actions(
                &mut pending,
                &running.core,
                &running.destination,
                &self.storage_dir,
                &self.store_lock,
            )
            .await;
        }
        for link_id in &link_ids {
            let _ = running
                .destination
                .close_link(*link_id, CloseReason::DestinationClosed, true)
                .await;
        }
        Ok(link_ids.len())
    }

    pub async fn rooms_snapshot(&self) -> Option<RrcHubRoomRegistry> {
        let inner = self.inner.lock().await;
        let running = inner.as_ref()?;
        let core = running.core.lock().ok()?;
        Some(core.registry.clone())
    }

    pub async fn announce_now(&self) -> Result<(), String> {
        let inner = self.inner.lock().await;
        let Some(running) = inner.as_ref() else {
            return Err("RRC hub is not running".into());
        };
        announce_hub(&running.core, &running.destination).await?;
        let (identity_hash, hub_name) = running
            .core
            .lock()
            .map(|core| (core.hub_identity_hash, core.config.hub_name.clone()))
            .map_err(|_| "RRC hub state lock poisoned".to_string())?;
        self.register_local_hub(running.destination_hash, identity_hash, &hub_name)
            .await;
        Ok(())
    }

    pub async fn regenerate_identity(
        &self,
        config: RrcHubConfig,
        registry: RrcHubRoomRegistry,
    ) -> Result<RrcHubStatus, String> {
        let _lifecycle = self.lifecycle.lock().await;
        if !self.is_running().await {
            return Err("RRC hub is not running".into());
        }
        let path = rrc_hub_identity_path(&self.storage_dir);
        let backup_path = self.storage_dir.join("rrc_hub_identity.rollback");
        let old_identity = std::fs::read(&path)
            .map_err(|error| format!("read current RRC hub identity: {error}"))?;
        std::fs::create_dir_all(&self.storage_dir)
            .map_err(|error| format!("create hub storage dir: {error}"))?;
        let staged = tempfile::Builder::new()
            .prefix("rrc_hub_identity.stage.")
            .tempfile_in(&self.storage_dir)
            .map_err(|error| format!("stage RRC hub identity: {error}"))?;
        let staged_path = staged.path().to_path_buf();
        drop(staged);
        let new_identity = Identity::new();
        if let Err(error) = new_identity.to_file(&staged_path) {
            let _ = std::fs::remove_file(&staged_path);
            return Err(format!("save staged RRC hub identity: {error}"));
        }
        if let Err(error) = identity_apply::load_identity_from_path(&staged_path) {
            let _ = std::fs::remove_file(&staged_path);
            return Err(format!("validate staged RRC hub identity: {error}"));
        }
        if let Err(error) = write_private_file_atomic(&backup_path, &old_identity) {
            let _ = std::fs::remove_file(&staged_path);
            return Err(format!("stage RRC hub identity rollback: {error}"));
        }

        let (stop_result, final_snapshot) = self.stop_locked_with_snapshot().await;
        let (final_config, final_registry) = final_snapshot
            .map(|snapshot| (snapshot.config, snapshot.rooms))
            .unwrap_or((config, registry));
        if let Err(error) = stop_result {
            let _ = std::fs::remove_file(&staged_path);
            let resumed = self.start_locked(final_config, final_registry).await;
            if resumed.is_ok() {
                let _ = std::fs::remove_file(&backup_path);
            }
            return Err(match resumed {
                Ok(_) => format!("{error}; previous hub resumed"),
                Err(resume_error) => format!("{error}; resume previous hub failed: {resume_error}"),
            });
        }
        if let Err(error) = std::fs::rename(&staged_path, &path) {
            let _ = std::fs::remove_file(&staged_path);
            let resumed = self.start_locked(final_config, final_registry).await;
            if resumed.is_ok() {
                let _ = std::fs::remove_file(&backup_path);
            }
            return Err(match resumed {
                Ok(_) => format!("replace RRC hub identity: {error}; previous hub restored"),
                Err(resume_error) => format!(
                    "replace RRC hub identity: {error}; restore previous hub failed: {resume_error}"
                ),
            });
        }

        match self
            .start_locked(final_config.clone(), final_registry.clone())
            .await
        {
            Ok(status) => {
                if let Err(error) = std::fs::remove_file(&backup_path) {
                    tracing::warn!(%error, "failed to clear RRC hub identity rollback file");
                    if let Ok(current_identity) = std::fs::read(&path)
                        && let Err(write_error) =
                            write_private_file_atomic(&backup_path, &current_identity)
                    {
                        tracing::warn!(
                            %write_error,
                            "failed to update RRC hub identity rollback file"
                        );
                    }
                }
                Ok(status)
            }
            Err(error) => {
                if self.is_running().await {
                    let _ = self.stop_locked().await;
                }
                let restore = match std::fs::read(&backup_path) {
                    Ok(bytes) => write_private_file_atomic(&path, &bytes),
                    Err(_) => write_private_file_atomic(&path, &old_identity),
                };
                let resumed = match restore {
                    Ok(()) => {
                        let _ = std::fs::remove_file(&backup_path);
                        self.start_locked(final_config, final_registry)
                            .await
                            .map(|_| ())
                    }
                    Err(restore_error) => Err(format!(
                        "restore previous RRC hub identity: {restore_error}"
                    )),
                };
                Err(match resumed {
                    Ok(()) => {
                        format!("rotate RRC hub identity failed: {error}; previous hub restored")
                    }
                    Err(resume_error) => format!(
                        "rotate RRC hub identity failed: {error}; restore previous hub failed: {resume_error}"
                    ),
                })
            }
        }
    }
}

async fn await_pending_stop(
    pending: &mut Option<JoinHandle<Result<(), String>>>,
) -> Result<(), String> {
    let Some(handle) = pending.as_mut() else {
        return Ok(());
    };
    match tokio::time::timeout(Duration::from_secs(3), handle).await {
        Ok(Ok(result)) => {
            *pending = None;
            result
        }
        Ok(Err(error)) => {
            *pending = None;
            Err(format!("RRC hub shutdown task failed: {error}"))
        }
        Err(_) => {
            if let Some(task) = pending.take() {
                task.abort();
            }
            Err("RRC hub stop timed out".into())
        }
    }
}

async fn shutdown_running_hub(
    running: RunningHub,
    event_tx: broadcast::Sender<String>,
) -> Result<(), String> {
    let RunningHub {
        stop_tx, mut task, ..
    } = running;
    let _ = stop_tx.send(true);
    let result = match tokio::time::timeout(Duration::from_secs(2), &mut task).await {
        Ok(Ok(result)) => result,
        Ok(Err(error)) => Err(format!("RRC hub task join failed: {error}")),
        Err(_) => {
            task.abort();
            let _ = task.await;
            Err("RRC hub stop timed out; task aborted".into())
        }
    };
    if result.is_ok() {
        let msg = serde_json::json!({
            "type": "rrc.host.stopped",
            "payload": {}
        });
        let _ = event_tx.send(msg.to_string());
    }
    result
}

fn write_private_file_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "RRC hub identity path has no parent".to_string())?;
    let mut file = tempfile::Builder::new()
        .prefix(".rrc-hub-identity-")
        .tempfile_in(parent)
        .map_err(|error| format!("stage file: {error}"))?;
    file.write_all(bytes)
        .map_err(|error| format!("write staging file: {error}"))?;
    file.as_file()
        .sync_all()
        .map_err(|error| format!("sync staging file: {error}"))?;
    file.persist(path)
        .map_err(|error| format!("replace file: {}", error.error))?;
    Ok(())
}

async fn announce_hub(
    core: &Arc<StdMutex<RrcHubCore>>,
    destination: &DestinationHandle,
) -> Result<(), String> {
    let hub_name = {
        let core = core
            .lock()
            .map_err(|_| "RRC hub state lock poisoned".to_string())?;
        core.config.hub_name.clone()
    };
    let app_data = rrc_hub_announce_app_data(&hub_name).map_err(|e| e.to_string())?;
    destination
        .announce(DestinationAnnounceOptions {
            app_data: Some(app_data),
            path_response: false,
            attached_interface: None,
            tag: None,
            ratchet: None,
        })
        .await
        .map_err(|e| format!("announce RRC hub: {e}"))?;
    if let Ok(mut core) = core.lock() {
        core.stats.announces = core.stats.announces.saturating_add(1);
    }
    Ok(())
}

async fn execute_actions(
    actions: &mut Vec<HubAction>,
    core: &Arc<StdMutex<RrcHubCore>>,
    destination: &DestinationHandle,
    storage_dir: &Path,
    store_lock: &Arc<tokio::sync::Mutex<()>>,
) {
    let mut queue: VecDeque<HubAction> = std::mem::take(actions).into();
    while let Some(action) = queue.pop_front() {
        match action {
            HubAction::SendPacket { link_id, payload } => {
                match tokio::time::timeout(
                    Duration::from_secs(5),
                    destination.send_link_packet(link_id, payload),
                )
                .await
                {
                    Ok(Ok(_)) => {}
                    Ok(Err(error)) => {
                        tracing::debug!(
                            link = %hex::encode(link_id),
                            %error,
                            "RRC hub packet send failed"
                        );
                    }
                    Err(_) => {
                        tracing::debug!(
                            link = %hex::encode(link_id),
                            "RRC hub packet send timed out"
                        );
                    }
                }
            }
            HubAction::SendResource {
                link_id,
                kind,
                room,
                payload,
                encoding,
            } => {
                let Some(hub_identity) = core.lock().ok().map(|core| core.hub_identity_hash) else {
                    continue;
                };
                let digest: [u8; 32] = Sha256::digest(&payload).into();
                let mut resource_id = [0u8; 8];
                rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut resource_id);
                let body = resource_envelope_body(
                    &resource_id,
                    kind,
                    payload.len() as u64,
                    digest,
                    Some(&encoding),
                );
                let envelope = make_server_envelope(
                    msg_type::RESOURCE_ENVELOPE,
                    hub_identity,
                    room.as_deref(),
                    Some(body),
                    None,
                    None,
                );
                let Ok(envelope_bytes) = envelope.encode() else {
                    continue;
                };
                if !matches!(
                    tokio::time::timeout(
                        Duration::from_secs(5),
                        destination.send_link_packet(link_id, envelope_bytes),
                    )
                    .await,
                    Ok(Ok(_))
                ) {
                    tracing::warn!(
                        link = %hex::encode(link_id),
                        "RRC hub resource envelope send failed; skipping resource"
                    );
                    continue;
                }
                match tokio::time::timeout(
                    Duration::from_secs(30),
                    destination.send_link_resource(link_id, payload, false),
                )
                .await
                {
                    Ok(Ok(_)) => {}
                    Ok(Err(error)) => {
                        tracing::warn!(
                            link = %hex::encode(link_id),
                            %error,
                            "RRC hub resource send failed"
                        );
                    }
                    Err(_) => {
                        tracing::warn!(
                            link = %hex::encode(link_id),
                            "RRC hub resource send timed out"
                        );
                    }
                }
            }
            HubAction::CloseLink { link_id } => {
                let _ = destination
                    .close_link(link_id, CloseReason::DestinationClosed, true)
                    .await;
            }
            HubAction::ReloadStore { link_id } => {
                let _store_guard = store_lock.lock().await;
                match RrcHubStore::load_strict(storage_dir) {
                    Ok(persisted) => {
                        if let Ok(mut core) = core.lock() {
                            core.apply_reloaded_store(persisted);
                            let mut extra = Vec::new();
                            core.emit_notice(
                                &mut extra,
                                link_id,
                                None,
                                "reloaded config and rooms",
                            );
                            let _ = core.take_persist_dirty();
                            for action in extra {
                                queue.push_front(action);
                            }
                        }
                    }
                    Err(error) => {
                        tracing::warn!(%error, "RRC hub reload rejected");
                        if let Ok(mut core) = core.lock() {
                            let mut extra = Vec::new();
                            core.emit_error(
                                &mut extra,
                                link_id,
                                None,
                                &format!("reload failed: {error}"),
                            );
                            for action in extra {
                                queue.push_front(action);
                            }
                        }
                    }
                }
            }
        }
    }
}

async fn persist_if_dirty(
    core: &Arc<StdMutex<RrcHubCore>>,
    storage_dir: &Path,
    store_lock: &Arc<tokio::sync::Mutex<()>>,
) -> Result<(), String> {
    let _store_guard = store_lock.lock().await;
    let snapshot = {
        let Ok(mut core) = core.lock() else {
            return Ok(());
        };
        if !core.take_persist_dirty() {
            return Ok(());
        }
        core.persisted_snapshot()
    };
    if let Err(error) = RrcHubStore::save(storage_dir, &snapshot) {
        if let Ok(mut core) = core.lock() {
            core.mark_persist_dirty();
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;
    use crate::stack::rrc_codec::{RrcWireEnvelope, hello_body, key, text_body};
    use ciborium::value::Value;
    use rns_runtime::link_session::{LinkSession, LinkSessionConfig, LinkSessionEvent};
    use rns_transport::actor::TransportActor;

    async fn next_rrc_packet(session: &mut LinkSession) -> RrcWireEnvelope {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            assert!(!remaining.is_zero(), "timed out waiting for RRC packet");
            match tokio::time::timeout(remaining, session.events.recv())
                .await
                .expect("session event timeout")
            {
                Some(LinkSessionEvent::Packet { data, .. }) => {
                    if let Ok(env) = RrcWireEnvelope::decode(&data) {
                        return env;
                    }
                }
                Some(_) => {}
                None => panic!("link session ended before packet"),
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn await_pending_stop_aborts_handle_on_timeout() {
        let dropped = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&dropped);
        let mut pending = Some(tokio::spawn(async move {
            struct Mark(Arc<AtomicBool>);
            impl Drop for Mark {
                fn drop(&mut self) {
                    self.0.store(true, Ordering::SeqCst);
                }
            }
            let _mark = Mark(flag);
            std::future::pending::<()>().await;
            Ok(())
        }));
        let result = await_pending_stop(&mut pending).await;
        assert_eq!(result, Err("RRC hub stop timed out".into()));
        assert!(pending.is_none());
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
        assert!(dropped.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn hub_runtime_handles_link_hello_join_and_message() {
        let temp = tempfile::tempdir().unwrap();
        let storage = temp.path().to_path_buf();
        let (actor, transport_tx) = TransportActor::new();
        let actor_task = tokio::spawn(actor.run());
        let (event_tx, _event_rx) = broadcast::channel(16);
        let persisted = Arc::new(tokio::sync::RwLock::new(
            crate::stack::persistence::PersistedState::default_empty(),
        ));
        let handle = RrcHubHandle::new(
            storage.clone(),
            storage.clone(),
            transport_tx.clone(),
            event_tx,
            persisted,
            Arc::new(tokio::sync::Mutex::new(())),
        );
        let mut config = RrcHubConfig {
            enabled: true,
            ..RrcHubConfig::default()
        };
        config.validate_and_normalize().unwrap();
        let status = handle
            .start(config, RrcHubRoomRegistry::new())
            .await
            .expect("hub start");
        assert!(status.running);
        let destination_hash = RrcHubHandle::destination_hash_for_identity(
            identity_apply::load_identity_from_path(&rrc_hub_identity_path(&storage))
                .unwrap()
                .hash,
        );
        let hub_identity =
            identity_apply::load_identity_from_path(&rrc_hub_identity_path(&storage)).unwrap();

        let client_identity = Identity::new();
        let client_hash = client_identity.hash;
        let mut session = LinkSession::connect(
            transport_tx.clone(),
            client_identity,
            LinkSessionConfig {
                destination_hash,
                remote_public_key: hub_identity.get_public_key(),
                hops: 1,
                establishment_timeout: Duration::from_secs(5),
                client_label: "rrc.hub.test".into(),
                identify: true,
                track_phy_stats: false,
                proof_strategy: rns_identity::destination::ProofStrategy::ProveNone,
                resource_dir: None,
                inbound_reassembly_limit: Some(MAX_RRC_HUB_REALTIME_RESOURCE_BYTES),
            },
        )
        .await
        .expect("connect session");

        let hello = make_server_envelope(
            msg_type::HELLO,
            client_hash,
            None,
            Some(hello_body("mesh-client-test", "1.0")),
            Some("tester"),
            None,
        );
        session
            .handle
            .send_packet(hello.encode().unwrap())
            .await
            .unwrap();
        let welcome = next_rrc_packet(&mut session).await;
        assert_eq!(welcome.msg_type(), Some(msg_type::WELCOME));

        let join =
            make_server_envelope(msg_type::JOIN, client_hash, Some("lobby"), None, None, None);
        session
            .handle
            .send_packet(join.encode().unwrap())
            .await
            .unwrap();
        let joined = loop {
            let packet = next_rrc_packet(&mut session).await;
            if packet.msg_type() == Some(msg_type::JOINED) {
                break packet;
            }
        };
        assert_eq!(joined.room_name(), Some("lobby"));

        let mut message = make_server_envelope(
            msg_type::MSG,
            client_hash,
            Some("lobby"),
            Some(text_body("hello from client")),
            Some("tester"),
            None,
        );
        message.fields.insert(key::V, Value::Integer(1.into()));
        message.fields.insert(70, Value::Text("ext".into()));
        session
            .handle
            .send_packet(message.encode().unwrap())
            .await
            .unwrap();
        let echoed = loop {
            let packet = next_rrc_packet(&mut session).await;
            if packet.msg_type() == Some(msg_type::MSG) {
                break packet;
            }
        };
        assert_eq!(echoed.room_name(), Some("lobby"));
        assert_eq!(
            echoed.fields.get(&key::SRC),
            Some(&Value::Bytes(client_hash.to_vec()))
        );
        assert_eq!(echoed.fields.get(&70), Some(&Value::Text("ext".into())));

        session.handle.close().await;
        handle.stop().await.unwrap();
        transport_tx.send(TransportMessage::Shutdown).await.unwrap();
        actor_task.await.unwrap();
    }

    /// Older RRC clients send unstamped link requests. With link-stamp
    /// enforcement on, the hub still accepts them because it announces cost 0.
    #[tokio::test]
    async fn hub_accepts_unstamped_link_when_stamp_enforcement_is_on() {
        struct RestoreStampPolicy(rns_transport::stamps::StampPolicy);
        impl Drop for RestoreStampPolicy {
            fn drop(&mut self) {
                rns_runtime::destination_stamper::configure(self.0.clone(), None);
            }
        }

        let previous = rns_runtime::destination_stamper::policy();
        let _restore = RestoreStampPolicy(previous);
        let enforcing = rns_transport::stamps::StampPolicy {
            stamp_destinations: false,
            stamp_lrs: false,
            always_stamp_lrs: false,
            stamps_enforced: true,
            lr_stamps_enforced: true,
            ..rns_transport::stamps::StampPolicy::default()
        };
        rns_runtime::destination_stamper::configure(enforcing.clone(), None);

        let temp = tempfile::tempdir().unwrap();
        let storage = temp.path().to_path_buf();
        let (actor, transport_tx) = TransportActor::new();
        let actor_task = tokio::spawn(actor.run());
        transport_tx
            .send(TransportMessage::SetStampPolicy { policy: enforcing })
            .await
            .unwrap();
        let (event_tx, _event_rx) = broadcast::channel(16);
        let persisted = Arc::new(tokio::sync::RwLock::new(
            crate::stack::persistence::PersistedState::default_empty(),
        ));
        let handle = RrcHubHandle::new(
            storage.clone(),
            storage.clone(),
            transport_tx.clone(),
            event_tx,
            persisted,
            Arc::new(tokio::sync::Mutex::new(())),
        );
        let mut config = RrcHubConfig {
            enabled: true,
            announce_on_start: false,
            ..RrcHubConfig::default()
        };
        config.validate_and_normalize().unwrap();
        handle
            .start(config, RrcHubRoomRegistry::new())
            .await
            .expect("hub start");
        let destination_hash = RrcHubHandle::destination_hash_for_identity(
            identity_apply::load_identity_from_path(&rrc_hub_identity_path(&storage))
                .unwrap()
                .hash,
        );
        let hub_identity =
            identity_apply::load_identity_from_path(&rrc_hub_identity_path(&storage)).unwrap();

        let session = LinkSession::connect(
            transport_tx.clone(),
            Identity::new(),
            LinkSessionConfig {
                destination_hash,
                remote_public_key: hub_identity.get_public_key(),
                hops: 1,
                establishment_timeout: Duration::from_secs(5),
                client_label: "rrc.hub.unstamped".into(),
                identify: true,
                track_phy_stats: false,
                proof_strategy: rns_identity::destination::ProofStrategy::ProveNone,
                resource_dir: None,
                inbound_reassembly_limit: Some(MAX_RRC_HUB_REALTIME_RESOURCE_BYTES),
            },
        )
        .await;
        assert!(
            session.is_ok(),
            "unstamped client should link to the hub: {:?}",
            session.err()
        );

        if let Ok(session) = session {
            session.handle.close().await;
        }
        handle.stop().await.unwrap();
        transport_tx.send(TransportMessage::Shutdown).await.unwrap();
        actor_task.await.unwrap();
    }

    #[tokio::test]
    async fn hosted_hub_registers_self_and_local_client_can_connect() {
        let temp = tempfile::tempdir().unwrap();
        let storage = temp.path().to_path_buf();
        let (actor, transport_tx) = TransportActor::new();
        let actor_task = tokio::spawn(actor.run());
        let (event_tx, _event_rx) = broadcast::channel(16);
        let persisted = Arc::new(tokio::sync::RwLock::new(
            crate::stack::persistence::PersistedState::default_empty(),
        ));
        let handle = RrcHubHandle::new(
            storage.clone(),
            storage.clone(),
            transport_tx.clone(),
            event_tx.clone(),
            persisted.clone(),
            Arc::new(tokio::sync::Mutex::new(())),
        );
        let config = RrcHubConfig {
            enabled: true,
            hub_name: "Self Hub".into(),
            announce_on_start: true,
            ..RrcHubConfig::default()
        };
        let status = handle
            .start(config, RrcHubRoomRegistry::new())
            .await
            .expect("hub start");
        let dest_hash = RrcHubHandle::destination_hash_for_identity(
            identity_apply::load_identity_from_path(&rrc_hub_identity_path(&storage))
                .unwrap()
                .hash,
        );
        assert_eq!(
            status.destination_hash.as_deref(),
            Some(hex::encode(dest_hash).as_str())
        );

        let rows = persisted.read().await.rrc_hubs.clone();
        let row = rows
            .iter()
            .find(|hub| hub.destination_hash == hex::encode(dest_hash))
            .expect("self hub row in discovery state");
        assert_eq!(row.display_name.as_deref(), Some("Self Hub"));
        assert_eq!(row.source, "discovered");
        assert_eq!(row.hops, Some(0));

        let hub_identity =
            identity_apply::load_identity_from_path(&rrc_hub_identity_path(&storage)).unwrap();
        let client = crate::stack::rrc_session::RrcSessionManager::spawn(
            transport_tx.clone(),
            Identity::new(),
            event_tx,
        );
        let result = tokio::time::timeout(
            Duration::from_secs(10),
            client.connect_local(
                dest_hash,
                hex::encode(dest_hash),
                hub_identity.get_public_key(),
                "tester".into(),
            ),
        )
        .await;
        assert!(
            matches!(result, Ok(Ok(()))),
            "local client connect result: {result:?}"
        );
        client.disconnect(None).await;
        handle.stop().await.unwrap();
        transport_tx.send(TransportMessage::Shutdown).await.unwrap();
        actor_task.await.unwrap();
    }

    #[test]
    fn interrupted_identity_rotation_restores_previous_identity() {
        let temp = tempfile::tempdir().unwrap();
        let storage = temp.path().to_path_buf();
        let (transport_tx, _transport_rx) = mpsc::channel(8);
        let (event_tx, _event_rx) = broadcast::channel(8);
        let persisted = Arc::new(tokio::sync::RwLock::new(
            crate::stack::persistence::PersistedState::default_empty(),
        ));
        let handle = RrcHubHandle::new(
            storage.clone(),
            storage.clone(),
            transport_tx,
            event_tx,
            persisted,
            Arc::new(tokio::sync::Mutex::new(())),
        );
        let old_identity = Identity::new();
        let new_identity = Identity::new();
        new_identity
            .to_file(&rrc_hub_identity_path(&storage))
            .unwrap();
        old_identity
            .to_file(&storage.join("rrc_hub_identity.rollback"))
            .unwrap();
        handle.recover_interrupted_identity_rotation().unwrap();
        let restored =
            identity_apply::load_identity_from_path(&rrc_hub_identity_path(&storage)).unwrap();
        assert_eq!(restored.hash, old_identity.hash);
        assert!(!storage.join("rrc_hub_identity.rollback").exists());
    }

    #[tokio::test]
    async fn start_waits_for_a_cancelled_stop_before_replacing_the_hub() {
        let temp = tempfile::tempdir().unwrap();
        let storage = temp.path().to_path_buf();
        let (actor, transport_tx) = TransportActor::new();
        let actor_task = tokio::spawn(actor.run());
        let (event_tx, _event_rx) = broadcast::channel(16);
        let persisted = Arc::new(tokio::sync::RwLock::new(
            crate::stack::persistence::PersistedState::default_empty(),
        ));
        let handle = Arc::new(RrcHubHandle::new(
            storage.clone(),
            storage.clone(),
            transport_tx.clone(),
            event_tx,
            persisted,
            Arc::new(tokio::sync::Mutex::new(())),
        ));
        let config = RrcHubConfig {
            enabled: true,
            ..RrcHubConfig::default()
        };
        handle
            .start(config.clone(), RrcHubRoomRegistry::new())
            .await
            .expect("hub start");

        let stop_handle = Arc::clone(&handle);
        let stop_task = tokio::spawn(async move { stop_handle.stop().await });
        tokio::task::yield_now().await;
        stop_task.abort();
        let _ = stop_task.await;

        let status = handle
            .start(config, RrcHubRoomRegistry::new())
            .await
            .expect("restart after cancelled stop");
        assert!(status.running);
        handle.stop().await.unwrap();
        transport_tx.send(TransportMessage::Shutdown).await.unwrap();
        actor_task.await.unwrap();
    }
}
