// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Quantlinks sidecar for mesh-client. The Electron main process speaks one
//! bounded JSON object per line over stdin/stdout. Keys, grants, and device
//! decryption stay in this process and its user-only state directory.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use net_access::remote::tls_server_name;
use net_access::{
    ChangeOutcome, EncryptionKeyPair, KeyPair, PairingInvitation, PairingRequest, Request,
    ResourceId, ResourceKind, ResourceRevision, Response,
};
use net_access_client::{
    AccessClient, LocalAccessClient, LocalPairingSession, RemoteAccessClient, RemotePairingSession,
    verify_and_save_object_with_service,
};
use net_local_ipc::LocalEndpoint;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Deserialize)]
struct Command {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct Reply<T: Serialize> {
    id: u64,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredGrant {
    grant: net_access::Grant,
    local_node_state_dir: Option<String>,
    remote: Option<StoredRemote>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredRemote {
    address: SocketAddr,
    certificate_der: Vec<u8>,
}

struct PairingState {
    id: [u8; 24],
    local: Option<LocalPairingSession>,
    remote: Option<RemotePairingSession>,
    local_node_state_dir: Option<String>,
    remote_address: Option<SocketAddr>,
    remote_certificate: Vec<u8>,
}

struct Sidecar {
    state_dir: PathBuf,
    pairing: Option<PairingState>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn app_key_path(state_dir: &Path) -> PathBuf {
    state_dir.join("app-access.key")
}

fn device_key_path(state_dir: &Path) -> PathBuf {
    state_dir.join("device-content.key")
}

fn grant_path(state_dir: &Path) -> PathBuf {
    state_dir.join("grant.json")
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "path has no parent".to_owned())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = path.with_extension("tmp");
    let mut options = OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    fs::rename(&temporary, path).map_err(|e| e.to_string())
}

impl Sidecar {
    fn new(state_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&state_dir).map_err(|e| e.to_string())?;
        Ok(Self {
            state_dir,
            pairing: None,
        })
    }

    fn app_key(&self) -> Result<KeyPair, String> {
        let path = app_key_path(&self.state_dir);
        if path.exists() {
            let bytes = fs::read(&path).map_err(|e| e.to_string())?;
            KeyPair::decode_secret(&bytes).map_err(|e| e.to_string())
        } else {
            let key = KeyPair::generate().map_err(|e| e.to_string())?;
            write_private(&path, &key.encode_secret().map_err(|e| e.to_string())?)?;
            Ok(key)
        }
    }

    fn device_key(&self) -> Result<EncryptionKeyPair, String> {
        let path = device_key_path(&self.state_dir);
        if path.exists() {
            let bytes = fs::read(&path).map_err(|e| e.to_string())?;
            EncryptionKeyPair::decode_secret(&bytes).map_err(|e| e.to_string())
        } else {
            let key = EncryptionKeyPair::generate().map_err(|e| e.to_string())?;
            write_private(&path, &key.encode_secret().map_err(|e| e.to_string())?)?;
            Ok(key)
        }
    }

    fn stored_grant(&self) -> Result<StoredGrant, String> {
        let bytes = fs::read(grant_path(&self.state_dir))
            .map_err(|_| "No quantlinks grant is installed. Pair this device first.".to_owned())?;
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    }

    fn client(&self) -> Result<(AccessClient, StoredGrant), String> {
        let stored = self.stored_grant()?;
        let app = self.app_key()?;
        if let Some(remote) = &stored.remote {
            let client = RemoteAccessClient::connect(
                remote.address,
                tls_server_name(),
                &remote.certificate_der,
                &stored.grant,
                app,
            )
            .map_err(|e| e.to_string())?;
            Ok((AccessClient::Remote(client), stored))
        } else if let Some(node_dir) = &stored.local_node_state_dir {
            let control = PathBuf::from(node_dir).join("access").join("control");
            let client = LocalAccessClient::connect(&control, &stored.grant, app)
                .map_err(|e| e.to_string())?;
            Ok((AccessClient::Local(client), stored))
        } else {
            Err("stored grant has no connection endpoint".to_owned())
        }
    }

    fn handle(&mut self, method: &str, params: Value) -> Result<Value, String> {
        match method {
            "initialize" => {
                let key = self.device_key()?;
                let public = key.public_key().map_err(|e| e.to_string())?;
                Ok(json!({
                    "deviceKey": public,
                    "configured": grant_path(&self.state_dir).exists(),
                }))
            }
            "pairingBegin" => {
                let node_dir = params
                    .get("nodeStateDir")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "nodeStateDir is required".to_owned())?;
                let label = params
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("mesh-client");
                let request = PairingRequest::new(label, self.app_key()?.public_key())
                    .map_err(|e| e.to_string())?;
                let endpoint = LocalEndpoint::for_state_dir(Path::new(node_dir), "access-pairing");
                let session =
                    LocalPairingSession::begin(endpoint, request).map_err(|e| e.to_string())?;
                let pending = session.pending().clone();
                self.pairing = Some(PairingState {
                    id: pending.id,
                    local: Some(session),
                    remote: None,
                    local_node_state_dir: Some(node_dir.to_owned()),
                    remote_address: None,
                    remote_certificate: Vec::new(),
                });
                Ok(json!({
                    "id": hex(&pending.id),
                    "label": pending.label,
                    "sas": pending.ceremony.authenticating_string,
                    "expiresAt": pending.expires_at,
                }))
            }
            "remotePairingBegin" => {
                let invitation_value = params
                    .get("invitation")
                    .cloned()
                    .ok_or_else(|| "invitation is required".to_owned())?;
                let invitation: PairingInvitation =
                    serde_json::from_value(invitation_value).map_err(|e| e.to_string())?;
                let address = parse_invitation_endpoint(&invitation.endpoint)?;
                let label = params
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("mesh-client");
                let request = PairingRequest::new(label, self.app_key()?.public_key())
                    .map_err(|e| e.to_string())?;
                let session = RemotePairingSession::begin(
                    address,
                    tls_server_name(),
                    &invitation,
                    request,
                    now_secs(),
                )
                .map_err(|e| e.to_string())?;
                let pending = session.pending().clone();
                self.pairing = Some(PairingState {
                    id: pending.id,
                    local: None,
                    remote: Some(session),
                    local_node_state_dir: None,
                    remote_address: Some(address),
                    remote_certificate: invitation.certificate_der.clone().unwrap_or_default(),
                });
                Ok(json!({
                    "id": hex(&pending.id),
                    "label": pending.label,
                    "sas": pending.ceremony.authenticating_string,
                    "expiresAt": pending.expires_at,
                }))
            }
            "pairingPoll" => {
                let state = self
                    .pairing
                    .as_mut()
                    .ok_or_else(|| "no pairing in progress".to_owned())?;
                let now = now_secs();
                let grant = if let Some(local) = state.local.as_mut() {
                    local.poll(now).map_err(|e| e.to_string())?
                } else if let Some(remote) = state.remote.as_mut() {
                    remote.poll(now).map_err(|e| e.to_string())?
                } else {
                    None
                };
                let Some(grant) = grant else {
                    return Ok(json!({"approved": false}));
                };
                let id = hex(&state.id);
                let remote = state.remote_address.map(|address| StoredRemote {
                    address,
                    certificate_der: state.remote_certificate.clone(),
                });
                let stored = StoredGrant {
                    grant: grant.clone(),
                    local_node_state_dir: state.local_node_state_dir.clone(),
                    remote,
                };
                write_private(
                    &grant_path(&self.state_dir),
                    &serde_json::to_vec(&stored).map_err(|e| e.to_string())?,
                )?;
                self.pairing = None;
                Ok(json!({
                    "approved": true,
                    "id": id,
                    "grantId": grant.id().map_err(|e| e.to_string())?.as_str(),
                    "subject": grant.body.subject,
                    "protection": "scoped-grant",
                }))
            }
            "listResources" => {
                let kind =
                    parse_kind(params.get("kind").and_then(Value::as_str).unwrap_or("node"))?;
                let (mut client, _) = self.client()?;
                let resources = client.list_resources(kind).map_err(|e| e.to_string())?;
                Ok(json!({"resources": resources}))
            }
            "applyChange" => {
                let (mut client, _) = self.client()?;
                let resource: ResourceId = serde_json::from_value(
                    params
                        .get("resource")
                        .cloned()
                        .ok_or_else(|| "resource is required".to_owned())?,
                )
                .map_err(|e| e.to_string())?;
                let revision: ResourceRevision = serde_json::from_value(
                    params
                        .get("expectedRevision")
                        .cloned()
                        .ok_or_else(|| "expectedRevision is required".to_owned())?,
                )
                .map_err(|e| e.to_string())?;
                let set: BTreeMap<String, Value> =
                    serde_json::from_value(params.get("set").cloned().unwrap_or_else(|| json!({})))
                        .map_err(|e| e.to_string())?;
                let idempotency = params
                    .get("idempotencyKey")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let outcome: ChangeOutcome = client
                    .apply_change(resource, revision, set, idempotency)
                    .map_err(|e| e.to_string())?;
                Ok(json!({"outcome": outcome}))
            }
            "listObjects" => {
                let mailbox = params
                    .get("mailbox")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "mailbox is required".to_owned())?;
                let (mut client, _) = self.client()?;
                let response = client
                    .request(Request::ListObjects {
                        mailbox: mailbox.to_owned(),
                    })
                    .map_err(|e| e.to_string())?;
                match response {
                    Response::Objects { objects } => Ok(json!({"objects": objects})),
                    Response::Error { code } => Err(format!("service rejected listing: {code:?}")),
                    _ => Err("unexpected service response".to_owned()),
                }
            }
            "downloadSave" => {
                let mailbox = params
                    .get("mailbox")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "mailbox is required".to_owned())?;
                let object_id: net_access::ObjectId = serde_json::from_value(
                    params
                        .get("objectId")
                        .cloned()
                        .ok_or_else(|| "objectId is required".to_owned())?,
                )
                .map_err(|e| e.to_string())?;
                let destination = params
                    .get("destination")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "destination is required".to_owned())?;
                let (mut client, stored) = self.client()?;
                let service_key = stored
                    .grant
                    .body
                    .server
                    .as_ref()
                    .unwrap_or(&stored.grant.body.issuer);
                let Response::Objects { objects } = client
                    .request(Request::ListObjects {
                        mailbox: mailbox.to_owned(),
                    })
                    .map_err(|e| e.to_string())?
                else {
                    return Err("unexpected service response".to_owned());
                };
                let summary = objects
                    .iter()
                    .find(|entry| entry.id == object_id)
                    .ok_or_else(|| "object is not available in the mailbox".to_owned())?;
                let offset = params.get("offset").and_then(Value::as_u64).unwrap_or(0);
                let length = params
                    .get("length")
                    .and_then(Value::as_u64)
                    .unwrap_or(summary.sealed_size.saturating_sub(offset));
                if offset == 0 && length == summary.sealed_size {
                    let bytes = client
                        .download_range(&object_id, mailbox, 0, summary.sealed_size)
                        .map_err(|e| e.to_string())?;
                    let device = self.device_key()?;
                    let saved = verify_and_save_object_with_service(
                        &bytes,
                        Some(&device),
                        Some(service_key),
                        now_secs(),
                        Path::new(destination),
                    )
                    .map_err(|e| e.to_string())?;
                    return Ok(json!({
                        "destination": saved.destination,
                        "objectId": saved.object_id,
                        "mode": summary.recipient.mode,
                        "filename": saved.opened.as_ref().map(|o| &o.metadata.filename),
                        "mediaType": saved.opened.as_ref().map(|o| &o.metadata.media_type),
                        "length": saved.opened.as_ref().map(|o| o.metadata.length),
                    }));
                }
                let bytes = client
                    .download_range(&object_id, mailbox, offset, length)
                    .map_err(|e| e.to_string())?;
                let temporary = PathBuf::from(format!("{destination}.part"));
                let mut options = OpenOptions::new();
                options.create(true).write(true).truncate(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt as _;
                    options.mode(0o600);
                }
                let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
                file.write_all(&bytes).map_err(|e| e.to_string())?;
                file.sync_all().map_err(|e| e.to_string())?;
                Ok(json!({
                    "destination": temporary,
                    "offset": offset,
                    "received": bytes.len(),
                    "complete": offset.saturating_add(bytes.len() as u64) >= summary.sealed_size,
                    "mode": summary.recipient.mode,
                }))
            }
            "status" => Ok(json!({
                "configured": grant_path(&self.state_dir).exists(),
                "deviceKey": self.device_key().map_err(|e| e.to_string())?.public_key().map_err(|e| e.to_string())?,
            })),
            other => Err(format!("unknown method {other}")),
        }
    }
}

fn parse_invitation_endpoint(endpoint: &str) -> Result<SocketAddr, String> {
    let trimmed = endpoint
        .strip_prefix("quic://")
        .or_else(|| endpoint.strip_prefix("https://"))
        .unwrap_or(endpoint);
    trimmed
        .parse()
        .map_err(|_| "invitation endpoint must be a quic://host:port address".to_owned())
}

fn parse_kind(kind: &str) -> Result<ResourceKind, String> {
    serde_json::from_value(Value::String(kind.to_owned()))
        .map_err(|_| "unknown resource kind".to_owned())
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use core::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn main() {
    // nosemgrep: rust.lang.security.args.args -- argv only selects the user state directory; Electron main passes fixed arguments and no security decision trusts argv[0].
    let args: Vec<String> = std::env::args().skip(1).collect();
    let state_dir = args
        .windows(2)
        .find(|pair| pair[0] == "--state-dir")
        .map(|pair| PathBuf::from(&pair[1]))
        .unwrap_or_else(|| PathBuf::from("quantlinks-sidecar-state"));
    let mut sidecar = match Sidecar::new(state_dir) {
        Ok(sidecar) => sidecar,
        Err(error) => {
            eprintln!("quantlinks-sidecar: {error}");
            std::process::exit(2);
        }
    };
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let command: Command = match serde_json::from_str(&line) {
            Ok(command) => command,
            Err(error) => {
                let reply = Reply::<Value> {
                    id: 0,
                    ok: false,
                    result: None,
                    error: Some(error.to_string()),
                };
                let _ = writeln!(
                    stdout,
                    "{}",
                    serde_json::to_string(&reply).unwrap_or_default()
                );
                let _ = stdout.flush();
                continue;
            }
        };
        let reply = match sidecar.handle(&command.method, command.params) {
            Ok(result) => Reply {
                id: command.id,
                ok: true,
                result: Some(result),
                error: None,
            },
            Err(error) => Reply::<Value> {
                id: command.id,
                ok: false,
                result: None,
                error: Some(error),
            },
        };
        let _ = writeln!(
            stdout,
            "{}",
            serde_json::to_string(&reply).unwrap_or_default()
        );
        let _ = stdout.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invitation_endpoint_and_kinds_are_strict() {
        assert!(parse_invitation_endpoint("quic://127.0.0.1:7443").is_ok());
        assert!(parse_invitation_endpoint("http://127.0.0.1:7443").is_err());
        assert!(parse_kind("interface").is_ok());
        assert!(parse_kind("filesystem").is_err());
    }
}
