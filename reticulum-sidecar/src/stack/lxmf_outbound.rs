//! LXMF outbound delivery loop (Direct / Propagated) via DeliveryLinks.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};

use bytes::Bytes;
use lxmf_core::constants::{
    DELIVERY_RETRY_WAIT, DeliveryMethod, MAX_DELIVERY_ATTEMPTS, PATH_REQUEST_WAIT,
};
use lxmf_core::delivery_links::{DeliveryFailure, DeliveryLinks, DeliveryResult};
use lxmf_core::message::{LxMessage, MessageError};
use lxmf_core::propagation_link::PropagationLinkSlot;
use lxmf_core::propagation_node::PropagationNode;
use lxmf_core::propagation_send::{
    AdvertisedNodePolicy, EncryptionBinding, PreparedNode, PropagationEnvelope,
};
use lxmf_core::router::{
    DirectReusableLinkState, LinkDeliveryPlan, LxmRouter, MediumSnapshot, OutboundAction,
    OutboundInputs, RouteInfo, SendError,
};
use lxmf_core::stamper;
use rns_identity::identity::Identity;
use rns_transport::messages::{TransportMessage, TransportQuery};
use tokio::sync::broadcast;
use tokio::sync::mpsc;

use super::super::auto_path_policy::{
    prefer_ifaces_for_failover, should_preempt_auto_for_private_direct,
    should_prefer_private_after_auto_failure,
};
use super::super::path_failover::{
    IFACE_SUPPRESS_SECS, build_path_failover_control_ops, push_tried_iface,
    should_retry_direct_path_failover,
};
use super::super::types::InterfaceRow;
use super::super::via::classify_interface;
use super::parse_hash16;
use super::pn_cascade::{
    PnCascadeCandidate, build_pn_cascade_order, cascade_has_capacity, pick_next_pn_cascade,
};

const PATH_REQUEST_BACKOFF_SECS: f64 = 20.0;
const PATH_REQUEST_MAX_ATTEMPTS: u32 = 12;

/// Per-message Direct path exhaustion before preferred-PN fallback.
#[derive(Debug, Clone, Default)]
struct DirectPathFailoverState {
    rounds: u8,
    blocked_vias: Vec<String>,
    tried_interfaces: Vec<String>,
}

/// One GetPathTable row mirrored into the outbound driver cache.
#[derive(Debug, Clone)]
pub struct PathTableRoute {
    pub hash: [u8; 16],
    pub hops: u8,
    pub hex_key: String,
    pub interface: Option<String>,
    pub via: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PathRequestDecision {
    Send,
    Backoff,
    MaxAttempts,
}

/// Rate-limits `RequestPath` when the transport channel is full (avoids retry storms).
struct PathRequestGate {
    backoff_until: HashMap<[u8; 16], f64>,
    fail_count: HashMap<[u8; 16], u32>,
    last_warn_at: HashMap<[u8; 16], f64>,
}

impl PathRequestGate {
    fn new() -> Self {
        Self {
            backoff_until: HashMap::new(),
            fail_count: HashMap::new(),
            last_warn_at: HashMap::new(),
        }
    }

    fn clear_destination(&mut self, dest: [u8; 16]) {
        self.backoff_until.remove(&dest);
        self.fail_count.remove(&dest);
        self.last_warn_at.remove(&dest);
    }

    fn clear_all(&mut self) {
        self.backoff_until.clear();
        self.fail_count.clear();
        self.last_warn_at.clear();
    }

    fn decide(&self, dest: [u8; 16], now: f64) -> PathRequestDecision {
        if self.fail_count.get(&dest).copied().unwrap_or(0) >= PATH_REQUEST_MAX_ATTEMPTS {
            return PathRequestDecision::MaxAttempts;
        }
        if let Some(until) = self.backoff_until.get(&dest)
            && now < *until
        {
            return PathRequestDecision::Backoff;
        }
        PathRequestDecision::Send
    }

    fn record_send(&mut self, dest: [u8; 16], now: f64) {
        self.backoff_until
            .insert(dest, now + PATH_REQUEST_BACKOFF_SECS);
    }

    fn record_queue_failure(&mut self, dest: [u8; 16], now: f64) {
        *self.fail_count.entry(dest).or_insert(0) += 1;
        self.backoff_until
            .insert(dest, now + PATH_REQUEST_BACKOFF_SECS);
    }

    fn should_warn(&mut self, dest: [u8; 16], now: f64) -> bool {
        let last = self.last_warn_at.get(&dest).copied().unwrap_or(0.0);
        if now - last >= PATH_REQUEST_BACKOFF_SECS {
            self.last_warn_at.insert(dest, now);
            true
        } else {
            false
        }
    }
}

/// Cap on distinct message hashes retained in `pn_cascade_tried` (memory bound under
/// announce/outbound floods — eviction prefers keys not in pending deposit/target maps).
const PN_CASCADE_TRIED_MAX: usize = 256;
/// After a PN-level pack failure (stamp generation for that PN's cost), skip the PN for later
/// messages for this long instead of re-failing each one.
const PN_PACK_COOLDOWN_SECS: f64 = 300.0;
const PN_PACK_COOLDOWN_MAX: usize = 64;

/// Why [`LxmfOutboundDriver::pack_for_propagation`] could not build a propagation wrapper.
#[derive(Debug)]
enum PackPropagationError {
    /// Recipient identity key unknown — specific to this message's destination.
    NoRecipientKey,
    /// Envelope construction failed (encrypt / size / signature) — specific to this message.
    Envelope(MessageError),
    /// Packing for this PN failed (stamp generation at the PN's cost) — PN-level.
    Pack(MessageError),
}

impl PackPropagationError {
    /// True when the failure is about the PN (not this message), so other messages would fail
    /// against the same PN too.
    fn is_pn_level(&self) -> bool {
        matches!(self, Self::Pack(_))
    }
}

impl std::fmt::Display for PackPropagationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoRecipientKey => write!(f, "no recipient identity key"),
            Self::Envelope(e) => write!(f, "propagation envelope build failed: {e}"),
            Self::Pack(e) => write!(f, "pack for propagation node failed: {e}"),
        }
    }
}
/// After this many sync/pending PN-link deferrals, advance to the next cascade PN so a
/// busy preferred PN cannot storm-defer the same deposit forever.
const PN_DEPOSIT_DEFER_ADVANCE_AFTER: u32 = 8;

/// `PropagationEnvelope::pack_for` transfer ceiling (kB) when the caller enforces the PN's
/// `propagation_max_message_size` itself (distinct terminal error). Effectively unbounded.
const PN_ENVELOPE_UNBOUNDED_TRANSFER_LIMIT_KB: f64 = 1.0e12;

/// Correlatable ids for an in-flight Propagated deposit (`pn_hash`, optional `transient_id`).
type PendingPnDeposit = ([u8; 16], Option<[u8; 32]>);
/// Validated PN stamp entry: (transient_id, lxmf_data, stamp_value, stamp_data).
type ValidatedPnStamp = ([u8; 32], Vec<u8>, f64, [u8; 32]);

/// Result of depositing into the local hosted PN without LinkDelivery.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InProcessDepositOutcome {
    Completed,
    /// PropagationNode mutex contended — requeue; never self-Link.
    Busy,
    /// Unpack/stamp/accept failed — advance cascade; never self-Link.
    Failed,
}

fn enqueue_router(router: &mut LxmRouter, message: LxMessage) -> Result<(), SendError> {
    router.try_send(message)
}

/// Update an existing `pending_outbound` row after `DeliverOverLink` (rsLXMF 1.5).
/// Resets `Outbound` so the next tick can emit another in-process deposit attempt.
fn refresh_pending_outbound(router: &mut LxmRouter, mut message: LxMessage) {
    use lxmf_core::constants::MessageState;
    message.state = MessageState::Outbound;
    let hash = message.message_id();
    if let Some(slot) = router
        .pending_outbound
        .iter_mut()
        .find(|m| m.message_id() == hash)
    {
        *slot = message;
        return;
    }
    if let Err(error) = router.try_send(message) {
        tracing::warn!(
            target: "lxmf-outbound",
            msg = %hex::encode(hash),
            error = %error,
            "refresh_pending_outbound: message missing from queue"
        );
        let _ = take_send_error_message(error);
    }
}

fn take_send_error_message(error: SendError) -> Box<LxMessage> {
    match error {
        SendError::MissingOutboundPropagationNode(message)
        | SendError::TicketPreparation { message, .. }
        | SendError::ContentTooLarge { message, .. } => message,
    }
}

pub struct LxmfOutboundDriver {
    transport_tx: mpsc::Sender<TransportMessage>,
    link_delivery: DeliveryLinks,
    route_hops: HashMap<[u8; 16], u8>,
    known_identities: HashMap<String, [u8; 64]>,
    /// Dest hashes pinned for in-flight propagation sync (LRPROOF needs pubkey).
    /// Eviction must not remove these while Establishing.
    pinned_identities: HashMap<String, [u8; 64]>,
    path_table_hashes: HashSet<String>,
    /// Last known path interface name per destination (from GetPathTable).
    path_interfaces: HashMap<[u8; 16], String>,
    /// Last known next-hop via hash hex per destination.
    path_vias: HashMap<[u8; 16], String>,
    /// Local interface rows (config + live status) for Auto / private LAN policy.
    interfaces: Vec<InterfaceRow>,
    /// Until this unix time, treat Auto as delivery-degraded for private preempt
    /// (Auto status may still report "up" after a Direct failure on Auto).
    auto_delivery_degraded_until: f64,
    path_request_gate: PathRequestGate,
    /// Per-message PN hashes already tried in the Direct→Propagated cascade.
    pn_cascade_tried: HashMap<[u8; 32], HashSet<[u8; 16]>>,
    /// PNs that failed packing at PN level → unix-seconds until which the cascade skips them.
    pn_pack_cooldown_until: HashMap<[u8; 16], f64>,
    /// Message hashes whose current cascade step is a local-prop (offline) deposit.
    pn_cascade_local: HashSet<[u8; 32]>,
    /// Enabled PN candidates + preferred hash for cascade ordering.
    pn_cascade_candidates: Vec<PnCascadeCandidate>,
    preferred_pn_hash: Option<[u8; 16]>,
    /// Consecutive DeliverPropagated deferrals while PN link busy (per message).
    pn_deposit_defer_counts: HashMap<[u8; 32], u32>,
    /// Direct link failures still exhausting alternate path slots / ifaces.
    direct_path_failovers: HashMap<[u8; 32], DirectPathFailoverState>,
    /// When set, remote propagation sync holds a Link to this dest — do not race deposits.
    propagation_sync_target: Option<[u8; 16]>,
    /// Ownership token of the newest user Sync run (0 = none). Superseded runs for the
    /// same PN must not pin or clear pins/target — the target hash alone cannot tell them apart.
    propagation_sync_owner: u64,
    propagation_sync_owner_seq: u64,
    /// In-flight Propagated deposits: message_hash → (pn_hash, transient_id).
    pending_pn_deposits: HashMap<[u8; 32], PendingPnDeposit>,
    /// Per-message PN target for the current cascade step (avoids retargeting the
    /// router-global `outbound_propagation_node` for concurrent sends).
    pending_pn_targets: HashMap<[u8; 32], [u8; 16]>,
    /// When local-prop is serving, cascade deposits go in-process (no self-Link).
    local_prop_node: Option<Arc<Mutex<PropagationNode>>>,
    /// Effective PN deposit size limit (from `propagation_limit_kb`).
    propagation_max_message_size: usize,
    /// Optional durable store for signed outbound resume across restarts.
    resumable_store: Option<std::sync::Arc<crate::stack::lxmf_resumable_store::LxmfResumableStore>>,
}

impl LxmfOutboundDriver {
    pub fn new(
        transport_tx: mpsc::Sender<TransportMessage>,
        identity: &Identity,
        self_lxmf_hash: &str,
    ) -> Self {
        let mut driver = Self {
            transport_tx: transport_tx.clone(),
            link_delivery: DeliveryLinks::new(transport_tx, identity.clone()),
            route_hops: HashMap::new(),
            known_identities: HashMap::new(),
            pinned_identities: HashMap::new(),
            propagation_sync_owner: 0,
            propagation_sync_owner_seq: 0,
            path_table_hashes: HashSet::new(),
            path_interfaces: HashMap::new(),
            path_vias: HashMap::new(),
            interfaces: Vec::new(),
            auto_delivery_degraded_until: 0.0,
            path_request_gate: PathRequestGate::new(),
            pn_cascade_tried: HashMap::new(),
            pn_pack_cooldown_until: HashMap::new(),
            pn_cascade_local: HashSet::new(),
            pn_cascade_candidates: Vec::new(),
            preferred_pn_hash: None,
            pn_deposit_defer_counts: HashMap::new(),
            direct_path_failovers: HashMap::new(),
            propagation_sync_target: None,
            pending_pn_deposits: HashMap::new(),
            pending_pn_targets: HashMap::new(),
            local_prop_node: None,
            propagation_max_message_size:
                crate::stack::pn_hosting_policy::DEFAULT_PROPAGATION_LIMIT_KB.saturating_mul(1024),
            resumable_store: None,
        };
        // Runtime Links stamp requests from the destination's announced link cost.
        driver.register_identity_key(self_lxmf_hash, identity.get_public_key());
        driver
    }

    pub fn set_resumable_store(
        &mut self,
        store: std::sync::Arc<crate::stack::lxmf_resumable_store::LxmfResumableStore>,
    ) {
        self.resumable_store = Some(store);
    }

    fn clear_resumable(&self, hash: &[u8; 32]) {
        if let Some(store) = &self.resumable_store {
            let hex_hash = hex::encode(hash);
            if let Err(e) = store.delete(&hex_hash) {
                tracing::debug!(
                    target: "lxmf-outbound",
                    message_hash = %hex_hash,
                    error = %e,
                    "failed to clear resumable outbound row"
                );
            }
        }
    }

    /// Clear a resumable row only when it still matches `method_label` (this attempt).
    /// A later cascade/retry may have overwritten the row with a different method —
    /// leave that newer ownership alone.
    fn clear_resumable_owned(&self, hash: &[u8; 32], method_label: &str) {
        if let Some(store) = &self.resumable_store {
            let hex_hash = hex::encode(hash);
            match store.delete_if_method(&hex_hash, method_label) {
                Ok(true | false) => {}
                Err(e) => {
                    tracing::debug!(
                        target: "lxmf-outbound",
                        message_hash = %hex_hash,
                        method = %method_label,
                        error = %e,
                        "failed to clear owned resumable outbound row"
                    );
                }
            }
        }
    }

    /// Forward inbound LXMF that arrives on outbound-initiated reusable Direct links.
    ///
    /// Without this, peers Ack on the backchannel (LinkProof) but the plaintext is
    /// dropped before `delivery_callback` — the classic “first reply Ack’d, second shows”
    /// Chat gap after a mesh-client Direct send.
    pub fn set_inbound_packet_sender(&mut self, tx: mpsc::UnboundedSender<(Vec<u8>, [u8; 16])>) {
        self.link_delivery.set_inbound_packet_sender(tx);
    }

    pub fn register_identity_key(&mut self, dest_hash_hex: &str, public_key: [u8; 64]) {
        let key = dest_hash_hex.to_lowercase();
        if !self.known_identities.contains_key(&key)
            && self.known_identities.len() >= MAX_KNOWN_IDENTITIES
        {
            // Evict an arbitrary unpinned entry to bound memory under announce floods.
            let evict = self
                .known_identities
                .keys()
                .find(|k| !self.pinned_identities.contains_key(k.as_str()))
                .cloned();
            if let Some(oldest) = evict {
                self.known_identities.remove(&oldest);
            }
        }
        self.known_identities.insert(key.clone(), public_key);
        if self.pinned_identities.contains_key(&key) {
            self.pinned_identities.insert(key, public_key);
        }
    }

    /// Pin a destination pubkey for the active propagation sync so announce-flood
    /// eviction cannot drop it before LRPROOF validation.
    pub fn pin_identity_for_propagation(&mut self, dest_hash_hex: &str, public_key: [u8; 64]) {
        let key = dest_hash_hex.to_lowercase();
        self.known_identities.insert(key.clone(), public_key);
        self.pinned_identities.insert(key, public_key);
    }

    /// Pin the already-known pubkey for `dest_hash_hex`; false when no key is known.
    pub fn pin_known_identity_for_propagation(&mut self, dest_hash_hex: &str) -> bool {
        match self.public_key_for(dest_hash_hex) {
            Some(public_key) => {
                self.pin_identity_for_propagation(dest_hash_hex, public_key);
                true
            }
            None => false,
        }
    }

    pub fn clear_propagation_identity_pins(&mut self) {
        self.pinned_identities.clear();
    }

    /// Start a user Sync run; any earlier run loses ownership.
    pub fn begin_propagation_sync_owner(&mut self) -> u64 {
        self.propagation_sync_owner_seq += 1;
        self.propagation_sync_owner = self.propagation_sync_owner_seq;
        self.propagation_sync_owner
    }

    pub fn owns_propagation_sync(&self, token: u64) -> bool {
        token != 0 && self.propagation_sync_owner == token
    }

    /// Pin the known pubkey only while `token` is the active Sync run.
    pub fn pin_known_identity_for_propagation_owned(
        &mut self,
        token: u64,
        dest_hash_hex: &str,
    ) -> bool {
        self.owns_propagation_sync(token) && self.pin_known_identity_for_propagation(dest_hash_hex)
    }

    /// Drop pins (and the target latch when it is still `hash`) only if `token` is the
    /// active Sync run. Returns false for a superseded run, leaving the newer run untouched.
    pub fn release_propagation_sync_owner(&mut self, token: u64, hash: [u8; 16]) -> bool {
        if !self.owns_propagation_sync(token) {
            return false;
        }
        self.propagation_sync_owner = 0;
        self.clear_propagation_identity_pins();
        if self.propagation_sync_target == Some(hash) {
            self.propagation_sync_target = None;
        }
        true
    }

    /// Mark (or clear) the remote PN currently owned by an in-flight propagation sync.
    pub fn set_propagation_sync_target(&mut self, dest: Option<[u8; 16]>) {
        self.propagation_sync_target = dest;
    }

    /// Remote PN currently reserved for user Sync / deposit (blocks host peer-sync).
    pub fn propagation_sync_target(&self) -> Option<[u8; 16]> {
        self.propagation_sync_target
    }

    /// Cancel an in-flight Direct link delivery for `hash` and drop per-message cascade
    /// bookkeeping so a later retry starts clean. Returns whether a link-side delivery
    /// (active or queued behind a reusable link) was cancelled.
    pub fn cancel_message(&mut self, hash: &[u8; 32]) -> bool {
        let cancelled = self.link_delivery.cancel(hash);
        self.pn_cascade_tried.remove(hash);
        self.pn_cascade_local.remove(hash);
        self.pn_deposit_defer_counts.remove(hash);
        self.direct_path_failovers.remove(hash);
        self.pending_pn_targets.remove(hash);
        self.pending_pn_deposits.remove(hash);
        // Drop durable resume bytes so a cancelled send cannot be restored after restart.
        self.clear_resumable(hash);
        cancelled
    }

    /// True when a packed deposit / Direct session already holds work for `dest`.
    /// Idle reusable Links do not count: 1.6.1 keeps those open for the next message.
    pub fn has_inflight_delivery_to(&self, dest: &[u8; 16]) -> bool {
        if self
            .pending_pn_deposits
            .values()
            .any(|(pn_hash, _)| pn_hash == dest)
        {
            return true;
        }
        if let Some(snapshot) = self.link_delivery.direct_link_snapshot(dest)
            && (snapshot.queued_deliveries > 0 || snapshot.in_flight_deliveries > 0)
        {
            return true;
        }
        if let Some(snapshot) = self.link_delivery.backchannel_link_snapshot(dest)
            && snapshot.in_flight_deliveries > 0
        {
            return true;
        }
        matches!(
            self.link_delivery.propagation_link_state(dest),
            DirectReusableLinkState::Pending
        )
    }

    /// In-process local PN deposits never open the shared Offline Inbox Link.
    fn deposit_uses_propagation_link(&self, msg_hash: &[u8; 32]) -> bool {
        !(self.pn_cascade_local.contains(msg_hash) && self.local_prop_node.is_some())
    }

    /// True when a Link-using deposit to any PN currently holds the shared slot.
    pub fn has_inflight_propagation_link_deposit(&self) -> bool {
        self.pending_pn_deposits
            .keys()
            .any(|msg_hash| self.deposit_uses_propagation_link(msg_hash))
    }

    /// Link-using deposit in flight to a PN other than `dest`.
    pub fn has_inflight_propagation_link_deposit_except(&self, dest: &[u8; 16]) -> bool {
        self.pending_pn_deposits
            .iter()
            .any(|(msg_hash, (pn_hash, _))| {
                pn_hash != dest && self.deposit_uses_propagation_link(msg_hash)
            })
    }

    /// Deposit over the Offline Inbox Link shared with `PropagationClient`.
    pub fn set_propagation_link_slot(&mut self, slot: PropagationLinkSlot) {
        self.link_delivery.set_propagation_link_slot(slot);
    }

    /// Wire (or clear) the in-process local PropagationNode for cascade Completes.
    ///
    /// When set, `pn_cascade_local` deposits call `accept_stamped_propagated_blob` directly
    /// instead of opening a self-Link (official PN parity: host store, not loopback Link).
    pub fn set_local_prop_node(&mut self, node: Option<Arc<Mutex<PropagationNode>>>) {
        self.local_prop_node = node;
    }

    /// Update the PN deposit size ceiling used for oversize preflight.
    pub fn set_propagation_max_message_size(&mut self, max_bytes: usize) {
        self.propagation_max_message_size = max_bytes.max(1);
    }

    pub fn known_identities_for_propagation(&self) -> HashMap<String, [u8; 64]> {
        let mut out = self.known_identities.clone();
        for (k, v) in &self.pinned_identities {
            out.insert(k.clone(), *v);
        }
        out
    }

    #[allow(clippy::unused_self)] // method slot mirrors other LxmfOutboundDriver mutators
    pub fn set_propagation_node(&mut self, router: &mut LxmRouter, hash: Option<[u8; 16]>) {
        self.preferred_pn_hash = hash;
        router.set_outbound_propagation_node(hash);
    }

    /// Preferred / outbound PN hash used for cascade and Host periodic `/get`.
    pub fn preferred_pn_hash(&self) -> Option<[u8; 16]> {
        self.preferred_pn_hash
    }

    /// Refresh enabled PN candidates used after Direct path failover exhausts.
    /// Returns `false` when the list is unchanged. Logs at INFO only when the candidate
    /// count changes; Auto re-ranking (reorder / top-N swap) logs at DEBUG; hops / medium
    /// refreshes alone are stored silently.
    pub fn set_pn_cascade_candidates(&mut self, candidates: Vec<PnCascadeCandidate>) -> bool {
        if candidates == self.pn_cascade_candidates {
            return false;
        }
        let preferred = self
            .preferred_pn_hash
            .map(hex::encode)
            .unwrap_or_else(|| "none".into());
        match pn_cascade_change_log_level(&self.pn_cascade_candidates, &candidates) {
            Some(tracing::Level::INFO) => tracing::info!(
                target: "lxmf-outbound",
                count = candidates.len(),
                preferred = %preferred,
                "PN cascade candidates updated"
            ),
            Some(_) => tracing::debug!(
                target: "lxmf-outbound",
                count = candidates.len(),
                preferred = %preferred,
                ids = %candidates
                    .iter()
                    .map(|c| c.id.as_str())
                    .collect::<Vec<_>>()
                    .join(","),
                "PN cascade candidates reranked"
            ),
            None => {}
        }
        self.pn_cascade_candidates = candidates;
        true
    }

    /// Refresh local path cache from transport GetPathTable rows.
    pub fn update_path_table(&mut self, entries: &[PathTableRoute]) {
        self.route_hops.clear();
        self.path_table_hashes.clear();
        self.path_interfaces.clear();
        self.path_vias.clear();
        for entry in entries {
            self.route_hops.insert(entry.hash, entry.hops.max(1));
            self.path_table_hashes.insert(entry.hex_key.to_lowercase());
            self.path_request_gate.clear_destination(entry.hash);
            if let Some(name) = entry
                .interface
                .as_ref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                self.path_interfaces.insert(entry.hash, name.to_string());
            }
            if let Some(via_hex) = entry
                .via
                .as_ref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                self.path_vias.insert(entry.hash, via_hex.to_string());
            }
        }
    }

    /// Refresh local interface rows used for Auto / private LAN Direct policy.
    pub fn update_interfaces(&mut self, interfaces: Vec<InterfaceRow>) {
        self.interfaces = interfaces;
    }

    /// Remove a single destination from the local path cache (e.g. after transport DropPath).
    pub fn clear_path_to(&mut self, destination_hex: &str) {
        let key = destination_hex.to_lowercase();
        self.path_table_hashes.remove(&key);
        if let Ok(dest) = parse_hash16(&key) {
            self.route_hops.remove(&dest);
            self.path_interfaces.remove(&dest);
            self.path_vias.remove(&dest);
            self.path_request_gate.clear_destination(dest);
        }
    }

    /// Drop the whole local path cache (after transport `DropPathTable`). Leaves the
    /// cache empty rather than refreshing, so routes reappear only via new announces.
    pub fn clear_all_paths(&mut self) {
        self.route_hops.clear();
        self.path_table_hashes.clear();
        self.path_interfaces.clear();
        self.path_vias.clear();
        self.path_request_gate.clear_all();
    }

    pub fn has_path_to(&self, destination_hex: &str) -> bool {
        self.path_table_hashes
            .contains(&destination_hex.to_lowercase())
    }

    /// Cached path-table hops and egress interface for a destination, when known.
    ///
    /// Used by PN Sync / silent `/get` to scale `Link::new_initiator` hops for RF/BLE
    /// before the first establish attempt (network default would under-budget RF).
    pub fn path_route_for(&self, dest: &[u8; 16]) -> Option<(u8, Option<String>)> {
        let hops = self.route_hops.get(dest).copied()?;
        let iface = self.path_interfaces.get(dest).cloned();
        Some((hops.max(1), iface))
    }

    fn enqueue_or_fail(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        message: LxMessage,
    ) -> bool {
        match enqueue_router(router, message) {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(
                    target: "lxmf-outbound",
                    error = %error,
                    "router.try_send failed"
                );
                let failed = *take_send_error_message(error);
                self.emit_outbound_failed(router, event_tx, failed);
                false
            }
        }
    }

    pub fn identity_known_for(&self, destination_hex: &str) -> bool {
        let key = destination_hex.to_lowercase();
        self.pinned_identities.contains_key(&key) || self.known_identities.contains_key(&key)
    }

    pub fn public_key_for(&self, destination_hex: &str) -> Option<[u8; 64]> {
        let key = destination_hex.to_lowercase();
        self.pinned_identities
            .get(&key)
            .copied()
            .or_else(|| self.known_identities.get(&key).copied())
    }

    pub fn process_tick(&mut self, router: &mut LxmRouter, event_tx: &broadcast::Sender<String>) {
        self.ensure_router_pn_for_dispatch(router);
        let inputs = self.build_outbound_inputs(router);
        let mut actions = router.process_outbound_with_inputs(&inputs, now_f64());
        self.apply_pending_pn_targets(&mut actions);

        if !actions.is_empty() {
            self.execute_actions(router, event_tx, actions);
        }

        router.run_jobs_tick();

        let results = self.link_delivery.tick();
        for result in results {
            self.handle_delivery_result(router, event_tx, result);
        }
    }

    /// Destinations whose deliveries completed since the last drain (LXMF 1.4).
    /// Callers must forward each hash as `TransportQuery::RetainDestination`.
    pub fn take_destination_retains(router: &mut LxmRouter) -> Vec<[u8; 16]> {
        router.take_destination_retains()
    }

    fn execute_actions(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        actions: Vec<OutboundAction>,
    ) {
        for action in actions {
            match action {
                OutboundAction::Failed(msg) => {
                    // Per-action detail only: a terminal failure is warned once (with `msg`) by
                    // `emit_outbound_failed`; this step may still advance the PN cascade.
                    tracing::debug!(
                        target: "lxmf-outbound",
                        dest = %hex::encode(msg.destination_hash()),
                        msg = %hex::encode(msg.message_id()),
                        "LXMF outbound message failed — trying cascade or terminal fail"
                    );
                    self.fail_outbound_message(router, event_tx, msg);
                }
                OutboundAction::RequestPath {
                    destination,
                    drop_existing,
                } => {
                    self.request_path_gated(
                        router,
                        event_tx,
                        destination,
                        drop_existing,
                        "outbound path request",
                        None,
                        true,
                    );
                }
                OutboundAction::SendOpportunistic { message } => {
                    let dest_hash = message.destination_hash();
                    if let Ok(packed) = message.pack_payload() {
                        let _ = self.transport_tx.try_send(TransportMessage::Outbound(
                            rns_transport::messages::OutboundRequest {
                                raw: Bytes::from(packed),
                                destination_hash: dest_hash,
                            },
                        ));
                    }
                }
                OutboundAction::DeliverOverLink {
                    message,
                    target,
                    plan,
                } => {
                    if message.method == DeliveryMethod::Propagated {
                        self.deliver_propagated(router, event_tx, message, target);
                    } else {
                        self.deliver_direct(router, event_tx, message, target, plan);
                    }
                }
            }
        }
    }

    fn deliver_propagated(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        mut message: LxMessage,
        prop_hash: [u8; 16],
    ) {
        let prop_hex = hex::encode(prop_hash);
        let is_local_cascade = self.pn_cascade_local.contains(&message.message_id());
        // In-process local PN deposit does not need the PN Link — skip busy deferral.
        let local_in_process = is_local_cascade && self.local_prop_node.is_some();
        // The shared PropagationLinkSlot holds one Link. A /get or deposit to any
        // PN occupies it; opening another node tears the active Link down.
        let sync_blocks = self.propagation_sync_target.is_some();
        let pending_blocks = self.has_inflight_delivery_to(&prop_hash)
            || self.has_inflight_propagation_link_deposit_except(&prop_hash);
        let cross_pn_slot_busy = self
            .propagation_sync_target
            .is_some_and(|target| target != prop_hash)
            || self.has_inflight_propagation_link_deposit_except(&prop_hash);
        if !local_in_process && should_defer_propagated_for_pn_link(sync_blocks, pending_blocks) {
            {
                let msg_hash = message.message_id();
                // Cross-PN slot holds are temporary; do not burn cascade budget on them.
                let defer_count = if cross_pn_slot_busy {
                    1
                } else {
                    *self
                        .pn_deposit_defer_counts
                        .entry(msg_hash)
                        .and_modify(|c| *c = c.saturating_add(1))
                        .or_insert(1)
                };
                if defer_count >= PN_DEPOSIT_DEFER_ADVANCE_AFTER {
                    tracing::warn!(
                        target: "lxmf-outbound",
                        prop = %prop_hex,
                        dest = %hex::encode(message.destination_hash()),
                        msg = %hex::encode(msg_hash),
                        defer_count,
                        sync_blocks,
                        pending_blocks,
                        "DeliverPropagated: PN link busy too long — advancing PN cascade"
                    );
                    self.pn_deposit_defer_counts.remove(&msg_hash);
                    self.mark_pn_tried(msg_hash, prop_hash);
                    match self.try_advance_pn_cascade(router, event_tx, message) {
                        Ok(()) => return,
                        Err(message) => {
                            self.emit_outbound_failed(router, event_tx, *message);
                            return;
                        }
                    }
                }
            }
            let now = now_f64();
            message.next_delivery_attempt = now + f64::from(PATH_REQUEST_WAIT as u32);
            tracing::debug!(
                target: "lxmf-outbound",
                prop = %prop_hex,
                dest = %hex::encode(message.destination_hash()),
                sync_blocks,
                pending_blocks,
                attempts = message.delivery_attempts,
                "DeliverPropagated: deferring — PN link busy"
            );
            {
                let hash = message.message_id();
                self.pending_pn_targets.insert(hash, prop_hash);
                let method = self.cascade_wire_delivery_method(hash);
                emit_outbound_status_with_via(
                    event_tx,
                    Some(serde_json::Value::String(hex::encode(hash))),
                    None,
                    "sending",
                    Some(method),
                    Some(prop_hex.clone()),
                );
            }
            self.enqueue_or_fail(router, event_tx, message);
            return;
        }
        {
            let hash = message.message_id();
            self.pn_deposit_defer_counts.remove(&hash);
            self.pending_pn_targets.insert(hash, prop_hash);
        }
        // Local-prop cascade uses lxmf.propagation dest (not self LXMF). In-process deposit
        // does not need the PN pubkey in known_identities (no Link). Link path still requires it.
        if !self.known_identities.contains_key(&prop_hex.to_lowercase()) {
            if local_in_process {
                // Fall through to pack + accept_stamped_propagated_blob.
            } else if is_local_cascade {
                tracing::warn!(
                    target: "lxmf-outbound",
                    prop = %prop_hex,
                    dest = %hex::encode(message.destination_hash()),
                    "DeliverPropagated: local-prop identity unknown — advancing PN cascade"
                );
                {
                    let hash = message.message_id();
                    self.mark_pn_tried(hash, prop_hash);
                }
                match self.try_advance_pn_cascade(router, event_tx, message) {
                    Ok(()) => return,
                    Err(message) => {
                        self.emit_outbound_failed(router, event_tx, *message);
                        return;
                    }
                }
            } else {
                tracing::debug!(
                    prop = %prop_hex,
                    dest = %hex::encode(message.destination_hash()),
                    "DeliverPropagated: PN identity unknown — requesting path"
                );
                self.request_path_gated(
                    router,
                    event_tx,
                    prop_hash,
                    false,
                    "propagation node path",
                    Some(message),
                    false,
                );
                return;
            }
        }
        // Auto deposits open a runtime Link to a discovered PN. Refuse an
        // announced cost above the sidecar budget before packing or grinding.
        if !local_in_process
            && crate::stack::propagation_bridge::announced_link_cost_over_budget(
                &self.transport_tx,
                prop_hash,
            )
        {
            tracing::warn!(
                target: "lxmf-outbound",
                prop = %prop_hex,
                dest = %hex::encode(message.destination_hash()),
                "DeliverPropagated: announced link cost above sidecar budget — advancing PN cascade"
            );
            {
                let hash = message.message_id();
                self.mark_pn_tried(hash, prop_hash);
            }
            match self.try_advance_pn_cascade(router, event_tx, message) {
                Ok(()) => return,
                Err(message) => {
                    self.emit_outbound_failed(router, event_tx, *message);
                    return;
                }
            }
        }
        // Hosted PN admit floor is min_stamp_cost (stamp_cost − flex). Pack at least that
        // when depositing in-process so accept_stamped_propagated_blob does not reject.
        // try_lock: never block outbound tick on a contended PropagationNode mutex —
        // defer (do not pack at cost 0 / self-Link) when the node lock is busy.
        let target_cost = if local_in_process {
            let Some(node) = self.local_prop_node.clone() else {
                // local_in_process requires the node; defensive.
                return;
            };
            let lock_outcome = try_lock_local_prop_node(&node);
            match lock_outcome {
                Ok(guard) => {
                    let local_floor = guard.min_stamp_cost();
                    drop(guard);
                    local_floor.max(router.get_stamp_cost(&prop_hash).unwrap_or(0.0))
                }
                Err(InProcessDepositOutcome::Busy) => {
                    let now = now_f64();
                    message.next_delivery_attempt = now + f64::from(PATH_REQUEST_WAIT as u32);
                    tracing::debug!(
                        target: "lxmf-outbound",
                        prop = %prop_hex,
                        "DeliverPropagated: local-prop node busy — deferring in-process deposit"
                    );
                    {
                        let hash = message.message_id();
                        self.pending_pn_targets.insert(hash, prop_hash);
                    }
                    refresh_pending_outbound(router, message);
                    return;
                }
                Err(InProcessDepositOutcome::Failed | InProcessDepositOutcome::Completed) => {
                    tracing::error!(
                        target: "lxmf-outbound",
                        prop = %prop_hex,
                        "DeliverPropagated: local-prop node mutex poisoned — advancing PN cascade"
                    );
                    {
                        let hash = message.message_id();
                        self.mark_pn_tried(hash, prop_hash);
                    }
                    match self.try_advance_pn_cascade(router, event_tx, message) {
                        Ok(()) => return,
                        Err(message) => {
                            self.emit_outbound_failed(router, event_tx, *message);
                            return;
                        }
                    }
                }
            }
        } else {
            router.get_stamp_cost(&prop_hash).unwrap_or(0.0)
        };
        let (packed, transient_id) =
            match self.pack_for_propagation(&message, prop_hash, target_cost) {
                Ok(packed) => packed,
                Err(err) => {
                    // Warn on the first failing step or a PN-level failure; later cascade steps
                    // for the same message log at debug so one message is one correlated warn.
                    let first_attempt = self
                        .pn_cascade_tried
                        .get(&message.message_id())
                        .is_none_or(HashSet::is_empty);
                    if first_attempt || err.is_pn_level() {
                        tracing::warn!(
                            prop = %prop_hex,
                            dest = %hex::encode(message.destination_hash()),
                            msg = %hex::encode(message.message_id()),
                            error = %err,
                            pn_level = err.is_pn_level(),
                            "DeliverPropagated: pack_for_propagation failed — advancing PN cascade"
                        );
                    } else {
                        tracing::debug!(
                            prop = %prop_hex,
                            dest = %hex::encode(message.destination_hash()),
                            msg = %hex::encode(message.message_id()),
                            error = %err,
                            "DeliverPropagated: pack_for_propagation failed — advancing PN cascade"
                        );
                    }
                    if err.is_pn_level() {
                        self.start_pn_pack_cooldown(prop_hash, now_f64());
                    }
                    {
                        let hash = message.message_id();
                        self.mark_pn_tried(hash, prop_hash);
                    }
                    match self.try_advance_pn_cascade(router, event_tx, message) {
                        Ok(()) => return,
                        Err(message) => {
                            self.emit_outbound_failed(router, event_tx, *message);
                            return;
                        }
                    }
                }
            };
        // Preflight vs PN max_message_size — rsLXMF rejects oversized deposits silently;
        // surface a distinct terminal error so the UI never treats this as a PN outage.
        let limit = self.propagation_max_message_size;
        if packed.len() > limit {
            tracing::warn!(
                target: "lxmf-outbound",
                prop = %prop_hex,
                dest = %hex::encode(message.destination_hash()),
                size_bytes = packed.len(),
                limit_bytes = limit,
                "DeliverPropagated: message too large for propagation — terminal (no cascade)"
            );
            self.emit_outbound_failed_too_large_for_propagation(
                router,
                event_tx,
                message,
                limit,
                packed.len(),
            );
            return;
        }
        let hops = route_hops_for(&self.route_hops, prop_hash);
        let message_hash = message.message_id();
        let message_hash_hex = Some(hex::encode(message_hash));
        let transient_id_hex = Some(hex::encode(transient_id));
        self.pending_pn_deposits
            .insert(message_hash, (prop_hash, Some(transient_id)));
        // Local-prop cascade: deposit in-process (full hosted PN store) — never self-Link.
        // Do not count a delivery attempt here: Busy must requeue without burning budget.
        if is_local_cascade && self.local_prop_node.is_some() {
            match self.try_local_prop_in_process_deposit(
                router,
                event_tx,
                &mut message,
                prop_hash,
                &packed,
            ) {
                InProcessDepositOutcome::Completed => return,
                InProcessDepositOutcome::Busy => {
                    let now = now_f64();
                    message.next_delivery_attempt = now + f64::from(PATH_REQUEST_WAIT as u32);
                    tracing::debug!(
                        target: "lxmf-outbound",
                        prop = %prop_hex,
                        "local-prop in-process deposit busy — deferring (no self-Link)"
                    );
                    {
                        let hash = message.message_id();
                        self.pending_pn_deposits.remove(&hash);
                        self.pending_pn_targets.insert(hash, prop_hash);
                    }
                    refresh_pending_outbound(router, message);
                    return;
                }
                InProcessDepositOutcome::Failed => {
                    tracing::warn!(
                        target: "propagation-deposit",
                        pn_hash = %prop_hex,
                        "local-prop in-process deposit failed — advancing PN cascade (no self-Link)"
                    );
                    {
                        let hash = message.message_id();
                        self.pending_pn_deposits.remove(&hash);
                        self.mark_pn_tried(hash, prop_hash);
                    }
                    match self.try_advance_pn_cascade(router, event_tx, message) {
                        Ok(()) => return,
                        Err(message) => {
                            self.emit_outbound_failed(router, event_tx, *message);
                            return;
                        }
                    }
                }
            }
        }
        // lxmd parity: count the attempt immediately before packed link delivery.
        let attempts = mark_propagated_delivery_attempt(&mut message);
        if attempts >= MAX_DELIVERY_ATTEMPTS {
            tracing::warn!(
                prop = %prop_hex,
                attempts,
                max_attempts = MAX_DELIVERY_ATTEMPTS,
                "propagated delivery attempt budget reached — advancing PN cascade"
            );
            {
                let hash = message.message_id();
                self.pending_pn_deposits.remove(&hash);
                self.mark_pn_tried(hash, prop_hash);
            }
            match self.try_advance_pn_cascade(router, event_tx, message) {
                Ok(()) => return,
                Err(message) => {
                    self.emit_outbound_failed(router, event_tx, *message);
                    return;
                }
            }
        }
        tracing::info!(
            target: "propagation-deposit",
            message_hash = message_hash_hex.as_deref().unwrap_or(""),
            transient_id = transient_id_hex.as_deref().unwrap_or(""),
            pn_hash = %prop_hex,
            dest = %hex::encode(message.destination_hash()),
            hops,
            packed_len = packed.len(),
            attempts,
            "outbound PN deposit starting packed delivery"
        );
        if let Err(err) = self
            .link_delivery
            .start_propagated(message, prop_hash, packed)
        {
            self.pending_pn_deposits.remove(&err.message.message_id());
            let reason = err.error.to_string();
            tracing::warn!(
                prop = %prop_hex,
                error = %reason,
                "propagated link delivery start failed"
            );
            self.on_propagated_link_failure(
                router,
                event_tx,
                *err.message,
                prop_hash,
                &reason,
                DeliveryFailure::LinkNotEstablished,
            );
        }
    }

    /// Accept a packed propagation wrapper into the local hosted PN without LinkDelivery.
    fn try_local_prop_in_process_deposit(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        message: &mut LxMessage,
        prop_hash: [u8; 16],
        packed: &[u8],
    ) -> InProcessDepositOutcome {
        let Some(node) = self.local_prop_node.clone() else {
            return InProcessDepositOutcome::Failed;
        };
        let prop_hex = hex::encode(prop_hash);
        let Ok((_, entries)) = LxMessage::unpack_propagation_wrapper(packed) else {
            tracing::warn!(
                target: "propagation-deposit",
                pn_hash = %prop_hex,
                "local-prop in-process deposit: unpack wrapper failed"
            );
            return InProcessDepositOutcome::Failed;
        };
        let hash = message.message_id();
        // Read admit floor without holding the lock across PoW validation.
        let min_cost = match try_lock_local_prop_node(&node) {
            Ok(guard) => guard.min_stamp_cost(),
            Err(outcome) => return outcome,
        };
        let mut validated: Vec<ValidatedPnStamp> = Vec::new();
        for entry in &entries {
            let Some((transient_id, lxmf_data, stamp_value, stamp_data)) =
                stamper::validate_pn_stamp(entry, min_cost)
            else {
                continue;
            };
            validated.push((transient_id, lxmf_data, stamp_value, stamp_data));
        }
        if validated.is_empty() {
            tracing::warn!(
                target: "propagation-deposit",
                pn_hash = %prop_hex,
                min_cost,
                entries = entries.len(),
                "local-prop in-process deposit: no entries met stamp floor"
            );
            return InProcessDepositOutcome::Failed;
        }
        let mut accepted = 0usize;
        let mut last_tid: Option<[u8; 32]> = None;
        {
            let mut guard = match try_lock_local_prop_node(&node) {
                Ok(g) => g,
                Err(outcome) => return outcome,
            };
            for (transient_id, lxmf_data, stamp_value, stamp_data) in &validated {
                if guard.accept_stamped_propagated_blob(lxmf_data, stamp_data, *stamp_value) {
                    accepted += 1;
                    last_tid = Some(*transient_id);
                    tracing::info!(
                        target: "propagation-deposit",
                        pn_hash = %prop_hex,
                        transient_id = %hex::encode(transient_id),
                        stamp_value,
                        blob_len = lxmf_data.len(),
                        "local PN accepted in-process cascade deposit"
                    );
                }
            }
        }
        if accepted == 0 {
            tracing::warn!(
                target: "propagation-deposit",
                pn_hash = %prop_hex,
                entries = entries.len(),
                "local-prop in-process deposit accepted zero entries"
            );
            return InProcessDepositOutcome::Failed;
        }
        // Keep the envelope tid recorded before the in-process deposit when the PN reports none.
        let prior_tid = self
            .pending_pn_deposits
            .get(&hash)
            .and_then(|(_, tid)| *tid);
        self.pending_pn_deposits
            .insert(hash, (prop_hash, last_tid.or(prior_tid)));
        self.handle_delivery_result(
            router,
            event_tx,
            DeliveryResult::Complete {
                link_id: prop_hash,
                msg_hash: hash,
            },
        );
        InProcessDepositOutcome::Completed
    }

    /// After a Propagated Link failure: advance cascade when other PNs remain; otherwise
    /// requeue the same PN for path rediscovery while attempts remain.
    fn on_propagated_link_failure(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        message: LxMessage,
        prop_hash: [u8; 16],
        reason: &str,
        failure: DeliveryFailure,
    ) {
        let msg_hash = Some(message.message_id());
        if let Some(hash) = msg_hash {
            self.mark_pn_tried(hash, prop_hash);
            self.pending_pn_deposits.remove(&hash);
        }
        let ordered = self.ordered_pn_cascade();
        let tried = msg_hash
            .and_then(|h| self.pn_cascade_tried.get(&h).cloned())
            .unwrap_or_default();
        // Prefer advancing to the next PN over hammering the same Prefer hash with
        // link-establishment timeouts (observed with thunderhost / deadbeef).
        if cascade_has_capacity(&ordered, &tried) {
            tracing::info!(
                target: "lxmf-outbound",
                prop = %hex::encode(prop_hash),
                reason,
                tried = tried.len(),
                candidates = ordered.len(),
                "Propagated link failure — advancing PN cascade (other candidates remain)"
            );
            match self.try_advance_pn_cascade(router, event_tx, message) {
                Ok(()) => {}
                Err(message) => self.emit_outbound_failed(router, event_tx, *message),
            }
            return;
        }
        if should_retry_propagated_link_failure(message.method, failure, message.delivery_attempts)
        {
            self.requeue_propagated_after_link_failure(
                router, event_tx, message, prop_hash, reason,
            );
            return;
        }
        match self.try_advance_pn_cascade(router, event_tx, message) {
            Ok(()) => {}
            Err(message) => self.emit_outbound_failed(router, event_tx, *message),
        }
    }

    fn deliver_direct(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        message: LxMessage,
        dest_hash: [u8; 16],
        plan: LinkDeliveryPlan,
    ) {
        let dest_hex = hex::encode(dest_hash);
        // DeliverOverLink from `process_outbound_with_inputs`: message stays in pending_outbound.
        if matches!(plan, LinkDeliveryPlan::StartLink { .. })
            && self.maybe_preempt_unhealthy_auto_path(dest_hash)
        {
            // Cleared path forces RequestPath on the next tick after Auto suppress.
            return;
        }
        let msg_hash = message.message_id();
        let started = self
            .link_delivery
            .start_direct(message)
            .map(|_| ())
            .map_err(|failure| failure.error.to_string());
        if let Err(reason) = started {
            tracing::warn!(
                dest = %dest_hex,
                %reason,
                plan = ?plan,
                "direct link delivery start failed"
            );
            let medium = self.build_medium_snapshot();
            let activated = plan == LinkDeliveryPlan::UseLink;
            let mut follow_up =
                router.outbound_link_closed(&msg_hash, activated, &medium, now_f64());
            self.apply_pending_pn_targets(&mut follow_up);
            self.execute_actions(router, event_tx, follow_up);
        }
    }

    /// When Auto is active but unhealthy and a private LAN hub is live, suppress
    /// Auto and RequestPath so Direct can use the private path.
    fn maybe_preempt_unhealthy_auto_path(&mut self, dest_hash: [u8; 16]) -> bool {
        let active = self.path_interfaces.get(&dest_hash).cloned();
        let delivery_degraded = now_f64() < self.auto_delivery_degraded_until;
        if !should_preempt_auto_for_private_direct(
            active.as_deref(),
            &[],
            &self.interfaces,
            delivery_degraded,
        ) {
            return false;
        }
        let blocked: Vec<String> = active.iter().cloned().collect();
        let prefer = prefer_ifaces_for_failover(&self.interfaces, &blocked, true);
        tracing::info!(
            dest = %hex::encode(dest_hash),
            active = ?active,
            prefer = ?prefer,
            delivery_degraded,
            "AutoInterface unhealthy for delivery; suppressing Auto toward private LAN path"
        );
        queue_path_failover_queries(
            &self.transport_tx,
            dest_hash,
            &[],
            &prefer,
            "auto unhealthy private preempt",
        );
        self.clear_path_to(&hex::encode(dest_hash));
        true
    }

    #[allow(clippy::too_many_arguments)] // path-gate + router ownership split is intentional
    fn request_path_gated(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        request_hash: [u8; 16],
        drop_existing: bool,
        reason: &str,
        message: Option<LxMessage>,
        router_owned: bool,
    ) {
        let now = now_f64();
        match self.path_request_gate.decide(request_hash, now) {
            PathRequestDecision::Send => {
                if try_queue_path_request(&self.transport_tx, request_hash, drop_existing, reason) {
                    self.path_request_gate.record_send(request_hash, now);
                    if let Some(message) = message
                        && !router_owned
                    {
                        self.enqueue_or_fail(router, event_tx, message);
                    }
                } else {
                    self.path_request_gate
                        .record_queue_failure(request_hash, now);
                    if self.path_request_gate.should_warn(request_hash, now) {
                        tracing::warn!(
                            dest = %hex::encode(request_hash),
                            reason,
                            "failed to queue path request for LXMF delivery (transport channel full)"
                        );
                    }
                    if let Some(message) = message
                        && !router_owned
                    {
                        self.enqueue_or_fail(router, event_tx, message);
                    }
                }
            }
            PathRequestDecision::Backoff => {
                if let Some(message) = message
                    && !router_owned
                {
                    self.enqueue_or_fail(router, event_tx, message);
                }
            }
            PathRequestDecision::MaxAttempts => {
                tracing::warn!(
                    dest = %hex::encode(request_hash),
                    reason,
                    "LXMF path request budget exhausted; marking outbound failed"
                );
                if let Some(message) = message {
                    self.fail_outbound_message(router, event_tx, message);
                }
            }
        }
    }

    fn fail_outbound_message(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        message: LxMessage,
    ) {
        match self.try_advance_pn_cascade(router, event_tx, message) {
            Ok(()) => {}
            Err(message) => self.emit_outbound_failed(router, event_tx, *message),
        }
    }

    fn emit_outbound_failed(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        mut message: LxMessage,
    ) {
        message.mark_failed();
        let owner_method = delivery_method_label(message.method);
        let method = Some(message.message_id())
            .map(|h| self.cascade_wire_delivery_method(h))
            .unwrap_or(owner_method);
        // The single correlated warn per terminal failure (log analyzers match this text).
        tracing::warn!(
            target: "lxmf-outbound",
            dest = %hex::encode(message.destination_hash()),
            msg = %hex::encode(message.message_id()),
            method,
            attempts = message.delivery_attempts,
            "LXMF outbound delivery failed"
        );
        {
            let hash = message.message_id();
            let attempts = message.delivery_attempts;
            self.clear_pn_cascade_state(hash);
            self.direct_path_failovers.remove(&hash);
            self.pending_pn_deposits.remove(&hash);
            // Resumable rows are keyed by DeliveryMethod label ("direct"/"propagated"),
            // never the wire "stored_locally" local-PN label.
            self.clear_resumable_owned(&hash, owner_method);
            let _ = router.mark_outbound_failed(&hash);
            emit_outbound_status_detailed_with_attempts(
                event_tx,
                Some(serde_json::Value::String(hex::encode(hash))),
                None,
                "failed",
                Some(method),
                None,
                None,
                None,
                Some(attempts),
                None,
                None,
                None,
            );
        }
    }

    /// Terminal failure when packed size exceeds the PN deposit limit.
    /// Does **not** advance the cascade — Direct was already tried; offline store is impossible.
    fn emit_outbound_failed_too_large_for_propagation(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        mut message: LxMessage,
        limit_bytes: usize,
        size_bytes: usize,
    ) {
        message.mark_failed();
        let owner_method = delivery_method_label(message.method);
        let method = Some(message.message_id())
            .map(|h| self.cascade_wire_delivery_method(h))
            .unwrap_or("propagated");
        tracing::warn!(
            target: "lxmf-outbound",
            dest = %hex::encode(message.destination_hash()),
            msg = %hex::encode(message.message_id()),
            method,
            limit_bytes,
            size_bytes,
            "LXMF outbound failed: message_too_large_for_propagation"
        );
        {
            let hash = message.message_id();
            let attempts = message.delivery_attempts;
            self.clear_pn_cascade_state(hash);
            self.direct_path_failovers.remove(&hash);
            self.pending_pn_deposits.remove(&hash);
            // Resumable rows are keyed by DeliveryMethod label ("propagated"),
            // separate from the wire "stored_locally" label used for status events.
            self.clear_resumable_owned(&hash, owner_method);
            let _ = router.mark_outbound_failed(&hash);
            emit_outbound_status_detailed_with_attempts(
                event_tx,
                Some(serde_json::Value::String(hex::encode(hash))),
                Some(serde_json::Value::String(hex::encode(
                    message.destination_hash(),
                ))),
                "failed",
                Some(method),
                None,
                None,
                None,
                Some(attempts),
                Some("message_too_large_for_propagation"),
                Some(limit_bytes),
                Some(size_bytes),
            );
        }
    }

    fn ordered_pn_cascade(&self) -> Vec<PnCascadeCandidate> {
        build_pn_cascade_order(&self.pn_cascade_candidates, self.preferred_pn_hash)
    }

    /// Skip `pn_hash` in later cascades until the cool-down lapses (PN-level pack failure).
    fn start_pn_pack_cooldown(&mut self, pn_hash: [u8; 16], now: f64) {
        self.pn_pack_cooldown_until.retain(|_, until| *until > now);
        if self.pn_pack_cooldown_until.len() >= PN_PACK_COOLDOWN_MAX
            && !self.pn_pack_cooldown_until.contains_key(&pn_hash)
        {
            return;
        }
        self.pn_pack_cooldown_until
            .insert(pn_hash, now + PN_PACK_COOLDOWN_SECS);
    }

    /// PNs currently cooling down after a PN-level pack failure.
    fn pn_pack_cooldown_active(&self, now: f64) -> Vec<[u8; 16]> {
        self.pn_pack_cooldown_until
            .iter()
            .filter(|(_, until)| **until > now)
            .map(|(pn, _)| *pn)
            .collect()
    }

    fn mark_pn_tried(&mut self, msg_hash: [u8; 32], pn_hash: [u8; 16]) {
        if self.pn_cascade_tried.len() >= PN_CASCADE_TRIED_MAX
            && !self.pn_cascade_tried.contains_key(&msg_hash)
        {
            let victim = self
                .pn_cascade_tried
                .keys()
                .find(|k| {
                    !self.pending_pn_targets.contains_key(*k)
                        && !self.pending_pn_deposits.contains_key(*k)
                })
                .copied()
                .or_else(|| self.pn_cascade_tried.keys().next().copied());
            if let Some(oldest) = victim {
                self.pn_cascade_tried.remove(&oldest);
                self.pn_cascade_local.remove(&oldest);
                self.pending_pn_targets.remove(&oldest);
                self.pn_deposit_defer_counts.remove(&oldest);
            }
        }
        self.pn_cascade_tried
            .entry(msg_hash)
            .or_default()
            .insert(pn_hash);
    }

    fn clear_pn_cascade_state(&mut self, msg_hash: [u8; 32]) {
        self.pn_cascade_tried.remove(&msg_hash);
        self.pn_cascade_local.remove(&msg_hash);
        self.pn_deposit_defer_counts.remove(&msg_hash);
        self.pending_pn_targets.remove(&msg_hash);
    }

    fn cascade_wire_delivery_method(&self, msg_hash: [u8; 32]) -> &'static str {
        if self.pn_cascade_local.contains(&msg_hash) {
            "stored_locally"
        } else {
            "propagated"
        }
    }

    /// Ensure the router has *some* valid outbound PN so Propagated dispatch can emit actions.
    /// Does not retarget an already-set Preferred or still-valid cascade candidate — per-message
    /// targets use `pending_pn_targets`. Replaces stale non-preferred PNs (e.g. after Ignore for
    /// Auto or mode switch to Off).
    pub(crate) fn ensure_router_pn_for_dispatch(&self, router: &mut LxmRouter) {
        let ordered = self.ordered_pn_cascade();
        if let Some(current) = router.outbound_propagation_node {
            let valid = self.preferred_pn_hash == Some(current)
                || ordered.iter().any(|c| c.hash == current);
            if valid {
                return;
            }
            router.set_outbound_propagation_node(None);
        }
        if let Some(preferred) = self.preferred_pn_hash {
            router.set_outbound_propagation_node(Some(preferred));
            return;
        }
        if let Some(first) = ordered.first().map(|c| c.hash) {
            router.set_outbound_propagation_node(Some(first));
        }
    }

    /// Record the initial PN chosen for an offline `DeliveryMethod::Propagated` send so:
    /// - cascade failover advances to the next candidate instead of retrying this PN twice, and
    /// - `local-prop` deposits in-process via `pn_cascade_local` rather than a loopback Link.
    pub(crate) fn register_initial_propagated_target(
        &mut self,
        msg_hash: [u8; 32],
        pn_hash: [u8; 16],
    ) -> &'static str {
        let is_local = self
            .ordered_pn_cascade()
            .iter()
            .find(|c| c.hash == pn_hash)
            .is_some_and(|c| c.is_local);
        self.mark_pn_tried(msg_hash, pn_hash);
        self.pending_pn_targets.insert(msg_hash, pn_hash);
        if is_local {
            self.pn_cascade_local.insert(msg_hash);
            "stored_locally"
        } else {
            self.pn_cascade_local.remove(&msg_hash);
            "propagated"
        }
    }

    /// Undo `register_initial_propagated_target` if `router.try_send` rejects the message.
    pub(crate) fn clear_propagated_target(&mut self, msg_hash: [u8; 32]) {
        self.clear_pn_cascade_state(msg_hash);
    }

    /// Rewrite `DeliverOverLink.target` for propagated cascade when pending.
    fn apply_pending_pn_targets(&self, actions: &mut [OutboundAction]) {
        for action in actions.iter_mut() {
            if let OutboundAction::DeliverOverLink {
                message, target, ..
            } = action
                && message.method == DeliveryMethod::Propagated
                && let Some(pending) = self.pending_pn_targets.get(&message.message_id())
            {
                *target = *pending;
            }
        }
    }

    fn build_medium_snapshot(&self) -> MediumSnapshot {
        // PATH_REQUEST_WAIT is a small constant (seconds); u32→f64 is exact.
        let path_wait = f64::from(u32::try_from(PATH_REQUEST_WAIT).unwrap_or(u32::MAX));
        let routes = self
            .route_hops
            .iter()
            .map(|(dest, hops)| {
                (
                    *dest,
                    RouteInfo {
                        hops: *hops,
                        first_hop_timeout: path_wait,
                    },
                )
            })
            .collect();
        MediumSnapshot {
            lowest_interface_bitrate: None,
            medium_path_timeout: path_wait,
            routes,
        }
    }

    fn local_in_process_propagation_pending(&self, router: &LxmRouter, node: [u8; 16]) -> bool {
        self.local_prop_node.is_some()
            && router.pending_outbound.iter().any(|message| {
                message.method == DeliveryMethod::Propagated
                    && self.pn_cascade_local.contains(&message.message_id())
                    && self.pending_pn_targets.get(&message.message_id()) == Some(&node)
            })
    }

    fn build_outbound_inputs(&self, router: &LxmRouter) -> OutboundInputs {
        let mut inputs = OutboundInputs {
            medium: self.build_medium_snapshot(),
            ..OutboundInputs::default()
        };
        for message in &router.pending_outbound {
            let destination = message.destination_hash();
            if self
                .link_delivery
                .message_delivery_snapshot(&message.message_id())
                .is_some()
            {
                inputs.link_owned.insert(message.message_id());
            }
            let dest_hex = hex::encode(destination);
            if self.known_identities.contains_key(&dest_hex.to_lowercase()) {
                inputs.identities.insert(destination);
            }
            if message.method == DeliveryMethod::Direct {
                inputs.direct_links.insert(
                    destination,
                    direct_reusable_link_state(&self.link_delivery, destination),
                );
            }
        }
        if let Some(node) = router.outbound_propagation_node {
            let node_hex = hex::encode(node);
            let local_in_process = self.local_in_process_propagation_pending(router, node);
            if local_in_process || self.known_identities.contains_key(&node_hex.to_lowercase()) {
                inputs.identities.insert(node);
            }
            inputs.propagation_link = if local_in_process {
                // rsLXMF 1.5 `plan_propagated` only emits DeliverOverLink when the
                // propagation Link is Active; in-process local PN deposit has no Link.
                DirectReusableLinkState::Active
            } else {
                self.link_delivery.propagation_link_state(&node)
            };
        }
        inputs
    }

    /// Advance Direct→Propagated cascade: preferred remote → other remotes → local-prop.
    /// Returns `Ok(())` when re-queued; `Err(message)` when cascade is exhausted.
    fn try_advance_pn_cascade(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        mut message: LxMessage,
    ) -> Result<(), Box<LxMessage>> {
        let msg_hash = message.message_id();
        // Direct may enter cascade; Propagated advances to the next PN after a deposit fail.
        if message.method != DeliveryMethod::Direct && message.method != DeliveryMethod::Propagated
        {
            return Err(Box::new(message));
        }
        let ordered = self.ordered_pn_cascade();
        let mut tried = self
            .pn_cascade_tried
            .get(&msg_hash)
            .cloned()
            .unwrap_or_default();
        // PNs in pack cool-down count as tried so later messages skip them (not persisted).
        tried.extend(self.pn_pack_cooldown_active(now_f64()));
        if !cascade_has_capacity(&ordered, &tried) {
            // Exhaustion is followed by `emit_outbound_failed` (the one terminal warn).
            tracing::debug!(
                target: "lxmf-outbound",
                dest = %hex::encode(message.destination_hash()),
                msg = %hex::encode(msg_hash),
                tried = tried.len(),
                candidates = ordered.len(),
                "PN cascade exhausted — marking outbound failed"
            );
            return Err(Box::new(message));
        }
        let pick = pick_next_pn_cascade(&ordered, &tried);
        let Some(pn_hash) = pick.hash() else {
            return Err(Box::new(message));
        };
        let method_label = pick.delivery_method_label().unwrap_or("propagated");
        router
            .pending_outbound
            .retain(|m| m.message_id() != msg_hash);
        self.mark_pn_tried(msg_hash, pn_hash);
        self.direct_path_failovers.remove(&msg_hash);
        self.pn_deposit_defer_counts.remove(&msg_hash);
        if pick.is_local() {
            self.pn_cascade_local.insert(msg_hash);
        } else {
            self.pn_cascade_local.remove(&msg_hash);
        }
        self.pending_pn_targets.insert(msg_hash, pn_hash);
        self.ensure_router_pn_for_dispatch(router);
        message.method = DeliveryMethod::Propagated;
        message.delivery_attempts = 0;
        message.next_delivery_attempt = 0.0;
        tracing::info!(
            target: "lxmf-outbound",
            dest = %hex::encode(message.destination_hash()),
            msg = %hex::encode(msg_hash),
            pn = %hex::encode(pn_hash),
            cascade_step = method_label,
            is_local = pick.is_local(),
            "LXMF advancing PN cascade"
        );
        if self.enqueue_or_fail(router, event_tx, message) {
            emit_outbound_status_with_via(
                event_tx,
                Some(serde_json::Value::String(hex::encode(msg_hash))),
                None,
                "sending",
                Some(method_label),
                Some(hex::encode(pn_hash)),
            );
        }
        Ok(())
    }

    /// Build the propagation wrapper for `message` via a [`PropagationEnvelope`] (LXMF 1.4).
    /// Returns the packed wrapper and the envelope's exact transient id. The message itself is
    /// immutable; nothing is stored back onto it.
    fn pack_for_propagation(
        &self,
        message: &LxMessage,
        prop_hash: [u8; 16],
        target_cost: f64,
    ) -> Result<(Vec<u8>, [u8; 32]), PackPropagationError> {
        let dest_hex = hex::encode(message.destination_hash());
        let public_key = self
            .public_key_for(&dest_hex)
            .ok_or(PackPropagationError::NoRecipientKey)?;
        let encryption_binding = EncryptionBinding::for_recipient(&public_key, None);
        // lxmd parity: stamp against the *propagation node* cost, not the DM peer.
        let mut envelope = PropagationEnvelope::new(
            message.clone(),
            encryption_binding,
            target_cost,
            |plaintext| {
                self.encrypt_for_destination(&dest_hex, plaintext)
                    .ok_or_else(|| {
                        lxmf_core::message::MessageError::PackFailed(format!(
                            "no identity key for destination {dest_hex}"
                        ))
                    })
            },
        )
        .map_err(PackPropagationError::Envelope)?;
        let stamp_value = envelope.stamp_value();
        let transient_id = envelope.transient_id();
        // The PN transfer limit is enforced by the caller's preflight
        // (`propagation_max_message_size`), which emits a distinct terminal error; the envelope
        // still enforces the Resource ceiling.
        let packed = envelope
            .pack_for(
                PreparedNode {
                    node: prop_hash,
                    policy: AdvertisedNodePolicy {
                        stamp_cost: target_cost,
                        transfer_limit_kb: PN_ENVELOPE_UNBOUNDED_TRANSFER_LIMIT_KB,
                        recorded_at: now_f64(),
                    },
                },
                now_f64(),
            )
            .map_err(PackPropagationError::Pack)?;
        tracing::debug!(
            dest = %dest_hex,
            prop = %hex::encode(prop_hash),
            target_cost,
            stamp_value,
            packed_len = packed.len(),
            "prepared propagation wrapper"
        );
        Ok((packed, transient_id))
    }

    /// Encrypt plaintext to a known peer destination identity (Direct/PN/paper).
    pub fn encrypt_for_destination(
        &self,
        dest_hash_hex: &str,
        plaintext: &[u8],
    ) -> Option<Vec<u8>> {
        let pub_key = self.public_key_for(dest_hash_hex)?;
        let remote = Identity::from_public_key(&pub_key).ok()?;
        remote.encrypt(plaintext, None).ok()
    }

    fn handle_delivery_result(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        result: DeliveryResult,
    ) {
        match result {
            DeliveryResult::Complete { msg_hash, .. } => {
                let hash = msg_hash;
                {
                    let was_local = self.pn_cascade_local.contains(&hash);
                    let pending_deposit = self.pending_pn_deposits.remove(&hash);
                    let was_cascade = self.pn_cascade_tried.contains_key(&hash);
                    let method = if was_local {
                        Some("stored_locally")
                    } else if was_cascade || pending_deposit.is_some() {
                        Some("propagated")
                    } else {
                        None
                    };
                    self.clear_pn_cascade_state(hash);
                    self.direct_path_failovers.remove(&hash);
                    self.clear_resumable(&hash);
                    let _ = router.mark_outbound_delivered(&hash);
                    if let Some((pn_hash, transient_id)) = pending_deposit {
                        // cascade_step disambiguates which island the deposit landed on:
                        // local inbox, a cascade fallback remote, or the first/preferred remote.
                        let cascade_step = if was_local {
                            "local"
                        } else if was_cascade {
                            "cascade_remote"
                        } else {
                            "preferred_remote"
                        };
                        tracing::info!(
                            target: "propagation-deposit",
                            message_hash = %hex::encode(hash),
                            transient_id = %transient_id
                                .as_ref()
                                .map(hex::encode)
                                .unwrap_or_default(),
                            pn_hash = %hex::encode(pn_hash),
                            stored_locally = was_local,
                            cascade_step,
                            delivery_method = method.unwrap_or("unknown"),
                            "outbound PN deposit Completes"
                        );
                    }
                    // Local-prop Completes as hosted PN deposit (peer sync may still propagate).
                    let status = if was_local {
                        "stored_locally"
                    } else {
                        "delivered"
                    };
                    if method.is_none() && !was_local {
                        tracing::info!(
                            target: "lxmf-outbound",
                            message_hash = %hex::encode(hash),
                            "outbound Direct Completes"
                        );
                    }
                    emit_outbound_status_by_hash(event_tx, &hash, status, method);
                }
            }
            DeliveryResult::Rejected {
                message, reason, ..
            } => {
                let msg_hash = Some(message.message_id());
                let rejected_pn = msg_hash.and_then(|h| {
                    self.pending_pn_deposits
                        .remove(&h)
                        .map(|(pn, _)| pn)
                        .or_else(|| self.pending_pn_targets.get(&h).copied())
                });
                tracing::warn!(
                    target: "lxmf-outbound",
                    dest = %hex::encode(message.destination_hash()),
                    method = %delivery_method_label(message.method),
                    reason = %reason,
                    "LXMF delivery Rejected"
                );
                // Peer/PN rejected — advance cascade (next remote or local-prop).
                if message.method == DeliveryMethod::Propagated
                    && let (Some(hash), Some(pn)) = (msg_hash, rejected_pn)
                {
                    self.mark_pn_tried(hash, pn);
                }
                match self.try_advance_pn_cascade(router, event_tx, message) {
                    Ok(()) => {}
                    Err(message) => self.emit_outbound_failed(router, event_tx, *message),
                }
            }
            DeliveryResult::Failed {
                message,
                reason,
                dest_hash,
                failure,
                ..
            } => {
                self.pending_pn_deposits.remove(&message.message_id());
                tracing::warn!(
                    target: "lxmf-outbound",
                    dest = %hex::encode(message.destination_hash()),
                    link_dest = %hex::encode(dest_hash),
                    method = %delivery_method_label(message.method),
                    reason = %reason,
                    attempts = message.delivery_attempts,
                    "LXMF delivery Failed"
                );
                // Exhaust alternate path slots / live ifaces before Direct→PN fallback.
                let message = if message.method == DeliveryMethod::Direct
                    && is_retryable_delivery_failure(failure)
                {
                    match self.requeue_direct_after_path_failover(
                        router, event_tx, message, dest_hash, &reason,
                    ) {
                        Ok(()) => return,
                        Err(message) => *message,
                    }
                } else {
                    message
                };
                // Propagated: advance cascade when other PNs remain; requeue only as last resort.
                if message.method == DeliveryMethod::Propagated {
                    self.on_propagated_link_failure(
                        router, event_tx, message, dest_hash, &reason, failure,
                    );
                    return;
                }
                match self.try_advance_pn_cascade(router, event_tx, message) {
                    Ok(()) => {}
                    Err(message) => self.emit_outbound_failed(router, event_tx, *message),
                }
            }
        }
    }

    /// Suppress the dead iface/via, RequestPath, and re-queue Direct while failover
    /// budget remains. `Ok(())` = re-queued; `Err(message)` = fall through to PN fallback.
    fn requeue_direct_after_path_failover(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        mut message: LxMessage,
        dest_hash: [u8; 16],
        reason: &str,
    ) -> Result<(), Box<LxMessage>> {
        let msg_hash = message.message_id();
        let iface = self.path_interfaces.get(&dest_hash).cloned();
        let via = self.path_vias.get(&dest_hash).cloned();
        let failover = {
            let state = self.direct_path_failovers.entry(msg_hash).or_default();
            if should_retry_direct_path_failover(state.rounds) {
                push_tried_iface(&mut state.tried_interfaces, iface.as_deref());
                if let Some(via_hex) = via.clone()
                    && !state
                        .blocked_vias
                        .iter()
                        .any(|b| b.eq_ignore_ascii_case(&via_hex))
                {
                    state.blocked_vias.push(via_hex);
                }
                state.rounds = state.rounds.saturating_add(1);
                Ok((
                    state.rounds,
                    state.tried_interfaces.clone(),
                    state.blocked_vias.clone(),
                ))
            } else {
                Err((state.rounds, state.tried_interfaces.clone()))
            }
        };
        let (rounds, tried, vias_to_drop) = match failover {
            Ok(v) => v,
            Err((rounds, tried)) => {
                tracing::info!(
                    dest = %hex::encode(dest_hash),
                    msg = %hex::encode(msg_hash),
                    rounds,
                    tried = ?tried,
                    reason,
                    "Direct path failover exhausted; allowing preferred-PN fallback"
                );
                self.direct_path_failovers.remove(&msg_hash);
                return Err(Box::new(message));
            }
        };
        let prefer_private =
            should_prefer_private_after_auto_failure(iface.as_deref(), &self.interfaces);
        if prefer_private {
            self.auto_delivery_degraded_until = now_f64() + IFACE_SUPPRESS_SECS;
        }
        let prefer = prefer_ifaces_for_failover(&self.interfaces, &tried, prefer_private);
        queue_path_failover_queries(
            &self.transport_tx,
            dest_hash,
            &vias_to_drop,
            &prefer,
            reason,
        );
        self.clear_path_to(&hex::encode(dest_hash));

        let now = now_f64();
        message.method = DeliveryMethod::Direct;
        message.last_delivery_attempt = now;
        message.next_delivery_attempt = now + f64::from(PATH_REQUEST_WAIT as u32);
        tracing::info!(
            dest = %hex::encode(dest_hash),
            msg = %hex::encode(msg_hash),
            rounds,
            tried = ?tried,
            prefer_private,
            prefer = ?prefer,
            reason,
            "Direct path failover: suppress/drop via + RequestPath; re-queuing Direct"
        );
        let sent_via = iface.as_deref().map(classify_interface).map(str::to_string);
        if self.enqueue_or_fail(router, event_tx, message) {
            emit_outbound_status_detailed(
                event_tx,
                Some(serde_json::Value::String(hex::encode(msg_hash))),
                Some(serde_json::Value::String(hex::encode(dest_hash))),
                "sending",
                Some("direct"),
                sent_via,
                Some(tried),
                Some(rounds),
            );
        }
        Ok(())
    }

    /// Re-queue a Propagated deposit after a retryable link failure (lxmd parity).
    fn requeue_propagated_after_link_failure(
        &mut self,
        router: &mut LxmRouter,
        event_tx: &broadcast::Sender<String>,
        mut message: LxMessage,
        prop_hash: [u8; 16],
        reason: &str,
    ) {
        let now = now_f64();
        message.method = DeliveryMethod::Propagated;
        message.last_delivery_attempt = now;
        message.next_delivery_attempt = now + f64::from(PATH_REQUEST_WAIT as u32);
        let _ = try_queue_path_request(&self.transport_tx, prop_hash, false, reason);
        let msg_hash = Some(message.message_id());
        tracing::warn!(
            dest = %hex::encode(message.destination_hash()),
            prop = %hex::encode(prop_hash),
            msg = %msg_hash.map(hex::encode).unwrap_or_else(|| "none".into()),
            attempts = message.delivery_attempts,
            reason,
            "re-queuing Propagated LXMF after retryable link failure"
        );
        if let Some(hash) = msg_hash {
            self.pending_pn_targets.insert(hash, prop_hash);
        }
        if self.enqueue_or_fail(router, event_tx, message)
            && let Some(hash) = msg_hash
        {
            // Keep chat UI in sending/propagated while PN rediscovery proceeds.
            emit_outbound_status_with_via(
                event_tx,
                Some(serde_json::Value::String(hex::encode(hash))),
                None,
                "sending",
                Some(self.cascade_wire_delivery_method(hash)),
                Some(hex::encode(prop_hash)),
            );
        }
    }
}

/// Same PNs in the same cascade order, ignoring per-refresh `hops` / `medium` churn.
fn pn_cascade_membership_eq(a: &[PnCascadeCandidate], b: &[PnCascadeCandidate]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b).all(|(x, y)| {
            x.hash == y.hash
                && x.is_local == y.is_local
                && x.is_discovered == y.is_discovered
                && x.id == y.id
        })
}

fn pn_cascade_change_log_level(
    prev: &[PnCascadeCandidate],
    next: &[PnCascadeCandidate],
) -> Option<tracing::Level> {
    if prev.len() != next.len() {
        Some(tracing::Level::INFO)
    } else if !pn_cascade_membership_eq(prev, next) {
        Some(tracing::Level::DEBUG)
    } else {
        None
    }
}

fn delivery_method_label(method: DeliveryMethod) -> &'static str {
    match method {
        DeliveryMethod::Direct => "direct",
        DeliveryMethod::Propagated => "propagated",
        DeliveryMethod::Opportunistic => "opportunistic",
        DeliveryMethod::Paper => "paper",
    }
}

fn mark_propagated_delivery_attempt(message: &mut LxMessage) -> u32 {
    let now = now_f64();
    message.delivery_attempts += 1;
    message.last_delivery_attempt = now;
    message.next_delivery_attempt = now + f64::from(DELIVERY_RETRY_WAIT as u32);
    message.delivery_attempts
}

/// Classify local-prop `try_lock`: WouldBlock → Busy (requeue); Poisoned → Failed (advance).
fn try_lock_local_prop_node(
    node: &Mutex<PropagationNode>,
) -> Result<MutexGuard<'_, PropagationNode>, InProcessDepositOutcome> {
    match node.try_lock() {
        Ok(guard) => Ok(guard),
        Err(TryLockError::WouldBlock) => Err(InProcessDepositOutcome::Busy),
        Err(TryLockError::Poisoned(_)) => {
            tracing::error!(
                target: "lxmf-outbound",
                "local-prop PropagationNode mutex poisoned — treating deposit as failed"
            );
            Err(InProcessDepositOutcome::Failed)
        }
    }
}

/// Whether a Propagated link `Failed` should requeue instead of going terminal.
fn is_retryable_delivery_failure(failure: DeliveryFailure) -> bool {
    !matches!(failure, DeliveryFailure::PackFailed)
}

pub(crate) fn should_retry_propagated_link_failure(
    method: DeliveryMethod,
    failure: DeliveryFailure,
    delivery_attempts: u32,
) -> bool {
    method == DeliveryMethod::Propagated
        && is_retryable_delivery_failure(failure)
        && !matches!(failure, DeliveryFailure::ResourceRejected)
        && delivery_attempts <= MAX_DELIVERY_ATTEMPTS
}

/// Defer starting a packed PN deposit when sync or another delivery owns that dest Link.
pub(crate) fn should_defer_propagated_for_pn_link(sync_blocks: bool, pending_blocks: bool) -> bool {
    sync_blocks || pending_blocks
}

/// Decide Direct vs Propagated for an LXMF send (path/pubkey/PN).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LxmfSendRoute {
    Direct,
    Propagated,
    NoPropagationNode,
}

pub(crate) fn choose_lxmf_send_route(
    has_path: bool,
    identity_known: bool,
    preferred_pn_set: bool,
) -> LxmfSendRoute {
    if has_path && identity_known {
        LxmfSendRoute::Direct
    } else if preferred_pn_set {
        LxmfSendRoute::Propagated
    } else if has_path {
        // Path known but pubkey still missing — keep trying Direct / LRPROOF.
        LxmfSendRoute::Direct
    } else {
        LxmfSendRoute::NoPropagationNode
    }
}

/// Cap on retained destination public keys (announce / path flood bound).
const MAX_KNOWN_IDENTITIES: usize = 4096;

pub fn emit_outbound_status_with_via(
    event_tx: &broadcast::Sender<String>,
    message_hash: Option<serde_json::Value>,
    to_hash: Option<serde_json::Value>,
    status: &str,
    delivery_method: Option<&str>,
    sent_via: Option<String>,
) {
    emit_outbound_status_detailed(
        event_tx,
        message_hash,
        to_hash,
        status,
        delivery_method,
        sent_via,
        None,
        None,
    );
}

#[allow(clippy::too_many_arguments)] // status frame fields travel together
fn emit_outbound_status_detailed(
    event_tx: &broadcast::Sender<String>,
    message_hash: Option<serde_json::Value>,
    to_hash: Option<serde_json::Value>,
    status: &str,
    delivery_method: Option<&str>,
    sent_via: Option<String>,
    tried_interfaces: Option<Vec<String>>,
    failover_rounds: Option<u8>,
) {
    emit_outbound_status_detailed_with_attempts(
        event_tx,
        message_hash,
        to_hash,
        status,
        delivery_method,
        sent_via,
        tried_interfaces,
        failover_rounds,
        None,
        None,
        None,
        None,
    );
}

#[allow(clippy::too_many_arguments)] // status frame fields travel together
fn emit_outbound_status_detailed_with_attempts(
    event_tx: &broadcast::Sender<String>,
    message_hash: Option<serde_json::Value>,
    to_hash: Option<serde_json::Value>,
    status: &str,
    delivery_method: Option<&str>,
    sent_via: Option<String>,
    tried_interfaces: Option<Vec<String>>,
    failover_rounds: Option<u8>,
    delivery_attempts: Option<u32>,
    error: Option<&str>,
    limit_bytes: Option<usize>,
    size_bytes: Option<usize>,
) {
    let mut payload = serde_json::Map::new();
    if let Some(h) = message_hash {
        payload.insert("message_hash".into(), h);
    }
    if let Some(t) = to_hash {
        payload.insert("to_hash".into(), t);
    }
    payload.insert("status".into(), serde_json::Value::String(status.into()));
    if let Some(method) = delivery_method {
        payload.insert(
            "delivery_method".into(),
            serde_json::Value::String(method.into()),
        );
    }
    if let Some(via) = sent_via {
        payload.insert("sent_via".into(), serde_json::Value::String(via));
    }
    if let Some(ifaces) = tried_interfaces.filter(|v| !v.is_empty()) {
        payload.insert("tried_interfaces".into(), serde_json::json!(ifaces));
    }
    if let Some(rounds) = failover_rounds {
        payload.insert("failover_rounds".into(), serde_json::json!(rounds));
    }
    if let Some(attempts) = delivery_attempts {
        payload.insert("delivery_attempts".into(), serde_json::json!(attempts));
    }
    if let Some(err) = error {
        payload.insert("error".into(), serde_json::Value::String(err.into()));
    }
    if let Some(limit) = limit_bytes {
        payload.insert("limit_bytes".into(), serde_json::json!(limit));
    }
    if let Some(size) = size_bytes {
        payload.insert("size_bytes".into(), serde_json::json!(size));
    }
    let frame = serde_json::json!({
        "type": "lxmf_outbound_status",
        "payload": payload,
    });
    let _ = event_tx.send(frame.to_string());
}

fn emit_outbound_status_by_hash(
    event_tx: &broadcast::Sender<String>,
    hash: &[u8; 32],
    status: &str,
    delivery_method: Option<&str>,
) {
    emit_outbound_status_with_via(
        event_tx,
        Some(serde_json::Value::String(hex::encode(hash))),
        None,
        status,
        delivery_method,
        None,
    );
}

/// Terminal `failed` status with `error: "cancelled"` after a user cancel (attachment send).
pub fn emit_outbound_cancelled(event_tx: &broadcast::Sender<String>, message_hash: &str) {
    emit_outbound_status_detailed_with_attempts(
        event_tx,
        Some(serde_json::Value::String(message_hash.into())),
        None,
        "failed",
        None,
        None,
        None,
        None,
        None,
        Some("cancelled"),
        None,
        None,
    );
}

/// Emit an egress evidence upgrade without changing delivery status.
pub fn emit_outbound_egress_via(
    event_tx: &broadcast::Sender<String>,
    message_hash: &str,
    to_hash: Option<&str>,
    sent_via: &str,
) {
    emit_outbound_status_with_via(
        event_tx,
        Some(serde_json::Value::String(message_hash.into())),
        to_hash.map(|h| serde_json::Value::String(h.into())),
        "sending",
        None,
        Some(sent_via.into()),
    );
}

fn route_hops_for(route_hops: &HashMap<[u8; 16], u8>, dest_hash: [u8; 16]) -> u8 {
    route_hops.get(&dest_hash).copied().unwrap_or(1).max(1)
}

fn direct_reusable_link_state(
    link_delivery: &DeliveryLinks,
    dest_hash: [u8; 16],
) -> DirectReusableLinkState {
    link_delivery.link_state(&dest_hash)
}

fn try_queue_path_request(
    transport_tx: &mpsc::Sender<TransportMessage>,
    request_hash: [u8; 16],
    drop_existing: bool,
    reason: &str,
) -> bool {
    if drop_existing {
        let (response_tx, _response_rx) = tokio::sync::oneshot::channel();
        let _ = transport_tx.try_send(TransportMessage::Rpc {
            query: TransportQuery::DropPath { dest: request_hash },
            response_tx,
        });
    }
    transport_tx
        .try_send(TransportMessage::RequestPath {
            destination_hash: request_hash,
        })
        .map_err(|e| {
            tracing::debug!(
                dest = %hex::encode(request_hash),
                error = %e,
                reason,
                "path request try_send rejected"
            );
        })
        .is_ok()
}

/// Fire-and-forget suppress + DropAllVia + DropPath + RequestPath for Direct failover.
///
/// When `prefer_ifaces` is non-empty, issue a second RequestPath (Nomad parity) so
/// remaining live hubs — especially private LAN — get another rediscovery chance
/// after Auto was suppressed.
fn queue_path_failover_queries(
    transport_tx: &mpsc::Sender<TransportMessage>,
    dest: [u8; 16],
    vias_to_drop: &[String],
    prefer_ifaces: &[String],
    reason: &str,
) {
    let ops = build_path_failover_control_ops(dest, vias_to_drop, None, prefer_ifaces);
    let (response_tx, _response_rx) = tokio::sync::oneshot::channel();
    if let Err(e) = transport_tx.try_send(TransportMessage::Rpc {
        query: TransportQuery::SuppressCurrentPathInterface {
            dest: ops.dest,
            duration: ops.suppress_secs,
        },
        response_tx,
    }) {
        tracing::debug!(
            dest = %hex::encode(dest),
            error = %e,
            reason,
            "path failover SuppressCurrentPathInterface try_send rejected"
        );
    }
    for via_hex in &ops.vias_to_drop {
        if let Ok(next_hop) = parse_hash16(via_hex) {
            let (response_tx, _response_rx) = tokio::sync::oneshot::channel();
            if let Err(e) = transport_tx.try_send(TransportMessage::Rpc {
                query: TransportQuery::DropAllVia { next_hop },
                response_tx,
            }) {
                tracing::debug!(
                    dest = %hex::encode(dest),
                    via = %via_hex,
                    error = %e,
                    reason,
                    "path failover DropAllVia try_send rejected"
                );
            }
        }
    }
    let _ = try_queue_path_request(transport_tx, dest, true, reason);
    if !ops.prefer_ifaces.is_empty() {
        tracing::debug!(
            dest = %hex::encode(dest),
            prefer = ?ops.prefer_ifaces,
            reason,
            "path failover: extra RequestPath toward prefer-tier live interfaces"
        );
        let _ = transport_tx.try_send(TransportMessage::RequestPath {
            destination_hash: dest,
        });
    }
}

pub fn parse_propagation_hash(hex_str: &str) -> Option<[u8; 16]> {
    parse_hash16(hex_str).ok()
}

fn now_f64() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stack::lxmf_compose;

    fn dest(byte: u8) -> [u8; 16] {
        [byte; 16]
    }

    fn runtime_link_query_response(
        query: &TransportQuery,
        public_key: [u8; 64],
        link_cost: Option<f64>,
    ) -> rns_transport::messages::TransportQueryResponse {
        use rns_transport::messages::{RecalledDestinationRpcEntry, TransportQueryResponse};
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

    /// Direct deliveries and PN deposits both open their link in
    /// `DeliveryLinks::start_direct`, so one request covers both paths.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn delivery_link_request_is_stamped_at_the_announced_link_cost() {
        use lxmf_core::constants::DeliveryMethod;

        let (tx, mut rx) = mpsc::channel(64);
        let (requests_tx, requests_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let public_key = Identity::new().get_public_key();
        // Transport as seen from a peer whose delivery destination announced link cost 12.
        tokio::spawn(async move {
            while let Some(message) = rx.recv().await {
                match message {
                    TransportMessage::Rpc { query, response_tx } => {
                        let _ = response_tx.send(runtime_link_query_response(
                            &query,
                            public_key,
                            Some(12.0),
                        ));
                    }
                    TransportMessage::SendLinkRequest { request, .. } => {
                        let _ = requests_tx.send(request.raw.to_vec());
                    }
                    _ => {}
                }
            }
        });
        let identity = Identity::new();
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let peer = dest(0x7C);
        let msg = lxmf_compose::test_support::finalize_default(lxmf_compose::test_support::draft(
            peer,
            [1u8; 16],
            "",
            "hi",
            DeliveryMethod::Direct,
        ));
        assert!(driver.link_delivery.start_direct(msg).is_ok());

        let mut raw = None;
        for _ in 0..1000 {
            if let Ok(request) = requests_rx.try_recv() {
                raw = Some(request);
                break;
            }
            let _ = driver.link_delivery.tick();
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let raw = raw.expect("no link request was sent");
        assert!(
            rns_link::stamp::link_request_stamp_valid(
                &peer,
                &raw[rns_wire::constants::HEADER_MINSIZE..],
                12.0,
            ),
            "the delivery link request carries no stamp for the peer's announced link cost"
        );
    }

    /// Runtime Links stamp off the outbound driver locks. An expensive announced
    /// cost may grind until `lr_stamp_timeout`; ticking must stay responsive.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn delivery_tick_stays_responsive_for_an_expensive_peer() {
        use lxmf_core::constants::DeliveryMethod;

        let (tx, mut rx) = mpsc::channel(64);
        let (requests_tx, requests_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let public_key = Identity::new().get_public_key();
        // Transport as seen from a peer whose delivery destination announced link cost 24.
        tokio::spawn(async move {
            while let Some(message) = rx.recv().await {
                match message {
                    TransportMessage::Rpc { query, response_tx } => {
                        let _ = response_tx.send(runtime_link_query_response(
                            &query,
                            public_key,
                            Some(24.0),
                        ));
                    }
                    TransportMessage::SendLinkRequest { request, .. } => {
                        let _ = requests_tx.send(request.raw.to_vec());
                    }
                    _ => {}
                }
            }
        });
        let identity = Identity::new();
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let peer = dest(0x7D);
        let msg = lxmf_compose::test_support::finalize_default(lxmf_compose::test_support::draft(
            peer,
            [1u8; 16],
            "",
            "hi",
            DeliveryMethod::Direct,
        ));
        assert!(driver.link_delivery.start_direct(msg).is_ok());

        for _ in 0..50 {
            let started = std::time::Instant::now();
            let _ = driver.link_delivery.tick();
            assert!(
                started.elapsed() < std::time::Duration::from_secs(1),
                "delivery tick blocked on an expensive link-request stamp"
            );
            if requests_rx.try_recv().is_ok() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let _ = peer;
    }

    /// Auto deposits must not grind a discovered PN whose announced link cost
    /// is above the sidecar budget; cascade moves on without a link request.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn propagated_deposit_refuses_an_expensive_pn_before_stamping() {
        use lxmf_core::constants::DeliveryMethod;
        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let (tx, mut rx) = mpsc::channel(64);
        let (requests_tx, requests_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let public_key = Identity::new().get_public_key();
        let expensive = dest(0x11);
        let next = dest(0x22);
        tokio::spawn(async move {
            while let Some(message) = rx.recv().await {
                match message {
                    TransportMessage::Rpc { query, response_tx } => {
                        let cost = match &query {
                            TransportQuery::RecallLinkCost { dest } if *dest == expensive => {
                                Some(24.0)
                            }
                            TransportQuery::RecallLinkCost { .. } => Some(12.0),
                            _ => None,
                        };
                        let _ =
                            response_tx.send(runtime_link_query_response(&query, public_key, cost));
                    }
                    TransportMessage::SendLinkRequest { request, .. } => {
                        let _ = requests_tx.send(request.raw.to_vec());
                    }
                    _ => {}
                }
            }
        });
        let identity = Identity::new();
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        driver.register_identity_key(&hex::encode(expensive), public_key);
        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: expensive,
                is_local: false,
                is_discovered: true,
                hops: Some(1),
                medium: None,
                id: "pn-expensive".into(),
            },
            PnCascadeCandidate {
                hash: next,
                is_local: false,
                is_discovered: true,
                hops: Some(2),
                medium: None,
                id: "pn-next".into(),
            },
        ]);
        let dest_hash = dest(0xcd);
        let msg =
            lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Propagated);
        let msg_hash = msg.message_id();
        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);
        driver.deliver_propagated(&mut router, &event_tx, msg, expensive);
        assert_eq!(driver.pending_pn_targets.get(&msg_hash), Some(&next));
        assert!(
            requests_rx.try_recv().is_err(),
            "an expensive PN must not receive a deposit link request"
        );
    }

    #[test]
    fn path_gate_allows_first_request() {
        let gate = PathRequestGate::new();
        assert_eq!(gate.decide(dest(1), 100.0), PathRequestDecision::Send);
    }

    #[test]
    fn path_gate_backoffs_after_queue_failure() {
        let mut gate = PathRequestGate::new();
        gate.record_queue_failure(dest(1), 100.0);
        assert_eq!(gate.decide(dest(1), 110.0), PathRequestDecision::Backoff);
        assert_eq!(gate.decide(dest(1), 121.0), PathRequestDecision::Send);
    }

    #[test]
    fn path_gate_max_attempts_fails_terminal() {
        let mut gate = PathRequestGate::new();
        for i in 0..PATH_REQUEST_MAX_ATTEMPTS {
            gate.record_queue_failure(dest(2), 100.0 + f64::from(i));
        }
        assert_eq!(
            gate.decide(dest(2), 500.0),
            PathRequestDecision::MaxAttempts
        );
    }

    #[test]
    fn path_gate_backoffs_after_successful_send() {
        let mut gate = PathRequestGate::new();
        gate.record_send(dest(4), 100.0);
        assert_eq!(gate.decide(dest(4), 110.0), PathRequestDecision::Backoff);
        assert_eq!(gate.decide(dest(4), 121.0), PathRequestDecision::Send);
    }

    #[test]
    fn path_gate_clears_on_path_resolution() {
        let mut gate = PathRequestGate::new();
        gate.record_queue_failure(dest(3), 100.0);
        gate.clear_destination(dest(3));
        assert_eq!(gate.decide(dest(3), 101.0), PathRequestDecision::Send);
    }

    #[test]
    fn enqueue_router_missing_propagation_node_keeps_message_and_fails_outbound() {
        use lxmf_core::constants::{DeliveryMethod, MessageState};

        use lxmf_core::router::{LxmRouter, RouterConfig, SendError};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xab);
        let msg = lxmf_compose::test_support::finalize_default(lxmf_compose::test_support::draft(
            dest_hash,
            [1u8; 16],
            "",
            "hi",
            DeliveryMethod::Propagated,
        ));
        // LXMF 1.4: the message id is derived from the signed bytes and cannot be assigned.
        let msg_hash = msg.message_id();
        let pn_hash = dest(0x11);
        driver
            .pn_cascade_tried
            .insert(msg_hash, HashSet::from([pn_hash]));
        driver.pending_pn_targets.insert(msg_hash, pn_hash);
        driver.pn_cascade_local.insert(msg_hash);

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, mut event_rx) = broadcast::channel(8);

        let typed = enqueue_router(&mut router, msg.clone());
        let Err(SendError::MissingOutboundPropagationNode(failed)) = typed else {
            panic!("expected MissingOutboundPropagationNode, got {typed:?}");
        };
        assert_eq!(failed.message_id(), msg_hash);
        assert_eq!(failed.state, MessageState::Failed);
        assert!(router.pending_outbound.is_empty());

        assert!(!driver.enqueue_or_fail(&mut router, &event_tx, msg));
        assert!(!driver.pn_cascade_tried.contains_key(&msg_hash));
        assert!(!driver.pending_pn_targets.contains_key(&msg_hash));
        assert!(!driver.pn_cascade_local.contains(&msg_hash));

        let mut saw_failed = false;
        while let Ok(frame) = event_rx.try_recv() {
            if frame.contains("\"status\":\"failed\"") && frame.contains(&hex::encode(msg_hash)) {
                saw_failed = true;
            }
        }
        assert!(saw_failed, "missing PN must emit outbound failed status");
    }

    /// LXMF 1.4: reply-ticket preparation moved to `LxmRouter::prepare_outbound(&mut draft)` before
    /// signing, so `try_send` of a finalized message no longer reports
    /// `TicketPreparation::AlreadySigned`; the signed message is queued as-is.
    #[test]
    fn enqueue_router_queues_finalized_message_even_when_draft_requested_ticket() {
        use lxmf_core::constants::{DeliveryMethod, MessageState};
        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xcd);
        let mut draft = lxmf_compose::test_support::draft(
            dest_hash,
            [1u8; 16],
            "ticket",
            "late",
            DeliveryMethod::Direct,
        );
        draft.include_ticket = true;
        let msg =
            lxmf_compose::test_support::finalize(draft, &identity.get_signing_key().expect("sk"));
        let msg_hash = msg.message_id();

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);

        assert!(driver.enqueue_or_fail(&mut router, &event_tx, msg));
        assert_eq!(router.pending_outbound.len(), 1);
        assert_eq!(router.pending_outbound[0].message_id(), msg_hash);
        assert_eq!(router.pending_outbound[0].state, MessageState::Outbound);
    }

    #[test]
    fn path_route_for_returns_cached_hops_and_iface() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xcd);
        assert_eq!(driver.path_route_for(&dest_hash), None);
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 4,
            hex_key: hex::encode(dest_hash),
            interface: Some("RNode Serial".into()),
            via: None,
        }]);
        assert_eq!(
            driver.path_route_for(&dest_hash),
            Some((4, Some("RNode Serial".into())))
        );
    }

    #[test]
    fn clear_path_to_removes_stale_route_so_refresh_can_reinstall() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xab);
        let dest_hex = hex::encode(dest_hash);
        // Stale cached route (5 hops).
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 5,
            hex_key: dest_hex.clone(),
            interface: Some("TTP_TCP".into()),
            via: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
        }]);
        assert!(driver.has_path_to(&dest_hex));
        assert_eq!(
            driver.path_interfaces.get(&dest_hash).map(String::as_str),
            Some("TTP_TCP")
        );
        assert_eq!(
            driver.path_vias.get(&dest_hash).map(String::as_str),
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        );

        // Force refresh: drop local cache (transport DropPath happens in live.rs).
        driver.clear_path_to(&dest_hex);
        assert!(!driver.has_path_to(&dest_hex));
        assert!(!driver.path_interfaces.contains_key(&dest_hash));
        assert!(!driver.path_vias.contains_key(&dest_hash));

        // Fresh route response reinstalls with updated hops.
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 2,
            hex_key: dest_hex.clone(),
            interface: Some("Local Transport Pi".into()),
            via: Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into()),
        }]);
        assert!(driver.has_path_to(&dest_hex));
        assert_eq!(driver.route_hops.get(&dest_hash).copied(), Some(2));
        assert_eq!(
            driver.path_interfaces.get(&dest_hash).map(String::as_str),
            Some("Local Transport Pi")
        );
        assert_eq!(
            driver.path_vias.get(&dest_hash).map(String::as_str),
            Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
        );
    }

    /// Route fixture for a destination byte, wired so every path map gets populated.
    fn seeded_route(byte: u8) -> PathTableRoute {
        let hash = dest(byte);
        PathTableRoute {
            hash,
            hops: 3,
            hex_key: hex::encode(hash),
            interface: Some("TTP_TCP".into()),
            via: Some(hex::encode(dest(0xee))),
        }
    }

    #[test]
    fn clear_all_paths_empties_every_path_map() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let routes = [seeded_route(0xa1), seeded_route(0xa2), seeded_route(0xa3)];
        driver.update_path_table(&routes);
        for route in &routes {
            assert!(driver.has_path_to(&route.hex_key));
        }

        driver.clear_all_paths();

        for route in &routes {
            assert!(
                !driver.has_path_to(&route.hex_key),
                "path must be gone after bulk clear"
            );
        }
        assert!(driver.path_table_hashes.is_empty());
        assert!(driver.route_hops.is_empty());
        assert!(driver.path_interfaces.is_empty());
        assert!(driver.path_vias.is_empty());
    }

    #[test]
    fn clear_all_paths_on_empty_driver_is_noop() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        driver.clear_all_paths();
        driver.clear_all_paths();
        assert!(driver.path_table_hashes.is_empty());
        assert!(!driver.has_path_to(&hex::encode(dest(0xa1))));
    }

    #[test]
    fn clear_all_paths_leaves_driver_able_to_reinstall_routes() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xb7);
        let dest_hex = hex::encode(dest_hash);
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 5,
            hex_key: dest_hex.clone(),
            interface: Some("TTP_TCP".into()),
            via: None,
        }]);

        driver.clear_all_paths();
        assert!(!driver.has_path_to(&dest_hex));

        // Announces repopulate the table after a bulk clear.
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 2,
            hex_key: dest_hex.clone(),
            interface: Some("Local Transport Pi".into()),
            via: None,
        }]);
        assert!(driver.has_path_to(&dest_hex));
        assert_eq!(driver.route_hops.get(&dest_hash).copied(), Some(2));
    }

    #[test]
    fn clear_all_paths_resets_path_request_backoff() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xc4);
        // Exhaust the gate so decide() would refuse further path requests.
        for _ in 0..PATH_REQUEST_MAX_ATTEMPTS {
            driver
                .path_request_gate
                .record_queue_failure(dest_hash, 0.0);
        }
        assert!(matches!(
            driver.path_request_gate.decide(dest_hash, 1.0),
            PathRequestDecision::MaxAttempts
        ));

        driver.clear_all_paths();

        assert!(matches!(
            driver.path_request_gate.decide(dest_hash, 1.0),
            PathRequestDecision::Send
        ));
    }

    #[test]
    fn requeue_direct_after_path_failover_exhausts_then_clears_state() {
        use crate::stack::path_failover::MAX_VIA_FAILOVERS;
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, mut rx) = mpsc::channel(32);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xcd);
        let msg_hash = lxmf_compose::test_support::fixed_message(
            dest_hash,
            "hi",
            lxmf_core::constants::DeliveryMethod::Direct,
        )
        .message_id();
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 4,
            hex_key: hex::encode(dest_hash),
            interface: Some("TTP_TCP".into()),
            via: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
        }]);

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);

        let make_msg =
            || lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Direct);

        for round in 1..=MAX_VIA_FAILOVERS {
            // Drain queued control messages so the channel stays open.
            while rx.try_recv().is_ok() {}
            // Reinstall a path so each round has an iface/via to record.
            driver.update_path_table(&[PathTableRoute {
                hash: dest_hash,
                hops: 4,
                hex_key: hex::encode(dest_hash),
                interface: Some(format!("Hub{round}")),
                via: Some(format!("{round:032x}")),
            }]);
            let result = driver.requeue_direct_after_path_failover(
                &mut router,
                &event_tx,
                make_msg(),
                dest_hash,
                "timed out waiting for link proof",
            );
            assert!(result.is_ok(), "round {round} should re-queue");
            let state = driver
                .direct_path_failovers
                .get(&msg_hash)
                .expect("failover state retained");
            assert_eq!(state.rounds, round);
            assert_eq!(state.tried_interfaces.len(), round as usize);
        }

        while rx.try_recv().is_ok() {}
        let exhausted = driver.requeue_direct_after_path_failover(
            &mut router,
            &event_tx,
            make_msg(),
            dest_hash,
            "timed out waiting for link proof",
        );
        assert!(exhausted.is_err(), "round after MAX should exhaust");
        assert!(
            !driver.direct_path_failovers.contains_key(&msg_hash),
            "exhausted state must be removed"
        );
    }

    fn iface_row(
        name: &str,
        iface_type: &str,
        enabled: bool,
        status: &str,
        host: Option<&str>,
    ) -> InterfaceRow {
        use crate::stack::types::interface_discovery_defaults;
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
            iface_type: iface_type.into(),
            enabled,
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

    #[test]
    fn auto_failure_sets_degraded_and_queues_extra_request_path() {
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, mut rx) = mpsc::channel(64);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        driver.update_interfaces(vec![
            iface_row("Auto", "auto", true, "up", None),
            iface_row(
                "Local Transport Pi",
                "tcp",
                true,
                "up",
                Some("192.168.1.111"),
            ),
            iface_row("Ratspeak 2", "tcp", true, "up", Some("2.ratspeak.org")),
        ]);
        let dest_hash = dest(0xef);
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 1,
            hex_key: hex::encode(dest_hash),
            interface: Some("Auto".into()),
            via: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
        }]);

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);
        let msg =
            lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Direct);

        let result = driver.requeue_direct_after_path_failover(
            &mut router,
            &event_tx,
            msg,
            dest_hash,
            "timed out waiting for link proof",
        );
        assert!(result.is_ok());
        assert!(
            driver.auto_delivery_degraded_until > now_f64(),
            "Auto Direct failure must latch delivery-degraded window"
        );

        let mut request_path_count = 0usize;
        while let Ok(msg) = rx.try_recv() {
            if matches!(msg, TransportMessage::RequestPath { .. }) {
                request_path_count += 1;
            }
        }
        assert!(
            request_path_count >= 2,
            "prefer_private should queue DropPath RequestPath plus extra RequestPath, got {request_path_count}"
        );

        // Degraded + private live → preempt next Direct start.
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 1,
            hex_key: hex::encode(dest_hash),
            interface: Some("Auto".into()),
            via: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
        }]);
        assert!(driver.maybe_preempt_unhealthy_auto_path(dest_hash));
        assert!(!driver.has_path_to(&hex::encode(dest_hash)));
    }

    #[test]
    fn healthy_auto_with_down_sibling_does_not_preempt() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        driver.update_interfaces(vec![
            iface_row("Auto", "auto", true, "up", None),
            iface_row("Auto Backup", "auto", true, "down", None),
            iface_row(
                "Local Transport Pi",
                "tcp",
                true,
                "up",
                Some("192.168.1.111"),
            ),
        ]);
        let dest_hash = dest(0xaa);
        driver.update_path_table(&[PathTableRoute {
            hash: dest_hash,
            hops: 1,
            hex_key: hex::encode(dest_hash),
            interface: Some("Auto".into()),
            via: None,
        }]);
        assert!(!driver.maybe_preempt_unhealthy_auto_path(dest_hash));
        assert!(driver.has_path_to(&hex::encode(dest_hash)));
    }

    #[test]
    fn path_gate_warn_is_rate_limited() {
        let mut gate = PathRequestGate::new();
        assert!(gate.should_warn(dest(4), 100.0));
        assert!(!gate.should_warn(dest(4), 110.0));
        assert!(gate.should_warn(dest(4), 121.0));
    }

    #[test]
    fn register_identity_key_is_retrievable() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest = "0123456789abcdef0123456789abcdef";
        let key = [0x7au8; 64];
        driver.register_identity_key(dest, key);
        assert_eq!(driver.public_key_for(dest), Some(key));
        assert_eq!(driver.public_key_for(&dest.to_uppercase()), Some(key));
    }

    #[test]
    fn pin_identity_survives_eviction_flood() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let pn_hex = "deadbeef".to_string() + &"ab".repeat(12);
        let pn_key = [0x42u8; 64];
        driver.pin_identity_for_propagation(&pn_hex, pn_key);
        for i in 0..(MAX_KNOWN_IDENTITIES + 64) {
            let hex = format!("{i:032x}");
            driver.register_identity_key(&hex, [((i % 250) + 1) as u8; 64]);
        }
        assert!(driver.identity_known_for(&pn_hex));
        assert_eq!(driver.public_key_for(&pn_hex), Some(pn_key));
        let for_prop = driver.known_identities_for_propagation();
        assert_eq!(for_prop.get(&pn_hex.to_lowercase()), Some(&pn_key));
        driver.clear_propagation_identity_pins();
        // Pin cleared — known_identities may still hold the key until capacity pressure.
        assert!(driver.identity_known_for(&pn_hex));
    }

    #[test]
    fn superseded_sync_owner_cannot_pin_or_release_newer_run_for_same_pn() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let pn_hex = "deadbeef".to_string() + &"ab".repeat(12);
        let pn_hash: [u8; 16] = hex::decode(&pn_hex).unwrap().try_into().unwrap();
        driver.register_identity_key(&pn_hex, [0x42u8; 64]);

        let old_run = driver.begin_propagation_sync_owner();
        let new_run = driver.begin_propagation_sync_owner();
        driver.set_propagation_sync_target(Some(pn_hash));
        assert!(driver.pin_known_identity_for_propagation_owned(new_run, &pn_hex));

        assert!(!driver.owns_propagation_sync(old_run));
        assert!(!driver.release_propagation_sync_owner(old_run, pn_hash));
        assert_eq!(driver.propagation_sync_target(), Some(pn_hash));
        assert!(driver.pinned_identities.contains_key(&pn_hex));
        driver.pinned_identities.clear();
        assert!(!driver.pin_known_identity_for_propagation_owned(old_run, &pn_hex));
        assert!(driver.pinned_identities.is_empty());

        assert!(driver.pin_known_identity_for_propagation_owned(new_run, &pn_hex));
        assert!(driver.release_propagation_sync_owner(new_run, pn_hash));
        assert_eq!(driver.propagation_sync_target(), None);
        assert!(driver.pinned_identities.is_empty());
        assert!(!driver.owns_propagation_sync(new_run));
    }

    #[test]
    fn pin_known_identity_for_propagation_pins_only_known_keys() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let unknown_hex = "cafebabe".to_string() + &"cd".repeat(12);
        assert!(!driver.pin_known_identity_for_propagation(&unknown_hex));
        assert!(!driver.identity_known_for(&unknown_hex));

        let pn_hex = "deadbeef".to_string() + &"ab".repeat(12);
        let pn_key = [0x42u8; 64];
        driver.register_identity_key(&pn_hex, pn_key);
        assert!(driver.pin_known_identity_for_propagation(&pn_hex.to_uppercase()));
        for i in 0..(MAX_KNOWN_IDENTITIES + 64) {
            let hex = format!("{i:032x}");
            driver.register_identity_key(&hex, [((i % 250) + 1) as u8; 64]);
        }
        assert_eq!(driver.public_key_for(&pn_hex), Some(pn_key));
    }

    #[test]
    fn choose_lxmf_send_route_prefers_direct_when_path_and_pubkey_known() {
        assert_eq!(
            choose_lxmf_send_route(true, true, true),
            LxmfSendRoute::Direct
        );
    }

    #[test]
    fn choose_lxmf_send_route_uses_propagated_when_offline_with_pn() {
        assert_eq!(
            choose_lxmf_send_route(false, false, true),
            LxmfSendRoute::Propagated
        );
    }

    #[test]
    fn choose_lxmf_send_route_errors_without_path_or_pn() {
        assert_eq!(
            choose_lxmf_send_route(false, false, false),
            LxmfSendRoute::NoPropagationNode
        );
    }

    #[test]
    fn choose_lxmf_send_route_keeps_direct_when_path_without_pubkey() {
        assert_eq!(
            choose_lxmf_send_route(true, false, false),
            LxmfSendRoute::Direct
        );
    }

    #[test]
    fn should_retry_propagated_link_closed_while_attempts_remain() {
        assert!(should_retry_propagated_link_failure(
            DeliveryMethod::Propagated,
            DeliveryFailure::LinkClosed,
            1,
        ));
        assert!(should_retry_propagated_link_failure(
            DeliveryMethod::Propagated,
            DeliveryFailure::LinkNotEstablished,
            MAX_DELIVERY_ATTEMPTS,
        ));
        assert!(!should_retry_propagated_link_failure(
            DeliveryMethod::Propagated,
            DeliveryFailure::LinkClosed,
            MAX_DELIVERY_ATTEMPTS + 1,
        ));
        assert!(!should_retry_propagated_link_failure(
            DeliveryMethod::Direct,
            DeliveryFailure::LinkClosed,
            1,
        ));
        assert!(!should_retry_propagated_link_failure(
            DeliveryMethod::Propagated,
            DeliveryFailure::ResourceRejected,
            1,
        ));
    }

    #[test]
    fn should_defer_propagated_when_sync_or_pending_owns_pn_link() {
        assert!(should_defer_propagated_for_pn_link(true, false));
        assert!(should_defer_propagated_for_pn_link(false, true));
        assert!(should_defer_propagated_for_pn_link(true, true));
        assert!(!should_defer_propagated_for_pn_link(false, false));
    }

    #[test]
    fn set_inbound_packet_sender_installs_channel_on_link_delivery_manager() {
        // Smoke: driver adapter stores the sender; live.rs + spawn_lxmf_outbound_backchannel
        // cover end-to-end delivery. Without this call, LDM Acks and drops plaintext.
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let (inbound_tx, mut inbound_rx) = mpsc::unbounded_channel::<(Vec<u8>, [u8; 16])>();
        driver.set_inbound_packet_sender(inbound_tx.clone());
        // Prove the UnboundedSender we installed is live (clone still delivers).
        let link_id = [0xD1; 16];
        inbound_tx
            .send((b"probe".to_vec(), link_id))
            .expect("installed sender must remain open");
        let (payload, got_link) = inbound_rx.try_recv().expect("probe");
        assert_eq!(payload, b"probe");
        assert_eq!(got_link, link_id);
    }

    #[test]
    fn try_advance_pn_cascade_orders_preferred_remote_local_then_exhausts() {
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(32);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let preferred = [0x11u8; 16];
        let next_remote = [0x22u8; 16];
        let local = [0x99u8; 16];
        let dest_hash = dest(0xcd);
        let msg_hash = lxmf_compose::test_support::fixed_message(
            dest_hash,
            "hi",
            lxmf_core::constants::DeliveryMethod::Direct,
        )
        .message_id();

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);
        driver.set_propagation_node(&mut router, Some(preferred));
        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: preferred,
                is_local: false,
                is_discovered: false,
                hops: Some(1),
                medium: None,
                id: "pn-a".into(),
            },
            PnCascadeCandidate {
                hash: next_remote,
                is_local: false,
                is_discovered: false,
                hops: Some(2),
                medium: None,
                id: "pn-b".into(),
            },
            PnCascadeCandidate {
                hash: local,
                is_local: true,
                is_discovered: false,
                hops: Some(0),
                medium: None,
                id: "local-prop".into(),
            },
        ]);

        let make_direct =
            || lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Direct);

        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, make_direct())
                .is_ok()
        );
        assert_eq!(driver.pending_pn_targets.get(&msg_hash), Some(&preferred));
        assert!(!driver.pn_cascade_local.contains(&msg_hash));

        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, make_direct())
                .is_ok()
        );
        assert_eq!(driver.pending_pn_targets.get(&msg_hash), Some(&next_remote));
        assert!(!driver.pn_cascade_local.contains(&msg_hash));

        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, make_direct())
                .is_ok()
        );
        assert_eq!(driver.pending_pn_targets.get(&msg_hash), Some(&local));
        assert!(driver.pn_cascade_local.contains(&msg_hash));

        let exhausted = driver.try_advance_pn_cascade(&mut router, &event_tx, make_direct());
        assert!(exhausted.is_err(), "cascade must exhaust after local-prop");
    }

    #[test]
    fn pack_error_classifies_pn_level_and_formats_reason() {
        let no_key = PackPropagationError::NoRecipientKey;
        let envelope = PackPropagationError::Envelope(MessageError::PackFailed("enc".into()));
        let pack = PackPropagationError::Pack(MessageError::PackFailed("stamp".into()));
        assert!(
            !no_key.is_pn_level(),
            "missing recipient key is per-message"
        );
        assert!(!envelope.is_pn_level(), "envelope build is per-message");
        assert!(pack.is_pn_level(), "pack-for-PN failure is PN-level");
        assert_eq!(no_key.to_string(), "no recipient identity key");
        assert!(envelope.to_string().contains("envelope build failed"));
        assert!(envelope.to_string().contains("enc"));
        assert!(
            pack.to_string()
                .contains("pack for propagation node failed")
        );
        assert!(pack.to_string().contains("stamp"));
    }

    #[test]
    fn pack_failure_without_recipient_key_reports_typed_reason() {
        use lxmf_core::constants::DeliveryMethod;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(32);
        let driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let msg =
            lxmf_compose::test_support::fixed_message(dest(0xcd), "hi", DeliveryMethod::Propagated);
        let err = driver
            .pack_for_propagation(&msg, [0x11u8; 16], 0.0)
            .expect_err("destination key unknown");
        assert!(matches!(err, PackPropagationError::NoRecipientKey), "{err}");
    }

    #[test]
    fn pn_pack_cooldown_skips_pn_in_cascade_until_it_lapses() {
        use lxmf_core::constants::DeliveryMethod;
        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(32);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let bad_pn = [0x11u8; 16];
        let good_pn = [0x22u8; 16];
        let dest_hash = dest(0xcd);
        let make =
            || lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Direct);
        let msg_hash = make().message_id();
        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);
        driver.set_propagation_node(&mut router, Some(bad_pn));
        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: bad_pn,
                is_local: false,
                is_discovered: false,
                hops: Some(1),
                medium: None,
                id: "pn-bad".into(),
            },
            PnCascadeCandidate {
                hash: good_pn,
                is_local: false,
                is_discovered: false,
                hops: Some(2),
                medium: None,
                id: "pn-good".into(),
            },
        ]);

        driver.start_pn_pack_cooldown(bad_pn, now_f64());
        assert_eq!(driver.pn_pack_cooldown_active(now_f64()), vec![bad_pn]);
        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, make())
                .is_ok()
        );
        assert_eq!(
            driver.pending_pn_targets.get(&msg_hash),
            Some(&good_pn),
            "cooling-down PN is skipped even though it is preferred"
        );

        // After the cool-down lapses the PN is eligible again.
        assert_eq!(
            driver.pn_pack_cooldown_active(now_f64() + PN_PACK_COOLDOWN_SECS + 1.0),
            Vec::<[u8; 16]>::new()
        );
        driver.start_pn_pack_cooldown([0x33u8; 16], now_f64() + PN_PACK_COOLDOWN_SECS + 10.0);
        assert!(
            !driver.pn_pack_cooldown_until.contains_key(&bad_pn),
            "expired entries are pruned on the next cool-down insert"
        );
    }

    #[test]
    fn pn_cascade_source_contract_replaces_one_shot_fallback() {
        let src = include_str!("lxmf_outbound.rs");
        assert!(
            src.contains("fn try_advance_pn_cascade"),
            "outbound driver must advance multi-PN cascade after Direct exhaust"
        );
        assert!(
            src.contains("match self.try_advance_pn_cascade"),
            "delivery fail paths must call try_advance_pn_cascade"
        );
        assert!(
            src.contains("stored_locally"),
            "local-prop cascade step must emit stored_locally"
        );
        assert!(
            src.contains("PN_DEPOSIT_DEFER_ADVANCE_AFTER"),
            "sync/pending PN-link deferral must eventually advance cascade"
        );
        assert!(
            src.contains("pending_pn_targets") && src.contains("apply_pending_pn_targets"),
            "per-message PN targets must rewrite DeliverOverLink.target"
        );
        assert!(
            src.contains("pack_for_propagation failed — advancing PN cascade"),
            "pack failure must advance cascade instead of bare requeue"
        );
        assert!(
            src.contains("announced_link_cost_over_budget")
                && src.contains("announced link cost above sidecar budget — advancing PN cascade"),
            "automatic PN deposits must refuse announced link costs above the sidecar budget"
        );
        assert!(
            src.contains("\"LXMF outbound delivery failed\"")
                && src.contains("msg = %hex::encode(message.message_id())"),
            "terminal outbound failure warn must carry the message hash"
        );
        assert!(
            src.contains("error = %err") && src.contains("start_pn_pack_cooldown"),
            "pack failure must log the typed reason and cool down PN-level failures"
        );
        assert!(
            src.contains("propagated delivery attempt budget reached — advancing PN cascade"),
            "max delivery attempts must advance cascade instead of bare requeue"
        );
        let legacy_one_shot = concat!("should_fallback_", "direct_to_pn");
        assert!(
            !src.contains(legacy_one_shot),
            "one-shot Direct→PN helper must be removed; live path uses PN cascade"
        );
    }

    #[test]
    fn outbound_source_exposes_inbound_packet_sender_adapter() {
        let src = include_str!("lxmf_outbound.rs");
        assert!(
            src.contains("pub fn set_inbound_packet_sender"),
            "outbound driver must expose set_inbound_packet_sender for live wiring"
        );
        assert!(
            src.contains("self.link_delivery.set_inbound_packet_sender(tx)"),
            "adapter must forward to DeliveryLinks"
        );
    }

    #[test]
    fn on_propagated_link_timeout_advances_cascade_when_other_pns_remain() {
        // Observed Prefer hashes (thunderhost / deadbeef): link-timeout must not hammer
        // the same PN while other cascade candidates remain.
        use lxmf_core::constants::DeliveryMethod;
        use lxmf_core::delivery_links::DeliveryResult;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(32);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        // Fixture hashes from Joey Prefer (9f3f…) / w0rmt Prefer (deadbeef).
        let prefer = hex::decode("9f3f189e9f3f189e9f3f189e9f3f189e")
            .ok()
            .and_then(|b| <[u8; 16]>::try_from(b.as_slice()).ok())
            .unwrap_or([0x9f; 16]);
        let next = hex::decode("deadbeefdeadbeefdeadbeefdeadbeef")
            .ok()
            .and_then(|b| <[u8; 16]>::try_from(b.as_slice()).ok())
            .unwrap_or([0xde; 16]);
        let dest_hash = dest(0xcd);
        let msg_hash = lxmf_compose::test_support::fixed_message(
            dest_hash,
            "hi",
            lxmf_core::constants::DeliveryMethod::Direct,
        )
        .message_id();

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, mut event_rx) = broadcast::channel(16);
        driver.set_propagation_node(&mut router, Some(prefer));
        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: prefer,
                is_local: false,
                is_discovered: false,
                hops: Some(2),
                medium: None,
                id: "pn-9f3f189e".into(),
            },
            PnCascadeCandidate {
                hash: next,
                is_local: false,
                is_discovered: false,
                hops: Some(3),
                medium: None,
                id: "pn-deadbeef".into(),
            },
        ]);

        // Enter cascade on Prefer (marks Prefer tried).
        let msg =
            lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Direct);
        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, msg)
                .is_ok()
        );
        assert_eq!(driver.pending_pn_targets.get(&msg_hash), Some(&prefer));

        let mut failed =
            lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Propagated);
        failed.delivery_attempts = 1;
        driver.handle_delivery_result(
            &mut router,
            &event_tx,
            DeliveryResult::Failed {
                link_id: Some(prefer),
                msg_hash,
                dest_hash: prefer,
                message: failed,
                failure: DeliveryFailure::LinkNotEstablished,
                reason: "link establishment timeout".into(),
                link_activated: false,
            },
        );

        assert_eq!(
            driver.pending_pn_targets.get(&msg_hash),
            Some(&next),
            "timeout on Prefer must advance to next PN (not requeue Prefer)"
        );
        assert!(!driver.pn_cascade_local.contains(&msg_hash));

        // Intermediate status stays sending/propagated (not terminal failed).
        let mut saw_sending = false;
        while let Ok(frame) = event_rx.try_recv() {
            if frame.contains("\"status\":\"sending\"") && frame.contains("propagated") {
                saw_sending = true;
            }
            assert!(
                !frame.contains("\"status\":\"failed\""),
                "must not emit failed while cascade capacity remains: {frame}"
            );
        }
        assert!(saw_sending, "cascade advance should emit sending");
    }

    #[test]
    fn set_pn_cascade_candidates_reports_only_real_changes() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(32);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let candidate = |hops| PnCascadeCandidate {
            hash: [0x9fu8; 16],
            is_local: false,
            is_discovered: true,
            hops: Some(hops),
            medium: None,
            id: "pn-a".into(),
        };

        assert!(driver.set_pn_cascade_candidates(vec![candidate(2)]));
        assert!(
            !driver.set_pn_cascade_candidates(vec![candidate(2)]),
            "identical rebuild must not log again"
        );
        assert!(driver.set_pn_cascade_candidates(vec![candidate(3)]));
        assert_eq!(
            driver.pn_cascade_candidates[0].hops,
            Some(3),
            "hops refresh must still be stored"
        );
    }

    #[test]
    fn pn_cascade_change_log_level_reserves_info_for_count_changes() {
        let candidate = |hash_byte: u8, hops| PnCascadeCandidate {
            hash: [hash_byte; 16],
            is_local: false,
            is_discovered: true,
            hops: Some(hops),
            medium: None,
            id: format!("discovered-{hash_byte:02x}"),
        };
        let three = vec![candidate(1, 1), candidate(2, 2), candidate(3, 3)];

        assert_eq!(pn_cascade_change_log_level(&three, &three), None);
        let hops_only = vec![candidate(1, 2), candidate(2, 3), candidate(3, 4)];
        assert_eq!(pn_cascade_change_log_level(&three, &hops_only), None);

        let reordered = vec![candidate(2, 1), candidate(1, 2), candidate(3, 3)];
        assert_eq!(
            pn_cascade_change_log_level(&three, &reordered),
            Some(tracing::Level::DEBUG)
        );
        let swapped = vec![candidate(1, 1), candidate(2, 2), candidate(4, 3)];
        assert_eq!(
            pn_cascade_change_log_level(&three, &swapped),
            Some(tracing::Level::DEBUG)
        );

        assert_eq!(
            pn_cascade_change_log_level(&three[..2], &three),
            Some(tracing::Level::INFO)
        );
        assert_eq!(
            pn_cascade_change_log_level(&three, &[]),
            Some(tracing::Level::INFO)
        );
    }

    #[test]
    fn pn_cascade_membership_eq_ignores_hops_and_medium_churn() {
        use crate::stack::path_medium::PathMediumSetting;

        let candidate = |hash_byte: u8, hops, medium, id: &str| PnCascadeCandidate {
            hash: [hash_byte; 16],
            is_local: false,
            is_discovered: true,
            hops,
            medium,
            id: id.into(),
        };
        let a = vec![
            candidate(1, Some(2), None, "pn-a"),
            candidate(2, Some(3), None, "pn-b"),
        ];
        let hops_only = vec![
            candidate(1, Some(4), Some(PathMediumSetting::Rf), "pn-a"),
            candidate(2, None, None, "pn-b"),
        ];
        assert!(pn_cascade_membership_eq(&a, &hops_only));

        let reordered = vec![
            candidate(2, Some(3), None, "pn-b"),
            candidate(1, Some(2), None, "pn-a"),
        ];
        assert!(!pn_cascade_membership_eq(&a, &reordered));

        let swapped = vec![
            candidate(1, Some(2), None, "pn-a"),
            candidate(3, Some(3), None, "pn-c"),
        ];
        assert!(!pn_cascade_membership_eq(&a, &swapped));
        assert!(!pn_cascade_membership_eq(&a, &a[..1]));
    }

    #[test]
    fn on_propagated_link_timeout_exhausts_to_failed_without_local_prop() {
        use lxmf_core::constants::DeliveryMethod;
        use lxmf_core::delivery_links::DeliveryResult;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(32);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let prefer = [0x9fu8; 16];
        let dest_hash = dest(0xcd);
        let msg_hash = lxmf_compose::test_support::fixed_message(
            dest_hash,
            "hi",
            lxmf_core::constants::DeliveryMethod::Direct,
        )
        .message_id();

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, mut event_rx) = broadcast::channel(16);
        driver.set_propagation_node(&mut router, Some(prefer));
        driver.set_pn_cascade_candidates(vec![PnCascadeCandidate {
            hash: prefer,
            is_local: false,
            is_discovered: false,
            hops: Some(2),
            medium: None,
            id: "pn-only".into(),
        }]);

        let msg =
            lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Direct);
        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, msg)
                .is_ok()
        );

        // Exhaust retry budget so last-candidate requeue is skipped → terminal failed.
        let mut failed =
            lxmf_compose::test_support::fixed_message(dest_hash, "hi", DeliveryMethod::Propagated);
        failed.delivery_attempts = MAX_DELIVERY_ATTEMPTS + 1;
        driver.handle_delivery_result(
            &mut router,
            &event_tx,
            DeliveryResult::Failed {
                link_id: Some(prefer),
                msg_hash,
                dest_hash: prefer,
                message: failed,
                failure: DeliveryFailure::LinkNotEstablished,
                reason: "link establishment timeout".into(),
                link_activated: false,
            },
        );

        let mut saw_failed = false;
        while let Ok(frame) = event_rx.try_recv() {
            if frame.contains("\"status\":\"failed\"") {
                saw_failed = true;
            }
        }
        assert!(
            saw_failed,
            "single Prefer with exhausted attempts and no local-prop → failed"
        );
    }

    #[test]
    fn deposit_defers_then_advances_when_sync_owns_pn_link() {
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(32);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let prefer = [0x9fu8; 16];
        let next = [0xdeu8; 16];
        let dest_hash = dest(0xcd);
        let msg_hash = lxmf_compose::test_support::fixed_message(
            dest_hash,
            "busy",
            lxmf_core::constants::DeliveryMethod::Direct,
        )
        .message_id();
        let dest_pub = Identity::new().get_public_key();
        driver.register_identity_key(&hex::encode(dest_hash), dest_pub);
        driver.register_identity_key(&hex::encode(prefer), Identity::new().get_public_key());
        driver.register_identity_key(&hex::encode(next), Identity::new().get_public_key());

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(16);
        driver.set_propagation_node(&mut router, Some(prefer));
        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: prefer,
                is_local: false,
                is_discovered: false,
                hops: Some(1),
                medium: None,
                id: "pn-a".into(),
            },
            PnCascadeCandidate {
                hash: next,
                is_local: false,
                is_discovered: false,
                hops: Some(2),
                medium: None,
                id: "pn-b".into(),
            },
        ]);
        driver.set_propagation_sync_target(Some(prefer));

        let msg = lxmf_compose::test_support::fixed_message(
            dest_hash,
            "busy",
            DeliveryMethod::Propagated,
        );
        driver.mark_pn_tried(msg_hash, prefer);
        driver.pending_pn_targets.insert(msg_hash, prefer);

        for _ in 0..PN_DEPOSIT_DEFER_ADVANCE_AFTER {
            let attempt = msg.clone();
            driver.deliver_propagated(&mut router, &event_tx, attempt, prefer);
        }
        assert_eq!(
            driver.pending_pn_targets.get(&msg_hash),
            Some(&next),
            "after PN_DEPOSIT_DEFER_ADVANCE_AFTER busy defers, cascade advances"
        );
    }

    #[test]
    fn cross_pn_sync_defers_deposit_without_advancing_cascade() {
        use lxmf_core::router::{LxmRouter, RouterConfig};
        use tokio::sync::broadcast;

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let dest_hash = dest(0xcd);
        let pn_a = dest(0xaa);
        let pn_b = dest(0xbb);
        driver.register_identity_key(&hex::encode(dest_hash), Identity::new().get_public_key());
        driver.register_identity_key(&hex::encode(pn_a), Identity::new().get_public_key());
        driver.register_identity_key(&hex::encode(pn_b), Identity::new().get_public_key());

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(16);
        driver.set_propagation_node(&mut router, Some(pn_a));
        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: pn_a,
                is_local: false,
                is_discovered: false,
                hops: Some(1),
                medium: None,
                id: "pn-a".into(),
            },
            PnCascadeCandidate {
                hash: pn_b,
                is_local: false,
                is_discovered: false,
                hops: Some(2),
                medium: None,
                id: "pn-b".into(),
            },
        ]);
        driver.set_propagation_sync_target(Some(pn_b));

        let msg = lxmf_compose::test_support::fixed_message(
            dest_hash,
            "cross-pn",
            DeliveryMethod::Propagated,
        );
        let msg_hash = msg.message_id();
        for _ in 0..PN_DEPOSIT_DEFER_ADVANCE_AFTER {
            driver.deliver_propagated(&mut router, &event_tx, msg.clone(), pn_a);
        }
        assert_eq!(
            driver.pending_pn_targets.get(&msg_hash),
            Some(&pn_a),
            "cross-PN /get must defer the deposit without cascading off PN A"
        );
        assert!(driver.pending_pn_deposits.is_empty());
    }

    #[test]
    fn inflight_deposit_to_other_pn_marks_shared_slot_busy() {
        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let pn_a = dest(0xaa);
        let pn_b = dest(0xbb);
        let msg_hash = [0x11; 32];
        driver
            .pending_pn_deposits
            .insert(msg_hash, (pn_a, Some([0x22; 32])));
        assert!(driver.has_inflight_propagation_link_deposit());
        assert!(driver.has_inflight_propagation_link_deposit_except(&pn_b));
        assert!(!driver.has_inflight_delivery_to(&pn_b));
        assert!(
            driver.has_inflight_delivery_to(&pn_a)
                || driver.has_inflight_propagation_link_deposit(),
            "/get to PN B must see the shared slot as busy while PN A deposit is in flight"
        );
    }

    #[test]
    fn local_in_process_deposit_does_not_hold_shared_propagation_slot() {
        use lxmf_core::propagation_node::{PropagationNode, PropagationNodeConfig};

        let identity = Identity::new();
        let (tx, _rx) = mpsc::channel(8);
        let mut driver = LxmfOutboundDriver::new(tx, &identity, &"aabb".repeat(8));
        let local_pn = dest(0xcc);
        let msg_hash = [0x33; 32];
        driver.set_local_prop_node(Some(Arc::new(Mutex::new(PropagationNode::new(
            PropagationNodeConfig::default(),
            local_pn,
        )))));
        driver.pn_cascade_local.insert(msg_hash);
        driver
            .pending_pn_deposits
            .insert(msg_hash, (local_pn, Some([0x44; 32])));
        assert!(!driver.has_inflight_propagation_link_deposit());
        assert!(!driver.has_inflight_propagation_link_deposit_except(&dest(0xbb)));
    }

    /// T1: outbound DeliverPropagated → in-process local accept → stored_locally → drain.
    #[test]
    fn local_prop_outbound_deposit_round_trip_stored_locally_then_drain() {
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use rns_identity::destination::Destination;
        use tokio::sync::broadcast;

        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-outbound-rt-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");

        let sender = Identity::new();
        let recipient = Identity::new();
        let local_prop = [0xabu8; 16];
        let zero_stamp_policy = crate::stack::pn_hosting_policy::PnHostingPolicy {
            propagation_stamp_cost: 0,
            propagation_stamp_flex: 0,
            ..Default::default()
        };
        let (tx, _rx) = mpsc::channel(32);
        let bridge = crate::stack::propagation_bridge::PropagationBridge::new(
            tx.clone(),
            local_prop,
            dir.clone(),
            &recipient,
            &zero_stamp_policy,
        )
        .expect("bridge");

        let sender_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&sender.hash));
        let recipient_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&recipient.hash));
        let mut driver = LxmfOutboundDriver::new(tx, &sender, &hex::encode(sender_delivery));
        driver.register_identity_key(&hex::encode(recipient_delivery), recipient.get_public_key());
        driver.set_local_prop_node(Some(bridge.local_node()));
        driver.set_pn_cascade_candidates(vec![PnCascadeCandidate {
            hash: local_prop,
            is_local: true,
            is_discovered: false,
            hops: Some(0),
            medium: None,
            id: "local-prop".into(),
        }]);

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, mut event_rx) = broadcast::channel(16);

        let msg = lxmf_compose::test_support::draft(
            recipient_delivery,
            sender_delivery,
            "",
            "outbound local-prop round-trip",
            DeliveryMethod::Direct,
        );
        let msg = lxmf_compose::test_support::finalize(msg, &sender.get_signing_key().expect("sk"));
        let msg_hash = msg.message_id();

        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, msg)
                .is_ok()
        );
        assert!(driver.pn_cascade_local.contains(&msg_hash));

        // Drive one outbound tick so DeliverPropagated → in-process accept.
        driver.process_tick(&mut router, &event_tx);

        let mut saw_stored = false;
        while let Ok(frame) = event_rx.try_recv() {
            if frame.contains("\"status\":\"stored_locally\"") {
                saw_stored = true;
            }
        }
        assert!(
            saw_stored,
            "in-process local deposit must emit stored_locally"
        );
        assert_eq!(
            bridge.local_node().lock().expect("lock").message_count(),
            1,
            "local PN store must hold the deposited blob"
        );

        let (messages, listed) = bridge.take_local_inbox();
        assert_eq!(listed, 1);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].content_text(), "outbound local-prop round-trip");
        assert_eq!(messages[0].method, DeliveryMethod::Propagated);

        assert_eq!(
            bridge.acknowledge_local_inbox(&[messages[0].message_id()]),
            1
        );
        let (again, listed_again) = bridge.take_local_inbox();
        assert!(again.is_empty());
        assert_eq!(listed_again, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Busy local-node lock must requeue without consuming delivery_attempts.
    #[test]
    fn local_prop_in_process_busy_does_not_consume_delivery_attempt() {
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use rns_identity::destination::Destination;
        use tokio::sync::broadcast;

        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-outbound-busy-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");

        let sender = Identity::new();
        let recipient = Identity::new();
        let local_prop = [0xadu8; 16];
        let zero_stamp_policy = crate::stack::pn_hosting_policy::PnHostingPolicy {
            propagation_stamp_cost: 0,
            propagation_stamp_flex: 0,
            ..Default::default()
        };
        let (tx, _rx) = mpsc::channel(32);
        let bridge = crate::stack::propagation_bridge::PropagationBridge::new(
            tx.clone(),
            local_prop,
            dir.clone(),
            &recipient,
            &zero_stamp_policy,
        )
        .expect("bridge");

        let sender_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&sender.hash));
        let recipient_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&recipient.hash));
        let mut driver = LxmfOutboundDriver::new(tx, &sender, &hex::encode(sender_delivery));
        driver.register_identity_key(&hex::encode(recipient_delivery), recipient.get_public_key());
        driver.set_local_prop_node(Some(bridge.local_node()));
        driver.set_pn_cascade_candidates(vec![PnCascadeCandidate {
            hash: local_prop,
            is_local: true,
            is_discovered: false,
            hops: Some(0),
            medium: None,
            id: "local-prop".into(),
        }]);

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, mut event_rx) = broadcast::channel(16);

        let msg = lxmf_compose::test_support::draft(
            recipient_delivery,
            sender_delivery,
            "",
            "busy lock must not burn attempts",
            DeliveryMethod::Direct,
        );
        let msg = lxmf_compose::test_support::finalize(msg, &sender.get_signing_key().expect("sk"));
        let msg_hash = msg.message_id();
        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, msg)
                .is_ok()
        );

        let local_node = bridge.local_node();
        let held = local_node.lock().expect("hold local node");
        driver.process_tick(&mut router, &event_tx);
        assert_eq!(router.pending_outbound.len(), 1);
        assert_eq!(
            router.pending_outbound[0].delivery_attempts, 0,
            "WouldBlock Busy must not mark a delivery attempt"
        );
        router.pending_outbound[0].next_delivery_attempt = 0.0;
        driver.process_tick(&mut router, &event_tx);
        assert_eq!(router.pending_outbound.len(), 1);
        assert_eq!(router.pending_outbound[0].delivery_attempts, 0);
        assert_eq!(router.pending_outbound[0].message_id(), msg_hash);
        drop(held);

        router.pending_outbound[0].next_delivery_attempt = 0.0;
        driver.process_tick(&mut router, &event_tx);
        let mut saw_stored = false;
        while let Ok(frame) = event_rx.try_recv() {
            if frame.contains("\"status\":\"stored_locally\"") {
                saw_stored = true;
            }
        }
        assert!(
            saw_stored,
            "deposit must succeed after the local-node lock is released"
        );
        assert_eq!(bridge.local_node().lock().expect("lock").message_count(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// T5: deposit on local-prop appears in peer `/offer` inventory.
    #[test]
    fn local_prop_deposit_appears_in_peer_sync_offer_inventory() {
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use rns_identity::destination::Destination;
        use tokio::sync::broadcast;

        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-peer-offer-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");

        let sender = Identity::new();
        let recipient = Identity::new();
        let local_prop = [0xacu8; 16];
        let peer_pn = [0xbeu8; 16];
        let zero_stamp_policy = crate::stack::pn_hosting_policy::PnHostingPolicy {
            propagation_stamp_cost: 0,
            propagation_stamp_flex: 0,
            ..Default::default()
        };
        let (tx, _rx) = mpsc::channel(32);
        let bridge = crate::stack::propagation_bridge::PropagationBridge::new(
            tx.clone(),
            local_prop,
            dir.clone(),
            &recipient,
            &zero_stamp_policy,
        )
        .expect("bridge");

        let sender_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&sender.hash));
        let recipient_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&recipient.hash));
        let mut driver = LxmfOutboundDriver::new(tx, &sender, &hex::encode(sender_delivery));
        driver.register_identity_key(&hex::encode(recipient_delivery), recipient.get_public_key());
        driver.set_local_prop_node(Some(bridge.local_node()));
        driver.set_pn_cascade_candidates(vec![PnCascadeCandidate {
            hash: local_prop,
            is_local: true,
            is_discovered: false,
            hops: Some(0),
            medium: None,
            id: "local-prop".into(),
        }]);

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);
        let msg = lxmf_compose::test_support::draft(
            recipient_delivery,
            sender_delivery,
            "",
            "pn-to-pn inventory",
            DeliveryMethod::Direct,
        );
        let msg = lxmf_compose::test_support::finalize(msg, &sender.get_signing_key().expect("sk"));
        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, msg)
                .is_ok()
        );
        driver.process_tick(&mut router, &event_tx);

        let offer = {
            let node_arc = bridge.local_node();
            let mut node = node_arc.lock().expect("lock");
            assert_eq!(node.message_count(), 1);
            assert!(node.offer_generation() >= 1);
            node.prepare_sync_offer(peer_pn)
        };
        assert!(
            !offer.transient_ids.is_empty(),
            "host peer /offer must list deposited message for peered PN"
        );

        let live = include_str!("live.rs");
        assert!(
            live.contains("local host queued outbound peer inventory sync"),
            "production host peer loop must queue inventory sync"
        );
        assert!(
            live.contains("set_local_prop_node(Some"),
            "serving must wire in-process local PN into outbound"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pn_cascade_source_contract_includes_in_process_local_and_timeout_advance() {
        let src = include_str!("lxmf_outbound.rs");
        assert!(
            src.contains("try_local_prop_in_process_deposit"),
            "local-prop cascade must deposit in-process (official PN parity)"
        );
        assert!(
            src.contains("on_propagated_link_failure"),
            "Propagated link failures must advance cascade when capacity remains"
        );
        assert!(
            src.contains("advancing PN cascade (other candidates remain)"),
            "timeout advance path must be logged for Prefer PN storms"
        );
    }

    /// Outbound fabric: mail for someone else stays in peer `/offer` inventory;
    /// our delivery-hash drain must not consume it.
    #[test]
    fn local_prop_deposit_for_other_recipient_stays_in_offer_not_drained() {
        use lxmf_core::constants::DeliveryMethod;

        use lxmf_core::router::{LxmRouter, RouterConfig};
        use rns_identity::destination::Destination;
        use tokio::sync::broadcast;

        let dir = tempfile::Builder::new()
            .prefix("mesh-prop-offer-keep-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("tmpdir");

        let sender = Identity::new();
        let us = Identity::new();
        let other = Identity::new();
        let local_prop = [0xadu8; 16];
        let peer_pn = [0xbfu8; 16];
        let zero_stamp_policy = crate::stack::pn_hosting_policy::PnHostingPolicy {
            propagation_stamp_cost: 0,
            propagation_stamp_flex: 0,
            ..Default::default()
        };
        let (tx, _rx) = mpsc::channel(32);
        let bridge = crate::stack::propagation_bridge::PropagationBridge::new(
            tx.clone(),
            local_prop,
            dir.clone(),
            &us,
            &zero_stamp_policy,
        )
        .expect("bridge");

        let sender_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&sender.hash));
        let other_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&other.hash));
        let mut driver = LxmfOutboundDriver::new(tx, &sender, &hex::encode(sender_delivery));
        driver.register_identity_key(&hex::encode(other_delivery), other.get_public_key());
        driver.set_local_prop_node(Some(bridge.local_node()));
        driver.set_pn_cascade_candidates(vec![PnCascadeCandidate {
            hash: local_prop,
            is_local: true,
            is_discovered: false,
            hops: Some(0),
            medium: None,
            id: "local-prop".into(),
        }]);

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, _event_rx) = broadcast::channel(8);
        let msg = lxmf_compose::test_support::draft(
            other_delivery,
            sender_delivery,
            "",
            "reprop inventory",
            DeliveryMethod::Direct,
        );
        let msg = lxmf_compose::test_support::finalize(msg, &sender.get_signing_key().expect("sk"));
        assert!(
            driver
                .try_advance_pn_cascade(&mut router, &event_tx, msg)
                .is_ok()
        );
        driver.process_tick(&mut router, &event_tx);

        let offer = {
            let node_arc = bridge.local_node();
            let mut node = node_arc.lock().expect("lock");
            assert_eq!(node.message_count(), 1);
            node.prepare_sync_offer(peer_pn)
        };
        assert!(
            !offer.transient_ids.is_empty(),
            "peer /offer must still list mail for other recipients"
        );

        let (messages, listed) = bridge.take_local_inbox();
        assert!(messages.is_empty());
        assert_eq!(listed, 0);
        assert_eq!(
            bridge.local_node().lock().expect("lock").message_count(),
            1,
            "drain must not purge re-propagation inventory"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_router_pn_for_dispatch_arms_cascade_and_drops_stale_non_preferred() {
        use lxmf_core::router::{LxmRouter, RouterConfig};

        let (tx, _rx) = tokio::sync::mpsc::channel(4);
        let id = Identity::new();
        let mut driver = LxmfOutboundDriver::new(tx, &id, &"11".repeat(16));
        let mut router = LxmRouter::new(RouterConfig::default());

        let pn_a = [0xAA; 16];
        let pn_b = [0xBB; 16];

        // Empty cascade (e.g. mode Off): stays unarmed.
        driver.ensure_router_pn_for_dispatch(&mut router);
        assert_eq!(router.outbound_propagation_node, None);

        // Auto / Manual without Preferred: arms first cascade candidate immediately.
        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: pn_a,
                is_local: false,
                is_discovered: true,
                hops: Some(1),
                medium: None,
                id: "discovered-a".into(),
            },
            PnCascadeCandidate {
                hash: pn_b,
                is_local: false,
                is_discovered: true,
                hops: Some(2),
                medium: None,
                id: "discovered-b".into(),
            },
        ]);
        driver.ensure_router_pn_for_dispatch(&mut router);
        assert_eq!(router.outbound_propagation_node, Some(pn_a));

        // Blacklisting / removing pn_a advances router PN to pn_b.
        driver.set_pn_cascade_candidates(vec![PnCascadeCandidate {
            hash: pn_b,
            is_local: false,
            is_discovered: true,
            hops: Some(2),
            medium: None,
            id: "discovered-b".into(),
        }]);
        driver.ensure_router_pn_for_dispatch(&mut router);
        assert_eq!(router.outbound_propagation_node, Some(pn_b));

        // Clearing cascade (mode Off) disarms router PN.
        driver.set_pn_cascade_candidates(Vec::new());
        driver.ensure_router_pn_for_dispatch(&mut router);
        assert_eq!(router.outbound_propagation_node, None);
    }

    #[test]
    fn register_initial_propagated_target_marks_local_prop_for_in_process_deposit() {
        let (tx, _rx) = tokio::sync::mpsc::channel(4);
        let id = Identity::new();
        let mut driver = LxmfOutboundDriver::new(tx, &id, &"22".repeat(16));
        let local_pn = [0xCC; 16];
        let remote_pn = [0xDD; 16];
        let msg_local = [0x01; 32];
        let msg_remote = [0x02; 32];

        driver.set_pn_cascade_candidates(vec![
            PnCascadeCandidate {
                hash: remote_pn,
                is_local: false,
                is_discovered: true,
                hops: Some(1),
                medium: None,
                id: "discovered-remote".into(),
            },
            PnCascadeCandidate {
                hash: local_pn,
                is_local: true,
                is_discovered: false,
                hops: Some(0),
                medium: None,
                id: "local-prop".into(),
            },
        ]);

        assert_eq!(
            driver.register_initial_propagated_target(msg_remote, remote_pn),
            "propagated"
        );
        assert!(!driver.pn_cascade_local.contains(&msg_remote));
        assert_eq!(driver.pending_pn_targets.get(&msg_remote), Some(&remote_pn));

        assert_eq!(
            driver.register_initial_propagated_target(msg_local, local_pn),
            "stored_locally"
        );
        assert!(driver.pn_cascade_local.contains(&msg_local));
        assert_eq!(driver.pending_pn_targets.get(&msg_local), Some(&local_pn));

        driver.clear_propagated_target(msg_local);
        assert!(!driver.pn_cascade_local.contains(&msg_local));
        assert!(!driver.pending_pn_targets.contains_key(&msg_local));
    }

    #[test]
    fn too_large_for_propagation_on_local_pn_clears_propagated_resumable_row() {
        use std::sync::Arc;

        use lxmf_core::constants::DeliveryMethod;
        use lxmf_core::router::{LxmRouter, RouterConfig};
        use rns_identity::destination::Destination;

        use crate::stack::lxmf_compose;
        use crate::stack::lxmf_resumable_store::LxmfResumableStore;

        let dir = tempfile::Builder::new()
            .prefix("mesh-client-resumable-local-pn-")
            .tempdir()
            .expect("temp dir")
            .keep();
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("mkdir");
        let store = Arc::new(LxmfResumableStore::open(dir.join("lxmf_resumable.db")).expect("db"));

        let (tx, _rx) = tokio::sync::mpsc::channel(4);
        let sender = Identity::new();
        let peer = Identity::new();
        let sender_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&sender.hash));
        let peer_delivery =
            Destination::hash_from_name_and_identity("lxmf.delivery", Some(&peer.hash));
        let local_pn = [0xEE; 16];

        let mut driver = LxmfOutboundDriver::new(tx, &sender, &hex::encode(sender_delivery));
        driver.set_resumable_store(Arc::clone(&store));
        driver.set_pn_cascade_candidates(vec![PnCascadeCandidate {
            hash: local_pn,
            is_local: true,
            is_discovered: false,
            hops: Some(0),
            medium: None,
            id: "local-prop".into(),
        }]);

        let draft = lxmf_compose::test_support::draft(
            peer_delivery,
            sender_delivery,
            "",
            "oversize local pn",
            DeliveryMethod::Propagated,
        );
        let msg =
            lxmf_compose::test_support::finalize(draft, &sender.get_signing_key().expect("sk"));
        let msg_hash = msg.message_id();
        let msg_hash_hex = hex::encode(msg_hash);
        // sign_persist_finalize persists the row under the DeliveryMethod label ("propagated").
        store
            .upsert(&msg_hash_hex, "propagated", b"resumable-bytes")
            .expect("upsert");
        assert_eq!(
            driver.register_initial_propagated_target(msg_hash, local_pn),
            "stored_locally"
        );

        let mut router = LxmRouter::new(RouterConfig::default());
        let (event_tx, mut event_rx) = broadcast::channel(8);
        driver.emit_outbound_failed_too_large_for_propagation(
            &mut router,
            &event_tx,
            msg,
            256 * 1024,
            300 * 1024,
        );

        assert!(
            store.get(&msg_hash_hex).expect("get").is_none(),
            "terminal too-large failure must remove the propagated resumable row even for local-prop"
        );
        let frame = event_rx.try_recv().expect("status event");
        assert!(frame.contains("\"delivery_method\":\"stored_locally\""));
        assert!(frame.contains("\"error\":\"message_too_large_for_propagation\""));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
