//! Live propagation node serving and sync against remote propagation nodes.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use lxmf_core::admission::{
    AdmissionError, AdmissionRecord, DownloadAdmissionOutcome, DownloadedPropagationMessage,
    DurableAdmissionBackend, DurableAdmissionReceipt, DurableDisposition, SuppressionReason,
};
use lxmf_core::message::LxMessage;
use lxmf_core::peer::OutboundOfferPolicy;
use lxmf_core::propagation_client::{PropagationClient, PropagationClientState};
use lxmf_core::propagation_node::{GetRequestAction, PropagationNode, PropagationNodeConfig};
use lxmf_core::propagation_sync::{
    PeerSync, PeerSyncContext, PeerSyncEvent, PeerSyncHandle, PeerSyncTerminalResult,
    PeerSyncTerminalState,
};
use lxmf_core::router::LxmRouter;
use lxmf_core::types::PropagationTransientId;
use rns_identity::destination::Destination;
use rns_identity::identity::Identity;
#[cfg(test)]
use rns_link::stamp::LinkRequestStamper;
use rns_transport::messages::TransportMessage;
use tokio::sync::{Notify, mpsc};

use super::propagation_download::{
    ClientDownloadPoll, decode_downloaded_propagated_blob,
    decode_downloaded_propagated_blob_checked, propagation_transient_id,
};

/// Completed host-peer peering PoW (stamp, value) awaiting apply onto `LxmPeer`.
type PeeringKeyResult = ([u8; 16], [u8; 32], f64);

/// Cap concurrent host-peer peering-key PoW jobs (CPU-heavy stamp generation).
const MAX_PEERING_KEY_JOBS: usize = 8;

/// Cap persisted client `/get` have-ids (transient IDs already retrieved).
/// Bound growth on long-lived stacks while covering multi-PN re-sync.
const CLIENT_HAVE_ID_CAP: usize = 8192;

/// Most announced link cost the sidecar will open a link for. Runtime Links grind
/// the destination's announced cost on their own task until `lr_stamp_timeout`
/// (15 s by default); a node may announce up to 40. LXMF announces 3.25, and 12.5
/// is the default `lr_cost`. A node announcing more is refused before the grind
/// starts, including autopeer `/offer` and automatic PN deposits, instead of
/// burning CPUs until timeout.
pub(crate) const MAX_GROUND_LINK_COST: f64 = 12.5;

/// True when the destination announced a link cost above [`MAX_GROUND_LINK_COST`].
/// Unknown or unrecalled costs stay allowed; runtime then stamps at `lr_cost`.
pub(crate) fn announced_link_cost_over_budget(
    transport_tx: &mpsc::Sender<TransportMessage>,
    dest: [u8; 16],
) -> bool {
    let Some(cost) = recall_announced_link_cost(transport_tx, dest) else {
        return false;
    };
    if cost.is_nan() || cost > MAX_GROUND_LINK_COST {
        tracing::info!(
            destination = %hex::encode(dest),
            cost,
            "link refused: announced link cost above what the sidecar grinds"
        );
        return true;
    }
    false
}

fn recall_announced_link_cost(
    transport_tx: &mpsc::Sender<TransportMessage>,
    dest: [u8; 16],
) -> Option<f64> {
    let handle = tokio::runtime::Handle::try_current().ok()?;
    if handle.runtime_flavor() != tokio::runtime::RuntimeFlavor::MultiThread {
        return None;
    }
    let transport_tx = transport_tx.clone();
    tokio::task::block_in_place(|| {
        handle.block_on(rns_runtime::link_stamp::recall_link_cost(
            &transport_tx,
            dest,
        ))
    })
}

/// Test helper for the former sidecar LXMF stamper cap. Runtime Links now stamp
/// from the destination's announced cost on their own task.
#[cfg(test)]
pub(crate) fn link_request_stamper(
    transport_tx: mpsc::Sender<TransportMessage>,
) -> LinkRequestStamper {
    let mut stamper = LinkRequestStamper::new(
        rns_runtime::link_stamp::link_stamp_policy(),
        Arc::new(move |destination_hash: &[u8; 16]| {
            let handle = tokio::runtime::Handle::try_current().ok()?;
            if handle.runtime_flavor() != tokio::runtime::RuntimeFlavor::MultiThread {
                return None;
            }
            let destination_hash = *destination_hash;
            let cost = tokio::task::block_in_place(|| {
                handle.block_on(rns_runtime::link_stamp::recall_link_cost(
                    &transport_tx,
                    destination_hash,
                ))
            })?;
            if cost.is_nan() || cost > MAX_GROUND_LINK_COST {
                tracing::info!(
                    destination = %hex::encode(destination_hash),
                    cost,
                    "link request left unstamped: announced link cost above what the sidecar grinds"
                );
                // A zero cost leaves the request unstamped (`LinkStampPolicy::request_cost`).
                return Some(0.0);
            }
            Some(cost)
        }),
    );
    stamper.link_mtu_discovery = rns_runtime::link_stamp::link_mtu_discovery();
    stamper
}

/// On-disk filename under the propagation storage dir for client have-ids.
const CLIENT_RETRIEVED_IDS_FILE: &str = "client_retrieved_transient_ids.json";

/// Per-run accumulation of admitted client-download mail (see `PropagationBridge::poll_client_download`).
#[derive(Default)]
struct ClientDownloadAccum {
    messages: Vec<LxMessage>,
    listed: usize,
    downloaded: usize,
}

/// Durable backend for a client-download admission: persists the transient id into the sidecar's
/// have-id file before the receipt (and therefore remote purge authority) is issued. The decoded
/// message is handed to Chat by the sidecar delivery callback; the renderer owns its own SQLite
/// persistence, so this file is the sidecar-side durable effect.
struct HaveIdAdmission<'a> {
    lock: &'a Mutex<()>,
    path: &'a Path,
    record: AdmissionRecord,
}

impl DurableAdmissionBackend for HaveIdAdmission<'_> {
    fn commit(self) -> Result<AdmissionRecord, AdmissionError> {
        if merge_persist_client_have_ids(self.lock, self.path, &[self.record.scope.transient_id]) {
            Ok(self.record)
        } else {
            Err(AdmissionError::NotCommitted(
                "client have-id persist failed".into(),
            ))
        }
    }
}

/// How a `local-prop` Sync request is answered, decided without the node lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LocalInboxSync {
    /// The messagestore has loaded: drain our mail now.
    DrainNow,
    /// The messagestore is still loading and holds the node. `queue_drain` is true for
    /// the first such answer only: that caller queues one drain for when the load ends.
    Loading { queue_drain: bool },
}

/// Result of restarting a client `/get` after establish failover.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FailoverRestart {
    /// The download restarted on the new route.
    Restarted,
    /// The client was idle and unchanged, but refused to start.
    StartFailed,
    /// Someone aborted or started the client while failover waited for a path
    /// (a cancel, a newer Sync, or a silent retrieve): it is no longer ours.
    Refused,
}

/// Sidecar-owned peer `/offer` attempt. rsLXMF 1.6.1 `PeerSync` runs the Link
/// itself; this wrapper keeps UI progress and cancel semantics.
struct PeerSyncSession {
    handle: Option<PeerSyncHandle>,
    phase: PeerSyncPhase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PeerSyncPhase {
    Idle,
    Establishing,
    Established,
    OfferAnswered,
    Transferring,
    Complete,
}

pub struct PropagationBridge {
    transport_tx: mpsc::Sender<TransportMessage>,
    local_dest_hash: [u8; 16],
    local_node: Arc<Mutex<PropagationNode>>,
    sync: Mutex<PeerSyncSession>,
    /// Client `/get` pull for retrieving our own store-and-forward mail from a
    /// remote PN into Chat (Python `request_messages_from_propagation_node`).
    /// Distinct from `sync`, which is the `/offer` peer-replication path.
    client: Mutex<PropagationClient>,
    /// Persisted have-ids so the next `/get` (any PN) reports haves and does not
    /// re-download mail we already retrieved (Python local_messages parity).
    client_have_path: PathBuf,
    /// Serializes load→merge→atomic write for [`Self::client_have_path`].
    client_have_lock: Mutex<()>,
    /// Decoded mail accumulated across admission cycles of one client `/get` run (LXMF 1.4
    /// downloads can span several chunk/purge cycles); drained on the terminal poll.
    client_download_acc: Mutex<ClientDownloadAccum>,
    /// Bumped under the `client` lock on every client download start and abort, so an
    /// establish failover can tell whether anyone used the client while it waited for a path.
    client_download_epoch: AtomicU64,
    /// Local identity clone used to decrypt downloaded propagated blobs.
    identity: Identity,
    local_serving: AtomicBool,
    /// Last successfully observed `(count, bytes)` from [`Self::local_stats`].
    /// Used when `local_node` is held by messagestore load / drain so HTTP list
    /// paths never block on that mutex (cold-start proxy timeouts).
    cached_local_stats: Mutex<(usize, usize)>,
    /// Terminal result of background `load_messagestore_from_disk` (`None` while in flight).
    messagestore_result: Mutex<Option<Result<(), String>>>,
    messagestore_notify: Notify,
    /// Set once a `local-prop` Sync during the load has queued the post-load drain.
    local_drain_after_load_queued: AtomicBool,
    /// `local-prop` mail handed to Chat but not yet confirmed by the app: message id to the
    /// transient ids it is stored under. It stays in the store until
    /// [`Self::acknowledge_local_inbox`], so a process that dies first loses nothing.
    local_inbox_pending: Mutex<HashMap<[u8; 32], HashSet<PropagationTransientId>>>,
    /// A take left mail in the store because the pending cap was full. Cleared when an
    /// acknowledge frees a slot and asks maintenance for another drain.
    local_inbox_withheld: AtomicBool,
    /// Ack freed a pending slot. Separate from host-ingress drain requests so delivery
    /// resumes even when local hosting is off.
    local_inbox_continuation: AtomicBool,
    /// Message ids the app confirmed recently, so a copy taken later is retired at once.
    local_inbox_confirmed: Mutex<RecentMessageIds>,
    /// Serializes sync-run generation changes with emitter cancel / pin / event side effects.
    sync_lifecycle: Mutex<()>,
    /// Sticky offer failure label (rsLXMF tip keeps terminal state on the task, not these fields).
    last_offer_error: Mutex<Option<&'static str>>,
    /// Sticky establish failure label for UI / offer-probe.
    last_establish_error: Mutex<Option<&'static str>>,
    /// Sticky success/failure after Complete/Failed collapses to Idle.
    last_finished_ok: Mutex<Option<bool>>,
    /// Peak sync progress seen before tip collapses Complete/Failed → Idle.
    peak_progress: Mutex<f64>,
    /// In-flight peering-key PoW jobs for local-host outbound peer sync.
    peering_key_jobs: Mutex<HashSet<[u8; 16]>>,
    peering_key_results: Mutex<Vec<PeeringKeyResult>>,
    /// Set when inbound peer Resource accept should drain our inbox into Chat.
    inbox_drain_requested: AtomicBool,
    /// After host peer `/offer` Completes, `/get` this peer for our mail (sequenced).
    pending_post_peer_get: Mutex<Option<[u8; 16]>>,
}

impl PropagationBridge {
    pub fn new(
        transport_tx: mpsc::Sender<TransportMessage>,
        local_dest_hash: [u8; 16],
        storage_dir: PathBuf,
        identity: &Identity,
        policy: &super::pn_hosting_policy::PnHostingPolicy,
    ) -> Result<Self, String> {
        // LXMF 1.4 relay store v2: `storage_dir` is the *legacy/base* path owned by the node. A
        // new store initializes only when that path is truly absent, so create the parent only.
        // The client have-ids file therefore lives beside (not inside) the node's store path.
        let store_parent = storage_dir
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        std::fs::create_dir_all(&store_parent).map_err(|e| e.to_string())?;
        let client_have_path = store_parent.join(CLIENT_RETRIEVED_IDS_FILE);
        adopt_legacy_client_have_ids(&storage_dir, &client_have_path);
        let node_config = PropagationNodeConfig {
            max_storage: policy.message_storage_limit_bytes(),
            max_message_age: lxmf_core::constants::MESSAGE_EXPIRY,
            min_stamp_cost: f64::from(policy.min_stamp_cost()),
            peering_cost: f64::from(policy.peering_cost),
            max_message_size: policy.propagation_limit_kb.saturating_mul(1024),
            max_offer_size: policy.sync_limit_kb.saturating_mul(1000),
        };
        // Defer messagestore scan — large local PN stores can take many seconds and must
        // not gate TCP/LXMF/RRC live attach. New writes still go to `storage_dir`.
        let local_node = Arc::new(Mutex::new(open_propagation_node(
            node_config,
            local_dest_hash,
            storage_dir,
        )?));
        if identity.get_signing_key().is_none() {
            return Err("propagation sync: identity has no signing key".to_string());
        }
        // Client `/get` pull uses the same identity to identify on the PN link
        // and to decrypt downloaded blobs addressed to our `lxmf.delivery` hash.
        // Runtime Links stamp their own requests from the destination's announced cost.
        let mut client = PropagationClient::new(transport_tx.clone(), identity.clone());
        // Seed have-ids before any remote `/get` so Auto cascading across PNs
        // reports haves instead of re-downloading the same transient IDs.
        let seeded = load_client_have_ids(&client_have_path);
        for tid in &seeded {
            client.add_local_message(*tid);
        }
        if !seeded.is_empty() {
            tracing::info!(
                target: "propagation-retrieve",
                count = seeded.len(),
                "seeded client /get have-ids from disk"
            );
        }
        Ok(Self {
            transport_tx,
            local_dest_hash,
            local_node,
            sync: Mutex::new(PeerSyncSession {
                handle: None,
                phase: PeerSyncPhase::Idle,
            }),
            client: Mutex::new(client),
            client_have_path,
            client_have_lock: Mutex::new(()),
            client_download_acc: Mutex::new(ClientDownloadAccum::default()),
            client_download_epoch: AtomicU64::new(0),
            identity: identity.clone(),
            local_serving: AtomicBool::new(false),
            cached_local_stats: Mutex::new((0, 0)),
            messagestore_result: Mutex::new(None),
            messagestore_notify: Notify::new(),
            local_drain_after_load_queued: AtomicBool::new(false),
            local_inbox_pending: Mutex::new(HashMap::new()),
            local_inbox_withheld: AtomicBool::new(false),
            local_inbox_continuation: AtomicBool::new(false),
            local_inbox_confirmed: Mutex::new(RecentMessageIds::default()),
            sync_lifecycle: Mutex::new(()),
            last_offer_error: Mutex::new(None),
            last_establish_error: Mutex::new(None),
            last_finished_ok: Mutex::new(None),
            peak_progress: Mutex::new(0.0),
            peering_key_jobs: Mutex::new(HashSet::new()),
            peering_key_results: Mutex::new(Vec::new()),
            inbox_drain_requested: AtomicBool::new(false),
            pending_post_peer_get: Mutex::new(None),
        })
    }

    /// Ask maintenance to drain our `lxmf.delivery` mail from the local PN store into Chat.
    pub fn request_inbox_drain(&self) {
        self.inbox_drain_requested.store(true, Ordering::SeqCst);
    }

    /// Consume a pending inbox-drain request (coalesced; one drain per take).
    pub fn take_inbox_drain_request(&self) -> bool {
        self.inbox_drain_requested.swap(false, Ordering::SeqCst)
    }

    /// Ask maintenance to drain mail that an ack made room for. Not gated on hosting.
    pub fn request_local_inbox_continuation(&self) {
        self.local_inbox_continuation.store(true, Ordering::SeqCst);
    }

    /// Consume an ack-driven continuation (coalesced).
    pub fn take_local_inbox_continuation(&self) -> bool {
        self.local_inbox_continuation.swap(false, Ordering::SeqCst)
    }

    /// Queue a silent client `/get` against `peer_hash` after host peer `/offer` Completes.
    pub fn queue_post_peer_get(&self, peer_hash: [u8; 16]) {
        if let Ok(mut slot) = self.pending_post_peer_get.lock() {
            *slot = Some(peer_hash);
        }
    }

    /// Take a queued post-peer `/get` target when the client is idle.
    pub fn take_pending_post_peer_get(&self) -> Option<[u8; 16]> {
        if self.client_download_active() {
            return None;
        }
        self.pending_post_peer_get
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
    }

    /// Drop a queued post-peer `/get` (user Sync cancel / supersession).
    pub fn clear_pending_post_peer_get(&self) {
        if let Ok(mut slot) = self.pending_post_peer_get.lock() {
            *slot = None;
        }
    }

    /// Load historical PN messages off the live-ready path (spawn_blocking).
    pub fn spawn_messagestore_load(self: &Arc<Self>) {
        let this = Arc::clone(self);
        let node = Arc::clone(&self.local_node);
        tokio::spawn(async move {
            let load_started = Instant::now();
            let result = tokio::task::spawn_blocking(move || {
                let mut guard = node
                    .lock()
                    .map_err(|e| format!("propagation node lock poisoned: {e}"))?;
                guard
                    .load_messagestore_from_disk()
                    .map_err(|e| e.to_string())?;
                Ok::<(), String>(())
            })
            .await;
            let terminal = match result {
                Ok(Ok(())) => {
                    tracing::info!(
                        elapsed_ms = load_started.elapsed().as_millis() as u64,
                        "propagation messagestore loaded in background"
                    );
                    Ok(())
                }
                Ok(Err(e)) => {
                    tracing::warn!(error = %e, "background propagation messagestore load failed");
                    Err(e)
                }
                Err(e) => {
                    let msg = format!("background propagation messagestore load join failed: {e}");
                    tracing::warn!(error = %e, "background propagation messagestore load join failed");
                    Err(msg)
                }
            };
            if let Ok(mut slot) = this.messagestore_result.lock() {
                *slot = Some(terminal);
            }
            this.messagestore_notify.notify_waiters();
        });
    }

    /// True while the background messagestore load has not produced a terminal result.
    /// Non-blocking counterpart of [`Self::wait_messagestore_loaded`] for status reads.
    pub fn messagestore_load_pending(&self) -> bool {
        self.messagestore_result
            .lock()
            .map(|guard| guard.is_none())
            .unwrap_or(true)
    }

    /// Wait until background messagestore load has finished; returns the stored terminal result.
    pub async fn wait_messagestore_loaded(&self) -> Result<(), String> {
        loop {
            if let Ok(guard) = self.messagestore_result.lock()
                && let Some(result) = guard.as_ref()
            {
                return result.clone();
            }
            let notified = self.messagestore_notify.notified();
            if let Ok(guard) = self.messagestore_result.lock()
                && let Some(result) = guard.as_ref()
            {
                return result.clone();
            }
            notified.await;
        }
    }

    /// Answer a `local-prop` Sync without touching the node lock, which the background
    /// messagestore load holds for its whole scan (minutes on a large store).
    pub(crate) fn begin_local_inbox_sync(&self) -> LocalInboxSync {
        if !self.messagestore_load_pending() {
            return LocalInboxSync::DrainNow;
        }
        let first = !self
            .local_drain_after_load_queued
            .swap(true, Ordering::SeqCst);
        LocalInboxSync::Loading { queue_drain: first }
    }

    /// Wait for the background messagestore load before a queued `local-prop` drain.
    /// False when the load failed; our mail then stays in the store.
    pub(crate) async fn local_inbox_ready_after_load(&self) -> bool {
        match self.wait_messagestore_loaded().await {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(
                    target: "propagation-retrieve",
                    error = %error,
                    "local-prop inbox drain skipped: messagestore load failed"
                );
                false
            }
        }
    }

    /// Test hook: stand in for a messagestore load that is still running (`None`) or has
    /// just finished (`Some`), as `spawn_messagestore_load` records it.
    #[cfg(test)]
    pub(crate) fn set_messagestore_load_result_for_test(&self, result: Option<Result<(), String>>) {
        let finished = result.is_some();
        if let Ok(mut slot) = self.messagestore_result.lock() {
            *slot = result;
        }
        if finished {
            self.messagestore_notify.notify_waiters();
        }
    }

    /// Test hook: put one message addressed to this identity into the local store.
    #[cfg(test)]
    pub(crate) fn deposit_own_mail_for_test(&self, text: &str) -> [u8; 32] {
        let blob = super::propagation_download::build_client_download_blob(
            &Identity::new(),
            &self.identity,
            text,
        );
        let message_id =
            super::propagation_download::decode_downloaded_propagated_blob(&self.identity, &blob)
                .expect("our own mail decodes")
                .message_id();
        let mut node = self.local_node.lock().expect("node lock");
        assert!(super::propagation_download::deposit_client_blob_for_test(
            &mut node, &blob
        ));
        message_id
    }

    /// Test hook: how many taken messages wait for the app's confirmation.
    #[cfg(test)]
    pub(crate) fn local_inbox_pending_for_test(&self) -> usize {
        self.local_inbox_pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    /// Test hook: how many transient ids are recorded as retrieved on disk.
    #[cfg(test)]
    pub(crate) fn client_have_ids_for_test(&self) -> usize {
        load_client_have_ids(&self.client_have_path).len()
    }

    /// Test hook: how many of our messages the local store still lists, as the drain's
    /// first phase sees them (`None` while another holder has the node).
    #[cfg(test)]
    pub(crate) fn own_mail_listed_for_test(&self) -> Option<usize> {
        use rmpv::Value;
        let our_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&self.identity.hash));
        let list_req = Self::encode_value(&Value::Array(vec![Value::Nil, Value::Nil]));
        let action = {
            let mut node = self.local_node.try_lock().ok()?;
            node.handle_get_request(&list_req, &our_delivery)
        };
        Some(Self::decode_binary_array(&action.into_response()).len())
    }

    pub fn peering_key_job_inflight(&self, peer_hash: &[u8; 16]) -> bool {
        self.peering_key_jobs
            .lock()
            .map(|jobs| jobs.contains(peer_hash))
            .unwrap_or(false)
    }

    pub fn spawn_peering_key_job(
        self: &Arc<Self>,
        peer_hash: [u8; 16],
        peering_cost: f64,
        peer_identity_hash: [u8; 16],
        local_identity_hash: [u8; 16],
    ) {
        {
            let Ok(mut jobs) = self.peering_key_jobs.lock() else {
                return;
            };
            if jobs.len() >= MAX_PEERING_KEY_JOBS {
                return;
            }
            if !jobs.insert(peer_hash) {
                return;
            }
        }
        let bridge = Arc::clone(self);
        tokio::spawn(async move {
            let result = tokio::task::spawn_blocking(move || {
                let mut peering_id = Vec::with_capacity(32);
                peering_id.extend_from_slice(&peer_identity_hash);
                peering_id.extend_from_slice(&local_identity_hash);
                let ctl = rns_identity::stamps::StampControl::default();
                lxmf_core::stamper::generate_stamp(
                    &peering_id,
                    peering_cost,
                    lxmf_core::constants::STAMP_WORKBLOCK_EXPAND_ROUNDS_PEERING,
                    &ctl,
                )
                .ok()
                .flatten()
                .map(|(stamp, value)| (peer_hash, stamp, value))
            })
            .await
            .ok()
            .flatten();
            if let Ok(mut jobs) = bridge.peering_key_jobs.lock() {
                jobs.remove(&peer_hash);
            }
            if let Some(result) = result {
                if let Ok(mut slot) = bridge.peering_key_results.lock() {
                    slot.push(result);
                }
            } else {
                tracing::warn!(
                    target: "propagation-sync",
                    peer = %hex::encode(peer_hash),
                    peering_cost,
                    "host peer peering-key PoW failed"
                );
            }
        });
    }

    pub fn drain_peering_key_results(&self, router: &mut LxmRouter) {
        let results = self
            .peering_key_results
            .lock()
            .map(|mut slot| std::mem::take(&mut *slot))
            .unwrap_or_default();
        for (peer_hash, stamp, value) in results {
            if let Some(peer) = router.peers.get_mut(&peer_hash) {
                peer.peering_key = Some((stamp, value));
                tracing::info!(
                    target: "propagation-sync",
                    peer = %hex::encode(peer_hash),
                    value,
                    "host peer peering key ready"
                );
            }
        }
    }

    /// Map peer-sync phase to UI / probe progress (single source of truth).
    pub fn progress_for_phase(phase: PeerSyncPhase) -> f64 {
        match phase {
            PeerSyncPhase::Establishing => 10.0,
            PeerSyncPhase::Established => 15.0,
            PeerSyncPhase::OfferAnswered => 25.0,
            PeerSyncPhase::Transferring => 70.0,
            PeerSyncPhase::Complete => 100.0,
            PeerSyncPhase::Idle => 0.0,
        }
    }

    pub fn local_node(&self) -> Arc<Mutex<PropagationNode>> {
        self.local_node.clone()
    }

    pub fn local_dest_hash_hex(&self) -> String {
        hex::encode(self.local_dest_hash)
    }

    pub fn local_dest_hash_bytes(&self) -> [u8; 16] {
        self.local_dest_hash
    }

    pub fn set_local_serving(&self, enabled: bool, router: &mut LxmRouter) {
        self.local_serving.store(enabled, Ordering::SeqCst);
        router.set_propagation_enabled(enabled);
    }

    pub fn is_local_serving(&self) -> bool {
        self.local_serving.load(Ordering::SeqCst)
    }

    pub fn local_stats(&self) -> (usize, usize) {
        // Never block HTTP/list callers on messagestore load (or drain): a giant
        // Host store can hold `local_node` for many seconds and starve proxyGet.
        match self.local_node.try_lock() {
            Ok(node) => {
                let stats = (node.message_count(), node.total_size());
                if let Ok(mut cache) = self.cached_local_stats.lock() {
                    *cache = stats;
                }
                stats
            }
            Err(_) => self
                .cached_local_stats
                .lock()
                .map(|guard| *guard)
                .unwrap_or((0, 0)),
        }
    }

    fn clear_sticky_errors(&self) {
        if let Ok(mut slot) = self.last_offer_error.lock() {
            *slot = None;
        }
        if let Ok(mut slot) = self.last_establish_error.lock() {
            *slot = None;
        }
        if let Ok(mut slot) = self.last_finished_ok.lock() {
            *slot = None;
        }
        if let Ok(mut slot) = self.peak_progress.lock() {
            *slot = 0.0;
        }
    }

    #[cfg(test)]
    pub fn force_peak_progress_for_test(&self, progress: f64) {
        self.note_peak_progress(progress);
    }

    fn note_peak_progress(&self, progress: f64) {
        if progress <= 0.0 {
            return;
        }
        if let Ok(mut peak) = self.peak_progress.lock()
            && progress > *peak
        {
            *peak = progress;
        }
    }

    fn peer_sync_complete_outcome(outgoing: u64) -> &'static str {
        if outgoing > 0 { "transfer" } else { "have_all" }
    }

    fn apply_peer_sync_event(
        &self,
        session: &mut PeerSyncSession,
        event: PeerSyncEvent,
        peer_hash: Option<[u8; 16]>,
        handled_batches: &mut Vec<([u8; 16], Vec<PropagationTransientId>)>,
        terminal_result: &mut Option<PeerSyncTerminalResult>,
    ) {
        match event {
            PeerSyncEvent::Established { .. } => {
                session.phase = PeerSyncPhase::Established;
            }
            PeerSyncEvent::OfferAnswered => {
                session.phase = PeerSyncPhase::OfferAnswered;
            }
            PeerSyncEvent::Handled(ids) => {
                if matches!(
                    session.phase,
                    PeerSyncPhase::OfferAnswered | PeerSyncPhase::Transferring
                ) {
                    session.phase = PeerSyncPhase::Transferring;
                }
                if let Some(peer_hash) = peer_hash {
                    handled_batches.push((peer_hash, ids));
                }
            }
            PeerSyncEvent::Dropped(_) => {
                if matches!(
                    session.phase,
                    PeerSyncPhase::OfferAnswered | PeerSyncPhase::Transferring
                ) {
                    session.phase = PeerSyncPhase::Transferring;
                }
            }
            PeerSyncEvent::Terminal(result) => {
                session.phase = if matches!(result.state, PeerSyncTerminalState::Complete) {
                    PeerSyncPhase::Complete
                } else {
                    PeerSyncPhase::Idle
                };
                match result.state {
                    PeerSyncTerminalState::Throttled => {
                        if let Ok(mut slot) = self.last_offer_error.lock() {
                            *slot = Some("ErrorThrottled");
                        }
                    }
                    PeerSyncTerminalState::NoAccess => {
                        if let Ok(mut slot) = self.last_offer_error.lock() {
                            *slot = Some("ErrorNoAccess");
                        }
                    }
                    PeerSyncTerminalState::NoPath => {
                        if let Ok(mut slot) = self.last_establish_error.lock() {
                            *slot = Some("NoPath");
                        }
                    }
                    PeerSyncTerminalState::Failed | PeerSyncTerminalState::Complete => {}
                }
                *terminal_result = Some(result);
            }
        }
        // Record this event's progress before a later event can replace the phase.
        self.note_peak_progress(Self::progress_for_phase(session.phase));
    }

    /// Peak progress observed for the current/last sync run (survives Idle collapse).
    pub fn last_peak_progress(&self) -> f64 {
        self.peak_progress.lock().map(|p| *p).unwrap_or(0.0)
    }

    fn stamp_terminal_failure_from_peak(&self, peak: f64) {
        // Tip collapses Complete/Failed → Idle in the same tick, so task.state after
        // take_terminal is always Idle (progress 0). Classify from peak instead.
        // Never invent "Unknown" (probe maps that to PROPAGATION_OFFER_UNSUPPORTED).
        // peak >= 25 (`/offer` answered): leave offer_error unset so probe can treat it as OK.
        if peak >= 25.0 {
            return;
        }
        if let Ok(mut slot) = self.last_establish_error.lock()
            && slot.is_none()
        {
            *slot = Some("NoLinkProof");
        }
    }

    #[allow(clippy::type_complexity)] // peering tuple: local_id, peer_id, cost, optional key
    pub fn start_sync(
        &self,
        remote_hash: [u8; 16],
        peering: Option<([u8; 16], [u8; 16], f64, Option<Vec<u8>>)>,
    ) -> bool {
        if let Ok(mut slot) = self.last_establish_error.lock() {
            *slot = None;
        }
        {
            let Ok(session) = self.sync.lock() else {
                return false;
            };
            if session.handle.is_some() {
                return false;
            }
        }
        if self.refuse_over_budget_link_cost(remote_hash) {
            return false;
        }
        let Ok(mut session) = self.sync.lock() else {
            return false;
        };
        if session.handle.is_some() {
            return false;
        }
        self.clear_sticky_errors();
        let mut policy = OutboundOfferPolicy::unrestricted(remote_hash);
        if let Some((_local_id, _peer_id, cost, key)) = peering {
            policy.peering_cost = cost;
            if let Some(k) = key {
                policy.peering_key = k;
            }
        }
        self.spawn_peer_sync(&mut session, policy)
    }

    /// Start outbound peer sync with a fully-built offer policy (local host peer loop).
    pub fn start_sync_with_policy(&self, policy: OutboundOfferPolicy) -> bool {
        if let Ok(mut slot) = self.last_establish_error.lock() {
            *slot = None;
        }
        {
            let Ok(session) = self.sync.lock() else {
                return false;
            };
            if session.handle.is_some() {
                return false;
            }
        }
        if self.refuse_over_budget_link_cost(policy.peer_hash) {
            return false;
        }
        let Ok(mut session) = self.sync.lock() else {
            return false;
        };
        if session.handle.is_some() {
            return false;
        }
        self.clear_sticky_errors();
        self.spawn_peer_sync(&mut session, policy)
    }

    /// True when the destination announced a link cost above [`MAX_GROUND_LINK_COST`].
    /// Unknown or unrecalled costs stay allowed; runtime then stamps at `lr_cost`.
    fn refuse_over_budget_link_cost(&self, dest: [u8; 16]) -> bool {
        if !announced_link_cost_over_budget(&self.transport_tx, dest) {
            return false;
        }
        if let Ok(mut slot) = self.last_establish_error.lock() {
            *slot = Some("LinkCostTooHigh");
        }
        true
    }

    fn spawn_peer_sync(&self, session: &mut PeerSyncSession, policy: OutboundOfferPolicy) -> bool {
        if tokio::runtime::Handle::try_current().is_err() {
            return false;
        }
        let context = PeerSyncContext {
            transport_tx: self.transport_tx.clone(),
            identity: self.identity.clone(),
            propagation_node: self.local_node.clone(),
        };
        session.handle = Some(PeerSync::spawn(context, policy));
        session.phase = PeerSyncPhase::Establishing;
        true
    }

    pub fn cancel_sync(&self) {
        if let Ok(mut session) = self.sync.lock()
            && let Some(handle) = session.handle.take()
        {
            handle.cancel();
            session.phase = PeerSyncPhase::Idle;
        }
        // Offer-probe (and other mid-progress cancels after `/offer`) should not look
        // like sticky failure — peak ≥ 25 means the peer answered `/offer`.
        let peak = self.last_peak_progress();
        if let Ok(mut slot) = self.last_finished_ok.lock() {
            *slot = Some(peak >= 25.0);
        }
    }

    /// Share the Offline Inbox Link with propagated deposits (`DeliveryLinks`).
    pub fn client_link_slot(&self) -> Option<lxmf_core::propagation_link::PropagationLinkSlot> {
        self.client.lock().ok().map(|client| client.link_slot())
    }

    /// Start a client `/get` download of our own mail from `pn_hash`.
    ///
    /// This is the retrieval half of Sync (Python
    /// `request_messages_from_propagation_node`): list → get → purge over an
    /// `lxmf.propagation.client` link. `link_hops` scales Link establishment
    /// timeout (`ESTABLISHMENT_TIMEOUT_PER_HOP` × hops) — pass
    /// [`super::nomad_timeouts::propagation_link_initiator_hops`] for path-aware
    /// budgets. Returns false when a download is already in flight or the
    /// client refuses to start.
    pub fn start_client_download(&self, pn_hash: [u8; 16], link_hops: u8) -> bool {
        if let Ok(mut slot) = self.last_establish_error.lock() {
            *slot = None;
        }
        if self.refuse_over_budget_link_cost(pn_hash) {
            return false;
        }
        let Ok(mut client) = self.client.lock() else {
            return false;
        };
        self.start_client_download_locked(&mut client, pn_hash, link_hops)
    }

    /// Start under an already held `client` lock; bumps the download epoch.
    fn start_client_download_locked(
        &self,
        client: &mut PropagationClient,
        pn_hash: [u8; 16],
        link_hops: u8,
    ) -> bool {
        // Any start, even a refused one, may retarget the client (`set_propagation_node`).
        self.client_download_epoch.fetch_add(1, Ordering::SeqCst);
        client.set_propagation_node(pn_hash);
        let _ = link_hops;
        // `Some(0)` is every eligible message (`PR_ALL_MESSAGES`). Runtime Links
        // take establishment timeout from the path, so hop floors are unused.
        let started = client.start_download_with_limit(Some(0));
        // Only clear the accumulator after a successful start so a refused
        // start cannot drop mail already admitted (have-id persisted) but not
        // yet handed to the delivery callback.
        if started && let Ok(mut acc) = self.client_download_acc.lock() {
            *acc = ClientDownloadAccum::default();
        }
        started
    }

    /// Map client `/get` state to UI progress (user Sync is `/get`-primary).
    pub fn client_download_progress(&self) -> f64 {
        let Ok(client) = self.client.lock() else {
            return 0.0;
        };
        match client.state() {
            PropagationClientState::Idle
            | PropagationClientState::Failed
            | PropagationClientState::NoPath
            | PropagationClientState::LinkFailed
            | PropagationClientState::TransferFailed
            | PropagationClientState::NoIdentityReceived
            | PropagationClientState::NoAccess => 0.0,
            PropagationClientState::PathRequested => 5.0,
            PropagationClientState::LinkEstablishing => 10.0,
            PropagationClientState::LinkEstablished => Self::CLIENT_LINK_ESTABLISHED_PROGRESS,
            PropagationClientState::ListRequested => 40.0,
            PropagationClientState::GetRequested => 55.0,
            PropagationClientState::Receiving => 70.0,
            // LXMF 1.4: downloaded mail waits for local admission before purge.
            PropagationClientState::AwaitingAdmission => 80.0,
            PropagationClientState::PurgeRequested => 90.0,
            PropagationClientState::Complete | PropagationClientState::Partial => 100.0,
        }
    }

    /// True while the client `/get` state machine is mid-transfer.
    pub fn client_download_active(&self) -> bool {
        let Ok(client) = self.client.lock() else {
            return false;
        };
        let state = client.state();
        !matches!(
            state,
            PropagationClientState::Idle
                | PropagationClientState::Complete
                | PropagationClientState::Partial
        ) && !state.is_failure()
    }

    /// Cancel any in-flight client download (best-effort). Returns any mail
    /// already admitted this run (have-id persisted) so the caller can deliver
    /// it before discarding the transfer — those messages will not be offered
    /// again on a later `/get`. The next [`Self::start_client_download`]
    /// re-arms from Idle.
    pub fn cancel_client_download(&self) -> Vec<LxMessage> {
        self.abort_client_download_for_failover().0
    }

    /// Abort the client download, as [`Self::cancel_client_download`] does, and
    /// return the download epoch this abort produced. An establish failover
    /// passes it to [`Self::restart_client_download_if_unclaimed`] after its
    /// path wait, so a cancel or another start during that wait wins.
    pub(crate) fn abort_client_download_for_failover(&self) -> (Vec<LxMessage>, u64) {
        let epoch = match self.client.lock() {
            Ok(mut client) => {
                // Must abort mid-transfer states too — acknowledge_transfer only
                // clears Complete/Failed, which left cancelled Sync stuck in
                // LinkEstablishing/ListRequested and every later Sync as
                // PROPAGATION_RETRIEVE_BUSY (UI then falsely said "no PNs").
                client.cancel_download();
                self.client_download_epoch.fetch_add(1, Ordering::SeqCst) + 1
            }
            // A poisoned client never matches: the restart below refuses too.
            Err(_) => self.client_download_epoch.load(Ordering::SeqCst),
        };
        let messages = self
            .client_download_acc
            .lock()
            .map(|mut acc| std::mem::take(&mut *acc).messages)
            .unwrap_or_default();
        (messages, epoch)
    }

    /// Restart the client download after an establish failover's path wait, but
    /// only if nobody aborted or started the client since `epoch` (from
    /// [`Self::abort_client_download_for_failover`]). A user Cancel, a newer Sync,
    /// or a silent retrieve during the wait owns the client now; restarting would
    /// revive a cancelled download and turn the next Sync away as busy.
    pub(crate) fn restart_client_download_if_unclaimed(
        &self,
        pn_hash: [u8; 16],
        link_hops: u8,
        epoch: u64,
    ) -> FailoverRestart {
        let Ok(mut client) = self.client.lock() else {
            return FailoverRestart::Refused;
        };
        if self.client_download_epoch.load(Ordering::SeqCst) != epoch {
            return FailoverRestart::Refused;
        }
        // Lock order: client, then last_establish_error, as in poll_client_download.
        if let Ok(mut slot) = self.last_establish_error.lock() {
            *slot = None;
        }
        if self.start_client_download_locked(&mut client, pn_hash, link_hops) {
            FailoverRestart::Restarted
        } else {
            FailoverRestart::StartFailed
        }
    }

    /// Drive the client download one step: drain inbound events, advance the
    /// state machine, and on a terminal Complete decode the downloaded blobs
    /// into inbound [`LxMessage`]s ready for the router delivery callback.
    pub(crate) fn poll_client_download(
        &self,
        known_identities: &HashMap<String, [u8; 64]>,
    ) -> ClientDownloadPoll {
        let Ok(mut client) = self.client.lock() else {
            return ClientDownloadPoll::Failed;
        };
        if matches!(client.state(), PropagationClientState::Idle) {
            return ClientDownloadPoll::Idle;
        }
        let _ = known_identities;
        self.note_client_establish_error(client.state());
        // LXMF 1.4: payloads arrive with single-use admission tokens. Decode, durably record the
        // transient id, then resolve each token so the client may purge only what we accepted.
        let downloaded = client.take_downloaded_messages();
        if !downloaded.is_empty() {
            let count = downloaded.len();
            let admitted = self.admit_downloaded(&mut client, downloaded);
            if let Ok(mut acc) = self.client_download_acc.lock() {
                acc.downloaded += count;
                acc.messages.extend(admitted);
            }
        }
        client.tick();
        self.note_client_establish_error(client.state());
        // Suppression-ledger changes (rejected/undecodable items) pause new wants until
        // checkpointed. The ledger lives for the bridge lifetime (in-memory), so acknowledge the
        // current revision to resume; rejected items are retried per the ledger's backoff only
        // within this process.
        if matches!(client.state(), PropagationClientState::AwaitingAdmission)
            && client.received_count() == 0
            && (client.suppression_persistence_pending()
                || client.admission_status().admission_paused)
        {
            let _ = client.take_suppression_updates();
            let revision = client.suppression_revision();
            client.acknowledge_suppression_persistence(revision);
        }
        if let Ok(mut acc) = self.client_download_acc.lock() {
            acc.listed = acc.listed.max(client.available_messages().len());
        }
        match client.state() {
            PropagationClientState::Idle => ClientDownloadPoll::Idle,
            state if state.is_failure() => {
                // A failure after some mail was already accepted (token resolved + have-id
                // persisted) must still deliver that mail: it will not be re-downloaded.
                let had_mail = self
                    .client_download_acc
                    .lock()
                    .map(|acc| !acc.messages.is_empty())
                    .unwrap_or(false);
                if had_mail {
                    self.finish_client_download(&mut client)
                } else {
                    ClientDownloadPoll::Failed
                }
            }
            // Partial = at least one item lacked durable local acceptance this cycle; accepted
            // items were still purged and are delivered like a Complete run.
            PropagationClientState::Complete | PropagationClientState::Partial => {
                self.finish_client_download(&mut client)
            }
            _ => ClientDownloadPoll::InProgress,
        }
    }

    /// Consume the terminal snapshot → Idle (so the next `start_client_download` can proceed
    /// without a cancel first) and hand back the accumulated decoded mail.
    fn finish_client_download(&self, client: &mut PropagationClient) -> ClientDownloadPoll {
        let acc = self
            .client_download_acc
            .lock()
            .map(|mut acc| std::mem::take(&mut *acc))
            .unwrap_or_default();
        let _ = client.acknowledge_transfer();
        ClientDownloadPoll::Complete {
            messages: acc.messages,
            listed: acc.listed,
            downloaded: acc.downloaded,
        }
    }

    /// Decode each downloaded blob and resolve its admission token. Only successfully decoded
    /// mail is committed as a have-id (undecodable blobs are rejected with a typed reason).
    /// On accept, seed the live [`PropagationClient`] have-set immediately so an
    /// endpoint termination before `client.tick()` cannot leave an accepted token
    /// untracked for a later `/get`.
    fn admit_downloaded(
        &self,
        client: &mut PropagationClient,
        downloaded: Vec<DownloadedPropagationMessage>,
    ) -> Vec<LxMessage> {
        let mut admitted = Vec::new();
        for item in downloaded {
            let scope = item.scope();
            let transient_id = scope.transient_id;
            let (data, token) = item.into_parts();
            let outcome = match decode_downloaded_propagated_blob_checked(&self.identity, &data) {
                Ok(msg) => {
                    let record = AdmissionRecord {
                        scope,
                        message_id: msg.message_id(),
                        received_wire_hash: rns_crypto::sha::full_hash(&data),
                        stored_message_wire_hash: None,
                        disposition: DurableDisposition::Committed,
                        committed_at: std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_secs())
                            .unwrap_or(0),
                    };
                    match DurableAdmissionReceipt::commit(HaveIdAdmission {
                        lock: &self.client_have_lock,
                        path: &self.client_have_path,
                        record,
                    }) {
                        Ok(receipt) => {
                            // Live client must learn the have-id before tick/endpoint teardown.
                            client.add_local_message(transient_id);
                            admitted.push(msg);
                            DownloadAdmissionOutcome::Accepted(receipt)
                        }
                        Err(e) => {
                            tracing::warn!(
                                target: "propagation-retrieve",
                                error = %e,
                                "client download admission commit failed"
                            );
                            DownloadAdmissionOutcome::Rejected(
                                SuppressionReason::StorageUnavailable,
                            )
                        }
                    }
                }
                Err(reason) => DownloadAdmissionOutcome::Rejected(reason),
            };
            if let Err(e) = token.resolve(outcome) {
                tracing::debug!(
                    target: "propagation-retrieve",
                    error = %e,
                    "client download admission token not applied"
                );
            }
        }
        admitted
    }

    /// Take our own store-and-forward mail out of the **local** PN store as inbound
    /// [`LxMessage`]s for Chat, without a network link and **without** retiring it.
    ///
    /// `local-prop` Sync hosts our inbox in-process, so there is no remote `/get` to run. We
    /// replay the node's own `/get` list and serve against our `lxmf.delivery` hash (identical
    /// ownership gate + stamp strip the server applies to remote clients) and decode each blob
    /// with the local identity. Unlike lxmd, which retires mail once it is downloaded, each taken
    /// message stays in the store, registered as pending, until the app confirms it
    /// ([`Self::acknowledge_local_inbox`]): the app may never receive a delivery (it quits and
    /// its socket is closed first), and a later take returns the message again. A message
    /// the app has confirmed already is retired here instead. Returns `(messages, listed)`.
    pub(crate) fn take_local_inbox(&self) -> (Vec<LxMessage>, usize) {
        use rmpv::Value;

        // Phase 1: list our available transient IDs.
        let list_req = Self::encode_value(&Value::Array(vec![Value::Nil, Value::Nil]));
        let Some(list_action) = self.plan_local_get(&list_req) else {
            return (Vec::new(), 0);
        };
        let tids = Self::decode_binary_array(&list_action.into_response());
        if tids.is_empty() {
            return (Vec::new(), 0);
        }

        // Phase 2: fetch every listed message (server strips the stamp).
        let wants: Vec<Value> = tids.iter().map(|t| Value::Binary(t.clone())).collect();
        let get_req = Self::encode_value(&Value::Array(vec![
            Value::Array(wants),
            Value::Array(Vec::new()),
        ]));
        let Some(get_action) = self.plan_local_get(&get_req) else {
            return (Vec::new(), 0);
        };
        let blobs = Self::decode_binary_array(&get_action.into_response());
        let listed = tids.len();

        // Decode without holding the node lock. Keep each message paired with its transient id
        // (SHA-256 over the stamp-stripped blob, as the sender's `PropagationEnvelope` computed).
        let decoded = blobs
            .iter()
            .filter_map(|blob| {
                decode_downloaded_propagated_blob(&self.identity, blob)
                    .map(|msg| (msg, propagation_transient_id(blob)))
            })
            .collect::<Vec<_>>();
        let skipped = blobs.len().saturating_sub(decoded.len());
        if skipped > 0 {
            tracing::warn!(
                target: "propagation-retrieve",
                skipped,
                served = blobs.len(),
                "local-prop drain skipped undecodable blob(s)"
            );
        }

        // A message the app has confirmed already is retired now; the rest wait for the app.
        let mut retire_now = Vec::new();
        let mut messages = Vec::with_capacity(decoded.len());
        {
            let confirmed = self
                .local_inbox_confirmed
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let mut pending = self
                .local_inbox_pending
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            for (msg, tid) in decoded {
                let id = msg.message_id();
                if confirmed.contains(&id) {
                    retire_now.push(tid);
                    continue;
                }
                // Past the cap, leave the message in the store and do not deliver it.
                // An id already tracked is still handed out until the app confirms it.
                // Do not request another drain here: the cap is still full.
                if track_local_inbox_pending(&mut pending, id, tid) {
                    messages.push(msg);
                } else {
                    self.local_inbox_withheld.store(true, Ordering::SeqCst);
                }
            }
        }
        self.retire_local_inbox(&retire_now);
        (messages, listed)
    }

    /// The app has these messages (stored, or dropped on purpose): retire their pending copies
    /// from the local store and remember the ids, so a copy taken later is retired at once.
    /// Blocking file I/O. Returns how many of the ids had pending copies.
    pub(crate) fn acknowledge_local_inbox(&self, message_ids: &[[u8; 32]]) -> usize {
        let mut tids = Vec::new();
        let mut matched = 0;
        let mut request_drain = false;
        {
            let mut confirmed = self
                .local_inbox_confirmed
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let mut pending = self
                .local_inbox_pending
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            for id in message_ids {
                confirmed.insert(*id);
                if let Some(copies) = pending.remove(id) {
                    matched += 1;
                    tids.extend(copies);
                }
            }
            // A removal frees a slot (the map never grows past the cap). Ask for another
            // take only then, so a full cap does not retry immediately.
            if matched > 0
                && pending.len() < MAX_LOCAL_INBOX_PENDING
                && self.local_inbox_withheld.swap(false, Ordering::SeqCst)
            {
                request_drain = true;
            }
        }
        if request_drain {
            self.request_local_inbox_continuation();
        }
        self.retire_local_inbox(&tids);
        matched
    }

    /// Purge these transient ids from the local store and record them as retrieved, as a
    /// remote `/get` does, so a later remote Sync does not pull the same mail again.
    fn retire_local_inbox(&self, tids: &[PropagationTransientId]) {
        use rmpv::Value;

        if tids.is_empty() {
            return;
        }
        let purge_ids: Vec<Value> = tids.iter().map(|tid| Value::Binary(tid.to_vec())).collect();
        let purge_req =
            Self::encode_value(&Value::Array(vec![Value::Nil, Value::Array(purge_ids)]));
        if let Some(purge_action) = self.plan_local_get(&purge_req) {
            // Resolving the plan performs the durable retirement; it must not be dropped.
            let _ = purge_action.into_response();
        }
        if let Ok(mut client) = self.client.lock() {
            for tid in tids {
                client.add_local_message(*tid);
            }
        }
        merge_persist_client_have_ids(&self.client_have_lock, &self.client_have_path, tids);
    }

    /// Plan a `/get` request against our own `lxmf.delivery` hash under the node lock. LXMF 1.4
    /// only plans here; the caller resolves the plan (blocking file I/O) with the lock released.
    fn plan_local_get(&self, request: &[u8]) -> Option<GetRequestAction> {
        let our_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&self.identity.hash));
        let mut node = self.local_node.lock().ok()?;
        Some(node.handle_get_request(request, &our_delivery))
    }

    /// Encode an rmpv value to msgpack bytes (the `/get` request wire form).
    fn encode_value(value: &rmpv::Value) -> Vec<u8> {
        let mut buf = Vec::new();
        // Writing into a Vec is infallible.
        let _ = rmpv::encode::write_value(&mut buf, value);
        buf
    }
}

/// Copy a pre-1.4 have-ids file out of the legacy node directory (which relay-store migration
/// quarantines) to its new sibling location. Best-effort; never overwrites an existing file.
fn adopt_legacy_client_have_ids(storage_dir: &Path, new_path: &Path) {
    let legacy_file = storage_dir.join(CLIENT_RETRIEVED_IDS_FILE);
    if new_path.exists() || !legacy_file.is_file() {
        return;
    }
    if let Err(e) = std::fs::copy(&legacy_file, new_path) {
        tracing::warn!(
            target: "propagation-retrieve",
            error = %e,
            from = %legacy_file.display(),
            to = %new_path.display(),
            "failed to adopt legacy client /get have-ids"
        );
    }
}

/// rsLXMF offline migrator refuses inventories above this size (see
/// `propagation_store_v2/migration.rs` `MAX_INVENTORY`). Matching that message lets us
/// recover without patching the upstream crate.
fn is_oversized_legacy_inventory_error(err: &dyn std::fmt::Display) -> bool {
    err.to_string()
        .contains("legacy inventory exceeds safe path/count bound")
}

const QUARANTINE_MIGRATION_SUFFIXES: [&str; 4] =
    [".store-lock", ".migration", ".v2", ".legacy-quarantine"];

/// True when the quarantine directory or a parked migration sibling for that name already exists
/// (follows symlinks; never overwrites a prior journal/lock parked beside an older quarantine).
fn quarantine_candidate_blocked(quarantine: &Path) -> bool {
    if std::fs::symlink_metadata(quarantine).is_ok() {
        return true;
    }
    let Some(qbase) = quarantine.file_name() else {
        return false;
    };
    for suffix in QUARANTINE_MIGRATION_SUFFIXES {
        let mut qname = qbase.to_os_string();
        qname.push(suffix);
        let qsibling = quarantine.with_file_name(qname);
        if std::fs::symlink_metadata(&qsibling).is_ok() {
            return true;
        }
    }
    false
}

/// Move an oversized pre-1.4 PN directory aside and leave the path absent so live
/// RNS/RRC can attach. Never deletes; trusted recovery can still import from quarantine.
fn quarantine_oversized_legacy_store_at(storage_dir: &Path, stamp: u64) -> Result<PathBuf, String> {
    let parent = storage_dir
        .parent()
        .ok_or_else(|| "propagation store path has no parent".to_string())?;
    let base = storage_dir
        .file_name()
        .ok_or_else(|| "propagation store path has no file name".to_string())?;
    let base_name = base.to_string_lossy();
    let mut quarantine = parent.join(format!("{base_name}.oversized-legacy-{stamp}"));
    let mut disambiguator = 0u32;
    while quarantine_candidate_blocked(&quarantine) {
        disambiguator += 1;
        quarantine = parent.join(format!(
            "{base_name}.oversized-legacy-{stamp}-{disambiguator}"
        ));
    }
    if disambiguator > 0 {
        tracing::warn!(
            target: "propagation-retrieve",
            path = %storage_dir.display(),
            quarantine = %quarantine.display(),
            skipped = disambiguator,
            "existing oversized-legacy quarantine siblings found; using a fresh quarantine name — \
             manual cleanup of old quarantine dirs is optional"
        );
    }
    // Best-effort: park partial migration siblings with the quarantine so a fresh
    // open does not trip on a stale journal/lock.
    for suffix in QUARANTINE_MIGRATION_SUFFIXES {
        let mut name = base.to_os_string();
        name.push(suffix);
        let sibling = storage_dir.with_file_name(&name);
        if !sibling.exists() {
            continue;
        }
        let mut qname = quarantine
            .file_name()
            .map(std::ffi::OsStr::to_os_string)
            .unwrap_or_else(|| base.to_os_string());
        qname.push(suffix);
        let qsibling = quarantine.with_file_name(qname);
        if let Err(e) = std::fs::rename(&sibling, &qsibling) {
            tracing::warn!(
                target: "propagation-retrieve",
                error = %e,
                from = %sibling.display(),
                to = %qsibling.display(),
                "failed to park migration sibling beside oversized quarantine"
            );
        }
    }
    std::fs::rename(storage_dir, &quarantine).map_err(|e| {
        format!(
            "failed to quarantine oversized legacy PN store {} → {}: {e}",
            storage_dir.display(),
            quarantine.display()
        )
    })?;
    // Leave `storage_dir` absent. rsLXMF `open_locked_store` treats any existing
    // path (even an empty directory) as a legacy store and returns MigrationRequired;
    // a missing path is what initializes a fresh empty v2 store.
    Ok(quarantine)
}

fn quarantine_oversized_legacy_store(storage_dir: &Path) -> Result<PathBuf, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    quarantine_oversized_legacy_store_at(storage_dir, stamp)
}

/// Open the durable v2 relay store. A legacy (pre-1.4) directory needs the explicit offline
/// migration; this process is the only relay writer for `storage_dir` (hosting is in-process),
/// so run it here and retry. The legacy files are quarantined beside the store, never deleted.
///
/// Oversized legacy inventories (rsLXMF `MAX_INVENTORY`) cannot migrate automatically — we
/// quarantine them and open an empty v2 store so live attach (and RRC) is not bricked.
fn open_propagation_node(
    node_config: PropagationNodeConfig,
    local_dest_hash: [u8; 16],
    storage_dir: PathBuf,
) -> Result<PropagationNode, String> {
    match PropagationNode::with_storage_unloaded(
        node_config.clone(),
        local_dest_hash,
        storage_dir.clone(),
    ) {
        Ok(node) => Ok(node),
        Err(e) if lxmf_core::propagation_store_v2::is_migration_required(&e) => {
            tracing::warn!(
                target: "propagation-retrieve",
                path = %storage_dir.display(),
                "legacy propagation store found — running offline relay-store migration"
            );
            let guard =
                lxmf_core::propagation_store_v2::begin_offline_migration(&storage_dir, true)
                    .map_err(|e| format!("propagation store migration: {e}"))?;
            let migrated = lxmf_core::propagation_store_v2::migrate_store_offline(&guard);
            // Release the OS lock before any rename of the store directory.
            drop(guard);
            match migrated {
                Ok(report) => {
                    tracing::info!(
                        target: "propagation-retrieve",
                        store = %report.store.display(),
                        "propagation store migrated (legacy files preserved in quarantine)"
                    );
                }
                Err(mig_err) if is_oversized_legacy_inventory_error(&mig_err) => {
                    let quarantine = quarantine_oversized_legacy_store(&storage_dir)?;
                    tracing::warn!(
                        target: "propagation-retrieve",
                        path = %storage_dir.display(),
                        quarantine = %quarantine.display(),
                        "oversized legacy PN store exceeds rsLXMF migration inventory bound; \
                         quarantined and starting empty v2 store so live RNS/RRC can attach"
                    );
                }
                Err(mig_err) => {
                    return Err(format!("propagation store migration: {mig_err}"));
                }
            }
            PropagationNode::with_storage_unloaded(node_config, local_dest_hash, storage_dir)
                .map_err(|e| format!("propagation storage init: {e}"))
        }
        Err(e) => Err(format!("propagation storage init: {e}")),
    }
}

/// Most pending `local-prop` messages tracked for the app's confirmation. Past this, a new
/// message stays in the store and is not delivered on this take.
const MAX_LOCAL_INBOX_PENDING: usize = 4096;

/// Record `id` as pending and return whether this take should deliver it.
/// A new id at the cap is left untracked (still in the store) and not delivered.
fn track_local_inbox_pending(
    pending: &mut HashMap<[u8; 32], HashSet<PropagationTransientId>>,
    id: [u8; 32],
    tid: PropagationTransientId,
) -> bool {
    if let Some(copies) = pending.get_mut(&id) {
        copies.insert(tid);
        return true;
    }
    if pending.len() >= MAX_LOCAL_INBOX_PENDING {
        return false;
    }
    pending.entry(id).or_default().insert(tid);
    true
}
/// Most recently confirmed message ids remembered.
const MAX_LOCAL_INBOX_CONFIRMED: usize = 4096;

/// Bounded set of recently confirmed message ids; the oldest is dropped first.
#[derive(Default)]
struct RecentMessageIds {
    order: std::collections::VecDeque<[u8; 32]>,
    ids: HashSet<[u8; 32]>,
}

impl RecentMessageIds {
    fn insert(&mut self, id: [u8; 32]) {
        if !self.ids.insert(id) {
            return;
        }
        self.order.push_back(id);
        if self.order.len() > MAX_LOCAL_INBOX_CONFIRMED
            && let Some(oldest) = self.order.pop_front()
        {
            self.ids.remove(&oldest);
        }
    }

    fn contains(&self, id: &[u8; 32]) -> bool {
        self.ids.contains(id)
    }
}

/// Load persisted client `/get` have-ids (32-byte transient IDs as hex).
fn load_client_have_ids(path: &Path) -> Vec<PropagationTransientId> {
    let Ok(bytes) = std::fs::read(path) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        tracing::warn!(
            target: "propagation-retrieve",
            path = %path.display(),
            "corrupt client /get have-ids JSON — starting empty (will re-fetch until rewritten)"
        );
        return Vec::new();
    };
    let Some(arr) = value.get("ids").and_then(|v| v.as_array()) else {
        tracing::warn!(
            target: "propagation-retrieve",
            path = %path.display(),
            "client /get have-ids missing ids array — starting empty"
        );
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(hex) = item.as_str() else {
            continue;
        };
        let Ok(raw) = hex::decode(hex) else {
            continue;
        };
        if raw.len() != 32 {
            continue;
        }
        let mut tid = [0u8; 32];
        tid.copy_from_slice(&raw);
        out.push(tid);
        if out.len() >= CLIENT_HAVE_ID_CAP {
            break;
        }
    }
    out
}

/// Merge newly retrieved transient IDs into the on-disk have set (capped).
/// Returns `true` only when the merged set is durably written (or there was nothing to write).
fn merge_persist_client_have_ids(
    lock: &Mutex<()>,
    path: &Path,
    new_ids: &[PropagationTransientId],
) -> bool {
    if new_ids.is_empty() {
        return true;
    }
    let Ok(_guard) = lock.lock() else {
        tracing::warn!(
            target: "propagation-retrieve",
            path = %path.display(),
            "client have-ids persist lock poisoned — skipping merge"
        );
        return false;
    };
    let mut ordered: Vec<PropagationTransientId> = load_client_have_ids(path);
    let mut seen: HashSet<PropagationTransientId> = ordered.iter().copied().collect();
    for tid in new_ids {
        if seen.insert(*tid) {
            ordered.push(*tid);
        }
    }
    if ordered.len() > CLIENT_HAVE_ID_CAP {
        let drop_n = ordered.len() - CLIENT_HAVE_ID_CAP;
        ordered.drain(0..drop_n);
    }
    let ids: Vec<String> = ordered.iter().map(hex::encode).collect();
    let body = serde_json::json!({ "ids": ids });
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Atomic replace: crash mid-write must not truncate the have set to empty.
    let tmp = path.with_extension("json.tmp");
    if let Err(e) = std::fs::write(&tmp, body.to_string()) {
        tracing::warn!(
            target: "propagation-retrieve",
            error = %e,
            path = %tmp.display(),
            "failed to write client /get have-ids temp file"
        );
        return false;
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        tracing::warn!(
            target: "propagation-retrieve",
            error = %e,
            path = %path.display(),
            "failed to atomically replace client /get have-ids"
        );
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    true
}

impl PropagationBridge {
    /// Decode a msgpack array of binaries (the `/get` list and serve responses).
    fn decode_binary_array(bytes: &[u8]) -> Vec<Vec<u8>> {
        let Ok(value) = rmpv::decode::read_value(&mut &bytes[..]) else {
            return Vec::new();
        };
        let Some(arr) = value.as_array() else {
            return Vec::new();
        };
        arr.iter()
            .filter_map(|v| v.as_slice().map(<[u8]>::to_vec))
            .collect()
    }

    /// Whether this emitter still owns the active sync run (generation match).
    pub fn is_current_sync_run(active_run_id: u64, run_id: u64) -> bool {
        active_run_id == run_id
    }

    /// Hold while replacing the active sync generation / cancel token.
    pub fn lock_sync_lifecycle(
        &self,
    ) -> Result<MutexGuard<'_, ()>, PoisonError<MutexGuard<'_, ()>>> {
        self.sync_lifecycle.lock()
    }

    /// Run `action` only if `run_id` is still current, under the lifecycle lock.
    pub fn run_if_current(
        &self,
        active_run_id: &AtomicU64,
        run_id: u64,
        action: impl FnOnce(),
    ) -> bool {
        let Ok(_guard) = self.sync_lifecycle.lock() else {
            return false;
        };
        if !Self::is_current_sync_run(active_run_id.load(Ordering::SeqCst), run_id) {
            return false;
        }
        action();
        true
    }

    pub fn sync_active(&self) -> bool {
        self.sync
            .lock()
            .map(|session| session.handle.is_some())
            .unwrap_or(false)
    }

    pub fn sync_progress(&self) -> f64 {
        self.sync
            .lock()
            .map(|session| Self::progress_for_phase(session.phase))
            .unwrap_or(0.0)
    }

    fn note_client_establish_error(&self, state: PropagationClientState) {
        let mapped = match state {
            PropagationClientState::NoPath => Some("NoPath"),
            // rsLXMF 1.6.1 LinkFailed is "Link closed before it was established"
            // (establishment timeout / unreachable). Reverse-path proof failures
            // surface as NoIdentityReceived / invalid proof, not this state.
            PropagationClientState::LinkFailed => Some("LinkEstablishTimeout"),
            PropagationClientState::NoIdentityReceived => Some("LrproofIdentityMissing"),
            PropagationClientState::NoAccess => Some("NoAccess"),
            PropagationClientState::TransferFailed | PropagationClientState::Failed => {
                Some("RequestFailed")
            }
            _ => None,
        };
        if let Some(err) = mapped
            && let Ok(mut slot) = self.last_establish_error.lock()
        {
            *slot = Some(err);
        }
    }

    pub fn last_offer_error(&self) -> Option<&'static str> {
        self.last_offer_error.lock().ok().and_then(|slot| *slot)
    }

    pub fn last_establish_error(&self) -> Option<&'static str> {
        self.last_establish_error.lock().ok().and_then(|slot| *slot)
    }

    /// Record a hop-budget establish stall when the client never reported a
    /// more specific sticky error.
    pub fn note_client_establish_timeout(&self) {
        if let Ok(mut slot) = self.last_establish_error.lock()
            && slot.is_none()
        {
            *slot = Some("LinkEstablishTimeout");
        }
    }

    /// Terminal establish failure message for WS / UI (granular LRPROOF when available).
    pub fn propagation_establish_fail_message(&self) -> String {
        self.last_establish_error()
            .map(|e| format!("propagation establish failed: {e}"))
            .unwrap_or_else(|| "propagation establish failed: NoLinkProof".to_string())
    }

    /// Client `/get` UI progress once the LRPROOF arrived (`LinkEstablished`).
    pub const CLIENT_LINK_ESTABLISHED_PROGRESS: f64 = 20.0;

    /// Terminal client `/get` failure message for the last progress seen before
    /// `Failed`. After the link was proven the request itself failed (rejected,
    /// timed out, or link lost), so LRPROOF / announce recovery does not apply.
    pub fn client_download_fail_message(&self, last_progress: f64) -> String {
        if last_progress >= Self::CLIENT_LINK_ESTABLISHED_PROGRESS {
            "propagation request failed: RequestFailed".to_string()
        } else {
            self.propagation_establish_fail_message()
        }
    }

    /// Sticky success/failure after Complete/Failed collapses to Idle.
    pub fn last_finished_ok(&self) -> Option<bool> {
        self.last_finished_ok.lock().ok().and_then(|slot| *slot)
    }

    /// Drain sync events and return `Some((success, peer_hash))` when a peer sync just finished.
    ///
    /// Applies lxmd-parity router peer bookkeeping: handled-message updates,
    /// `sync_complete` / `sync_failed`, and `mark_offer_generation_processed` when
    /// the generation is exhausted — then persists the peer via `save_peer`.
    pub fn tick(
        &self,
        known_identities: &HashMap<String, [u8; 64]>,
        router: &mut LxmRouter,
    ) -> Option<(bool, [u8; 16])> {
        let _ = known_identities;
        let mut handled_batches: Vec<([u8; 16], Vec<PropagationTransientId>)> = Vec::new();
        let mut terminal_result = None;
        if let Ok(mut session) = self.sync.lock() {
            self.note_peak_progress(Self::progress_for_phase(session.phase));
            let mut events = Vec::new();
            let mut peer_hash = None;
            if let Some(handle) = session.handle.as_mut() {
                peer_hash = Some(handle.peer_hash());
                while let Some(event) = handle.try_next_event() {
                    let terminal = matches!(event, PeerSyncEvent::Terminal(_));
                    events.push(event);
                    if terminal {
                        break;
                    }
                }
            }
            if events
                .iter()
                .any(|event| matches!(event, PeerSyncEvent::Terminal(_)))
            {
                session.handle = None;
            }
            for event in events {
                self.apply_peer_sync_event(
                    &mut session,
                    event,
                    peer_hash,
                    &mut handled_batches,
                    &mut terminal_result,
                );
            }
        }

        for (peer_hash, updates) in handled_batches {
            apply_peer_handled_updates(router, &self.local_node, peer_hash, &updates);
        }

        let complete_outgoing = terminal_result.as_ref().map(|result| result.outgoing);
        let terminal = terminal_result.map(|result| {
            apply_peer_sync_terminal(router, &self.local_node, &result);
            (
                matches!(result.state, PeerSyncTerminalState::Complete),
                result.peer_hash,
            )
        });
        if let Some((ok, peer_hash)) = terminal {
            if let Ok(mut slot) = self.last_finished_ok.lock() {
                *slot = Some(ok);
            }
            if ok {
                let peak = self.last_peak_progress();
                // This is the `/offer` peer-sync (inventory replication) outcome, NOT
                // inbox retrieval — HaveAll means the peer wanted nothing, transfer means
                // we pushed blobs to it. Real inbox retrieval is logged by the client
                // `/get` download path (`propagation-retrieve`) in live.rs.
                let peer_outcome = Self::peer_sync_complete_outcome(complete_outgoing.unwrap_or(0));
                tracing::info!(
                    target: "propagation-sync",
                    pn_hash = %hex::encode(peer_hash),
                    peak_progress = peak,
                    peer_outcome,
                    "remote/host PN peer sync Completes"
                );
            } else {
                let peak = self.last_peak_progress();
                self.stamp_terminal_failure_from_peak(peak);
            }
        }
        terminal
    }
}

/// Merge peer-handled transient IDs into the router peer and persist (lxmd parity).
pub(crate) fn apply_peer_handled_updates(
    router: &mut LxmRouter,
    local_node: &Arc<Mutex<PropagationNode>>,
    peer_hash: [u8; 16],
    updates: &[PropagationTransientId],
) {
    if updates.is_empty() {
        return;
    }
    let Some(peer) = router.peers.get_mut(&peer_hash) else {
        return;
    };
    for transient_id in updates {
        peer.add_handled_message(transient_id);
    }
    persist_router_peer(local_node, router, peer_hash);
}

/// Apply peer `/offer` terminal result onto the router peer (lxmd parity).
pub(crate) fn apply_peer_sync_terminal(
    router: &mut LxmRouter,
    local_node: &Arc<Mutex<PropagationNode>>,
    result: &PeerSyncTerminalResult,
) {
    let Some(peer) = router.peers.get_mut(&result.peer_hash) else {
        return;
    };
    // lxmd parity: apply link/sync accounting before terminal state (Ratspeak
    // `lxmd.rs` peer_terminal_result).
    if let Some(rate) = result.link_establishment_rate {
        peer.link_establishment_rate = rate;
        peer.heard();
    }
    match result.state {
        PeerSyncTerminalState::Complete => {
            peer.offered = peer.offered.saturating_add(result.offered);
            peer.outgoing = peer.outgoing.saturating_add(result.outgoing);
            peer.tx_bytes = peer.tx_bytes.saturating_add(result.tx_bytes);
            if let Some(rate) = result.sync_transfer_rate {
                peer.sync_transfer_rate = rate;
            }
            peer.sync_complete();
            if result.generation_exhausted
                && let Some(generation) = result.offer_generation
            {
                peer.mark_offer_generation_processed(generation);
            }
        }
        PeerSyncTerminalState::Failed
        | PeerSyncTerminalState::NoPath
        | PeerSyncTerminalState::Throttled
        | PeerSyncTerminalState::NoAccess => {
            peer.sync_failed();
        }
    }
    persist_router_peer(local_node, router, result.peer_hash);
}

fn persist_router_peer(
    local_node: &Arc<Mutex<PropagationNode>>,
    router: &LxmRouter,
    peer_hash: [u8; 16],
) {
    let Some(peer) = router.peers.get(&peer_hash) else {
        return;
    };
    if let Ok(node) = local_node.lock()
        && let Err(error) = node.save_peer(peer)
    {
        tracing::warn!(
            target: "propagation-sync",
            peer = %hex::encode(peer_hash),
            error = %error,
            "failed to persist peer sync state"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::super::propagation_download::zero_cost_policy;
    use super::*;
    use std::time::Duration;

    use lxmf_core::constants::DeliveryMethod;
    use lxmf_core::propagation_sync::{PeerSyncEvent, PeerSyncTerminalResult};

    #[test]
    fn local_inbox_pending_cap_does_not_admit_a_new_id() {
        let mut pending = HashMap::new();
        for i in 0..MAX_LOCAL_INBOX_PENDING {
            let mut id = [0u8; 32];
            id[..4].copy_from_slice(&(i as u32).to_le_bytes());
            assert!(track_local_inbox_pending(&mut pending, id, [i as u8; 32]));
        }
        let extra = [0xff; 32];
        assert!(!track_local_inbox_pending(&mut pending, extra, [1u8; 32]));
        assert!(!pending.contains_key(&extra));
        assert_eq!(pending.len(), MAX_LOCAL_INBOX_PENDING);
        // An id already tracked is still delivered (and can record another copy).
        let mut first = [0u8; 32];
        first[..4].copy_from_slice(&0u32.to_le_bytes());
        assert!(track_local_inbox_pending(&mut pending, first, [2u8; 32]));
        assert_eq!(pending.len(), MAX_LOCAL_INBOX_PENDING);
    }

    /// Manual blob → drain (partial loopback). Full outbound→stored_locally→drain
    /// is covered by `local_prop_outbound_deposit_round_trip_stored_locally_then_drain`
    /// in `lxmf_outbound.rs`.
    #[test]
    fn take_local_inbox_hands_out_own_mail_until_the_app_confirms_it() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-drain-loopback-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let recipient = Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &recipient,
            &zero_cost_policy(),
        )
        .expect("bridge");

        // Deposit a stamped blob addressed to the bridge's own lxmf.delivery hash.
        let sender = Identity::new();
        let blob = super::super::propagation_download::build_client_download_blob(
            &sender,
            &recipient,
            "loopback mail",
        );
        {
            let mut node = bridge.local_node.lock().expect("node lock");
            // stamp_value high enough to clear any policy min_stamp_cost.
            assert!(
                super::super::propagation_download::deposit_client_blob_for_test(&mut node, &blob)
            );
        }

        let (messages, listed) = bridge.take_local_inbox();
        assert_eq!(listed, 1, "one message listed for our delivery hash");
        assert_eq!(messages.len(), 1, "one message decoded");
        assert_eq!(messages[0].content_text(), "loopback mail");
        assert!(messages[0].incoming, "delivered mail is inbound");
        assert_eq!(messages[0].method, DeliveryMethod::Propagated);

        // Until the app confirms it the mail stays; once confirmed, a second take is empty.
        assert_eq!(
            bridge.take_local_inbox().0.len(),
            1,
            "unconfirmed mail stays"
        );
        assert_eq!(
            bridge.acknowledge_local_inbox(&[messages[0].message_id()]),
            1
        );
        let (again, listed_again) = bridge.take_local_inbox();
        assert!(again.is_empty(), "confirmed mail is not handed out again");
        assert_eq!(listed_again, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn inbox_drain_request_coalesces_until_taken() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-drain-req-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");
        assert!(!bridge.take_inbox_drain_request());
        bridge.request_inbox_drain();
        bridge.request_inbox_drain();
        assert!(bridge.take_inbox_drain_request());
        assert!(!bridge.take_inbox_drain_request());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn withheld_inbox_requests_a_drain_only_after_an_ack_frees_capacity() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-withheld-drain-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xae; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");
        let tracked = [1u8; 32];
        {
            let mut pending = bridge
                .local_inbox_pending
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            pending.insert(tracked, HashSet::from([[2u8; 32]]));
        }
        bridge.local_inbox_withheld.store(true, Ordering::SeqCst);
        assert_eq!(bridge.acknowledge_local_inbox(&[[9u8; 32]]), 0);
        assert!(
            !bridge.take_inbox_drain_request(),
            "an ack that frees nothing must not retry while the withheld mail is still waiting"
        );
        assert!(bridge.local_inbox_withheld.load(Ordering::SeqCst));
        assert_eq!(bridge.acknowledge_local_inbox(&[tracked]), 1);
        assert!(bridge.take_local_inbox_continuation());
        assert!(!bridge.take_inbox_drain_request());
        assert!(!bridge.local_inbox_withheld.load(Ordering::SeqCst));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn peer_ingress_accept_signals_drain_and_delivers_our_mail() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-ingress-drain-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xcd; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");

        let sender = Identity::new();
        let blob = super::super::propagation_download::build_client_download_blob(
            &sender,
            &us,
            "peer ingress mail",
        );
        {
            let mut node = bridge.local_node.lock().expect("node lock");
            assert!(
                super::super::propagation_download::deposit_client_blob_for_test(&mut node, &blob)
            );
        }
        // Serve completion path calls this after accepted > 0.
        bridge.request_inbox_drain();
        assert!(bridge.take_inbox_drain_request());

        let (messages, listed) = bridge.take_local_inbox();
        assert_eq!(listed, 1);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].content_text(), "peer ingress mail");

        assert_eq!(
            bridge.acknowledge_local_inbox(&[messages[0].message_id()]),
            1
        );
        let (again, listed_again) = bridge.take_local_inbox();
        assert!(again.is_empty());
        assert_eq!(listed_again, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn peer_ingress_other_recipient_accepted_but_drain_delivers_zero() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-ingress-foreign-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xce; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");

        let sender = Identity::new();
        let other = Identity::new();
        let blob = super::super::propagation_download::build_client_download_blob(
            &sender,
            &other,
            "stays for peer offer",
        );
        {
            let mut node = bridge.local_node.lock().expect("node lock");
            assert!(
                super::super::propagation_download::deposit_client_blob_for_test(&mut node, &blob)
            );
            assert_eq!(node.message_count(), 1);
        }
        bridge.request_inbox_drain();
        assert!(bridge.take_inbox_drain_request());
        let (messages, listed) = bridge.take_local_inbox();
        assert!(messages.is_empty());
        assert_eq!(listed, 0);
        assert_eq!(
            bridge.local_node.lock().expect("lock").message_count(),
            1,
            "foreign mail must remain for later peer /offer"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_node_inventory_handoff_then_drain_on_recipient_pn() {
        use lxmf_core::propagation_node::{PropagationNode, PropagationNodeConfig};

        let base = tempfile::Builder::new()
            .prefix("mesh-prop-two-node-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&base);
        let dir_a = base.join("a");
        let dir_b = base.join("b");
        std::fs::create_dir_all(&dir_a).expect("dir a");
        std::fs::create_dir_all(&dir_b).expect("dir b");

        let sender = Identity::new();
        let recipient = Identity::new();
        let hash_a = [0xa1u8; 16];
        let hash_b = [0xb2u8; 16];

        let mut node_a = PropagationNode::with_storage(
            PropagationNodeConfig {
                min_stamp_cost: 0.0,
                ..Default::default()
            },
            hash_a,
            dir_a.join("store"),
        )
        .expect("node a");
        let mut node_b = PropagationNode::with_storage(
            PropagationNodeConfig {
                min_stamp_cost: 0.0,
                ..Default::default()
            },
            hash_b,
            dir_b.join("store"),
        )
        .expect("node b");

        let blob = super::super::propagation_download::build_client_download_blob(
            &sender,
            &recipient,
            "pn to pn handoff",
        );
        assert!(
            super::super::propagation_download::deposit_client_blob_for_test(&mut node_a, &blob)
        );

        let offer = node_a.prepare_sync_offer(hash_b);
        assert!(
            !offer.transient_ids.is_empty(),
            "A must offer inventory toward B"
        );

        let wanted: Vec<[u8; 32]> = offer
            .transient_ids
            .iter()
            .filter_map(|id| {
                if id.len() != 32 {
                    return None;
                }
                let mut tid = [0u8; 32];
                tid.copy_from_slice(id);
                Some(tid)
            })
            .collect();
        let packed = node_a.message_get_request(&wanted);
        assert!(!packed.is_empty(), "{packed:?}");

        let (tx, _rx) = mpsc::channel(8);
        let bridge_b = PropagationBridge::new(
            tx,
            hash_b,
            base.join("bridge-b"),
            &recipient,
            &zero_cost_policy(),
        )
        .expect("bridge b");

        for (tid, stored) in &packed {
            assert!(stored.len() >= 32);
            let lxmf_data = &stored[..stored.len() - 32];
            let mut stamp_data = [0u8; 32];
            stamp_data.copy_from_slice(&stored[stored.len() - 32..]);
            assert!(super::super::propagation_download::accept_stamped_for_test(
                &mut node_b,
                lxmf_data,
                &stamp_data
            ));
            node_a.mark_peer_handled(&hash_b, tid);
            // Chat path uses the same stamped accept + take_local_inbox seam.
            assert!(super::super::propagation_download::accept_stamped_for_test(
                &mut bridge_b.local_node.lock().expect("lock"),
                lxmf_data,
                &stamp_data
            ));
        }
        node_a.complete_sync(&hash_b);
        assert_eq!(node_b.message_count(), 1);

        let (messages, listed) = bridge_b.take_local_inbox();
        assert_eq!(listed, 1);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].content_text(), "pn to pn handoff");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn post_peer_get_queue_respects_client_active_guard() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-post-peer-q-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xdf; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");
        let peer = [0xeeu8; 16];
        bridge.queue_post_peer_get(peer);
        assert_eq!(bridge.take_pending_post_peer_get(), Some(peer));
        assert!(bridge.take_pending_post_peer_get().is_none());
        bridge.queue_post_peer_get(peer);
        bridge.clear_pending_post_peer_get();
        assert!(bridge.take_pending_post_peer_get().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A blob addressed to someone else must never leak into our inbox drain
    /// (server ownership gate + decrypt both reject it).
    #[test]
    fn drain_local_inbox_ignores_mail_for_other_recipients() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-drain-foreign-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");

        let sender = Identity::new();
        let other_recipient = Identity::new();
        let blob = super::super::propagation_download::build_client_download_blob(
            &sender,
            &other_recipient,
            "not for us",
        );
        {
            let mut node = bridge.local_node.lock().expect("node lock");
            assert!(
                super::super::propagation_download::deposit_client_blob_for_test(&mut node, &blob)
            );
        }

        let (messages, listed) = bridge.take_local_inbox();
        assert!(
            messages.is_empty() && listed == 0,
            "mail addressed to another identity must not drain into our inbox"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Answer the Transport queries a runtime Link makes before it sends a request.
    fn runtime_link_query_response(
        query: &rns_transport::messages::TransportQuery,
        public_key: [u8; 64],
        link_cost: Option<f64>,
    ) -> rns_transport::messages::TransportQueryResponse {
        use rns_transport::messages::{
            RecalledDestinationRpcEntry, TransportQuery, TransportQueryResponse,
        };
        match query {
            TransportQuery::RecallDestination { dest } => {
                let mut entry = RecalledDestinationRpcEntry::default();
                entry.dest_hash = *dest;
                entry.public_key = public_key;
                entry.hops = 1;
                entry.hops_known = true;
                TransportQueryResponse::RecalledDestination(Some(entry))
            }
            TransportQuery::HopsTo { .. } => TransportQueryResponse::IntResult(1),
            TransportQuery::FirstHopTimeout { .. } => {
                TransportQueryResponse::FloatResult(Some(1.0))
            }
            TransportQuery::RecallLinkCost { .. } => TransportQueryResponse::FloatResult(link_cost),
            TransportQuery::GetNextHopHardwareMtu { .. } => TransportQueryResponse::IntResult(-1),
            TransportQuery::GetNextHopBitrate { .. } => TransportQueryResponse::FloatResult(None),
            _ => TransportQueryResponse::BoolResult(true),
        }
    }

    /// Stand in for Transport as seen from a node that announced `link_cost` (`None`: no
    /// cost): answer every query and pass on the bytes of each link request sent.
    fn link_cost_transport(
        mut rx: mpsc::Receiver<TransportMessage>,
        link_cost: Option<f64>,
    ) -> std::sync::mpsc::Receiver<Vec<u8>> {
        let public_key = Identity::new().get_public_key();
        let (requests_tx, requests_rx) = std::sync::mpsc::channel();
        tokio::spawn(async move {
            while let Some(message) = rx.recv().await {
                match message {
                    TransportMessage::Rpc { query, response_tx } => {
                        let _ = response_tx
                            .send(runtime_link_query_response(&query, public_key, link_cost));
                    }
                    TransportMessage::SendLinkRequest { request, .. } => {
                        let _ = requests_tx.send(request.raw.to_vec());
                    }
                    _ => {}
                }
            }
        });
        requests_rx
    }

    /// Bridge wired to [`link_cost_transport`]; must run on a multi-thread runtime, where
    /// start may block in place while it recalls the node's announced link cost.
    fn stamp_test_bridge(
        tag: &str,
        link_cost: Option<f64>,
    ) -> (
        PropagationBridge,
        std::path::PathBuf,
        std::sync::mpsc::Receiver<Vec<u8>>,
    ) {
        let dir = tempfile::Builder::new()
            .prefix(&format!("mesh-prop-link-stamp-{tag}-"))
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, rx) = mpsc::channel(64);
        let bridge = PropagationBridge::new(
            tx,
            [0x51; 16],
            dir.join("store"),
            &Identity::new(),
            &zero_cost_policy(),
        )
        .expect("bridge");
        let requests = link_cost_transport(rx, link_cost);
        (bridge, dir, requests)
    }

    /// Run `step` until the first link request arrives; return its link request data.
    async fn first_link_request(
        requests: &std::sync::mpsc::Receiver<Vec<u8>>,
        mut step: impl FnMut(),
    ) -> Vec<u8> {
        for _ in 0..1000 {
            step();
            if let Ok(raw) = requests.try_recv() {
                return raw[rns_wire::constants::HEADER_MINSIZE..].to_vec();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("no link request was sent");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn client_get_link_request_is_stamped_at_the_announced_link_cost() {
        let (bridge, dir, requests) = stamp_test_bridge("get-cost", Some(12.0));
        let pn = [0x5A; 16];
        assert!(bridge.start_client_download(pn, 1));
        let data = first_link_request(&requests, || {
            let _ = bridge.poll_client_download(&HashMap::new());
        })
        .await;
        assert!(
            rns_link::stamp::link_request_stamp_valid(&pn, &data, 12.0),
            "the /get link request carries no stamp for the node's announced link cost"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn peer_offer_link_request_is_stamped_at_the_announced_link_cost() {
        let (bridge, dir, requests) = stamp_test_bridge("offer-cost", Some(12.0));
        let peer = [0x6B; 16];
        assert!(bridge.start_sync(peer, None));
        let data = first_link_request(&requests, || {
            let _ = bridge.sync_progress();
        })
        .await;
        assert!(
            rns_link::stamp::link_request_stamp_valid(&peer, &data, 12.0),
            "the peer /offer link request carries no stamp for the node's announced link cost"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// An announced cost above the sidecar budget is refused before runtime
    /// starts a link-request grind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn client_get_refuses_an_expensive_node_before_stamping() {
        let (bridge, dir, requests) = stamp_test_bridge("get-expensive", Some(24.0));
        let pn = [0x5B; 16];
        assert!(!bridge.start_client_download(pn, 1));
        assert_eq!(bridge.last_establish_error(), Some("LinkCostTooHigh"));
        assert!(requests.try_recv().is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn peer_offer_refuses_an_expensive_node_before_stamping() {
        let (bridge, dir, requests) = stamp_test_bridge("offer-expensive", Some(24.0));
        let peer = [0x6C; 16];
        assert!(!bridge.start_sync(peer, None));
        assert_eq!(bridge.last_establish_error(), Some("LinkCostTooHigh"));
        assert!(requests.try_recv().is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn host_peer_sync_refuses_an_expensive_node_before_stamping() {
        let (bridge, dir, requests) = stamp_test_bridge("offer-policy-expensive", Some(24.0));
        let peer = [0x6D; 16];
        assert!(!bridge.start_sync_with_policy(OutboundOfferPolicy::unrestricted(peer)));
        assert_eq!(bridge.last_establish_error(), Some("LinkCostTooHigh"));
        assert!(requests.try_recv().is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn link_request_stamper_grinds_up_to_the_cap_and_no_further() {
        for (announced, expected) in [
            (3.25, Some(3.25)),
            (MAX_GROUND_LINK_COST, Some(MAX_GROUND_LINK_COST)),
            (12.75, None),
            (40.0, None),
            (100.0, None),
            (f64::NAN, None),
        ] {
            let (tx, rx) = mpsc::channel(8);
            let _requests = link_cost_transport(rx, Some(announced));
            let stamper = link_request_stamper(tx);
            assert_eq!(
                stamper.request_cost(&[0x3D; 16]),
                expected,
                "announced link cost {announced}"
            );
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn announced_link_cost_over_budget_matches_the_sidecar_cap() {
        for (announced, over) in [
            (3.25, false),
            (MAX_GROUND_LINK_COST, false),
            (12.75, true),
            (24.0, true),
            (40.0, true),
            (f64::NAN, true),
        ] {
            let (tx, rx) = mpsc::channel(8);
            let _requests = link_cost_transport(rx, Some(announced));
            assert_eq!(
                announced_link_cost_over_budget(&tx, [0x3D; 16]),
                over,
                "announced link cost {announced}"
            );
        }
        let (tx, rx) = mpsc::channel(8);
        let _requests = link_cost_transport(rx, None);
        assert!(
            !announced_link_cost_over_budget(&tx, [0x3D; 16]),
            "an unrecalled cost stays allowed"
        );
    }

    /// Bridge whose messagestore load was never started, so it reads as still loading,
    /// holding one message addressed to us.
    fn loading_bridge_with_our_mail(
        tag: &str,
        text: &str,
    ) -> (Arc<PropagationBridge>, std::path::PathBuf) {
        let dir = tempfile::Builder::new()
            .prefix(&format!("mesh-prop-local-loading-{tag}-"))
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge = Arc::new(
            PropagationBridge::new(tx, [0xa7; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge"),
        );
        let blob = super::super::propagation_download::build_client_download_blob(
            &Identity::new(),
            &us,
            text,
        );
        assert!(
            blob.len() > lxmf_core::constants::LXMF_OVERHEAD,
            "client blob too short for PN admission: {}",
            blob.len()
        );
        {
            let mut node = bridge.local_node.lock().expect("node lock");
            assert!(
                super::super::propagation_download::deposit_client_blob_for_test(&mut node, &blob),
                "deposit failed for blob_len={}",
                blob.len()
            );
        }
        assert!(bridge.messagestore_load_pending());
        (bridge, dir)
    }

    /// Bridge holding one message addressed to us per text, with the stored messages' ids.
    fn bridge_with_our_mail(
        tag: &str,
        texts: &[&str],
    ) -> (Arc<PropagationBridge>, std::path::PathBuf, Vec<[u8; 32]>) {
        let dir = tempfile::Builder::new()
            .prefix(&format!("mesh-prop-local-receipt-{tag}-"))
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let bridge = Arc::new(
            PropagationBridge::new(
                tx,
                [0xa9; 16],
                dir.join("store"),
                &Identity::new(),
                &zero_cost_policy(),
            )
            .expect("bridge"),
        );
        let ids = texts
            .iter()
            .map(|text| bridge.deposit_own_mail_for_test(text))
            .collect();
        (bridge, dir, ids)
    }

    #[test]
    fn local_inbox_acknowledged_by_the_app_leaves_the_store() {
        let (bridge, dir, ids) = bridge_with_our_mail("ack", &["first", "second"]);
        let (messages, _) = bridge.take_local_inbox();
        assert_eq!(messages.len(), 2);
        assert_eq!(
            bridge.client_have_ids_for_test(),
            0,
            "an unconfirmed message was recorded as retrieved"
        );

        assert_eq!(bridge.acknowledge_local_inbox(&[ids[0]]), 1);
        assert_eq!(
            bridge.own_mail_listed_for_test(),
            Some(1),
            "only the confirmed message leaves the store"
        );
        assert_eq!(bridge.client_have_ids_for_test(), 1);
        let (again, _) = bridge.take_local_inbox();
        assert_eq!(
            again.iter().map(|m| m.content_text()).collect::<Vec<_>>(),
            vec!["second"],
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_inbox_confirmed_before_the_take_is_retired_at_the_take() {
        let (bridge, dir, ids) = bridge_with_our_mail("early", &["already in the app"]);
        // The app confirmed it already (it arrived on another path first).
        assert_eq!(bridge.acknowledge_local_inbox(&ids), 0);

        let (messages, listed) = bridge.take_local_inbox();
        assert_eq!(
            (messages.len(), listed),
            (0, 1),
            "a confirmed message was handed out again"
        );
        assert_eq!(bridge.own_mail_listed_for_test(), Some(0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_inbox_acknowledging_an_unknown_message_retires_nothing() {
        let (bridge, dir, _) = bridge_with_our_mail("unknown", &["ours"]);
        let (messages, _) = bridge.take_local_inbox();
        assert_eq!(messages.len(), 1);
        assert_eq!(bridge.acknowledge_local_inbox(&[[0x5A; 32]]), 0);
        assert_eq!(bridge.own_mail_listed_for_test(), Some(1));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_inbox_take_keeps_our_mail_in_the_store_until_the_app_confirms_it() {
        let (bridge, dir, _) = bridge_with_our_mail("take", &["kept until the app has it"]);
        let (messages, listed) = bridge.take_local_inbox();
        assert_eq!((messages.len(), listed), (1, 1));
        assert_eq!(
            bridge.own_mail_listed_for_test(),
            Some(1),
            "the drain deleted our mail before the app confirmed it"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_inbox_sync_answers_from_the_load_state_without_the_node_lock() {
        let (bridge, dir) = loading_bridge_with_our_mail("gate", "held during the load");
        // A real load holds the node for its whole scan.
        let node = Arc::clone(&bridge.local_node);
        let (held_tx, held_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let load = std::thread::spawn(move || {
            let _scan = node.lock().expect("node lock");
            held_tx.send(()).expect("node held");
            let _ = release_rx.recv();
        });
        held_rx.recv().expect("node held");

        let (answers_tx, answers_rx) = std::sync::mpsc::channel();
        let asker = Arc::clone(&bridge);
        std::thread::spawn(move || {
            let first = asker.begin_local_inbox_sync();
            let second = asker.begin_local_inbox_sync();
            let _ = answers_tx.send((first, second));
        });
        let answers = answers_rx.recv_timeout(Duration::from_secs(2));
        release_tx.send(()).expect("end the load");
        load.join().expect("load thread");

        assert_eq!(
            answers.expect("local inbox Sync waited on the node lock"),
            (
                LocalInboxSync::Loading { queue_drain: true },
                LocalInboxSync::Loading { queue_drain: false },
            ),
            "only the first answer of a load queues the drain"
        );
        bridge.set_messagestore_load_result_for_test(Some(Ok(())));
        assert_eq!(bridge.begin_local_inbox_sync(), LocalInboxSync::DrainNow);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn local_inbox_ready_after_load_waits_for_the_load_then_our_mail_drains() {
        let (bridge, dir) = loading_bridge_with_our_mail("after", "held during the load");
        let waiting = tokio::spawn({
            let bridge = Arc::clone(&bridge);
            async move { bridge.local_inbox_ready_after_load().await }
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!waiting.is_finished(), "ready before the load finished");

        bridge.set_messagestore_load_result_for_test(Some(Ok(())));
        assert!(
            tokio::time::timeout(Duration::from_secs(5), waiting)
                .await
                .expect("answer after the load")
                .expect("wait task"),
            "not ready after a successful load"
        );
        let (messages, listed) = bridge.take_local_inbox();
        assert_eq!(listed, 1);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].content_text(), "held during the load");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn local_inbox_after_a_failed_load_is_not_ready_and_keeps_the_mail() {
        let (bridge, dir) = loading_bridge_with_our_mail("failed", "kept after a failed load");
        bridge.set_messagestore_load_result_for_test(Some(Err("scan failed".into())));
        let ready = tokio::time::timeout(
            Duration::from_secs(5),
            bridge.local_inbox_ready_after_load(),
        )
        .await
        .expect("answer after a failed load");
        assert!(!ready, "ready after a failed load");
        let (messages, listed) = bridge.take_local_inbox();
        assert_eq!(
            (messages.len(), listed),
            (1, 1),
            "the mail stayed in the store"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn current_sync_run_gate_rejects_stale_emitter() {
        assert!(PropagationBridge::is_current_sync_run(2, 2));
        assert!(!PropagationBridge::is_current_sync_run(2, 1));
    }

    #[test]
    fn run_if_current_rejects_stale_side_effects() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-lifecycle-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        let active = AtomicU64::new(1);
        let mut ran = false;
        assert!(bridge.run_if_current(&active, 1, || {
            ran = true;
        }));
        assert!(ran);
        active.store(2, Ordering::SeqCst);
        ran = false;
        assert!(!bridge.run_if_current(&active, 1, || {
            ran = true;
        }));
        assert!(!ran);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancel_sync_sets_sticky_failure() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-cancel-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        bridge.cancel_sync();
        assert_eq!(bridge.last_finished_ok(), Some(false));
        assert!(!bridge.sync_active());
        assert!(!bridge.sync_active());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancel_sync_after_offer_peak_stamps_success() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-cancel-peak-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        bridge.force_peak_progress_for_test(25.0);
        bridge.cancel_sync();
        assert_eq!(bridge.last_finished_ok(), Some(true));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn progress_for_phase_maps_offer_threshold() {
        assert!(
            (PropagationBridge::progress_for_phase(PeerSyncPhase::Establishing) - 10.0).abs()
                < f64::EPSILON
        );
        assert!(
            (PropagationBridge::progress_for_phase(PeerSyncPhase::Established) - 15.0).abs()
                < f64::EPSILON
        );
        assert!(
            (PropagationBridge::progress_for_phase(PeerSyncPhase::OfferAnswered) - 25.0).abs()
                < f64::EPSILON
        );
        assert!(
            (PropagationBridge::progress_for_phase(PeerSyncPhase::Complete) - 100.0).abs()
                < f64::EPSILON
        );
        assert!(PropagationBridge::progress_for_phase(PeerSyncPhase::Idle).abs() < f64::EPSILON);
        assert!(PropagationBridge::progress_for_phase(PeerSyncPhase::Established) < 25.0);
    }

    #[test]
    fn complete_outcome_uses_terminal_outgoing() {
        assert_eq!(PropagationBridge::peer_sync_complete_outcome(0), "have_all");
        assert_eq!(PropagationBridge::peer_sync_complete_outcome(2), "transfer");
    }

    #[test]
    fn established_then_failed_records_link_peak_below_offer_threshold() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-peak-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        let mut session = PeerSyncSession {
            handle: None,
            phase: PeerSyncPhase::Establishing,
        };
        let mut handled = Vec::new();
        let mut terminal = None;
        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::Established {
                link_id: [0x11; 16],
                establishment_rate: None,
            },
            Some([0x22; 16]),
            &mut handled,
            &mut terminal,
        );
        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::Terminal(PeerSyncTerminalResult {
                peer_hash: [0x22; 16],
                state: PeerSyncTerminalState::Failed,
                offer_generation: None,
                generation_exhausted: false,
                offered: 0,
                outgoing: 0,
                tx_bytes: 0,
                link_establishment_rate: None,
                sync_transfer_rate: None,
            }),
            Some([0x22; 16]),
            &mut handled,
            &mut terminal,
        );
        assert!((bridge.last_peak_progress() - 15.0).abs() < f64::EPSILON);
        assert!(bridge.last_peak_progress() < 25.0);
        bridge.stamp_terminal_failure_from_peak(bridge.last_peak_progress());
        assert_eq!(bridge.last_establish_error(), Some("NoLinkProof"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pre_offer_handled_and_dropped_keep_peak_below_offer_threshold() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-pre-offer-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        let mut session = PeerSyncSession {
            handle: None,
            phase: PeerSyncPhase::Establishing,
        };
        let mut handled = Vec::new();
        let mut terminal = None;
        let peer = [0x22; 16];
        let handled_id = [0x33; 32];
        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::Established {
                link_id: [0x11; 16],
                establishment_rate: None,
            },
            Some(peer),
            &mut handled,
            &mut terminal,
        );
        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::Handled(vec![handled_id]),
            Some(peer),
            &mut handled,
            &mut terminal,
        );
        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::Dropped(vec![[0x44; 32]]),
            Some(peer),
            &mut handled,
            &mut terminal,
        );
        assert_eq!(session.phase, PeerSyncPhase::Established);
        assert_eq!(handled, vec![(peer, vec![handled_id])]);
        assert!((bridge.last_peak_progress() - 15.0).abs() < f64::EPSILON);
        assert!(bridge.last_peak_progress() < 25.0);

        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::Terminal(PeerSyncTerminalResult {
                peer_hash: peer,
                state: PeerSyncTerminalState::Failed,
                offer_generation: None,
                generation_exhausted: false,
                offered: 0,
                outgoing: 0,
                tx_bytes: 0,
                link_establishment_rate: None,
                sync_transfer_rate: None,
            }),
            Some(peer),
            &mut handled,
            &mut terminal,
        );
        assert!((bridge.last_peak_progress() - 15.0).abs() < f64::EPSILON);
        bridge.stamp_terminal_failure_from_peak(bridge.last_peak_progress());
        assert_eq!(bridge.last_establish_error(), Some("NoLinkProof"));

        bridge.clear_sticky_errors();
        session.phase = PeerSyncPhase::Established;
        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::OfferAnswered,
            Some(peer),
            &mut handled,
            &mut terminal,
        );
        bridge.apply_peer_sync_event(
            &mut session,
            PeerSyncEvent::Handled(vec![[0x55; 32]]),
            Some(peer),
            &mut handled,
            &mut terminal,
        );
        assert_eq!(session.phase, PeerSyncPhase::Transferring);
        assert!((bridge.last_peak_progress() - 70.0).abs() < f64::EPSILON);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn early_terminal_failure_stamps_establish_not_unknown() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-stamp-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        bridge.stamp_terminal_failure_from_peak(10.0);
        assert_eq!(bridge.last_establish_error(), Some("NoLinkProof"));
        assert_eq!(bridge.last_offer_error(), None);
        bridge.clear_sticky_errors();
        bridge.stamp_terminal_failure_from_peak(40.0);
        assert_eq!(bridge.last_establish_error(), None);
        assert_eq!(bridge.last_offer_error(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn client_link_failed_maps_to_establish_timeout() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-link-failed-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        bridge.note_client_establish_error(PropagationClientState::LinkFailed);
        assert_eq!(bridge.last_establish_error(), Some("LinkEstablishTimeout"));
        assert_eq!(
            bridge.propagation_establish_fail_message(),
            "propagation establish failed: LinkEstablishTimeout"
        );
        bridge.clear_sticky_errors();
        bridge.note_client_establish_error(PropagationClientState::NoIdentityReceived);
        assert_eq!(
            bridge.last_establish_error(),
            Some("LrproofIdentityMissing")
        );
        bridge.note_client_establish_timeout();
        assert_eq!(
            bridge.last_establish_error(),
            Some("LrproofIdentityMissing"),
            "timeout must not replace a more specific establish error"
        );
        bridge.clear_sticky_errors();
        bridge.note_client_establish_timeout();
        assert_eq!(bridge.last_establish_error(), Some("LinkEstablishTimeout"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stale_sync_run_cannot_write_establish_timeout() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-stale-timeout-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        let active = AtomicU64::new(2);
        assert!(!bridge.run_if_current(&active, 1, || {
            bridge.note_client_establish_timeout();
        }));
        assert_eq!(bridge.last_establish_error(), None);
        assert!(bridge.run_if_current(&active, 2, || {
            bridge.note_client_establish_timeout();
        }));
        assert_eq!(bridge.last_establish_error(), Some("LinkEstablishTimeout"));
        let live = include_str!("live.rs");
        let call = live
            .find("bridge.note_client_establish_timeout();")
            .expect("stall timeout write");
        let before = &live[call.saturating_sub(80)..call];
        assert!(
            before.contains("run_guarded"),
            "exhausted establish stall must write LinkEstablishTimeout under the owning run guard"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn propagation_establish_fail_message_prefers_sticky_error() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-failmsg-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        assert_eq!(
            bridge.propagation_establish_fail_message(),
            "propagation establish failed: NoLinkProof"
        );
        if let Ok(mut slot) = bridge.last_establish_error.lock() {
            *slot = Some("LrproofIdentityMissing");
        }
        assert_eq!(
            bridge.propagation_establish_fail_message(),
            "propagation establish failed: LrproofIdentityMissing"
        );
        if let Ok(mut slot) = bridge.last_establish_error.lock() {
            *slot = Some("LinkEstablishTimeout");
        }
        assert_eq!(
            bridge.propagation_establish_fail_message(),
            "propagation establish failed: LinkEstablishTimeout"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn client_download_fail_message_separates_request_failure_from_establish() {
        let dir = tempfile::tempdir().expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.path().join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        assert_eq!(
            bridge.client_download_fail_message(10.0),
            "propagation establish failed: NoLinkProof"
        );
        for progress in [
            PropagationBridge::CLIENT_LINK_ESTABLISHED_PROGRESS,
            40.0,
            90.0,
        ] {
            assert_eq!(
                bridge.client_download_fail_message(progress),
                "propagation request failed: RequestFailed"
            );
        }
    }

    #[test]
    fn start_client_download_clears_sticky_establish_error() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-bridge-clear-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        if let Ok(mut slot) = bridge.last_establish_error.lock() {
            *slot = Some("LrproofInvalid");
        }
        let _started = bridge.start_client_download([0xcd; 16], 3);
        assert_eq!(bridge.last_establish_error(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn failover_test_bridge(
        tag: &str,
    ) -> (
        PropagationBridge,
        std::path::PathBuf,
        mpsc::Receiver<TransportMessage>,
    ) {
        let dir = tempfile::Builder::new()
            .prefix(&format!("mesh-prop-bridge-failover-{tag}-"))
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, rx) = mpsc::channel(64);
        let identity = rns_identity::identity::Identity::new();
        let bridge = PropagationBridge::new(
            tx,
            [0xab; 16],
            dir.join("store"),
            &identity,
            &zero_cost_policy(),
        )
        .expect("bridge");
        (bridge, dir, rx)
    }

    #[tokio::test]
    async fn failover_restart_is_refused_after_a_cancel_during_the_rediscovery_wait() {
        let (bridge, dir, _rx) = failover_test_bridge("cancel");
        let pn = [0xcd; 16];
        assert!(bridge.start_client_download(pn, 3), "download should start");
        let (_pending, epoch) = bridge.abort_client_download_for_failover();
        // A user Cancel, the renderer stall watchdog, or a newer Sync lands mid-wait.
        let _ = bridge.cancel_client_download();
        assert_eq!(
            bridge.restart_client_download_if_unclaimed(pn, 3, epoch),
            FailoverRestart::Refused
        );
        assert!(!bridge.client_download_active());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn failover_restart_is_refused_after_another_download_ran_during_the_wait() {
        let (bridge, dir, _rx) = failover_test_bridge("ran");
        let pn = [0xcd; 16];
        assert!(bridge.start_client_download(pn, 3), "download should start");
        let (_pending, epoch) = bridge.abort_client_download_for_failover();
        // A silent host retrieve to another PN starts and ends while we wait for a path.
        assert!(
            bridge.start_client_download([0xee; 16], 3),
            "other download starts"
        );
        let _ = bridge.cancel_client_download();
        assert_eq!(
            bridge.restart_client_download_if_unclaimed(pn, 3, epoch),
            FailoverRestart::Refused
        );
        assert!(!bridge.client_download_active());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn failover_restart_leaves_a_download_started_during_the_wait_running() {
        let (bridge, dir, _rx) = failover_test_bridge("active");
        let pn = [0xcd; 16];
        assert!(bridge.start_client_download(pn, 3), "download should start");
        let (_pending, epoch) = bridge.abort_client_download_for_failover();
        // A newer Sync to another PN owns the client when our wait ends.
        assert!(
            bridge.start_client_download([0xee; 16], 3),
            "other download starts"
        );
        assert_eq!(
            bridge.restart_client_download_if_unclaimed(pn, 3, epoch),
            FailoverRestart::Refused
        );
        assert!(
            bridge.client_download_active(),
            "the newer download must keep running"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn failover_restart_proceeds_when_nothing_touched_the_client() {
        let (bridge, dir, _rx) = failover_test_bridge("idle");
        let pn = [0xcd; 16];
        assert!(bridge.start_client_download(pn, 3), "download should start");
        let (_pending, epoch) = bridge.abort_client_download_for_failover();
        assert!(!bridge.client_download_active());
        assert_eq!(
            bridge.restart_client_download_if_unclaimed(pn, 3, epoch),
            FailoverRestart::Restarted
        );
        assert!(bridge.client_download_active());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_peer_sync_terminal_complete_returns_idle_and_marks_generation() {
        use lxmf_core::constants::PeerState;
        use lxmf_core::peer::LxmPeer;
        use lxmf_core::router::RouterConfig;

        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-peer-terminal-ok-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");

        let peer_hash = [0x11u8; 16];
        let mut router = LxmRouter::new(RouterConfig::default());
        let mut peer = LxmPeer::new(peer_hash);
        peer.offered = 10;
        peer.outgoing = 3;
        peer.tx_bytes = 50;
        peer.link_establishment_rate = 100.0;
        peer.sync_transfer_rate = 20.0;
        peer.begin_sync();
        assert_ne!(peer.state, PeerState::Idle);
        router.peers.insert(peer_hash, peer);

        apply_peer_sync_terminal(
            &mut router,
            &bridge.local_node(),
            &PeerSyncTerminalResult {
                peer_hash,
                state: PeerSyncTerminalState::Complete,
                offer_generation: Some(5),
                generation_exhausted: true,
                offered: 4,
                outgoing: 2,
                tx_bytes: 128,
                link_establishment_rate: Some(1234.0),
                sync_transfer_rate: Some(56.0),
            },
        );
        let peer = router.peers.get(&peer_hash).expect("peer");
        assert_eq!(peer.state, PeerState::Idle);
        assert_eq!(peer.offered, 14);
        assert_eq!(peer.outgoing, 5);
        assert_eq!(peer.tx_bytes, 178);
        assert!((peer.link_establishment_rate - 1234.0).abs() < 1e-9);
        assert!((peer.sync_transfer_rate - 56.0).abs() < 1e-9);
        assert!(
            !peer.needs_offer_generation(5),
            "exhausted generation must not remain due"
        );
        assert!(
            peer.needs_offer_generation(6),
            "newer store generation must re-enable sync"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_peer_sync_terminal_failed_returns_idle_without_marking_generation() {
        use lxmf_core::constants::PeerState;
        use lxmf_core::peer::LxmPeer;
        use lxmf_core::router::RouterConfig;

        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-peer-terminal-fail-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");

        let peer_hash = [0x22u8; 16];
        let mut router = LxmRouter::new(RouterConfig::default());
        let mut peer = LxmPeer::new(peer_hash);
        peer.offered = 7;
        peer.outgoing = 3;
        peer.tx_bytes = 11;
        peer.link_establishment_rate = 88.0;
        peer.sync_transfer_rate = 12.0;
        peer.begin_sync();
        router.peers.insert(peer_hash, peer);

        apply_peer_sync_terminal(
            &mut router,
            &bridge.local_node(),
            &PeerSyncTerminalResult {
                peer_hash,
                state: PeerSyncTerminalState::Failed,
                offer_generation: Some(3),
                generation_exhausted: false,
                offered: 9,
                outgoing: 9,
                tx_bytes: 9,
                link_establishment_rate: None,
                sync_transfer_rate: Some(99.0),
            },
        );
        let peer = router.peers.get(&peer_hash).expect("peer");
        assert_eq!(peer.state, PeerState::Idle);
        assert_eq!(peer.offered, 7, "failed sync must not count offered");
        assert_eq!(peer.outgoing, 3);
        assert_eq!(peer.tx_bytes, 11);
        assert!((peer.link_establishment_rate - 88.0).abs() < 1e-9);
        assert!((peer.sync_transfer_rate - 12.0).abs() < 1e-9);
        assert!(
            peer.needs_offer_generation(3),
            "failed sync must leave generation retryable"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_peer_handled_updates_merges_ids() {
        use lxmf_core::peer::LxmPeer;
        use lxmf_core::router::RouterConfig;

        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-peer-handled-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");

        let peer_hash = [0x33u8; 16];
        let mut router = LxmRouter::new(RouterConfig::default());
        router.peers.insert(peer_hash, LxmPeer::new(peer_hash));
        let tid = [0xAAu8; 32];
        apply_peer_handled_updates(&mut router, &bridge.local_node(), peer_hash, &[tid]);
        assert!(
            router
                .peers
                .get(&peer_hash)
                .expect("peer")
                .handled_messages
                .contains(&tid)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_client_download_allows_a_second_start() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-cancel-get-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");
        let pn = [0x44u8; 16];
        // First start may or may not enter a non-Idle state without a live Link —
        // cancel must still leave the client restartable.
        let _ = bridge.start_client_download(pn, 3);
        bridge.cancel_client_download();
        assert!(
            !bridge.client_download_active(),
            "cancel_download must leave download inactive"
        );
        assert!(
            bridge.start_client_download(pn, 3),
            "second Sync after cancel must start (not permanent RETRIEVE_BUSY)"
        );
        bridge.cancel_client_download();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn client_have_ids_persist_and_seed_across_bridge_restart() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-client-haves-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let path = dir.join(CLIENT_RETRIEVED_IDS_FILE);
        let tid_a = [0x11u8; 32];
        let tid_b = [0x22u8; 32];
        let lock = Mutex::new(());
        merge_persist_client_have_ids(&lock, &path, &[tid_a]);
        merge_persist_client_have_ids(&lock, &path, &[tid_a, tid_b]);
        let loaded = load_client_have_ids(&path);
        assert_eq!(loaded.len(), 2);
        assert!(loaded.contains(&tid_a));
        assert!(loaded.contains(&tid_b));

        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");
        // Seeded have-ids must survive into the live client (verified via
        // re-persist of an empty merge still retaining disk contents + path).
        assert_eq!(bridge.client_have_path, path);
        let reseeded = load_client_have_ids(&bridge.client_have_path);
        assert_eq!(reseeded.len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quarantine_oversized_legacy_store_moves_aside_and_leaves_path_absent() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-oversized-q-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let store = dir.join("propagation");
        std::fs::create_dir_all(&store).expect("store");
        std::fs::write(store.join("blob"), b"legacy").expect("blob");
        let lock = dir.join("propagation.store-lock");
        std::fs::write(&lock, b"lock").expect("lock");

        let quarantine = quarantine_oversized_legacy_store(&store).expect("quarantine");
        assert!(quarantine.is_dir());
        assert!(quarantine.join("blob").is_file());
        // Path must be absent so open_locked_store can init empty v2 (not MigrationRequired).
        assert!(!store.exists());
        assert!(!lock.exists());
        assert!(
            quarantine
                .with_file_name(format!(
                    "{}.store-lock",
                    quarantine.file_name().unwrap().to_string_lossy()
                ))
                .is_file()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quarantine_oversized_legacy_store_picks_unique_name_when_sibling_exists() {
        const STAMP: u64 = 1_700_000_000;
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-oversized-q-dup-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let store = dir.join("propagation");
        std::fs::create_dir_all(&store).expect("store");
        std::fs::write(store.join("blob"), b"legacy").expect("blob");
        let blocked = dir.join(format!("propagation.oversized-legacy-{STAMP}"));
        std::fs::create_dir_all(&blocked).expect("existing quarantine sibling");
        let expected = dir.join(format!("propagation.oversized-legacy-{STAMP}-1"));

        let quarantine = quarantine_oversized_legacy_store_at(&store, STAMP).expect("quarantine");
        assert!(!store.exists());
        assert_eq!(quarantine, expected);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quarantine_skips_name_when_migration_sibling_exists_for_candidate() {
        const STAMP: u64 = 1_700_000_001;
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-oversized-journal-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let store = dir.join("propagation");
        std::fs::create_dir_all(&store).expect("store");
        std::fs::write(store.join("blob"), b"legacy").expect("blob");
        std::fs::write(
            dir.join(format!("propagation.oversized-legacy-{STAMP}.migration")),
            b"journal",
        )
        .expect("stale journal beside unused quarantine base name");

        let quarantine = quarantine_oversized_legacy_store_at(&store, STAMP).expect("quarantine");
        assert_eq!(
            quarantine,
            dir.join(format!("propagation.oversized-legacy-{STAMP}-1"))
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn source_oversized_legacy_pn_store_does_not_brick_live_attach() {
        let bridge = include_str!("propagation_bridge.rs");
        assert!(
            bridge.contains("is_oversized_legacy_inventory_error")
                && bridge.contains("quarantine_oversized_legacy_store")
                && bridge.contains("starting empty v2 store so live RNS/RRC can attach"),
            "oversized legacy PN migration must quarantine and continue so RRC can attach"
        );
    }

    #[test]
    fn source_client_get_remembers_have_ids_after_complete() {
        let bridge = include_str!("propagation_bridge.rs");
        assert!(
            bridge.contains("add_local_message")
                && bridge.contains("merge_persist_client_have_ids")
                && bridge.contains("client_retrieved_transient_ids.json"),
            "remote /get Completes must seed PropagationClient local_messages + persist"
        );
        assert!(
            bridge.contains("seeded client /get have-ids from disk"),
            "bridge init must rehydrate have-ids before the first Sync"
        );
        assert!(
            bridge.contains("cancel_download"),
            "cancel_client_download must abort mid-transfer (not only Complete/Failed)"
        );
        // Admission must seed the live client before tick so endpoint teardown
        // cannot leave an Accepted token untracked for a later /get.
        assert!(
            bridge.contains("fn admit_downloaded(")
                && bridge.contains("client.add_local_message(transient_id)"),
            "admit_downloaded must call add_local_message on Accepted before tick"
        );
        assert!(
            bridge.contains("-> Vec<LxMessage>")
                && bridge.contains("std::mem::take(&mut *acc).messages"),
            "cancel_client_download must return already-admitted mail for delivery"
        );
        assert!(
            bridge.contains("let started = client.start_download_with_limit")
                && bridge.contains("if started && let Ok(mut acc)"),
            "start_client_download must reset the accumulator only after a successful start"
        );
    }

    #[test]
    fn local_stats_does_not_block_when_node_lock_held() {
        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-local-stats-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");
        let (tx, _rx) = mpsc::channel(8);
        let us = Identity::new();
        let bridge =
            PropagationBridge::new(tx, [0xab; 16], dir.join("store"), &us, &zero_cost_policy())
                .expect("bridge");

        // Prime cache while uncontended.
        assert_eq!(bridge.local_stats(), (0, 0));

        let node = Arc::clone(&bridge.local_node);
        let (held_tx, held_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let joiner = std::thread::spawn(move || {
            let guard = node.lock().expect("hold node");
            held_tx.send(()).expect("signal held");
            let _ = release_rx.recv();
            drop(guard);
        });
        held_rx.recv().expect("lock held");

        let started = Instant::now();
        let stats = bridge.local_stats();
        let elapsed = started.elapsed();
        assert_eq!(stats, (0, 0));
        assert!(
            elapsed < Duration::from_millis(200),
            "local_stats must not wait on a held local_node lock (elapsed={elapsed:?})"
        );

        release_tx.send(()).expect("release");
        joiner.join().expect("holder");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn source_host_peer_sync_idle_gate_and_policy_start() {
        let live = include_str!("live.rs");
        assert!(
            live.contains("drive_local_host_peer_sync"),
            "maintenance must drive host peer sync when serving"
        );
        assert!(
            live.contains("is_local_serving()")
                && live.contains("!propagation.sync_active()")
                && live.contains("!propagation.client_download_active()")
                && live.contains("propagation_sync_target().is_none()"),
            "peer sync tick must require serving + idle + no client /get + no sync target"
        );
        assert!(
            live.contains("start_sync_with_policy"),
            "host peer loop must start policy-aware sync"
        );
        assert!(
            live.contains("LinkCostTooHigh")
                && live.contains("mark_offer_generation_processed(offer_generation)"),
            "host peer loop must skip a peer whose announced link cost is above the sidecar budget"
        );
        assert!(
            live.contains("queue_post_peer_get")
                && live.contains("take_pending_post_peer_get")
                && live.contains("emit_ui")
                && live.contains("get_post_peer"),
            "peer /offer Complete must sequence silent client /get"
        );
        let queue_at = live
            .find("propagation.queue_post_peer_get(peer_hash);")
            .expect("post-peer get queue");
        let queue_gate = &live[queue_at.saturating_sub(280)..queue_at];
        assert!(
            !queue_gate.contains("has_inflight_propagation_link_deposit"),
            "offer Complete must record the peer inbox pull even if another PN deposit holds the Link"
        );
        let take_at = live
            .find("propagation.take_pending_post_peer_get()")
            .expect("post-peer get take");
        let take_gate = &live[take_at..take_at.saturating_add(1200).min(live.len())];
        assert!(
            take_gate.contains("has_inflight_propagation_link_deposit")
                && take_gate.contains("queue_post_peer_get(peer_hash)"),
            "queued post-peer /get must defer and requeue while a Link deposit is in flight"
        );
        assert!(
            live.contains("HOST_PERIODIC_GET_INTERVAL")
                && live.contains("next_host_periodic_get_target")
                && live.contains("get_periodic"),
            "Host serving must schedule periodic silent /get when idle"
        );
        assert!(
            live.contains("request_inbox_drain")
                && live.contains("take_inbox_drain_request")
                && live.contains("\"local_auto\""),
            "inbound peer accept must auto-drain store into Chat"
        );
        let serve = include_str!("propagation_serve.rs");
        assert!(
            serve.contains("on_inbound_accepted") && serve.contains("accepted > 0"),
            "serve Resource accept must signal inbox drain"
        );
        let bridge = include_str!("propagation_bridge.rs");
        assert!(
            bridge.contains("start_sync_with_policy"),
            "bridge must expose policy sync for host peer loop"
        );
        assert!(
            !bridge.contains("#[cfg(test)]\npub(crate) const MAX_GROUND_LINK_COST")
                && bridge.contains("fn refuse_over_budget_link_cost")
                && bridge.contains("refuse_over_budget_link_cost(remote_hash)")
                && bridge.contains("refuse_over_budget_link_cost(policy.peer_hash)")
                && bridge.contains("refuse_over_budget_link_cost(pn_hash)"),
            "production peer /offer and client /get must refuse announced link costs above the sidecar budget"
        );
        assert!(
            bridge.contains("apply_peer_sync_terminal")
                && bridge.contains("sync_complete")
                && bridge.contains("mark_offer_generation_processed")
                && bridge.contains("PeerSyncEvent::Handled")
                && bridge.contains("PeerSyncEvent::OfferAnswered")
                && bridge.contains("save_peer"),
            "host sync tick must apply lxmd peer terminal + handled updates"
        );
        // Inbox retrieval is the client `/get` download, driven from live.rs; the
        // bridge only logs peer-sync (`/offer`) outcomes, never inbox retrieval.
        assert!(
            bridge.contains("peer_outcome"),
            "peer sync Completes must log peer-sync (not retrieve) telemetry"
        );
        assert!(
            live.contains("propagation-retrieve"),
            "client /get download must log inbox retrieve telemetry"
        );
        // The `/get` pull must stay wired: PropagationClient owned by the bridge,
        // driven from live.rs, so PN→inbox retrieval cannot silently regress.
        assert!(
            bridge.contains("PropagationClient") && bridge.contains("poll_client_download"),
            "bridge must own the PropagationClient `/get` pull"
        );
        assert!(
            live.contains("spawn_client_download_driver") && live.contains("start_client_download"),
            "live sync must drive the client `/get` download"
        );
        // Remote sync must hard-fail when no path exists (same as offer probe) instead of
        // starting Establishing and timing out in the renderer. Shared helper keeps probe +
        // Sync on one PATH_UNKNOWN gate (no discarded `let _path_ok`).
        assert!(
            live.contains("async fn ensure_propagation_path_or_unknown")
                && live.contains("Err(\"PROPAGATION_PATH_UNKNOWN\".into())"),
            "shared path gate must return PROPAGATION_PATH_UNKNOWN"
        );
        let sync_fn_start = live
            .find("pub async fn start_propagation_sync")
            .expect("start_propagation_sync");
        let sync_fn = &live[sync_fn_start..];
        let sync_fn_end = sync_fn[1..]
            .find("\n    pub ")
            .map_or(sync_fn.len(), |idx| idx + 1);
        let sync_body = &sync_fn[..sync_fn_end];
        assert!(
            sync_body.contains("ensure_propagation_path_or_unknown"),
            "start_propagation_sync must use shared path gate"
        );
        assert!(
            !sync_body.contains("let _path_ok"),
            "start_propagation_sync must not discard ensure_path_for_direct"
        );
        let path_gate_at = sync_body
            .find("ensure_propagation_path_or_unknown")
            .expect("path gate in start_propagation_sync");
        let get_at = sync_body
            .find("spawn_client_download_driver")
            .expect("client /get driver in start_propagation_sync");
        assert!(
            path_gate_at < get_at,
            "path gate must run before client /get download"
        );
        // Peer `/offer` inventory sync belongs on the host peer loop. User Sync that
        // starts peer sync with a nonempty messagestore hangs at AwaitingResponse.
        assert!(
            !sync_body.contains("start_sync(hash"),
            "user Sync must not start peer /offer inventory sync"
        );
        assert!(
            sync_body.contains("peer /offer deferred to host loop")
                || sync_body.contains("peerOfferSkipped"),
            "user Sync must document /get-primary peer-offer skip"
        );
        // Offer probe: same path gate as Sync, and still validates remotes speak `/offer`.
        let probe_start = live
            .find("pub async fn probe_propagation_offer")
            .expect("probe_propagation_offer");
        let probe_fn = &live[probe_start..];
        let probe_end = probe_fn[1..]
            .find("\n    pub ")
            .map_or(probe_fn.len(), |idx| idx + 1);
        let probe_body = &probe_fn[..probe_end];
        assert!(
            sync_body.contains("ensure_propagation_path_or_unknown(&dest_hex, false)"),
            "start_propagation_sync must use cached path on first attempt"
        );
        assert!(
            probe_body.contains("ensure_propagation_path_or_unknown(&dest_hex, true)"),
            "offer probe must force-refresh path"
        );
        assert!(
            live.contains("propagation_download_attempt_failover")
                && live.contains("propagation_establish_fail_message"),
            "client /get driver must failover and prefer granular establish errors"
        );
        assert!(
            bridge.contains("client.last_establish_error()"),
            "poll_client_download must read PropagationClient establish error"
        );
        assert!(
            probe_body.contains("ensure_propagation_path_or_unknown"),
            "offer probe must use the same shared path gate as Sync"
        );
        assert!(
            probe_body.contains("start_sync(hash"),
            "offer probe must still exercise peer /offer"
        );
        // Configured-row Sync must not accept via the persistence stub while live is None.
        let stack_sync = include_str!("mod.rs");
        let by_id_start = stack_sync
            .find("pub async fn start_propagation_sync(&self, propagation_id: &str)")
            .expect("start_propagation_sync by id");
        let by_id = &stack_sync[by_id_start..];
        let by_id_end = by_id[1..]
            .find("\n    pub ")
            .map_or(by_id.len(), |idx| idx + 1);
        let by_id_body = &by_id[..by_id_end];
        assert!(
            by_id_body.contains("PROPAGATION_STACK_NOT_LIVE"),
            "by-id Sync must hard-fail when RNS live is not attached"
        );
        assert!(
            by_id_body.contains("if is_local")
                && by_id_body.contains("let Some(live) = self.live_opt() else")
                && by_id_body.contains("PROPAGATION_STACK_NOT_LIVE"),
            "local-prop Sync must return PROPAGATION_STACK_NOT_LIVE when live is None (not Ok+100%)"
        );
        assert!(
            by_id_body.contains("#[cfg(not(feature = \"rns-stack\"))]"),
            "persistence stub Sync must stay gated behind not(rns-stack)"
        );
    }

    /// End-to-end wiring graph for Host PN fabric → Chat (non-flaky source contracts).
    #[test]
    fn source_local_pn_fabric_to_chat_wiring() {
        let serve = include_str!("propagation_serve.rs");
        let bridge = include_str!("propagation_bridge.rs");
        let live = include_str!("live.rs");
        assert!(
            serve.contains("on_inbound_accepted") && serve.contains("accepted > 0"),
            "serve accept → drain signal"
        );
        assert!(
            bridge.contains("fn request_inbox_drain")
                && bridge.contains("fn take_inbox_drain_request"),
            "bridge must expose coalesced inbox drain request"
        );
        assert!(
            live.contains("take_inbox_drain_request")
                && live.contains(
                    "spawn_local_inbox_drain(\n                        &local_drain_tasks,"
                )
                && live.contains("\"local_auto\""),
            "maintenance drain when requested, through the shared drain unit"
        );
        assert!(
            !live.contains("bridge.take_local_inbox()"),
            "every local inbox drain goes through spawn_local_inbox_drain, which keeps mail until \
             the app confirms it"
        );
        assert!(
            live.contains("queue_post_peer_get")
                && live.contains("spawn_client_download_driver_task")
                && live.contains("false,"),
            "peer terminal → silent /get (emit_ui false)"
        );
        assert!(
            live.contains("delivery_callback")
                && live.contains("get_post_peer")
                && live.contains("get_periodic"),
            "/get Complete → delivery_callback (post-peer + periodic paths)"
        );
        assert!(
            bridge.contains("apply_peer_sync_terminal")
                && bridge.contains("PeerSyncEvent::Handled"),
            "peer terminal bookkeeping must stay wired"
        );
        let sync_fn_start = live
            .find("pub async fn start_propagation_sync")
            .expect("start_propagation_sync");
        let sync_fn = &live[sync_fn_start..];
        let sync_fn_end = sync_fn[1..]
            .find("\n    pub ")
            .map_or(sync_fn.len(), |idx| idx + 1);
        let sync_body = &sync_fn[..sync_fn_end];
        assert!(
            !sync_body.contains("start_sync(hash"),
            "user Sync remains /get-primary (no peer start_sync)"
        );
        assert!(
            sync_body.contains("spawn_client_download_driver") && sync_body.contains("true,"),
            "user Sync still drives UI client /get"
        );
    }

    /// Auto deposits on discovered PNs, so a newly heard announce must refresh the cascade
    /// shortlist immediately instead of waiting for a settings write or stack restart.
    #[test]
    fn source_announce_handler_rebuilds_pn_cascade_candidates() {
        let live = include_str!("live.rs");
        let handler_start = live
            .find("pub fn register_propagation_announce_handler")
            .expect("propagation announce handler");
        let rest = &live[handler_start..];
        let handler_end = rest[1..]
            .find("\n    pub fn ")
            .map_or(rest.len(), |idx| idx + 1);
        assert!(
            rest[..handler_end].contains("rebuild_pn_cascade_candidates("),
            "announce handler must rebuild cascade candidates when a PN is heard"
        );
        assert!(
            live.contains("async fn rebuild_pn_cascade_candidates("),
            "cascade rebuild must be shared with refresh_pn_cascade_candidates"
        );
    }
}
