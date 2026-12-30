use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, State};

use crate::stack::StackHandle;

pub async fn stack_start(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    // First-run identity setup needs the HTTP shell before a live identity exists.
    #[cfg(feature = "rns-stack")]
    if !stack.identity_status().await.configured {
        return Json(serde_json::json!({
            "ok": true,
            "rns_ready": false,
            "identity_required": true,
        }));
    }
    match stack.attach_live().await {
        Ok(()) => Json(serde_json::json!({ "ok": true, "rns_ready": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

#[derive(Debug, Default, serde::Deserialize)]
pub struct StackRestartQuery {
    #[serde(default)]
    pub suppress_announces: bool,
}

pub async fn stack_restart(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<StackRestartQuery>,
) -> Json<serde_json::Value> {
    match stack
        .request_stack_restart_with_options(query.suppress_announces)
        .await
    {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

/// Detach BLE RNode GATT before the Electron host SIGTERM/SIGKILL's the process.
pub async fn stack_prepare_stop(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.prepare_stop().await {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn stack_flush_state(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.flush_discovery_state().await {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn factory_reset(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.factory_reset().await {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn diagnostics(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    Json(stack.diagnostics_snapshot().await)
}

pub async fn list_identities(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    Json(stack.list_identities().await)
}

pub async fn create_identity(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<serde_json::Value>,
) -> Json<serde_json::Value> {
    let display_name = body
        .get("display_name")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    match stack.create_identity_slot(display_name).await {
        Ok(v) => Json(v),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn switch_identity(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<serde_json::Value>,
) -> Json<serde_json::Value> {
    let Some(id) = body.get("identity_id").and_then(|v| v.as_str()) else {
        return Json(serde_json::json!({ "ok": false, "error": "identity_id required" }));
    };
    match stack.switch_identity(id).await {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn delete_identity(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<serde_json::Value>,
) -> Json<serde_json::Value> {
    let Some(id) = body.get("identity_id").and_then(|v| v.as_str()) else {
        return Json(serde_json::json!({ "ok": false, "error": "identity_id required" }));
    };
    match stack.delete_identity_slot(id).await {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn topology(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    Json(stack.topology_snapshot().await)
}

pub async fn clear_announces(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.clear_announces().await {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

pub async fn announce_now(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.announce_now().await {
        Ok(()) => Json(serde_json::json!({ "ok": true })),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": e })),
    }
}

#[derive(serde::Deserialize)]
pub struct PacketListQuery {
    #[serde(default = "default_packet_limit")]
    pub limit: usize,
}

fn default_packet_limit() -> usize {
    500
}

pub async fn list_packets(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<PacketListQuery>,
) -> Json<serde_json::Value> {
    let limit = query.limit.clamp(1, 2500);
    Json(serde_json::json!({ "packets": stack.list_packets(limit) }))
}

pub async fn clear_packets(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    stack.clear_packets();
    Json(serde_json::json!({ "ok": true }))
}

#[cfg(all(test, feature = "rns-stack"))]
mod tests {
    use super::*;

    async fn test_stack() -> (tempfile::TempDir, Arc<StackHandle>) {
        let dir = tempfile::tempdir().expect("temporary stack");
        let (events, _) = tokio::sync::broadcast::channel(32);
        let stack = Arc::new(
            Box::pin(StackHandle::bootstrap(
                dir.path().join("config"),
                dir.path().join("storage"),
                events,
            ))
            .await,
        );
        (dir, stack)
    }

    #[tokio::test]
    async fn stack_start_allows_identity_setup_without_claiming_live_rns() {
        let (_dir, stack) = test_stack().await;
        let Json(body) = stack_start(State(Arc::clone(&stack))).await;
        assert_eq!(body["ok"], true);
        assert_eq!(body["identity_required"], true);
        assert_eq!(body["rns_ready"], false);
        assert!(!stack.rns_ready().await);
    }

    #[tokio::test]
    async fn stack_start_reports_a_broken_existing_identity() {
        let (dir, stack) = test_stack().await;
        stack
            .identity_generate(None, false)
            .await
            .expect("identity");
        std::fs::write(dir.path().join("config/identity"), b"invalid key").expect("break identity");
        let Json(body) = stack_start(State(Arc::clone(&stack))).await;
        assert_eq!(body["ok"], false);
        assert!(
            body["error"]
                .as_str()
                .is_some_and(|e| e.contains("identity"))
        );
        assert!(!stack.rns_ready().await);
    }
}
