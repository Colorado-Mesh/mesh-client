// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Verified ranged reads for media playback.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use net_access::ObjectId;
use net_access_client::ObjectReader;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::session::{Core, Link};
use crate::store::{Failure, Outcome};

/// Largest range one request may return.
pub const MAX_RANGE: u64 = 2 * 1024 * 1024;
const MAX_OPEN: usize = 2;

struct Open {
    handle: u64,
    generation: u64,
    reader: ObjectReader,
    fetched: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenParams {
    object_id: ObjectId,
    mailbox: String,
}

#[derive(Deserialize)]
struct ReadParams {
    handle: u64,
    offset: u64,
    length: u64,
}

#[derive(Deserialize)]
struct CloseParams {
    handle: u64,
}

pub fn serves(method: &str) -> bool {
    matches!(method, "mediaOpen" | "mediaRead" | "mediaClose")
}

#[derive(Default)]
pub struct Media {
    link: Link,
    open: Vec<Open>,
    next: u64,
}

impl Media {
    pub fn handle(&mut self, core: &Core, method: &str, params: Value) -> Outcome<Value> {
        let generation = core.generation();
        self.open.retain(|held| held.generation == generation);
        match method {
            "mediaOpen" => {
                let OpenParams { object_id, mailbox } = serde_json::from_value(params)?;
                let reader = self.link.retry(core, |client| {
                    client.open_object(&object_id, &mailbox, Some(&core.device))
                })?;
                if self.open.len() >= MAX_OPEN {
                    self.open.remove(0);
                }
                self.next += 1;
                let meta = reader.metadata();
                let reply = json!({
                    "handle": self.next,
                    "filename": crate::control::safe_name(&meta.filename),
                    "mediaType": meta.media_type,
                    "length": meta.length,
                    "mode": reader.recipient().mode,
                    "sender": reader.sender().identifier(),
                });
                self.open.push(Open {
                    handle: self.next,
                    generation,
                    reader,
                    fetched: 0,
                });
                Ok(reply)
            }
            "mediaRead" => {
                let ReadParams {
                    handle,
                    offset,
                    length,
                } = serde_json::from_value(params)?;
                if length == 0 || length > MAX_RANGE {
                    return Err(Failure::invalid("media range is outside limits"));
                }
                // Cached plaintext is withheld once the grant is revoked.
                if core.revoked(&core.grant()?.grant)? {
                    self.release();
                    return Err(net_access::AccessError::Revoked.into());
                }
                let held = self
                    .open
                    .iter_mut()
                    .find(|held| held.handle == handle)
                    .ok_or_else(|| Failure::new("expired", "media is closed"))?;
                let reader = &mut held.reader;
                let bytes = self
                    .link
                    .retry(core, |client| reader.read(client, offset, length))?;
                held.fetched += bytes.len() as u64;
                Ok(json!({
                    "offset": offset,
                    "data": STANDARD.encode(&bytes),
                    "fetched": held.fetched,
                }))
            }
            _ => {
                let CloseParams { handle } = serde_json::from_value(params)?;
                self.open.retain(|held| held.handle != handle);
                Ok(json!({}))
            }
        }
    }

    pub fn release(&mut self) {
        self.open.clear();
        self.link.close();
    }
}
