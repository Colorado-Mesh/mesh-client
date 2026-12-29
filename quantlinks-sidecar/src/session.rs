// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
//! Keys, the installed grant, and long-lived connections.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use net_access::{AccessError, EncryptionKeyPair, Grant, KeyPair, PublicKey};
use net_access_client::{AccessClient, AccessClientState, Endpoint, ReconnectingClient};
use serde::{Deserialize, Serialize};

use crate::store::{Failure, Outcome, load, now, private_dir, read_optional, save, write_private};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredGrant {
    pub grant: Grant,
    pub local_node_state_dir: Option<PathBuf>,
    pub remote: Option<StoredRemote>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredRemote {
    pub address: SocketAddr,
    pub certificate_der: Vec<u8>,
}

impl StoredGrant {
    pub fn endpoint(&self) -> Outcome<Endpoint> {
        if let Some(remote) = &self.remote {
            Ok(Endpoint::Remote {
                address: remote.address,
                server_name: net_access::remote::tls_server_name().to_owned(),
                certificate_der: remote.certificate_der.clone(),
            })
        } else if let Some(dir) = &self.local_node_state_dir {
            Ok(Endpoint::Local(dir.join("access").join("control")))
        } else {
            Err(Failure::new("storage", "stored grant has no endpoint"))
        }
    }

    pub fn server(&self) -> &PublicKey {
        let body = &self.grant.body;
        body.server.as_ref().unwrap_or(&body.issuer)
    }
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct Installed {
    generation: u64,
    grant: Option<Arc<StoredGrant>>,
}

pub struct Core {
    pub dir: PathBuf,
    pub app: KeyPair,
    pub device: EncryptionKeyPair,
    pub state: AccessClientState,
    installed: Mutex<Installed>,
}

impl Core {
    pub fn open(dir: PathBuf) -> Outcome<Self> {
        private_dir(&dir)?;
        let path = dir.join("app-access.key");
        let app = match read_optional(&path)? {
            Some(bytes) => KeyPair::decode_secret(&bytes)?,
            None => {
                let key = KeyPair::generate()?;
                write_private(&path, &key.encode_secret()?)?;
                key
            }
        };
        let path = dir.join("device-content.key");
        let device = match read_optional(&path)? {
            Some(bytes) => EncryptionKeyPair::decode_secret(&bytes)?,
            None => {
                let key = EncryptionKeyPair::generate()?;
                write_private(&path, &key.encode_secret()?)?;
                key
            }
        };
        let state = AccessClientState::open(dir.join("client"))?;
        let grant = load::<StoredGrant>(&dir.join("grant.json"))?.map(Arc::new);
        Ok(Self {
            dir,
            app,
            device,
            state,
            installed: Mutex::new(Installed {
                generation: 0,
                grant,
            }),
        })
    }

    pub fn installed(&self) -> Option<Arc<StoredGrant>> {
        lock(&self.installed).grant.clone()
    }

    pub fn grant(&self) -> Outcome<Arc<StoredGrant>> {
        self.installed()
            .ok_or_else(|| Failure::new("unpaired", "this device is not paired"))
    }

    pub fn generation(&self) -> u64 {
        lock(&self.installed).generation
    }

    /// Installs a grant whose revocation state the SDK already recorded.
    pub fn install(&self, stored: StoredGrant) -> Outcome<()> {
        self.state.enroll(&stored.grant)?;
        save(&self.dir.join("grant.json"), &stored)?;
        let mut installed = lock(&self.installed);
        installed.grant = Some(Arc::new(stored));
        installed.generation += 1;
        Ok(())
    }

    pub fn revoked(&self, grant: &Grant) -> Outcome<bool> {
        Ok(self.state.is_revoked(grant)?)
    }
}

/// One connection kept open across commands by the thread that owns it.
#[derive(Default)]
pub struct Link {
    generation: u64,
    client: Option<ReconnectingClient>,
    touched: u64,
}

/// Sessions end after 300 seconds; renew idle ones a little earlier.
const RENEW_AFTER: u64 = 240;

impl Link {
    fn client(&mut self, core: &Core) -> Outcome<&mut ReconnectingClient> {
        let (generation, stored) = {
            let installed = lock(&core.installed);
            (installed.generation, installed.grant.clone())
        };
        let stored = stored.ok_or_else(|| Failure::new("unpaired", "this device is not paired"))?;
        if generation != self.generation || now().saturating_sub(self.touched) > RENEW_AFTER {
            self.client = None;
            self.generation = generation;
        }
        if self.client.is_none() {
            let mut client = ReconnectingClient::connect(
                stored.endpoint()?,
                stored.grant.clone(),
                core.app.duplicate()?,
                &core.state,
            )?;
            client.set_attempts(2);
            self.client = Some(client);
            self.touched = now();
        }
        self.client
            .as_mut()
            .ok_or_else(|| Failure::new("offline", "not connected"))
    }

    /// Runs a repeatable operation.
    pub fn retry<T>(
        &mut self,
        core: &Core,
        operation: impl FnMut(&mut AccessClient) -> Result<T, AccessError>,
    ) -> Outcome<T> {
        Ok(self.client(core)?.retry(operation)?)
    }

    /// Runs an operation that must not be repeated once it may have landed.
    /// A session lost while idle is replaced first.
    pub fn once<T>(
        &mut self,
        core: &Core,
        operation: impl FnOnce(&mut AccessClient) -> Result<T, AccessError>,
    ) -> Outcome<T> {
        let client = self.client(core)?;
        client.retry(|live| live.revocation_epoch().map(drop))?;
        Ok(client.once(operation)?)
    }

    pub fn close(&mut self) {
        self.client = None;
    }
}
