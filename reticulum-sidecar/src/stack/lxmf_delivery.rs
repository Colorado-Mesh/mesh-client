//! LXMF delivery destination announce + inbound receive (Ratspeak/lxmd parity).
//!
//! Inbound paths:
//! - **Direct / resource** — decrypted link payloads via `set_link_packet_channel` /
//!   `set_resource_completed_channel`
//! - **Opportunistic** — destination-encrypted DATA packets via `set_inbound_raw_channel`
//!   (Sideband / Columba short messages; lxmd wires the same channel)

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::Bytes;
use lxmf_core::handlers::get_announce_app_data;
use lxmf_core::message::LxMessage;
use lxmf_core::router::LxmRouter;
use rns_identity::identity::Identity;
use rns_runtime::link_manager::{LinkManager, register_destination};
use rns_transport::messages::{OutboundRequest, TransportMessage};
use rns_wire::flags::PacketType;
use rns_wire::header::PacketHeader;
use tokio::sync::{Mutex as TokioMutex, RwLock, mpsc};

use super::config;
use super::live_tasks::LiveTasks;
use super::lxmf_reception::LxmfReception;
use super::persistence::PersistedState;
use super::stamped_announce;

pub const LXMF_APP: &str = "lxmf.delivery";

/// Pause after a successful pre-sync LXMF announce so hubs can flood the reverse path
/// before LinkRequest (matches the in-panel Announce → Retry Sync wait).
pub const PROPAGATION_SYNC_ANNOUNCE_SETTLE: Duration = Duration::from_secs(10);

const UNPACK_WARN_INTERVAL: Duration = Duration::from_secs(5);
static LAST_UNPACK_WARN_MS: AtomicU64 = AtomicU64::new(0);
static LAST_OPPORTUNISTIC_RECV_WARN_MS: AtomicU64 = AtomicU64::new(0);
static LAST_OPPORTUNISTIC_DECRYPT_WARN_MS: AtomicU64 = AtomicU64::new(0);

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn rate_limited_warn(last_ms: &AtomicU64, interval: Duration) -> bool {
    let now_ms = now_unix_ms();
    let prev = last_ms.load(Ordering::Relaxed);
    if now_ms.saturating_sub(prev) < interval.as_millis() as u64 {
        return false;
    }
    last_ms.store(now_ms, Ordering::Relaxed);
    true
}

fn rate_limited_unpack_warn(via: &str, error: &str, len: usize) {
    if !rate_limited_warn(&LAST_UNPACK_WARN_MS, UNPACK_WARN_INTERVAL) {
        tracing::debug!(via, error = %error, len, "inbound data not an LXMF message");
        return;
    }
    tracing::warn!(via, error = %error, len, "inbound data not an LXMF message");
}

fn rate_limited_opportunistic_recv_warn(len: usize) {
    if !rate_limited_warn(&LAST_OPPORTUNISTIC_RECV_WARN_MS, UNPACK_WARN_INTERVAL) {
        tracing::debug!(len, "LXMF inbound opportunistic packet");
        return;
    }
    tracing::warn!(len, "LXMF inbound opportunistic packet");
}

fn rate_limited_opportunistic_decrypt_warn(len: usize, error: &str) {
    if !rate_limited_warn(&LAST_OPPORTUNISTIC_DECRYPT_WARN_MS, UNPACK_WARN_INTERVAL) {
        tracing::debug!(len, error = %error, "opportunistic LXMF decrypt failed");
        return;
    }
    tracing::warn!(len, error = %error, "opportunistic LXMF decrypt failed");
}

fn mark_announce_sent(last_at: &Arc<Mutex<Option<Instant>>>) {
    if let Ok(mut slot) = last_at.lock() {
        *slot = Some(Instant::now());
    }
}

/// Build broadcast LXMF delivery announce bytes and queue them on the transport.
///
/// The packet goes through the destination stamper so Reticulum 1.6.2 peers can
/// validate the announce (`Transport.STAMPS_ENFORCED`); with stamping configured
/// off the wire format is unchanged. A display name that no longer fits with the
/// stamp extension is retried without it instead of dropping the announce.
pub async fn send_lxmf_delivery_announce(
    transport_tx: &mpsc::Sender<TransportMessage>,
    identity: &Identity,
    lxmf_dest_hash: [u8; 16],
    display_name: Option<&str>,
) -> Result<(), String> {
    let app_data = get_announce_app_data(display_name, None);
    let raw = match stamped_announce::build_stamped_announce(
        identity,
        LXMF_APP,
        lxmf_dest_hash,
        Some(&app_data),
    )
    .await
    {
        Ok(raw) => raw,
        Err(e) if e.is_too_large() && display_name.is_some() => {
            tracing::warn!(
                error = %e,
                "LXMF delivery announce too large with display name; retrying without it"
            );
            let app_data = get_announce_app_data(None, None);
            stamped_announce::build_stamped_announce(
                identity,
                LXMF_APP,
                lxmf_dest_hash,
                Some(&app_data),
            )
            .await
            .map_err(|e| format!("Failed to send LXMF announce: {e}"))?
        }
        Err(e) => return Err(format!("Failed to send LXMF announce: {e}")),
    };
    transport_tx
        .send(TransportMessage::Outbound(OutboundRequest {
            raw: Bytes::from(raw),
            destination_hash: lxmf_dest_hash,
        }))
        .await
        .map_err(|e| format!("Failed to send LXMF announce: {e}"))
}

fn resolve_announce_display_name(state: &PersistedState) -> Option<String> {
    state
        .identity
        .display_name
        .as_ref()
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty() && n != "Self")
}

/// Startup announce (after a short interface settle) + periodic announces from `announce_interval_sec`.
pub fn spawn_lxmf_announce_loop(
    tasks: &LiveTasks,
    transport_tx: mpsc::Sender<TransportMessage>,
    identity: Identity,
    lxmf_dest_hash: [u8; 16],
    config_dir: std::path::PathBuf,
    inner: Arc<RwLock<PersistedState>>,
    last_announce_at: Arc<Mutex<Option<Instant>>>,
) {
    tasks.spawn(async move {
        // Brief settle so interfaces can come online (lxmd waits up to 30s; we announce after 2s).
        tokio::time::sleep(Duration::from_secs(2)).await;
        {
            let display_name = {
                let state = inner.read().await;
                resolve_announce_display_name(&state)
            };
            match send_lxmf_delivery_announce(
                &transport_tx,
                &identity,
                lxmf_dest_hash,
                display_name.as_deref(),
            )
            .await
            {
                Ok(()) => {
                    mark_announce_sent(&last_announce_at);
                    tracing::info!("LXMF delivery startup announce sent");
                }
                Err(e) => tracing::warn!("LXMF delivery startup announce failed: {e}"),
            }
        }

        loop {
            let interval_sec = read_announce_interval_sec(&config_dir);
            if interval_sec == 0 {
                // Startup-only: sleep indefinitely; manual POST /api/v1/announces still works.
                tokio::time::sleep(Duration::from_secs(86_400)).await;
                continue;
            }
            tokio::time::sleep(Duration::from_secs(u64::from(interval_sec))).await;
            let display_name = {
                let state = inner.read().await;
                resolve_announce_display_name(&state)
            };
            match send_lxmf_delivery_announce(
                &transport_tx,
                &identity,
                lxmf_dest_hash,
                display_name.as_deref(),
            )
            .await
            {
                Ok(()) => {
                    mark_announce_sent(&last_announce_at);
                    tracing::debug!(interval_sec, "LXMF delivery periodic announce sent");
                }
                Err(e) => tracing::warn!("LXMF delivery periodic announce failed: {e}"),
            }
        }
    });
}

fn read_announce_interval_sec(config_dir: &Path) -> u32 {
    config::get_stack_settings(config_dir)
        .map(|s| s.announce_interval_sec)
        .unwrap_or(config::DEFAULT_ANNOUNCE_INTERVAL_SEC)
}

/// Register `lxmf.delivery` + LinkManager and feed inbound LXMF into the router callback.
///
/// Wires Direct/resource channels **and** `set_inbound_raw_channel` (lxmd parity) so
/// opportunistic packets from Python clients (Sideband, Columba) are not dropped after
/// LinkManager decrypts/proves them.
pub fn spawn_lxmf_inbound_receiver(
    tasks: &LiveTasks,
    transport_tx: mpsc::Sender<TransportMessage>,
    identity: &Identity,
    lxmf_dest_hash: [u8; 16],
    router: Arc<TokioMutex<LxmRouter>>,
    reception: Arc<LxmfReception>,
) {
    let delivery_rx = register_destination(&transport_tx, lxmf_dest_hash, LXMF_APP);
    // Unbounded: rsReticulum LinkManager::set_link_packet_channel requires UnboundedSender.
    // Bound only if upstream grows a bounded setter; do not buffer-copy into a second queue.
    let (link_packet_tx, mut link_packet_rx) = mpsc::unbounded_channel::<(Vec<u8>, [u8; 16])>();
    let (resource_tx, mut resource_rx) = mpsc::channel::<(Vec<u8>, [u8; 16])>(256);
    // Bounded: LinkManager `try_send`s here. When full, tokio mpsc drops the *new* packet
    // (not oldest) — "dropping newest opportunistic packet" (LinkManager saturation log overlay).
    let (inbound_raw_tx, mut inbound_raw_rx) =
        mpsc::channel::<Vec<u8>>(INBOUND_RAW_CHANNEL_CAPACITY);

    let identity_for_raw = identity.clone();
    let mut link_mgr = LinkManager::with_destination(
        transport_tx,
        delivery_rx,
        identity,
        LXMF_APP,
        identity.get_signing_key(),
    );
    // RNS 1.4: fails only when the manager is in ProveApp mode (not configured here).
    if let Err(e) = link_mgr.set_link_packet_channel(link_packet_tx) {
        tracing::warn!(error = %e, "LXMF delivery: legacy link packet channel unavailable");
    }
    link_mgr.set_resource_completed_channel(resource_tx);
    link_mgr.set_inbound_raw_channel(inbound_raw_tx);

    tasks.spawn(async move {
        link_mgr.run().await;
    });

    tasks.spawn(async move {
        loop {
            tokio::select! {
                Some((plaintext, link_id)) = link_packet_rx.recv() => {
                    tracing::debug!(
                        link_id = %hex::encode(link_id),
                        len = plaintext.len(),
                        "LXMF inbound link packet"
                    );
                    handle_link_delivered_data(&router, lxmf_dest_hash, &plaintext).await;
                }
                Some((data, link_id)) = resource_rx.recv() => {
                    tracing::debug!(
                        link_id = %hex::encode(link_id),
                        len = data.len(),
                        "LXMF inbound resource completed"
                    );
                    handle_link_delivered_data(&router, lxmf_dest_hash, &data).await;
                }
                Some(raw) = inbound_raw_rx.recv() => {
                    rate_limited_opportunistic_recv_warn(raw.len());
                    handle_opportunistic_raw_packet(&router, &identity_for_raw, lxmf_dest_hash, &raw, &reception)
                        .await;
                }
                else => break,
            }
        }
    });
}

/// Wire outbound Direct-link backchannel DATA into the shared link unpack path.
///
/// Returns the sender to install on the outbound driver's `set_inbound_packet_sender`
/// (`LinkDeliveryManager::set_inbound_packet_sender`). Peer replies on our outbound-initiated
/// reusable Direct links are Ack'd (LinkProof) even when this sender is unset — without
/// wiring, Chat never sees those payloads.
///
/// LinkDeliveryManager requires [`mpsc::UnboundedSender`]; we bridge into a bounded worker
/// queue and drop newest on saturation (same policy as opportunistic inbound raw).
pub fn spawn_lxmf_outbound_backchannel(
    tasks: &LiveTasks,
    lxmf_dest_hash: [u8; 16],
    router: Arc<TokioMutex<LxmRouter>>,
) -> mpsc::UnboundedSender<(Vec<u8>, [u8; 16])> {
    let (outer_tx, mut outer_rx) = mpsc::unbounded_channel::<(Vec<u8>, [u8; 16])>();
    let (inner_tx, mut inner_rx) =
        mpsc::channel::<(Vec<u8>, [u8; 16])>(OUTBOUND_BACKCHANNEL_CAPACITY);
    tasks.spawn(async move {
        while let Some(pkt) = outer_rx.recv().await {
            if let Err(e) = inner_tx.try_send(pkt) {
                match e {
                    mpsc::error::TrySendError::Full(_) => {
                        tracing::warn!(
                            capacity = OUTBOUND_BACKCHANNEL_CAPACITY,
                            "LXMF outbound backchannel saturated — dropping newest packet"
                        );
                    }
                    mpsc::error::TrySendError::Closed(_) => break,
                }
            }
        }
    });
    tasks.spawn(async move {
        while let Some((plaintext, link_id)) = inner_rx.recv().await {
            tracing::debug!(
                link_id = %hex::encode(link_id),
                len = plaintext.len(),
                "LXMF outbound-link backchannel packet"
            );
            handle_link_delivered_data(&router, lxmf_dest_hash, &plaintext).await;
        }
    });
    outer_tx
}

/// Bounded worker capacity behind the UnboundedSender API required by LinkDeliveryManager.
pub(crate) const OUTBOUND_BACKCHANNEL_CAPACITY: usize = 256;

/// Capacity for opportunistic inbound raw frames (`LinkManager` `try_send`s into this queue).
pub(crate) const INBOUND_RAW_CHANNEL_CAPACITY: usize = 256;

/// Prepend `lxmf_dest_hash` when the sender omitted it (Python opportunistic strips dest hash).
///
/// Do **not** use this for opportunistic raw decrypt output — self-messages start with
/// `source_hash == lxmf_dest_hash` after the dest is stripped, which would skip a needed prepend.
/// Prefer [`prepend_lxmf_dest_hash`] on that path.
pub(crate) fn prepend_lxmf_dest_hash_if_needed(lxmf_dest_hash: [u8; 16], data: &[u8]) -> Vec<u8> {
    if data.len() >= 16 && data[..16] == lxmf_dest_hash {
        data.to_vec()
    } else {
        prepend_lxmf_dest_hash(lxmf_dest_hash, data)
    }
}

/// Always prepend `lxmf_dest_hash` (opportunistic Python strips it before encrypt).
pub(crate) fn prepend_lxmf_dest_hash(lxmf_dest_hash: [u8; 16], data: &[u8]) -> Vec<u8> {
    let mut full = lxmf_dest_hash.to_vec();
    full.extend_from_slice(data);
    full
}

/// Enqueue an opportunistic raw frame the same way `LinkManager` does (`try_send`).
///
/// When the queue is full, the **new** packet is dropped (tokio bounded mpsc) and a warning is
/// logged. This is not drop-oldest. Production saturation logs live in the LinkManager overlay;
/// this helper exists so unit tests can assert the same drop-newest policy.
#[cfg(test)]
pub(crate) fn try_enqueue_inbound_raw(
    tx: &mpsc::Sender<Vec<u8>>,
    raw: Vec<u8>,
) -> Result<(), mpsc::error::TrySendError<Vec<u8>>> {
    match tx.try_send(raw) {
        Ok(()) => Ok(()),
        Err(e @ mpsc::error::TrySendError::Full(_)) => {
            tracing::warn!(
                capacity = INBOUND_RAW_CHANNEL_CAPACITY,
                "LXMF inbound raw channel full; dropping newest opportunistic packet"
            );
            Err(e)
        }
        Err(e) => Err(e),
    }
}

/// Decrypt an opportunistic DATA packet payload (after RNS header) with the local identity.
///
/// LinkManager already decrypts once to emit an RNS proof; we decrypt again from the raw
/// frame (same as lxmd `decrypt_inbound`) because the raw channel forwards ciphertext.
///
/// Returns `Err` with a short reason when header/type/payload/decrypt fails so callers can
/// emit developer-bundle-visible warns (default `RUST_LOG=warn`).
pub(crate) fn decrypt_opportunistic_payload(
    identity: &Identity,
    raw: &[u8],
) -> Result<Vec<u8>, &'static str> {
    let (header, data_offset) = PacketHeader::unpack(raw).map_err(|_| "bad_header")?;
    if header.flags.packet_type != PacketType::Data {
        return Err("not_data");
    }
    let payload = raw.get(data_offset..).ok_or("truncated_payload")?;
    if payload.is_empty() {
        return Err("empty_payload");
    }
    identity
        .decrypt(payload, None, false)
        .map_err(|_| "decrypt")
}

async fn deliver_unpacked_lxmf(router: &Arc<TokioMutex<LxmRouter>>, msg: &LxMessage, via: &str) {
    tracing::debug!(
        from = %hex::encode(msg.source_hash()),
        len = msg.content_bytes().len(),
        via,
        "inbound LXMF message"
    );
    let router = router.lock().await;
    if let Some(ref cb) = router.delivery_callback {
        cb(msg);
    }
}

/// Unpack a decrypted link payload and invoke the router delivery callback.
///
/// Shared by peer-initiated `lxmf.delivery` links and outbound Direct backchannels
/// (`LinkDeliveryManager::set_inbound_packet_sender` / [`spawn_lxmf_outbound_backchannel`]).
pub(crate) async fn handle_link_delivered_data(
    router: &Arc<TokioMutex<LxmRouter>>,
    lxmf_dest_hash: [u8; 16],
    data: &[u8],
) {
    if data.is_empty() {
        return;
    }
    let unpack_data = prepend_lxmf_dest_hash_if_needed(lxmf_dest_hash, data);
    let msg = match LxMessage::unpack(&unpack_data) {
        Ok(msg) => msg,
        Err(e) => {
            rate_limited_unpack_warn("link", &e.to_string(), unpack_data.len());
            return;
        }
    };
    deliver_unpacked_lxmf(router, &msg, "link").await;
}

async fn handle_opportunistic_raw_packet(
    router: &Arc<TokioMutex<LxmRouter>>,
    identity: &Identity,
    lxmf_dest_hash: [u8; 16],
    raw: &[u8],
    reception: &LxmfReception,
) {
    let plaintext = match decrypt_opportunistic_payload(identity, raw) {
        Ok(p) => p,
        Err(error) => {
            rate_limited_opportunistic_decrypt_warn(raw.len(), error);
            return;
        }
    };
    let unpack_data = prepend_lxmf_dest_hash(lxmf_dest_hash, &plaintext);
    let msg = match LxMessage::unpack(&unpack_data) {
        Ok(msg) => msg,
        Err(e) => {
            rate_limited_unpack_warn("opportunistic", &e.to_string(), unpack_data.len());
            return;
        }
    };
    let router = router.lock().await;
    if let Some(ref cb) = router.delivery_callback {
        reception.with_message(Some(msg.message_id()), raw, || cb(&msg));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stack::lxmf_compose;
    use lxmf_core::constants::DeliveryMethod;
    use lxmf_core::router::RouterConfig;
    use rns_identity::announce::AnnounceData;
    use rns_identity::destination::Destination;
    use rns_identity::identity::Identity;
    use rns_wire::context::PacketContext;
    use rns_wire::flags::{DestinationType, HeaderType, PacketFlags, PacketType, TransportType};

    /// Unstamped announce bytes for wire-shape tests. Production appends the
    /// Reticulum 1.6 stamp extension via [`super::stamped_announce`].
    fn build_lxmf_delivery_announce_packet(
        identity: &Identity,
        lxmf_dest_hash: [u8; 16],
        display_name: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        let app_data = get_announce_app_data(display_name, None);
        let announce = AnnounceData::create(identity, LXMF_APP, Some(app_data.as_slice()), None)
            .map_err(|e| format!("Failed to create LXMF announce: {e}"))?;
        let flags = PacketFlags {
            header_type: HeaderType::Header1,
            context_flag: false,
            transport_type: TransportType::Broadcast,
            destination_type: DestinationType::Single,
            packet_type: PacketType::Announce,
        };
        let header = PacketHeader {
            flags,
            hops: 0,
            transport_id: None,
            destination_hash: lxmf_dest_hash,
            context: PacketContext::None,
        };
        let mut raw = header.pack();
        raw.extend_from_slice(&announce.pack());
        Ok(raw)
    }

    fn opportunistic_data_header(destination_hash: [u8; 16]) -> PacketHeader {
        PacketHeader {
            flags: PacketFlags {
                header_type: HeaderType::Header1,
                context_flag: false,
                transport_type: TransportType::Broadcast,
                destination_type: DestinationType::Single,
                packet_type: PacketType::Data,
            },
            hops: 0,
            transport_id: None,
            destination_hash,
            context: PacketContext::None,
        }
    }

    /// Python-style opportunistic frame: encrypt stripped LXM body to recipient.
    fn build_opportunistic_raw(
        recipient: &Identity,
        lxmf_hash: [u8; 16],
        packed_with_dest: &[u8],
    ) -> Vec<u8> {
        assert!(packed_with_dest.len() > 16 && packed_with_dest[..16] == lxmf_hash);
        let stripped = &packed_with_dest[16..];
        let ciphertext = recipient.encrypt(stripped, None).unwrap();
        let mut raw = opportunistic_data_header(lxmf_hash).pack();
        raw.extend_from_slice(&ciphertext);
        raw
    }

    async fn router_with_content_callback(
        seen: Arc<Mutex<Option<String>>>,
    ) -> Arc<TokioMutex<LxmRouter>> {
        let router = Arc::new(TokioMutex::new(LxmRouter::new(RouterConfig::default())));
        let seen_cb = seen.clone();
        router.lock().await.register_delivery_callback(move |msg| {
            *seen_cb.lock().expect("callback mutex") = Some(msg.content_text().into_owned());
        });
        router
    }

    #[test]
    fn build_announce_packet_is_non_empty_announce() {
        let identity = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&identity.hash));
        let raw =
            build_lxmf_delivery_announce_packet(&identity, lxmf_hash, Some("Test Peer")).unwrap();
        assert!(raw.len() > 16);
    }

    #[test]
    fn build_announce_allows_nil_display_name() {
        let identity = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&identity.hash));
        let raw = build_lxmf_delivery_announce_packet(&identity, lxmf_hash, None).unwrap();
        assert!(raw.len() > 16);
    }

    #[test]
    fn propagation_sync_announce_settle_is_ten_seconds() {
        assert_eq!(PROPAGATION_SYNC_ANNOUNCE_SETTLE, Duration::from_secs(10));
    }

    #[test]
    fn prepend_lxmf_dest_hash_skips_when_already_present() {
        let dest = [0x11; 16];
        let mut body = dest.to_vec();
        body.extend_from_slice(b"lxm-body");
        let out = prepend_lxmf_dest_hash_if_needed(dest, &body);
        assert_eq!(out, body);
    }

    #[test]
    fn prepend_lxmf_dest_hash_adds_when_python_stripped() {
        let dest = [0x22; 16];
        let body = b"stripped-lxm-body";
        let out = prepend_lxmf_dest_hash_if_needed(dest, body);
        assert_eq!(&out[..16], &dest);
        assert_eq!(&out[16..], body);
    }

    #[test]
    fn opportunistic_raw_decrypts_and_unpacks_python_stripped_payload() {
        let recipient = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            sender_lxmf,
            "",
            "hello from sideband",
            DeliveryMethod::Opportunistic,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            sender
                .get_signing_key()
                .as_ref()
                .expect("sender signing key"),
        );
        let packed = msg.pack().unwrap();
        // Python opportunistic delivery encrypts the LXM body *without* leading dest hash.
        assert!(packed.len() > 16 && packed[..16] == lxmf_hash);
        let stripped = &packed[16..];

        let raw = build_opportunistic_raw(&recipient, lxmf_hash, &packed);

        let plaintext = decrypt_opportunistic_payload(&recipient, &raw).expect("decrypt");
        assert_eq!(plaintext, stripped);

        let unpack_data = prepend_lxmf_dest_hash(lxmf_hash, &plaintext);
        let recovered = LxMessage::unpack(&unpack_data).expect("unpack");
        assert_eq!(recovered.content_text(), "hello from sideband");
        assert_eq!(recovered.source_hash(), sender_lxmf);
        assert_eq!(recovered.destination_hash(), lxmf_hash);
    }

    #[test]
    fn opportunistic_decrypt_rejects_non_data_and_empty_payload() {
        let recipient = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let mut header = opportunistic_data_header(lxmf_hash);
        header.flags.packet_type = PacketType::Announce;
        let raw = header.pack();
        assert_eq!(
            decrypt_opportunistic_payload(&recipient, &raw).unwrap_err(),
            "not_data"
        );

        let data_header = opportunistic_data_header(lxmf_hash);
        let empty_raw = data_header.pack();
        assert_eq!(
            decrypt_opportunistic_payload(&recipient, &empty_raw).unwrap_err(),
            "empty_payload"
        );
    }

    #[tokio::test]
    async fn opportunistic_handler_delivers_to_callback() {
        let recipient = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            sender_lxmf,
            "",
            "hello from sideband",
            DeliveryMethod::Opportunistic,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            sender
                .get_signing_key()
                .as_ref()
                .expect("sender signing key"),
        );
        let raw = build_opportunistic_raw(&recipient, lxmf_hash, &msg.pack().unwrap());

        let reception = Arc::new(LxmfReception::default());
        let interface: super::super::types::InterfaceRow = serde_json::from_value(
            serde_json::json!({"id":"radio", "name":"radio", "type":"rnode", "enabled":true, "status":"up"}),
        ).unwrap();
        let packet = rns_transport::messages::PacketTapEvent::from_wire(
            rns_transport::messages::PacketTapDirection::Rx,
            1,
            "radio".into(),
            &raw,
            Some(-98.0),
            Some(0.0),
            None,
        );
        reception.observe(&packet, lxmf_hash, &[interface]);
        let seen = Arc::new(Mutex::new(None));
        let seen_cb = seen.clone();
        let reception_cb = reception.clone();
        let router = Arc::new(TokioMutex::new(LxmRouter::new(RouterConfig::default())));
        router.lock().await.register_delivery_callback(move |msg| {
            *seen_cb.lock().unwrap() = Some((
                msg.content_text().into_owned(),
                serde_json::to_value(reception_cb.take(Some(msg.message_id()))).unwrap(),
            ));
        });
        handle_opportunistic_raw_packet(&router, &recipient, lxmf_hash, &raw, &reception).await;
        let seen = seen.lock().unwrap();
        let (text, stats) = seen.as_ref().unwrap();
        assert_eq!(text, "hello from sideband");
        assert_eq!(stats["rx_radio_transport"], "rf");
        assert_eq!(stats["rx_snr"], 0.0);
        assert_eq!(stats["rx_rssi"], -98.0);
        assert_eq!(stats["rx_hops"], 0);
    }

    #[tokio::test]
    async fn opportunistic_handler_delivers_self_send_to_callback() {
        let identity = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&identity.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            lxmf_hash,
            "",
            "loopback self-send",
            DeliveryMethod::Opportunistic,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            identity
                .get_signing_key()
                .as_ref()
                .expect("identity signing key"),
        );
        let raw = build_opportunistic_raw(&identity, lxmf_hash, &msg.pack().unwrap());

        let seen = Arc::new(Mutex::new(None::<String>));
        let router = router_with_content_callback(seen.clone()).await;
        handle_opportunistic_raw_packet(
            &router,
            &identity,
            lxmf_hash,
            &raw,
            &LxmfReception::default(),
        )
        .await;
        assert_eq!(
            seen.lock().expect("seen").as_deref(),
            Some("loopback self-send")
        );
    }

    #[tokio::test]
    async fn link_handler_delivers_stripped_and_prefixed_bodies() {
        let recipient = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            sender_lxmf,
            "",
            "link delivered",
            DeliveryMethod::Direct,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            sender
                .get_signing_key()
                .as_ref()
                .expect("sender signing key"),
        );
        let packed = msg.pack().unwrap();
        let stripped = &packed[16..];

        let seen = Arc::new(Mutex::new(None::<String>));
        let router = router_with_content_callback(seen.clone()).await;

        handle_link_delivered_data(&router, lxmf_hash, stripped).await;
        assert_eq!(
            seen.lock().expect("seen").as_deref(),
            Some("link delivered"),
            "stripped link body must prepend dest and deliver"
        );

        *seen.lock().expect("seen") = None;
        handle_link_delivered_data(&router, lxmf_hash, &packed).await;
        assert_eq!(
            seen.lock().expect("seen").as_deref(),
            Some("link delivered"),
            "already-prefixed link body must deliver without double-prepend"
        );
    }

    #[tokio::test]
    async fn link_handler_empty_payload_skips_delivery_callback() {
        let seen = Arc::new(Mutex::new(Some("stale".to_string())));
        let router = router_with_content_callback(seen.clone()).await;
        handle_link_delivered_data(&router, [0x11; 16], &[]).await;
        assert_eq!(
            seen.lock().expect("seen").as_deref(),
            Some("stale"),
            "empty backchannel/link payload must not invoke delivery callback"
        );
    }

    #[tokio::test]
    async fn link_handler_garbage_payload_skips_delivery_callback() {
        let seen = Arc::new(Mutex::new(None::<String>));
        let router = router_with_content_callback(seen.clone()).await;
        handle_link_delivered_data(&router, [0x22; 16], b"not-an-lxm-frame").await;
        assert!(
            seen.lock().expect("seen").is_none(),
            "non-LXM link/backchannel bytes must not invoke delivery callback"
        );
    }

    #[tokio::test]
    async fn outbound_backchannel_consumer_delivers_consecutive_stripped_bodies() {
        // Production wiring: spawn_lxmf_outbound_backchannel → handle_link_delivered_data.
        // LinkDeliveryManager forwards decrypted stripped LXM bodies on this channel.
        let recipient = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));

        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let router = Arc::new(TokioMutex::new(LxmRouter::new(RouterConfig::default())));
        let seen_cb = seen.clone();
        router.lock().await.register_delivery_callback(move |msg| {
            seen_cb
                .lock()
                .expect("callback mutex")
                .push(msg.content_text().into_owned());
        });

        let tasks = LiveTasks::default();
        let backchannel_tx = spawn_lxmf_outbound_backchannel(&tasks, lxmf_hash, router);
        let link_id = [0xBC; 16];

        for content in ["backchannel reply 1", "backchannel reply 2"] {
            let msg = lxmf_compose::test_support::draft(
                lxmf_hash,
                sender_lxmf,
                "",
                content,
                DeliveryMethod::Direct,
            );
            let msg = lxmf_compose::test_support::finalize(
                msg,
                sender
                    .get_signing_key()
                    .as_ref()
                    .expect("sender signing key"),
            );
            let packed = msg.pack().unwrap();
            let stripped = packed[16..].to_vec();
            backchannel_tx
                .send((stripped, link_id))
                .expect("backchannel send");
        }

        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let got = seen.lock().expect("seen").clone();
            if got.len() >= 2 {
                assert_eq!(
                    got,
                    vec![
                        "backchannel reply 1".to_string(),
                        "backchannel reply 2".to_string()
                    ]
                );
                break;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for backchannel deliveries; got={got:?}"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test]
    async fn outbound_backchannel_is_shared_unpack_path_for_peer_replies() {
        // Named regression: first Retichat reply after Direct send must use the same
        // unpack path as peer-initiated lxmf.delivery link DATA.
        let recipient = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            sender_lxmf,
            "",
            "first reply after direct",
            DeliveryMethod::Direct,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            sender
                .get_signing_key()
                .as_ref()
                .expect("sender signing key"),
        );
        let stripped = msg.pack().unwrap()[16..].to_vec();

        let seen = Arc::new(Mutex::new(None::<String>));
        let router = router_with_content_callback(seen.clone()).await;
        handle_link_delivered_data(&router, lxmf_hash, &stripped).await;
        assert_eq!(
            seen.lock().expect("seen").as_deref(),
            Some("first reply after direct"),
            "stripped Direct reply body (outbound-link backchannel shape) must deliver"
        );
    }

    #[test]
    fn opportunistic_self_send_requires_always_prepend() {
        // After Python strips dest, self-send plaintext starts with source_hash == lxmf_dest_hash.
        // Conditional prepend would skip and corrupt unpack; always-prepend recovers.
        let identity = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&identity.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            lxmf_hash,
            "",
            "loopback self-send",
            DeliveryMethod::Opportunistic,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            identity
                .get_signing_key()
                .as_ref()
                .expect("identity signing key"),
        );
        let packed = msg.pack().unwrap();
        assert!(packed.len() > 16 && packed[..16] == lxmf_hash);
        let stripped = &packed[16..];
        assert_eq!(
            &stripped[..16],
            &lxmf_hash,
            "self-send stripped body must start with source == dest hash"
        );

        let wrongly_skipped = prepend_lxmf_dest_hash_if_needed(lxmf_hash, stripped);
        assert_eq!(
            wrongly_skipped, stripped,
            "conditional helper skips when source_hash == dest (self-send)"
        );
        assert!(
            LxMessage::unpack(&wrongly_skipped).is_err(),
            "skipped prepend must not unpack as a valid self-send LXM"
        );

        let unpack_data = prepend_lxmf_dest_hash(lxmf_hash, stripped);
        let recovered = LxMessage::unpack(&unpack_data).expect("always-prepend unpack");
        assert_eq!(recovered.content_text(), "loopback self-send");
        assert_eq!(recovered.source_hash(), lxmf_hash);
        assert_eq!(recovered.destination_hash(), lxmf_hash);
    }

    #[tokio::test]
    async fn inbound_raw_try_send_drops_newest_when_full() {
        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(2);
        assert!(try_enqueue_inbound_raw(&tx, vec![1]).is_ok());
        assert!(try_enqueue_inbound_raw(&tx, vec![2]).is_ok());
        match try_enqueue_inbound_raw(&tx, vec![3]) {
            Err(mpsc::error::TrySendError::Full(dropped)) => assert_eq!(dropped, vec![3]),
            other => panic!("expected Full(newest), got {other:?}"),
        }
        assert_eq!(rx.recv().await.expect("first"), vec![1]);
        assert_eq!(rx.recv().await.expect("second"), vec![2]);
        assert!(rx.try_recv().is_err(), "newest must not be queued");
    }

    #[test]
    fn inbound_receiver_source_wires_opportunistic_raw_channel() {
        // Guard against regressing to link-only inbound (drops Sideband/Columba opportunistic).
        let src = include_str!("lxmf_delivery.rs");
        assert!(
            src.contains("set_inbound_raw_channel"),
            "spawn_lxmf_inbound_receiver must wire set_inbound_raw_channel (lxmd parity)"
        );
        assert!(
            src.contains("handle_opportunistic_raw_packet"),
            "opportunistic raw packets must be delivered to the LXMF router"
        );
        assert!(
            src.contains("prepend_lxmf_dest_hash(lxmf_dest_hash, &plaintext)"),
            "opportunistic path must always prepend dest hash (self-send safe)"
        );
        assert!(
            src.contains("dropping newest opportunistic packet"),
            "full inbound_raw queue must log saturation (drop-newest policy)"
        );
        assert!(
            src.contains("fn spawn_lxmf_outbound_backchannel"),
            "outbound Direct backchannel helper must remain for live.rs wiring"
        );
        assert!(
            src.contains("LXMF outbound-link backchannel packet"),
            "backchannel consumer must log a distinct marker for developer bundles"
        );
    }

    #[test]
    fn live_source_wires_outbound_direct_backchannel() {
        // Without set_inbound_packet_sender, peers Ack on the outbound Direct link but
        // plaintext never reaches delivery_callback / Chat (first-reply-drop).
        let live = include_str!("live.rs");
        let outbound = include_str!("lxmf_outbound.rs");
        assert!(
            outbound.contains("pub fn set_inbound_packet_sender"),
            "LxmfOutboundDriver must expose set_inbound_packet_sender"
        );
        assert!(
            outbound.contains("self.link_delivery.set_inbound_packet_sender(tx)"),
            "outbound driver must forward to LinkDeliveryManager"
        );
        assert!(
            live.contains("spawn_lxmf_outbound_backchannel"),
            "live stack start must spawn the outbound-link backchannel consumer"
        );
        assert!(
            live.contains("set_inbound_packet_sender(spawn_lxmf_outbound_backchannel"),
            "live must install the backchannel sender on the outbound driver at construction"
        );
        let delivery = include_str!("lxmf_delivery.rs");
        assert!(
            delivery.contains("handle_link_delivered_data(&router, lxmf_dest_hash, &plaintext)"),
            "backchannel consumer must call shared handle_link_delivered_data"
        );
    }

    #[test]
    fn paper_uri_round_trip_with_identity_crypto() {
        use lxmf_core::message::MessageError;

        let recipient = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            sender_lxmf,
            "",
            "paper hello",
            DeliveryMethod::Paper,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            sender
                .get_signing_key()
                .as_ref()
                .expect("sender signing key"),
        );

        let uri = msg
            .to_paper_uri(|plaintext| {
                recipient
                    .encrypt(plaintext, None)
                    .map_err(|_| MessageError::PackFailed("encrypt".into()))
            })
            .expect("to_paper_uri");

        assert!(uri.starts_with("lxm://"));

        let recovered = LxMessage::from_paper_uri(&uri, |ciphertext| {
            recipient
                .decrypt(ciphertext, None, false)
                .map_err(|_| MessageError::PackFailed("decrypt".into()))
        })
        .expect("from_paper_uri");
        assert_eq!(recovered.content_text(), "paper hello");
        assert_eq!(recovered.method, DeliveryMethod::Paper);
        assert_eq!(recovered.destination_hash(), lxmf_hash);
    }

    #[test]
    fn paper_uri_wrong_identity_decrypt_fails() {
        use lxmf_core::message::MessageError;

        let recipient = Identity::new();
        let wrong = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));

        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            sender_lxmf,
            "",
            "secret",
            DeliveryMethod::Paper,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            sender
                .get_signing_key()
                .as_ref()
                .expect("sender signing key"),
        );
        let uri = msg
            .to_paper_uri(|plaintext| {
                recipient
                    .encrypt(plaintext, None)
                    .map_err(|_| MessageError::PackFailed("encrypt".into()))
            })
            .expect("to_paper_uri");

        let err = LxMessage::from_paper_uri(&uri, |ciphertext| {
            wrong
                .decrypt(ciphertext, None, false)
                .map_err(|_| MessageError::PackFailed("decrypt".into()))
        });
        assert!(err.is_err(), "wrong identity must not decrypt paper");
    }

    #[test]
    fn paper_uri_oversized_rejected() {
        use lxmf_core::constants::PAPER_MDU;
        use lxmf_core::message::MessageError;

        let recipient = Identity::new();
        let sender = Identity::new();
        let lxmf_hash = Destination::hash_from_name_and_identity(LXMF_APP, Some(&recipient.hash));
        let sender_lxmf = Destination::hash_from_name_and_identity(LXMF_APP, Some(&sender.hash));
        // Large enough that dest‖ciphertext exceeds PAPER_MDU after identity encryption.
        let big = "x".repeat(PAPER_MDU);
        let msg = lxmf_compose::test_support::draft(
            lxmf_hash,
            sender_lxmf,
            "",
            &big,
            DeliveryMethod::Paper,
        );
        let msg = lxmf_compose::test_support::finalize(
            msg,
            sender
                .get_signing_key()
                .as_ref()
                .expect("sender signing key"),
        );
        let err = msg.to_paper_uri(|plaintext| {
            recipient
                .encrypt(plaintext, None)
                .map_err(|_| MessageError::PackFailed("encrypt".into()))
        });
        match err {
            Err(MessageError::PackFailed(s)) => {
                assert!(
                    s.contains("exceeds maximum size"),
                    "unexpected pack error: {s}"
                );
            }
            other => panic!("expected oversized PackFailed, got {other:?}"),
        }
    }
}
