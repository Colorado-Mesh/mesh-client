//! HTTP handlers for local RRC hub hosting (`/api/v1/rrc/hub/*`).

use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;

use crate::api::validate::{reject_oversize, reject_oversize_list};
use crate::stack::{RrcHubConfig, RrcHubModerationRequest, RrcHubRoomConfig, StackHandle};

const MAX_HUB_NAME_CHARS: usize = 256;
const MAX_GREETING_CHARS: usize = 65_536;
const MAX_HASH_LIST_ENTRIES: usize = 256;
const MAX_HASH_CHARS: usize = 64;
const MAX_ROOM_NAME_CHARS: usize = 256;
const MAX_TOPIC_CHARS: usize = 1024;
const MAX_KEY_CHARS: usize = 256;

#[derive(Debug, Deserialize)]
pub struct RrcHubEnabledBody {
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct RrcHubRoomBody {
    pub name: String,
    #[serde(default)]
    pub create_only: bool,
    #[serde(flatten)]
    pub room: RrcHubRoomConfig,
}

#[derive(Debug, Deserialize)]
pub struct RrcHubRoomQuery {
    pub name: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct RrcHubPeopleQuery {
    #[serde(default)]
    pub q: String,
}

fn error_response(error: impl Into<String>) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": false, "error": error.into() }))
}

fn validate_config_body(config: &RrcHubConfig) -> Option<String> {
    if let Some(err) = reject_oversize("hub_name", &config.hub_name, MAX_HUB_NAME_CHARS) {
        return Some(err);
    }
    if let Some(greeting) = config.greeting.as_deref()
        && let Some(err) = reject_oversize("greeting", greeting, MAX_GREETING_CHARS)
    {
        return Some(err);
    }
    if let Some(err) = reject_oversize_list(
        "trusted_identities",
        &config.trusted_identities,
        MAX_HASH_LIST_ENTRIES,
        MAX_HASH_CHARS,
    ) {
        return Some(err);
    }
    reject_oversize_list(
        "banned_identities",
        &config.banned_identities,
        MAX_HASH_LIST_ENTRIES,
        MAX_HASH_CHARS,
    )
}

fn validate_room_body(body: &RrcHubRoomBody) -> Option<String> {
    if let Some(err) = reject_oversize("name", &body.name, MAX_ROOM_NAME_CHARS) {
        return Some(err);
    }
    if let Some(topic) = body.room.topic.as_deref()
        && let Some(err) = reject_oversize("topic", topic, MAX_TOPIC_CHARS)
    {
        return Some(err);
    }
    if let Some(key) = body.room.key.as_deref()
        && let Some(err) = reject_oversize("key", key, MAX_KEY_CHARS)
    {
        return Some(err);
    }
    if let Some(founder) = body.room.founder.as_deref()
        && let Some(err) = reject_oversize("founder", founder, MAX_HASH_CHARS)
    {
        return Some(err);
    }
    for (label, values) in [
        ("operators", &body.room.operators),
        ("voiced", &body.room.voiced),
        ("bans", &body.room.bans),
    ] {
        if let Some(err) =
            reject_oversize_list(label, values, MAX_HASH_LIST_ENTRIES, MAX_HASH_CHARS)
        {
            return Some(err);
        }
    }
    if body.room.invited.len() > MAX_HASH_LIST_ENTRIES {
        return Some("invited exceeds maximum of 256 entries".into());
    }
    None
}

pub async fn rrc_hub_status(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    let hub = stack.rrc_hub_status().await;
    Json(serde_json::json!({ "ok": true, "hub": hub }))
}

pub async fn rrc_hub_update_config(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<RrcHubConfig>,
) -> Json<serde_json::Value> {
    if let Some(err) = validate_config_body(&body) {
        return error_response(err);
    }
    match stack.rrc_hub_update_config(body).await {
        Ok(hub) => Json(serde_json::json!({ "ok": true, "hub": hub })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_set_enabled(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<RrcHubEnabledBody>,
) -> Json<serde_json::Value> {
    match stack.rrc_hub_set_enabled(body.enabled).await {
        Ok(hub) => Json(serde_json::json!({ "ok": true, "hub": hub })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_announce(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.rrc_hub_announce_now().await {
        Ok(hub) => Json(serde_json::json!({ "ok": true, "hub": hub })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_regenerate_identity(
    State(stack): State<Arc<StackHandle>>,
) -> Json<serde_json::Value> {
    match stack.rrc_hub_regenerate_identity().await {
        Ok(hub) => Json(serde_json::json!({ "ok": true, "hub": hub })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_list_rooms(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.rrc_hub_rooms().await {
        Ok(rooms) => Json(serde_json::json!({ "ok": true, "rooms": rooms })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_upsert_room(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<RrcHubRoomBody>,
) -> Json<serde_json::Value> {
    if let Some(err) = validate_room_body(&body) {
        return error_response(err);
    }
    match stack
        .rrc_hub_upsert_room(&body.name, body.room, body.create_only)
        .await
    {
        Ok(rooms) => Json(serde_json::json!({ "ok": true, "rooms": rooms })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_delete_room(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<RrcHubRoomQuery>,
) -> Json<serde_json::Value> {
    if let Some(err) = reject_oversize("name", &query.name, MAX_ROOM_NAME_CHARS) {
        return error_response(err);
    }
    match stack.rrc_hub_delete_room(&query.name).await {
        Ok(rooms) => Json(serde_json::json!({ "ok": true, "rooms": rooms })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_people(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<RrcHubPeopleQuery>,
) -> Json<serde_json::Value> {
    if let Some(err) = reject_oversize("q", &query.q, 256) {
        return error_response(err);
    }
    match stack.rrc_hub_people(&query.q).await {
        Ok(people) => Json(serde_json::json!({ "ok": true, "people": people })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_bans(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.rrc_hub_bans() {
        Ok(bans) => Json(serde_json::json!({ "ok": true, "bans": bans })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_audit(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.rrc_hub_audit_list() {
        Ok(entries) => Json(serde_json::json!({ "ok": true, "entries": entries })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_audit_clear(State(stack): State<Arc<StackHandle>>) -> Json<serde_json::Value> {
    match stack.rrc_hub_audit_clear().await {
        Ok(()) => Json(serde_json::json!({ "ok": true, "entries": [] })),
        Err(error) => error_response(error),
    }
}

pub async fn rrc_hub_moderate(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<RrcHubModerationRequest>,
) -> Json<serde_json::Value> {
    if body.action.len() > 64 {
        return error_response("invalid moderation action");
    }
    if let Some(reason) = body.reason.as_deref()
        && let Some(err) = reject_oversize("reason", reason, 512)
    {
        return error_response(err);
    }
    match stack.rrc_hub_moderate(body).await {
        Ok((bans, audit_error, live_error)) => Json(serde_json::json!({
            "ok": true,
            "bans": bans,
            "audit_error": audit_error,
            "live_error": live_error,
        })),
        Err(error) => error_response(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_body_parses_create_only_with_flattened_room_fields() {
        let body: RrcHubRoomBody = serde_json::from_str(
            r#"{"name":"lobby","create_only":true,"topic":"General","moderated":true}"#,
        )
        .unwrap();
        assert!(body.create_only);
        assert_eq!(body.name, "lobby");
        assert_eq!(body.room.topic.as_deref(), Some("General"));
        assert!(body.room.moderated);
    }
}
