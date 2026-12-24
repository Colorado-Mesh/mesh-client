//! HTTP + WebSocket API (Ratspeak-aligned contract; see docs/reticulum-sidecar-ipc.md).

mod auth;
mod config;
mod games;
mod gatt;
mod identity;
mod interfaces;
mod lxmf;
mod nomad;
pub(crate) mod path_capability;
mod path_medium;
mod propagation;
mod remote;
mod rmap;
mod rncp;
#[cfg(feature = "rns-stack")]
mod rngit;
mod rnsh;
mod rrc;
mod rrc_hub;
mod status;
mod system;
pub(crate) mod validate;
mod voice;
mod voice_memo;
mod ws;

use std::sync::Arc;

use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, post, put};
use axum::{Router, middleware};
use http::HeaderValue;
use http::header;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

use crate::stack::StackHandle;

pub fn router(
    stack: Arc<StackHandle>,
    auth_token: String,
    capability_issuer_token: String,
    capability_session_id: String,
) -> Result<Router, String> {
    let auth = auth::ApiAuth::try_new(auth_token)?;
    let path_capabilities = path_capability::PathCapabilityStore::try_new(
        capability_issuer_token,
        capability_session_id,
    )?;
    let router = Router::new()
        .route("/api/v1/status", get(status::status))
        .route("/api/v1/app/info", get(status::app_info))
        .route("/api/v1/identity/status", get(identity::identity_status))
        .route(
            "/api/v1/identity/register-known",
            post(identity::identity_register_known),
        )
        .route(
            "/api/v1/identity/generate",
            post(identity::identity_generate),
        )
        .route("/api/v1/identity/import", post(identity::identity_import))
        .route(
            "/api/v1/identity/import-backup",
            post(identity::identity_import_backup),
        )
        .route(
            "/api/v1/identity/import-private",
            post(identity::identity_import_private),
        )
        .route("/api/v1/identity/export", post(identity::identity_export))
        .route(
            "/api/v1/identity/export-raw",
            post(identity::identity_export_raw),
        )
        .route(
            "/api/v1/identity/display-name",
            post(identity::identity_set_display_name),
        )
        .route("/api/v1/interfaces", get(interfaces::list_interfaces))
        .route("/api/v1/interfaces", post(interfaces::add_interface))
        .route(
            "/api/v1/interfaces/{id}",
            put(config::update_interface).delete(config::delete_interface),
        )
        .route(
            "/api/v1/interfaces/{id}/enable",
            post(interfaces::enable_interface),
        )
        .route(
            "/api/v1/interfaces/primary-local-rnode",
            post(interfaces::set_primary_local_rnode),
        )
        .route(
            "/api/v1/interfaces/{id}/disable",
            post(interfaces::disable_interface),
        )
        .route(
            "/api/v1/config",
            get(config::get_config).put(config::put_config),
        )
        .route("/api/v1/config/import", post(config::import_config))
        .route("/api/v1/config/export", get(config::export_config))
        .route("/api/v1/config/audit", get(config::config_audit))
        .route("/api/v1/config/repair", post(config::config_repair))
        .route(
            "/api/v1/stack/settings",
            get(config::get_stack_settings).put(config::put_stack_settings),
        )
        .route(
            "/api/v1/stack/shared-instance",
            get(config::get_shared_instance_client_settings),
        )
        .route("/api/v1/rnode/presets", get(interfaces::rnode_presets))
        .route("/api/v1/serial/ports", get(interfaces::serial_ports))
        .route(
            "/api/v1/ble/availability",
            get(interfaces::ble_availability),
        )
        .route("/api/v1/ble/scan", get(interfaces::ble_scan))
        .route(
            "/api/v1/ble/handle-ltk-desync",
            post(interfaces::ble_handle_ltk_desync),
        )
        // App-wide GATT (Meshtastic / MeshCore) — same process as Reticulum BLE.
        .route("/api/v1/gatt/availability", get(gatt::gatt_availability))
        .route("/api/v1/gatt/scan", get(gatt::gatt_scan))
        .route("/api/v1/gatt/scan/stop", post(gatt::gatt_scan_stop))
        .route(
            "/api/v1/gatt/release-central",
            post(gatt::gatt_release_central),
        )
        .route(
            "/api/v1/gatt/clear-bond-recovery",
            post(gatt::gatt_clear_bond_recovery),
        )
        .route("/api/v1/gatt/pair-state", get(gatt::gatt_pair_state))
        .route("/api/v1/gatt/pair", post(gatt::gatt_pair))
        .route("/api/v1/gatt/pair/pin", post(gatt::gatt_pair_pin))
        .route("/api/v1/gatt/unpair", post(gatt::gatt_unpair))
        .route("/api/v1/gatt/sessions", post(gatt::gatt_create_session))
        .route(
            "/api/v1/gatt/sessions/{session_id}",
            delete(gatt::gatt_delete_session),
        )
        .route(
            "/api/v1/gatt/sessions/{session_id}/write",
            post(gatt::gatt_write),
        )
        .route(
            "/api/v1/gatt/sessions/{session_id}/rssi",
            get(gatt::gatt_rssi),
        )
        .route(
            "/api/v1/gatt/sessions/{session_id}/connected",
            get(gatt::gatt_is_connected),
        )
        .route(
            "/api/v1/gatt/sessions/{session_id}/events",
            get(gatt::gatt_session_ws),
        )
        .route(
            "/api/v1/gatt/registry/register",
            post(gatt::gatt_register_external),
        )
        .route(
            "/api/v1/gatt/registry/unregister",
            post(gatt::gatt_unregister_external),
        )
        .route("/api/v1/lxmf/send", post(lxmf::lxmf_send))
        .route("/api/v1/lxmf/paper/create", post(lxmf::lxmf_paper_create))
        .route("/api/v1/lxmf/paper/ingest", post(lxmf::lxmf_paper_ingest))
        .route("/api/v1/lxmf/reaction", post(lxmf::lxmf_reaction))
        .route("/api/v1/lxmf/recent", get(lxmf::list_recent_lxmf))
        .route("/api/v1/lxmf/inbound-ack", post(lxmf::lxmf_inbound_ack))
        .route(
            "/api/v1/lxmf/messages/{hash}",
            axum::routing::delete(lxmf::lxmf_delete_message),
        )
        .route(
            "/api/v1/lxmf/messages/{hash}/cancel",
            post(lxmf::lxmf_cancel_message),
        )
        .route(
            "/api/v1/lxmf/messages/{hash}/progress",
            get(lxmf::lxmf_message_progress),
        )
        .route(
            "/api/v1/contacts",
            get(lxmf::list_contacts).delete(lxmf::clear_contacts),
        )
        .route("/api/v1/peers", get(lxmf::list_peers))
        .route("/api/v1/peers/{hash}/path", post(lxmf::peer_path))
        .route("/api/v1/peers/{hash}/probe", post(lxmf::peer_probe))
        .route(
            "/api/v1/peers/{hash}/paths",
            get(path_medium::get_peer_paths),
        )
        .route(
            "/api/v1/peers/{hash}/medium-pin",
            put(path_medium::put_peer_medium_pin),
        )
        .route(
            "/api/v1/maintenance/path-table",
            post(lxmf::clear_path_table),
        )
        .route(
            "/api/v1/settings/path-medium-preference",
            get(path_medium::get_path_medium_preference)
                .put(path_medium::put_path_medium_preference),
        )
        .route("/api/v1/ping", post(lxmf::ping))
        .route("/api/v1/topology", get(system::topology))
        .route("/api/v1/rmap/discovered", get(rmap::list_rmap_discovered))
        .route(
            "/api/v1/packets",
            get(system::list_packets).delete(system::clear_packets),
        )
        .route(
            "/api/v1/announces",
            delete(system::clear_announces).post(system::announce_now),
        )
        .route("/api/v1/propagation", get(propagation::list_propagation))
        .route(
            "/api/v1/propagation/discovered",
            get(propagation::list_discovered_propagation),
        )
        .route(
            "/api/v1/propagation/add",
            post(propagation::add_propagation_node),
        )
        .route(
            "/api/v1/propagation/{id}",
            put(propagation::rename_propagation_node).delete(propagation::remove_propagation_node),
        )
        .route(
            "/api/v1/propagation/{id}/preferred",
            post(propagation::set_preferred_propagation),
        )
        .route(
            "/api/v1/propagation/sync",
            post(propagation::start_propagation_sync),
        )
        .route(
            "/api/v1/propagation/sync/cancel",
            post(propagation::cancel_propagation_sync),
        )
        .route(
            "/api/v1/propagation/auto-sync-interval",
            post(propagation::set_propagation_auto_sync_interval),
        )
        .route(
            "/api/v1/propagation/mode",
            post(propagation::set_propagation_mode),
        )
        .route(
            "/api/v1/propagation/auto-blacklist",
            post(propagation::add_propagation_auto_blacklist),
        )
        .route(
            "/api/v1/propagation/auto-blacklist/{destination_hash}",
            delete(propagation::remove_propagation_auto_blacklist),
        )
        .route(
            "/api/v1/propagation/hosting-policy",
            post(propagation::set_pn_hosting_policy),
        )
        .route(
            "/api/v1/propagation/{id}/enable",
            post(propagation::enable_propagation),
        )
        .route(
            "/api/v1/propagation/{id}/disable",
            post(propagation::disable_propagation),
        )
        .route("/api/v1/nomadnetwork/nodes", get(nomad::list_nomad_nodes))
        .route(
            "/api/v1/nomadnetwork/nodes/favorite",
            post(nomad::favorite_nomad_node),
        )
        .route(
            "/api/v1/nomadnetwork/nodes/identify",
            post(nomad::identify_nomad_node),
        )
        .route(
            "/api/v1/nomadnetwork/nodes/identify/clear",
            post(nomad::clear_nomad_identify),
        )
        .route(
            "/api/v1/nomadnetwork/page/{hash}",
            get(nomad::get_nomad_page),
        )
        .route(
            "/api/v1/nomadnetwork/file/{hash}",
            get(nomad::get_nomad_file),
        )
        .route(
            "/api/v1/nomadnetwork/media/{hash}",
            get(nomad::get_nomad_media),
        )
        .route(
            "/api/v1/nomadnetwork/serving",
            get(nomad::get_nomad_serving).put(nomad::put_nomad_serving),
        )
        .route(
            "/api/v1/nomadnetwork/serving/pages",
            get(nomad::list_nomad_serving_pages)
                .put(nomad::put_nomad_serving_page)
                .delete(nomad::delete_nomad_serving_page),
        )
        .route(
            "/api/v1/nomadnetwork/serving/page",
            get(nomad::get_nomad_serving_page),
        )
        .route(
            "/api/v1/nomadnetwork/serving/acl",
            get(nomad::get_nomad_serving_page_acl)
                .put(nomad::put_nomad_serving_page_acl)
                .delete(nomad::delete_nomad_serving_page_acl),
        )
        .route(
            "/api/v1/nomadnetwork/serving/files",
            get(nomad::list_nomad_serving_files)
                .put(nomad::put_nomad_serving_file)
                .delete(nomad::delete_nomad_serving_file),
        )
        .route(
            "/api/v1/nomadnetwork/serving/content-source",
            put(nomad::put_nomad_serving_content_source),
        )
        .route(
            "/api/v1/internal/path-capabilities",
            post(path_capability::mint_path_capability),
        )
        .route(
            "/api/v1/rrc/hubs",
            get(rrc::list_rrc_hubs).post(rrc::upsert_rrc_hub),
        )
        .route("/api/v1/rrc/hubs/favorite", post(rrc::favorite_rrc_hub))
        .route("/api/v1/rrc/connect", post(rrc::rrc_connect))
        .route("/api/v1/rrc/disconnect", post(rrc::rrc_disconnect))
        .route("/api/v1/rrc/status", get(rrc::rrc_status))
        .route("/api/v1/rrc/join", post(rrc::rrc_join))
        .route("/api/v1/rrc/part", post(rrc::rrc_part))
        .route("/api/v1/rrc/send", post(rrc::rrc_send))
        .route("/api/v1/rrc/nick", post(rrc::rrc_set_nick))
        .route("/api/v1/rrc/rooms", get(rrc::rrc_rooms))
        .route("/api/v1/rrc/hub/status", get(rrc_hub::rrc_hub_status))
        .route(
            "/api/v1/rrc/hub/config",
            put(rrc_hub::rrc_hub_update_config),
        )
        .route("/api/v1/rrc/hub/enabled", put(rrc_hub::rrc_hub_set_enabled))
        .route("/api/v1/rrc/hub/announce", post(rrc_hub::rrc_hub_announce))
        .route(
            "/api/v1/rrc/hub/identity/regenerate",
            post(rrc_hub::rrc_hub_regenerate_identity),
        )
        .route(
            "/api/v1/rrc/hub/rooms",
            get(rrc_hub::rrc_hub_list_rooms)
                .put(rrc_hub::rrc_hub_upsert_room)
                .delete(rrc_hub::rrc_hub_delete_room),
        )
        .route("/api/v1/rrc/hub/people", get(rrc_hub::rrc_hub_people))
        .route("/api/v1/rrc/hub/bans", get(rrc_hub::rrc_hub_bans))
        .route(
            "/api/v1/rrc/hub/audit",
            get(rrc_hub::rrc_hub_audit).delete(rrc_hub::rrc_hub_audit_clear),
        )
        .route("/api/v1/rrc/hub/moderate", post(rrc_hub::rrc_hub_moderate))
        .route("/api/v1/rnsh/connect", post(rnsh::rnsh_connect))
        .route("/api/v1/rnsh/input", post(rnsh::rnsh_input))
        .route("/api/v1/rnsh/resize", post(rnsh::rnsh_resize))
        .route("/api/v1/rnsh/disconnect", post(rnsh::rnsh_disconnect))
        .route("/api/v1/rnsh/status", get(rnsh::rnsh_status))
        .route("/api/v1/rncp/send", post(rncp::rncp_send))
        .route("/api/v1/rncp/fetch", post(rncp::rncp_fetch))
        .route("/api/v1/rncp/cancel", post(rncp::rncp_cancel))
        .route("/api/v1/rncp/accept", post(rncp::rncp_accept))
        .route("/api/v1/rncp/reject", post(rncp::rncp_reject))
        .route("/api/v1/rncp/status", get(rncp::rncp_status))
        .route("/api/v1/rncp/announce", post(rncp::rncp_announce))
        .route(
            "/api/v1/rncp/listener",
            get(rncp::get_rncp_listener).post(rncp::set_rncp_listener),
        )
        .route(
            "/api/v1/remote/path-capability",
            post(remote::path_capability),
        )
        .route("/api/v1/remote/identity", get(remote::remote_identity))
        .route("/api/v1/stack/start", post(system::stack_start))
        .route("/api/v1/stack/restart", post(system::stack_restart))
        .route("/api/v1/stack/flush-state", post(system::stack_flush_state))
        .route(
            "/api/v1/stack/prepare-stop",
            post(system::stack_prepare_stop),
        )
        .route("/api/v1/system/factory-reset", post(system::factory_reset))
        .route("/api/v1/diagnostics", get(system::diagnostics))
        .route("/api/v1/voice/status", get(voice::voice_status))
        .route("/api/v1/voice/call", post(voice::voice_call))
        .route("/api/v1/voice/answer", post(voice::voice_answer))
        .route("/api/v1/voice/reject", post(voice::voice_reject))
        .route("/api/v1/voice/hangup", post(voice::voice_hangup))
        .route("/api/v1/voice/mute", post(voice::voice_mute))
        .route("/api/v1/voice/audio", post(voice::voice_audio))
        .route(
            "/api/v1/voice/memo/start",
            post(voice_memo::voice_memo_start),
        )
        .route(
            "/api/v1/voice/memo/audio",
            post(voice_memo::voice_memo_audio),
        )
        .route("/api/v1/voice/memo/stop", post(voice_memo::voice_memo_stop))
        .route(
            "/api/v1/voice/memo/cancel",
            post(voice_memo::voice_memo_cancel),
        )
        .route("/api/v1/games/status", get(games::games_status))
        .route("/api/v1/games/apps", get(games::games_apps))
        .route("/api/v1/games/sessions", get(games::games_sessions))
        .route(
            "/api/v1/games/sessions/{id}",
            get(games::games_session_detail).delete(games::games_session_delete),
        )
        .route("/api/v1/games/action", post(games::games_action))
        .route(
            "/api/v1/games/sessions/{id}/resend",
            post(games::games_session_resend),
        )
        .route(
            "/api/v1/games/sessions/{id}/read",
            post(games::games_session_read),
        )
        .route(
            "/api/v1/identities",
            get(system::list_identities).post(system::create_identity),
        )
        .route("/api/v1/identities/switch", post(system::switch_identity))
        .route("/api/v1/identities/delete", post(system::delete_identity))
        .route("/ws", get(ws::ws_handler))
        .route("/ws/voice", get(ws::ws_voice_handler));
    #[cfg(feature = "rns-stack")]
    let router = router.merge(rngit::router());
    Ok(with_api_layers(
        router.with_state(stack),
        auth,
        path_capabilities,
    ))
}

fn with_api_layers(
    router: Router,
    auth: auth::ApiAuth,
    path_capabilities: path_capability::PathCapabilityStore,
) -> Router {
    router
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
        .layer(axum::Extension(path_capabilities))
        // Every HTTP route and WebSocket upgrade authenticates before handlers run.
        .layer(middleware::from_fn_with_state(
            auth,
            auth::require_bearer_auth,
        ))
        // Last layer is outermost: answer CORS preflight before bearer auth rejects it.
        .layer(localhost_cors_layer())
}

fn localhost_cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(
            |origin: &HeaderValue, _request_parts| is_localhost_origin(origin),
        ))
        .allow_methods(Any)
        // Browsers do not treat `*` as covering Authorization on credentialed
        // preflights, so list the headers the API actually accepts.
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
}

fn is_localhost_origin(origin: &HeaderValue) -> bool {
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    let origin = origin.trim_end_matches('/');
    origin == "http://localhost"
        || origin == "https://localhost"
        || origin.starts_with("http://localhost:")
        || origin.starts_with("https://localhost:")
        || origin == "http://127.0.0.1"
        || origin == "https://127.0.0.1"
        || origin.starts_with("http://127.0.0.1:")
        || origin.starts_with("https://127.0.0.1:")
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Method, Request, StatusCode, header};
    use tower::ServiceExt;

    use super::*;

    const TEST_AUTH_TOKEN: &str = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY";
    const TEST_ISSUER_TOKEN: &str = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY";
    const TEST_SESSION_ID: &str = "MDEyMzQ1Njc4OWFiY2RlZg";

    fn test_router() -> Router {
        let auth = auth::ApiAuth::try_new(TEST_AUTH_TOKEN.to_string()).expect("valid auth token");
        let capabilities = path_capability::PathCapabilityStore::try_new(
            TEST_ISSUER_TOKEN.into(),
            TEST_SESSION_ID.into(),
        )
        .expect("valid capability tokens");
        with_api_layers(
            Router::new()
                .route("/api/v1/status", get(|| async { "ok" }))
                .with_state(()),
            auth,
            capabilities,
        )
    }

    #[tokio::test]
    async fn localhost_preflight_bypasses_bearer_auth() {
        let response = test_router()
            .oneshot(
                Request::builder()
                    .method(Method::OPTIONS)
                    .uri("/api/v1/status")
                    .header(header::ORIGIN, "http://localhost:5173")
                    .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
                    .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "authorization")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .expect("allow-origin header"),
            "http://localhost:5173"
        );
        assert!(
            response
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_HEADERS)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.to_ascii_lowercase().contains("authorization")),
            "localhost preflight must allow the Authorization header"
        );
    }

    #[tokio::test]
    async fn non_preflight_requests_still_require_bearer_auth() {
        let response = test_router()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/status")
                    .header(header::ORIGIN, "http://localhost:5173")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
}
