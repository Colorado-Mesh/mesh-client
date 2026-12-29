// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Commands answered on the control session.

use std::collections::BTreeMap;
use std::io::Read as _;
use std::net::{SocketAddr, ToSocketAddrs as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use net_access::content::MAX_OBJECT_BYTES;
use net_access::identity::is_digest;
use net_access::presence::{Executed, GrantProposal, OperationState, OperationStatus, Proposal};
use net_access::{
    AccessError, CapabilityRule, ChangeRequest, ContentMode, DeviceDirectory, KeyPair,
    ObjectDocument, ObjectId, ObjectMetadata, ObjectSummary, PairingInvitation, PairingRequest,
    Recipient, RecipientKey, ResourceId, ResourceKind, ResourceRevision, ServicePublic,
};
use net_access_client::{
    DirectoryResolver, LocalPairingSession, RemotePairingSession, ResolvedDirectory, Submission,
};
use net_local_ipc::LocalEndpoint;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::identity::{Identity, describe, request_for};
use crate::presets;
use crate::session::{Core, Link, StoredGrant, StoredRemote};
use crate::store::{Failure, Outcome, hex, now, remove_optional};
use crate::transfers::{Transfer, Transfers};

const LABEL: &str = "mesh-client";
const OBJECT_LIFETIME: u64 = 7 * 86_400;
const MAX_DOCUMENT: u64 = 512 * 1024;

enum Pairing {
    Local(Box<LocalPairingSession>, PathBuf),
    Remote(Box<RemotePairingSession>, StoredRemote),
}

pub struct Control {
    pub core: Arc<Core>,
    pub transfers: Arc<Transfers>,
    pub link: Link,
    pairing: Option<Pairing>,
}

fn decode<T: DeserializeOwned>(params: Value) -> Outcome<T> {
    Ok(serde_json::from_value(params)?)
}

fn filled(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
}

pub fn parse_endpoint(endpoint: &str) -> Outcome<SocketAddr> {
    let rest = endpoint.strip_prefix("quic://").unwrap_or(endpoint);
    let bad = || Failure::invalid("invitation endpoint must be quic://host:port");
    if rest.contains(['/', '@']) {
        return Err(bad());
    }
    if let Ok(address) = rest.parse() {
        return Ok(address);
    }
    let found: Vec<SocketAddr> = rest.to_socket_addrs().map_err(|_| bad())?.collect();
    found
        .iter()
        .find(|address| address.is_ipv4())
        .or(found.first())
        .copied()
        .ok_or_else(bad)
}

/// Reads a file the user chose, refusing anything larger than `limit`.
fn read_chosen(path: &Path, limit: u64) -> Outcome<Vec<u8>> {
    if !path.is_absolute() {
        return Err(Failure::invalid("path must be absolute"));
    }
    let file = std::fs::File::open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(Failure::invalid("not a regular file"));
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(Failure::new("too-large", "file is too large"));
    }
    Ok(bytes)
}

fn read_document<T: DeserializeOwned>(path: &Path) -> Outcome<T> {
    serde_json::from_slice(&read_chosen(path, MAX_DOCUMENT)?)
        .map_err(|error| Failure::new("bad-file", error.to_string()))
}

/// Accepts one service record, the output of `enroll-service`, or a
/// `services` listing that holds a single record.
fn read_service(bytes: &[u8]) -> Outcome<ServicePublic> {
    let bad = || Failure::new("bad-file", "expected one service record");
    let start = bytes
        .iter()
        .position(|b| matches!(b, b'{' | b'['))
        .ok_or_else(bad)?;
    let value: Value = serde_json::from_slice(&bytes[start..]).map_err(|_| bad())?;
    let value = match value {
        Value::Array(mut list) if list.len() == 1 => list.remove(0),
        other => other,
    };
    serde_json::from_value(value).map_err(|_| bad())
}

pub fn media_type(filename: &str) -> &'static str {
    let extension = Path::new(filename)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "wav" | "wave" => "audio/wav",
        "mp3" => "audio/mpeg",
        "ogg" | "opus" | "oga" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "webm" => "video/webm",
        "mp4" | "m4v" => "video/mp4",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "txt" | "log" => "text/plain",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// A file name safe to offer in a save dialog on every platform.
pub fn safe_name(filename: &str) -> String {
    let base = filename.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control()
                || "<>:\"|?*".contains(c)
                || ('\u{202a}'..='\u{202e}').contains(&c)
                || ('\u{2066}'..='\u{2069}').contains(&c)
            {
                '_'
            } else {
                c
            }
        })
        .take(120)
        .collect();
    let trimmed = cleaned.trim_matches(['.', ' ']);
    if trimmed.is_empty() {
        "quantlinks-object".to_owned()
    } else if reserved(trimmed) {
        format!("_{trimmed}")
    } else {
        trimmed.to_owned()
    }
}

fn reserved(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4)
}

fn object_view(object: &ObjectSummary) -> Value {
    json!({
        "id": object.id,
        "mailbox": object.recipient.mailbox,
        "mode": object.recipient.mode,
        "size": object.sealed_size,
        "createdAt": object.created_at,
        "expiresAt": object.expires_at,
    })
}

fn pairing_view(pending: &net_access::PendingPairing) -> Value {
    json!({
        "id": hex(&pending.id),
        "label": pending.label,
        "sas": pending.ceremony.authenticating_string,
        "expiresAt": pending.expires_at,
    })
}

/// Operation details without the grant or invitation an approval produced.
fn operation_view(status: &OperationStatus) -> Outcome<Value> {
    let body = &status.pending.body;
    let state = serde_json::to_value(&status.status)?;
    Ok(json!({
        "id": body.id,
        "operation": body.operation.name(),
        "resource": body.resource,
        "digest": status.pending.digest.get(..16),
        "expiresAt": body.expires_at,
        "stage": state.get("state"),
    }))
}

fn submitted(pending: &OperationStatus) -> Outcome<Value> {
    Ok(json!({"applied": false, "operation": operation_view(pending)?}))
}

macro_rules! params {
    ($source:expr => $($field:ident : $kind:ty),*) => {{
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Params { $($field: $kind),* }
        let Params { $($field),* } = decode($source)?;
        ($($field,)*)
    }};
}

pub fn status_view(core: &Core) -> Outcome<Value> {
    let identity = Identity::read(core)?;
    let grant = match core.installed() {
        None => Value::Null,
        Some(stored) => {
            let grant = &stored.grant;
            let rules = grant.rules();
            json!({
                "id": grant.id()?.as_str(),
                "node": stored.server().identifier(),
                "remote": stored.remote.as_ref().map(|remote| remote.address.to_string()),
                "expiresAt": grant.body.expires_at,
                "expired": now() >= grant.body.expires_at,
                "revoked": core.revoked(grant)?,
                "epoch": core.state.epoch(grant)?,
                "rules": rules,
                "mailbox": presets::only_mailbox(rules),
            })
        }
    };
    Ok(json!({
        "application": core.app.public_key().identifier(),
        "grant": grant,
        "identity": identity.view(core)?,
        "presets": presets::PRESETS,
    }))
}

impl Control {
    pub fn new(core: Arc<Core>, transfers: Arc<Transfers>) -> Self {
        Self {
            core,
            transfers,
            link: Link::default(),
            pairing: None,
        }
    }

    fn preset(&self, preset: &str, mailbox: Option<String>) -> Outcome<Vec<CapabilityRule>> {
        let identity = Identity::read(&self.core)?;
        let mailbox = filled(mailbox).or_else(|| identity.home_mailbox());
        presets::rules(preset, mailbox.as_deref(), identity.identifier().as_deref())
    }

    fn resolve(&mut self, target: &str) -> Outcome<ResolvedDirectory> {
        let resolver = DirectoryResolver::new(&self.core.state);
        let target = target.trim();
        self.link.retry(&self.core, |client| {
            if is_digest(target) {
                resolver.resolve_identity(client, target)
            } else {
                resolver.resolve(client, target)
            }
        })
    }

    fn install(&mut self, stored: StoredGrant) -> Outcome<Value> {
        self.link.close();
        self.core.install(stored)?;
        status_view(&self.core)
    }

    pub fn handle(&mut self, method: &str, params: Value) -> Outcome<Value> {
        let core = Arc::clone(&self.core);
        match method {
            "connect" => {
                let features = self.link.retry(&core, |client| {
                    client.revocation_epoch()?;
                    Ok(client.capabilities().to_vec())
                });
                Ok(json!({
                    "online": features.is_ok(),
                    "error": features.as_ref().err().map(|error| &error.code),
                    "features": features.as_deref().unwrap_or_default(),
                    "status": status_view(&core)?,
                }))
            }
            "preset" => {
                let (preset, mailbox) = params!(params => preset: String, mailbox: Option<String>);
                let rules = self.preset(&preset, mailbox)?;
                Ok(json!({"rules": rules, "arguments": presets::arguments(&rules)?}))
            }
            "pairLocal" => {
                let (node_state_dir,) = params!(params => node_state_dir: PathBuf);
                let endpoint = LocalEndpoint::for_state_dir(&node_state_dir, "access-pairing");
                let request = PairingRequest::new(LABEL, core.app.public_key())?;
                let session = LocalPairingSession::begin(endpoint, request, &core.state).map_err(
                    |error| match error {
                        AccessError::Invalid(text) => Failure::new("offline", text),
                        other => other.into(),
                    },
                )?;
                let view = pairing_view(session.pending());
                self.pairing = Some(Pairing::Local(Box::new(session), node_state_dir));
                Ok(view)
            }
            "pairRemote" => {
                let (path,) = params!(params => path: PathBuf);
                let invitation: PairingInvitation = read_document(&path)?;
                let address = parse_endpoint(&invitation.endpoint)?;
                let request = PairingRequest::new(LABEL, core.app.public_key())?;
                let session = RemotePairingSession::begin(
                    address,
                    net_access::remote::tls_server_name(),
                    &invitation,
                    request,
                    &core.app,
                    now(),
                    &core.state,
                )?;
                let view = pairing_view(session.pending());
                let remote = StoredRemote {
                    address,
                    certificate_der: invitation.certificate_der.unwrap_or_default(),
                };
                self.pairing = Some(Pairing::Remote(Box::new(session), remote));
                Ok(view)
            }
            "pairPoll" => {
                let pairing = self
                    .pairing
                    .as_mut()
                    .ok_or_else(|| Failure::invalid("no pairing in progress"))?;
                let polled = match pairing {
                    Pairing::Local(session, dir) => session.poll(now()).map(|grant| {
                        grant.map(|grant| StoredGrant {
                            grant,
                            local_node_state_dir: Some(dir.clone()),
                            remote: None,
                        })
                    }),
                    Pairing::Remote(session, remote) => session.poll(now()).map(|grant| {
                        grant.map(|grant| StoredGrant {
                            grant,
                            local_node_state_dir: None,
                            remote: Some(remote.clone()),
                        })
                    }),
                };
                match polled {
                    Ok(None) => Ok(json!({"approved": false, "status": null})),
                    Ok(Some(stored)) => {
                        self.pairing = None;
                        Ok(json!({"approved": true, "status": self.install(stored)?}))
                    }
                    Err(error) => {
                        self.pairing = None;
                        Err(error.into())
                    }
                }
            }
            "pairCancel" => {
                self.pairing = None;
                Ok(json!({}))
            }
            "listResources" => {
                let (kind,) = params!(params => kind: ResourceKind);
                Ok(
                    json!({"resources": self.link.retry(&core, |client| client.list_resources(kind))?}),
                )
            }
            "applyChange" => {
                let (resource, revision, set) = params!(params => resource: ResourceId, revision: ResourceRevision, set: BTreeMap<String, Value>);
                let change = ChangeRequest {
                    resource,
                    expected_revision: revision,
                    set,
                };
                match self
                    .link
                    .once(&core, |client| client.submit_change(change, None))?
                {
                    Submission::Done(outcome) => {
                        Ok(json!({"applied": true, "resource": outcome.snapshot}))
                    }
                    Submission::Pending(pending) => submitted(&pending),
                }
            }
            "operations" => {
                let list = self.link.retry(&core, |client| client.operations())?;
                let list: Vec<Value> = list
                    .into_iter()
                    .map(|op| {
                        json!({
                            "id": op.id, "operation": op.operation, "resource": op.resource,
                            "expiresAt": op.expires_at, "stage": op.stage,
                        })
                    })
                    .collect();
                Ok(json!({"operations": list}))
            }
            "cancelOperation" => {
                let (id,) = params!(params => id: String);
                let status = self
                    .link
                    .retry(&core, |client| client.cancel_operation(&id))?;
                operation_view(&status)
            }
            "requestPreset" => {
                let (preset, mailbox) = params!(params => preset: String, mailbox: Option<String>);
                let grant = GrantProposal {
                    subject: core.app.public_key(),
                    label: format!("{LABEL} ({preset})"),
                    rules: self.preset(&preset, mailbox)?,
                    lifetime_secs: 30 * 86_400,
                };
                let status = self
                    .link
                    .once(&core, |client| client.propose(Proposal::Grant { grant }))
                    .map_err(|error| {
                        // Grant requests stay off until the owner enables them.
                        if error.code == "denied" {
                            Failure::new("unsupported", error.message)
                        } else {
                            error
                        }
                    })?;
                operation_view(&status)
            }
            "adoptGrant" => {
                let (id,) = params!(params => id: String);
                let status = self.link.retry(&core, |client| client.operation(&id))?;
                let OperationState::Applied {
                    result: Executed::Grant { grant },
                } = status.status
                else {
                    return Err(Failure::new("conflict", "no approved grant"));
                };
                let mut stored = (*core.grant()?).clone();
                grant.verify(&stored.grant.body.issuer, now())?;
                if grant.body.subject != stored.grant.body.subject
                    || grant.body.server != stored.grant.body.server
                {
                    return Err(AccessError::Authentication.into());
                }
                stored.grant = *grant;
                self.install(stored)
            }
            "enrollRequest" => {
                let (device_id, path) = params!(params => device_id: String, path: Option<PathBuf>);
                let device_id = device_id.trim().to_owned();
                let request = request_for(&core, &device_id)?;
                let text = serde_json::to_string(&request)?;
                if let Some(path) = path {
                    if !path.is_absolute() {
                        return Err(Failure::invalid("path must be absolute"));
                    }
                    std::fs::write(path, &text)?;
                }
                let mut identity = Identity::read(&core)?;
                if identity.directory.is_none() {
                    identity.device_id = Some(device_id);
                    identity.write(&core)?;
                }
                Ok(json!({"request": text, "identity": identity.view(&core)?}))
            }
            "enrollCheck" => {
                let (target,) = params!(params => target: String);
                let directory = self.resolve(&target)?.directory;
                let mut identity = Identity::read(&core)?;
                if !is_digest(target.trim()) && directory.body.host.is_none() {
                    identity.mailbox = Some(target.trim().to_owned());
                }
                identity.adopt(&core, directory)?;
                identity.view(&core)
            }
            "enrollImport" => {
                let (path,) = params!(params => path: PathBuf);
                let directory: DeviceDirectory = read_document(&path)?;
                directory.verify()?;
                let mut identity = Identity::read(&core)?;
                let mailbox = directory
                    .body
                    .host
                    .as_ref()
                    .map(|host| host.mailbox.clone());
                let (Some(mailbox), Some(_)) = (mailbox, core.installed()) else {
                    identity.adopt(&core, directory)?;
                    return Ok(json!({"applied": true, "identity": identity.view(&core)?}));
                };
                identity.adopt(&core, directory.clone())?;
                let same = |held: &DeviceDirectory| held == &directory;
                // The owner usually publishes too.
                let held = self
                    .link
                    .retry(&core, |client| client.resolve_directory(&mailbox));
                if matches!(held, Ok(Some(ref held)) if same(held)) {
                    return Ok(
                        json!({"applied": true, "published": true, "identity": identity.view(&core)?}),
                    );
                }
                match self.link.once(&core, |client| {
                    client.submit_directory(&mailbox, &directory)
                }) {
                    Ok(Submission::Pending(pending)) => {
                        let mut view = submitted(&pending)?;
                        view["identity"] = identity.view(&core)?;
                        Ok(view)
                    }
                    Ok(Submission::Done(_)) => Ok(
                        json!({"applied": true, "published": true, "identity": identity.view(&core)?}),
                    ),
                    Err(error) if error.code == "revoked" => Err(error),
                    Err(error) => Ok(json!({
                        "applied": true, "published": false, "error": error.code,
                        "identity": identity.view(&core)?,
                    })),
                }
            }
            "forgetIdentity" => {
                remove_optional(&core.dir.join("identity.json"))?;
                Identity::default().view(&core)
            }
            "listObjects" => {
                let (mailbox,) = params!(params => mailbox: String);
                let mut objects = self
                    .link
                    .retry(&core, |client| client.list_objects(&mailbox))?;
                objects.sort_by_key(|object| std::cmp::Reverse(object.created_at));
                Ok(json!({"objects": objects.iter().map(object_view).collect::<Vec<_>>()}))
            }
            "inspect" => {
                let (object_id, mailbox) = params!(params => object_id: ObjectId, mailbox: String);
                let reader = self.link.retry(&core, |client| {
                    client.open_object(&object_id, &mailbox, Some(&core.device))
                })?;
                let meta = reader.metadata();
                Ok(json!({
                    "filename": safe_name(&meta.filename),
                    "mediaType": meta.media_type,
                    "length": meta.length,
                    "mode": reader.recipient().mode,
                    "sender": reader.sender().identifier(),
                }))
            }
            "download" => {
                let (object_id, mailbox, destination) =
                    params!(params => object_id: ObjectId, mailbox: String, destination: PathBuf);
                let reader = self.link.retry(&core, |client| {
                    client.open_object(&object_id, &mailbox, Some(&core.device))
                })?;
                let mut meta = reader.metadata().clone();
                meta.filename = safe_name(&meta.filename);
                let record = self.transfers.download(
                    object_id,
                    mailbox,
                    reader.recipient().mode,
                    meta.length,
                    Some(meta),
                    destination,
                )?;
                Ok(serde_json::to_value(record)?)
            }
            "resolve" => {
                let (target,) = params!(params => target: String);
                let resolved = self.resolve(&target)?;
                let mut view = describe(&resolved.directory);
                view["destination"] = json!(resolved.destination);
                Ok(view)
            }
            "send" => Ok(serde_json::to_value(self.send(decode(params)?)?)?),
            "delivery" => {
                let (node, object_id) = params!(params => node: String, object_id: ObjectId);
                let status = self
                    .link
                    .retry(&core, |client| client.delivery_status(&node, &object_id))?;
                Ok(serde_json::to_value(status)?)
            }
            "endpoints" => {
                let list = self.link.retry(&core, |client| client.endpoints())?;
                let list: Vec<Value> = list
                    .into_iter()
                    .map(|info| {
                        json!({
                            "serviceId": info.endpoint.service_id, "kind": info.endpoint.kind,
                            "hosted": info.hosted, "active": info.active,
                        })
                    })
                    .collect();
                Ok(json!({"endpoints": list}))
            }
            "probePath" => {
                let (service, node) = params!(params => service: String, node: Option<String>);
                let node = filled(node);
                let path = self
                    .link
                    .retry(&core, |client| client.probe_path(&service, node.as_deref()))?;
                Ok(serde_json::to_value(path)?)
            }
            _ => Err(Failure::invalid("unknown method")),
        }
    }

    fn send(&mut self, order: SendOrder) -> Outcome<Transfer> {
        let plaintext = read_chosen(&order.path, MAX_OBJECT_BYTES as u64)?;
        if plaintext.is_empty() {
            return Err(Failure::invalid("file is empty"));
        }
        let filename = safe_name(
            &order
                .path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
        );
        let metadata = ObjectMetadata {
            media_type: media_type(&filename).to_owned(),
            filename,
            length: plaintext.len() as u64,
        };
        let sender: KeyPair = self.core.app.duplicate()?;
        // A little slack for clocks that disagree.
        let start = now().saturating_sub(30);
        let end = start + OBJECT_LIFETIME;
        if let Some(service) = order.service {
            let service = read_service(&read_chosen(&service, MAX_DOCUMENT)?)?;
            if service.public_key.key_id()? != service.key_id {
                return Err(Failure::new("bad-file", "service key does not match"));
            }
            let object = ObjectDocument::seal(
                &sender,
                Recipient {
                    mode: ContentMode::ServiceTerminated,
                    mailbox: service.mailbox,
                },
                &[RecipientKey {
                    key_id: service.key_id,
                    key: service.public_key,
                }],
                metadata.clone(),
                &plaintext,
                start,
                end,
            )?;
            return self
                .transfers
                .upload(&object, metadata, filled(order.node), None);
        }
        let target = order.target.trim().to_owned();
        let resolved = self.resolve(&target)?;
        if order
            .identity
            .is_some_and(|seen| seen != resolved.directory.body.identity.identifier())
        {
            return Err(AccessError::Authentication.into());
        }
        let sealed = resolved.seal(&sender, &target, metadata.clone(), &plaintext, start, end)?;
        self.transfers.upload(
            &sealed.document,
            metadata,
            sealed.destination,
            Some(sealed.directory_version),
        )
    }
}

#[derive(Deserialize)]
struct SendOrder {
    path: PathBuf,
    #[serde(default)]
    target: String,
    /// Identity the user reviewed before sending.
    identity: Option<String>,
    /// File holding the public key of an enrolled service.
    service: Option<PathBuf>,
    node: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_are_strict() {
        assert!(parse_endpoint("quic://127.0.0.1:7443").is_ok());
        assert!(parse_endpoint("quic://[::1]:7443").is_ok());
        assert!(parse_endpoint("http://127.0.0.1:7443").is_err());
        assert!(parse_endpoint("127.0.0.1").is_err());
    }

    #[test]
    fn hostile_names_stay_inside_one_directory() {
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("..\\boot.ini"), "boot.ini");
        assert_eq!(safe_name(".."), "quantlinks-object");
        assert_eq!(safe_name(".profile"), "profile");
        assert_eq!(safe_name("nul.txt"), "_nul.txt");
        assert_eq!(safe_name("a\u{202e}gpj.exe"), "a_gpj.exe");
        assert_eq!(media_type("Clip.WAV"), "audio/wav");
    }
}
