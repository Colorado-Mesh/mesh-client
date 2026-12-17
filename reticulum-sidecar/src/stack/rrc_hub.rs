//! Live RRC hub runtime: inbound `rrc.hub` destination, Link events, resources,
//! announce/ping/prune timers, and dedicated hub identity lifecycle.

use std::collections::VecDeque;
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
    task: JoinHandle<()>,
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
    lifecycle: tokio::sync::Mutex<()>,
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
    ) -> Self {
        Self {
            config_dir,
            storage_dir,
            transport_tx,
            event_tx,
            persisted,
            lifecycle: tokio::sync::Mutex::new(()),
            inner: tokio::sync::Mutex::new(None),
            last_error: StdMutex::new(None),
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
        mut config: RrcHubConfig,
        registry: RrcHubRoomRegistry,
    ) -> Result<RrcHubStatus, String> {
        let _lifecycle = self.lifecycle.lock().await;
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
        let core = Arc::new(StdMutex::new(RrcHubCore::new(
            config,
            registry,
            hub_identity_hash,
            started_monotonic,
            started_wall_unix,
        )));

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
            link_cost: None,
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
                            core.on_link_established(link_id, Instant::now());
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
                        if let Some((data, link_id)) = packet
                            && let Ok(mut core) = core.lock()
                        {
                            actions = core.on_packet(link_id, &data, Instant::now());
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
                    execute_actions(&mut actions, &core, &destination, &storage_dir).await;
                }
                persist_if_dirty(&core, &storage_dir);
                if announce_requested && let Err(error) = announce_hub(&core, &destination).await {
                    tracing::warn!(%error, "RRC hub periodic announce failed");
                }
            }
            let _ = registration.close().await;
            tracing::info!(hub = %task_hub_name, "RRC hub runtime stopped");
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
        let running = self.inner.lock().await.take();
        let Some(running) = running else {
            return Ok(());
        };
        let _ = running.stop_tx.send(true);
        let abort = running.task.abort_handle();
        if tokio::time::timeout(Duration::from_secs(5), running.task)
            .await
            .is_err()
        {
            abort.abort();
            self.set_last_error(Some("RRC hub stop timed out".into()));
            tracing::warn!("RRC hub runtime stop timed out; task aborted");
        }
        let msg = serde_json::json!({
            "type": "rrc.host.stopped",
            "payload": {}
        });
        let _ = self.event_tx.send(msg.to_string());
        Ok(())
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

    pub async fn upsert_room(&self, name: &str, cfg: RrcHubRoomConfig) -> Result<(), String> {
        let inner = self.inner.lock().await;
        if let Some(running) = inner.as_ref() {
            let mut core = running
                .core
                .lock()
                .map_err(|_| "RRC hub state lock poisoned".to_string())?;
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
        {
            let _lifecycle = self.lifecycle.lock().await;
            if !self.is_running().await {
                return Err("RRC hub is not running".into());
            }
            let running = self.inner.lock().await.take();
            if let Some(running) = running {
                let _ = running.stop_tx.send(true);
                let abort = running.task.abort_handle();
                if tokio::time::timeout(Duration::from_secs(5), running.task)
                    .await
                    .is_err()
                {
                    abort.abort();
                }
            }
            let path = rrc_hub_identity_path(&self.storage_dir);
            if path.exists() {
                std::fs::remove_file(&path).map_err(|e| format!("remove RRC hub identity: {e}"))?;
            }
        }
        self.start(config, registry).await
    }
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
                let persisted = RrcHubStore::load(storage_dir);
                if let Ok(mut core) = core.lock() {
                    core.apply_reloaded_store(persisted);
                    let mut extra = Vec::new();
                    core.emit_notice(&mut extra, link_id, None, "reloaded config and rooms");
                    let _ = core.take_persist_dirty();
                    for action in extra {
                        queue.push_front(action);
                    }
                }
            }
        }
    }
}

fn persist_if_dirty(core: &Arc<StdMutex<RrcHubCore>>, storage_dir: &Path) {
    let snapshot = {
        let Ok(mut core) = core.lock() else {
            return;
        };
        if !core.take_persist_dirty() {
            return;
        }
        core.persisted_snapshot()
    };
    if let Err(error) = RrcHubStore::save(storage_dir, &snapshot) {
        tracing::warn!(%error, "RRC hub state persist failed");
    }
}

#[cfg(test)]
mod tests {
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
}
