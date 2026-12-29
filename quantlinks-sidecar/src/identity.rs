// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Enrollment of this device in a personal identity held elsewhere.

use net_access::identity::DeviceRequest;
use net_access::{DeviceDirectory, DeviceEntry};
use net_access_client::DirectoryResolver;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::session::Core;
use crate::store::{Failure, Outcome, load, now, save};

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Identity {
    pub device_id: Option<String>,
    pub directory: Option<DeviceDirectory>,
    /// Mailbox chosen when the directory names no host.
    pub mailbox: Option<String>,
}

pub fn request_for(core: &Core, device_id: &str) -> Outcome<DeviceRequest> {
    let request = DeviceRequest {
        device: DeviceEntry {
            device_id: device_id.to_owned(),
            encryption_key: core.device.public_key()?,
        },
        node: false,
    };
    request.fingerprint()?;
    Ok(request)
}

pub fn describe(directory: &DeviceDirectory) -> Value {
    let body = &directory.body;
    json!({
        "identity": body.identity.identifier(),
        "version": body.version,
        "expiresAt": body.expires_at,
        "stale": now() >= body.expires_at,
        "node": body.host.as_ref().map(|host| &host.endpoint),
        "mailbox": body.host.as_ref().map(|host| &host.mailbox),
        "devices": body.devices.iter().map(|device| &device.device_id).collect::<Vec<_>>(),
        "nodeDevices": body.node_devices,
    })
}

impl Identity {
    pub fn read(core: &Core) -> Outcome<Self> {
        Ok(load(&core.dir.join("identity.json"))?.unwrap_or_default())
    }

    pub fn write(&self, core: &Core) -> Outcome<()> {
        save(&core.dir.join("identity.json"), self)
    }

    pub fn identifier(&self) -> Option<String> {
        self.directory
            .as_ref()
            .map(|directory| directory.body.identity.identifier())
    }

    pub fn home_mailbox(&self) -> Option<String> {
        self.directory
            .as_ref()
            .and_then(|directory| directory.body.host.as_ref())
            .map(|host| host.mailbox.clone())
            .or_else(|| self.mailbox.clone())
    }

    fn enrolled(&self, core: &Core, directory: &DeviceDirectory) -> Outcome<Option<String>> {
        let own = core.device.public_key()?;
        Ok(directory
            .body
            .devices
            .iter()
            .find(|device| device.encryption_key == own && !directory.is_node(&device.device_id))
            .map(|device| device.device_id.clone()))
    }

    /// Adopts a directory. The first one must list this device; a later one
    /// must continue the same identity, and may record this device's removal.
    pub fn adopt(&mut self, core: &Core, directory: DeviceDirectory) -> Outcome<()> {
        directory.verify()?;
        let known = self.identifier();
        let offered = directory.body.identity.identifier();
        let mine = self.enrolled(core, &directory)?;
        match known {
            Some(known) if known != offered => {
                return Err(Failure::new(
                    "authentication",
                    "this directory belongs to another identity",
                ));
            }
            None if mine.is_none() => {
                return Err(Failure::new("not-enrolled", "this device is not enrolled"));
            }
            _ => {}
        }
        DirectoryResolver::new(&core.state).observe(directory.clone(), now())?;
        if mine.is_some() {
            self.device_id = mine;
        }
        self.directory = Some(directory);
        self.write(core)
    }

    pub fn view(&self, core: &Core) -> Outcome<Value> {
        let request = self
            .device_id
            .as_deref()
            .map(|id| request_for(core, id))
            .transpose()?;
        let fingerprint = request
            .as_ref()
            .map(DeviceRequest::fingerprint)
            .transpose()?;
        let enrolled = match &self.directory {
            Some(directory) => self.enrolled(core, directory)?.is_some(),
            None => false,
        };
        Ok(json!({
            "deviceId": self.device_id,
            "fingerprint": fingerprint,
            "enrolled": enrolled,
            "mailbox": self.home_mailbox(),
            "directory": self.directory.as_ref().map(describe),
        }))
    }
}
