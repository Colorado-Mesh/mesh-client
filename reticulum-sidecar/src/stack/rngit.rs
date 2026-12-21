//! rngit (Git over Reticulum) client + hosting manager.
//!
//! Uses mesh-client's live rsReticulum runtime/identity for client requests and
//! a dedicated persisted host identity for the `git.repositories` destination.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::future::Future;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rngit::client::{
    Limits, PushReport, ReleaseDetail, ReleaseSummary, RemoteRefs, WorkDoc, WorkKind, WorkList,
    WorkScope, WorkSummary,
};
use rngit::rns::{IdentitySigner, RnsTransport};
use rngit::server::{Follows, Node, Rule};
use rngit::{Client, RepoUrl};
use rns_identity::identity::Identity;
use rns_runtime::destination_runtime::RegisteredDestination;
use rns_runtime::reticulum::ReticulumHandle;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{Mutex, broadcast, oneshot};
use tokio::task::JoinHandle;

use super::StackHandle;
use super::identity_apply;
use crate::api::path_capability::ConsumedPathCapability;

const STATE_FILE: &str = "rngit.json";
const HOST_IDENTITY_FILE: &str = "rngit_host_identity";
const LOCAL_FILE_PREVIEW_MAX: usize = 1024 * 1024;
const MAX_LOG_LIMIT: usize = 200;
const MAX_ACTIVITY: usize = 200;
const MAX_JOBS: usize = 50;
const MAX_URL_CHARS: usize = 512;
const MAX_REF_CHARS: usize = 256;
const MAX_WORK_TEXT_BYTES: usize = 256 * 1024;
const MAX_RULES_BYTES: usize = 64 * 1024;
const MAX_NAME_CHARS: usize = 100;
const MAX_DISPLAY_NAME_CHARS: usize = 128;
const MAX_NODES: usize = 200;
const MAX_LOCAL_REPOS: usize = 100;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const PATH_WAIT_TIMEOUT: Duration = Duration::from_secs(15);
static HOST_IDENTITY_INIT: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RngitNodeRecord {
    pub destination_hash: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub last_seen_ms: u64,
    #[serde(default)]
    pub saved: bool,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RngitLocalRepo {
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub label: String,
    pub path: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub created_at_ms: u64,
    #[serde(default)]
    pub last_fetched_at_ms: Option<u64>,
    #[serde(default)]
    pub head: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RngitRecentRepo {
    pub url: String,
    #[serde(default)]
    pub last_opened_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RngitHostSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub content_source: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub default_rules: String,
    #[serde(default)]
    pub prune_synced: bool,
    #[serde(default)]
    pub autostart: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct RngitPersisted {
    #[serde(default)]
    nodes: Vec<RngitNodeRecord>,
    #[serde(default)]
    local_repos: Vec<RngitLocalRepo>,
    #[serde(default)]
    recent: Vec<RngitRecentRepo>,
    #[serde(default)]
    signer_pins: HashMap<String, String>,
    #[serde(default)]
    host: RngitHostSettings,
}

#[derive(Debug, Clone, Serialize)]
pub struct RngitActivity {
    at_ms: u64,
    path: String,
    peer_hash: Option<String>,
    status: u8,
}

#[derive(Debug, Clone)]
struct RngitJob {
    id: String,
    kind: String,
    state: String,
    phase: String,
    label: String,
    created_at_ms: u64,
    updated_at_ms: u64,
    error: Option<String>,
    result: Option<Value>,
    cancel_blocked: bool,
}

impl RngitJob {
    fn new(id: String, kind: &str, label: String) -> Self {
        let now = now_ms();
        Self {
            id,
            kind: kind.to_string(),
            state: "queued".into(),
            phase: "queued".into(),
            label,
            created_at_ms: now,
            updated_at_ms: now,
            error: None,
            result: None,
            cancel_blocked: false,
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "kind": self.kind,
            "state": self.state,
            "phase": self.phase,
            "label": self.label,
            "created_at_ms": self.created_at_ms,
            "updated_at_ms": self.updated_at_ms,
            "error": self.error,
            "result": self.result,
        })
    }
}

struct HostRuntime {
    node: Arc<Node>,
    registered: RegisteredDestination,
    tasks: Vec<JoinHandle<()>>,
}

struct HostContentSource {
    runtime_path: PathBuf,
    _capability: Option<ConsumedPathCapability>,
}

struct OwnerNodeCache {
    root: PathBuf,
    node: Arc<Node>,
}

struct HostView {
    destination_hash: Option<String>,
    started_at_ms: Option<u64>,
    last_error: Option<String>,
}

pub struct RngitManager {
    storage_dir: PathBuf,
    state: Mutex<RngitPersisted>,
    jobs: Mutex<HashMap<String, RngitJob>>,
    job_order: Mutex<Vec<String>>,
    job_aborts: Mutex<HashMap<String, tokio::task::AbortHandle>>,
    discovering: AtomicBool,
    discover_until_ms: AtomicU64,
    discover_generation: AtomicU64,
    discover_task: Mutex<Option<JoinHandle<()>>>,
    host_runtime: Mutex<Option<HostRuntime>>,
    host_lifecycle: Mutex<()>,
    host_generation: AtomicU64,
    host_view: Mutex<HostView>,
    host_content_source: Mutex<Option<HostContentSource>>,
    owner_node_cache: Mutex<Option<OwnerNodeCache>>,
    activity: Arc<std::sync::Mutex<VecDeque<RngitActivity>>>,
    seq: AtomicU64,
    event_tx: broadcast::Sender<String>,
}

fn state_path(storage_dir: &Path) -> PathBuf {
    storage_dir.join(STATE_FILE)
}

fn host_identity_path(storage_dir: &Path) -> PathBuf {
    storage_dir.join(HOST_IDENTITY_FILE)
}

fn load_persisted(storage_dir: &Path) -> Result<RngitPersisted, String> {
    let path = state_path(storage_dir);
    match fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str::<RngitPersisted>(&raw) {
            Ok(mut state) => {
                // Older state had no explicit autostart flag; preserve an
                // existing enabled=true preference as autostart on upgrade.
                if !raw.contains("\"autostart\"") {
                    state.host.autostart = state.host.enabled;
                }
                Ok(state)
            }
            Err(e) => {
                tracing::warn!(error = %e, "rngit state parse failed; leaving file unchanged");
                Err(format!("rngit state parse failed: {e}"))
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(RngitPersisted::default()),
        Err(e) => {
            tracing::warn!(error = %e, "rngit state read failed; leaving file unchanged");
            Err(format!("rngit state read failed: {e}"))
        }
    }
}

fn save_persisted(storage_dir: &Path, state: &RngitPersisted) -> Result<(), String> {
    fs::create_dir_all(storage_dir).map_err(|e| e.to_string())?;
    let path = state_path(storage_dir);
    if path.exists() && load_persisted(storage_dir).is_err() {
        return Err("rngit_state_corrupt".into());
    }
    let raw = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
    let mut file = tempfile::Builder::new()
        .prefix(&format!(".{STATE_FILE}.tmp-"))
        .make_in(storage_dir, |tmp| {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            options.open(tmp)
        })
        .map_err(|e| e.to_string())?;
    file.write_all(&raw).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    let temp_path = file.into_temp_path();
    fs::rename(&temp_path, path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    fs::File::open(storage_dir)
        .and_then(|directory| directory.sync_all())
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn cap_nodes(nodes: &mut Vec<RngitNodeRecord>) {
    if nodes.len() <= MAX_NODES {
        return;
    }
    nodes.sort_by(|a, b| {
        b.saved
            .cmp(&a.saved)
            .then(b.last_seen_ms.cmp(&a.last_seen_ms))
    });
    let mut unsaved: Vec<usize> = nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| !node.saved)
        .map(|(idx, _)| idx)
        .collect();
    unsaved.sort_by_key(|idx| nodes[*idx].last_seen_ms);
    let drop_count = nodes.len() - MAX_NODES;
    let drop: std::collections::HashSet<usize> = unsaved.into_iter().take(drop_count).collect();
    if drop.len() < drop_count {
        nodes.truncate(MAX_NODES);
        return;
    }
    let mut idx = 0;
    nodes.retain(|_| {
        let keep = !drop.contains(&idx);
        idx += 1;
        keep
    });
}

fn cap_local_repos(repos: &mut Vec<RngitLocalRepo>) {
    if repos.len() <= MAX_LOCAL_REPOS {
        return;
    }
    repos.sort_by_key(|repo| std::cmp::Reverse(repo.created_at_ms));
    repos.truncate(MAX_LOCAL_REPOS);
}

fn reject_overlong_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_URL_CHARS {
        return Err("invalid_url".into());
    }
    Ok(trimmed.to_string())
}

fn reject_overlong_ref(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_REF_CHARS {
        return Err("invalid_ref".into());
    }
    Ok(trimmed.to_string())
}

fn load_or_create_host_identity(storage_dir: &Path) -> Result<Identity, String> {
    let _guard = HOST_IDENTITY_INIT
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let path = host_identity_path(storage_dir);
    if path.exists() {
        return identity_apply::load_identity_from_path(&path);
    }
    fs::create_dir_all(storage_dir).map_err(|e| e.to_string())?;
    let identity = Identity::new();
    identity
        .to_file(&path)
        .map_err(|e| format!("could not write rngit host identity: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(identity)
}

fn parse_repo_url(raw: &str) -> Result<RepoUrl, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.chars().count() > MAX_URL_CHARS {
        return Err("invalid_url".into());
    }
    trimmed.parse::<RepoUrl>().map_err(|_| "invalid_url".into())
}

fn parse_identity_hex(raw: &str) -> Result<[u8; 16], String> {
    let clean = raw.trim().to_ascii_lowercase();
    let bytes = hex::decode(&clean).map_err(|_| "invalid_identity_hash".to_string())?;
    bytes
        .try_into()
        .map_err(|_| "invalid_identity_hash".to_string())
}

fn repo_dir_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_NAME_CHARS
        || trimmed
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        || trimmed == "."
        || trimmed == ".."
    {
        return Err("invalid_repo_name".into());
    }
    if trimmed.ends_with(".git") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{trimmed}.git"))
    }
}

fn plain_group_name(group: &str) -> Result<String, String> {
    let trimmed = group.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_NAME_CHARS
        || trimmed
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        || trimmed == "."
        || trimmed == ".."
    {
        return Err("invalid_group_name".into());
    }
    Ok(trimmed.to_string())
}

fn validate_display_name(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > MAX_DISPLAY_NAME_CHARS || trimmed.chars().any(char::is_control) {
        return Err("invalid_display_name".into());
    }
    Ok(Some(trimmed.to_string()))
}

/// Validate the `.allowed` text a client may write (blank, `#` comments, or
/// `perm:who` lines without commas, matching rngit's server check).
fn validate_rules_text(text: &str) -> Result<(), String> {
    if text.len() > MAX_RULES_BYTES {
        return Err("rules_too_long".into());
    }
    for (idx, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((perms, who)) = line.split_once(':') else {
            return Err(format!("invalid_rule_line:{}", idx + 1));
        };
        if perms.trim().is_empty()
            || perms.trim().contains(char::is_whitespace)
            || who.contains(':')
            || line.contains(',')
            || Rule::parse(line).is_empty()
        {
            return Err(format!("invalid_rule_line:{}", idx + 1));
        }
    }
    Ok(())
}

fn job_is_terminal(job: &RngitJob) -> bool {
    matches!(job.state.as_str(), "succeeded" | "failed" | "cancelled")
}

fn perm_word(perm: rngit::server::Perm) -> &'static str {
    use rngit::server::Perm;
    match perm {
        Perm::Read => "read",
        Perm::Write => "write",
        Perm::Create => "create",
        Perm::Stats => "stats",
        Perm::Release => "release",
        Perm::Issues => "issues",
        Perm::Proposals => "proposals",
        Perm::Admin => "admin",
    }
}

/// Initial `.allowed` rules written on repository creation/follow so a
/// "private" repository cannot inherit public read from its group or node defaults.
fn initial_repo_rules(admin_hash: Option<&[u8; 16]>, public_read: bool) -> String {
    let mut lines = Vec::new();
    if let Some(hash) = admin_hash {
        lines.push(format!("adm:{}", hex::encode(hash)));
    }
    if public_read {
        lines.push("r:all".into());
    } else if let Some(hash) = admin_hash {
        lines.push(format!("r:{}", hex::encode(hash)));
    } else {
        lines.push("r:none".into());
    }
    lines.join("\n")
}

/// Stable token identifying the repository/group instance the operator opened
/// for rule editing (current content-source root + group + optional repo).
fn host_rules_target_id(
    settings: &RngitHostSettings,
    group: &str,
    repo: Option<&str>,
) -> Option<String> {
    let source = settings.content_source.as_deref()?;
    let canonical = fs::canonicalize(source).unwrap_or_else(|_| PathBuf::from(source));
    Some(format!(
        "{}|{}|{}",
        canonical.to_string_lossy(),
        group,
        repo.unwrap_or("")
    ))
}

fn parsed_rules_json(text: &str) -> Value {
    let rules = Rule::parse(text);
    let mut rows = Vec::new();
    for rule in rules {
        let who = match rule.who {
            rngit::server::Who::Everyone => "all".to_string(),
            rngit::server::Who::Nobody => "none".to_string(),
            rngit::server::Who::Identity(hash) => hex::encode(hash),
        };
        let perms: Vec<&str> = rule.perms.into_iter().map(perm_word).collect();
        rows.push(json!({ "perms": perms, "who": who }));
    }
    Value::Array(rows)
}

fn remote_refs_json(refs: &RemoteRefs) -> Value {
    let rows: Vec<Value> = refs
        .refs
        .iter()
        .map(|(sha, name)| json!({ "name": name, "target": sha.to_string() }))
        .collect();
    json!({ "head": refs.head, "refs": rows })
}

fn release_summary_json(r: &ReleaseSummary) -> Value {
    json!({
        "tag": r.tag,
        "hash": r.hash,
        "created": r.created,
        "status": r.status,
        "created_by": r.created_by,
        "preview": r.preview,
        "format": r.format,
        "artifacts": r.artifacts,
    })
}

fn release_detail_json(r: &ReleaseDetail) -> Value {
    json!({
        "tag": r.tag,
        "hash": r.hash,
        "created": r.created,
        "status": r.status,
        "created_by": r.created_by,
        "notes": r.notes,
        "notes_format": r.notes_format,
        "artifacts": r.artifacts.iter().map(|a| json!({ "name": a.name, "size": a.size })).collect::<Vec<_>>(),
    })
}

fn work_summary_json(w: &WorkSummary) -> Value {
    json!({
        "id": w.id,
        "title": w.title,
        "created": w.created,
        "edited": w.edited,
        "author": w.author,
        "format": w.format,
        "comments": w.comments,
    })
}

fn work_list_json(list: &WorkList) -> Value {
    json!({
        "active": list.active.iter().map(work_summary_json).collect::<Vec<_>>(),
        "completed": list.completed.iter().map(work_summary_json).collect::<Vec<_>>(),
        "proposed": list.proposed.iter().map(work_summary_json).collect::<Vec<_>>(),
    })
}

fn rmpv_to_json(value: &rmpv::Value) -> Value {
    use rmpv::Value as V;
    match value {
        V::Nil | V::Ext(_, _) => Value::Null,
        V::Boolean(b) => Value::Bool(*b),
        V::Integer(i) => i.as_i64().map_or_else(|| json!(i.to_string()), Value::from),
        V::F32(f) => serde_json::Number::from_f64(f64::from(*f)).map_or(Value::Null, Value::Number),
        V::F64(f) => serde_json::Number::from_f64(*f).map_or(Value::Null, Value::Number),
        V::String(s) => Value::String(s.as_str().unwrap_or_default().to_string()),
        V::Binary(b) => Value::String(hex::encode(b)),
        V::Array(items) => Value::Array(items.iter().map(rmpv_to_json).collect()),
        V::Map(entries) => {
            let mut obj = serde_json::Map::new();
            for (k, v) in entries {
                let key = match k {
                    V::String(s) => s.as_str().unwrap_or_default().to_string(),
                    other => rmpv_to_json(other).to_string(),
                };
                obj.insert(key, rmpv_to_json(v));
            }
            Value::Object(obj)
        }
    }
}

fn work_doc_json(doc: &WorkDoc) -> Value {
    json!({
        "id": doc.id,
        "scope": doc.scope,
        "title": doc.title,
        "content": doc.content,
        "format": doc.format,
        "author": doc.author,
        "created": doc.created,
        "edited": doc.edited,
        "verified": doc.verified,
        "comments": doc.comments.iter().map(rmpv_to_json).collect::<Vec<_>>(),
    })
}

fn push_report_json(report: &PushReport) -> Value {
    json!({
        "pushed": report.pushed,
        "up_to_date": report.up_to_date,
        "rejected": report.rejected,
        "deleted": report.deleted,
    })
}

/// Wait for a current path before request/connect. Without this, a cached
/// identity with an expired path lets rsReticulum resolve the destination and
/// fall back to `PATHFINDER_M` hops, turning link establishment into a ~13
/// minute wait instead of requesting a path.
trait RngitPathGate: Send + Sync {
    fn ensure_path(&self, destination: [u8; 16])
    -> impl Future<Output = Result<(), String>> + Send;
}

struct ReticulumPathGate(ReticulumHandle);

impl RngitPathGate for ReticulumPathGate {
    fn ensure_path(
        &self,
        destination: [u8; 16],
    ) -> impl Future<Output = Result<(), String>> + Send {
        let runtime = self.0.clone();
        async move {
            runtime
                .await_path(destination, PATH_WAIT_TIMEOUT)
                .await
                .map_err(|error| format!("no path to the node: {error}"))
        }
    }
}

struct RngitTransport<T, G> {
    inner: T,
    path_gate: G,
    destination: [u8; 16],
}

impl<T: rngit::Transport, G: RngitPathGate> rngit::Transport for RngitTransport<T, G> {
    async fn request(&self, path: &str, data: Vec<u8>) -> Result<rngit::Response, rngit::Error> {
        self.path_gate
            .ensure_path(self.destination)
            .await
            .map_err(rngit::Error::Transport)?;
        self.inner.request(path, data).await
    }
}

impl RngitTransport<RnsTransport, ReticulumPathGate> {
    async fn disconnect(&self) {
        self.inner.disconnect().await;
    }
}

type RngitClient = Client<RngitTransport<RnsTransport, ReticulumPathGate>>;

fn client_for(
    runtime: &ReticulumHandle,
    identity: &Identity,
    destination: [u8; 16],
) -> RngitClient {
    Client::new(RngitTransport {
        inner: RnsTransport::new(runtime.clone(), identity.clone(), destination)
            .with_request_timeout(REQUEST_TIMEOUT),
        path_gate: ReticulumPathGate(runtime.clone()),
        destination,
    })
}

async fn disconnect_client(client: &RngitClient) {
    client.transport().disconnect().await;
}

fn err_code(err: &rngit::Error) -> String {
    match err {
        rngit::Error::InvalidInput(_) => "invalid_input".into(),
        rngit::Error::NonFastForward => "non_fast_forward".into(),
        rngit::Error::Verify(message) => format!("verification_failed: {message}"),
        rngit::Error::Remote { status, message } => format!("node_{status}: {message}"),
        other => other.to_string(),
    }
}

fn scope_from_str(raw: Option<&str>) -> Result<WorkScope, String> {
    match raw.map(str::trim) {
        None | Some("" | "active") => Ok(WorkScope::Active),
        Some("completed") => Ok(WorkScope::Completed),
        Some("proposed") => Ok(WorkScope::Proposed),
        Some("all") => Ok(WorkScope::All),
        Some(_) => Err("invalid_scope".into()),
    }
}

fn json_err(error: impl Into<String>) -> Value {
    json!({ "ok": false, "error": error.into() })
}

impl RngitManager {
    pub fn new(storage_dir: PathBuf, event_tx: broadcast::Sender<String>) -> Self {
        let state = load_persisted(&storage_dir).unwrap_or_default();
        let host_content_source =
            state
                .host
                .content_source
                .as_ref()
                .map(|path| HostContentSource {
                    runtime_path: PathBuf::from(path),
                    _capability: None,
                });
        Self {
            storage_dir,
            state: Mutex::new(state),
            jobs: Mutex::new(HashMap::new()),
            job_order: Mutex::new(Vec::new()),
            job_aborts: Mutex::new(HashMap::new()),
            discovering: AtomicBool::new(false),
            discover_until_ms: AtomicU64::new(0),
            discover_generation: AtomicU64::new(0),
            discover_task: Mutex::new(None),
            host_runtime: Mutex::new(None),
            host_lifecycle: Mutex::new(()),
            host_generation: AtomicU64::new(0),
            host_view: Mutex::new(HostView {
                destination_hash: None,
                started_at_ms: None,
                last_error: None,
            }),
            host_content_source: Mutex::new(host_content_source),
            owner_node_cache: Mutex::new(None),
            activity: Arc::new(std::sync::Mutex::new(VecDeque::new())),
            seq: AtomicU64::new(0),
            event_tx,
        }
    }

    #[allow(clippy::needless_pass_by_value)]
    fn emit(&self, event_type: &str, payload: Value) {
        let msg = json!({ "type": event_type, "payload": payload });
        let _ = self.event_tx.send(msg.to_string());
    }

    fn next_id(&self, prefix: &str) -> String {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{}-{seq}", now_ms())
    }

    fn push_activity(&self, path: &str, peer: Option<[u8; 16]>, status: u8) {
        let entry = RngitActivity {
            at_ms: now_ms(),
            path: path.chars().take(64).collect(),
            peer_hash: peer.map(hex::encode),
            status,
        };
        if let Ok(mut activity) = self.activity.lock() {
            if activity.len() >= MAX_ACTIVITY {
                activity.pop_front();
            }
            activity.push_back(entry.clone());
        }
        self.emit("rngit.host.activity", json!({ "activity": entry }));
    }

    fn activity_snapshot(&self, limit: usize) -> Vec<RngitActivity> {
        let limit = limit.clamp(1, MAX_ACTIVITY);
        self.activity
            .lock()
            .map(|activity| {
                let skip = activity.len().saturating_sub(limit);
                activity.iter().skip(skip).cloned().collect()
            })
            .unwrap_or_default()
    }

    async fn record_host_error(&self, error: Option<String>) {
        self.host_view.lock().await.last_error = error;
    }

    async fn host_status_json(
        &self,
        settings: &RngitHostSettings,
        identity_hash: Option<String>,
    ) -> Value {
        let runtime = self.host_runtime.lock().await;
        let running = runtime.is_some();
        let view = self.host_view.lock().await;
        json!({
            "enabled": settings.enabled,
            "running": running,
            "content_source": settings.content_source,
            "display_name": settings.display_name,
            "default_rules": settings.default_rules,
            "prune_synced": settings.prune_synced,
            "autostart": settings.autostart,
            "destination_hash": view.destination_hash,
            "started_at_ms": view.started_at_ms,
            "last_error": view.last_error,
            "identity_hash": identity_hash,
        })
    }

    async fn owner_node(
        &self,
        runtime: Option<&(ReticulumHandle, Identity)>,
        settings: &RngitHostSettings,
    ) -> Result<Arc<Node>, String> {
        if runtime.is_some()
            && let Some(running) = self.host_runtime.lock().await.as_ref()
        {
            return Ok(Arc::clone(&running.node));
        }
        let root = self.host_runtime_root(settings).await?;
        {
            let cache = self.owner_node_cache.lock().await;
            if let Some(cached) = cache.as_ref()
                && cached.root == root
            {
                return Ok(Arc::clone(&cached.node));
            }
        }
        let mut node = Node::new(root.clone());
        node.default_rules = Rule::parse(&settings.default_rules);
        node.prune_synced = settings.prune_synced;
        if let Some((rt, identity)) = runtime {
            let host_identity = load_or_create_host_identity(&self.storage_dir)?;
            let _ = identity;
            node.upstream = Some(rngit::serve::upstream(
                rt.clone(),
                host_identity,
                Limits::default(),
            ));
        }
        let node = Arc::new(node);
        *self.owner_node_cache.lock().await = Some(OwnerNodeCache {
            root,
            node: Arc::clone(&node),
        });
        Ok(node)
    }

    async fn host_runtime_root(&self, settings: &RngitHostSettings) -> Result<PathBuf, String> {
        if let Some(source) = self.host_content_source.lock().await.as_ref()
            && source.runtime_path.is_dir()
        {
            return Ok(source.runtime_path.clone());
        }
        let source = settings
            .content_source
            .clone()
            .ok_or_else(|| "content_source_required".to_string())?;
        let root = PathBuf::from(&source);
        if !root.is_dir() {
            return Err("content_source_invalid".into());
        }
        Ok(root)
    }

    async fn start_host(
        self: &Arc<Self>,
        runtime: ReticulumHandle,
        settings: RngitHostSettings,
    ) -> Result<(), String> {
        let root = self.host_runtime_root(&settings).await?;
        let generation = self.host_generation.fetch_add(1, Ordering::SeqCst) + 1;
        // Replace any existing destination before registering a new one under
        // the same identity/aspect (settings change restart).
        let old = self.host_runtime.lock().await.take();
        if let Some(old) = old {
            for task in old.tasks {
                task.abort();
            }
            let _ = old.registered.close().await;
        }
        let identity = load_or_create_host_identity(&self.storage_dir)?;
        let mut node = Node::new(root.clone());
        node.default_rules = Rule::parse(&settings.default_rules);
        node.prune_synced = settings.prune_synced;
        node.upstream = Some(rngit::serve::upstream(
            runtime.clone(),
            identity.clone(),
            Limits::default(),
        ));
        let node = Arc::new(node);
        *self.owner_node_cache.lock().await = Some(OwnerNodeCache {
            root,
            node: Arc::clone(&node),
        });
        let activity = {
            let manager = Arc::clone(self);
            Arc::new(move |path: &str, peer: Option<[u8; 16]>, status: u8| {
                manager.push_activity(path, peer, status);
            })
        };
        let app_data = settings
            .display_name
            .as_ref()
            .map(|name| name.as_bytes().to_vec());
        let registered = rngit::serve::serve(
            &runtime,
            identity,
            Arc::clone(&node),
            app_data,
            Some(activity),
        )
        .await
        .map_err(|e| e.to_string())?;
        if self.host_generation.load(Ordering::SeqCst) != generation {
            let _ = registered.close().await;
            return Err("host_start_superseded".into());
        }
        let destination_hash = hex::encode(registered.handle.destination_hash());
        let announce_handle = registered.handle.clone();
        let announce_task = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            loop {
                let _ = announce_handle
                    .announce(rns_runtime::link_manager::DestinationAnnounceOptions::default())
                    .await;
                tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
            }
        });
        let mirror_task = rngit::serve::keep_mirrors(
            Arc::clone(&node),
            Duration::from_secs(3600),
            Duration::from_secs(24 * 3600),
        );
        {
            let mut runtime_slot = self.host_runtime.lock().await;
            *runtime_slot = Some(HostRuntime {
                node,
                registered,
                tasks: vec![announce_task, mirror_task],
            });
        }
        {
            let mut view = self.host_view.lock().await;
            view.destination_hash = Some(destination_hash.clone());
            view.started_at_ms = Some(now_ms());
            view.last_error = None;
        }
        self.emit(
            "rngit.host.started",
            json!({ "destination_hash": destination_hash, "display_name": settings.display_name }),
        );
        Ok(())
    }

    async fn stop_host(&self, emit_event: bool) {
        self.host_generation.fetch_add(1, Ordering::SeqCst);
        let old = self.host_runtime.lock().await.take();
        let had_runtime = old.is_some();
        if let Some(runtime) = old {
            for task in runtime.tasks {
                task.abort();
            }
            let _ = runtime.registered.close().await;
        }
        {
            let mut view = self.host_view.lock().await;
            view.destination_hash = None;
            view.started_at_ms = None;
        }
        if had_runtime && emit_event {
            self.emit("rngit.host.stopped", json!({}));
        }
        *self.owner_node_cache.lock().await = None;
    }

    pub async fn abort_live_work_for_detach(&self) {
        {
            let mut task_slot = self.discover_task.lock().await;
            self.discover_generation.fetch_add(1, Ordering::SeqCst);
            if let Some(task) = task_slot.take() {
                task.abort();
            }
            self.discovering.store(false, Ordering::SeqCst);
            self.discover_until_ms.store(0, Ordering::SeqCst);
        }
        let snapshots = {
            let mut jobs = self.jobs.lock().await;
            let mut aborts = self.job_aborts.lock().await;
            let mut out = Vec::new();
            for job in jobs.values_mut() {
                if job.state != "running" && job.state != "queued" {
                    continue;
                }
                if job.cancel_blocked {
                    continue;
                }
                job.state = "failed".into();
                job.phase = "failed".into();
                job.error = Some("not_live".into());
                job.updated_at_ms = now_ms();
                if let Some(abort) = aborts.remove(&job.id) {
                    abort.abort();
                }
                out.push(job.to_json());
            }
            out
        };
        for snapshot in snapshots {
            self.emit("rngit.job", snapshot);
        }
    }

    /// Stop serving without changing settings (e.g. before detaching live).
    pub async fn stop_host_for_detach(&self) {
        self.stop_host(false).await;
    }
}

#[cfg(feature = "rns-stack")]
impl StackHandle {
    pub(crate) fn live_rngit_parts(&self) -> Option<(ReticulumHandle, Identity)> {
        self.live_opt()
            .map(|live| (live.rngit_runtime(), live.rngit_identity()))
    }

    fn require_rngit_live(&self) -> Result<(ReticulumHandle, Identity), String> {
        self.live_rngit_parts()
            .ok_or_else(|| "not_live".to_string())
    }

    async fn remember_recent(&self, url: &str) {
        let mut state = self.rngit.state.lock().await;
        state.recent.retain(|r| r.url != url);
        state.recent.insert(
            0,
            RngitRecentRepo {
                url: url.to_string(),
                last_opened_ms: now_ms(),
            },
        );
        state.recent.truncate(50);
        if let Err(error) = save_persisted(&self.storage_dir, &state) {
            tracing::warn!(%error, "rngit recent persist failed");
        }
    }

    pub(crate) async fn rngit_status(&self) -> Value {
        let state = self.rngit.state.lock().await.clone();
        let live = self.live_rngit_parts();
        let identity_hash = live.as_ref().map(|(_, id)| hex::encode(id.hash));
        let host_identity = load_or_create_host_identity(&self.storage_dir)
            .ok()
            .map(|id| hex::encode(id.hash));
        let host = {
            let runtime = self.rngit.host_runtime.lock().await;
            let view = self.rngit.host_view.lock().await;
            json!({
                "enabled": state.host.enabled,
                "running": runtime.is_some(),
                "content_source": state.host.content_source,
                "display_name": state.host.display_name,
                "default_rules": state.host.default_rules,
                "prune_synced": state.host.prune_synced,
                "autostart": state.host.autostart,
                "destination_hash": view.destination_hash,
                "started_at_ms": view.started_at_ms,
                "last_error": view.last_error,
                "identity_hash": host_identity,
            })
        };
        let active_jobs = self
            .rngit
            .jobs
            .lock()
            .await
            .values()
            .filter(|j| j.state == "running" || j.state == "queued")
            .count();
        json!({
            "ok": true,
            "available": true,
            "live": live.is_some(),
            "identity_hash": identity_hash,
            "discovering": self.rngit.discovering.load(Ordering::Relaxed),
            "active_jobs": active_jobs,
            "host": host,
        })
    }

    pub(crate) async fn rngit_start_discover(self: &Arc<Self>, seconds: u64) -> Value {
        let Ok((runtime, _)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let seconds = seconds.clamp(5, 120);
        let mut task_slot = self.rngit.discover_task.lock().await;
        if self.rngit.discovering.load(Ordering::SeqCst) {
            let deadline = self.rngit.discover_until_ms.load(Ordering::SeqCst);
            return json!({ "ok": true, "discovering_until_ms": deadline });
        }
        let deadline = now_ms().saturating_add(seconds * 1000);
        let generation = self
            .rngit
            .discover_generation
            .fetch_add(1, Ordering::SeqCst)
            + 1;
        self.rngit.discovering.store(true, Ordering::SeqCst);
        self.rngit
            .discover_until_ms
            .store(deadline, Ordering::SeqCst);
        let manager = Arc::clone(&self.rngit);
        let task = tokio::spawn(async move {
            let result = rngit::discovery::discover(&runtime, Duration::from_secs(seconds)).await;
            let mut updates = Vec::new();
            match result {
                Ok(nodes) => {
                    let mut state = manager.state.lock().await;
                    for node in nodes {
                        let hash = hex::encode(node.destination);
                        let name = node.name.clone();
                        let seen = now_ms();
                        if let Some(existing) =
                            state.nodes.iter_mut().find(|n| n.destination_hash == hash)
                        {
                            if name.is_some() {
                                existing.display_name = name.clone();
                            }
                            existing.last_seen_ms = seen;
                            if existing.source.is_empty() {
                                existing.source = "discover".into();
                            }
                        } else {
                            state.nodes.push(RngitNodeRecord {
                                destination_hash: hash.clone(),
                                display_name: name.clone(),
                                last_seen_ms: seen,
                                saved: false,
                                source: "discover".into(),
                            });
                            cap_nodes(&mut state.nodes);
                        }
                        updates.push(json!({
                            "destination_hash": hash,
                            "display_name": name,
                            "last_seen_ms": seen,
                        }));
                    }
                    if let Err(error) = save_persisted(&manager.storage_dir, &state) {
                        tracing::warn!(%error, "rngit discovery persist failed");
                    }
                }
                Err(error) => {
                    tracing::debug!(%error, "rngit discovery failed");
                }
            }
            for row in &updates {
                manager.emit("rngit.discovery", json!({ "node": row }));
            }
            if manager.discover_generation.load(Ordering::SeqCst) == generation {
                manager.discovering.store(false, Ordering::SeqCst);
                manager.discover_until_ms.store(0, Ordering::SeqCst);
                manager.emit("rngit.nodes_updated", json!({}));
            }
        });
        *task_slot = Some(task);
        json!({ "ok": true, "discovering_until_ms": deadline })
    }

    pub(crate) async fn rngit_stop_discover(&self) -> Value {
        let mut task_slot = self.rngit.discover_task.lock().await;
        self.rngit
            .discover_generation
            .fetch_add(1, Ordering::SeqCst);
        if let Some(task) = task_slot.take() {
            task.abort();
        }
        self.rngit.discovering.store(false, Ordering::SeqCst);
        self.rngit.discover_until_ms.store(0, Ordering::SeqCst);
        json!({ "ok": true })
    }

    pub(crate) async fn rngit_list_nodes(&self, saved_only: bool) -> Value {
        let state = self.rngit.state.lock().await;
        let nodes: Vec<Value> = state
            .nodes
            .iter()
            .filter(|n| !saved_only || n.saved)
            .map(|n| {
                json!({
                    "destination_hash": n.destination_hash,
                    "display_name": n.display_name,
                    "last_seen_ms": n.last_seen_ms,
                    "saved": n.saved,
                    "source": n.source,
                })
            })
            .collect();
        json!({ "ok": true, "nodes": nodes })
    }

    pub(crate) async fn rngit_save_node(
        &self,
        destination_hash: &str,
        display_name: Option<String>,
    ) -> Value {
        let Ok(hash_bytes) = parse_identity_hex(destination_hash) else {
            return json_err("invalid_identity_hash");
        };
        let hash = hex::encode(hash_bytes);
        let name = match display_name {
            Some(raw) => match validate_display_name(&raw) {
                Ok(v) => v,
                Err(error) => return json_err(error),
            },
            None => None,
        };
        let mut guard = self.rngit.state.lock().await;
        let mut next = guard.clone();
        let node =
            if let Some(existing) = next.nodes.iter_mut().find(|n| n.destination_hash == hash) {
                existing.saved = true;
                if name.is_some() {
                    existing.display_name = name;
                }
                existing.last_seen_ms = now_ms();
                existing.clone()
            } else {
                let node = RngitNodeRecord {
                    destination_hash: hash,
                    display_name: name,
                    last_seen_ms: now_ms(),
                    saved: true,
                    source: "manual".into(),
                };
                next.nodes.push(node.clone());
                node
            };
        if let Err(error) = save_persisted(&self.storage_dir, &next) {
            return json_err(error);
        }
        *guard = next;
        drop(guard);
        self.rngit.emit("rngit.nodes_updated", json!({}));
        json!({ "ok": true, "node": node })
    }

    pub(crate) async fn rngit_delete_node(&self, destination_hash: &str) -> Value {
        let Ok(hash_bytes) = parse_identity_hex(destination_hash) else {
            return json_err("invalid_identity_hash");
        };
        let hash = hex::encode(hash_bytes);
        let mut guard = self.rngit.state.lock().await;
        let mut next = guard.clone();
        if let Some(node) = next.nodes.iter_mut().find(|n| n.destination_hash == hash) {
            if node.source == "discover" {
                node.saved = false;
            } else {
                next.nodes.retain(|n| n.destination_hash != hash);
            }
        }
        if let Err(error) = save_persisted(&self.storage_dir, &next) {
            return json_err(error);
        }
        *guard = next;
        drop(guard);
        self.rngit.emit("rngit.nodes_updated", json!({}));
        json!({ "ok": true })
    }

    pub(crate) async fn rngit_refs(&self, url: &str) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        self.remember_recent(url).await;
        let client = client_for(&runtime, &identity, repo.destination);
        let result = client.list(&repo, false).await;
        disconnect_client(&client).await;
        match result {
            Ok(refs) => {
                let mut out = remote_refs_json(&refs);
                if let Some(obj) = out.as_object_mut() {
                    obj.insert("ok".into(), Value::Bool(true));
                }
                out
            }
            Err(error) => json_err(err_code(&error)),
        }
    }

    pub(crate) async fn rngit_releases_list(&self, url: &str) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let client = client_for(&runtime, &identity, repo.destination);
        let result = client.releases(&repo).await;
        disconnect_client(&client).await;
        match result {
            Ok(list) => json!({
                "ok": true,
                "latest": list.latest,
                "releases": list.releases.iter().map(release_summary_json).collect::<Vec<_>>(),
            }),
            Err(error) => json_err(err_code(&error)),
        }
    }

    pub(crate) async fn rngit_release_detail(&self, url: &str, tag: &str) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let client = client_for(&runtime, &identity, repo.destination);
        let result = client.release(&repo, tag).await;
        disconnect_client(&client).await;
        match result {
            Ok(detail) => json!({ "ok": true, "release": release_detail_json(&detail) }),
            Err(error) => json_err(err_code(&error)),
        }
    }

    pub(crate) async fn rngit_work_list(&self, url: &str, scope_raw: Option<&str>) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok(scope) = scope_from_str(scope_raw) else {
            return json_err("invalid_scope");
        };
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let client = client_for(&runtime, &identity, repo.destination);
        let result = client.work_list(&repo, scope).await;
        disconnect_client(&client).await;
        match result {
            Ok(list) => {
                let lists = work_list_json(&list);
                let mut out = lists;
                if let Some(obj) = out.as_object_mut() {
                    obj.insert("ok".into(), Value::Bool(true));
                }
                out
            }
            Err(error) => json_err(err_code(&error)),
        }
    }

    pub(crate) async fn rngit_work_view(
        &self,
        url: &str,
        id: u64,
        scope_raw: Option<&str>,
    ) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok(scope) = scope_from_str(scope_raw) else {
            return json_err("invalid_scope");
        };
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let client = client_for(&runtime, &identity, repo.destination);
        let result = client.work_view(&repo, id, scope).await;
        disconnect_client(&client).await;
        match result {
            Ok(doc) => json!({ "ok": true, "doc": work_doc_json(&doc) }),
            Err(error) => json_err(err_code(&error)),
        }
    }

    pub(crate) async fn rngit_perms(
        &self,
        url: &str,
        group_level: bool,
        content: Option<&str>,
    ) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        if let Some(text) = content
            && let Err(error) = validate_rules_text(text)
        {
            return json_err(error);
        }
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let client = client_for(&runtime, &identity, repo.destination);
        if let Some(text) = content {
            let result = if group_level {
                client.set_group_perms(&repo.group, text).await
            } else {
                client.set_repo_perms(&repo, text).await
            };
            disconnect_client(&client).await;
            return match result {
                Ok(()) => json!({ "ok": true }),
                Err(error) => json_err(err_code(&error)),
            };
        }
        let read_result = if group_level {
            client.group_perms(&repo.group).await
        } else {
            client.repo_perms(&repo).await
        };
        disconnect_client(&client).await;
        match read_result {
            Ok(text) => json!({ "ok": true, "content": text, "parsed": parsed_rules_json(&text) }),
            Err(error) => json_err(err_code(&error)),
        }
    }

    async fn run_client_write<F, Fut>(&self, work: F) -> Value
    where
        F: FnOnce(ReticulumHandle, Identity) -> Fut,
        Fut: std::future::Future<Output = Result<Value, rngit::Error>>,
    {
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        match work(runtime, identity).await {
            Ok(value) => {
                let mut obj = value;
                if let Some(map) = obj.as_object_mut() {
                    map.insert("ok".into(), Value::Bool(true));
                }
                obj
            }
            Err(error) => json_err(err_code(&error)),
        }
    }

    pub(crate) async fn rngit_work_create(
        &self,
        url: &str,
        propose: bool,
        title: &str,
        text: &str,
    ) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        if text.len() > MAX_WORK_TEXT_BYTES || title.chars().count() > 200 {
            return json_err("work_text_too_long");
        }
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let title = title.to_string();
        let text = text.to_string();
        let result = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            let runtime_local = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())?;
            runtime_local.block_on(async move {
                let client = client_for(&runtime, &identity, repo.destination);
                let signer = IdentitySigner(&identity);
                let kind = if propose {
                    WorkKind::Propose
                } else {
                    WorkKind::Create
                };
                let result = client
                    .work_create(&repo, &signer, kind, &title, &text, "markdown")
                    .await;
                disconnect_client(&client).await;
                result
                    .map(|(id, scope)| json!({ "id": id, "scope": scope }))
                    .map_err(|e| err_code(&e))
            })
        })
        .await;
        match result {
            Ok(Ok(mut value)) => {
                if let Some(map) = value.as_object_mut() {
                    map.insert("ok".into(), Value::Bool(true));
                }
                value
            }
            Ok(Err(error)) => json_err(error),
            Err(error) => json_err(error.to_string()),
        }
    }

    pub(crate) async fn rngit_work_comment(
        &self,
        url: &str,
        id: u64,
        scope_raw: Option<&str>,
        text: &str,
    ) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok(scope) = scope_from_str(scope_raw) else {
            return json_err("invalid_scope");
        };
        if text.len() > MAX_WORK_TEXT_BYTES {
            return json_err("work_text_too_long");
        }
        self.run_client_write(|runtime, identity| async move {
            let client = client_for(&runtime, &identity, repo.destination);
            let result = client
                .work_comment(&repo, id, scope, text, "markdown")
                .await;
            disconnect_client(&client).await;
            result.map(|comment_id| json!({ "id": comment_id }))
        })
        .await
    }

    pub(crate) async fn rngit_work_edit(
        &self,
        url: &str,
        id: u64,
        scope_raw: Option<&str>,
        title: &str,
        text: &str,
    ) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok(scope) = scope_from_str(scope_raw) else {
            return json_err("invalid_scope");
        };
        if text.len() > MAX_WORK_TEXT_BYTES || title.chars().count() > 200 {
            return json_err("work_text_too_long");
        }
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let title = title.to_string();
        let text = text.to_string();
        let result = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            let runtime_local = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())?;
            runtime_local.block_on(async move {
                let client = client_for(&runtime, &identity, repo.destination);
                let signer = IdentitySigner(&identity);
                let result = client
                    .work_edit(&repo, &signer, id, scope, &title, &text)
                    .await;
                disconnect_client(&client).await;
                result
                    .map(|()| json!({ "id": id }))
                    .map_err(|e| err_code(&e))
            })
        })
        .await;
        match result {
            Ok(Ok(mut value)) => {
                if let Some(map) = value.as_object_mut() {
                    map.insert("ok".into(), Value::Bool(true));
                }
                value
            }
            Ok(Err(error)) => json_err(error),
            Err(error) => json_err(error.to_string()),
        }
    }

    pub(crate) async fn rngit_work_move(&self, url: &str, id: u64, complete: bool) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        self.run_client_write(|runtime, identity| async move {
            let client = client_for(&runtime, &identity, repo.destination);
            let result = if complete {
                client.work_complete(&repo, id).await
            } else {
                client.work_activate(&repo, id).await
            };
            disconnect_client(&client).await;
            result.map(|(id, scope)| json!({ "id": id, "scope": scope }))
        })
        .await
    }

    pub(crate) async fn rngit_work_delete(
        &self,
        url: &str,
        id: u64,
        scope_raw: Option<&str>,
    ) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let Ok(scope) = scope_from_str(scope_raw) else {
            return json_err("invalid_scope");
        };
        self.run_client_write(|runtime, identity| async move {
            let client = client_for(&runtime, &identity, repo.destination);
            let result = client.work_delete(&repo, id, scope).await;
            disconnect_client(&client).await;
            result.map(|()| json!({ "id": id }))
        })
        .await
    }

    pub(crate) async fn rngit_repo_mutation(
        &self,
        operation: &str,
        url: &str,
        source: Option<&str>,
        ref_name: Option<&str>,
    ) -> Value {
        let Ok(repo) = parse_repo_url(url) else {
            return json_err("invalid_url");
        };
        let op = operation.to_string();
        let source = match reject_overlong_url(source.unwrap_or_default()) {
            Ok(value) => value,
            Err(error) => return json_err(error),
        };
        let ref_name = match reject_overlong_ref(ref_name.unwrap_or_default()) {
            Ok(value) => value,
            Err(error) => return json_err(error),
        };
        self.run_client_write(move |runtime, identity| async move {
            let client = client_for(&runtime, &identity, repo.destination);
            let result = match op.as_str() {
                "create" => client.create(&repo).await,
                "fork" => client.fork(&repo, &source).await,
                "mirror" => client.mirror(&repo, &source).await,
                "sync" => client.sync(&repo).await,
                "delete_ref" => client.delete_ref(&repo, &ref_name).await,
                "release_delete" => client.delete_release(&repo, &ref_name).await,
                "release_latest" => client.set_latest_release(&repo, &ref_name).await,
                _ => Err(rngit::Error::InvalidInput("unknown operation".into())),
            };
            disconnect_client(&client).await;
            result.map(|()| json!({}))
        })
        .await
    }

    pub(crate) async fn rngit_repos_list(&self) -> Value {
        let state = self.rngit.state.lock().await.clone();
        let local: Vec<Value> = state.local_repos.iter().map(|r| json!(r)).collect();
        let recent: Vec<Value> = state.recent.iter().map(|r| json!(r)).collect();
        json!({ "ok": true, "local": local, "recent": recent })
    }

    pub(crate) async fn rngit_local(
        &self,
        repo_id: &str,
        op: &str,
        query_path: &str,
        ref_name: &str,
        skip: usize,
        limit: usize,
    ) -> Value {
        let state = self.rngit.state.lock().await.clone();
        let Some(repo) = state.local_repos.iter().find(|r| r.id == repo_id).cloned() else {
            return json_err("local_repo_not_found");
        };
        let dir = PathBuf::from(&repo.path);
        if !dir.is_dir() {
            return json_err("local_repo_missing");
        }
        match op {
            "log" => {
                let limit = limit.clamp(1, MAX_LOG_LIMIT);
                if skip > rngit::local::MAX_SKIP {
                    return json!({
                        "ok": true,
                        "commits": [],
                        "has_more": false,
                        "history_limit_reached": true,
                    });
                }
                match rngit::local::log_page(&dir, ref_name, skip, limit) {
                    Ok((commits, has_more)) => {
                        let reached_limit =
                            skip.saturating_add(commits.len()) > rngit::local::MAX_SKIP;
                        json!({
                            "ok": true,
                            "commits": commits.iter().map(|c| json!({
                                "id": c.id.to_string(),
                                "short_id": c.id.to_string().chars().take(12).collect::<String>(),
                                "author": c.author,
                                "time": c.time,
                                "subject": c.subject,
                            })).collect::<Vec<_>>(),
                            "has_more": has_more && !reached_limit,
                            "history_limit_reached": reached_limit,
                        })
                    }
                    Err(error) => json_err(err_code(&error)),
                }
            }
            "commit" => match rngit::local::commit(&dir, ref_name) {
                Ok(c) => json!({
                    "ok": true,
                    "commit": {
                        "id": c.info.id.to_string(),
                        "subject": c.info.subject,
                        "author": c.info.author,
                        "email": c.email,
                        "time": c.info.time,
                        "message": c.message,
                        "parents": c.parents.iter().map(ToString::to_string).collect::<Vec<_>>(),
                        "changes": c.changes.iter().map(|ch| json!({
                            "path": ch.path,
                            "kind": format!("{:?}", ch.kind).to_lowercase(),
                        })).collect::<Vec<_>>(),
                        "more_changes": c.more_changes,
                    }
                }),
                Err(error) => json_err(err_code(&error)),
            },
            "tree" => match rngit::local::tree(&dir, ref_name, query_path) {
                Ok(entries) => json!({
                    "ok": true,
                    "entries": entries.iter().map(|e| json!({
                        "name": e.name,
                        "kind": match e.kind {
                            rngit::local::EntryKind::Dir => "dir",
                            rngit::local::EntryKind::File => "file",
                            rngit::local::EntryKind::Link => "link",
                            rngit::local::EntryKind::Submodule => "submodule",
                        },
                        "size": e.size,
                    })).collect::<Vec<_>>(),
                }),
                Err(error) => json_err(err_code(&error)),
            },
            "file" => {
                match rngit::local::file(&dir, ref_name, query_path, LOCAL_FILE_PREVIEW_MAX) {
                    Ok(file) => json!({
                        "ok": true,
                        "size": file.size,
                        "text": file.text,
                        "truncated": file.truncated,
                        "kind": if file.text.is_some() { "text" } else { "binary" },
                    }),
                    Err(error) => json_err(err_code(&error)),
                }
            }
            _ => json_err("invalid_local_operation"),
        }
    }

    pub(crate) async fn rngit_jobs_list(&self, active_only: bool) -> Value {
        let jobs = self.rngit.jobs.lock().await;
        let order = self.rngit.job_order.lock().await;
        let rows: Vec<Value> = order
            .iter()
            .filter_map(|id| jobs.get(id))
            .filter(|job| !active_only || job.state == "running" || job.state == "queued")
            .map(RngitJob::to_json)
            .collect();
        json!({ "ok": true, "jobs": rows })
    }

    pub(crate) async fn rngit_job_get(&self, job_id: &str) -> Value {
        let jobs = self.rngit.jobs.lock().await;
        match jobs.get(job_id) {
            Some(job) => json!({ "ok": true, "job": job.to_json() }),
            None => json_err("job_not_found"),
        }
    }

    async fn insert_job_record(&self, job: RngitJob) -> Result<(), String> {
        let id = job.id.clone();
        let mut evicted: Vec<String> = Vec::new();
        {
            let mut jobs = self.rngit.jobs.lock().await;
            let mut order = self.rngit.job_order.lock().await;
            while jobs.len() >= MAX_JOBS {
                let Some(pos) = order
                    .iter()
                    .rposition(|jid| jobs.get(jid).is_some_and(job_is_terminal))
                else {
                    return Err("job_limit_reached".into());
                };
                let old = order.remove(pos);
                jobs.remove(&old);
                evicted.push(old);
            }
            order.insert(0, id.clone());
            jobs.insert(id, job);
        }
        if !evicted.is_empty() {
            let mut aborts = self.rngit.job_aborts.lock().await;
            for old in evicted {
                aborts.remove(&old);
            }
        }
        Ok(())
    }

    /// Register a queued job, install its cancellation handle, expose it, then
    /// start its worker. The worker waits on a one-shot gate so cancellation
    /// and queued-to-running transitions are serialized with publication.
    async fn spawn_job<F>(self: &Arc<Self>, job: RngitJob, work: F) -> Value
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let job_id = job.id.clone();
        let queued = job.to_json();
        if let Err(error) = self.insert_job_record(job).await {
            return json_err(error);
        }
        let (start_tx, start_rx) = oneshot::channel::<()>();
        let handle = tokio::spawn(async move {
            if start_rx.await.is_err() {
                return;
            }
            work.await;
        });
        self.rngit
            .job_aborts
            .lock()
            .await
            .insert(job_id, handle.abort_handle());
        self.rngit.emit("rngit.job", queued.clone());
        let _ = start_tx.send(());
        json!({ "ok": true, "job": queued })
    }

    async fn begin_job(&self, job_id: &str, phase: &str, cancel_blocked: bool) -> bool {
        let snapshot = {
            let mut jobs = self.rngit.jobs.lock().await;
            let Some(job) = jobs.get_mut(job_id) else {
                return false;
            };
            if job.state != "queued" {
                return false;
            }
            job.state = "running".into();
            job.phase = phase.into();
            job.updated_at_ms = now_ms();
            job.cancel_blocked = cancel_blocked;
            job.to_json()
        };
        self.rngit.emit("rngit.job", snapshot);
        true
    }

    async fn update_job(&self, job_id: &str, apply: impl FnOnce(&mut RngitJob)) -> bool {
        let result = {
            let mut jobs = self.rngit.jobs.lock().await;
            let Some(job) = jobs.get_mut(job_id) else {
                return false;
            };
            if job_is_terminal(job) {
                return false;
            }
            apply(job);
            job.updated_at_ms = now_ms();
            let terminal = job_is_terminal(job);
            (job.to_json(), terminal)
        };
        let (snapshot, terminal) = result;
        if terminal {
            self.rngit.job_aborts.lock().await.remove(job_id);
        }
        self.rngit.emit("rngit.job", snapshot);
        true
    }

    async fn fail_job(&self, job_id: &str, error: String) {
        self.update_job(job_id, |job| {
            job.state = "failed".into();
            job.phase = "failed".into();
            job.error = Some(error);
        })
        .await;
    }

    async fn fail_job_with_result(&self, job_id: &str, error: String, result: Value) {
        self.update_job(job_id, |job| {
            job.state = "failed".into();
            job.phase = "failed".into();
            job.error = Some(error);
            job.result = Some(result);
        })
        .await;
    }

    async fn finish_job(&self, job_id: &str, result: Value) {
        self.update_job(job_id, |job| {
            job.state = "succeeded".into();
            job.phase = "done".into();
            job.result = Some(result);
        })
        .await;
    }

    pub(crate) async fn rngit_job_cancel(&self, job_id: &str) -> Value {
        let outcome = {
            let mut jobs = self.rngit.jobs.lock().await;
            let Some(job) = jobs.get_mut(job_id) else {
                return json_err("job_not_found");
            };
            if job.state != "running" && job.state != "queued" {
                return json!({ "ok": true, "cancelled": false });
            }
            if job.cancel_blocked {
                return json!({
                    "ok": false,
                    "error": "job_cancellation_unavailable",
                    "cancelled": false,
                });
            }
            job.state = "cancelled".into();
            job.phase = "cancelled".into();
            job.error = Some("cancelled".into());
            job.updated_at_ms = now_ms();
            Some(job.to_json())
        };
        let abort = self.rngit.job_aborts.lock().await.remove(job_id);
        if let Some(snapshot) = outcome {
            self.rngit.emit("rngit.job", snapshot);
        }
        if let Some(abort) = abort {
            abort.abort();
        }
        json!({ "ok": true, "cancelled": true })
    }

    pub(crate) async fn rngit_start_job(self: &Arc<Self>, kind: &str, body: &Value) -> Value {
        self.rngit_start_job_with_capability(kind, body, None).await
    }

    pub(crate) async fn rngit_start_job_with_capability(
        self: &Arc<Self>,
        kind: &str,
        body: &Value,
        capability: Option<ConsumedPathCapability>,
    ) -> Value {
        match kind {
            "clone" => Box::pin(self.rngit_start_clone(body, capability)).await,
            "update" => Box::pin(self.rngit_start_update(body)).await,
            "push_all" => Box::pin(self.rngit_start_push_all(body)).await,
            "release_download" => {
                Box::pin(self.rngit_start_release_download(body, capability)).await
            }
            _ => json_err("invalid_job_kind"),
        }
    }

    async fn rngit_start_clone(
        self: &Arc<Self>,
        body: &Value,
        capability: Option<ConsumedPathCapability>,
    ) -> Value {
        let url = body
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let Ok(repo) = parse_repo_url(&url) else {
            return json_err("invalid_url");
        };
        let parent = body
            .get("parent_dir")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        if parent.is_empty() || !Path::new(&parent).is_dir() {
            return json_err("invalid_parent_dir");
        }
        let name = body
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.strip_suffix(".git").unwrap_or(s).to_string())
            .unwrap_or_else(|| repo.repo.clone());
        let Ok(repo_file_name) = repo_dir_name(&name) else {
            return json_err("invalid_repo_name");
        };
        let target = PathBuf::from(&parent).join(&repo_file_name);
        if fs::symlink_metadata(&target).is_ok() {
            return json_err("clone_destination_exists");
        }
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let job_id = self.rngit.next_id("rngit-job");
        let job = RngitJob::new(job_id.clone(), "clone", url.clone());
        let stack = Arc::clone(self);
        let job_id_task = job_id.clone();
        let task_url = url.clone();
        let task_target = target.clone();
        let display_parent = capability
            .as_ref()
            .and_then(|cap| cap.canonical_path("parent_dir"));
        Box::pin(self.spawn_job(job, async move {
            let _capability = capability;
            if !stack.begin_job(&job_id_task, "connecting", false).await {
                return;
            }
            if fs::symlink_metadata(&task_target).is_ok() {
                stack
                    .fail_job(&job_id_task, "clone_destination_exists".into())
                    .await;
                return;
            }
            let target = task_target;
            let client = client_for(&runtime, &identity, repo.destination);
            stack
                .update_job(&job_id_task, |j| j.phase = "fetching".into())
                .await;
            let result = client.clone_into(&repo, &target).await;
            disconnect_client(&client).await;
            match result {
                Ok(refs) => {
                    stack
                        .update_job(&job_id_task, |j| {
                            j.phase = "writing".into();
                            j.cancel_blocked = true;
                        })
                        .await;
                    let path = display_parent
                        .map(|parent| {
                            target
                                .file_name()
                                .map_or(parent.clone(), |name| parent.join(name))
                        })
                        .map(|display| fs::canonicalize(&display).unwrap_or(display))
                        .unwrap_or_else(|| fs::canonicalize(&target).unwrap_or(target.clone()))
                        .to_string_lossy()
                        .into_owned();
                    let id = stack.rngit.next_id("rngit-repo");
                    let record = RngitLocalRepo {
                        id: id.clone(),
                        url: task_url.clone(),
                        label: format!("{}/{}", repo.group, repo.repo),
                        path: path.clone(),
                        kind: "clone".into(),
                        created_at_ms: now_ms(),
                        last_fetched_at_ms: Some(now_ms()),
                        head: refs.head.clone(),
                    };
                    let saved = {
                        let mut guard = stack.rngit.state.lock().await;
                        let mut next = guard.clone();
                        next.local_repos.push(record);
                        cap_local_repos(&mut next.local_repos);
                        match save_persisted(&stack.storage_dir, &next) {
                            Ok(()) => {
                                *guard = next;
                                true
                            }
                            Err(error) => {
                                tracing::warn!(%error, "rngit clone persist failed");
                                false
                            }
                        }
                    };
                    let refs_json: Vec<Value> = refs
                        .refs
                        .iter()
                        .map(|(sha, name)| json!({ "name": name, "target": sha.to_string() }))
                        .collect();
                    if saved {
                        stack
                            .finish_job(
                                &job_id_task,
                                json!({
                                    "local_repo_id": id,
                                    "path": path,
                                    "head": refs.head,
                                    "refs": refs_json,
                                }),
                            )
                            .await;
                    } else {
                        stack
                            .fail_job_with_result(
                                &job_id_task,
                                "local_repo_save_failed".into(),
                                json!({
                                    "path": path,
                                    "head": refs.head,
                                    "refs": refs_json,
                                    "registration_saved": false,
                                }),
                            )
                            .await;
                    }
                }
                Err(error) => stack.fail_job(&job_id_task, err_code(&error)).await,
            }
        }))
        .await
    }

    async fn rngit_start_update(self: &Arc<Self>, body: &Value) -> Value {
        let repo_id = body
            .get("repo_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let Some(record) = self
            .rngit
            .state
            .lock()
            .await
            .local_repos
            .iter()
            .find(|r| r.id == repo_id)
            .cloned()
        else {
            return json_err("local_repo_not_found");
        };
        let Ok(repo) = parse_repo_url(&record.url) else {
            return json_err("invalid_url");
        };
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let job_id = self.rngit.next_id("rngit-job");
        let job = RngitJob::new(job_id.clone(), "update", record.url.clone());
        let stack = Arc::clone(self);
        let job_id_task = job_id.clone();
        Box::pin(self.spawn_job(job, async move {
            if !stack.begin_job(&job_id_task, "connecting", false).await {
                return;
            }
            let client = client_for(&runtime, &identity, repo.destination);
            stack
                .update_job(&job_id_task, |j| j.phase = "fetching".into())
                .await;
            let result = client.clone_into(&repo, Path::new(&record.path)).await;
            disconnect_client(&client).await;
            match result {
                Ok(refs) => {
                    stack
                        .update_job(&job_id_task, |j| {
                            j.phase = "writing".into();
                            j.cancel_blocked = true;
                        })
                        .await;
                    let saved = {
                        let mut guard = stack.rngit.state.lock().await;
                        let mut next = guard.clone();
                        if let Some(slot) = next.local_repos.iter_mut().find(|r| r.id == repo_id) {
                            slot.last_fetched_at_ms = Some(now_ms());
                            slot.head = refs.head.clone();
                        }
                        match save_persisted(&stack.storage_dir, &next) {
                            Ok(()) => {
                                *guard = next;
                                true
                            }
                            Err(error) => {
                                tracing::warn!(%error, "rngit update persist failed");
                                false
                            }
                        }
                    };
                    let refs_json: Vec<Value> = refs
                        .refs
                        .iter()
                        .map(|(sha, name)| json!({ "name": name, "target": sha.to_string() }))
                        .collect();
                    if saved {
                        stack
                            .finish_job(
                                &job_id_task,
                                json!({
                                    "repo_id": repo_id,
                                    "head": refs.head,
                                    "refs": refs_json,
                                }),
                            )
                            .await;
                    } else {
                        stack
                            .fail_job_with_result(
                                &job_id_task,
                                "local_repo_save_failed".into(),
                                json!({
                                    "repo_id": repo_id,
                                    "path": record.path,
                                    "head": refs.head,
                                    "refs": refs_json,
                                    "registration_saved": false,
                                }),
                            )
                            .await;
                    }
                }
                Err(error) => stack.fail_job(&job_id_task, err_code(&error)).await,
            }
        }))
        .await
    }

    async fn rngit_start_push_all(self: &Arc<Self>, body: &Value) -> Value {
        let repo_id = body
            .get("repo_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let Some(record) = self
            .rngit
            .state
            .lock()
            .await
            .local_repos
            .iter()
            .find(|r| r.id == repo_id)
            .cloned()
        else {
            return json_err("local_repo_not_found");
        };
        let url = body
            .get("url")
            .and_then(Value::as_str)
            .map_or(record.url.clone(), str::to_string);
        let Ok(repo) = parse_repo_url(&url) else {
            return json_err("invalid_url");
        };
        let force = body.get("force").and_then(Value::as_bool).unwrap_or(false);
        let prune = body.get("prune").and_then(Value::as_bool).unwrap_or(false);
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let job_id = self.rngit.next_id("rngit-job");
        let job = RngitJob::new(job_id.clone(), "push_all", url.clone());
        let stack = Arc::clone(self);
        let job_id_task = job_id.clone();
        Box::pin(self.spawn_job(job, async move {
            if !stack.begin_job(&job_id_task, "connecting", false).await {
                return;
            }
            let client = client_for(&runtime, &identity, repo.destination);
            stack
                .update_job(&job_id_task, |j| j.phase = "fetching".into())
                .await;
            let result = client
                .push_all(&repo, Path::new(&record.path), force, prune)
                .await;
            disconnect_client(&client).await;
            match result {
                Ok(report) => {
                    stack
                        .finish_job(&job_id_task, push_report_json(&report))
                        .await;
                }
                Err(error) => stack.fail_job(&job_id_task, err_code(&error)).await,
            }
        }))
        .await
    }

    async fn rngit_start_release_download(
        self: &Arc<Self>,
        body: &Value,
        capability: Option<ConsumedPathCapability>,
    ) -> Value {
        let url = body
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let Ok(repo) = parse_repo_url(&url) else {
            return json_err("invalid_url");
        };
        let tag = body
            .get("tag")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        let artifact = body
            .get("artifact")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        if tag.is_empty() || tag.chars().count() > 200 {
            return json_err("invalid_tag");
        }
        if rngit::client::check_artifact_name(&artifact).is_err() {
            return json_err("invalid_artifact_name");
        }
        let dest_dir = body
            .get("dest_dir")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        if dest_dir.is_empty() || !Path::new(&dest_dir).is_dir() {
            return json_err("invalid_dest_dir");
        }
        let expected_signer = match body.get("expected_signer").and_then(Value::as_str) {
            Some(raw) if !raw.trim().is_empty() => match parse_identity_hex(raw) {
                Ok(hash) => Some(hash),
                Err(error) => return json_err(error),
            },
            _ => None,
        };
        let Ok((runtime, identity)) = self.require_rngit_live() else {
            return json_err("not_live");
        };
        let job_id = self.rngit.next_id("rngit-job");
        let job = RngitJob::new(
            job_id.clone(),
            "release_download",
            format!("{url} {tag} {artifact}"),
        );
        let display_dest_dir = capability
            .as_ref()
            .and_then(|cap| cap.canonical_path("dest_dir"))
            .unwrap_or_else(|| PathBuf::from(&dest_dir));
        let stack = Arc::clone(self);
        let job_id_task = job_id.clone();
        Box::pin(self.spawn_job(job, async move {
            let _capability = capability;
            if !stack.begin_job(&job_id_task, "connecting", false).await {
                return;
            }
            let client = client_for(&runtime, &identity, repo.destination);
            stack
                .update_job(&job_id_task, |j| j.phase = "fetching".into())
                .await;
            let fetched: Result<(Vec<u8>, [u8; 16], String), rngit::Error> =
                if artifact == "manifest.rsm" {
                    match client.fetch_artifact(&repo, &tag, &artifact).await {
                        Ok(rsm) => match rngit::sign::verify_manifest(&rsm) {
                            Ok(manifest) => {
                                match rngit::client::check_manifest_for(
                                    &manifest,
                                    &repo,
                                    &tag,
                                    expected_signer.as_ref(),
                                ) {
                                    Ok(()) => {
                                        Ok((rsm.clone(), manifest.signer.signer, manifest.version))
                                    }
                                    Err(error) => Err(error),
                                }
                            }
                            Err(error) => Err(error),
                        },
                        Err(error) => Err(error),
                    }
                } else {
                    match client.fetch_artifact(&repo, &tag, "manifest.rsm").await {
                        Ok(rsm) => match rngit::sign::verify_manifest(&rsm) {
                            Ok(manifest) => {
                                match rngit::client::check_manifest_for(
                                    &manifest,
                                    &repo,
                                    &tag,
                                    expected_signer.as_ref(),
                                ) {
                                    Ok(()) => {
                                        let listed = manifest
                                            .artifacts
                                            .iter()
                                            .find(|entry| entry.name == artifact);
                                        match listed {
                                            Some(entry) => {
                                                match client
                                                    .fetch_artifact(&repo, &tag, &artifact)
                                                    .await
                                                {
                                                    Ok(data) => {
                                                        match rngit::sign::verify_rsg(
                                                            &data, &entry.rsg,
                                                        ) {
                                                            Ok(info)
                                                                if info.signer
                                                                    == manifest.signer.signer =>
                                                            {
                                                                Ok((
                                                                    data,
                                                                    manifest.signer.signer,
                                                                    manifest.version,
                                                                ))
                                                            }
                                                            Ok(_) => Err(rngit::Error::Verify(
                                                                format!(
                                                                    "{artifact} was signed by a different identity than the manifest"
                                                                ),
                                                            )),
                                                            Err(error) => Err(error),
                                                        }
                                                    }
                                                    Err(error) => Err(error),
                                                }
                                            }
                                            None => Err(rngit::Error::InvalidInput(
                                                "release has no such artifact".into(),
                                            )),
                                        }
                                    }
                                    Err(error) => Err(error),
                                }
                            }
                            Err(error) => Err(error),
                        },
                        Err(error) => Err(error),
                    }
                };
            disconnect_client(&client).await;
            match fetched {
                Ok((data, signer, version)) => {
                    stack
                        .update_job(&job_id_task, |j| {
                            j.phase = "writing".into();
                            j.cancel_blocked = true;
                        })
                        .await;
                    let dest = Path::new(&dest_dir).join(&artifact);
                    let write_result = (|| -> Result<String, String> {
                        let mut tmp = tempfile::NamedTempFile::new_in(&dest_dir)
                            .map_err(|e| e.to_string())?;
                        tmp.write_all(&data).map_err(|e| e.to_string())?;
                        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
                        tmp.persist(&dest)
                            .map_err(|e| format!("could not save artifact: {}", e.error))?;
                        Ok(dest.to_string_lossy().into_owned())
                    })();
                    match write_result {
                        Ok(_path) => {
                            let path = display_dest_dir
                                .join(&artifact)
                                .to_string_lossy()
                                .into_owned();
                            stack
                                .finish_job(
                                    &job_id_task,
                                    json!({
                                        "path": path,
                                        "bytes": data.len(),
                                        "signer": hex::encode(signer),
                                        "verified": true,
                                        "artifact": artifact,
                                        "tag": tag,
                                        "version": version,
                                        "url": url,
                                    }),
                                )
                                .await;
                        }
                        Err(error) => stack.fail_job(&job_id_task, error).await,
                    }
                }
                Err(error) => stack.fail_job(&job_id_task, err_code(&error)).await,
            }
        }))
        .await
    }

    // --- hosting -----------------------------------------------------------

    pub(crate) async fn rngit_host_set_serving(
        &self,
        enabled: Option<bool>,
        display_name: Option<&str>,
        default_rules: Option<&str>,
        prune_synced: Option<bool>,
        autostart: Option<bool>,
    ) -> Value {
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let sanitized: Option<Option<String>> = match display_name {
            Some(raw) => match validate_display_name(raw) {
                Ok(value) => Some(value),
                Err(error) => return json_err(error),
            },
            None => None,
        };
        if let Some(rules) = default_rules
            && let Err(error) = validate_rules_text(rules)
        {
            return json_err(error);
        }
        {
            let mut guard = self.rngit.state.lock().await;
            let mut next = guard.clone();
            if let Some(enabled) = enabled {
                next.host.enabled = enabled;
            }
            if let Some(value) = sanitized {
                next.host.display_name = value;
            }
            if let Some(rules) = default_rules {
                next.host.default_rules = rules.to_string();
            }
            if let Some(prune) = prune_synced {
                next.host.prune_synced = prune;
            }
            if let Some(value) = autostart {
                next.host.autostart = value;
            }
            if let Err(error) = save_persisted(&self.storage_dir, &next) {
                return json_err(error);
            }
            *guard = next;
        }
        let settings = self.rngit.state.lock().await.host.clone();
        if settings.enabled {
            if let Ok((runtime, _)) = self.require_rngit_live() {
                self.rngit.stop_host(false).await;
                if settings.content_source.is_none() {
                    self.rngit
                        .record_host_error(Some("content_source_required".into()))
                        .await;
                } else if let Err(error) = self.rngit.start_host(runtime, settings).await {
                    self.rngit.record_host_error(Some(error)).await;
                }
            } else {
                self.rngit.record_host_error(Some("not_live".into())).await;
            }
        } else {
            self.rngit.stop_host(true).await;
            self.rngit.record_host_error(None).await;
        }
        let settings = self.rngit.state.lock().await.host.clone();
        let host_identity = load_or_create_host_identity(&self.storage_dir)
            .ok()
            .map(|id| hex::encode(id.hash));
        let serving = self.rngit.host_status_json(&settings, host_identity).await;
        json!({ "ok": true, "serving": serving })
    }

    pub(crate) async fn rngit_host_set_content_source_with_capability(
        &self,
        path: &str,
        capability: Option<ConsumedPathCapability>,
    ) -> Value {
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let runtime_path = capability
            .as_ref()
            .and_then(|cap| cap.runtime_path("path"))
            .unwrap_or_else(|| PathBuf::from(path.trim()));
        if runtime_path.as_os_str().is_empty() {
            return json_err("content_source_required");
        }
        if !runtime_path.is_dir() {
            return json_err("content_source_invalid");
        }
        let display = capability
            .as_ref()
            .and_then(|cap| cap.canonical_path("path"))
            .unwrap_or_else(|| {
                fs::canonicalize(&runtime_path).unwrap_or_else(|_| runtime_path.clone())
            });
        {
            let mut guard = self.rngit.state.lock().await;
            let mut next = guard.clone();
            next.host.content_source = Some(display.to_string_lossy().into_owned());
            if let Err(error) = save_persisted(&self.storage_dir, &next) {
                return json_err(error);
            }
            *guard = next;
        }
        *self.rngit.host_content_source.lock().await = Some(HostContentSource {
            runtime_path,
            _capability: capability,
        });
        *self.rngit.owner_node_cache.lock().await = None;
        let settings = self.rngit.state.lock().await.host.clone();
        if settings.enabled
            && let Ok((runtime, _)) = self.require_rngit_live()
        {
            self.rngit.stop_host(false).await;
            if let Err(error) = self.rngit.start_host(runtime, settings).await {
                self.rngit.record_host_error(Some(error)).await;
            }
        }
        let settings = self.rngit.state.lock().await.host.clone();
        let host_identity = load_or_create_host_identity(&self.storage_dir)
            .ok()
            .map(|id| hex::encode(id.hash));
        let serving = self.rngit.host_status_json(&settings, host_identity).await;
        json!({ "ok": true, "serving": serving })
    }

    pub(crate) async fn rngit_host_status(&self) -> Value {
        let settings = self.rngit.state.lock().await.host.clone();
        let runtime = self.require_rngit_live().ok();
        // Fill destination hash from a dedicated host node only when running.
        let host_identity = load_or_create_host_identity(&self.storage_dir)
            .ok()
            .map(|id| hex::encode(id.hash));
        let serving = self.rngit.host_status_json(&settings, host_identity).await;
        let _ = runtime;
        json!({ "ok": true, "serving": serving })
    }

    pub(crate) async fn rngit_host_auto_restore(&self) {
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let settings = self.rngit.state.lock().await.host.clone();
        if !settings.enabled && !settings.autostart {
            return;
        }
        let Ok((runtime, _)) = self.require_rngit_live() else {
            return;
        };
        if settings.content_source.is_none() {
            self.rngit
                .record_host_error(Some("content_source_required".into()))
                .await;
            return;
        }
        if let Err(error) = self.rngit.start_host(runtime, settings).await {
            self.rngit.record_host_error(Some(error)).await;
            return;
        }
        let save_error = {
            let mut guard = self.rngit.state.lock().await;
            let mut next = guard.clone();
            next.host.enabled = true;
            match save_persisted(&self.storage_dir, &next) {
                Ok(()) => {
                    *guard = next;
                    None
                }
                Err(error) => Some(error),
            }
        };
        if let Some(error) = save_error {
            tracing::warn!(%error, "rngit host autostart persist failed");
            self.rngit.stop_host(false).await;
            self.rngit.record_host_error(Some(error)).await;
        }
    }

    pub(crate) async fn rngit_host_stop_for_detach(&self) {
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        self.rngit.abort_live_work_for_detach().await;
        self.rngit.stop_host_for_detach().await;
    }

    async fn rngit_owner_node(&self) -> Result<Arc<Node>, String> {
        let settings = self.rngit.state.lock().await.host.clone();
        let live = self.live_rngit_parts();
        self.rngit.owner_node(live.as_ref(), &settings).await
    }

    pub(crate) async fn rngit_host_repos(&self) -> Value {
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        let repos: Vec<Value> = node
            .hosted()
            .into_iter()
            .map(|h| {
                let following = h.following.map(|f| {
                    json!({
                        "kind": match f.kind { Follows::Fork => "fork", Follows::Mirror => "mirror" },
                        "source": f.source,
                        "synced": f.synced,
                    })
                });
                json!({
                    "group": h.group,
                    "name": h.name,
                    "bytes": h.bytes,
                    "open": h.open,
                    "following": following,
                })
            })
            .collect();
        json!({ "ok": true, "repos": repos })
    }

    pub(crate) async fn rngit_host_create_repo(
        &self,
        group: &str,
        name: &str,
        admin: bool,
        admin_identity: Option<&str>,
        public_read: bool,
    ) -> Value {
        let Ok(group_name) = plain_group_name(group) else {
            return json_err("invalid_group_name");
        };
        let Ok(repo_name) = repo_dir_name(name) else {
            return json_err("invalid_repo_name");
        };
        let admin_hash = if admin {
            match admin_identity {
                Some(raw) if !raw.trim().is_empty() => match parse_identity_hex(raw) {
                    Ok(hash) => Some(hash),
                    Err(error) => return json_err(error),
                },
                _ => match self.require_rngit_live() {
                    Ok((_, identity)) => Some(identity.hash),
                    Err(error) => return json_err(error),
                },
            }
        } else {
            None
        };
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        let group_for = group_name.clone();
        let repo_for = repo_name.clone();
        let rules = initial_repo_rules(admin_hash.as_ref(), public_read);
        let result = tokio::task::spawn_blocking(move || {
            node.make_repository(&group_for, &repo_for, admin_hash.as_ref())?;
            if let Err(error) = node.set_rules(&group_for, Some(&repo_for), &rules) {
                let _ = node.delete_repository(&group_for, &repo_for);
                return Err(error);
            }
            Ok(())
        })
        .await;
        match result {
            Ok(Ok(())) => json!({ "ok": true, "repo": { "group": group_name, "name": repo_name } }),
            Ok(Err(error)) => json_err(error),
            Err(error) => json_err(error.to_string()),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn rngit_host_follow(
        self: &Arc<Self>,
        group: &str,
        name: &str,
        source: &str,
        mirror: bool,
        admin: bool,
        admin_identity: Option<&str>,
        public_read: bool,
    ) -> Value {
        let Ok(group_name) = plain_group_name(group) else {
            return json_err("invalid_group_name");
        };
        let Ok(repo_name) = repo_dir_name(name) else {
            return json_err("invalid_repo_name");
        };
        let source_trimmed = match reject_overlong_url(source) {
            Ok(value) if !value.is_empty() => value,
            Ok(_) | Err(_) => return json_err("invalid_source"),
        };
        let admin_hash = if admin {
            match admin_identity {
                Some(raw) if !raw.trim().is_empty() => match parse_identity_hex(raw) {
                    Ok(hash) => Some(hash),
                    Err(error) => return json_err(error),
                },
                _ => match self.require_rngit_live() {
                    Ok((_, identity)) => Some(identity.hash),
                    Err(error) => return json_err(error),
                },
            }
        } else {
            None
        };
        let job_id = self.rngit.next_id("rngit-job");
        let job = RngitJob::new(
            job_id.clone(),
            "host_follow",
            format!("{group_name}/{repo_name} <- {source_trimmed}"),
        );
        let stack = Arc::clone(self);
        let job_id_task = job_id.clone();
        Box::pin(self.spawn_job(job, async move {
            if !stack.begin_job(&job_id_task, "fetching", true).await {
                return;
            }
            let _host_lifecycle = stack.rngit.host_lifecycle.lock().await;
            let node = match stack.rngit_owner_node().await {
                Ok(node) => node,
                Err(error) => {
                    stack.fail_job(&job_id_task, error).await;
                    return;
                }
            };
            let kind = if mirror {
                Follows::Mirror
            } else {
                Follows::Fork
            };
            let rules = initial_repo_rules(admin_hash.as_ref(), public_read);
            let result = tokio::task::spawn_blocking(move || {
                node.follow_source(
                    &group_name,
                    &repo_name,
                    &source_trimmed,
                    kind,
                    admin_hash.as_ref(),
                )?;
                if let Err(error) = node.set_rules(&group_name, Some(&repo_name), &rules) {
                    let _ = node.delete_repository(&group_name, &repo_name);
                    return Err(error);
                }
                Ok(())
            })
            .await;
            match result {
                Ok(Ok(())) => stack.finish_job(&job_id_task, json!({})).await,
                Ok(Err(error)) => stack.fail_job(&job_id_task, error).await,
                Err(error) => stack.fail_job(&job_id_task, error.to_string()).await,
            }
        }))
        .await
    }

    pub(crate) async fn rngit_host_sync(self: &Arc<Self>, group: &str, name: &str) -> Value {
        let Ok(group_name) = plain_group_name(group) else {
            return json_err("invalid_group_name");
        };
        let Ok(repo_name) = repo_dir_name(name) else {
            return json_err("invalid_repo_name");
        };
        let job_id = self.rngit.next_id("rngit-job");
        let job = RngitJob::new(
            job_id.clone(),
            "host_sync",
            format!("{group_name}/{repo_name}"),
        );
        let stack = Arc::clone(self);
        let job_id_task = job_id.clone();
        Box::pin(self.spawn_job(job, async move {
            if !stack.begin_job(&job_id_task, "fetching", true).await {
                return;
            }
            let _host_lifecycle = stack.rngit.host_lifecycle.lock().await;
            let node = match stack.rngit_owner_node().await {
                Ok(node) => node,
                Err(error) => {
                    stack.fail_job(&job_id_task, error).await;
                    return;
                }
            };
            let result =
                tokio::task::spawn_blocking(move || node.sync_repository(&group_name, &repo_name))
                    .await;
            match result {
                Ok(Ok(())) => stack.finish_job(&job_id_task, json!({})).await,
                Ok(Err(error)) => stack.fail_job(&job_id_task, error).await,
                Err(error) => stack.fail_job(&job_id_task, error.to_string()).await,
            }
        }))
        .await
    }

    pub(crate) async fn rngit_host_rename(
        &self,
        group: &str,
        name: &str,
        to_group: &str,
        to_name: &str,
    ) -> Value {
        let (Ok(group_name), Ok(repo_name), Ok(to_group_name), Ok(to_repo_name)) = (
            plain_group_name(group),
            repo_dir_name(name),
            plain_group_name(to_group),
            repo_dir_name(to_name),
        ) else {
            return json_err("invalid_repo_name");
        };
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        let result = tokio::task::spawn_blocking(move || {
            node.rename_repository(&group_name, &repo_name, &to_group_name, &to_repo_name)
        })
        .await;
        match result {
            Ok(Ok(())) => json!({ "ok": true }),
            Ok(Err(error)) => json_err(error),
            Err(error) => json_err(error.to_string()),
        }
    }

    pub(crate) async fn rngit_host_delete_repo(&self, group: &str, name: &str) -> Value {
        let (Ok(group_name), Ok(repo_name)) = (plain_group_name(group), repo_dir_name(name)) else {
            return json_err("invalid_repo_name");
        };
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        let result =
            tokio::task::spawn_blocking(move || node.delete_repository(&group_name, &repo_name))
                .await;
        match result {
            Ok(Ok(())) => json!({ "ok": true }),
            Ok(Err(error)) => json_err(error),
            Err(error) => json_err(error.to_string()),
        }
    }

    pub(crate) async fn rngit_host_rules_get(&self, group: &str, name: Option<&str>) -> Value {
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let Ok(group_name) = plain_group_name(group) else {
            return json_err("invalid_group_name");
        };
        let repo_name = match name.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => match repo_dir_name(raw) {
                Ok(value) => Some(value),
                Err(error) => return json_err(error),
            },
            None => None,
        };
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        match node.rules(&group_name, repo_name.as_deref()) {
            Ok(content) => {
                let anon = rngit::server::NULL_IDENT;
                let group_public_read =
                    node.allowed_in_group(&group_name, &anon, rngit::server::Perm::Read);
                let public_read = match repo_name.as_deref() {
                    Some(repo) => node.allowed(&group_name, repo, &anon, rngit::server::Perm::Read),
                    None => group_public_read,
                };
                let settings = self.rngit.state.lock().await.host.clone();
                let target_id = host_rules_target_id(&settings, &group_name, repo_name.as_deref())
                    .unwrap_or_default();
                json!({
                    "ok": true,
                    "content": content,
                    "parsed": parsed_rules_json(&content),
                    "public_read": public_read,
                    "group_public_read": group_public_read,
                    "target_id": target_id,
                })
            }
            Err(error) => json_err(error),
        }
    }

    pub(crate) async fn rngit_host_rules_set(
        &self,
        group: &str,
        name: Option<&str>,
        content: &str,
        expected_target_id: Option<&str>,
    ) -> Value {
        let _host_lifecycle = self.rngit.host_lifecycle.lock().await;
        let Ok(group_name) = plain_group_name(group) else {
            return json_err("invalid_group_name");
        };
        let repo_name = match name.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => match repo_dir_name(raw) {
                Ok(value) => Some(value),
                Err(error) => return json_err(error),
            },
            None => None,
        };
        if let Err(error) = validate_rules_text(content) {
            return json_err(error);
        }
        let Some(expected_target_id) = expected_target_id else {
            return json_err("rules_target_required");
        };
        let settings = self.rngit.state.lock().await.host.clone();
        let Some(actual_target_id) =
            host_rules_target_id(&settings, &group_name, repo_name.as_deref())
        else {
            return json_err("content_source_required");
        };
        if expected_target_id != actual_target_id {
            return json_err("rules_target_superseded");
        }
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        let content_for_parse = content.to_string();
        let content = content.to_string();
        let result = tokio::task::spawn_blocking(move || {
            node.set_rules(&group_name, repo_name.as_deref(), &content)
        })
        .await;
        match result {
            Ok(Ok(())) => json!({ "ok": true, "parsed": parsed_rules_json(&content_for_parse) }),
            Ok(Err(error)) => json_err(error),
            Err(error) => json_err(error.to_string()),
        }
    }

    pub(crate) async fn rngit_host_readable(&self, peer_raw: &str) -> Value {
        let peer = match parse_identity_hex(peer_raw) {
            Ok(hash) => hash,
            Err(error) => return json_err(error),
        };
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        let repos: Vec<Value> = node
            .readable_by(&peer)
            .into_iter()
            .map(|(group, name)| json!({ "group": group, "name": name }))
            .collect();
        json!({ "ok": true, "repos": repos })
    }

    pub(crate) async fn rngit_host_access_check(
        &self,
        group: &str,
        name: Option<&str>,
        peer_raw: &str,
    ) -> Value {
        let Ok(group_name) = plain_group_name(group) else {
            return json_err("invalid_group_name");
        };
        let repo_name = match name.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => match repo_dir_name(raw) {
                Ok(value) => Some(value),
                Err(error) => return json_err(error),
            },
            None => None,
        };
        let peer = match parse_identity_hex(peer_raw) {
            Ok(hash) => hash,
            Err(error) => return json_err(error),
        };
        let node = match self.rngit_owner_node().await {
            Ok(node) => node,
            Err(error) => return json_err(error),
        };
        let check = |perm: rngit::server::Perm| -> bool {
            if let Some(repo) = repo_name.as_deref() {
                node.allowed(&group_name, repo, &peer, perm)
            } else {
                node.allowed_in_group(&group_name, &peer, perm)
            }
        };
        json!({
            "ok": true,
            "perms": {
                "read": check(rngit::server::Perm::Read),
                "write": check(rngit::server::Perm::Write),
                "create": check(rngit::server::Perm::Create),
                "stats": check(rngit::server::Perm::Stats),
                "release": check(rngit::server::Perm::Release),
                "issues": check(rngit::server::Perm::Issues),
                "proposals": check(rngit::server::Perm::Proposals),
                "admin": check(rngit::server::Perm::Admin),
            }
        })
    }

    pub(crate) fn rngit_host_activity(&self, limit: usize) -> Value {
        json!({ "ok": true, "activity": self.rngit.activity_snapshot(limit) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_and_group_names_are_validated_and_git_suffix_appended() {
        assert_eq!(repo_dir_name("demo").unwrap(), "demo.git");
        assert_eq!(repo_dir_name("demo.git").unwrap(), "demo.git");
        assert!(repo_dir_name("").is_err());
        assert!(repo_dir_name("../evil").is_err());
        assert!(repo_dir_name("a/b").is_err());
        assert!(plain_group_name("public").is_ok());
        assert!(plain_group_name("..").is_err());
    }

    #[test]
    fn rules_text_rejects_invalid_lines_and_parses_valid_ones() {
        assert!(validate_rules_text("r:all\nw:0123456789abcdef0123456789abcdef\n# note\n").is_ok());
        assert!(validate_rules_text("r all").is_err());
        assert!(validate_rules_text("r:all,w:all").is_err());
        assert!(validate_rules_text("r:").is_err());
        let parsed = parsed_rules_json("r:all\nadm:0123456789abcdef0123456789abcdef\n");
        let arr = parsed.as_array().expect("array");
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["who"], "all");
        assert_eq!(arr[0]["perms"][0], "read");
        assert_eq!(arr[1]["who"], "0123456789abcdef0123456789abcdef");
        assert_eq!(arr[1]["perms"][0], "admin");
    }

    #[test]
    fn repo_url_and_identity_hash_parsing_are_strict() {
        assert!(parse_repo_url("rns://0123456789abcdef0123456789abcdef/public/demo").is_ok());
        assert!(parse_repo_url("https://example.invalid/public/demo").is_err());
        assert!(parse_identity_hex("0123456789abcdef0123456789abcdef").is_ok());
        assert!(parse_identity_hex("not-a-hash").is_err());
        assert!(validate_display_name(&"x".repeat(129)).is_err());
    }

    struct TestPathGate {
        result: Result<(), String>,
        destinations: std::sync::Mutex<Vec<[u8; 16]>>,
    }

    impl RngitPathGate for TestPathGate {
        fn ensure_path(
            &self,
            destination: [u8; 16],
        ) -> impl Future<Output = Result<(), String>> + Send {
            self.destinations.lock().expect("lock").push(destination);
            std::future::ready(self.result.clone())
        }
    }

    struct TestTransport {
        requests: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl rngit::Transport for TestTransport {
        fn request(
            &self,
            _path: &str,
            _data: Vec<u8>,
        ) -> impl Future<Output = Result<rngit::Response, rngit::Error>> + Send {
            self.requests.fetch_add(1, Ordering::SeqCst);
            std::future::ready(Ok(rngit::Response::Packet(vec![0])))
        }
    }

    #[tokio::test]
    async fn transport_waits_for_path_before_request() {
        use rngit::Transport as _;

        let requests = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let destination = [0x42_u8; 16];
        let transport = RngitTransport {
            inner: TestTransport {
                requests: Arc::clone(&requests),
            },
            path_gate: TestPathGate {
                result: Ok(()),
                destinations: std::sync::Mutex::new(Vec::new()),
            },
            destination,
        };

        let response = transport.request("/git/list", vec![0x80]).await;
        assert!(matches!(response, Ok(rngit::Response::Packet(_))));
        assert_eq!(
            transport
                .path_gate
                .destinations
                .lock()
                .expect("lock")
                .as_slice(),
            &[destination]
        );
        assert_eq!(requests.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn transport_fails_without_sending_when_path_times_out() {
        use rngit::Transport as _;

        let requests = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let transport = RngitTransport {
            inner: TestTransport {
                requests: Arc::clone(&requests),
            },
            path_gate: TestPathGate {
                result: Err("no path to the node: timed out waiting for path".into()),
                destinations: std::sync::Mutex::new(Vec::new()),
            },
            destination: [0x42_u8; 16],
        };

        let error = transport
            .request("/git/list", vec![0x80])
            .await
            .expect_err("path timeout must fail the request");
        assert!(matches!(
            error,
            rngit::Error::Transport(message) if message.contains("timed out waiting for path")
        ));
        assert_eq!(requests.load(Ordering::SeqCst), 0);
    }
    #[tokio::test]
    async fn host_owner_creates_repository_with_admin_rules() {
        let dir = tempfile::tempdir().expect("tempdir");
        let node = Node::new(dir.path().to_path_buf());
        let admin = [7_u8; 16];
        node.make_repository("public", "demo.git", Some(&admin))
            .expect("create repo");
        let hosted = node.hosted();
        assert_eq!(hosted.len(), 1);
        assert_eq!(hosted[0].group, "public");
        assert_eq!(hosted[0].name, "demo.git");
        assert!(!hosted[0].open);
        let rules = node.rules("public", Some("demo.git")).expect("rules");
        assert!(rules.contains(&format!("adm:{}", hex::encode(admin))));
        assert!(node.allowed("public", "demo.git", &admin, rngit::server::Perm::Read));
        assert!(!node.allowed("public", "demo.git", &[9_u8; 16], rngit::server::Perm::Read));
    }

    #[tokio::test]
    async fn host_create_endpoint_creates_repository_under_content_source() {
        let config = tempfile::tempdir().expect("config tempdir");
        let storage = tempfile::tempdir().expect("storage tempdir");
        let content = tempfile::tempdir().expect("content tempdir");
        let persisted = RngitPersisted {
            host: RngitHostSettings {
                enabled: false,
                content_source: Some(content.path().to_string_lossy().into_owned()),
                display_name: None,
                default_rules: String::new(),
                prune_synced: false,
                autostart: false,
            },
            ..RngitPersisted::default()
        };
        save_persisted(storage.path(), &persisted).expect("save state");
        let (tx, _rx) = broadcast::channel(8);
        let stack = Arc::new(
            StackHandle::bootstrap(
                config.path().to_path_buf(),
                storage.path().to_path_buf(),
                tx,
            )
            .await,
        );
        let result = stack
            .rngit_host_create_repo("public", "demo", false, None, false)
            .await;
        assert_eq!(result["ok"], true, "create failed: {result}");
        assert!(content.path().join("public").join("demo.git").is_dir());
        let rules = std::fs::read_to_string(content.path().join("public").join("demo.git.allowed"))
            .expect("private create writes rules");
        assert!(rules.contains("r:none"), "private create rules: {rules}");
        let listed = stack.rngit_host_repos().await;
        assert_eq!(listed["ok"], true, "list failed: {listed}");
        assert_eq!(listed["repos"].as_array().map(Vec::len), Some(1));
        assert_eq!(listed["repos"][0]["name"], "demo.git");
    }
    #[tokio::test]
    async fn host_autostart_option_persists() {
        let config = tempfile::tempdir().expect("config tempdir");
        let storage = tempfile::tempdir().expect("storage tempdir");
        let (tx, _rx) = broadcast::channel(8);
        let stack = Arc::new(
            StackHandle::bootstrap(
                config.path().to_path_buf(),
                storage.path().to_path_buf(),
                tx,
            )
            .await,
        );
        let enabled =
            Box::pin(stack.rngit_host_set_serving(None, None, None, None, Some(true))).await;
        assert_eq!(enabled["ok"], true, "set failed: {enabled}");
        assert_eq!(enabled["serving"]["autostart"], true);
        assert!(load_persisted(storage.path()).unwrap().host.autostart);
        let disabled =
            Box::pin(stack.rngit_host_set_serving(None, None, None, None, Some(false))).await;
        assert_eq!(disabled["serving"]["autostart"], false);
        assert!(!load_persisted(storage.path()).unwrap().host.autostart);
    }
    #[tokio::test]
    async fn host_rules_set_rejects_superseded_repository_target() {
        let config = tempfile::tempdir().expect("config tempdir");
        let storage = tempfile::tempdir().expect("storage tempdir");
        let first = tempfile::tempdir().expect("first content tempdir");
        let second = tempfile::tempdir().expect("second content tempdir");
        let persisted = RngitPersisted {
            host: RngitHostSettings {
                enabled: false,
                content_source: Some(first.path().to_string_lossy().into_owned()),
                display_name: None,
                default_rules: String::new(),
                prune_synced: false,
                autostart: false,
            },
            ..RngitPersisted::default()
        };
        save_persisted(storage.path(), &persisted).expect("save state");
        let (tx, _rx) = broadcast::channel(8);
        let stack = Arc::new(
            StackHandle::bootstrap(
                config.path().to_path_buf(),
                storage.path().to_path_buf(),
                tx,
            )
            .await,
        );
        let created = stack
            .rngit_host_create_repo("public", "demo", false, None, false)
            .await;
        assert_eq!(created["ok"], true, "create failed: {created}");
        let first_rules = stack.rngit_host_rules_get("public", Some("demo")).await;
        let first_target = first_rules["target_id"]
            .as_str()
            .expect("target id")
            .to_string();
        assert_ne!(first_target, "");

        let switched = stack
            .rngit_host_set_content_source_with_capability(&second.path().to_string_lossy(), None)
            .await;
        assert_eq!(switched["ok"], true, "switch failed: {switched}");
        let created_second = stack
            .rngit_host_create_repo("public", "demo", false, None, false)
            .await;
        assert_eq!(
            created_second["ok"], true,
            "create2 failed: {created_second}"
        );

        let stale = stack
            .rngit_host_rules_set("public", Some("demo"), "r:all", Some(&first_target))
            .await;
        assert_eq!(stale["ok"], false, "stale target accepted: {stale}");
        assert_eq!(stale["error"], "rules_target_superseded");

        let second_rules = stack.rngit_host_rules_get("public", Some("demo")).await;
        let second_target = second_rules["target_id"]
            .as_str()
            .expect("second target id");
        assert_ne!(first_target, second_target);
        let saved = stack
            .rngit_host_rules_set("public", Some("demo"), "r:all", Some(second_target))
            .await;
        assert_eq!(saved["ok"], true, "current target failed: {saved}");
    }

    #[test]
    fn initial_repo_rules_override_public_groups_for_private_repos() {
        let admin = [7_u8; 16];
        assert_eq!(
            initial_repo_rules(Some(&admin), false),
            format!("adm:{}\nr:{}", hex::encode(admin), hex::encode(admin))
        );
        assert_eq!(initial_repo_rules(None, false), "r:none");
        assert_eq!(
            initial_repo_rules(Some(&admin), true),
            format!("adm:{}\nr:all", hex::encode(admin))
        );
        assert_eq!(initial_repo_rules(None, true), "r:all");
    }

    #[test]
    fn save_persisted_refuses_to_overwrite_corrupt_state() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(STATE_FILE);
        std::fs::write(&path, "{not json").expect("write corrupt");
        let err = save_persisted(dir.path(), &RngitPersisted::default()).expect_err("corrupt");
        assert_eq!(err, "rngit_state_corrupt");
        assert_eq!(
            std::fs::read_to_string(&path).expect("preserved"),
            "{not json"
        );
        assert!(load_persisted(dir.path()).is_err());
    }

    #[test]
    fn overlong_urls_and_refs_are_rejected() {
        let long = "a".repeat(MAX_URL_CHARS + 1);
        assert!(reject_overlong_url(&long).is_err());
        assert!(reject_overlong_ref(&"r".repeat(MAX_REF_CHARS + 1)).is_err());
        assert_eq!(reject_overlong_url(" rns://x ").unwrap(), "rns://x");
    }
}
