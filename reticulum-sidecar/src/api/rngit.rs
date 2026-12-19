//! rngit HTTP API (`/api/v1/rngit/*`) — client queries/jobs + local host page.
#![allow(clippy::large_futures)]

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Extension, Json, Router};
use serde_json::{Value, json};

use crate::api::path_capability::{
    PathCapabilityOperation, PathCapabilityStore, capability_denied,
};
use crate::stack::StackHandle;

type QueryMap = HashMap<String, String>;

fn str_field(body: &Value, key: &str) -> String {
    body.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn opt_str_field(body: &Value, key: &str) -> Option<String> {
    body.get(key)
        .and_then(Value::as_str)
        .map(ToString::to_string)
}

fn bool_field(body: &Value, key: &str) -> bool {
    body.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn u64_field(body: &Value, key: &str) -> Option<u64> {
    body.get(key).and_then(Value::as_u64)
}

fn query_str<'a>(query: &'a QueryMap, key: &str) -> Option<&'a str> {
    query.get(key).map(String::as_str)
}

pub fn router() -> Router<Arc<StackHandle>> {
    Router::new()
        .route("/api/v1/rngit/status", get(status))
        .route(
            "/api/v1/rngit/discover",
            post(discover).delete(stop_discover),
        )
        .route("/api/v1/rngit/nodes", get(nodes).post(save_node))
        .route("/api/v1/rngit/nodes/{hash}", delete(delete_node))
        .route("/api/v1/rngit/refs", post(refs))
        .route("/api/v1/rngit/releases/list", post(releases_list))
        .route("/api/v1/rngit/releases/detail", post(release_detail))
        .route("/api/v1/rngit/work/list", post(work_list))
        .route("/api/v1/rngit/work/view", post(work_view))
        .route("/api/v1/rngit/work/create", post(work_create))
        .route("/api/v1/rngit/work/comment", post(work_comment))
        .route("/api/v1/rngit/work/edit", post(work_edit))
        .route("/api/v1/rngit/work/complete", post(work_complete))
        .route("/api/v1/rngit/work/activate", post(work_activate))
        .route("/api/v1/rngit/work/delete", post(work_delete))
        .route("/api/v1/rngit/perms/repo", post(perms_repo))
        .route("/api/v1/rngit/perms/group", post(perms_group))
        .route("/api/v1/rngit/repo/{operation}", post(repo_mutation))
        .route("/api/v1/rngit/repos", get(repos))
        .route("/api/v1/rngit/repos/register", post(repos_register))
        .route("/api/v1/rngit/repos/{id}/update", post(repo_update))
        .route("/api/v1/rngit/repos/{id}/push", post(repo_push))
        .route("/api/v1/rngit/jobs", post(start_job).get(list_jobs))
        .route("/api/v1/rngit/jobs/{id}", get(get_job).delete(cancel_job))
        .route("/api/v1/rngit/local/{id}/log", get(local_log))
        .route("/api/v1/rngit/local/{id}/commit/{sha}", get(local_commit))
        .route("/api/v1/rngit/local/{id}/tree", get(local_tree))
        .route("/api/v1/rngit/local/{id}/file", get(local_file))
        .route("/api/v1/rngit/host/status", get(host_status))
        .route("/api/v1/rngit/host/serving", put(host_set_serving))
        .route(
            "/api/v1/rngit/host/content-source",
            put(host_set_content_source),
        )
        .route(
            "/api/v1/rngit/host/repos",
            get(host_repos).post(host_create_repo),
        )
        .route("/api/v1/rngit/host/repos/follow", post(host_follow))
        .route("/api/v1/rngit/host/repos/sync", post(host_sync))
        .route("/api/v1/rngit/host/repos/rename", post(host_rename))
        .route(
            "/api/v1/rngit/host/repos/{group}/{name}",
            delete(host_delete_repo),
        )
        .route(
            "/api/v1/rngit/host/repos/rules",
            get(host_rules_get).put(host_rules_set),
        )
        .route("/api/v1/rngit/host/readable", get(host_readable))
        .route("/api/v1/rngit/host/access/check", get(host_access_check))
        .route("/api/v1/rngit/host/activity", get(host_activity))
}

async fn status(State(stack): State<Arc<StackHandle>>) -> Json<Value> {
    Json(stack.rngit_status().await)
}

async fn discover(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    let seconds = u64_field(&body, "seconds").unwrap_or(30);
    Json(stack.rngit_start_discover(seconds).await)
}

async fn stop_discover(State(stack): State<Arc<StackHandle>>) -> Json<Value> {
    Json(stack.rngit_stop_discover().await)
}

async fn nodes(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    let saved_only = query_str(&query, "saved") == Some("1");
    Json(stack.rngit_list_nodes(saved_only).await)
}

async fn save_node(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    let hash = str_field(&body, "destination_hash");
    let name = opt_str_field(&body, "display_name");
    Json(stack.rngit_save_node(&hash, name).await)
}

async fn delete_node(
    State(stack): State<Arc<StackHandle>>,
    Path(hash): Path<String>,
) -> Json<Value> {
    Json(stack.rngit_delete_node(&hash).await)
}

async fn refs(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    Json(stack.rngit_refs(&str_field(&body, "url")).await)
}

async fn releases_list(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    Json(stack.rngit_releases_list(&str_field(&body, "url")).await)
}

async fn release_detail(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    Json(
        stack
            .rngit_release_detail(&str_field(&body, "url"), &str_field(&body, "tag"))
            .await,
    )
}

async fn work_list(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    let scope = opt_str_field(&body, "scope");
    Json(
        stack
            .rngit_work_list(&str_field(&body, "url"), scope.as_deref())
            .await,
    )
}

async fn work_view(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    let id = u64_field(&body, "id").unwrap_or_default();
    let scope = opt_str_field(&body, "scope");
    Json(
        stack
            .rngit_work_view(&str_field(&body, "url"), id, scope.as_deref())
            .await,
    )
}

async fn work_create(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let propose = str_field(&body, "kind") == "propose";
    Json(
        stack
            .rngit_work_create(
                &str_field(&body, "url"),
                propose,
                &str_field(&body, "title"),
                &str_field(&body, "text"),
            )
            .await,
    )
}

async fn work_comment(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let scope = opt_str_field(&body, "scope");
    Json(
        stack
            .rngit_work_comment(
                &str_field(&body, "url"),
                u64_field(&body, "id").unwrap_or_default(),
                scope.as_deref(),
                &str_field(&body, "text"),
            )
            .await,
    )
}

async fn work_edit(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    let scope = opt_str_field(&body, "scope");
    Json(
        stack
            .rngit_work_edit(
                &str_field(&body, "url"),
                u64_field(&body, "id").unwrap_or_default(),
                scope.as_deref(),
                &str_field(&body, "title"),
                &str_field(&body, "text"),
            )
            .await,
    )
}

async fn work_complete(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    Json(
        stack
            .rngit_work_move(
                &str_field(&body, "url"),
                u64_field(&body, "id").unwrap_or_default(),
                true,
            )
            .await,
    )
}

async fn work_activate(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    Json(
        stack
            .rngit_work_move(
                &str_field(&body, "url"),
                u64_field(&body, "id").unwrap_or_default(),
                false,
            )
            .await,
    )
}

async fn work_delete(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let scope = opt_str_field(&body, "scope");
    Json(
        stack
            .rngit_work_delete(
                &str_field(&body, "url"),
                u64_field(&body, "id").unwrap_or_default(),
                scope.as_deref(),
            )
            .await,
    )
}

async fn perms_repo(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    let content = opt_str_field(&body, "content");
    Json(
        stack
            .rngit_perms(&str_field(&body, "url"), false, content.as_deref())
            .await,
    )
}

async fn perms_group(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let content = opt_str_field(&body, "content");
    Json(
        stack
            .rngit_perms(&str_field(&body, "url"), true, content.as_deref())
            .await,
    )
}

async fn repo_mutation(
    State(stack): State<Arc<StackHandle>>,
    Path(operation): Path<String>,
    Json(body): Json<Value>,
) -> Json<Value> {
    if !matches!(
        operation.as_str(),
        "create" | "fork" | "mirror" | "sync" | "delete-ref" | "release-delete" | "release-latest"
    ) {
        return Json(json!({ "ok": false, "error": "invalid_operation" }));
    }
    let source = opt_str_field(&body, "source");
    let ref_name = opt_str_field(&body, "ref").or_else(|| opt_str_field(&body, "tag"));
    Json(
        stack
            .rngit_repo_mutation(
                &operation.replace('-', "_"),
                &str_field(&body, "url"),
                source.as_deref(),
                ref_name.as_deref(),
            )
            .await,
    )
}

async fn repos(State(stack): State<Arc<StackHandle>>) -> Json<Value> {
    Json(stack.rngit_repos_list().await)
}

async fn start_clone_with_capability(
    stack: Arc<StackHandle>,
    capabilities: &PathCapabilityStore,
    headers: &HeaderMap,
    body: Value,
) -> Response {
    let Some(capability) =
        capabilities.consume(headers, PathCapabilityOperation::RngitClone, &body)
    else {
        return capability_denied().into_response();
    };
    let Some(parent) = capability.runtime_path("parent_dir") else {
        return capability_denied().into_response();
    };
    let mut pinned = body;
    if let Some(object) = pinned.as_object_mut() {
        object.insert(
            "parent_dir".into(),
            Value::String(parent.to_string_lossy().into_owned()),
        );
    }
    Json(
        stack
            .rngit_start_job_with_capability("clone", &pinned, Some(capability))
            .await,
    )
    .into_response()
}

async fn repos_register(
    State(stack): State<Arc<StackHandle>>,
    Extension(capabilities): Extension<PathCapabilityStore>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    start_clone_with_capability(stack, &capabilities, &headers, body).await
}

async fn repo_update(
    State(stack): State<Arc<StackHandle>>,
    Path(id): Path<String>,
    Json(_body): Json<Value>,
) -> Json<Value> {
    Json(
        stack
            .rngit_start_job("update", &json!({ "repo_id": id }))
            .await,
    )
}

async fn repo_push(
    State(stack): State<Arc<StackHandle>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let mut body = body;
    if let Some(map) = body.as_object_mut() {
        map.insert("repo_id".into(), Value::String(id));
    }
    Json(stack.rngit_start_job("push_all", &body).await)
}

async fn start_job(
    State(stack): State<Arc<StackHandle>>,
    Extension(capabilities): Extension<PathCapabilityStore>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let kind = str_field(&body, "kind");
    if kind == "clone" {
        return start_clone_with_capability(stack, &capabilities, &headers, body).await;
    }
    if kind == "release_download" {
        let Some(capability) = capabilities.consume(
            &headers,
            PathCapabilityOperation::RngitReleaseDownload,
            &body,
        ) else {
            return capability_denied().into_response();
        };
        let Some(dest) = capability.runtime_path("dest_dir") else {
            return capability_denied().into_response();
        };
        let mut pinned = body;
        if let Some(object) = pinned.as_object_mut() {
            object.insert(
                "dest_dir".into(),
                Value::String(dest.to_string_lossy().into_owned()),
            );
        }
        return Json(
            stack
                .rngit_start_job_with_capability("release_download", &pinned, Some(capability))
                .await,
        )
        .into_response();
    }
    Json(stack.rngit_start_job(&kind, &body).await).into_response()
}

async fn list_jobs(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    let active_only = query_str(&query, "active") == Some("1");
    Json(stack.rngit_jobs_list(active_only).await)
}

async fn get_job(State(stack): State<Arc<StackHandle>>, Path(id): Path<String>) -> Json<Value> {
    Json(stack.rngit_job_get(&id).await)
}

async fn cancel_job(State(stack): State<Arc<StackHandle>>, Path(id): Path<String>) -> Json<Value> {
    Json(stack.rngit_job_cancel(&id).await)
}

async fn local_log(
    State(stack): State<Arc<StackHandle>>,
    Path(id): Path<String>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    let refname = query_str(&query, "ref").unwrap_or("HEAD");
    let limit = query
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(50);
    let skip = query
        .get("skip")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    Json(
        stack
            .rngit_local(&id, "log", "", refname, skip, limit)
            .await,
    )
}

async fn local_commit(
    State(stack): State<Arc<StackHandle>>,
    Path((id, sha)): Path<(String, String)>,
) -> Json<Value> {
    Json(stack.rngit_local(&id, "commit", "", &sha, 0, 0).await)
}

async fn local_tree(
    State(stack): State<Arc<StackHandle>>,
    Path(id): Path<String>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    let refname = query_str(&query, "ref").unwrap_or("HEAD");
    let path = query_str(&query, "path").unwrap_or("");
    Json(stack.rngit_local(&id, "tree", path, refname, 0, 0).await)
}

async fn local_file(
    State(stack): State<Arc<StackHandle>>,
    Path(id): Path<String>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    let refname = query_str(&query, "ref").unwrap_or("HEAD");
    let path = query_str(&query, "path").unwrap_or("");
    Json(stack.rngit_local(&id, "file", path, refname, 0, 0).await)
}

async fn host_status(State(stack): State<Arc<StackHandle>>) -> Json<Value> {
    Json(stack.rngit_host_status().await)
}

async fn host_set_serving(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let enabled = body.get("enabled").and_then(Value::as_bool);
    let display = opt_str_field(&body, "display_name");
    let rules = opt_str_field(&body, "default_rules");
    let prune = body.get("prune_synced").and_then(Value::as_bool);
    let autostart = body.get("autostart").and_then(Value::as_bool);
    Json(
        stack
            .rngit_host_set_serving(
                enabled,
                display.as_deref(),
                rules.as_deref(),
                prune,
                autostart,
            )
            .await,
    )
}

async fn host_set_content_source(
    State(stack): State<Arc<StackHandle>>,
    Extension(capabilities): Extension<PathCapabilityStore>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let Some(capability) = capabilities.consume(
        &headers,
        PathCapabilityOperation::RngitHostContentSource,
        &body,
    ) else {
        return capability_denied().into_response();
    };
    if capability.runtime_path("path").is_none() {
        return capability_denied().into_response();
    }
    let Some(canonical) = capability.canonical_path("path") else {
        return capability_denied().into_response();
    };
    Json(
        stack
            .rngit_host_set_content_source_with_capability(
                &canonical.to_string_lossy(),
                Some(capability),
            )
            .await,
    )
    .into_response()
}

async fn host_repos(State(stack): State<Arc<StackHandle>>) -> Json<Value> {
    Json(stack.rngit_host_repos().await)
}

async fn host_create_repo(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let admin = body.get("admin").and_then(Value::as_bool).unwrap_or(true);
    let public_read = body
        .get("public_read")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let admin_identity = opt_str_field(&body, "admin_identity");
    Json(
        stack
            .rngit_host_create_repo(
                &str_field(&body, "group"),
                &str_field(&body, "name"),
                admin,
                admin_identity.as_deref(),
                public_read,
            )
            .await,
    )
}

async fn host_follow(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let admin = body.get("admin").and_then(Value::as_bool).unwrap_or(true);
    let public_read = body
        .get("public_read")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let admin_identity = opt_str_field(&body, "admin_identity");
    let mirror = str_field(&body, "kind") == "mirror";
    Json(
        stack
            .rngit_host_follow(
                &str_field(&body, "group"),
                &str_field(&body, "name"),
                &str_field(&body, "source"),
                mirror,
                admin,
                admin_identity.as_deref(),
                public_read,
            )
            .await,
    )
}

async fn host_sync(State(stack): State<Arc<StackHandle>>, Json(body): Json<Value>) -> Json<Value> {
    Json(
        stack
            .rngit_host_sync(&str_field(&body, "group"), &str_field(&body, "name"))
            .await,
    )
}

async fn host_rename(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    Json(
        stack
            .rngit_host_rename(
                &str_field(&body, "group"),
                &str_field(&body, "name"),
                &str_field(&body, "to_group"),
                &str_field(&body, "to_repo"),
            )
            .await,
    )
}

async fn host_delete_repo(
    State(stack): State<Arc<StackHandle>>,
    Path((group, name)): Path<(String, String)>,
) -> Json<Value> {
    Json(stack.rngit_host_delete_repo(&group, &name).await)
}

async fn host_rules_get(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    let group = query_str(&query, "group").unwrap_or("");
    let name = query_str(&query, "name");
    Json(stack.rngit_host_rules_get(group, name).await)
}

async fn host_rules_set(
    State(stack): State<Arc<StackHandle>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let Some(content) = body.get("content").and_then(Value::as_str) else {
        return Json(json!({ "ok": false, "error": "content_required" }));
    };
    let name = opt_str_field(&body, "name");
    let target_id = opt_str_field(&body, "target_id");
    Json(
        stack
            .rngit_host_rules_set(
                &str_field(&body, "group"),
                name.as_deref(),
                content,
                target_id.as_deref(),
            )
            .await,
    )
}

async fn host_readable(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    Json(
        stack
            .rngit_host_readable(query_str(&query, "peer").unwrap_or(""))
            .await,
    )
}

async fn host_access_check(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    Json(
        stack
            .rngit_host_access_check(
                query_str(&query, "group").unwrap_or(""),
                query_str(&query, "name"),
                query_str(&query, "peer").unwrap_or(""),
            )
            .await,
    )
}

async fn host_activity(
    State(stack): State<Arc<StackHandle>>,
    Query(query): Query<QueryMap>,
) -> Json<Value> {
    let limit = query
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(50);
    Json(stack.rngit_host_activity(limit))
}

// Keep bool_field helper available for future endpoints without warning noise.
#[allow(dead_code)]
fn _bool_marker(body: &Value) -> bool {
    bool_field(body, "unused")
}
