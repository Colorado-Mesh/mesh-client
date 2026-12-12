use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;

use crate::stack::{
    LxmfPaperCreateRequest, LxmfPaperIngestRequest, LxmfReactionRequest, LxmfSendRequest,
    StackHandle, validate_lxmf_reaction_request,
};

pub async fn lxmf_send(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<LxmfSendRequest>,
) -> Json<serde_json::Value> {
    match stack.lxmf_send(body).await {
        // StackHandle already stamps `{ ok: true, message }` on success and returns
        // `{ ok: false, error }` payloads unchanged — do not re-wrap failures as success.
        Ok(payload) if payload.get("ok").is_some() => Json(payload),
        Ok(payload) => Json(serde_json::json!({ "ok": true, "message": payload })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

/// Cancel a pending outbound LXMF message (e.g. a stalled attachment send).
pub async fn lxmf_cancel_message(
    State(stack): State<Arc<StackHandle>>,
    Path(hash): Path<String>,
) -> Json<serde_json::Value> {
    match stack.lxmf_cancel_outbound(&hash).await {
        Ok(payload) => Json(payload),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

/// Outbound transfer progress for a pending message (0.0..=1.0).
pub async fn lxmf_message_progress(
    State(stack): State<Arc<StackHandle>>,
    Path(hash): Path<String>,
) -> Json<serde_json::Value> {
    match stack.lxmf_outbound_progress(&hash).await {
        Ok(payload) => Json(payload),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

/// Normalize paper create transport errors to stable API codes for the renderer.
pub(crate) fn map_paper_create_error(e: String) -> String {
    if e == "identity_unknown"
        || e == "paper_too_large"
        || e == "identity_not_configured"
        || e == "invalid_hash"
        || e == "internal_error"
    {
        e
    } else if e.contains("exactly 32 hex") || e.contains("invalid hex") {
        "invalid_hash".to_string()
    } else if e.contains("exceeds maximum size") {
        "paper_too_large".to_string()
    } else if e.contains("identity") || e.contains("not configured") {
        "identity_not_configured".to_string()
    } else {
        "internal_error".to_string()
    }
}

/// Normalize paper ingest transport errors to stable API codes for the renderer.
pub(crate) fn map_paper_ingest_error(e: String) -> String {
    if e == "invalid_uri"
        || e == "decrypt_failed"
        || e == "identity_not_configured"
        || e == "paper_too_large"
        || e == "identity_unknown"
        || e == "internal_error"
    {
        e
    } else if e.contains("invalid_uri") || e.contains("TooShort") {
        "invalid_uri".to_string()
    } else if e.contains("decrypt") {
        "decrypt_failed".to_string()
    } else {
        "internal_error".to_string()
    }
}

pub async fn lxmf_paper_create(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<LxmfPaperCreateRequest>,
) -> Json<serde_json::Value> {
    match stack.lxmf_paper_create(body).await {
        Ok(payload) => Json(payload),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": map_paper_create_error(e) })),
    }
}

pub async fn lxmf_paper_ingest(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<LxmfPaperIngestRequest>,
) -> Json<serde_json::Value> {
    match stack.lxmf_paper_ingest(body.uri).await {
        Ok(payload) => Json(payload),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": map_paper_ingest_error(e) })),
    }
}

pub async fn lxmf_reaction(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<LxmfReactionRequest>,
) -> Json<serde_json::Value> {
    if let Err(e) = validate_lxmf_reaction_request(&body) {
        return Json(serde_json::json!({ "ok": false, "error": e }));
    }
    match stack.lxmf_reaction(body).await {
        Ok(payload) => Json(serde_json::json!({ "ok": true, "message": payload })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

#[derive(Debug, Deserialize)]
pub struct LxmfInboundAckRequest {
    /// Hex `message_hash`es of inbound LXMF the app has handled (stored, or dropped on purpose).
    #[serde(default)]
    pub message_hashes: Vec<String>,
}

/// The app confirms inbound LXMF it has handled, so `local-prop` mail held for it can leave the
/// local store. Answers `{ ok: true, accepted }` at once; the store work runs in the background.
pub async fn lxmf_inbound_ack(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<LxmfInboundAckRequest>,
) -> Json<serde_json::Value> {
    match stack.acknowledge_inbound_lxmf(&body.message_hashes) {
        Ok(accepted) => Json(serde_json::json!({ "ok": true, "accepted": accepted })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn list_contacts(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    let contacts = stack.list_contacts().await;
    Json(serde_json::json!({ "contacts": contacts }))
}

pub async fn clear_contacts(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.clear_contacts().await {
        Ok(cleared) => Json(serde_json::json!({ "ok": true, "cleared": cleared })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

#[derive(Debug, Deserialize)]
pub struct ListPeersQuery {
    /// When `1` or `true`, force a live GetPathTable (manual Refresh).
    #[serde(default)]
    pub refresh: Option<String>,
}

/// Parse `?refresh=` for live path-table bypass (`1` / `true` / `yes`, case- and whitespace-tolerant).
pub fn peers_query_forces_refresh(refresh: Option<&str>) -> bool {
    matches!(
        refresh
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true" | "yes")
    )
}

pub async fn list_peers(
    State(stack): State<Arc<StackHandle>>,
    Query(q): Query<ListPeersQuery>,
) -> Json<serde_json::Value> {
    let force = peers_query_forces_refresh(q.refresh.as_deref());
    let peers = stack.list_peers_with_refresh(force).await;
    Json(serde_json::json!({ "peers": peers }))
}

#[cfg(test)]
mod peers_query_tests {
    use super::{map_paper_ingest_error, peers_query_forces_refresh};

    #[test]
    fn peers_query_forces_refresh_accepts_truthy_variants() {
        assert!(peers_query_forces_refresh(Some("1")));
        assert!(peers_query_forces_refresh(Some(" true ")));
        assert!(peers_query_forces_refresh(Some("YES")));
        assert!(!peers_query_forces_refresh(None));
        assert!(!peers_query_forces_refresh(Some("0")));
        assert!(!peers_query_forces_refresh(Some("no")));
        assert!(!peers_query_forces_refresh(Some("maybe")));
    }

    #[test]
    fn map_paper_ingest_error_preserves_and_normalizes_codes() {
        assert_eq!(map_paper_ingest_error("invalid_uri".into()), "invalid_uri");
        assert_eq!(
            map_paper_ingest_error("decrypt_failed".into()),
            "decrypt_failed"
        );
        assert_eq!(
            map_paper_ingest_error("identity_unknown".into()),
            "identity_unknown"
        );
        assert_eq!(
            map_paper_ingest_error("paper create: invalid_uri detail".into()),
            "invalid_uri"
        );
        assert_eq!(
            map_paper_ingest_error("paper ingest: decrypt boom".into()),
            "decrypt_failed"
        );
        assert_eq!(
            map_paper_ingest_error("paper ingest: weird Debug".into()),
            "internal_error"
        );
    }

    #[test]
    fn map_paper_create_error_normalizes_codes() {
        use super::map_paper_create_error;
        assert_eq!(
            map_paper_create_error("hash must be exactly 32 hex characters".into()),
            "invalid_hash"
        );
        assert_eq!(
            map_paper_create_error("paper create: PackFailed".into()),
            "internal_error"
        );
        assert_eq!(
            map_paper_create_error("paper_too_large".into()),
            "paper_too_large"
        );
    }
}

#[derive(Debug, serde::Deserialize)]
pub struct PingBody {
    pub destination_hash: String,
}

pub async fn ping(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<PingBody>,
) -> Json<serde_json::Value> {
    match stack.ping_destination(&body.destination_hash).await {
        Ok(res) => Json(res),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn peer_path(
    State(stack): State<Arc<StackHandle>>,
    Path(hash): Path<String>,
    body: Option<Json<PeerPathBody>>,
) -> Json<serde_json::Value> {
    let force = body.as_ref().and_then(|Json(b)| b.force).unwrap_or(false);
    let result = if force {
        stack.request_peer_path_with_opts(&hash, true).await
    } else {
        stack.request_peer_path(&hash).await
    };
    match result {
        Ok(()) => Json(serde_json::json!({ "ok": true, "force": force })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct PeerPathBody {
    #[serde(default)]
    pub force: Option<bool>,
}

/// Maintenance action: drop every cached route from the RNS path table.
pub async fn clear_path_table(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.drop_path_table().await {
        Ok(cleared) => Json(serde_json::json!({ "ok": true, "cleared": cleared })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn peer_probe(
    State(stack): State<Arc<StackHandle>>,
    Path(hash): Path<String>,
) -> Json<serde_json::Value> {
    match stack.probe_peer(&hash).await {
        Ok(res) => Json(res),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn lxmf_delete_message(
    State(stack): State<Arc<StackHandle>>,
    Path(hash): Path<String>,
) -> Json<serde_json::Value> {
    match stack.lxmf_delete_message(&hash).await {
        Ok(removed) => Json(serde_json::json!({ "ok": true, "removed": removed })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

#[derive(Debug, Deserialize)]
pub struct RecentLxmfQuery {
    /// Exclusive lower-bound cursor on payload `timestamp` (ms). Omit with `since_seq` to return
    /// the full ring. Rows are chronological (oldest→newest). With `since_seq`, keep rows after
    /// the complete `(since_ts, since_seq)` cursor so same-ms twins remain recoverable.
    #[serde(default)]
    pub since_ts: Option<i64>,
    /// Opaque monotonic `ring_seq` stamped by the inbound ring. Pair with `since_ts`; ignored when
    /// `since_ts` is omitted. Without `since_seq`, filtering is timestamp-only exclusive.
    #[serde(default)]
    pub since_seq: Option<u64>,
    /// Max rows (default 200, capped at 500).
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Recent inbound LXMF payloads buffered for WS lag / reconnect catch-up.
pub async fn list_recent_lxmf(
    State(stack): State<Arc<StackHandle>>,
    Query(q): Query<RecentLxmfQuery>,
) -> Json<serde_json::Value> {
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    let messages = stack.list_recent_inbound_lxmf(q.since_ts, q.since_seq, limit);
    let ring_len = stack.inbound_lxmf_ring_len();
    Json(serde_json::json!({ "messages": messages, "ring_len": ring_len }))
}
